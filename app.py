import base64
import io
import json
import os
import re
import secrets
import sqlite3
import ssl
import time
import urllib.parse
import uuid
import xml.etree.ElementTree as ET
import zipfile
from datetime import datetime, timezone
from functools import wraps
from urllib.parse import parse_qs, unquote, urlparse

from flask import Flask, Response, jsonify, render_template, request, session
import requests
from werkzeug.security import check_password_hash, generate_password_hash

try:
    import pg8000.dbapi as pg8000
except ImportError:
    pg8000 = None

try:
    from pypdf import PdfReader
except ImportError:
    PdfReader = None

app = Flask(__name__)
APP_VERSION = "v3.2"
MAX_FILE_BYTES = 10 * 1024 * 1024  # 10 МБ на один файл
app.config["MAX_CONTENT_LENGTH"] = 25 * 1024 * 1024  # до 25 МБ на весь запрос

DATA_DIR = os.environ.get("DATA_DIR", "/tmp/fed_ai_data")
os.makedirs(DATA_DIR, exist_ok=True)
RUNTIME_CONFIG_PATH = os.path.join(DATA_DIR, "runtime_config.json")
DEFAULT_SQLITE_PATH = os.environ.get("DB_PATH", os.path.join(DATA_DIR, "fed_ai.db"))

OWNER_EMAIL = "washy20011@gmail.com"
OWNER_DEFAULT_PASSWORD = os.environ.get("ADMIN_PASSWORD", "1z2x3c4v5b6n7M$")

DRAW_SYSTEM_PROMPT = (
    "Ты помощник Fed.ai. Отвечай на языке пользователя. "
    "Если пользователь явно просит нарисовать, сгенерировать или создать картинку/изображение/арт/логотип/аватарку, "
    "напиши короткое подтверждение и добавь в конце ответа ровно один тег вида "
    "[[DRAW: detailed English prompt describing the image, style, lighting, composition]]. "
    "Не используй этот тег для обычных текстовых вопросов."
)


def load_runtime_config() -> dict:
    if os.path.exists(RUNTIME_CONFIG_PATH):
        try:
            with open(RUNTIME_CONFIG_PATH, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return {}


def save_runtime_config(cfg: dict):
    with open(RUNTIME_CONFIG_PATH, "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)


_boot_cfg = load_runtime_config()
if os.environ.get("SECRET_KEY"):
    app.secret_key = os.environ["SECRET_KEY"]
else:
    if not _boot_cfg.get("secret_key"):
        _boot_cfg["secret_key"] = secrets.token_hex(32)
        save_runtime_config(_boot_cfg)
    app.secret_key = _boot_cfg["secret_key"]

app.config["SESSION_COOKIE_HTTPONLY"] = True
app.config["SESSION_COOKIE_SAMESITE"] = "Lax"
app.config["SESSION_COOKIE_SECURE"] = os.environ.get("COOKIE_SECURE", "0") == "1"


@app.after_request
def add_no_cache_headers(resp):
    resp.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    resp.headers["Pragma"] = "no-cache"
    resp.headers["Expires"] = "0"
    return resp


@app.errorhandler(413)
def handle_too_large(_e):
    return jsonify({"error": "Суммарный размер файлов слишком большой (лимит 10 МБ на файл)."}), 413


# ============================================================
# База данных (SQLite + опционально PostgreSQL)
# ============================================================

def get_active_db_url() -> str:
    cfg = load_runtime_config()
    return (cfg.get("database_url") or os.environ.get("DATABASE_URL") or "").strip()


class DBConn:
    def __init__(self, db_url: str = ""):
        self.db_url = (db_url or "").strip()
        if self.db_url.startswith(("postgres://", "postgresql://")):
            if pg8000 is None:
                raise RuntimeError("Для PostgreSQL добавьте pg8000 в requirements.txt")
            self.kind = "postgres"
            parsed = urlparse(self.db_url)
            qs = parse_qs(parsed.query)
            sslmode = (qs.get("sslmode", ["prefer"])[0] or "prefer").lower()
            host = parsed.hostname or "localhost"
            port = int(parsed.port or 5432)
            kwargs = {
                "user": unquote(parsed.username or ""),
                "password": unquote(parsed.password or ""),
                "host": host,
                "port": port,
                "database": unquote((parsed.path or "/postgres").lstrip("/")),
                "timeout": 15,
            }
            if sslmode != "disable" and host not in ("localhost", "127.0.0.1"):
                ctx = ssl.create_default_context()
                if sslmode in ("no-verify", "prefer", "allow"):
                    ctx.check_hostname = False
                    ctx.verify_mode = ssl.CERT_NONE
                kwargs["ssl_context"] = ctx
            self.raw = pg8000.connect(**kwargs)
        else:
            self.kind = "sqlite"
            path = self.db_url[9:] if self.db_url.startswith("sqlite://") else DEFAULT_SQLITE_PATH
            os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
            self.raw = sqlite3.connect(path, timeout=30)
            self.raw.row_factory = sqlite3.Row
            self.raw.execute("PRAGMA journal_mode=WAL;")
            self.raw.execute("PRAGMA busy_timeout=15000;")

    def _sql(self, sql: str) -> str:
        return sql.replace("?", "%s") if self.kind == "postgres" else sql

    def execute(self, sql: str, params=()):
        cur = self.raw.cursor()
        cur.execute(self._sql(sql), tuple(params))
        return cur

    def fetchone(self, sql: str, params=()):
        cur = self.execute(sql, params)
        row = cur.fetchone()
        if row is None:
            cur.close()
            return None
        if self.kind == "sqlite":
            res = dict(row)
        else:
            cols = [d[0] for d in cur.description]
            res = dict(zip(cols, row))
        cur.close()
        return res

    def fetchall(self, sql: str, params=()):
        cur = self.execute(sql, params)
        rows = cur.fetchall()
        if self.kind == "sqlite":
            res = [dict(r) for r in rows]
        else:
            cols = [d[0] for d in cur.description]
            res = [dict(zip(cols, r)) for r in rows]
        cur.close()
        return res

    def commit(self):
        self.raw.commit()

    def close(self):
        try:
            self.raw.close()
        except Exception:
            pass


def get_db(custom_url: str = None) -> DBConn:
    url = custom_url if custom_url is not None else get_active_db_url()
    try:
        return DBConn(url)
    except Exception:
        if custom_url is not None:
            raise
        return DBConn("")


def create_tables(db: DBConn):
    db.execute("""
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            email TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            plan TEXT NOT NULL DEFAULT 'basic',
            is_admin INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        )
    """)
    db.execute("""
        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        )
    """)
    db.execute("""
        CREATE TABLE IF NOT EXISTS token_usage (
            user_id TEXT NOT NULL,
            day TEXT NOT NULL,
            model_id TEXT NOT NULL,
            tokens_used INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (user_id, day, model_id)
        )
    """)
    db.execute("""
        CREATE TABLE IF NOT EXISTS image_usage (
            user_id TEXT NOT NULL,
            day TEXT NOT NULL,
            count_used INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (user_id, day)
        )
    """)
    db.execute("""
        CREATE TABLE IF NOT EXISTS payments (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            email TEXT NOT NULL,
            plan TEXT NOT NULL,
            amount_rub INTEGER NOT NULL,
            comment TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL,
            created_at TEXT NOT NULL
        )
    """)
    db.commit()


DEFAULT_SETTINGS = {
    "api_base_url": (os.environ.get("API_BASE_URL") or "https://tokify.sale/v1").rstrip("/"),
    "api_backup_url": (os.environ.get("API_BACKUP_URL") or "http://185.221.214.224:4100/v1").rstrip("/"),
    "api_key": (os.environ.get("API_KEY") or os.environ.get("OPENAI_API_KEY") or "").strip(),
    "image_model": os.environ.get("IMAGE_MODEL", "gpt-image-1"),
    "enable_free_image_fallback": "1",
    "tbank_phone": os.environ.get("TBANK_PHONE", "+7 (999) 000-00-00"),
    "tbank_recipient": os.environ.get("TBANK_RECIPIENT", "Fed ai • Т-Банк"),
    "auto_approve_payments": "0",
    "price_plus": "100",
    "price_pro": "250",
    "quota_basic_standard": "80000",
    "quota_basic_restricted": "15000",
    "quota_plus_standard": "250000",
    "quota_plus_opus": "160000",
    "quota_plus_astra": "40000",
    "quota_plus_carbon": "40000",
    "quota_pro_standard": "800000",
    "quota_pro_fable": "120000",
    "img_limit_basic": "3",
    "img_limit_plus": "20",
    "img_limit_pro": "80",
}


def get_settings(db: DBConn = None) -> dict:
    own = db is None
    if own:
        db = get_db()
    try:
        rows = db.fetchall("SELECT key, value FROM settings")
        merged = dict(DEFAULT_SETTINGS)
        for r in rows:
            merged[r["key"]] = r["value"]
        return merged
    finally:
        if own:
            db.close()


def set_settings(updates: dict, db: DBConn = None):
    own = db is None
    if own:
        db = get_db()
    try:
        for k, v in updates.items():
            db.execute(
                "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (str(k), str(v)),
            )
        db.commit()
    finally:
        if own:
            db.close()


def ensure_owner_account(db: DBConn = None):
    own = db is None
    if own:
        db = get_db()
    try:
        email_norm = OWNER_EMAIL.strip().lower()
        row = db.fetchone("SELECT * FROM users WHERE lower(email) = ?", (email_norm,))
        if not row:
            db.execute(
                "INSERT INTO users (id, email, password_hash, plan, is_admin, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                (
                    str(uuid.uuid4()),
                    OWNER_EMAIL,
                    generate_password_hash(OWNER_DEFAULT_PASSWORD),
                    "admin",
                    1,
                    datetime.now(timezone.utc).isoformat(),
                ),
            )
            db.commit()
        elif not row["is_admin"]:
            db.execute("UPDATE users SET is_admin = 1 WHERE id = ?", (row["id"],))
            db.commit()
    finally:
        if own:
            db.close()


def init_db():
    db = get_db()
    try:
        create_tables(db)
        ensure_owner_account(db)
    finally:
        db.close()


# ============================================================
# Модели tokify.sale по весу: Лёгкие / Средние / Тяжёлые
# ============================================================

WEIGHT_ORDER = {"light": 1, "medium": 2, "heavy": 3}
WEIGHT_GROUP_LABEL = {
    "light": "🟢 Лёгкие (Basic)",
    "medium": "🟡 Средние (Plus)",
    "heavy": "🔴 Тяжёлые (Pro)",
}

TOKIFY_MODELS = [
    # 🟢 Лёгкие (Basic)
    {"id": "gpt-5.6-luna", "label": "GPT-5.6 Luna", "weight": "light", "group": WEIGHT_GROUP_LABEL["light"], "min_plan": "basic", "quota_bucket": "standard", "vision": False, "is_image": False},
    {"id": "gpt-5.6-sol", "label": "GPT-5.6 Sol", "weight": "light", "group": WEIGHT_GROUP_LABEL["light"], "min_plan": "basic", "quota_bucket": "standard", "vision": True, "is_image": False},
    {"id": "gpt-6-sol", "label": "GPT-6 Sol", "weight": "light", "group": WEIGHT_GROUP_LABEL["light"], "min_plan": "basic", "quota_bucket": "basic_restricted", "vision": True, "is_image": False},
    {"id": "claude-opus-4.7", "label": "Claude Opus 4.7", "weight": "light", "group": WEIGHT_GROUP_LABEL["light"], "min_plan": "basic", "quota_bucket": "basic_restricted", "vision": True, "is_image": False},
    {"id": "claude-opus-4.8", "label": "Claude Opus 4.8", "weight": "light", "group": WEIGHT_GROUP_LABEL["light"], "min_plan": "basic", "quota_bucket": "basic_restricted", "vision": True, "is_image": False},
    # 🟡 Средние (Plus)
    {"id": "gpt-6.2-sol", "label": "GPT-6.2 Sol", "weight": "medium", "group": WEIGHT_GROUP_LABEL["medium"], "min_plan": "plus", "quota_bucket": "standard", "vision": True, "is_image": False},
    {"id": "gpt-6-astra", "label": "GPT-6 Astra", "weight": "medium", "group": WEIGHT_GROUP_LABEL["medium"], "min_plan": "plus", "quota_bucket": "plus_astra", "vision": True, "is_image": False},
    {"id": "claude-opus-5", "label": "Claude Opus 5", "weight": "medium", "group": WEIGHT_GROUP_LABEL["medium"], "min_plan": "plus", "quota_bucket": "standard", "vision": True, "is_image": False},
    {"id": "claude-opus-5.5", "label": "Claude Opus 5.5", "weight": "medium", "group": WEIGHT_GROUP_LABEL["medium"], "min_plan": "plus", "quota_bucket": "plus_opus", "vision": True, "is_image": False},
    {"id": "claude-fable-5", "label": "Claude Fable 5", "weight": "medium", "group": WEIGHT_GROUP_LABEL["medium"], "min_plan": "plus", "quota_bucket": "standard", "vision": True, "is_image": False},
    # 🔴 Тяжёлые (Pro)
    {"id": "gpt-6.2-astra", "label": "GPT-6.2 Astra", "weight": "heavy", "group": WEIGHT_GROUP_LABEL["heavy"], "min_plan": "pro", "quota_bucket": "standard", "vision": True, "is_image": False},
    {"id": "gpt-6-reasoning-pro", "label": "GPT-6 Reasoning Pro", "weight": "heavy", "group": WEIGHT_GROUP_LABEL["heavy"], "min_plan": "pro", "quota_bucket": "standard", "vision": True, "is_image": False},
    {"id": "claude-opus-5-thinking", "label": "Claude Opus 5 Thinking", "weight": "heavy", "group": WEIGHT_GROUP_LABEL["heavy"], "min_plan": "pro", "quota_bucket": "standard", "vision": True, "is_image": False},
    {"id": "claude-fable-5.1", "label": "Claude Fable 5.1", "weight": "heavy", "group": WEIGHT_GROUP_LABEL["heavy"], "min_plan": "pro", "quota_bucket": "pro_fable", "vision": True, "is_image": False},
    {"id": "claude-fable-5.2", "label": "Claude Fable 5.2", "weight": "heavy", "group": WEIGHT_GROUP_LABEL["heavy"], "min_plan": "pro", "quota_bucket": "pro_fable", "vision": True, "is_image": False},
]

TOKIFY_BY_ID = {m["id"].lower(): m for m in TOKIFY_MODELS}
IMAGE_KEYWORDS = ("dall-e", "gpt-image", "imagen", "flux", "midjourney", "sdxl", "stable-diffusion", "ideogram", "image-gen", "recraft")
SKIP_KEYWORDS = ("whisper", "tts-", "embedding", "moderation", "sora", "veo")

MODELS_CACHE = {
    "ts": 0.0,
    "sig": "",
    "effective_url": "",
    "models": [],
    "live_ids": [],
    "image_models": [],
    "status": "Не проверялось",
    "live_count": 0,
}


def build_plans(cfg: dict) -> dict:
    def _i(key, fb):
        try:
            return max(0, int(cfg.get(key, fb)))
        except Exception:
            return fb

    p_plus = _i("price_plus", 100)
    p_pro = _i("price_pro", 250)
    pro_std = _i("quota_pro_standard", 800000)

    return {
        "basic": {
            "id": "basic",
            "name": "Basic",
            "price_rub": 0,
            "price_label": "$0 / 0 ₽",
            "description": "🟢 Лёгкие модели: GPT-5.6 Luna/Sol, GPT-6 Sol, Claude Opus 4.7 и 4.8.",
            "image_limit": _i("img_limit_basic", 3),
            "quotas": {
                "standard": _i("quota_basic_standard", 80000),
                "basic_restricted": _i("quota_basic_restricted", 15000),
                "plus_opus": _i("quota_basic_restricted", 15000),
                "plus_astra": 0,
                "plus_carbon": 0,
                "pro_fable": 0,
            },
        },
        "plus": {
            "id": "plus",
            "name": "Plus",
            "price_rub": p_plus,
            "price_label": f"{p_plus} ₽",
            "description": "🟢 Лёгкие + 🟡 Средние: GPT-6.2 Sol, GPT-6 Astra, Claude Opus 5 / 5.5, Fable 5.",
            "image_limit": _i("img_limit_plus", 20),
            "quotas": {
                "standard": _i("quota_plus_standard", 250000),
                "basic_restricted": _i("quota_plus_standard", 250000),
                "plus_opus": _i("quota_plus_opus", 160000),
                "plus_astra": _i("quota_plus_astra", 40000),
                "plus_carbon": _i("quota_plus_carbon", 40000),
                "pro_fable": 0,
            },
        },
        "pro": {
            "id": "pro",
            "name": "Pro",
            "price_rub": p_pro,
            "price_label": f"{p_pro} ₽",
            "description": "Все модели, включая 🔴 Тяжёлые: GPT-6.2 Astra, Reasoning Pro, Opus 5 Thinking, Fable 5.1 / 5.2.",
            "image_limit": _i("img_limit_pro", 80),
            "quotas": {
                "standard": pro_std,
                "basic_restricted": pro_std,
                "plus_opus": int(pro_std * 0.75),
                "plus_astra": int(pro_std * 0.5),
                "plus_carbon": int(pro_std * 0.5),
                "pro_fable": _i("quota_pro_fable", 120000),
            },
        },
        "admin": {
            "id": "admin",
            "name": "Admin",
            "price_rub": 0,
            "price_label": "Безлимит",
            "description": "Все лёгкие, средние и тяжёлые модели + картинки и файлы без лимитов.",
            "image_limit": 999999,
            "quotas": {
                "standard": 999999999,
                "basic_restricted": 999999999,
                "plus_opus": 999999999,
                "plus_astra": 999999999,
                "plus_carbon": 999999999,
                "pro_fable": 999999999,
            },
        },
    }


def candidate_base_urls(cfg: dict) -> list:
    out = []
    for raw in (cfg.get("api_base_url"), cfg.get("api_backup_url")):
        u = (raw or "").strip().rstrip("/")
        if not u:
            continue
        variants = [u, u[:-3].rstrip("/")] if u.endswith("/v1") else [f"{u}/v1", u]
        for v in variants:
            if v and v not in out:
                out.append(v)
    return out


def api_headers(api_key: str) -> dict:
    return {
        "Authorization": f"Bearer {api_key}",
        "x-api-key": api_key,
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json",
    }


def classify_model(mid: str) -> dict:
    low = (mid or "").strip().lower()
    tail = low.split("/")[-1]
    if low in TOKIFY_BY_ID:
        return dict(TOKIFY_BY_ID[low])
    if tail in TOKIFY_BY_ID:
        m = dict(TOKIFY_BY_ID[tail])
        m["id"] = mid
        return m

    if any(k in low for k in IMAGE_KEYWORDS):
        return {"id": mid, "label": mid, "weight": "medium", "group": "Картинки", "min_plan": "basic", "quota_bucket": "standard", "vision": False, "is_image": True}

    vision_ok = "luna" not in low
    # Автоклассификация сторонних моделей по весу
    if any(k in low for k in ("thinking", "reasoning", "6.2-astra", "fable-5.1", "fable-5.2", "pro", "ultra", "max")):
        w, plan, bucket = "heavy", "pro", ("pro_fable" if "fable" in low else "standard")
    elif any(k in low for k in ("flash", "mini", "lite", "haiku", "luna", "5.6", "4.7", "4.8", "6-sol")):
        w, plan, bucket = "light", "basic", ("basic_restricted" if ("opus" in low or "6-sol" in low) else "standard")
    else:
        w, plan, bucket = "medium", "plus", ("plus_astra" if "astra" in low else ("plus_opus" if "opus" in low else "standard"))

    return {
        "id": mid,
        "label": mid,
        "weight": w,
        "group": WEIGHT_GROUP_LABEL[w],
        "min_plan": plan,
        "quota_bucket": bucket,
        "vision": vision_ok,
        "is_image": False,
    }


def _norm_id(s: str) -> str:
    s = (s or "").strip().lower()
    if "/" in s:
        s = s.split("/")[-1]
    return re.sub(r"[^a-z0-9]", "", s)


def resolve_live_model_id(requested: str, live_ids: list) -> str:
    if not live_ids:
        return requested
    if requested in live_ids:
        return requested
    low = requested.lower()
    for mid in live_ids:
        if mid.lower() == low:
            return mid
    rn = _norm_id(requested)
    for mid in live_ids:
        if _norm_id(mid) == rn:
            return mid
    return requested


def fetch_models(cfg: dict, force: bool = False):
    urls = candidate_base_urls(cfg)
    api_key = (cfg.get("api_key") or "").strip()
    sig = f"{','.join(urls)}|{api_key}"
    now = time.time()

    if not force and MODELS_CACHE["models"] and MODELS_CACHE["sig"] == sig and (now - MODELS_CACHE["ts"] < 300):
        return MODELS_CACHE["models"], MODELS_CACHE["image_models"]

    image_models = []
    def_img = (cfg.get("image_model") or "gpt-image-1").strip()
    if def_img:
        image_models.append({"id": def_img, "label": def_img})
    seen_img = {x["id"] for x in image_models}

    live_chat = []
    live_ids = []
    effective_url = urls[0] if urls else ""
    status = "Ключ не задан — показаны 15 моделей tokify.sale"

    if api_key and urls:
        last_err = ""
        for base in urls:
            try:
                r = requests.get(f"{base}/models", headers=api_headers(api_key), timeout=8)
                if r.ok:
                    payload = r.json()
                    raw_items = (payload.get("data") or payload.get("models") or []) if isinstance(payload, dict) else (payload if isinstance(payload, list) else [])
                    seen_chat = set()
                    for item in raw_items:
                        mid = item.get("id") if isinstance(item, dict) else str(item)
                        if not mid or any(sk in mid.lower() for sk in SKIP_KEYWORDS):
                            continue
                        meta = classify_model(mid)
                        if meta["is_image"]:
                            if mid not in seen_img:
                                image_models.append({"id": mid, "label": mid})
                                seen_img.add(mid)
                        elif mid not in seen_chat:
                            seen_chat.add(mid)
                            live_chat.append(meta)
                            live_ids.append(mid)
                    if live_chat or len(seen_img) > 1:
                        effective_url = base
                        status = f"OK ({len(live_ids)} мод. • {base})"
                        break
                    last_err = f"{base}/models пуст"
                else:
                    last_err = f"{base} → HTTP {r.status_code}"
            except Exception as exc:
                last_err = f"{base} → {str(exc)[:60]}"
        if not live_chat:
            status = f"Используется пресет tokify.sale ({last_err})"

    chat_models = live_chat if live_chat else [dict(m) for m in TOKIFY_MODELS]

    # Сортируем строго по весу: Лёгкие → Средние → Тяжёлые
    id_order = {m["id"]: idx for idx, m in enumerate(TOKIFY_MODELS)}
    chat_models.sort(key=lambda m: (WEIGHT_ORDER.get(m.get("weight", "medium"), 2), id_order.get(m["id"].lower(), 999), m["label"]))

    if not any(m["min_plan"] == "basic" for m in chat_models) and chat_models:
        for m in chat_models[:3]:
            m["min_plan"] = "basic"
            m["weight"] = "light"
            m["group"] = WEIGHT_GROUP_LABEL["light"]

    for fb in ("gpt-image-1", "dall-e-3", "flux", "imagen-3"):
        if fb not in seen_img:
            image_models.append({"id": fb, "label": fb})
            seen_img.add(fb)

    MODELS_CACHE.update({
        "ts": now,
        "sig": sig,
        "effective_url": effective_url,
        "models": chat_models,
        "live_ids": live_ids,
        "image_models": image_models,
        "status": status,
        "live_count": len(live_ids),
    })
    return chat_models, image_models


# ============================================================
# Обработка вложений (файлы до 10 МБ и фото)
# ============================================================

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif"}
TEXT_EXTS = {
    ".txt", ".md", ".py", ".js", ".ts", ".tsx", ".jsx", ".html", ".htm", ".css", ".scss",
    ".json", ".csv", ".tsv", ".xml", ".yaml", ".yml", ".sql", ".sh", ".bat", ".ini", ".cfg",
    ".env", ".log", ".java", ".c", ".cpp", ".h", ".cs", ".go", ".rs", ".php", ".rb", ".swift", ".kt",
}


def decode_bytes_text(raw: bytes) -> str:
    for enc in ("utf-8", "utf-8-sig", "cp1251", "latin-1"):
        try:
            return raw.decode(enc)
        except Exception:
            continue
    return raw.decode("utf-8", errors="replace")


def extract_docx_text(raw: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(raw)) as zf:
        xml_bytes = zf.read("word/document.xml")
    root = ET.fromstring(xml_bytes)
    parts = []
    for p in root.iter():
        if p.tag.endswith("}p"):
            texts = [t.text for t in p.iter() if t.tag.endswith("}t") and t.text]
            if texts:
                parts.append("".join(texts))
    return "\n".join(parts)


def extract_xlsx_text(raw: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(raw)) as zf:
        shared = []
        if "xl/sharedStrings.xml" in zf.namelist():
            root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in root.iter():
                if si.tag.endswith("}si"):
                    shared.append("".join(t.text for t in si.iter() if t.tag.endswith("}t") and t.text))
        lines = []
        sheets = [n for n in sorted(zf.namelist()) if n.startswith("xl/worksheets/sheet") and n.endswith(".xml")]
        for sh in sheets[:5]:
            lines.append(f"--- Лист {os.path.basename(sh)} ---")
            sroot = ET.fromstring(zf.read(sh))
            for row in sroot.iter():
                if row.tag.endswith("}row"):
                    vals = []
                    for c in row:
                        if not c.tag.endswith("}c"):
                            continue
                        t = c.attrib.get("t")
                        v = next((el.text for el in c.iter() if el.tag.endswith("}v") and el.text is not None), "")
                        if t == "s" and v.isdigit() and int(v) < len(shared):
                            vals.append(shared[int(v)])
                        else:
                            vals.append(v)
                    if any(vals):
                        lines.append(" | ".join(vals))
        return "\n".join(lines)


def extract_pdf_text(raw: bytes) -> str:
    if PdfReader is None:
        return "[PDF прикреплён, но библиотека pypdf ещё не установлена — добавьте pypdf в requirements.txt]"
    reader = PdfReader(io.BytesIO(raw))
    chunks = []
    for i, page in enumerate(reader.pages[:80], 1):
        txt = (page.extract_text() or "").strip()
        if txt:
            chunks.append(f"--- Стр. {i} ---\n{txt}")
    return "\n\n".join(chunks) or "[В PDF не найден текстовый слой (возможно, это скан)]"


def parse_uploaded_files(file_list):
    images = []       # list of {name, mime, b64, data_url}
    text_docs = []    # list of {name, text}
    meta_summary = [] # list of display labels

    for f in file_list:
        if not f or not f.filename:
            continue
        raw = f.read()
        if len(raw) > MAX_FILE_BYTES:
            raise ValueError(f"Файл «{f.filename}» больше 10 МБ ({len(raw) / (1024 * 1024):.1f} МБ).")
        if not raw:
            continue

        fname = os.path.basename(f.filename)
        ext = os.path.splitext(fname)[1].lower()
        mime = (f.mimetype or "").lower()

        if mime.startswith("image/") or ext in IMAGE_EXTS:
            if not mime.startswith("image/"):
                mime = {
                    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
                    ".webp": "image/webp", ".gif": "image/gif",
                }.get(ext, "image/jpeg")
            b64 = base64.b64encode(raw).decode("ascii")
            images.append({"name": fname, "mime": mime, "b64": b64, "data_url": f"data:{mime};base64,{b64}"})
            meta_summary.append(f"🖼️ {fname}")
        else:
            try:
                if ext == ".pdf":
                    txt = extract_pdf_text(raw)
                elif ext == ".docx":
                    txt = extract_docx_text(raw)
                elif ext == ".xlsx":
                    txt = extract_xlsx_text(raw)
                elif ext == ".zip":
                    with zipfile.ZipFile(io.BytesIO(raw)) as zf:
                        names = zf.namelist()[:60]
                        txt = "Содержимое ZIP-архива:\n" + "\n".join(f"- {n}" for n in names)
                elif ext in TEXT_EXTS or mime.startswith("text/"):
                    txt = decode_bytes_text(raw)
                else:
                    # Пытаемся прочитать как текст, если не бинарник
                    sample = raw[:2048]
                    if b"\x00" in sample:
                        txt = f"[Бинарный файл {fname}, размер {len(raw):,} байт — текстовое содержимое недоступно]"
                    else:
                        txt = decode_bytes_text(raw)
            except Exception as exc:
                txt = f"[Не удалось разобрать файл {fname}: {exc}]"

            if len(txt) > 180000:
                txt = txt[:180000] + "\n... [текст обрезан до 180 000 символов]"
            text_docs.append({"name": fname, "text": txt})
            meta_summary.append(f"📎 {fname}")

    return images, text_docs, meta_summary


# ============================================================
# Генерация изображений (шлюз + резервный генератор)
# ============================================================

def extract_image_from_chat_json(res_json: dict):
    choices = res_json.get("choices") or []
    if not choices:
        return None
    msg = choices[0].get("message") or {}
    if isinstance(msg.get("images"), list) and msg["images"]:
        first = msg["images"][0]
        if isinstance(first, dict):
            url = (first.get("image_url") or {}).get("url") or first.get("url")
            if url:
                return url
    content = msg.get("content")
    if isinstance(content, list):
        for blk in content:
            if isinstance(blk, dict):
                if blk.get("type") == "image_url":
                    url = (blk.get("image_url") or {}).get("url")
                    if url:
                        return url
                if blk.get("b64_json"):
                    return f"data:image/png;base64,{blk['b64_json']}"
        content = "\n".join(str(b.get("text", "")) for b in content if isinstance(b, dict))
    if isinstance(content, str):
        m_data = re.search(r"(data:image/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+)", content)
        if m_data:
            return m_data.group(1)
        m_md = re.search(r"!\[[^\]]*\]\((https?://[^\s)]+)\)", content)
        if m_md:
            return m_md.group(1)
    return None


def generate_image_internal(prompt: str, size: str, img_model: str, cfg: dict):
    api_key = (cfg.get("api_key") or "").strip()
    urls = candidate_base_urls(cfg)
    eff_url = MODELS_CACHE.get("effective_url") or (urls[0] if urls else "")
    last_err = ""

    # 1) Пробуем /images/generations на основном шлюзе
    if api_key and eff_url:
        hdrs = api_headers(api_key)
        try:
            r = requests.post(
                f"{eff_url}/images/generations",
                headers=hdrs,
                json={"model": img_model, "prompt": prompt, "size": size, "n": 1},
                timeout=45,
            )
            if r.ok:
                items = r.json().get("data") or []
                if items:
                    url = items[0].get("url") or (f"data:image/png;base64,{items[0]['b64_json']}" if items[0].get("b64_json") else None)
                    if url:
                        return url, img_model, ""
            else:
                last_err = f"Шлюз HTTP {r.status_code}"
        except Exception as exc:
            last_err = str(exc)[:120]

    # 2) Резервный генератор на сервере Render (скачиваем на сервере → отдаём base64, работает в РФ без VPN)
    if cfg.get("enable_free_image_fallback", "1") == "1":
        w, h = 1024, 1024
        if size == "1024x1792":
            w, h = 768, 1280
        elif size == "1792x1024":
            w, h = 1280, 768
        seed = secrets.randbelow(999999)
        encoded = urllib.parse.quote(prompt[:600], safe="")
        fallback_url = f"https://image.pollinations.ai/prompt/{encoded}?width={w}&height={h}&seed={seed}&nologo=true"
        try:
            fr = requests.get(fallback_url, timeout=45)
            if fr.ok and fr.headers.get("content-type", "").startswith("image/") and len(fr.content) > 1000:
                ctype = fr.headers.get("content-type", "image/jpeg").split(";")[0]
                b64 = base64.b64encode(fr.content).decode("ascii")
                return f"data:{ctype};base64,{b64}", "Fed.ai Image (резерв)", ""
            last_err = f"Резервный генератор вернул HTTP {fr.status_code}"
        except Exception as exc:
            last_err = f"Резервный генератор недоступен: {str(exc)[:100]}"

    return None, img_model, last_err or "Шлюз не поддерживает генерацию картинок"


# ============================================================
# Авторизация, права и квоты
# ============================================================

def today_str() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def is_owner(email: str) -> bool:
    return (email or "").strip().lower() == OWNER_EMAIL.lower()


def current_user():
    uid = session.get("user_id")
    if not uid:
        return None
    db = get_db()
    try:
        row = db.fetchone("SELECT * FROM users WHERE id = ?", (uid,))
    finally:
        db.close()
    if not row:
        session.pop("user_id", None)
        return None
    row["is_owner"] = is_owner(row["email"])
    row["is_admin"] = bool(row["is_admin"] or row["is_owner"])
    if not row["is_admin"] and row["plan"] == "admin":
        row["plan"] = "basic"
    return row


def login_required(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        user = current_user()
        if not user:
            return jsonify({"error": "Требуется вход в аккаунт"}), 401
        return fn(user, *args, **kwargs)
    return wrapper


def admin_required(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        user = current_user()
        if not user or not user["is_admin"]:
            return jsonify({"error": "Доступ только для администратора"}), 403
        return fn(user, *args, **kwargs)
    return wrapper


def plan_rank(p: str) -> int:
    return {"basic": 1, "plus": 2, "pro": 3, "admin": 99}.get(p, 1)


def is_model_allowed(meta: dict, user: dict) -> bool:
    if user.get("is_admin") and user.get("plan") == "admin":
        return True
    return plan_rank(user.get("plan", "basic")) >= plan_rank(meta.get("min_plan", "pro"))


def get_model_quota(meta: dict, user: dict, plans: dict) -> int:
    if user.get("is_admin") and user.get("plan") == "admin":
        return 999999999
    eff = user.get("plan", "basic")
    if eff == "admin":
        eff = "pro"
    p = plans.get(eff, plans["basic"])
    return p["quotas"].get(meta.get("quota_bucket", "standard"), p["quotas"]["standard"])


def get_usage_map(user_id: str) -> dict:
    db = get_db()
    try:
        rows = db.fetchall("SELECT model_id, tokens_used FROM token_usage WHERE user_id = ? AND day = ?", (user_id, today_str()))
        return {r["model_id"]: int(r["tokens_used"]) for r in rows}
    finally:
        db.close()


def add_token_usage(user_id: str, model_id: str, tokens: int):
    db = get_db()
    try:
        db.execute(
            """
            INSERT INTO token_usage (user_id, day, model_id, tokens_used)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(user_id, day, model_id)
            DO UPDATE SET tokens_used = token_usage.tokens_used + excluded.tokens_used
            """,
            (user_id, today_str(), model_id, max(1, int(tokens))),
        )
        db.commit()
    finally:
        db.close()


def get_image_usage(user_id: str) -> int:
    db = get_db()
    try:
        row = db.fetchone("SELECT count_used FROM image_usage WHERE user_id = ? AND day = ?", (user_id, today_str()))
        return int(row["count_used"]) if row else 0
    finally:
        db.close()


def add_image_usage(user_id: str, inc: int = 1):
    db = get_db()
    try:
        db.execute(
            """
            INSERT INTO image_usage (user_id, day, count_used)
            VALUES (?, ?, ?)
            ON CONFLICT(user_id, day)
            DO UPDATE SET count_used = image_usage.count_used + excluded.count_used
            """,
            (user_id, today_str(), inc),
        )
        db.commit()
    finally:
        db.close()


def estimate_tokens(messages: list, reply_text: str = "", img_count: int = 0) -> int:
    chars = 0
    for m in messages:
        c = m.get("content", "")
        if isinstance(c, list):
            chars += sum(len(str(b.get("text", ""))) for b in c if isinstance(b, dict))
        else:
            chars += len(str(c))
    return max(25, int((chars + len(reply_text)) / 3.2) + len(messages) * 35 + img_count * 750)


def mask_secret(val: str) -> str:
    s = (val or "").strip()
    if not s:
        return ""
    return ("*" * len(s)) if len(s) <= 10 else f"{s[:6]}...{s[-4:]}"


init_db()


# ============================================================
# Маршруты API
# ============================================================

@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/auth/login", methods=["POST"])
def auth_login():
    ensure_owner_account()
    data = request.get_json(silent=True) or {}
    email = (data.get("email") or "").strip()
    password = data.get("password") or ""
    if not email or not password:
        return jsonify({"error": "Введите почту и пароль"}), 400
    db = get_db()
    try:
        row = db.fetchone("SELECT * FROM users WHERE lower(email) = ?", (email.lower(),))
    finally:
        db.close()
    if not row or not check_password_hash(row["password_hash"], password):
        return jsonify({"error": "Неверная почта или пароль"}), 401
    session["user_id"] = row["id"]
    return jsonify({"ok": True})


@app.route("/api/auth/register", methods=["POST"])
def auth_register():
    ensure_owner_account()
    data = request.get_json(silent=True) or {}
    email = (data.get("email") or "").strip()
    password = data.get("password") or ""
    if not email or "@" not in email:
        return jsonify({"error": "Введите корректный email"}), 400
    if len(password) < 6:
        return jsonify({"error": "Пароль должен быть не короче 6 символов"}), 400
    db = get_db()
    try:
        existing = db.fetchone("SELECT * FROM users WHERE lower(email) = ?", (email.lower(),))
        if existing:
            if is_owner(email) and check_password_hash(existing["password_hash"], password):
                session["user_id"] = existing["id"]
                return jsonify({"ok": True})
            return jsonify({"error": "Почта уже зарегистрирована. Нажмите «Вход»."}), 409
        uid = str(uuid.uuid4())
        db.execute(
            "INSERT INTO users (id, email, password_hash, plan, is_admin, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (uid, email, generate_password_hash(password), "basic", 0, datetime.now(timezone.utc).isoformat()),
        )
        db.commit()
    finally:
        db.close()
    session["user_id"] = uid
    return jsonify({"ok": True})


@app.route("/api/auth/logout", methods=["POST"])
def auth_logout():
    session.clear()
    return jsonify({"ok": True})


@app.route("/api/bootstrap")
def api_bootstrap():
    user = current_user()
    if not user:
        return jsonify({"authenticated": False, "version": APP_VERSION})

    cfg = get_settings()
    plans = build_plans(cfg)
    chat_models, image_models = fetch_models(cfg, force=False)
    usage_map = get_usage_map(user["id"])
    unlimited = bool(user["is_admin"] and user["plan"] == "admin")

    enriched = []
    for m in chat_models:
        enriched.append({
            **m,
            "allowed": is_model_allowed(m, user),
            "used_tokens": 0 if unlimited else usage_map.get(m["id"], 0),
            "quota_tokens": get_model_quota(m, user, plans),
            "unlimited": unlimited,
        })

    visible_plans = [plans["basic"], plans["plus"], plans["pro"]]
    if user["is_admin"]:
        visible_plans.append(plans["admin"])

    eff = plans.get(user["plan"], plans["basic"])
    return jsonify({
        "authenticated": True,
        "version": APP_VERSION,
        "user": {
            "id": user["id"],
            "email": user["email"],
            "plan": user["plan"],
            "is_admin": user["is_admin"],
            "is_owner": user["is_owner"],
        },
        "plans": visible_plans,
        "models": enriched,
        "image_models": image_models,
        "default_image_model": cfg.get("image_model", "gpt-image-1"),
        "image_quota": {
            "used": 0 if unlimited else get_image_usage(user["id"]),
            "limit": eff["image_limit"],
            "unlimited": unlimited,
        },
        "tbank": {
            "phone": cfg.get("tbank_phone", ""),
            "recipient": cfg.get("tbank_recipient", "Fed ai • Т-Банк"),
            "auto_approve": cfg.get("auto_approve_payments") == "1",
        },
    })


@app.route("/api/pay/tbank", methods=["POST"])
@login_required
def api_pay_tbank(user):
    data = request.get_json(silent=True) or {}
    target = (data.get("plan") or "").strip().lower()
    comment = (data.get("comment") or "").strip()[:120]

    if target == "basic":
        db = get_db()
        try:
            db.execute("UPDATE users SET plan = 'basic' WHERE id = ?", (user["id"],))
            db.commit()
        finally:
            db.close()
        return jsonify({"ok": True, "message": "Тариф переключён на Basic."})

    if target not in ("plus", "pro"):
        return jsonify({"error": "Некорректный тариф"}), 400

    cfg = get_settings()
    plans = build_plans(cfg)
    auto = cfg.get("auto_approve_payments") == "1"
    status = "approved" if auto else "pending"

    db = get_db()
    try:
        db.execute(
            "INSERT INTO payments (id, user_id, email, plan, amount_rub, comment, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (str(uuid.uuid4()), user["id"], user["email"], target, plans[target]["price_rub"], comment, status, datetime.now(timezone.utc).isoformat()),
        )
        if auto:
            db.execute("UPDATE users SET plan = ? WHERE id = ?", (target, user["id"]))
        db.commit()
    finally:
        db.close()

    msg = f"Тариф {target.upper()} активирован!" if auto else "Заявка отправлена! Админ подтвердит перевод и тариф включится."
    return jsonify({"ok": True, "status": status, "message": msg})


def call_gateway_chat(cfg: dict, model_id: str, api_messages: list, attached_images: list):
    api_key = (cfg.get("api_key") or "").strip()
    urls = candidate_base_urls(cfg)
    if MODELS_CACHE.get("effective_url") in urls:
        urls.remove(MODELS_CACHE["effective_url"])
        urls.insert(0, MODELS_CACHE["effective_url"])

    hdrs = api_headers(api_key)
    last_resp = None
    last_exc = None

    for base in urls:
        try:
            r = requests.post(
                f"{base}/chat/completions",
                headers=hdrs,
                json={"model": model_id, "messages": api_messages},
                timeout=90,
            )
            # Если /chat/completions отсутствует на этом URL — пробуем Anthropic /messages
            if r.status_code == 404 and "model" not in r.text.lower():
                anth_msgs = []
                for idx, m in enumerate(api_messages):
                    if m.get("role") == "system":
                        continue
                    role = "assistant" if m.get("role") == "assistant" else "user"
                    c = m.get("content", "")
                    if isinstance(c, list):
                        blocks = []
                        for blk in c:
                            if blk.get("type") == "text":
                                blocks.append({"type": "text", "text": blk.get("text", "")})
                            elif blk.get("type") == "image_url":
                                url_val = (blk.get("image_url") or {}).get("url", "")
                                if url_val.startswith("data:"):
                                    header, b64data = url_val.split(",", 1)
                                    mtype = header.split(";")[0].replace("data:", "")
                                    blocks.append({"type": "image", "source": {"type": "base64", "media_type": mtype, "data": b64data}})
                        anth_msgs.append({"role": role, "content": blocks})
                    else:
                        anth_msgs.append({"role": role, "content": str(c)})
                r = requests.post(
                    f"{base}/messages",
                    headers=hdrs,
                    json={"model": model_id, "max_tokens": 4096, "system": DRAW_SYSTEM_PROMPT, "messages": anth_msgs},
                    timeout=90,
                )

            if r.ok:
                MODELS_CACHE["effective_url"] = base
                return r, None
            last_resp = r
            # При 401/403/429 не перебираем дальше (проблема ключа или лимита)
            if r.status_code in (401, 403, 429):
                break
        except Exception as exc:
            last_exc = exc
            continue

    return last_resp, last_exc


@app.route("/api/chat", methods=["POST"])
@login_required
def api_chat(user):
    # Поддержка как multipart/form-data (с файлами и фото), так и JSON
    attached_images = []
    text_docs = []
    if request.content_type and "multipart/form-data" in request.content_type:
        requested_model = (request.form.get("model") or "").strip()
        try:
            history = json.loads(request.form.get("messages") or "[]")
        except Exception:
            history = []
        prompt_text = (request.form.get("prompt") or "").strip()
        try:
            attached_images, text_docs, _ = parse_uploaded_files(request.files.getlist("files"))
        except ValueError as ve:
            return jsonify({"error": str(ve)}), 400
    else:
        data = request.get_json(silent=True) or {}
        requested_model = (data.get("model") or "").strip()
        history = data.get("messages") or []
        prompt_text = ""

    if not history and not prompt_text and not attached_images and not text_docs:
        return jsonify({"error": "Пустое сообщение"}), 400

    cfg = get_settings()
    plans = build_plans(cfg)
    chat_models, _ = fetch_models(cfg, force=False)
    live_ids = MODELS_CACHE.get("live_ids") or []

    model_id = resolve_live_model_id(requested_model, live_ids) if requested_model else (chat_models[0]["id"])
    model_meta = next((m for m in chat_models if m["id"] == model_id), classify_model(model_id))

    if not is_model_allowed(model_meta, user):
        return jsonify({"error": f"Модель «{model_meta['label']}» доступна с тарифа {model_meta['min_plan'].upper()}."}), 403

    if attached_images and not model_meta.get("vision", True):
        return jsonify({"error": f"Модель «{model_meta['label']}» не поддерживает фото (Vision). Выберите любую другую модель."}), 400

    unlimited = bool(user["is_admin"] and user["plan"] == "admin")
    quota = get_model_quota(model_meta, user, plans)
    used_before = get_usage_map(user["id"]).get(model_id, 0)

    if not unlimited and used_before >= quota:
        return jsonify({"error": f"Квота для «{model_meta['label']}» исчерпана ({used_before:,} / {quota:,})."}), 429

    # Собираем сообщения для API
    api_messages = [{"role": "system", "content": DRAW_SYSTEM_PROMPT}]
    for m in history:
        role = "assistant" if m.get("role") == "assistant" else "user"
        api_messages.append({"role": role, "content": str(m.get("content", ""))})

    # Если передан multipart-запрос, прикрепляем текст файлов и картинки к последнему сообщению пользователя
    if request.content_type and "multipart/form-data" in request.content_type:
        full_user_text = prompt_text or ("Проанализируй прикреплённые материалы." if (attached_images or text_docs) else "")
        for doc in text_docs:
            full_user_text += f"\n\n[Файл: {doc['name']}]\n{doc['text']}\n[/Файл]"

        if attached_images:
            content_blocks = [{"type": "text", "text": full_user_text}]
            for img in attached_images:
                content_blocks.append({"type": "image_url", "image_url": {"url": img["data_url"]}})
            api_messages.append({"role": "user", "content": content_blocks})
        else:
            api_messages.append({"role": "user", "content": full_user_text})

    api_key = (cfg.get("api_key") or "").strip()
    reply_text = ""
    image_url = None
    actual_tokens = None

    if api_key:
        r, exc = call_gateway_chat(cfg, model_id, api_messages, attached_images)
        if exc and r is None:
            return jsonify({"error": f"Сбой соединения со шлюзом (проверены основной и резервный URL): {exc}"}), 502
        if r is None or not r.ok:
            code = r.status_code if r is not None else 502
            body = (r.text[:220] if r is not None else "")
            if code == 429:
                return jsonify({"error": "Превышен лимит шлюза (до 10 запросов в минуту). Подождите 5–10 секунд и повторите."}), 429
            return jsonify({"error": f"Ошибка шлюза ({code}) для «{model_id}»: {body}"}), 502

        j = r.json()
        image_url = extract_image_from_chat_json(j)
        if "choices" in j and j["choices"]:
            c = j["choices"][0].get("message", {}).get("content", "")
            reply_text = "\n".join(b.get("text", "") for b in c if isinstance(b, dict) and b.get("type") == "text") if isinstance(c, list) else str(c or "")
        elif "content" in j and isinstance(j["content"], list):
            reply_text = "".join(b.get("text", "") for b in j["content"] if isinstance(b, dict) and b.get("type") == "text")

        uobj = j.get("usage") or {}
        if "total_tokens" in uobj:
            actual_tokens = int(uobj["total_tokens"])
        elif "input_tokens" in uobj or "output_tokens" in uobj:
            actual_tokens = int(uobj.get("input_tokens", 0)) + int(uobj.get("output_tokens", 0))
    else:
        reply_text = (
            f"[{model_meta['label']} • {user['plan'].upper()}]\n"
            f"API-ключ ещё не вставлен. Откройте меню → Admin panel → «API-ключи», вставьте ключ от tokify.sale и сохраните."
        )

    # Автоматическая генерация картинки, если модель сама решила нарисовать через [[DRAW: ...]]
    draw_match = re.search(r"\[\[DRAW:\s*(.+?)\]\]", reply_text, flags=re.DOTALL | re.IGNORECASE)
    img_used_val = None
    if draw_match and not image_url:
        draw_prompt = draw_match.group(1).strip()
        reply_text = re.sub(r"\[\[DRAW:\s*.+?\]\]", "", reply_text, flags=re.DOTALL | re.IGNORECASE).strip()
        eff_plan = plans.get(user["plan"], plans["basic"])
        cur_img_used = get_image_usage(user["id"])
        if unlimited or cur_img_used < eff_plan["image_limit"]:
            gen_url, _, gen_err = generate_image_internal(draw_prompt, "1024x1024", cfg.get("image_model", "gpt-image-1"), cfg)
            if gen_url:
                image_url = gen_url
                if not unlimited:
                    add_image_usage(user["id"], 1)
                    img_used_val = cur_img_used + 1
            elif gen_err:
                reply_text = (reply_text + f"\n\n(Не удалось сгенерировать изображение: {gen_err})").strip()
        else:
            reply_text = (reply_text + "\n\n(Дневной лимит генерации картинок исчерпан.)").strip()

    spent = actual_tokens if (actual_tokens and actual_tokens > 0) else estimate_tokens(api_messages, reply_text, len(attached_images))
    if not unlimited:
        add_token_usage(user["id"], model_id, spent)

    return jsonify({
        "reply": reply_text or ("Готово!" if image_url else "Пустой ответ."),
        "image_url": image_url,
        "used_tokens": 0 if unlimited else (used_before + spent),
        "quota_tokens": quota,
        "unlimited": unlimited,
        "image_used": img_used_val,
    })


@app.route("/api/generate-image", methods=["POST"])
@login_required
def api_generate_image(user):
    data = request.get_json(silent=True) or {}
    prompt = (data.get("prompt") or "").strip()
    size = (data.get("size") or "1024x1024").strip()
    if size not in ("1024x1024", "1024x1792", "1792x1024"):
        size = "1024x1024"
    if not prompt:
        return jsonify({"error": "Введите описание картинки"}), 400

    cfg = get_settings()
    plans = build_plans(cfg)
    unlimited = bool(user["is_admin"] and user["plan"] == "admin")
    eff = plans.get(user["plan"], plans["basic"])
    img_limit = eff["image_limit"]
    img_used = get_image_usage(user["id"])

    if not unlimited and img_used >= img_limit:
        return jsonify({"error": f"Лимит картинок исчерпан ({img_used}/{img_limit})."}), 429

    img_model = (data.get("model") or cfg.get("image_model") or "gpt-image-1").strip()
    image_url, used_model, err = generate_image_internal(prompt, size, img_model, cfg)
    if not image_url:
        return jsonify({"error": f"Не удалось создать картинку: {err}"}), 502

    if not unlimited:
        add_image_usage(user["id"], 1)

    return jsonify({
        "ok": True,
        "image_url": image_url,
        "model": used_model,
        "used": 0 if unlimited else (img_used + 1),
        "limit": img_limit,
        "unlimited": unlimited,
    })


# ============================================================
# Админ-панель API
# ============================================================

@app.route("/api/admin/state", methods=["GET"])
@admin_required
def api_admin_state(admin_user):
    db = get_db()
    try:
        users = db.fetchall("SELECT id, email, plan, is_admin, created_at FROM users ORDER BY created_at DESC")
        payments = db.fetchall("SELECT * FROM payments ORDER BY created_at DESC LIMIT 40")
        cfg = get_settings(db)
        db_kind = db.kind
    finally:
        db.close()

    for u in users:
        u["is_owner"] = is_owner(u["email"])
        u["is_admin"] = bool(u["is_admin"] or u["is_owner"])

    safe_cfg = dict(cfg)
    safe_cfg["api_key_masked"] = mask_secret(cfg.get("api_key", ""))
    safe_cfg["api_key"] = ""

    active_url = get_active_db_url()
    db_label = DEFAULT_SQLITE_PATH
    if active_url:
        p = urlparse(active_url)
        db_label = f"{p.scheme}://{p.hostname or ''}{p.path or ''}"

    return jsonify({
        "users": users,
        "payments": payments,
        "settings": safe_cfg,
        "db_info": {"engine": db_kind, "label": db_label},
        "cache_info": {"status": MODELS_CACHE["status"], "live_count": MODELS_CACHE["live_count"]},
    })


@app.route("/api/admin/settings", methods=["POST"])
@admin_required
def api_admin_settings(admin_user):
    data = request.get_json(silent=True) or {}
    updates = {}

    for url_key in ("api_base_url", "api_backup_url"):
        if url_key in data:
            url = (data.get(url_key) or "").strip().rstrip("/")
            if url and not url.startswith(("http://", "https://")):
                return jsonify({"error": f"{url_key} должен начинаться с https:// или http://"}), 400
            updates[url_key] = url

    if (data.get("api_key") or "").strip():
        updates["api_key"] = data["api_key"].strip()

    for f in (
        "image_model", "tbank_phone", "tbank_recipient", "price_plus", "price_pro",
        "quota_basic_standard", "quota_basic_restricted", "quota_plus_standard",
        "quota_plus_opus", "quota_plus_astra", "quota_plus_carbon",
        "quota_pro_standard", "quota_pro_fable", "img_limit_basic", "img_limit_plus", "img_limit_pro",
    ):
        if f in data and data[f] is not None and str(data[f]).strip() != "":
            updates[f] = str(data[f]).strip()

    if "auto_approve_payments" in data:
        updates["auto_approve_payments"] = "1" if data["auto_approve_payments"] else "0"
    if "enable_free_image_fallback" in data:
        updates["enable_free_image_fallback"] = "1" if data["enable_free_image_fallback"] else "0"

    if updates:
        set_settings(updates)
        if any(k in updates for k in ("api_key", "api_base_url", "api_backup_url", "image_model")):
            MODELS_CACHE["ts"] = 0.0
            fetch_models(get_settings(), force=True)

    return jsonify({"ok": True, "message": "Настройки сохранены!", "cache_status": MODELS_CACHE["status"]})


@app.route("/api/admin/refresh-models", methods=["POST"])
@admin_required
def api_admin_refresh_models(admin_user):
    fetch_models(get_settings(), force=True)
    return jsonify({"ok": True, "status": MODELS_CACHE["status"]})


@app.route("/api/admin/set-user", methods=["POST"])
@admin_required
def api_admin_set_user(admin_user):
    data = request.get_json(silent=True) or {}
    target_email = (data.get("email") or admin_user["email"]).strip().lower()
    new_plan = data.get("plan")
    new_is_admin = data.get("is_admin")

    db = get_db()
    try:
        row = db.fetchone("SELECT * FROM users WHERE lower(email) = ?", (target_email,))
        if not row:
            return jsonify({"error": "Пользователь не найден"}), 404
        target_owner = is_owner(row["email"])
        if target_owner and not admin_user["is_owner"]:
            return jsonify({"error": "Нельзя менять аккаунт главного владельца"}), 403

        plan_to_set = (new_plan or row["plan"]).strip().lower()
        if plan_to_set not in ("basic", "plus", "pro", "admin"):
            return jsonify({"error": "Некорректный тариф"}), 400

        if new_is_admin is None:
            admin_flag = 1 if (row["is_admin"] or target_owner or plan_to_set == "admin") else 0
        else:
            admin_flag = 1 if (bool(new_is_admin) or target_owner) else 0

        if not admin_flag and plan_to_set == "admin":
            plan_to_set = "pro"

        db.execute("UPDATE users SET plan = ?, is_admin = ? WHERE id = ?", (plan_to_set, admin_flag, row["id"]))
        db.commit()
    finally:
        db.close()

    return jsonify({"ok": True, "message": f"{target_email} → {plan_to_set.upper()}" + (" (Админ)" if admin_flag else "")})


@app.route("/api/admin/create-user", methods=["POST"])
@admin_required
def api_admin_create_user(admin_user):
    data = request.get_json(silent=True) or {}
    email = (data.get("email") or "").strip()
    password = data.get("password") or ""
    plan = (data.get("plan") or "basic").strip().lower()
    make_admin = bool(data.get("is_admin")) or (plan == "admin")
    if not email or "@" not in email:
        return jsonify({"error": "Введите корректный email"}), 400
    if len(password) < 6:
        return jsonify({"error": "Пароль от 6 символов"}), 400
    db = get_db()
    try:
        if db.fetchone("SELECT id FROM users WHERE lower(email) = ?", (email.lower(),)):
            return jsonify({"error": "Пользователь уже существует"}), 409
        db.execute(
            "INSERT INTO users (id, email, password_hash, plan, is_admin, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (str(uuid.uuid4()), email, generate_password_hash(password), plan if plan in ("basic", "plus", "pro", "admin") else "basic", 1 if make_admin else 0, datetime.now(timezone.utc).isoformat()),
        )
        db.commit()
    finally:
        db.close()
    return jsonify({"ok": True, "message": f"Создан аккаунт {email}"})


@app.route("/api/admin/delete-user", methods=["POST"])
@admin_required
def api_admin_delete_user(admin_user):
    data = request.get_json(silent=True) or {}
    target = (data.get("email") or "").strip().lower()
    if is_owner(target):
        return jsonify({"error": "Нельзя удалить главного владельца"}), 403
    if target == admin_user["email"].lower():
        return jsonify({"error": "Нельзя удалить свой аккаунт"}), 400
    db = get_db()
    try:
        row = db.fetchone("SELECT id FROM users WHERE lower(email) = ?", (target,))
        if not row:
            return jsonify({"error": "Пользователь не найден"}), 404
        db.execute("DELETE FROM token_usage WHERE user_id = ?", (row["id"],))
        db.execute("DELETE FROM image_usage WHERE user_id = ?", (row["id"],))
        db.execute("DELETE FROM users WHERE id = ?", (row["id"],))
        db.commit()
    finally:
        db.close()
    return jsonify({"ok": True, "message": f"Удалён {target}"})


@app.route("/api/admin/reset-usage", methods=["POST"])
@admin_required
def api_admin_reset_usage(admin_user):
    data = request.get_json(silent=True) or {}
    target = (data.get("email") or admin_user["email"]).strip().lower()
    db = get_db()
    try:
        row = db.fetchone("SELECT id FROM users WHERE lower(email) = ?", (target,))
        if row:
            db.execute("DELETE FROM token_usage WHERE user_id = ? AND day = ?", (row["id"], today_str()))
            db.execute("DELETE FROM image_usage WHERE user_id = ? AND day = ?", (row["id"], today_str()))
            db.commit()
    finally:
        db.close()
    return jsonify({"ok": True, "message": f"Квота сброшена для {target}"})


@app.route("/api/admin/payment-action", methods=["POST"])
@admin_required
def api_admin_payment_action(admin_user):
    data = request.get_json(silent=True) or {}
    pid = (data.get("payment_id") or "").strip()
    action = (data.get("action") or "").strip().lower()
    if action not in ("approve", "reject"):
        return jsonify({"error": "Некорректное действие"}), 400
    db = get_db()
    try:
        pay = db.fetchone("SELECT * FROM payments WHERE id = ?", (pid,))
        if not pay:
            return jsonify({"error": "Заявка не найдена"}), 404
        db.execute("UPDATE payments SET status = ? WHERE id = ?", ("approved" if action == "approve" else "rejected", pid))
        if action == "approve":
            db.execute("UPDATE users SET plan = ? WHERE id = ?", (pay["plan"], pay["user_id"]))
        db.commit()
    finally:
        db.close()
    return jsonify({"ok": True, "message": "Оплата подтверждена!" if action == "approve" else "Заявка отклонена."})


@app.route("/api/admin/database", methods=["POST"])
@admin_required
def api_admin_database(admin_user):
    data = request.get_json(silent=True) or {}
    new_url = (data.get("database_url") or "").strip()
    if new_url and not new_url.startswith(("postgres://", "postgresql://", "sqlite://")):
        return jsonify({"error": "Укажите postgresql://... или оставьте пустым для SQLite"}), 400

    old_db = get_db()
    try:
        old_users = old_db.fetchall("SELECT * FROM users")
        old_settings = old_db.fetchall("SELECT * FROM settings")
    finally:
        old_db.close()

    try:
        test_db = get_db(custom_url=new_url)
        create_tables(test_db)
        for u in old_users:
            test_db.execute(
                "INSERT INTO users (id, email, password_hash, plan, is_admin, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(email) DO NOTHING",
                (u["id"], u["email"], u["password_hash"], u["plan"], u["is_admin"], u["created_at"]),
            )
        for s in old_settings:
            test_db.execute(
                "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (s["key"], s["value"]),
            )
        test_db.commit()
        ensure_owner_account(test_db)
        engine = test_db.kind
        test_db.close()
    except Exception as exc:
        return jsonify({"error": f"Ошибка подключения к БД: {exc}"}), 400

    cfg = load_runtime_config()
    cfg["database_url"] = new_url
    save_runtime_config(cfg)
    return jsonify({"ok": True, "message": f"База подключена ({engine.upper()}), данные перенесены!"})


@app.route("/api/admin/backup", methods=["GET"])
@admin_required
def api_admin_backup(admin_user):
    db = get_db()
    try:
        dump = {
            "exported_at": datetime.now(timezone.utc).isoformat(),
            "users": db.fetchall("SELECT * FROM users"),
            "settings": db.fetchall("SELECT * FROM settings"),
            "payments": db.fetchall("SELECT * FROM payments"),
        }
    finally:
        db.close()
    return Response(
        json.dumps(dump, ensure_ascii=False, indent=2),
        mimetype="application/json",
        headers={"Content-Disposition": "attachment; filename=fed_ai_backup.json"},
    )


@app.route("/api/admin/restore", methods=["POST"])
@admin_required
def api_admin_restore(admin_user):
    data = request.get_json(silent=True) or {}
    db = get_db()
    try:
        for u in (data.get("users") or []):
            if u.get("email") and u.get("password_hash"):
                db.execute(
                    "INSERT INTO users (id, email, password_hash, plan, is_admin, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(email) DO UPDATE SET plan = excluded.plan, is_admin = excluded.is_admin",
                    (u.get("id") or str(uuid.uuid4()), u["email"], u["password_hash"], u.get("plan", "basic"), 1 if (u.get("is_admin") or is_owner(u["email"])) else 0, u.get("created_at") or datetime.now(timezone.utc).isoformat()),
                )
        for s in (data.get("settings") or []):
            if s.get("key") is not None:
                db.execute("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", (s["key"], str(s.get("value", ""))))
        db.commit()
        ensure_owner_account(db)
    finally:
        db.close()
    MODELS_CACHE["ts"] = 0.0
    return jsonify({"ok": True, "message": "Бэкап восстановлен!"})


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", 5000)))
