import functools
import json
import math
import os
import re
import secrets
import sqlite3
import time
import threading
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit, urlencode
from urllib import request as urllib_request, error as urllib_error

from flask import Flask, g, jsonify, render_template, request, session
from werkzeug.security import generate_password_hash, check_password_hash

app = Flask(__name__)
app.secret_key = os.environ.get('SECRET_KEY') or secrets.token_hex(32)
app.config.update(MAX_CONTENT_LENGTH=256 * 1024, SESSION_COOKIE_HTTPONLY=True,
                  SESSION_COOKIE_SAMESITE='Lax', SESSION_COOKIE_SECURE=os.environ.get('COOKIE_SECURE','0') == '1')
DB_PATH = os.environ.get('DATABASE_PATH', str(Path(__file__).with_name('fed_ai.sqlite3')))
BASE = os.environ.get('API_BASE_URL', 'https://api.gym-rat.online/v1').rstrip('/')
API_KEY = os.environ.get('API_KEY', '').strip()
API_FORMAT = os.environ.get('API_FORMAT', 'auto').lower()
ADMIN_EMAIL = 'washy20011@gmail.com'
PHONE = os.environ.get('TBANK_PHONE', '').strip()
PAY_DETAILS = os.environ.get('TBANK_INSTRUCTIONS', 'Перевод через Т-Банк по номеру телефона. Укажите номер заявки в комментарии, если это возможно.').strip()
PLANS = {
 'basic': {'name':'Basic','price':0,'daily':120000,'context':16000,'standard':80000,'restricted':10000},
 'plus': {'name':'Plus','price':100,'daily':600000,'context':64000,'standard':400000,'restricted':80000},
 'pro': {'name':'Pro','price':250,'daily':2400000,'context':128000,'standard':1600000,'restricted':400000},
 'admin': {'name':'Admin','price':None,'daily':None,'context':None,'standard':None,'restricted':None},
}
SYSTEM = 'Ты Fed ai, полезный и точный ассистент. Отвечай на языке пользователя. Для кода используй блоки Markdown. Не используй эмодзи или смайлики.'
MODES={'code':'Предлагай рабочий код с пояснениями.','study':'Объясняй пошагово с примерами.','plan':'Составь конкретный план действий.','simple':'Объясняй просто и доступно.'}
MAX_OUTPUT=2048
MAX_BODY=20000

def db():
 if 'db' not in g:
  Path(DB_PATH).parent.mkdir(parents=True,exist_ok=True)
  g.db=sqlite3.connect(DB_PATH,timeout=20,isolation_level=None)
  g.db.row_factory=sqlite3.Row
  g.db.execute('PRAGMA foreign_keys=ON'); g.db.execute('PRAGMA busy_timeout=20000')
 return g.db
@app.teardown_appcontext
def close_db(exc):
 c=g.pop('db',None)
 if c: c.close()

def init():
 with app.app_context():
  c=db(); c.executescript('''
  CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,password TEXT NOT NULL,plan TEXT NOT NULL DEFAULT 'basic',created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),model TEXT NOT NULL,title TEXT NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL,pending INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX IF NOT EXISTS chat_owner ON chats(user_id,updated DESC);
  CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY,chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,role TEXT NOT NULL,content TEXT NOT NULL,created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),title TEXT NOT NULL,content TEXT NOT NULL,updated INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS usage(user_id TEXT NOT NULL,day TEXT NOT NULL,model TEXT NOT NULL,tokens INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(user_id,day,model));
  CREATE TABLE IF NOT EXISTS reservations(id TEXT PRIMARY KEY,user_id TEXT NOT NULL,day TEXT NOT NULL,model TEXT NOT NULL,tokens INTEGER NOT NULL,created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS models(id TEXT PRIMARY KEY,name TEXT NOT NULL,synced INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS payments(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),plan TEXT NOT NULL,amount INTEGER NOT NULL,status TEXT NOT NULL,created INTEGER NOT NULL,reviewed INTEGER,reviewer TEXT);
  CREATE TABLE IF NOT EXISTS auth_attempts(ip TEXT NOT NULL,created INTEGER NOT NULL);
  ''')
  # Administrative identity is provisioned only by a secret held on the server.
  pw=os.environ.get('ADMIN_BOOTSTRAP_PASSWORD','')
  if pw:
   if len(pw)<12: raise RuntimeError('ADMIN_BOOTSTRAP_PASSWORD must have at least 12 characters')
   c.execute('INSERT OR IGNORE INTO users(id,email,password,plan,created) VALUES(?,?,?,?,?)',(uuid.uuid4().hex,ADMIN_EMAIL,generate_password_hash(pw),'admin',int(time.time())))
init()

def day(): return datetime.now(timezone.utc).date().isoformat()
def reset_at(): return int((datetime.now(timezone.utc).replace(hour=0,minute=0,second=0,microsecond=0)+timedelta(days=1)).timestamp())
def body():
 d=request.get_json(silent=True); return d if isinstance(d,dict) else {}
def fail(msg,status=400,**extra): return jsonify(ok=False,error=msg,**extra),status
def csrf():
 if 'csrf' not in session: session['csrf']=secrets.token_urlsafe(32)
 return session['csrf']
@app.before_request
def protect():
 if request.method in ('POST','PUT','PATCH','DELETE'):
  token=request.headers.get('X-CSRF-Token','')
  if not session.get('csrf') or not secrets.compare_digest(session['csrf'],token): return fail('Неверный CSRF-токен. Обновите страницу.',403)

def current():
 uid=session.get('uid')
 return db().execute('SELECT id,email,plan,created FROM users WHERE id=?',(uid,)).fetchone() if uid else None
def auth(fn):
 @functools.wraps(fn)
 def wrapper(*args,**kwargs):
  if not current(): return fail('Войдите в аккаунт.',401)
  return fn(*args,**kwargs)
 return wrapper
def admin(fn):
 @functools.wraps(fn)
 @auth
 def wrapper(*args,**kwargs):
  if current()['email'] != ADMIN_EMAIL: return fail('Доступ запрещён.',403)
  return fn(*args,**kwargs)
 return wrapper

def normalize_email(v): return v.strip().lower() if isinstance(v,str) else ''
def valid_email(v): return len(v)<=254 and bool(re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+',v))
def auth_rate():
 # Uses REMOTE_ADDR deliberately; a reverse proxy requires trusted proxy configuration for useful IPs.
 ip=(request.remote_addr or '')[:80]; c=db(); now=int(time.time())
 c.execute('BEGIN IMMEDIATE')
 try:
  c.execute('DELETE FROM auth_attempts WHERE created<?',(now-900,))
  n=c.execute('SELECT count(*) FROM auth_attempts WHERE ip=? AND created>?',(ip,now-900)).fetchone()[0]
  c.execute('INSERT INTO auth_attempts VALUES(?,?)',(ip,now)); c.execute('COMMIT')
  return n<30
 except Exception: c.execute('ROLLBACK'); raise

def classify(mid):
 s=mid.lower(); norm=re.sub(r'[^a-z0-9]+',' ',s).strip(); compact=norm.replace(' ','')
 if ('deepseek' in compact and 'v41' in compact and 'flash' in compact) or ('glm' in compact and '53' in compact and 'flash' in compact) or ('sonnet' in compact and '55' in compact): return ('basic',False)
 if ('opus' in compact and '55' in compact) or ('gpt' in compact and '6sol' in compact): return ('basic',True)
 if 'gpt' in compact: return ('plus','astra' in compact and ('62' in compact or '6' in compact))
 if 'gemini' in compact and '4carbon' in compact: return ('plus',True)
 if 'gemini' in compact and '4neon' in compact: return ('plus',False)
 if any(k in compact for k in ('deepseek','glm','qwen','kimi','moonshot','minimax','yi','baichuan')) or re.search(r'(^|[ /_-])k[23]([ /_.-]|$)',s): return ('plus',False)
 if 'fable' in compact and ('51' in compact or '52' in compact): return ('pro',True)
 return ('pro',False)
ORDER={'basic':0,'plus':1,'pro':2,'admin':3}
def model_access(plan,mid):
 tier,restricted=classify(mid)
 if plan=='admin': return True,None
 if ORDER[plan]<ORDER[tier]: return False,0
 # Opus 5.5 is ordinary on Plus/Pro; other restrictions remain on their relevant tier.
 if plan in ('plus','pro') and ('opus' in mid.lower() or ('gpt' in mid.lower() and 'sol' in mid.lower())): restricted=False
 if plan=='pro' and not ('fable' in mid.lower() and re.search(r'5[.\-_]?[12]',mid.lower())): restricted=False
 return True,PLANS[plan]['restricted' if restricted else 'standard']

def catalog(plan):
 out=[]
 for row in db().execute('SELECT id,name FROM models ORDER BY name COLLATE NOCASE'):
  allowed,limit=model_access(plan,row['id']); tier,_=classify(row['id'])
  out.append({'id':row['id'],'name':row['name'],'tier':tier,'locked':not allowed,'limit':limit})
 return out

def usage(u):
 rows=db().execute('SELECT model,tokens FROM usage WHERE user_id=? AND day=?',(u['id'],day())).fetchall()
 counts={r['model']:r['tokens'] for r in rows}
 pending=db().execute('SELECT model,sum(tokens) AS n FROM reservations WHERE user_id=? AND day=? GROUP BY model',(u['id'],day())).fetchall()
 for r in pending: counts[r['model']]=counts.get(r['model'],0)+r['n']
 models=[]
 for m in catalog(u['plan']):
  if not m['locked']: models.append({'id':m['id'],'name':m['name'],'used':counts.get(m['id'],0),'limit':m['limit']})
 return {'total':sum(counts.values()),'limit':PLANS[u['plan']]['daily'],'contextLimit':PLANS[u['plan']]['context'],'resetAt':reset_at(),'models':models,'unit':'токены (оценка или данные провайдера)'}

def public_user(u): return {'email':u['email'],'plan':u['plan'],'isAdmin':u['email']==ADMIN_EMAIL,'id':u['id']}
def chats(uid): return [dict(r) for r in db().execute('SELECT id,model,title,created,updated FROM chats WHERE user_id=? ORDER BY updated DESC,rowid DESC LIMIT 300',(uid,))]
def chat_data(row):
 return {'id':row['id'],'model':row['model'],'title':row['title'],'messages':[dict(m) for m in db().execute('SELECT id,role,content,created FROM messages WHERE chat_id=? ORDER BY rowid',(row['id'],))]}
def bootstrap():
 u=current(); out={'csrf':csrf(),'user':public_user(u) if u else None,'plans':PLANS,'hasKey':bool(API_KEY),'phone':PHONE,'paymentInstructions':PAY_DETAILS}
 if u: out.update(models=catalog(u['plan']),chats=chats(u['id']),usage=usage(u),notes=[dict(n) for n in db().execute('SELECT id,title,content,updated FROM notes WHERE user_id=? ORDER BY updated DESC',(u['id'],))],payments=[dict(p) for p in db().execute('SELECT id,plan,amount,status,created FROM payments WHERE user_id=? ORDER BY created DESC LIMIT 30',(u['id'],))])
 return out

class NoRedirect(urllib_request.HTTPRedirectHandler):
 def redirect_request(self,req,fp,code,msg,headers,newurl): return None

def endpoint(path):
 p=urlsplit(BASE)
 if p.scheme!='https' or not p.hostname or p.username or p.password or p.query or p.fragment: raise ValueError('API_BASE_URL должен быть HTTPS-адресом без логина и параметров.')
 return BASE+'/'+path

def provider(path,payload=None,fmt='openai',params=None):
 if not API_KEY: raise ValueError('API_KEY не задан на сервере.')
 headers={'Accept':'application/json','User-Agent':'Fed-ai/2.0'}
 if fmt=='anthropic': headers.update({'x-api-key':API_KEY,'anthropic-version':'2023-06-01'})
 else: headers['Authorization']='Bearer '+API_KEY
 data=None
 if payload is not None: headers['Content-Type']='application/json'; data=json.dumps(payload,ensure_ascii=False).encode()
 req=urllib_request.Request(endpoint(path)+(('?'+urlencode(params)) if params else ''),data=data,headers=headers)
 try:
  with urllib_request.build_opener(NoRedirect()).open(req,timeout=25) as r:
   raw=r.read(4*1024*1024+1)
   if len(raw)>4*1024*1024: raise ValueError('Ответ провайдера слишком большой.')
   result=json.loads(raw)
   if not isinstance(result,dict): raise ValueError('Неверный ответ провайдера.')
   return result
 except urllib_error.HTTPError as e: raise ValueError('Провайдер вернул HTTP %d. Проверьте ключ и доступность модели.'%e.code) from None
 except (urllib_error.URLError,TimeoutError,OSError): raise ValueError('Ошибка соединения с провайдером или таймаут.') from None
 except (json.JSONDecodeError,UnicodeError): raise ValueError('Провайдер вернул неверный JSON.') from None

def get_models():
 fmt='anthropic' if API_FORMAT=='anthropic' or (API_FORMAT=='auto' and API_KEY.startswith('sk-ant-')) else 'openai'
 all_models=[]; cursor=None; seen=set()
 for _ in range(100):
  result=provider('models',fmt=fmt,params={('after_id' if fmt=='anthropic' else 'after'):cursor,'limit':100} if cursor else None)
  raw=result.get('data',result.get('models'))
  if not isinstance(raw,list): raise ValueError('Провайдер не вернул список моделей.')
  for item in raw:
   mid=item if isinstance(item,str) else item.get('id','') if isinstance(item,dict) else ''
   name=(item.get('display_name') or item.get('name') or mid) if isinstance(item,dict) else mid
   if isinstance(mid,str) and 0<len(mid)<=200 and isinstance(name,str): all_models.append((mid,name[:150],int(time.time())))
  if not result.get('has_more'): return all_models
  cursor=result.get('last_id') or (raw[-1].get('id') if raw and isinstance(raw[-1],dict) else (raw[-1] if raw else None))
  if not isinstance(cursor,str) or cursor in seen: raise ValueError('Ошибка пагинации списка моделей.')
  seen.add(cursor)
 raise ValueError('Слишком много страниц моделей.')

def estimate(s):
 # Conservative estimate, not a model tokenizer. Includes text plus a per-message allowance.
 return max(1,len(s.encode('utf-8')))+16

def strip_emoji(text):
 return ''.join(c for c in text if not (0x1f000<=ord(c)<=0x1faff or 0x2600<=ord(c)<=0x27bf or ord(c) in (0xfe0e,0xfe0f,0x200d,0x20e3))).strip()

def generate(model,context,mode):
 fmt=API_FORMAT if API_FORMAT in ('anthropic','openai') else ('anthropic' if API_KEY.startswith('sk-ant-') else 'openai')
 system=SYSTEM+('\n'+MODES[mode] if mode in MODES else '')
 if fmt=='anthropic':
  msg=[]
  for x in context:
   if msg and msg[-1]['role']==x['role']: msg[-1]['content']+='\n\n'+x['content']
   else: msg.append(dict(x))
  while msg and msg[0]['role']!='user': msg.pop(0)
  result=provider('messages',{'model':model,'max_tokens':MAX_OUTPUT,'system':system,'messages':msg},fmt)
  blocks=result.get('content',[]); text='\n'.join(x.get('text','') for x in blocks if isinstance(x,dict) and x.get('type')=='text') if isinstance(blocks,list) else ''
  use=result.get('usage',{}); tokens=sum(int(use.get(k,0) or 0) for k in ('input_tokens','output_tokens','cache_creation_input_tokens','cache_read_input_tokens')) if isinstance(use,dict) else 0
 else:
  result=provider('chat/completions',{'model':model,'max_tokens':MAX_OUTPUT,'messages':[{'role':'system','content':system}]+context},fmt)
  choices=result.get('choices') or []; text=choices[0].get('message',{}).get('content','') if choices and isinstance(choices[0],dict) else ''
  use=result.get('usage',{}); tokens=int(use.get('total_tokens',0) or 0) if isinstance(use,dict) else 0
 if not isinstance(text,str) or not strip_emoji(text): raise ValueError('Провайдер вернул пустой ответ.')
 return strip_emoji(text)[:64000],max(0,tokens)

_refresh_lock = threading.Lock()
_last_refresh_attempt = 0

def auto_refresh_models():
 global _last_refresh_attempt
 if not API_KEY: return
 now = time.time()
 if now - _last_refresh_attempt < 300 or not _refresh_lock.acquire(blocking=False): return
 _last_refresh_attempt = now
 def worker():
  try:
   with app.app_context():
    latest = db().execute('SELECT MAX(synced) FROM models').fetchone()[0] or 0
    if latest > time.time() - 3600: return
    found = get_models()
    if not found: return
    c=db(); c.execute('BEGIN IMMEDIATE')
    try:
     c.execute('DELETE FROM models'); c.executemany('INSERT OR REPLACE INTO models VALUES(?,?,?)',found); c.execute('COMMIT')
    except Exception: c.execute('ROLLBACK'); raise
  except Exception:
   app.logger.warning('Автоматическое обновление каталога не удалось; проверьте настройки провайдера.')
  finally: _refresh_lock.release()
 threading.Thread(target=worker, daemon=True).start()

@app.get('/')
def index(): return render_template('index.html')
@app.get('/health')
def health(): return jsonify(status='ok')
@app.get('/api/bootstrap')
def get_bootstrap():
 auto_refresh_models()
 return jsonify(bootstrap())
@app.post('/api/register')
def register():
 if not auth_rate(): return fail('Слишком много попыток. Повторите позже.',429)
 data=body(); email=normalize_email(data.get('email')); password=data.get('password')
 if not valid_email(email) or not isinstance(password,str) or not 12<=len(password)<=256: return fail('Укажите корректный email и пароль длиной от 12 до 256 символов.')
 if email==ADMIN_EMAIL: return fail('Этот адрес зарезервирован для администратора.',403)
 try: db().execute('INSERT INTO users VALUES(?,?,?,?,?)',(uuid.uuid4().hex,email,generate_password_hash(password),'basic',int(time.time())))
 except sqlite3.IntegrityError: return fail('Не удалось зарегистрировать аккаунт.',409)
 return jsonify(ok=True)
@app.post('/api/login')
def login():
 if not auth_rate(): return fail('Слишком много попыток. Повторите позже.',429)
 d=body(); email=normalize_email(d.get('email')); pw=d.get('password','')
 row=db().execute('SELECT * FROM users WHERE email=?',(email,)).fetchone()
 if not row or not isinstance(pw,str) or len(pw)>256 or not check_password_hash(row['password'],pw): return fail('Неверный email или пароль.',401)
 session.clear();session['uid']=row['id'];return jsonify(ok=True,**bootstrap())
@app.post('/api/logout')
def logout(): session.clear();return jsonify(ok=True,csrf=csrf())
@app.post('/api/models/refresh')
@admin
def refresh():
 try: models=get_models()
 except ValueError as e: return fail(str(e),502)
 c=db();c.execute('BEGIN IMMEDIATE')
 try:
  c.execute('DELETE FROM models');c.executemany('INSERT OR REPLACE INTO models VALUES(?,?,?)',models);c.execute('COMMIT')
 except Exception: c.execute('ROLLBACK');raise
 return jsonify(ok=True,count=len(models),**bootstrap())
@app.post('/api/chats')
@auth
def create_chat():
 u=current();mid=body().get('model','');m=db().execute('SELECT id FROM models WHERE id=?',(mid,)).fetchone() if isinstance(mid,str) else None
 if not m: return fail('Модель не найдена в каталоге провайдера.',404)
 if not model_access(u['plan'],mid)[0]: return fail('Модель недоступна на текущем тарифе.',403)
 cid=uuid.uuid4().hex;now=int(time.time());db().execute('INSERT INTO chats(id,user_id,model,title,created,updated) VALUES(?,?,?,?,?,?)',(cid,u['id'],mid,'Новый чат',now,now))
 return jsonify(ok=True,chat=chat_data(db().execute('SELECT * FROM chats WHERE id=?',(cid,)).fetchone()),chats=chats(u['id']))
@app.get('/api/chats/<cid>')
@auth
def get_chat(cid):
 row=db().execute('SELECT * FROM chats WHERE id=? AND user_id=?',(cid,current()['id'])).fetchone()
 return jsonify(ok=True,chat=chat_data(row)) if row else fail('Чат не найден.',404)
@app.delete('/api/chats/<cid>')
@auth
def delete_chat(cid):
 u=current();c=db();row=c.execute('SELECT pending FROM chats WHERE id=? AND user_id=?',(cid,u['id'])).fetchone()
 if not row:return fail('Чат не найден.',404)
 if row['pending'] and row['pending']>int(time.time())-180:return fail('Дождитесь завершения запроса.',409)
 c.execute('DELETE FROM chats WHERE id=? AND user_id=?',(cid,u['id']));return jsonify(ok=True,chats=chats(u['id']))
@app.post('/api/chat')
@auth
def chat():
 u=current();d=body();cid=d.get('chatId','');text=d.get('message','');mode=d.get('mode','')
 if not isinstance(cid,str) or not isinstance(text,str) or not text.strip() or len(text)>MAX_BODY:return fail('Введите сообщение до 20000 символов.')
 if not API_KEY:return fail('API_KEY не настроен.',503)
 text=text.strip();c=db();reservation=uuid.uuid4().hex;now=int(time.time());start_day=day()
 c.execute('BEGIN IMMEDIATE')
 try:
  # Crashed workers release old reservations; timeout is longer than the provider timeout.
  c.execute('DELETE FROM reservations WHERE created<?',(now-180,))
  row=c.execute('SELECT * FROM chats WHERE id=? AND user_id=?',(cid,u['id'])).fetchone()
  if not row:c.execute('ROLLBACK');return fail('Чат не найден.',404)
  mid=row['model'];allowed,model_limit=model_access(u['plan'],mid)
  if not c.execute('SELECT 1 FROM models WHERE id=?',(mid,)).fetchone():c.execute('ROLLBACK');return fail('Модель больше не доступна в каталоге.',404)
  if not allowed:c.execute('ROLLBACK');return fail('Модель недоступна на вашем тарифе.',403)
  if row['pending'] and row['pending']>now-180:c.execute('ROLLBACK');return fail('Ответ уже формируется.',409)
  history=c.execute('SELECT role,content FROM messages WHERE chat_id=? ORDER BY rowid DESC LIMIT 100',(cid,)).fetchall()
  context=[dict(x) for x in reversed(history)]+[{'role':'user','content':text}]
  tokens=estimate(SYSTEM)+sum(estimate(x['content']) for x in context)+estimate(MODES.get(mode,''))
  cap=PLANS[u['plan']]['context']
  # Sliding window removes whole user/assistant pairs; reject if the new prompt alone cannot fit.
  while cap and tokens+MAX_OUTPUT>cap and len(context)>1:
   context.pop(0)
   while len(context)>1 and context[0]['role']=='assistant':context.pop(0)
   tokens=estimate(SYSTEM)+sum(estimate(x['content']) for x in context)+estimate(MODES.get(mode,''))
  if cap and tokens+MAX_OUTPUT>cap:c.execute('ROLLBACK');return fail('Сообщение не помещается в лимит контекста тарифа.',413)
  reserved=tokens+MAX_OUTPUT
  if u['plan']!='admin':
   use=usage(u); used_model=next((x['used'] for x in use['models'] if x['id']==mid),0)
   if use['total']+reserved>PLANS[u['plan']]['daily'] or used_model+reserved>model_limit:
    c.execute('ROLLBACK');return fail('Недостаточно токенов для запроса. Сброс в 00:00 UTC.',429,usage=use)
   c.execute('INSERT INTO reservations VALUES(?,?,?,?,?,?)',(reservation,u['id'],start_day,mid,reserved,now))
  c.execute('UPDATE chats SET pending=? WHERE id=?',(now,cid));c.execute('COMMIT')
 except Exception:c.execute('ROLLBACK');raise
 try: answer,actual=generate(mid,context,mode)
 except Exception as e:
  c.execute('BEGIN IMMEDIATE')
  try:c.execute('DELETE FROM reservations WHERE id=?',(reservation,));c.execute('UPDATE chats SET pending=0 WHERE id=?',(cid,));c.execute('COMMIT')
  except Exception:c.execute('ROLLBACK');raise
  return fail(str(e) if isinstance(e,ValueError) else 'Ошибка запроса к провайдеру.',502)
 c.execute('BEGIN IMMEDIATE')
 try:
  if u['plan']!='admin':
   # Provider usage is authoritative if present; otherwise charge a conservative estimate.
   charge=actual if actual>0 else tokens+estimate(answer)
   c.execute('INSERT INTO usage VALUES(?,?,?,?) ON CONFLICT(user_id,day,model) DO UPDATE SET tokens=tokens+excluded.tokens',(u['id'],start_day,mid,charge))
   c.execute('DELETE FROM reservations WHERE id=?',(reservation,))
  now=int(time.time());c.executemany('INSERT INTO messages VALUES(?,?,?,?,?)',[(uuid.uuid4().hex,cid,'user',text,now),(uuid.uuid4().hex,cid,'assistant',answer,now)])
  title=row['title'] if row['title']!='Новый чат' else re.sub(r'\s+',' ',text)[:70]
  c.execute('UPDATE chats SET pending=0,title=?,updated=? WHERE id=?',(title,now,cid));c.execute('COMMIT')
 except Exception:c.execute('ROLLBACK');raise
 u=current();return jsonify(ok=True,chat=chat_data(c.execute('SELECT * FROM chats WHERE id=?',(cid,)).fetchone()),chats=chats(u['id']),usage=usage(u),charged=(0 if u['plan']=='admin' else charge),estimated=not bool(actual))

@app.post('/api/notes')
@auth
def new_note():
 u=current();nid=uuid.uuid4().hex;db().execute('INSERT INTO notes VALUES(?,?,?,?,?)',(nid,u['id'],'Новый блокнот','',int(time.time())))
 return jsonify(ok=True,noteId=nid,**bootstrap())
@app.route('/api/notes/<nid>',methods=['PATCH','DELETE'])
@auth
def change_note(nid):
 u=current();c=db()
 if request.method=='DELETE':c.execute('DELETE FROM notes WHERE id=? AND user_id=?',(nid,u['id']))
 else:
  d=body();title=d.get('title');content=d.get('content')
  if not isinstance(title,str) or not isinstance(content,str) or len(content)>30000:return fail('Проверьте название и текст.')
  c.execute('UPDATE notes SET title=?,content=?,updated=? WHERE id=? AND user_id=?',(title.strip()[:120] or 'Без названия',content,int(time.time()),nid,u['id']))
 return jsonify(ok=True,**bootstrap())
@app.post('/api/payments')
@auth
def payment_request():
 u=current();plan=body().get('plan')
 if plan not in ('plus','pro'):return fail('Выберите Plus или Pro.')
 if not PHONE:return fail('Реквизиты для оплаты не настроены.',503)
 pid=uuid.uuid4().hex;db().execute('INSERT INTO payments(id,user_id,plan,amount,status,created) VALUES(?,?,?,?,?,?)',(pid,u['id'],plan,PLANS[plan]['price'],'pending',int(time.time())))
 return jsonify(ok=True,id=pid,**bootstrap())
@app.get('/api/admin')
@admin
def admin_data():
 users=[dict(r) for r in db().execute('SELECT id,email,plan,created FROM users ORDER BY created DESC LIMIT 1000')]
 for u in users: u['usage']=usage(u)
 payments=[dict(r) for r in db().execute('SELECT p.*,u.email FROM payments p JOIN users u ON u.id=p.user_id ORDER BY p.created DESC LIMIT 300')]
 return jsonify(ok=True,users=users,payments=payments)
@app.post('/api/admin/users/<user_id>')
@admin
def admin_user(user_id):
 c=db();target=c.execute('SELECT * FROM users WHERE id=?',(user_id,)).fetchone()
 if not target:return fail('Пользователь не найден.',404)
 d=body();p=d.get('plan');reset=d.get('resetUsage') is True
 if p is not None:
  if p not in PLANS:return fail('Неизвестный статус.')
  if p=='admin' and target['email']!=ADMIN_EMAIL:return fail('Admin доступен только владельцу указанного email.',403)
 c.execute('BEGIN IMMEDIATE')
 try:
  if p is not None:c.execute('UPDATE users SET plan=? WHERE id=?',(p,user_id))
  if reset:
   if c.execute('SELECT 1 FROM reservations WHERE user_id=? AND created>?',(user_id,int(time.time())-180)).fetchone():c.execute('ROLLBACK');return fail('Нельзя сбросить расход во время запроса.',409)
   c.execute('DELETE FROM usage WHERE user_id=?',(user_id,))
  c.execute('COMMIT')
 except Exception:c.execute('ROLLBACK');raise
 return jsonify(ok=True)
@app.post('/api/admin/payments/<pid>')
@admin
def review_payment(pid):
 action=body().get('action')
 if action not in ('approve','reject'):return fail('Неизвестное действие.')
 c=db();c.execute('BEGIN IMMEDIATE')
 try:
  p=c.execute('SELECT * FROM payments WHERE id=?',(pid,)).fetchone()
  if not p or p['status']!='pending':c.execute('ROLLBACK');return fail('Заявка не найдена или уже обработана.',409)
  c.execute('UPDATE payments SET status=?,reviewed=?,reviewer=? WHERE id=?',('approved' if action=='approve' else 'rejected',int(time.time()),current()['id'],pid))
  if action=='approve':c.execute('UPDATE users SET plan=? WHERE id=? AND email<>?',(p['plan'],p['user_id'],ADMIN_EMAIL))
  c.execute('COMMIT')
 except Exception:c.execute('ROLLBACK');raise
 return jsonify(ok=True)
@app.errorhandler(413)
def too_big(e):return fail('Запрос слишком большой.',413)
if __name__=='__main__':app.run(host='0.0.0.0',port=int(os.environ.get('PORT','5000')))
