import json
import os
import re
import sqlite3
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib import error, request as urlrequest
from urllib.parse import urlsplit, urlencode

from flask import Flask, abort, g, jsonify, render_template, request, session

app = Flask(__name__)
app.secret_key = os.environ.get('SECRET_KEY') or os.urandom(32)
app.config.update(MAX_CONTENT_LENGTH=128 * 1024, SESSION_COOKIE_HTTPONLY=True,
                  SESSION_COOKIE_SAMESITE='Lax', SESSION_COOKIE_SECURE=os.environ.get('COOKIE_SECURE', '0') == '1')
DB_PATH = os.environ.get('DATABASE_PATH', str(Path(__file__).with_name('fed_ai.sqlite3')))
BASE_URL = os.environ.get('FED_AI_BASE_URL', 'https://api.gym-rat.online').rstrip('/')
API_FORMAT = os.environ.get('FED_AI_API_FORMAT', 'auto').lower()
MAX_MESSAGE = 8000
MAX_CONTEXT = 18
PLANS = {
    'basic': {'name': 'Basic', 'price': '0 ₽', 'total': 60, 'model': 30, 'opus': 12},
    'plus': {'name': 'Plus', 'price': '100 ₽', 'total': 500, 'model': 120, 'opus': 45},
    'pro': {'name': 'Pro', 'price': '250 ₽', 'total': 3000, 'model': 600, 'opus': 250},
}
ORDER = {'basic': 0, 'plus': 1, 'pro': 2}
MODES = {'code': 'Дай рабочий код и объясни ключевые решения.',
         'study': 'Объясни материал пошагово с примерами.',
         'plan': 'Составь практический план с приоритетами.',
         'simple': 'Объясни простыми словами.'}
SYSTEM = 'Ты Fed ai, полезный и точный ассистент. Отвечай на языке пользователя. Для кода используй блоки Markdown. Не используй эмодзи и смайлики.'
BUILTINS = [
    {'id': 'claude-haiku-4-6', 'name': 'Haiku 4.6', 'tier': 'basic'},
    {'id': 'claude-sonnet-4-6', 'name': 'Sonnet 4.6', 'tier': 'basic'},
    {'id': 'claude-opus-4-6', 'name': 'Opus 4.6', 'tier': 'basic'},
    {'id': 'claude-haiku-5-5', 'name': 'Haiku 5.5', 'tier': 'plus'},
    {'id': 'claude-sonnet-5-5', 'name': 'Sonnet 5.5', 'tier': 'plus'},
    {'id': 'claude-opus-5-5', 'name': 'Opus 5.5', 'tier': 'plus'},
    {'id': os.environ.get('FABLE_5_MODEL', 'fable-5'), 'name': 'Fable 5', 'tier': 'plus'},
]


def key():
    return next((os.environ.get(x, '').strip() for x in ('FED_AI_API_KEY', 'FAD_AI_API_KEY', 'FEDRIKO_LLM_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY') if os.environ.get(x, '').strip()), '')


def db():
    if 'db' not in g:
        Path(DB_PATH).parent.mkdir(parents=True, exist_ok=True)
        g.db = sqlite3.connect(DB_PATH, timeout=15, isolation_level=None)
        g.db.row_factory = sqlite3.Row
        g.db.execute('PRAGMA busy_timeout=15000')
        g.db.execute('PRAGMA foreign_keys=ON')
    return g.db


@app.teardown_appcontext
def close_db(exc):
    conn = g.pop('db', None)
    if conn is not None:
        conn.close()


def init_db():
    with app.app_context():
        conn = db()
        conn.executescript('''
        CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT 'Washy', plan TEXT NOT NULL DEFAULT 'basic');
        CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), model TEXT NOT NULL, title TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL, pending INTEGER NOT NULL DEFAULT 0);
        CREATE INDEX IF NOT EXISTS idx_chat_user ON chats(user_id, updated DESC);
        CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE, role TEXT NOT NULL, content TEXT NOT NULL, model TEXT NOT NULL, created INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS idx_msg_chat ON messages(chat_id, created);
        CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), title TEXT NOT NULL, content TEXT NOT NULL, updated INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS usage (user_id TEXT NOT NULL, day TEXT NOT NULL, model TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(user_id, day, model));
        CREATE TABLE IF NOT EXISTS provider_models (id TEXT PRIMARY KEY, name TEXT NOT NULL, synced INTEGER NOT NULL);
        ''')


init_db()


def uid():
    if not session.get('uid'):
        session['uid'] = uuid.uuid4().hex
    user_id = session['uid']
    db().execute('INSERT OR IGNORE INTO users(id) VALUES(?)', (user_id,))
    return user_id


def user():
    return dict(db().execute('SELECT name, plan FROM users WHERE id=?', (uid(),)).fetchone())


def day():
    return datetime.now(timezone.utc).date().isoformat()


def reset_at():
    today = datetime.now(timezone.utc)
    return int((today.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(days=1)).timestamp())


def classify(mid):
    lower = mid.lower()
    if any(x in lower for x in ('haiku', 'sonnet', 'opus')):
        if re.search(r'(?<!\d)4[.\-_]6(?!\d)', lower): return 'basic'
        if re.search(r'(?<!\d)5[.\-_]5(?!\d)', lower): return 'plus'
    if mid.lower() == os.environ.get('FABLE_5_MODEL', 'fable-5').lower(): return 'plus'
    return 'pro'


def catalog():
    entries = {m['id']: dict(m, confirmed=False) for m in BUILTINS}
    for row in db().execute('SELECT id,name FROM provider_models ORDER BY name COLLATE NOCASE LIMIT 10000'):
        mid, name = row['id'], row['name']
        if mid in entries:
            entries[mid]['confirmed'] = True
        else:
            entries[mid] = {'id': mid, 'name': name or mid, 'tier': classify(mid), 'confirmed': True}
    return list(entries.values())


def usage(plan, user_id):
    rows = db().execute('SELECT model,count FROM usage WHERE user_id=? AND day=?', (user_id, day())).fetchall()
    counts = {r['model']: r['count'] for r in rows}
    total = sum(counts.values())
    p = PLANS[plan]
    details = []
    for m in catalog():
        if ORDER[plan] < ORDER[m['tier']]: continue
        limit = p['opus'] if 'opus' in m['id'].lower() else p['model']
        n = counts.get(m['id'], 0)
        details.append({'id': m['id'], 'name': m['name'], 'used': n, 'limit': limit, 'remaining': max(0, limit - n)})
    return {'date': day(), 'resetAt': reset_at(), 'total': {'used': total, 'limit': p['total'], 'remaining': max(0, p['total']-total)}, 'models': details}


def chat_summary(row):
    return {'id': row['id'], 'modelId': row['model'], 'title': row['title'], 'createdAt': row['created'], 'updatedAt': row['updated']}


def chat_list(user_id):
    return [chat_summary(r) for r in db().execute('SELECT * FROM chats WHERE user_id=? ORDER BY updated DESC, rowid DESC LIMIT 300', (user_id,))]


def full_chat(row):
    result = chat_summary(row)
    result['messages'] = [{'id': m['id'], 'role': m['role'], 'content': m['content'], 'modelId': m['model'], 'ts': m['created']} for m in db().execute('SELECT * FROM messages WHERE chat_id=? ORDER BY rowid', (row['id'],))]
    return result


def bootstrap():
    user_id = uid(); u = user(); models = catalog()
    for m in models: m['locked'] = ORDER[u['plan']] < ORDER[m['tier']]
    return {'user': u, 'models': models, 'plans': PLANS, 'chats': chat_list(user_id),
            'notes': [dict(r) for r in db().execute('SELECT id,title,content,updated FROM notes WHERE user_id=? ORDER BY updated DESC', (user_id,))],
            'usage': usage(u['plan'], user_id), 'hasKey': bool(key()),
            'demoTariffs': os.environ.get('DEMO_TARIFFS') == '1', 'maxMessage': MAX_MESSAGE,
            'modelsSyncedAt': db().execute('SELECT COALESCE(MAX(synced),0) AS ts FROM provider_models').fetchone()['ts'],
            'provider': {'baseUrl': BASE_URL, 'format': API_FORMAT}}


def json_body():
    data = request.get_json(silent=True)
    return data if isinstance(data, dict) else {}


def fail(message, status=400, **extra):
    return jsonify({'ok': False, 'error': message, **extra}), status


def provider_url(suffix):
    # Provider host is administrator-configured only; never accept arbitrary URLs from the browser.
    parsed = urlsplit(BASE_URL)
    if parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError('Проверьте FED_AI_BASE_URL: требуется HTTPS без учётных данных и параметров.')
    base = BASE_URL
    for tail in ('/v1/chat/completions', '/v1/messages', '/v1/models'):
        if base.endswith(tail): base = base[:-len(tail)]
    if base.endswith('/v1'): base = base[:-3]
    return base + '/v1/' + suffix


class NoRedirect(urlrequest.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def request_provider(suffix, payload=None, fmt='openai', query=None):
    api_key = key()
    if not api_key: raise ValueError('API-ключ не задан на сервере.')
    headers = {'Accept': 'application/json', 'User-Agent': 'Fed-ai/1.0'}
    if fmt == 'anthropic': headers.update({'x-api-key': api_key, 'anthropic-version': '2023-06-01'})
    else: headers['Authorization'] = 'Bearer ' + api_key
    data = None
    if payload is not None:
        headers['Content-Type'] = 'application/json'
        data = json.dumps(payload, ensure_ascii=False).encode('utf-8')
    url = provider_url(suffix) + (('?' + urlencode(query)) if query else '')
    req = urlrequest.Request(url, data=data, headers=headers)
    try:
        with urlrequest.build_opener(NoRedirect()).open(req, timeout=60) as response:
            raw = response.read(4 * 1024 * 1024 + 1)
            if len(raw) > 4 * 1024 * 1024: raise ValueError('Ответ провайдера слишком большой.')
            parsed = json.loads(raw)
            if not isinstance(parsed, dict): raise ValueError('Некорректный ответ провайдера.')
            return parsed
    except error.HTTPError as e:
        raise ValueError('Провайдер вернул HTTP %s. Проверьте ключ, формат API и доступность модели.' % e.code) from None
    except (error.URLError, TimeoutError, OSError):
        raise ValueError('Не удалось связаться с провайдером или истекло время ожидания.') from None
    except (UnicodeError, json.JSONDecodeError):
        raise ValueError('Провайдер вернул некорректный JSON.') from None


def chosen_format(mid):
    if API_FORMAT in ('openai', 'anthropic'): return API_FORMAT
    return 'anthropic' if key().startswith('sk-ant-') or mid.lower().startswith('claude') else 'openai'


def strip_emoji(text):
    return ''.join(c for c in text if not (0x1F000 <= ord(c) <= 0x1FAFF or 0x2600 <= ord(c) <= 0x27BF or ord(c) in (0x200D, 0xFE0F, 0xFE0E, 0x20E3))).strip()


def generate(mid, messages, mode):
    fmt = chosen_format(mid)
    instruction = SYSTEM + ('\n' + MODES[mode] if mode in MODES else '')
    if fmt == 'anthropic':
        merged = []
        for m in messages:
            if merged and merged[-1]['role'] == m['role']: merged[-1]['content'] += '\n\n' + m['content']
            else: merged.append(dict(m))
        while merged and merged[0]['role'] != 'user': merged.pop(0)
        data = request_provider('messages', {'model': mid, 'system': instruction, 'max_tokens': 2048, 'messages': merged}, fmt)
        content = data.get('content', [])
        text = '\n'.join(x.get('text', '') for x in content if isinstance(x, dict) and x.get('type') == 'text') if isinstance(content, list) else ''
    else:
        data = request_provider('chat/completions', {'model': mid, 'max_tokens': 2048, 'messages': [{'role': 'system', 'content': instruction}] + messages}, fmt)
        choices = data.get('choices') or []
        text = choices[0].get('message', {}).get('content', '') if choices and isinstance(choices[0], dict) else ''
    if not isinstance(text, str) or not strip_emoji(text): raise ValueError('Провайдер вернул пустой ответ.')
    return strip_emoji(text)[:32000]


@app.get('/')
def index(): return render_template('index.html')


@app.get('/health')
def health(): return jsonify({'status': 'ok'})


@app.get('/api/bootstrap')
def api_bootstrap(): return jsonify(bootstrap())


@app.post('/api/models/refresh')
def refresh_models():
    uid()
    try:
        fmt = 'anthropic' if API_FORMAT == 'anthropic' or (API_FORMAT == 'auto' and key().startswith('sk-ant-')) else 'openai'
        models = []
        cursor = None
        seen_cursors = set()
        for _ in range(100):
            params = {'limit': 100, 'after_id': cursor} if cursor and fmt == 'anthropic' else ({'limit': 100, 'after': cursor} if cursor else None)
            data = request_provider('models', fmt=fmt, query=params)
            raw = data.get('data', data.get('models'))
            if not isinstance(raw, list): raise ValueError('Провайдер не вернул список моделей.')
            for m in raw:
                if isinstance(m, str): mid, name = m, m
                elif isinstance(m, dict): mid, name = m.get('id', ''), m.get('display_name') or m.get('name') or m.get('id', '')
                else: continue
                if isinstance(mid, str) and 0 < len(mid) <= 200 and isinstance(name, str): models.append((mid, name[:150], int(time.time())))
            if not data.get('has_more'): break
            last = data.get('last_id') or (raw[-1].get('id') if raw and isinstance(raw[-1], dict) else (raw[-1] if raw else None))
            if not isinstance(last, str) or last in seen_cursors:
                raise ValueError('Не удалось получить следующую страницу списка моделей.')
            seen_cursors.add(last); cursor = last
        else:
            raise ValueError('Список моделей превысил допустимый предел страниц.')
        conn = db(); conn.execute('BEGIN IMMEDIATE')
        try:
            conn.execute('DELETE FROM provider_models')
            conn.executemany('INSERT OR REPLACE INTO provider_models VALUES(?,?,?)', models)
            conn.execute('COMMIT')
        except Exception:
            conn.execute('ROLLBACK'); raise
        return jsonify({'ok': True, 'count': len(models), **bootstrap()})
    except ValueError as exc: return fail(str(exc), 502)


@app.post('/api/chats')
def create_chat():
    u = user(); mid = str(json_body().get('modelId', ''))[:200]
    m = next((x for x in catalog() if x['id'] == mid), None)
    if not m: return fail('Модель не найдена.', 404)
    if ORDER[u['plan']] < ORDER[m['tier']]: return fail('Модель недоступна на текущем тарифе.', 403)
    cid = uuid.uuid4().hex; now = int(time.time())
    db().execute('INSERT INTO chats(id,user_id,model,title,created,updated) VALUES(?,?,?,?,?,?)', (cid, uid(), mid, 'Новый чат', now, now))
    row = db().execute('SELECT * FROM chats WHERE id=?', (cid,)).fetchone()
    return jsonify({'ok': True, 'chat': full_chat(row), 'chats': chat_list(uid())})


@app.get('/api/chats/<cid>')
def get_chat(cid):
    row = db().execute('SELECT * FROM chats WHERE id=? AND user_id=?', (cid, uid())).fetchone()
    if not row: return fail('Чат не найден.', 404)
    return jsonify({'ok': True, 'chat': full_chat(row)})


@app.delete('/api/chats/<cid>')
def delete_chat(cid):
    db().execute('DELETE FROM chats WHERE id=? AND user_id=? AND pending=0', (cid, uid()))
    return jsonify({'ok': True, 'chats': chat_list(uid())})


@app.post('/api/chat')
def send_chat():
    user_id = uid(); u = user(); data = json_body()
    cid = str(data.get('chatId', '')); text = data.get('message', ''); mode = data.get('mode', '')
    if not isinstance(text, str) or not text.strip() or len(text) > MAX_MESSAGE: return fail('Введите сообщение длиной до 8000 символов.')
    if not key(): return fail('API-ключ не настроен на сервере. Добавьте FED_AI_API_KEY в переменные окружения.', 503)
    text = text.strip(); conn = db(); conn.execute('BEGIN IMMEDIATE')
    try:
        row = conn.execute('SELECT * FROM chats WHERE id=? AND user_id=?', (cid, user_id)).fetchone()
        if not row: conn.execute('ROLLBACK'); return fail('Чат не найден.', 404)
        mid = row['model']; model = next((m for m in catalog() if m['id'] == mid), None)
        if not model or ORDER[u['plan']] < ORDER[model['tier']]: conn.execute('ROLLBACK'); return fail('Модель недоступна на текущем тарифе.', 403)
        if row['pending'] and row['pending'] > int(time.time()) - 180: conn.execute('ROLLBACK'); return fail('В этом чате уже выполняется запрос.', 409)
        current = usage(u['plan'], user_id); model_usage = next((x for x in current['models'] if x['id'] == mid), None)
        if current['total']['remaining'] <= 0 or not model_usage or model_usage['remaining'] <= 0:
            conn.execute('ROLLBACK'); return fail('Лимит исчерпан. Сброс в 00:00 UTC.', 429, usage=current)
        now = int(time.time()); request_day = day()
        conn.execute('INSERT INTO usage(user_id,day,model,count) VALUES(?,?,?,1) ON CONFLICT(user_id,day,model) DO UPDATE SET count=count+1', (user_id, request_day, mid))
        conn.execute('UPDATE chats SET pending=? WHERE id=?', (now, cid))
        old = conn.execute('SELECT role,content FROM messages WHERE chat_id=? ORDER BY rowid DESC LIMIT ?', (cid, MAX_CONTEXT-1)).fetchall()
        context = [dict(x) for x in reversed(old)] + [{'role': 'user', 'content': text}]
        conn.execute('COMMIT')
    except Exception:
        conn.execute('ROLLBACK'); raise
    try:
        answer = generate(mid, context, mode)
    except Exception as exc:
        conn.execute('BEGIN IMMEDIATE')
        try:
            conn.execute('UPDATE usage SET count=MAX(0,count-1) WHERE user_id=? AND day=? AND model=?', (user_id, request_day, mid))
            conn.execute('UPDATE chats SET pending=0 WHERE id=? AND user_id=?', (cid, user_id))
            conn.execute('COMMIT')
        except Exception: conn.execute('ROLLBACK'); raise
        return fail(str(exc) if isinstance(exc, ValueError) else 'Ошибка запроса к провайдеру.', 502, usage=usage(u['plan'], user_id))
    conn.execute('BEGIN IMMEDIATE')
    try:
        current_row = conn.execute('SELECT * FROM chats WHERE id=? AND user_id=?', (cid, user_id)).fetchone()
        if not current_row:
            conn.execute('ROLLBACK'); return fail('Чат удалён во время запроса.', 409)
        now = int(time.time())
        conn.executemany('INSERT INTO messages(id,chat_id,role,content,model,created) VALUES(?,?,?,?,?,?)', [(uuid.uuid4().hex,cid,'user',text,mid,now),(uuid.uuid4().hex,cid,'assistant',answer,mid,now)])
        title = current_row['title'] if current_row['title'] != 'Новый чат' else re.sub(r'\s+', ' ', text)[:60]
        conn.execute('UPDATE chats SET title=?,updated=?,pending=0 WHERE id=?', (title, now, cid))
        conn.execute('COMMIT')
    except Exception: conn.execute('ROLLBACK'); raise
    return jsonify({'ok': True, 'chat': full_chat(conn.execute('SELECT * FROM chats WHERE id=?', (cid,)).fetchone()), 'chats': chat_list(user_id), 'usage': usage(u['plan'], user_id)})


@app.post('/api/tariff')
def set_tariff():
    plan = json_body().get('plan')
    if plan not in PLANS: return fail('Неизвестный тариф.')
    if os.environ.get('DEMO_TARIFFS') != '1': return fail('Оплата и смена тарифа пока не подключены.', 403)
    db().execute('UPDATE users SET plan=? WHERE id=?', (plan, uid()))
    return jsonify({'ok': True, **bootstrap()})


@app.post('/api/notes')
def create_note():
    user_id = uid(); data = json_body(); title = str(data.get('title', 'Новый блокнот')).strip()[:120] or 'Новый блокнот'
    nid = uuid.uuid4().hex
    db().execute('INSERT INTO notes VALUES(?,?,?,?,?)', (nid, user_id, title, '', int(time.time())))
    return jsonify({'ok': True, **bootstrap(), 'noteId': nid})


@app.route('/api/notes/<nid>', methods=['PATCH', 'DELETE'])
def edit_note(nid):
    user_id = uid()
    if request.method == 'DELETE': db().execute('DELETE FROM notes WHERE id=? AND user_id=?', (nid, user_id))
    else:
        data = json_body(); title = data.get('title'); content = data.get('content')
        if not isinstance(title, str) or not isinstance(content, str) or len(content) > 20000: return fail('Проверьте заголовок и текст блокнота.')
        db().execute('UPDATE notes SET title=?,content=?,updated=? WHERE id=? AND user_id=?', (title.strip()[:120] or 'Без названия', content, int(time.time()), nid, user_id))
    return jsonify({'ok': True, **bootstrap()})


@app.errorhandler(413)
def too_large(e): return fail('Запрос слишком большой.', 413)


if __name__ == '__main__':
    app.run(host='0.0.0.0', port=int(os.environ.get('PORT', '5000')))
