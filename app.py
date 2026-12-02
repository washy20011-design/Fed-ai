import json
import os
import sqlite3
import uuid
from datetime import datetime, timezone
from functools import wraps
from flask import Flask, jsonify, render_template, request, session
import requests
from werkzeug.security import check_password_hash, generate_password_hash

app = Flask(__name__)
app.secret_key = os.environ.get("SECRET_KEY", "fed-ai-super-secret-key-2026-washy")

# Настройки шлюза и администратора
BASE_URL = (os.environ.get("API_BASE_URL") or "https://api.gym-rat.online/v1").rstrip("/")
API_KEY = (os.environ.get("API_KEY") or os.environ.get("OPENAI_API_KEY") or "").strip()
TBANK_PHONE = os.environ.get("TBANK_PHONE", "+7 (999) 000-00-00")

ADMIN_EMAIL = "washy20011@gmail.com"
ADMIN_DEFAULT_PASSWORD = os.environ.get("ADMIN_PASSWORD", "1z2x3c4v5b6n7M$")

DB_PATH = os.environ.get("DB_PATH", "/tmp/fed_ai.db")


def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    conn = get_db()
    cur = conn.cursor()
    cur.execute("""
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            email TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            plan TEXT NOT NULL DEFAULT 'basic',
            is_admin INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        )
    """)
    cur.execute("""
        CREATE TABLE IF NOT EXISTS token_usage (
            user_id TEXT NOT NULL,
            day TEXT NOT NULL,
            model_id TEXT NOT NULL,
            tokens_used INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (user_id, day, model_id)
        )
    """)
    cur.execute("""
        CREATE TABLE IF NOT EXISTS payments (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            email TEXT NOT NULL,
            plan TEXT NOT NULL,
            amount_rub INTEGER NOT NULL,
            status TEXT NOT NULL,
            created_at TEXT NOT NULL
        )
    """)
    conn.commit()
    conn.close()
    ensure_admin_account()


def ensure_admin_account():
    conn = get_db()
    cur = conn.cursor()
    email_norm = ADMIN_EMAIL.strip().lower()
    row = cur.execute("SELECT * FROM users WHERE lower(email) = ?", (email_norm,)).fetchone()
    pw_hash = generate_password_hash(ADMIN_DEFAULT_PASSWORD)
    if not row:
        cur.execute(
            "INSERT INTO users (id, email, password_hash, plan, is_admin, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (str(uuid.uuid4()), ADMIN_EMAIL, pw_hash, "admin", 1, datetime.now(timezone.utc).isoformat()),
        )
    else:
        # Гарантируем, что админская почта всегда имеет is_admin=1 и рабочий пароль по умолчанию, если он не менялся
        cur.execute(
            "UPDATE users SET is_admin = 1, password_hash = ? WHERE id = ?",
            (pw_hash, row["id"]),
        )
    # Снимаем is_admin со всех остальных аккаунтов, если вдруг попал
    cur.execute("UPDATE users SET is_admin = 0 WHERE lower(email) != ?", (email_norm,))
    conn.commit()
    conn.close()


PLANS = {
    "basic": {
        "id": "basic",
        "name": "Basic",
        "price_rub": 0,
        "price_label": "$0 / 0 ₽",
        "description": "DeepSeek 4.1 Flash, GLM 5.3 Flash, Sonnet 5.5 + урезанные лимиты на Opus 5.5 и GPT-6 Sol.",
        "quotas": {
            "standard": 60000,
            "basic_restricted": 8000,   # Opus 5.5 и GPT-6 Sol на Basic
            "plus_opus": 8000,
            "plus_astra": 0,
            "plus_carbon": 0,
            "pro_fable": 0,
        },
    },
    "plus": {
        "id": "plus",
        "name": "Plus",
        "price_rub": 100,
        "price_label": "100 ₽",
        "description": "Весь Basic + обычный лимит Opus 5.5, вся линейка GPT (лимит на Astra), Gemini 4 Neon/Carbon и все китайские модели.",
        "quotas": {
            "standard": 180000,
            "basic_restricted": 180000,
            "plus_opus": 120000,        # Обычный лимит Opus в Plus
            "plus_astra": 22000,        # Ограниченный лимит на GPT-6 Astra и 6.2 Astra
            "plus_carbon": 25000,       # Ограниченный лимит на Gemini 4 Carbon
            "pro_fable": 0,
        },
    },
    "pro": {
        "id": "pro",
        "name": "Pro",
        "price_rub": 250,
        "price_label": "250 ₽",
        "description": "Абсолютно все модели из ключа с высокими лимитами (умеренный лимит на Fable 5.1 и 5.2).",
        "quotas": {
            "standard": 600000,
            "basic_restricted": 600000,
            "plus_opus": 450000,
            "plus_astra": 250000,
            "plus_carbon": 250000,
            "pro_fable": 45000,         # Немного ограниченный лимит на Fable 5.1 и 5.2
        },
    },
    "admin": {
        "id": "admin",
        "name": "Admin",
        "price_rub": 0,
        "price_label": "Безлимит",
        "description": "Эксклюзивный статус администратора: все модели без ограничений по квоте.",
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

# Базовый каталог моделей, гарантированно отображаемый и сопоставляемый с ответом /v1/models
CURATED_MODELS = [
    # Basic
    {"id": "deepseek-v4.1-flash", "label": "DeepSeek V4.1 Flash", "group": "Basic", "min_plan": "basic", "quota_bucket": "standard"},
    {"id": "glm-5.3-flash", "label": "GLM 5.3 Flash", "group": "Basic", "min_plan": "basic", "quota_bucket": "standard"},
    {"id": "claude-sonnet-5.5", "label": "Claude Sonnet 5.5", "group": "Basic", "min_plan": "basic", "quota_bucket": "standard"},
    {"id": "claude-opus-5.5", "label": "Claude Opus 5.5", "group": "Basic / Plus", "min_plan": "basic", "quota_bucket": "plus_opus"},
    {"id": "gpt-6-sol", "label": "GPT-6 Sol", "group": "Basic / Plus", "min_plan": "basic", "quota_bucket": "basic_restricted"},
    # Plus — GPT линейка
    {"id": "gpt-6.1-sol", "label": "GPT-6.1 Sol", "group": "Plus • GPT", "min_plan": "plus", "quota_bucket": "standard"},
    {"id": "gpt-6.1-terra", "label": "GPT-6.1 Terra", "group": "Plus • GPT", "min_plan": "plus", "quota_bucket": "standard"},
    {"id": "gpt-6.2-sol", "label": "GPT-6.2 Sol", "group": "Plus • GPT", "min_plan": "plus", "quota_bucket": "standard"},
    {"id": "gpt-6-astra", "label": "GPT-6 Astra", "group": "Plus • GPT (Лимит)", "min_plan": "plus", "quota_bucket": "plus_astra"},
    {"id": "gpt-6.2-astra", "label": "GPT-6.2 Astra", "group": "Plus • GPT (Лимит)", "min_plan": "plus", "quota_bucket": "plus_astra"},
    # Plus — Gemini
    {"id": "gemini-4-neon", "label": "Gemini 4 Neon", "group": "Plus • Gemini", "min_plan": "plus", "quota_bucket": "standard"},
    {"id": "gemini-4-carbon", "label": "Gemini 4 Carbon", "group": "Plus • Gemini (Лимит)", "min_plan": "plus", "quota_bucket": "plus_carbon"},
    # Plus — Китайские модели
    {"id": "glm-5.3", "label": "GLM 5.3", "group": "Plus • Китайские", "min_plan": "plus", "quota_bucket": "standard"},
    {"id": "kimi-k3", "label": "Kimi K3", "group": "Plus • Китайские", "min_plan": "plus", "quota_bucket": "standard"},
    {"id": "qwen-3.8", "label": "Qwen 3.8", "group": "Plus • Китайские", "min_plan": "plus", "quota_bucket": "standard"},
    # Pro — Все остальные + Fable 5.1 и 5.2
    {"id": "fable-5.1", "label": "Fable 5.1", "group": "Pro • Fable (Лимит)", "min_plan": "pro", "quota_bucket": "pro_fable"},
    {"id": "fable-5.2", "label": "Fable 5.2", "group": "Pro • Fable (Лимит)", "min_plan": "pro", "quota_bucket": "pro_fable"},
    {"id": "gemini-4-argon", "label": "Gemini 4 Argon", "group": "Pro", "min_plan": "pro", "quota_bucket": "standard"},
    {"id": "grok-4.7", "label": "Grok 4.7", "group": "Pro", "min_plan": "pro", "quota_bucket": "standard"},
]


def classify_dynamic_model(mid: str) -> dict:
    low = mid.lower()
    # Проверяем точное совпадение в CURATED_MODELS
    for item in CURATED_MODELS:
        if item["id"].lower() == low:
            return dict(item)

    # Динамическая классификация моделей, пришедших напрямую из /v1/models ключа
    if "deepseek" in low and "4.1" in low and "flash" in low:
        return {"id": mid, "label": mid, "group": "Basic", "min_plan": "basic", "quota_bucket": "standard"}
    if "glm" in low and "5.3" in low and "flash" in low:
        return {"id": mid, "label": mid, "group": "Basic", "min_plan": "basic", "quota_bucket": "standard"}
    if "sonnet" in low and "5.5" in low:
        return {"id": mid, "label": mid, "group": "Basic", "min_plan": "basic", "quota_bucket": "standard"}
    if "opus" in low and "5.5" in low:
        return {"id": mid, "label": mid, "group": "Basic / Plus", "min_plan": "basic", "quota_bucket": "plus_opus"}
    if "gpt-6-sol" in low or low.endswith("gpt-6-sol"):
        return {"id": mid, "label": mid, "group": "Basic / Plus", "min_plan": "basic", "quota_bucket": "basic_restricted"}

    if "fable" in low and ("5.1" in low or "5.2" in low or "5-1" in low or "5-2" in low):
        return {"id": mid, "label": mid, "group": "Pro • Fable (Лимит)", "min_plan": "pro", "quota_bucket": "pro_fable"}

    if "gpt" in low:
        if "astra" in low and ("6.2" in low or "6-2" in low or "6-astra" in low or "gpt-6-astra" in low):
            return {"id": mid, "label": mid, "group": "Plus • GPT (Лимит)", "min_plan": "plus", "quota_bucket": "plus_astra"}
        return {"id": mid, "label": mid, "group": "Plus • GPT", "min_plan": "plus", "quota_bucket": "standard"}

    if "gemini" in low:
        if "carbon" in low:
            return {"id": mid, "label": mid, "group": "Plus • Gemini (Лимит)", "min_plan": "plus", "quota_bucket": "plus_carbon"}
        if "neon" in low:
            return {"id": mid, "label": mid, "group": "Plus • Gemini", "min_plan": "plus", "quota_bucket": "standard"}
        return {"id": mid, "label": mid, "group": "Pro", "min_plan": "pro", "quota_bucket": "standard"}

    # Китайские модели в Plus
    if any(k in low for k in ("deepseek", "glm", "qwen", "kimi", "k2", "k3", "yi-", "baichuan", "doubao", "minimax")):
        return {"id": mid, "label": mid, "group": "Plus • Китайские", "min_plan": "plus", "quota_bucket": "standard"}

    # Всё остальное в ключе — в Pro
    return {"id": mid, "label": mid, "group": "Pro", "min_plan": "pro", "quota_bucket": "standard"}


def get_available_models() -> list:
    models_map = {m["id"]: dict(m) for m in CURATED_MODELS}
    if not API_KEY:
        return list(models_map.values())

    try:
        resp = requests.get(
            f"{BASE_URL}/models",
            headers={
                "Authorization": f"Bearer {API_KEY}",
                "x-api-key": API_KEY,
            },
            timeout=6,
        )
        if resp.ok:
            data = resp.json().get("data", [])
            if data:
                # Сохраняем порядок: сначала пришедшие из ключа, затем недостающие из шаблона
                live_map = {}
                for item in data:
                    mid = item.get("id")
                    if not mid:
                        continue
                    # Исключаем модели генерации картинок/видео/аудио
                    low = mid.lower()
                    if any(x in low for x in ("dall-e", "imagen", "sora", "veo", "whisper", "tts", "embedding", "flux", "midjourney")):
                        continue
                    live_map[mid] = classify_dynamic_model(mid)
                for k, v in models_map.items():
                    if k not in live_map:
                        live_map[k] = v
                return list(live_map.values())
    except Exception:
        pass

    return list(models_map.values())


def today_str() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def current_user():
    uid = session.get("user_id")
    if not uid:
        return None
    conn = get_db()
    row = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
    conn.close()
    if not row:
        session.pop("user_id", None)
        return None
    user = dict(row)
    # Строгая проверка: статус admin может быть ТОЛЬКО у ADMIN_EMAIL
    if user["email"].strip().lower() != ADMIN_EMAIL.strip().lower():
        user["is_admin"] = 0
        if user["plan"] == "admin":
            user["plan"] = "basic"
    return user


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
        if not user or not user["is_admin"] or user["email"].strip().lower() != ADMIN_EMAIL.strip().lower():
            return jsonify({"error": "Доступ запрещён: только для администратора"}), 403
        return fn(user, *args, **kwargs)
    return wrapper


def plan_rank(plan_id: str) -> int:
    return {"basic": 1, "plus": 2, "pro": 3, "admin": 99}.get(plan_id, 1)


def is_model_allowed(model_meta: dict, user: dict) -> bool:
    if user.get("is_admin") and user.get("plan") == "admin":
        return True
    eff_plan = user.get("plan", "basic")
    return plan_rank(eff_plan) >= plan_rank(model_meta.get("min_plan", "pro"))


def get_model_quota(model_meta: dict, user: dict) -> int:
    if user.get("is_admin") and user.get("plan") == "admin":
        return 999999999
    eff_plan = user.get("plan", "basic")
    if eff_plan == "admin":
        eff_plan = "pro"
    plan_cfg = PLANS.get(eff_plan, PLANS["basic"])
    bucket = model_meta.get("quota_bucket", "standard")
    return plan_cfg["quotas"].get(bucket, plan_cfg["quotas"]["standard"])


def get_usage_map(user_id: str) -> dict:
    conn = get_db()
    rows = conn.execute(
        "SELECT model_id, tokens_used FROM token_usage WHERE user_id = ? AND day = ?",
        (user_id, today_str()),
    ).fetchall()
    conn.close()
    return {r["model_id"]: r["tokens_used"] for r in rows}


def add_token_usage(user_id: str, model_id: str, tokens: int):
    conn = get_db()
    day = today_str()
    conn.execute(
        """
        INSERT INTO token_usage (user_id, day, model_id, tokens_used)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(user_id, day, model_id)
        DO UPDATE SET tokens_used = tokens_used + excluded.tokens_used
        """,
        (user_id, day, model_id, max(1, int(tokens))),
    )
    conn.commit()
    conn.close()


def estimate_tokens(messages: list, reply_text: str = "") -> int:
    # Оценка токенов контекста + запроса + ответа (примерно 1 токен на 3.2 символа + накладные расходы контекста)
    total_chars = sum(len(str(m.get("content", ""))) for m in messages) + len(reply_text)
    context_overhead = len(messages) * 35
    return max(25, int(total_chars / 3.2) + context_overhead)


init_db()


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/auth/login", methods=["POST"])
def auth_login():
    ensure_admin_account()
    data = request.get_json(silent=True) or {}
    email = (data.get("email") or "").strip()
    password = data.get("password") or ""

    if not email or not password:
        return jsonify({"error": "Введите почту и пароль"}), 400

    conn = get_db()
    row = conn.execute("SELECT * FROM users WHERE lower(email) = ?", (email.lower(),)).fetchone()
    conn.close()

    if not row or not check_password_hash(row["password_hash"], password):
        return jsonify({"error": "Неверная почта или пароль"}), 401

    session["user_id"] = row["id"]
    return jsonify({"ok": True})


@app.route("/api/auth/register", methods=["POST"])
def auth_register():
    ensure_admin_account()
    data = request.get_json(silent=True) or {}
    email = (data.get("email") or "").strip()
    password = data.get("password") or ""

    if not email or "@" not in email:
        return jsonify({"error": "Введите корректный email"}), 400
    if len(password) < 6:
        return jsonify({"error": "Пароль должен быть не короче 6 символов"}), 400

    # Если админ случайно нажал «Регистрация» со своим паролем — просто авторизуем его
    if email.lower() == ADMIN_EMAIL.lower():
        conn = get_db()
        row = conn.execute("SELECT * FROM users WHERE lower(email) = ?", (email.lower(),)).fetchone()
        conn.close()
        if row and check_password_hash(row["password_hash"], password):
            session["user_id"] = row["id"]
            return jsonify({"ok": True})
        return jsonify({"error": "Этот адрес принадлежит администратору. Используйте вкладку «Вход»."}), 403

    conn = get_db()
    exists = conn.execute("SELECT id FROM users WHERE lower(email) = ?", (email.lower(),)).fetchone()
    if exists:
        conn.close()
        return jsonify({"error": "Аккаунт с такой почтой уже зарегистрирован"}), 409

    uid = str(uuid.uuid4())
    conn.execute(
        "INSERT INTO users (id, email, password_hash, plan, is_admin, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        (uid, email, generate_password_hash(password), "basic", 0, datetime.now(timezone.utc).isoformat()),
    )
    conn.commit()
    conn.close()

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

    models = get_available_models()
    usage_map = get_usage_map(user["id"])
    unlimited = bool(user["is_admin"] and user["plan"] == "admin")

    enriched = []
    for m in models:
        allowed = is_model_allowed(m, user)
        quota = get_model_quota(m, user)
        used = 0 if unlimited else usage_map.get(m["id"], 0)
        enriched.append({
            **m,
            "allowed": allowed,
            "used_tokens": used,
            "quota_tokens": quota,
            "unlimited": unlimited,
        })

    visible_plans = [PLANS["basic"], PLANS["plus"], PLANS["pro"]]
    if user["is_admin"]:
        visible_plans.append(PLANS["admin"])

    return jsonify({
        "authenticated": True,
        "user": {
            "id": user["id"],
            "email": user["email"],
            "plan": user["plan"],
            "is_admin": bool(user["is_admin"]),
        },
        "plans": visible_plans,
        "models": enriched,
        "tbank": {
            "phone": TBANK_PHONE,
            "recipient": "Fed ai / Т-Банк",
        },
        "has_api_key": bool(API_KEY),
    })


@app.route("/api/pay/tbank", methods=["POST"])
@login_required
def api_pay_tbank(user):
    data = request.get_json(silent=True) or {}
    target_plan = (data.get("plan") or "").strip().lower()
    if target_plan not in ("plus", "pro"):
        return jsonify({"error": "Некорректный тариф для оплаты"}), 400

    amount = PLANS[target_plan]["price_rub"]
    conn = get_db()
    conn.execute(
        "INSERT INTO payments (id, user_id, email, plan, amount_rub, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (
            str(uuid.uuid4()),
            user["id"],
            user["email"],
            target_plan,
            amount,
            "confirmed",
            datetime.now(timezone.utc).isoformat(),
        ),
    )
    conn.execute("UPDATE users SET plan = ? WHERE id = ?", (target_plan, user["id"]))
    conn.commit()
    conn.close()
    return jsonify({"ok": True, "plan": target_plan})


@app.route("/api/admin/state", methods=["GET"])
@admin_required
def api_admin_state(user):
    conn = get_db()
    users = [dict(r) for r in conn.execute("SELECT id, email, plan, is_admin, created_at FROM users ORDER BY created_at DESC").fetchall()]
    payments = [dict(r) for r in conn.execute("SELECT * FROM payments ORDER BY created_at DESC LIMIT 30").fetchall()]
    conn.close()
    for u in users:
        u["is_admin"] = bool(u["is_admin"] and u["email"].strip().lower() == ADMIN_EMAIL.lower())
    return jsonify({"users": users, "payments": payments})


@app.route("/api/admin/set-plan", methods=["POST"])
@admin_required
def api_admin_set_plan(admin_user):
    data = request.get_json(silent=True) or {}
    target_email = (data.get("email") or admin_user["email"]).strip().lower()
    new_plan = (data.get("plan") or "admin").strip().lower()

    if new_plan not in ("basic", "plus", "pro", "admin"):
        return jsonify({"error": "Неизвестный статус"}), 400

    # Статус admin разрешён ИСКЛЮЧИТЕЛЬНО для ADMIN_EMAIL
    if new_plan == "admin" and target_email != ADMIN_EMAIL.lower():
        return jsonify({"error": "Статус Admin можно назначить только главному администратору"}), 403

    conn = get_db()
    row = conn.execute("SELECT * FROM users WHERE lower(email) = ?", (target_email,)).fetchone()
    if not row:
        conn.close()
        return jsonify({"error": "Пользователь не найден"}), 404

    conn.execute("UPDATE users SET plan = ? WHERE id = ?", (new_plan, row["id"]))
    conn.commit()
    conn.close()
    return jsonify({"ok": True, "email": target_email, "plan": new_plan})


@app.route("/api/admin/reset-usage", methods=["POST"])
@admin_required
def api_admin_reset_usage(admin_user):
    data = request.get_json(silent=True) or {}
    target_email = (data.get("email") or admin_user["email"]).strip().lower()
    conn = get_db()
    row = conn.execute("SELECT id FROM users WHERE lower(email) = ?", (target_email,)).fetchone()
    if row:
        conn.execute("DELETE FROM token_usage WHERE user_id = ? AND day = ?", (row["id"], today_str()))
        conn.commit()
    conn.close()
    return jsonify({"ok": True})


@app.route("/api/chat", methods=["POST"])
@login_required
def api_chat(user):
    data = request.get_json(silent=True) or {}
    model_id = (data.get("model") or "deepseek-v4.1-flash").strip()
    messages = data.get("messages") or []

    if not messages:
        return jsonify({"error": "Пустое сообщение"}), 400

    models = {m["id"]: m for m in get_available_models()}
    model_meta = models.get(model_id, classify_dynamic_model(model_id))

    if not is_model_allowed(model_meta, user):
        return jsonify({
            "error": f"Модель «{model_meta['label']}» доступна начиная с тарифа {model_meta['min_plan'].upper()}."
        }), 403

    unlimited = bool(user["is_admin"] and user["plan"] == "admin")
    quota = get_model_quota(model_meta, user)
    usage_map = get_usage_map(user["id"])
    used_before = usage_map.get(model_id, 0)

    if not unlimited and used_before >= quota:
        return jsonify({
            "error": f"Квота токенов для «{model_meta['label']}» исчерпана ({used_before:,} / {quota:,}). Сброс в 00:00 UTC."
        }), 429

    reply_text = ""
    actual_tokens = None

    if API_KEY:
        try:
            resp = requests.post(
                f"{BASE_URL}/chat/completions",
                headers={
                    "Authorization": f"Bearer {API_KEY}",
                    "x-api-key": API_KEY,
                    "Content-Type": "application/json",
                },
                json={
                    "model": model_id,
                    "messages": messages,
                },
                timeout=60,
            )
            if not resp.ok:
                return jsonify({"error": f"Ошибка шлюза ({resp.status_code}): {resp.text[:260]}"}), 502

            res_json = resp.json()
            # Поддержка OpenAI-формата и Anthropic-формата ответа
            if "choices" in res_json and res_json["choices"]:
                reply_text = res_json["choices"][0].get("message", {}).get("content", "")
            elif "content" in res_json and isinstance(res_json["content"], list):
                reply_text = "".join(block.get("text", "") for block in res_json["content"] if block.get("type") == "text")

            usage_obj = res_json.get("usage") or {}
            if "total_tokens" in usage_obj:
                actual_tokens = int(usage_obj["total_tokens"])
            elif "input_tokens" in usage_obj or "output_tokens" in usage_obj:
                actual_tokens = int(usage_obj.get("input_tokens", 0)) + int(usage_obj.get("output_tokens", 0))
        except Exception as exc:
            return jsonify({"error": f"Сбой соединения со шлюзом: {exc}"}), 502
    else:
        last_q = messages[-1].get("content", "")
        reply_text = (
            f"[{model_meta['label']} • Статус: {user['plan'].upper()}] "
            f"Получен запрос: «{last_q}».\n\n"
            f"Для подключения реальной генерации добавьте переменную API_KEY в Render → Environment."
        )

    spent = actual_tokens if actual_tokens and actual_tokens > 0 else estimate_tokens(messages, reply_text)

    if not unlimited:
        add_token_usage(user["id"], model_id, spent)

    new_used = 0 if unlimited else (used_before + spent)
    return jsonify({
        "reply": reply_text or "Пустой ответ от модели.",
        "model": model_id,
        "spent_tokens": 0 if unlimited else spent,
        "used_tokens": new_used,
        "quota_tokens": quota,
        "unlimited": unlimited,
    })


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", 5000)))
