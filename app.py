import json
import os
import re
import secrets
import sqlite3
import ssl
import time
import uuid
from datetime import datetime, timezone
from functools import wraps
from urllib.parse import parse_qs, unquote, urlparse

from flask import Flask, Response, jsonify, render_template, request, session
import pg8000.dbapi as pg8000
import requests
from werkzeug.security import check_password_hash, generate_password_hash

app = Flask(__name__)

# Конфиг и локальное хранилище (устойчиво к read-only директориям на Render)
DATA_DIR = os.environ.get("DATA_DIR", "/tmp/fed_ai_data")
os.makedirs(DATA_DIR, exist_ok=True)
RUNTIME_CONFIG_PATH = os.path.join(DATA_DIR, "runtime_config.json")
DEFAULT_SQLITE_PATH = os.environ.get("DB_PATH", os.path.join(DATA_DIR, "fed_ai.db"))

OWNER_EMAIL = "washy20011@gmail.com"
OWNER_DEFAULT_PASSWORD = os.environ.get("ADMIN_PASSWORD", "1z2x3c4v5b6n7M$")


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
if not os.environ.get("SECRET_KEY"):
    if not _boot_cfg.get("secret_key"):
        _boot_cfg["secret_key"] = secrets.token_hex(32)
        save_runtime_config(_boot_cfg)
    app.secret_key = _boot_cfg["secret_key"]
else:
    app.secret_key = os.environ["SECRET_KEY"]

app.config["SESSION_COOKIE_HTTPONLY"] = True
app.config["SESSION_COOKIE_SAMESITE"] = "Lax"
app.config["SESSION_COOKIE_SECURE"] = os.environ.get("COOKIE_SECURE", "0") == "1"


# ============================================================
# Универсальный слой БД (SQLite + PostgreSQL через pg8000)
# ============================================================

def get_active_db_url() -> str:
    cfg = load_runtime_config()
    return (cfg.get("database_url") or os.environ.get("DATABASE_URL") or "").strip()


class DBConn:
    def __init__(self, db_url: str = ""):
        self.db_url = (db_url or "").strip()
        if self.db_url.startswith(("postgres://", "postgresql://")):
            self.kind = "postgres"
            parsed = urlparse(self.db_url)
            qs = parse_qs(parsed.query)
            sslmode = (qs.get("sslmode", ["prefer"])[0] or "prefer").lower()
            host = parsed.hostname or "localhost"
            port = int(parsed.port or 5432)
            user = unquote(parsed.username or "")
            password = unquote(parsed.password or "")
            database = unquote((parsed.path or "/postgres").lstrip("/"))

            kwargs = {
                "user": user,
                "password": password,
                "host": host,
                "port": port,
                "database": database,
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
        # Безопасный откат на SQLite, если внешняя БД временно недоступна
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
    "api_base_url": (os.environ.get("API_BASE_URL") or "https://api.gym-rat.online/v1").rstrip("/"),
    "api_key": (os.environ.get("API_KEY") or os.environ.get("OPENAI_API_KEY") or "").strip(),
    "image_model": os.environ.get("IMAGE_MODEL", "gpt-image-1"),
    "tbank_phone": os.environ.get("TBANK_PHONE", "+7 (999) 000-00-00"),
    "tbank_recipient": os.environ.get("TBANK_RECIPIENT", "Fed ai • Т-Банк"),
    "auto_approve_payments": "0",
    "price_plus": "100",
    "price_pro": "250",
    "quota_basic_standard": "60000",
    "quota_basic_restricted": "8000",
    "quota_plus_standard": "180000",
    "quota_plus_opus": "120000",
    "quota_plus_astra": "22000",
    "quota_plus_carbon": "25000",
    "quota_pro_standard": "600000",
    "quota_pro_fable": "45000",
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
# Тарифы, модели и кэш /v1/models
# ============================================================

def build_plans(cfg: dict) -> dict:
    def _int(key, fallback):
        try:
            return max(0, int(cfg.get(key, fallback)))
        except Exception:
            return fallback

    p_plus = _int("price_plus", 100)
    p_pro = _int("price_pro", 250)

    return {
        "basic": {
            "id": "basic",
            "name": "Basic",
            "price_rub": 0,
            "price_label": "$0 / 0 ₽",
            "description": "DeepSeek 4.1 Flash, GLM 5.3 Flash, Sonnet 5.5 + ограниченные лимиты на Opus 5.5 и GPT-6 Sol.",
            "image_limit": _int("img_limit_basic", 3),
            "quotas": {
                "standard": _int("quota_basic_standard", 60000),
                "basic_restricted": _int("quota_basic_restricted", 8000),
                "plus_opus": _int("quota_basic_restricted", 8000),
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
            "description": "Весь Basic + обычный лимит Opus 5.5, вся линейка GPT (лимит на Astra), Gemini 4 Neon/Carbon и все китайские модели.",
            "image_limit": _int("img_limit_plus", 20),
            "quotas": {
                "standard": _int("quota_plus_standard", 180000),
                "basic_restricted": _int("quota_plus_standard", 180000),
                "plus_opus": _int("quota_plus_opus", 120000),
                "plus_astra": _int("quota_plus_astra", 22000),
                "plus_carbon": _int("quota_plus_carbon", 25000),
                "pro_fable": 0,
            },
        },
        "pro": {
            "id": "pro",
            "name": "Pro",
            "price_rub": p_pro,
            "price_label": f"{p_pro} ₽",
            "description": "Все модели из ключа с высокими лимитами (умеренный лимит на Fable 5.1 и 5.2).",
            "image_limit": _int("img_limit_pro", 80),
            "quotas": {
                "standard": _int("quota_pro_standard", 600000),
                "basic_restricted": _int("quota_pro_standard", 600000),
                "plus_opus": int(_int("quota_pro_standard", 600000) * 0.75),
                "plus_astra": int(_int("quota_pro_standard", 600000) * 0.45),
                "plus_carbon": int(_int("quota_pro_standard", 600000) * 0.45),
                "pro_fable": _int("quota_pro_fable", 45000),
            },
        },
        "admin": {
            "id": "admin",
            "name": "Admin",
            "price_rub": 0,
            "price_label": "Безлимит",
            "description": "Полный доступ ко всем моделям и генерации картинок без ограничений.",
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


CURATED_MODELS = [
    {"id": "deepseek-v4.1-flash", "label": "DeepSeek V4.1 Flash", "group": "Basic", "min_plan": "basic", "quota_bucket": "standard", "is_image": False},
    {"id": "glm-5.3-flash", "label": "GLM 5.3 Flash", "group": "Basic", "min_plan": "basic", "quota_bucket": "standard", "is_image": False},
    {"id": "claude-sonnet-5.5", "label": "Claude Sonnet 5.5", "group": "Basic", "min_plan": "basic", "quota_bucket": "standard", "is_image": False},
    {"id": "claude-opus-5.5", "label": "Claude Opus 5.5", "group": "Basic / Plus", "min_plan": "basic", "quota_bucket": "plus_opus", "is_image": False},
    {"id": "gpt-6-sol", "label": "GPT-6 Sol", "group": "Basic / Plus", "min_plan": "basic", "quota_bucket": "basic_restricted", "is_image": False},
    {"id": "gpt-6.1-sol", "label": "GPT-6.1 Sol", "group": "Plus • GPT", "min_plan": "plus", "quota_bucket": "standard", "is_image": False},
    {"id": "gpt-6.1-terra", "label": "GPT-6.1 Terra", "group": "Plus • GPT", "min_plan": "plus", "quota_bucket": "standard", "is_image": False},
    {"id": "gpt-6.2-sol", "label": "GPT-6.2 Sol", "group": "Plus • GPT", "min_plan": "plus", "quota_bucket": "standard", "is_image": False},
    {"id": "gpt-6-astra", "label": "GPT-6 Astra", "group": "Plus • GPT (Лимит)", "min_plan": "plus", "quota_bucket": "plus_astra", "is_image": False},
    {"id": "gpt-6.2-astra", "label": "GPT-6.2 Astra", "group": "Plus • GPT (Лимит)", "min_plan": "plus", "quota_bucket": "plus_astra", "is_image": False},
    {"id": "gemini-4-neon", "label": "Gemini 4 Neon", "group": "Plus • Gemini", "min_plan": "plus", "quota_bucket": "standard", "is_image": False},
    {"id": "gemini-4-carbon", "label": "Gemini 4 Carbon", "group": "Plus • Gemini (Лимит)", "min_plan": "plus", "quota_bucket": "plus_carbon", "is_image": False},
    {"id": "glm-5.3", "label": "GLM 5.3", "group": "Plus • Китайские", "min_plan": "plus", "quota_bucket": "standard", "is_image": False},
    {"id": "kimi-k3", "label": "Kimi K3", "group": "Plus • Китайские", "min_plan": "plus", "quota_bucket": "standard", "is_image": False},
    {"id": "qwen-3.8", "label": "Qwen 3.8", "group": "Plus • Китайские", "min_plan": "plus", "quota_bucket": "standard", "is_image": False},
    {"id": "fable-5.1", "label": "Fable 5.1", "group": "Pro • Fable (Лимит)", "min_plan": "pro", "quota_bucket": "pro_fable", "is_image": False},
    {"id": "fable-5.2", "label": "Fable 5.2", "group": "Pro • Fable (Лимит)", "min_plan": "pro", "quota_bucket": "pro_fable", "is_image": False},
    {"id": "gemini-4-argon", "label": "Gemini 4 Argon", "group": "Pro", "min_plan": "pro", "quota_bucket": "standard", "is_image": False},
    {"id": "grok-4.7", "label": "Grok 4.7", "group": "Pro", "min_plan": "pro", "quota_bucket": "standard", "is_image": False},
]

IMAGE_KEYWORDS = ("dall-e", "gpt-image", "imagen", "flux", "midjourney", "sdxl", "stable-diffusion", "ideogram", "image-gen", "recraft")
SKIP_KEYWORDS = ("whisper", "tts-", "embedding", "moderation", "sora", "veo")

MODELS_CACHE = {
    "ts": 0.0,
    "key_hash": "",
    "models": [],
    "image_models": [],
    "last_status": "Не проверялось",
    "live_count": 0,
}
CACHE_TTL_SEC = 300


def is_image_model_id(mid: str) -> bool:
    low = mid.lower()
    return any(k in low for k in IMAGE_KEYWORDS)


def classify_model(mid: str) -> dict:
    low = mid.lower()
    for item in CURATED_MODELS:
        if item["id"].lower() == low:
            return dict(item)

    if is_image_model_id(mid):
        return {"id": mid, "label": mid, "group": "Картинки", "min_plan": "basic", "quota_bucket": "standard", "is_image": True}
    if "deepseek" in low and "4.1" in low and "flash" in low:
        return {"id": mid, "label": mid, "group": "Basic", "min_plan": "basic", "quota_bucket": "standard", "is_image": False}
    if "glm" in low and "5.3" in low and "flash" in low:
        return {"id": mid, "label": mid, "group": "Basic", "min_plan": "basic", "quota_bucket": "standard", "is_image": False}
    if "sonnet" in low and "5.5" in low:
        return {"id": mid, "label": mid, "group": "Basic", "min_plan": "basic", "quota_bucket": "standard", "is_image": False}
    if "opus" in low and "5.5" in low:
        return {"id": mid, "label": mid, "group": "Basic / Plus", "min_plan": "basic", "quota_bucket": "plus_opus", "is_image": False}
    if "gpt-6-sol" in low:
        return {"id": mid, "label": mid, "group": "Basic / Plus", "min_plan": "basic", "quota_bucket": "basic_restricted", "is_image": False}
    if "fable" in low and any(v in low for v in ("5.1", "5.2", "5-1", "5-2")):
        return {"id": mid, "label": mid, "group": "Pro • Fable (Лимит)", "min_plan": "pro", "quota_bucket": "pro_fable", "is_image": False}
    if "gpt" in low:
        if "astra" in low and any(v in low for v in ("6.2", "6-2", "6-astra")):
            return {"id": mid, "label": mid, "group": "Plus • GPT (Лимит)", "min_plan": "plus", "quota_bucket": "plus_astra", "is_image": False}
        return {"id": mid, "label": mid, "group": "Plus • GPT", "min_plan": "plus", "quota_bucket": "standard", "is_image": False}
    if "gemini" in low:
        if "carbon" in low:
            return {"id": mid, "label": mid, "group": "Plus • Gemini (Лимит)", "min_plan": "plus", "quota_bucket": "plus_carbon", "is_image": False}
        if "neon" in low:
            return {"id": mid, "label": mid, "group": "Plus • Gemini", "min_plan": "plus", "quota_bucket": "standard", "is_image": False}
        return {"id": mid, "label": mid, "group": "Pro", "min_plan": "pro", "quota_bucket": "standard", "is_image": False}
    if any(k in low for k in ("deepseek", "glm", "qwen", "kimi", "k2", "k3", "yi-", "baichuan", "doubao", "minimax")):
        return {"id": mid, "label": mid, "group": "Plus • Китайские", "min_plan": "plus", "quota_bucket": "standard", "is_image": False}
    return {"id": mid, "label": mid, "group": "Pro", "min_plan": "pro", "quota_bucket": "standard", "is_image": False}


def fetch_models(cfg: dict, force: bool = False):
    api_url = (cfg.get("api_base_url") or "").rstrip("/")
    api_key = (cfg.get("api_key") or "").strip()
    cache_sig = f"{api_url}|{api_key}"
    now = time.time()

    if not force and MODELS_CACHE["models"] and MODELS_CACHE["key_hash"] == cache_sig and (now - MODELS_CACHE["ts"] < CACHE_TTL_SEC):
        return MODELS_CACHE["models"], MODELS_CACHE["image_models"]

    base_map = {m["id"]: dict(m) for m in CURATED_MODELS}
    image_models = []
    default_img = (cfg.get("image_model") or "gpt-image-1").strip()
    if default_img:
        image_models.append({"id": default_img, "label": default_img})

    live_count = 0
    status_msg = "Ключ не указан — используются встроенные модели"

    if api_key and api_url:
        try:
            resp = requests.get(
                f"{api_url}/models",
                headers={"Authorization": f"Bearer {api_key}", "x-api-key": api_key},
                timeout=6,
            )
            if resp.ok:
                payload = resp.json()
                raw_list = payload.get("data", []) if isinstance(payload, dict) else (payload if isinstance(payload, list) else [])
                live_chat = {}
                seen_img = {x["id"] for x in image_models}
                for item in raw_list:
                    mid = item.get("id") if isinstance(item, dict) else str(item)
                    if not mid:
                        continue
                    low = mid.lower()
                    if any(sk in low for sk in SKIP_KEYWORDS):
                        continue
                    live_count += 1
                    meta = classify_model(mid)
                    if meta["is_image"]:
                        if mid not in seen_img:
                            image_models.append({"id": mid, "label": mid})
                            seen_img.add(mid)
                    else:
                        live_chat[mid] = meta
                for k, v in base_map.items():
                    if k not in live_chat:
                        live_chat[k] = v
                base_map = live_chat
                status_msg = f"OK • загружено моделей из ключа: {live_count}"
            else:
                status_msg = f"Ошибка шлюза HTTP {resp.status_code}"
        except Exception as exc:
            status_msg = f"Ошибка соединения: {str(exc)[:100]}"

    # Гарантируем популярные image-варианты в выпадающем списке картинок
    for fallback_img in ("gpt-image-1", "dall-e-3", "flux", "imagen-3"):
        if not any(x["id"] == fallback_img for x in image_models):
            image_models.append({"id": fallback_img, "label": fallback_img})

    chat_models = list(base_map.values())
    MODELS_CACHE.update({
        "ts": now,
        "key_hash": cache_sig,
        "models": chat_models,
        "image_models": image_models,
        "last_status": status_msg,
        "live_count": live_count,
    })
    return chat_models, image_models


# ============================================================
# Хелперы авторизации, прав и квот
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
            return jsonify({"error": "Доступ запрещён: требуются права администратора"}), 403
        return fn(user, *args, **kwargs)
    return wrapper


def plan_rank(plan_id: str) -> int:
    return {"basic": 1, "plus": 2, "pro": 3, "admin": 99}.get(plan_id, 1)


def is_model_allowed(model_meta: dict, user: dict) -> bool:
    if user.get("is_admin") and user.get("plan") == "admin":
        return True
    return plan_rank(user.get("plan", "basic")) >= plan_rank(model_meta.get("min_plan", "pro"))


def get_model_quota(model_meta: dict, user: dict, plans: dict) -> int:
    if user.get("is_admin") and user.get("plan") == "admin":
        return 999999999
    eff = user.get("plan", "basic")
    if eff == "admin":
        eff = "pro"
    p = plans.get(eff, plans["basic"])
    return p["quotas"].get(model_meta.get("quota_bucket", "standard"), p["quotas"]["standard"])


def get_usage_map(user_id: str) -> dict:
    db = get_db()
    try:
        rows = db.fetchall(
            "SELECT model_id, tokens_used FROM token_usage WHERE user_id = ? AND day = ?",
            (user_id, today_str()),
        )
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
        row = db.fetchone(
            "SELECT count_used FROM image_usage WHERE user_id = ? AND day = ?",
            (user_id, today_str()),
        )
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


def estimate_tokens(messages: list, reply_text: str = "") -> int:
    total_chars = sum(len(str(m.get("content", ""))) for m in messages) + len(reply_text)
    return max(25, int(total_chars / 3.2) + len(messages) * 35)


def mask_secret(val: str) -> str:
    s = (val or "").strip()
    if not s:
        return ""
    if len(s) <= 10:
        return "*" * len(s)
    return f"{s[:6]}...{s[-4:]}"


def extract_image_from_chat_json(res_json: dict):
    choices = res_json.get("choices") or []
    if not choices:
        return None
    msg = choices[0].get("message") or {}

    # Вариант 1: OpenRouter/OpenAI поле images
    if isinstance(msg.get("images"), list) and msg["images"]:
        first = msg["images"][0]
        if isinstance(first, dict):
            url = (first.get("image_url") or {}).get("url") or first.get("url")
            if url:
                return url

    content = msg.get("content")
    # Вариант 2: список мультимодальных блоков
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

    # Вариант 3: Markdown или data-URI в тексте
    if isinstance(content, str):
        m_data = re.search(r"(data:image/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+)", content)
        if m_data:
            return m_data.group(1)
        m_md = re.search(r"!\[[^\]]*\]\((https?://[^\s)]+)\)", content)
        if m_md:
            return m_md.group(1)
    return None


init_db()


# ============================================================
# Авторизация и основной API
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

    if not email or "@" not in email or "." not in email.split("@")[-1]:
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
            return jsonify({"error": "Аккаунт с такой почтой уже существует. Используйте «Вход»."}), 409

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
        return jsonify({"authenticated": False})

    cfg = get_settings()
    plans = build_plans(cfg)
    chat_models, image_models = fetch_models(cfg, force=False)
    usage_map = get_usage_map(user["id"])
    unlimited = bool(user["is_admin"] and user["plan"] == "admin")

    enriched = []
    for m in chat_models:
        allowed = is_model_allowed(m, user)
        quota = get_model_quota(m, user, plans)
        used = 0 if unlimited else usage_map.get(m["id"], 0)
        enriched.append({
            **m,
            "allowed": allowed,
            "used_tokens": used,
            "quota_tokens": quota,
            "unlimited": unlimited,
        })

    visible_plans = [plans["basic"], plans["plus"], plans["pro"]]
    if user["is_admin"]:
        visible_plans.append(plans["admin"])

    eff_plan = plans.get(user["plan"], plans["basic"])
    img_used = 0 if unlimited else get_image_usage(user["id"])

    return jsonify({
        "authenticated": True,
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
            "used": img_used,
            "limit": eff_plan["image_limit"],
            "unlimited": unlimited,
        },
        "tbank": {
            "phone": cfg.get("tbank_phone", ""),
            "recipient": cfg.get("tbank_recipient", "Fed ai • Т-Банк"),
            "auto_approve": cfg.get("auto_approve_payments") == "1",
        },
        "has_api_key": bool((cfg.get("api_key") or "").strip()),
    })


@app.route("/api/pay/tbank", methods=["POST"])
@login_required
def api_pay_tbank(user):
    data = request.get_json(silent=True) or {}
    target_plan = (data.get("plan") or "").strip().lower()
    comment = (data.get("comment") or "").strip()[:120]

    if target_plan == "basic":
        db = get_db()
        try:
            db.execute("UPDATE users SET plan = 'basic' WHERE id = ?", (user["id"],))
            db.commit()
        finally:
            db.close()
        return jsonify({"ok": True, "status": "approved", "message": "Тариф переключён на Basic."})

    if target_plan not in ("plus", "pro"):
        return jsonify({"error": "Некорректный тариф"}), 400

    cfg = get_settings()
    plans = build_plans(cfg)
    amount = plans[target_plan]["price_rub"]
    auto_approve = cfg.get("auto_approve_payments") == "1"
    status = "approved" if auto_approve else "pending"

    db = get_db()
    try:
        db.execute(
            "INSERT INTO payments (id, user_id, email, plan, amount_rub, comment, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                str(uuid.uuid4()),
                user["id"],
                user["email"],
                target_plan,
                amount,
                comment,
                status,
                datetime.now(timezone.utc).isoformat(),
            ),
        )
        if auto_approve:
            db.execute("UPDATE users SET plan = ? WHERE id = ?", (target_plan, user["id"]))
        db.commit()
    finally:
        db.close()

    if auto_approve:
        return jsonify({"ok": True, "status": "approved", "message": f"Тариф {target_plan.upper()} активирован!"})
    return jsonify({
        "ok": True,
        "status": "pending",
        "message": "Заявка отправлена администратору! Тариф активируется сразу после подтверждения перевода.",
    })


@app.route("/api/chat", methods=["POST"])
@login_required
def api_chat(user):
    data = request.get_json(silent=True) or {}
    model_id = (data.get("model") or "deepseek-v4.1-flash").strip()
    messages = data.get("messages") or []
    if not messages:
        return jsonify({"error": "Пустое сообщение"}), 400

    cfg = get_settings()
    plans = build_plans(cfg)
    chat_models, _ = fetch_models(cfg, force=False)
    models_map = {m["id"]: m for m in chat_models}
    model_meta = models_map.get(model_id, classify_model(model_id))

    if not is_model_allowed(model_meta, user):
        return jsonify({
            "error": f"Модель «{model_meta['label']}» доступна начиная с тарифа {model_meta['min_plan'].upper()}."
        }), 403

    unlimited = bool(user["is_admin"] and user["plan"] == "admin")
    quota = get_model_quota(model_meta, user, plans)
    used_before = get_usage_map(user["id"]).get(model_id, 0)

    if not unlimited and used_before >= quota:
        return jsonify({
            "error": f"Квота токенов для «{model_meta['label']}» исчерпана ({used_before:,} / {quota:,}). Сброс в 00:00 UTC."
        }), 429

    api_key = (cfg.get("api_key") or "").strip()
    api_url = (cfg.get("api_base_url") or "").rstrip("/")
    reply_text = ""
    image_url = None
    actual_tokens = None

    if api_key and api_url:
        try:
            resp = requests.post(
                f"{api_url}/chat/completions",
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "x-api-key": api_key,
                    "Content-Type": "application/json",
                },
                json={"model": model_id, "messages": messages},
                timeout=75,
            )
            if not resp.ok:
                return jsonify({"error": f"Ошибка шлюза ({resp.status_code}): {resp.text[:260]}"}), 502

            res_json = resp.json()
            image_url = extract_image_from_chat_json(res_json)

            if "choices" in res_json and res_json["choices"]:
                c = res_json["choices"][0].get("message", {}).get("content", "")
                if isinstance(c, list):
                    reply_text = "\n".join(b.get("text", "") for b in c if isinstance(b, dict) and b.get("type") == "text")
                else:
                    reply_text = str(c or "")
            elif "content" in res_json and isinstance(res_json["content"], list):
                reply_text = "".join(b.get("text", "") for b in res_json["content"] if b.get("type") == "text")

            uobj = res_json.get("usage") or {}
            if "total_tokens" in uobj:
                actual_tokens = int(uobj["total_tokens"])
            elif "input_tokens" in uobj or "output_tokens" in uobj:
                actual_tokens = int(uobj.get("input_tokens", 0)) + int(uobj.get("output_tokens", 0))
        except Exception as exc:
            return jsonify({"error": f"Сбой соединения со шлюзом: {exc}"}), 502
    else:
        last_q = messages[-1].get("content", "")
        reply_text = (
            f"[{model_meta['label']} • Статус: {user['plan'].upper()}]\n"
            f"API-ключ ещё не указан. Откройте «Админ-панель → API и ключи» и вставьте ваш ключ шлюза.\n"
            f"Ваш запрос: «{last_q}»"
        )

    spent = actual_tokens if (actual_tokens and actual_tokens > 0) else estimate_tokens(messages, reply_text)
    if not unlimited:
        add_token_usage(user["id"], model_id, spent)

    return jsonify({
        "reply": reply_text or ("Готово!" if image_url else "Пустой ответ от модели."),
        "image_url": image_url,
        "model": model_id,
        "used_tokens": 0 if unlimited else (used_before + spent),
        "quota_tokens": quota,
        "unlimited": unlimited,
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
        return jsonify({"error": "Опишите, какую картинку нужно сгенерировать"}), 400

    cfg = get_settings()
    plans = build_plans(cfg)
    unlimited = bool(user["is_admin"] and user["plan"] == "admin")
    eff_plan = plans.get(user["plan"], plans["basic"])
    img_limit = eff_plan["image_limit"]
    img_used = get_image_usage(user["id"])

    if not unlimited and img_used >= img_limit:
        return jsonify({"error": f"Дневной лимит генерации картинок исчерпан ({img_used}/{img_limit})."}), 429

    api_key = (cfg.get("api_key") or "").strip()
    api_url = (cfg.get("api_base_url") or "").rstrip("/")
    img_model = (data.get("model") or cfg.get("image_model") or "gpt-image-1").strip()

    if not api_key or not api_url:
        return jsonify({"error": "API-ключ не задан. Добавьте его в «Админ-панель → API и ключи»."}), 400

    headers = {
        "Authorization": f"Bearer {api_key}",
        "x-api-key": api_key,
        "Content-Type": "application/json",
    }

    image_url = None
    last_err = ""

    # Шаг 1: стандартный OpenAI-совместимый эндпоинт /images/generations
    try:
        r = requests.post(
            f"{api_url}/images/generations",
            headers=headers,
            json={"model": img_model, "prompt": prompt, "size": size, "n": 1},
            timeout=90,
        )
        if r.ok:
            j = r.json()
            items = j.get("data") or []
            if items:
                if items[0].get("url"):
                    image_url = items[0]["url"]
                elif items[0].get("b64_json"):
                    image_url = f"data:image/png;base64,{items[0]['b64_json']}"
        else:
            last_err = f"HTTP {r.status_code}: {r.text[:200]}"
    except Exception as exc:
        last_err = str(exc)

    # Шаг 2: fallback через /chat/completions для шлюзов, генерирующих картинки через чат-модели
    if not image_url:
        try:
            r2 = requests.post(
                f"{api_url}/chat/completions",
                headers=headers,
                json={
                    "model": img_model,
                    "messages": [{"role": "user", "content": f"Generate an image ({size}): {prompt}"}],
                },
                timeout=90,
            )
            if r2.ok:
                image_url = extract_image_from_chat_json(r2.json())
            elif not last_err:
                last_err = f"HTTP {r2.status_code}: {r2.text[:200]}"
        except Exception as exc:
            if not last_err:
                last_err = str(exc)

    if not image_url:
        return jsonify({
            "error": f"Модель «{img_model}» на этом шлюзе не вернула картинку ({last_err or 'проверьте имя image-модели в админке'})."
        }), 502

    if not unlimited:
        add_image_usage(user["id"], 1)

    return jsonify({
        "ok": True,
        "image_url": image_url,
        "model": img_model,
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
    safe_cfg["api_key"] = ""  # Не передаём сырой ключ в HTML по умолчанию; вводится только при обновлении

    active_url = get_active_db_url()
    db_masked = ""
    if active_url:
        p = urlparse(active_url)
        db_masked = f"{p.scheme}://{p.hostname or ''}:{p.port or ''}{p.path or ''}"

    return jsonify({
        "users": users,
        "payments": payments,
        "settings": safe_cfg,
        "db_info": {
            "engine": db_kind,
            "connected_url_masked": db_masked or DEFAULT_SQLITE_PATH,
        },
        "cache_info": {
            "status": MODELS_CACHE["last_status"],
            "live_count": MODELS_CACHE["live_count"],
        },
    })


@app.route("/api/admin/settings", methods=["POST"])
@admin_required
def api_admin_settings(admin_user):
    data = request.get_json(silent=True) or {}
    updates = {}

    if "api_base_url" in data:
        url = (data.get("api_base_url") or "").strip().rstrip("/")
        if url and not url.startswith(("http://", "https://")):
            return jsonify({"error": "API Base URL должен начинаться с http:// или https://"}), 400
        if url:
            updates["api_base_url"] = url

    # Ключ обновляем, только если поле непустое (или явно запрошена очистка)
    if data.get("clear_api_key"):
        updates["api_key"] = ""
    elif (data.get("api_key") or "").strip():
        updates["api_key"] = data["api_key"].strip()

    for field in (
        "image_model",
        "tbank_phone",
        "tbank_recipient",
        "price_plus",
        "price_pro",
        "quota_basic_standard",
        "quota_basic_restricted",
        "quota_plus_standard",
        "quota_plus_opus",
        "quota_plus_astra",
        "quota_plus_carbon",
        "quota_pro_standard",
        "quota_pro_fable",
        "img_limit_basic",
        "img_limit_plus",
        "img_limit_pro",
    ):
        if field in data and data[field] is not None:
            val = str(data[field]).strip()
            if val != "":
                updates[field] = val

    if "auto_approve_payments" in data:
        updates["auto_approve_payments"] = "1" if data["auto_approve_payments"] else "0"

    if updates:
        set_settings(updates)
        # Сбрасываем кэш моделей при смене ключа или адреса
        if "api_key" in updates or "api_base_url" in updates or "image_model" in updates:
            MODELS_CACHE["ts"] = 0.0

    cfg = get_settings()
    if "api_key" in updates or "api_base_url" in updates:
        fetch_models(cfg, force=True)

    return jsonify({
        "ok": True,
        "message": "Настройки сохранены!",
        "cache_status": MODELS_CACHE["last_status"],
    })


@app.route("/api/admin/refresh-models", methods=["POST"])
@admin_required
def api_admin_refresh_models(admin_user):
    cfg = get_settings()
    models, img_models = fetch_models(cfg, force=True)
    return jsonify({
        "ok": True,
        "status": MODELS_CACHE["last_status"],
        "live_count": MODELS_CACHE["live_count"],
        "chat_models_count": len(models),
        "image_models_count": len(img_models),
    })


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

        target_is_owner = is_owner(row["email"])
        if target_is_owner and not admin_user["is_owner"]:
            return jsonify({"error": "Нельзя изменять аккаунт главного владельца"}), 403

        plan_to_set = (new_plan or row["plan"]).strip().lower()
        if plan_to_set not in ("basic", "plus", "pro", "admin"):
            return jsonify({"error": "Некорректный тариф"}), 400

        if new_is_admin is None:
            admin_flag = 1 if (row["is_admin"] or target_is_owner or plan_to_set == "admin") else 0
        else:
            admin_flag = 1 if (bool(new_is_admin) or target_is_owner) else 0

        # Если права админа сняты, статус admin тоже снимается до pro
        if not admin_flag and plan_to_set == "admin":
            plan_to_set = "pro"

        db.execute(
            "UPDATE users SET plan = ?, is_admin = ? WHERE id = ?",
            (plan_to_set, admin_flag, row["id"]),
        )
        db.commit()
    finally:
        db.close()

    return jsonify({
        "ok": True,
        "email": target_email,
        "plan": plan_to_set,
        "is_admin": bool(admin_flag),
        "message": f"Обновлено: {target_email} → {plan_to_set.upper()}" + (" (Админ)" if admin_flag else ""),
    })


@app.route("/api/admin/create-user", methods=["POST"])
@admin_required
def api_admin_create_user(admin_user):
    data = request.get_json(silent=True) or {}
    email = (data.get("email") or "").strip()
    password = data.get("password") or ""
    plan = (data.get("plan") or "basic").strip().lower()
    make_admin = bool(data.get("is_admin"))

    if not email or "@" not in email:
        return jsonify({"error": "Введите корректный email"}), 400
    if len(password) < 6:
        return jsonify({"error": "Пароль должен быть не короче 6 символов"}), 400
    if plan not in ("basic", "plus", "pro", "admin"):
        plan = "basic"
    if plan == "admin":
        make_admin = True

    db = get_db()
    try:
        exists = db.fetchone("SELECT id FROM users WHERE lower(email) = ?", (email.lower(),))
        if exists:
            return jsonify({"error": "Такой пользователь уже существует"}), 409
        db.execute(
            "INSERT INTO users (id, email, password_hash, plan, is_admin, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (
                str(uuid.uuid4()),
                email,
                generate_password_hash(password),
                plan,
                1 if make_admin else 0,
                datetime.now(timezone.utc).isoformat(),
            ),
        )
        db.commit()
    finally:
        db.close()

    return jsonify({"ok": True, "message": f"Пользователь {email} создан"})


@app.route("/api/admin/delete-user", methods=["POST"])
@admin_required
def api_admin_delete_user(admin_user):
    data = request.get_json(silent=True) or {}
    target_email = (data.get("email") or "").strip().lower()
    if is_owner(target_email):
        return jsonify({"error": "Нельзя удалить главного владельца"}), 403
    if target_email == admin_user["email"].lower():
        return jsonify({"error": "Нельзя удалить самого себя"}), 400

    db = get_db()
    try:
        row = db.fetchone("SELECT id FROM users WHERE lower(email) = ?", (target_email,))
        if not row:
            return jsonify({"error": "Пользователь не найден"}), 404
        db.execute("DELETE FROM token_usage WHERE user_id = ?", (row["id"],))
        db.execute("DELETE FROM image_usage WHERE user_id = ?", (row["id"],))
        db.execute("DELETE FROM users WHERE id = ?", (row["id"],))
        db.commit()
    finally:
        db.close()
    return jsonify({"ok": True, "message": f"Аккаунт {target_email} удалён"})


@app.route("/api/admin/reset-usage", methods=["POST"])
@admin_required
def api_admin_reset_usage(admin_user):
    data = request.get_json(silent=True) or {}
    target_email = (data.get("email") or admin_user["email"]).strip().lower()
    db = get_db()
    try:
        row = db.fetchone("SELECT id FROM users WHERE lower(email) = ?", (target_email,))
        if row:
            db.execute("DELETE FROM token_usage WHERE user_id = ? AND day = ?", (row["id"], today_str()))
            db.execute("DELETE FROM image_usage WHERE user_id = ? AND day = ?", (row["id"], today_str()))
            db.commit()
    finally:
        db.close()
    return jsonify({"ok": True, "message": f"Расход квоты для {target_email} сброшен"})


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
        new_status = "approved" if action == "approve" else "rejected"
        db.execute("UPDATE payments SET status = ? WHERE id = ?", (new_status, pid))
        if action == "approve":
            db.execute("UPDATE users SET plan = ? WHERE id = ?", (pay["plan"], pay["user_id"]))
        db.commit()
    finally:
        db.close()

    return jsonify({"ok": True, "message": "Оплата подтверждена, тариф выдан" if action == "approve" else "Заявка отклонена"})


@app.route("/api/admin/database", methods=["POST"])
@admin_required
def api_admin_database(admin_user):
    data = request.get_json(silent=True) or {}
    new_url = (data.get("database_url") or "").strip()

    if new_url and not new_url.startswith(("postgres://", "postgresql://", "sqlite://")):
        return jsonify({"error": "Поддерживаются строки вида postgresql://... или пустое поле (встроенный SQLite)"}), 400

    # Читаем текущие данные перед переключением, чтобы мигрировать пользователей и настройки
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
                """
                INSERT INTO users (id, email, password_hash, plan, is_admin, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(email) DO NOTHING
                """,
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
        return jsonify({"error": f"Не удалось подключиться к базе: {exc}"}), 400

    cfg = load_runtime_config()
    cfg["database_url"] = new_url
    save_runtime_config(cfg)

    return jsonify({
        "ok": True,
        "engine": engine,
        "message": f"База данных успешно подключена ({engine.upper()}), аккаунты и настройки перенесены!",
    })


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
    users = data.get("users") or []
    settings_rows = data.get("settings") or []
    payments = data.get("payments") or []

    db = get_db()
    try:
        for u in users:
            if not u.get("email") or not u.get("password_hash"):
                continue
            db.execute(
                """
                INSERT INTO users (id, email, password_hash, plan, is_admin, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(email) DO UPDATE SET
                  plan = excluded.plan,
                  is_admin = excluded.is_admin
                """,
                (
                    u.get("id") or str(uuid.uuid4()),
                    u["email"],
                    u["password_hash"],
                    u.get("plan", "basic"),
                    1 if (u.get("is_admin") or is_owner(u["email"])) else 0,
                    u.get("created_at") or datetime.now(timezone.utc).isoformat(),
                ),
            )
        for s in settings_rows:
            if s.get("key") is not None:
                db.execute(
                    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    (s["key"], str(s.get("value", ""))),
                )
        for p in payments:
            if p.get("id"):
                db.execute(
                    """
                    INSERT INTO payments (id, user_id, email, plan, amount_rub, comment, status, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(id) DO NOTHING
                    """,
                    (
                        p["id"],
                        p.get("user_id", ""),
                        p.get("email", ""),
                        p.get("plan", "plus"),
                        int(p.get("amount_rub", 0)),
                        p.get("comment", ""),
                        p.get("status", "pending"),
                        p.get("created_at") or datetime.now(timezone.utc).isoformat(),
                    ),
                )
        db.commit()
        ensure_owner_account(db)
    finally:
        db.close()

    MODELS_CACHE["ts"] = 0.0
    return jsonify({"ok": True, "message": "Бэкап успешно восстановлен!"})


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", 5000)))
