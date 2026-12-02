#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Fad AI Red.

Автономное Flask-приложение: мультимодельный чат, Anthropic Messages API,
OpenAI-compatible Chat Completions API, локальный резервный ответ,
скользящий контекст, лимиты и безопасное хранение ключей.
"""

import ast
import copy
import json
import os
import re
import socket
import threading
import time
import uuid
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime
from pathlib import Path

from flask import Flask, jsonify, render_template, request

BASE_DIR = Path(__file__).resolve().parent
STATE_FILE = BASE_DIR / "fad_ai_red_state.json"
SECRETS_FILE = BASE_DIR / "fad_ai_red_secrets.json"

MAX_MESSAGE_LENGTH = 4000
MAX_HISTORY_MESSAGES = 120
MAX_MODELS = 50
MAX_SESSIONS = 300
REQUEST_TIMEOUT = 60
MAX_CONTEXT_ITEM_LENGTH = 12000

DEFAULT_SYSTEM_PROMPT = (
    "Ты Fad AI Red, внимательный и полезный ассистент. "
    "Отвечай по существу, на языке пользователя. "
    "Не используй эмодзи и смайлики. "
    "Если данных недостаточно, честно скажи об этом и задай уточняющий вопрос."
)

app = Flask(__name__)
app.config["JSON_AS_ASCII"] = False
app.config["MAX_CONTENT_LENGTH"] = 256 * 1024

STATE_LOCK = threading.RLock()
STATE = None


class ModelRequestError(Exception):
    """Ошибка обращения к внешней модели."""

    def __init__(self, message, kind="network_error", status=None):
        super().__init__(message)
        self.kind = kind
        self.status = status


def now_ts():
    return int(time.time())


def today_key():
    return datetime.now().strftime("%Y-%m-%d")


def clamp_int(value, low, high, default):
    try:
        number = int(value)
    except (TypeError, ValueError):
        return default
    return max(low, min(high, number))


def clamp_float(value, low, high, default):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    return max(low, min(high, number))


def clean_text(value, limit, default=""):
    if not isinstance(value, str):
        return default
    return value.strip()[:limit]


def default_models():
    return [
        {
            "id": "haiku",
            "name": "Haiku 4.5",
            "model": "claude-haiku-4-5",
            "apiFormat": "auto",
            "baseUrl": "",
            "maxTokens": 1024,
            "temperature": 0.7,
            "enabled": True,
        },
        {
            "id": "sonnet",
            "name": "Sonnet 4.6",
            "model": "claude-sonnet-4-6",
            "apiFormat": "auto",
            "baseUrl": "",
            "maxTokens": 1536,
            "temperature": 0.7,
            "enabled": True,
        },
        {
            "id": "opus",
            "name": "Opus 5.5",
            "model": "claude-opus-5-5",
            "apiFormat": "auto",
            "baseUrl": "",
            "maxTokens": 2048,
            "temperature": 0.7,
            "enabled": True,
        },
    ]


def default_state():
    return {
        "config": {
            "externalAiEnabled": True,
            "baseUrl": "https://api.gym-rat.online",
            "apiFormat": "auto",
            "contextMessages": 8,
            "userHourlyLimit": 60,
            "globalDailyLimit": 1000,
            "systemPrompt": DEFAULT_SYSTEM_PROMPT,
            "fallbackCascade": True,
        },
        "models": default_models(),
        "defaultModelId": "haiku",
        "sessions": {},
        "stats": {
            "totalRequests": 0,
            "successful": 0,
            "fallback": 0,
            "modelUsage": {},
            "dailyCounts": {},
        },
    }


def normalize_base_url(value):
    if not isinstance(value, str):
        return ""
    url = value.strip()
    if not url:
        return ""
    if len(url) > 500:
        raise ValueError("Base URL слишком длинный")
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme not in ("https", "http") or not parsed.hostname:
        raise ValueError("Base URL должен быть корректным HTTP(S)-адресом")
    if parsed.username or parsed.password:
        raise ValueError("Base URL не должен содержать логин или пароль")
    if parsed.query or parsed.fragment:
        raise ValueError("Base URL не должен содержать query или fragment")
    host = parsed.hostname.lower()
    local_hosts = {"localhost", "127.0.0.1", "::1"}
    if parsed.scheme != "https" and host not in local_hosts:
        raise ValueError("Base URL должен использовать HTTPS")
    return url.rstrip("/")


def normalize_model(raw, index, used_ids):
    if not isinstance(raw, dict):
        raw = {}
    base_id = clean_text(raw.get("id"), 40).lower()
    base_id = re.sub(r"[^a-z0-9_-]+", "-", base_id).strip("-_")
    if not base_id:
        base_id = "model-%d" % (index + 1)
    model_id = base_id
    suffix = 2
    while model_id in used_ids:
        model_id = "%s-%d" % (base_id, suffix)
        suffix += 1
    used_ids.add(model_id)

    api_format = clean_text(raw.get("apiFormat"), 20, "auto").lower()
    if api_format not in ("auto", "anthropic", "openai"):
        api_format = "auto"

    name = clean_text(raw.get("name"), 80)
    model_name = clean_text(raw.get("model"), 160)
    if not model_name:
        model_name = model_id
    if not name:
        name = model_name

    return {
        "id": model_id,
        "name": name,
        "model": model_name,
        "apiFormat": api_format,
        "baseUrl": normalize_base_url(raw.get("baseUrl", "")),
        "maxTokens": clamp_int(raw.get("maxTokens"), 1, 32000, 1024),
        "temperature": clamp_float(raw.get("temperature"), 0.0, 2.0, 0.7),
        "enabled": bool(raw.get("enabled", True)),
    }


def load_secrets():
    data = {}
    if SECRETS_FILE.exists():
        try:
            with open(SECRETS_FILE, "r", encoding="utf-8") as handle:
                loaded = json.load(handle)
            if isinstance(loaded, dict):
                data = loaded
        except (OSError, ValueError, TypeError):
            data = {}
    default_key = data.get("defaultApiKey")
    if not isinstance(default_key, str):
        default_key = ""
    model_keys = data.get("modelKeys")
    if not isinstance(model_keys, dict):
        model_keys = {}
    clean_model_keys = {}
    for key, value in model_keys.items():
        if isinstance(key, str) and isinstance(value, str) and value.strip():
            clean_model_keys[key[:40]] = value.strip()[:4096]
    return {
        "defaultApiKey": default_key.strip()[:4096],
        "modelKeys": clean_model_keys,
    }


def save_secrets(secrets):
    payload = {
        "defaultApiKey": secrets.get("defaultApiKey", ""),
        "modelKeys": secrets.get("modelKeys", {}),
    }
    tmp_path = SECRETS_FILE.with_name(SECRETS_FILE.name + ".tmp")
    fd = os.open(str(tmp_path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=False, indent=2)
    os.chmod(str(tmp_path), 0o600)
    os.replace(str(tmp_path), str(SECRETS_FILE))
    os.chmod(str(SECRETS_FILE), 0o600)


def strip_secret_fields(value):
    """Защитный фильтр: в обычный state не попадают поля с ключами."""
    if isinstance(value, dict):
        result = {}
        for key, item in value.items():
            lowered = str(key).lower()
            if lowered in {
                "apikey",
                "api_key",
                "key",
                "token",
                "authorization",
                "secret",
                "password",
            }:
                continue
            result[key] = strip_secret_fields(item)
        return result
    if isinstance(value, list):
        return [strip_secret_fields(item) for item in value]
    return value


def save_state(state):
    safe_state = strip_secret_fields(state)
    tmp_path = STATE_FILE.with_name(STATE_FILE.name + ".tmp")
    with open(tmp_path, "w", encoding="utf-8") as handle:
        json.dump(safe_state, handle, ensure_ascii=False, indent=2)
    os.replace(str(tmp_path), str(STATE_FILE))


def normalize_state(raw):
    state = default_state()
    if not isinstance(raw, dict):
        return state

    raw_config = raw.get("config")
    if isinstance(raw_config, dict):
        config = state["config"]
        if isinstance(raw_config.get("externalAiEnabled"), bool):
            config["externalAiEnabled"] = raw_config["externalAiEnabled"]
        try:
            base = normalize_base_url(raw_config.get("baseUrl", config["baseUrl"]))
            config["baseUrl"] = base or config["baseUrl"]
        except ValueError:
            pass
        api_format = clean_text(raw_config.get("apiFormat"), 20, "auto").lower()
        if api_format in ("auto", "anthropic", "openai"):
            config["apiFormat"] = api_format
        config["contextMessages"] = clamp_int(
            raw_config.get("contextMessages"), 2, 20, 8
        )
        config["userHourlyLimit"] = clamp_int(
            raw_config.get("userHourlyLimit"), 1, 10000, 60
        )
        config["globalDailyLimit"] = clamp_int(
            raw_config.get("globalDailyLimit"), 1, 1000000, 1000
        )
        prompt = raw_config.get("systemPrompt")
        if isinstance(prompt, str) and prompt.strip():
            config["systemPrompt"] = prompt.strip()[:8000]
        if isinstance(raw_config.get("fallbackCascade"), bool):
            config["fallbackCascade"] = raw_config["fallbackCascade"]

    raw_models = raw.get("models")
    models = []
    if isinstance(raw_models, list):
        used_ids = set()
        for index, raw_model in enumerate(raw_models[:MAX_MODELS]):
            try:
                models.append(normalize_model(raw_model, index, used_ids))
            except ValueError:
                if isinstance(raw_model, dict):
                    patched = dict(raw_model)
                    patched["baseUrl"] = ""
                    try:
                        models.append(normalize_model(patched, index, used_ids))
                    except ValueError:
                        continue
    state["models"] = models

    model_ids = {model["id"] for model in models}
    default_model_id = clean_text(raw.get("defaultModelId"), 40)
    if default_model_id in model_ids:
        state["defaultModelId"] = default_model_id
    elif models:
        state["defaultModelId"] = models[0]["id"]
    else:
        state["defaultModelId"] = ""

    sessions = raw.get("sessions")
    clean_sessions = {}
    if isinstance(sessions, dict):
        for sid, session in list(sessions.items())[:MAX_SESSIONS]:
            if not isinstance(sid, str) or not isinstance(session, dict):
                continue
            messages = []
            raw_messages = session.get("messages")
            if isinstance(raw_messages, list):
                for item in raw_messages[-MAX_HISTORY_MESSAGES:]:
                    if not isinstance(item, dict):
                        continue
                    role = item.get("role")
                    content = item.get("content")
                    if role not in ("user", "assistant") or not isinstance(content, str):
                        continue
                    messages.append(
                        {
                            "id": clean_text(item.get("id"), 64, uuid.uuid4().hex),
                            "role": role,
                            "content": content[:MAX_MESSAGE_LENGTH * 3],
                            "ts": clamp_int(item.get("ts"), 0, 4102444800, now_ts()),
                            "modelId": clean_text(item.get("modelId"), 40),
                            "modelName": clean_text(item.get("modelName"), 80),
                            "fallback": bool(item.get("fallback", False)),
                        }
                    )
            requests = session.get("requests")
            clean_requests = []
            if isinstance(requests, list):
                for stamp in requests[-1000:]:
                    if isinstance(stamp, (int, float)):
                        clean_requests.append(float(stamp))
            clean_sessions[sid[:64]] = {
                "messages": messages,
                "requests": clean_requests,
                "createdAt": clamp_int(
                    session.get("createdAt"), 0, 4102444800, now_ts()
                ),
                "lastSeen": clamp_int(
                    session.get("lastSeen"), 0, 4102444800, now_ts()
                ),
            }
    state["sessions"] = clean_sessions

    raw_stats = raw.get("stats")
    if isinstance(raw_stats, dict):
        stats = state["stats"]
        stats["totalRequests"] = clamp_int(
            raw_stats.get("totalRequests"), 0, 10 ** 12, 0
        )
        stats["successful"] = clamp_int(
            raw_stats.get("successful"), 0, 10 ** 12, 0
        )
        stats["fallback"] = clamp_int(raw_stats.get("fallback"), 0, 10 ** 12, 0)
        model_usage = raw_stats.get("modelUsage")
        if isinstance(model_usage, dict):
            stats["modelUsage"] = {
                str(key)[:40]: clamp_int(value, 0, 10 ** 12, 0)
                for key, value in list(model_usage.items())[:200]
            }
        daily = raw_stats.get("dailyCounts")
        if isinstance(daily, dict):
            stats["dailyCounts"] = {
                str(key)[:10]: clamp_int(value, 0, 10 ** 12, 0)
                for key, value in list(daily.items())[-40:]
            }
    return state


def load_state():
    if not STATE_FILE.exists():
        return default_state()
    try:
        with open(STATE_FILE, "r", encoding="utf-8") as handle:
            raw = json.load(handle)
        return normalize_state(raw)
    except (OSError, ValueError, TypeError):
        return default_state()


def get_state():
    global STATE
    if STATE is None:
        STATE = load_state()
    return STATE


def env_api_key():
    for name in ("FAD_AI_API_KEY", "FEDRIKO_LLM_API_KEY", "ANTHROPIC_AUTH_TOKEN"):
        value = os.environ.get(name, "")
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


def resolve_api_key(model_id, secrets):
    own_key = secrets.get("modelKeys", {}).get(model_id, "")
    if own_key:
        return own_key, "model"
    default_key = secrets.get("defaultApiKey", "")
    if default_key:
        return default_key, "default"
    from_env = env_api_key()
    if from_env:
        return from_env, "env"
    return "", "none"


def public_models(models, secrets):
    result = []
    env_present = bool(env_api_key())
    default_present = bool(secrets.get("defaultApiKey"))
    for model in models:
        item = {key: copy.deepcopy(model[key]) for key in model}
        own_key = bool(secrets.get("modelKeys", {}).get(model["id"]))
        item["hasOwnKey"] = own_key
        item["hasKey"] = bool(own_key or default_present or env_present)
        result.append(item)
    return result


def public_config(state, secrets):
    config = copy.deepcopy(state["config"])
    return {
        "config": config,
        "models": public_models(state["models"], secrets),
        "defaultModelId": state["defaultModelId"],
        "hasDefaultKey": bool(secrets.get("defaultApiKey") or env_api_key()),
        "modelKeys": {
            model["id"]: bool(secrets.get("modelKeys", {}).get(model["id"]))
            for model in state["models"]
        },
    }


def public_stats(state):
    stats = state["stats"]
    day = today_key()
    daily = stats.get("dailyCounts", {})
    return {
        "totalRequests": int(stats.get("totalRequests", 0)),
        "successful": int(stats.get("successful", 0)),
        "fallback": int(stats.get("fallback", 0)),
        "todayRequests": int(daily.get(day, 0)),
        "dailyLimit": int(state["config"]["globalDailyLimit"]),
        "hourlyLimit": int(state["config"]["userHourlyLimit"]),
        "modelUsage": copy.deepcopy(stats.get("modelUsage", {})),
    }


def get_session(state, sid):
    session = state["sessions"].get(sid)
    if session is None:
        session = {
            "messages": [],
            "requests": [],
            "createdAt": now_ts(),
            "lastSeen": now_ts(),
        }
        state["sessions"][sid] = session
    session["lastSeen"] = now_ts()
    return session


def prune_sessions(state):
    sessions = state["sessions"]
    if len(sessions) <= MAX_SESSIONS:
        return
    ordered = sorted(
        sessions.items(), key=lambda pair: pair[1].get("lastSeen", 0), reverse=True
    )
    state["sessions"] = dict(ordered[:MAX_SESSIONS])


def register_request(state, session):
    """Проверка лимитов и регистрация запроса. Только под STATE_LOCK."""
    config = state["config"]
    current = time.time()
    session["requests"] = [
        stamp for stamp in session.get("requests", []) if current - stamp < 3600
    ]
    day = today_key()
    daily_counts = state["stats"].setdefault("dailyCounts", {})
    today_count = int(daily_counts.get(day, 0))

    if len(session["requests"]) >= int(config["userHourlyLimit"]):
        oldest = min(session["requests"])
        retry_after = max(1, int(3600 - (current - oldest)))
        return False, "hourly_limit", retry_after
    if today_count >= int(config["globalDailyLimit"]):
        return False, "daily_limit", 3600

    session["requests"].append(current)
    daily_counts[day] = today_count + 1
    for old_day in list(daily_counts.keys()):
        if old_day < day and len(daily_counts) > 40:
            daily_counts.pop(old_day, None)
    state["stats"]["totalRequests"] = int(state["stats"].get("totalRequests", 0)) + 1
    return True, "", 0


def build_context(messages, limit):
    selected = []
    for item in messages[-limit:]:
        role = item.get("role")
        content = item.get("content")
        if role not in ("user", "assistant") or not isinstance(content, str):
            continue
        content = content.strip()
        if not content:
            continue
        selected.append({"role": role, "content": content[:MAX_CONTEXT_ITEM_LENGTH]})

    merged = []
    for item in selected:
        if merged and merged[-1]["role"] == item["role"]:
            merged[-1]["content"] += "\n\n" + item["content"]
        else:
            merged.append(dict(item))
    while merged and merged[0]["role"] == "assistant":
        merged.pop(0)
    return merged


def build_queue(models, default_model_id, requested_id, cascade):
    enabled = [model for model in models if model.get("enabled")]
    if not enabled:
        return []
    selected = None
    for model in enabled:
        if model["id"] == requested_id:
            selected = model
            break
    if selected is None:
        for model in enabled:
            if model["id"] == default_model_id:
                selected = model
                break
    if selected is None:
        selected = enabled[0]
    if not cascade:
        return [selected]
    return [selected] + [model for model in enabled if model["id"] != selected["id"]]


def detect_api_format(model_config, config, api_key, base_url):
    explicit = model_config.get("apiFormat", "auto")
    if explicit in ("anthropic", "openai"):
        return explicit

    lowered_url = base_url.lower()
    if "/v1/messages" in lowered_url or "anthropic" in lowered_url:
        return "anthropic"
    if "/chat/completions" in lowered_url or "openai" in lowered_url:
        return "openai"
    if api_key.startswith("sk-ant-"):
        return "anthropic"

    model_name = str(model_config.get("model", "")).lower()
    if model_name.startswith("claude") or "claude" in model_name:
        return "anthropic"
    if model_name.startswith(("gpt", "o1", "o3", "o4", "deepseek", "qwen", "gemini")):
        return "openai"

    configured = config.get("apiFormat", "auto")
    if configured in ("anthropic", "openai"):
        return configured
    return "anthropic"


def build_api_url(base_url, api_format):
    base = base_url.rstrip("/")
    if api_format == "anthropic":
        if base.endswith("/v1/messages"):
            return base
        if base.endswith("/v1"):
            return base + "/messages"
        return base + "/v1/messages"
    if base.endswith("/chat/completions"):
        return base
    if base.endswith("/v1"):
        return base + "/chat/completions"
    return base + "/chat/completions"


def http_json(url, payload, headers, timeout=REQUEST_TIMEOUT):
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    request_headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "User-Agent": "Fad-AI-Red/1.0",
    }
    request_headers.update(headers)
    req = urllib.request.Request(url, data=body, headers=request_headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as response:
            raw = response.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        try:
            raw_error = exc.read().decode("utf-8", errors="replace")
        except Exception:
            raw_error = ""
        detail = ""
        try:
            parsed = json.loads(raw_error) if raw_error else {}
            if isinstance(parsed, dict):
                error_obj = parsed.get("error")
                if isinstance(error_obj, dict):
                    detail = str(error_obj.get("message", ""))[:300]
                elif isinstance(error_obj, str):
                    detail = error_obj[:300]
                if not detail:
                    detail = str(parsed.get("message", ""))[:300]
        except ValueError:
            detail = raw_error[:300]
        message = "HTTP %s" % exc.code
        if detail:
            message += ": " + detail
        raise ModelRequestError(message, kind="http_error", status=exc.code)
    except (urllib.error.URLError, socket.timeout, TimeoutError, ConnectionError) as exc:
        reason = getattr(exc, "reason", exc)
        raise ModelRequestError(
            "Сетевая ошибка: %s" % str(reason)[:250], kind="network_error"
        )
    except OSError as exc:
        raise ModelRequestError(
            "Сетевая ошибка: %s" % str(exc)[:250], kind="network_error"
        )

    try:
        data = json.loads(raw) if raw else {}
    except ValueError:
        raise ModelRequestError("API вернул некорректный JSON", kind="http_error")
    if not isinstance(data, dict):
        raise ModelRequestError("API вернул неожиданный ответ", kind="http_error")
    return data


def strip_emoji(text):
    """Удаляет Unicode-эмодзи, вариационные селекторы и ZWJ из ответа бота."""
    if not isinstance(text, str):
        return ""
    result = []
    for char in text:
        codepoint = ord(char)
        if codepoint in (0xFE0E, 0xFE0F, 0x200D, 0x20E3, 0x200B):
            continue
        if 0x1F000 <= codepoint <= 0x1FAFF:
            continue
        if 0x1FC00 <= codepoint <= 0x1FFFD:
            continue
        if 0x2600 <= codepoint <= 0x27BF:
            continue
        if codepoint in (0x3030, 0x303D, 0x3297, 0x3299):
            continue
        result.append(char)
    cleaned = "".join(result)
    cleaned = re.sub(r"[ \t]{3,}", "  ", cleaned)
    return cleaned.strip()


def extract_reply(data, api_format):
    if api_format == "anthropic":
        content = data.get("content")
        if isinstance(content, str) and content.strip():
            return content.strip()
        if isinstance(content, list):
            parts = []
            for block in content:
                if isinstance(block, dict) and isinstance(block.get("text"), str):
                    parts.append(block["text"])
                elif isinstance(block, str):
                    parts.append(block)
            text = "\n".join(part.strip() for part in parts if part.strip()).strip()
            if text:
                return text
        if isinstance(data.get("completion"), str) and data["completion"].strip():
            return data["completion"].strip()
    else:
        choices = data.get("choices")
        if isinstance(choices, list) and choices:
            first = choices[0]
            if isinstance(first, dict):
                message = first.get("message")
                if isinstance(message, dict):
                    content = message.get("content")
                    if isinstance(content, str) and content.strip():
                        return content.strip()
                    if isinstance(content, list):
                        parts = []
                        for block in content:
                            if isinstance(block, dict) and isinstance(
                                block.get("text"), str
                            ):
                                parts.append(block["text"])
                        text = "\n".join(
                            part.strip() for part in parts if part.strip()
                        ).strip()
                        if text:
                            return text
                if isinstance(first.get("text"), str) and first["text"].strip():
                    return first["text"].strip()
    raise ModelRequestError("API вернул пустой ответ", kind="http_error")


def sanitize_reply(text):
    cleaned = strip_emoji(text)
    if not cleaned:
        return "Внешняя модель вернула пустой ответ без текста."
    return cleaned[:MAX_MESSAGE_LENGTH * 4]


def call_model(model_config, config, api_key, context_messages):
    base_url = model_config.get("baseUrl") or config.get("baseUrl", "")
    if not base_url:
        raise ModelRequestError("Не задан Base URL", kind="config_error")
    api_format = detect_api_format(model_config, config, api_key, base_url)
    url = build_api_url(base_url, api_format)
    system_prompt = config.get("systemPrompt") or DEFAULT_SYSTEM_PROMPT

    headers = {}
    if api_format == "anthropic":
        headers["x-api-key"] = api_key
        headers["Authorization"] = "Bearer " + api_key
        headers["anthropic-version"] = "2023-06-01"
        payload = {
            "model": model_config["model"],
            "max_tokens": int(model_config.get("maxTokens", 1024)),
            "temperature": float(model_config.get("temperature", 0.7)),
            "system": system_prompt,
            "messages": context_messages,
        }
    else:
        headers["Authorization"] = "Bearer " + api_key
        payload = {
            "model": model_config["model"],
            "max_tokens": int(model_config.get("maxTokens", 1024)),
            "temperature": float(model_config.get("temperature", 0.7)),
            "messages": [{"role": "system", "content": system_prompt}]
            + context_messages,
        }

    started = time.time()
    data = http_json(url, payload, headers)
    latency_ms = int((time.time() - started) * 1000)
    text = sanitize_reply(extract_reply(data, api_format))
    return {
        "text": text,
        "apiFormat": api_format,
        "latencyMs": latency_ms,
    }


class ArithmeticErrorSafe(Exception):
    pass


def safe_arithmetic(expression):
    if len(expression) > 100:
        raise ArithmeticErrorSafe("too long")
    expression = expression.replace(",", ".").replace("^", "**")
    tree = ast.parse(expression, mode="eval")

    def evaluate(node):
        if isinstance(node, ast.Expression):
            return evaluate(node.body)
        if isinstance(node, ast.Constant):
            if isinstance(node.value, bool) or not isinstance(
                node.value, (int, float)
            ):
                raise ArithmeticErrorSafe("constant")
            return node.value
        if isinstance(node, ast.UnaryOp) and isinstance(
            node.op, (ast.UAdd, ast.USub)
        ):
            value = evaluate(node.operand)
            return value if isinstance(node.op, ast.UAdd) else -value
        if isinstance(node, ast.BinOp) and isinstance(
            node.op, (ast.Add, ast.Sub, ast.Mult, ast.Div, ast.Mod, ast.Pow)
        ):
            left = evaluate(node.left)
            right = evaluate(node.right)
            if isinstance(node.op, ast.Add):
                return left + right
            if isinstance(node.op, ast.Sub):
                return left - right
            if isinstance(node.op, ast.Mult):
                return left * right
            if isinstance(node.op, ast.Div):
                return left / right
            if isinstance(node.op, ast.Mod):
                return left % right
            if abs(right) > 100:
                raise ArithmeticErrorSafe("exponent")
            return left ** right
        raise ArithmeticErrorSafe("node")

    result = evaluate(tree)
    if isinstance(result, float):
        if result != result or result in (float("inf"), float("-inf")):
            raise ArithmeticErrorSafe("result")
        result = round(result, 10)
        if result.is_integer():
            result = int(result)
    return result


def try_arithmetic(message):
    text = message.strip()
    lowered = text.lower()
    for prefix in ("сколько будет", "посчитай", "вычисли", "calculate"):
        if lowered.startswith(prefix):
            text = text[len(prefix) :].strip()
            break
    text = text.strip().rstrip("=?!. ")
    if not text or len(text) > 100:
        return None
    if not re.fullmatch(r"[0-9+\-*/().,\s^%]+", text):
        return None
    if not re.search(r"\d", text) or not re.search(r"[+\-*/^%]", text):
        return None
    try:
        return safe_arithmetic(text)
    except (ArithmeticErrorSafe, SyntaxError, ValueError, TypeError, ZeroDivisionError):
        return None


def reason_text(reason):
    return {
        "disabled": "внешний ИИ отключён в настройках",
        "no_key": "не задан API-ключ",
        "no_models": "нет включённых моделей",
        "hourly_limit": "превышен лимит запросов в час для этой сессии",
        "daily_limit": "превышен суточный лимит запросов",
        "network_error": "произошла сетевая ошибка или таймаут",
        "http_error": "внешний API вернул ошибку",
        "config_error": "не заполнены параметры подключения",
        "empty_response": "внешняя модель вернула пустой ответ",
    }.get(reason, "внешний ИИ сейчас недоступен")


def local_fallback_answer(message, reason, config=None):
    text = message.strip()
    lowered = text.lower()

    arithmetic = try_arithmetic(text)
    if arithmetic is not None:
        return "Результат: %s" % arithmetic

    if re.search(r"\b(привет|здравствуй|здравствуйте|добрый день|добрый вечер|hello|hi)\b", lowered):
        return (
            "Здравствуйте. Я Fad AI Red и сейчас работаю в локальном режиме. "
            "Могу поддержать простой диалог, посчитать арифметическое выражение "
            "или подсказать, как подключить внешнюю модель."
        )

    if any(word in lowered for word in ("api", "ключ", "key", "base url", "baseurl", "подключ")):
        return (
            "Чтобы подключить внешний ИИ, откройте «Панель управления», укажите "
            "базовый HTTPS URL, выберите формат API auto, anthropic или openai, "
            "вставьте API-ключ и сохраните настройки. Ключ хранится только на сервере "
            "в отдельном секретном файле и не возвращается в интерфейс. "
            "После сохранения нажмите «Проверить модель»."
        )

    if any(word in lowered for word in ("помощь", "help", "что ты умеешь", "возможност")):
        return (
            "Я умею вести диалог через Anthropic Messages API и OpenAI-совместимые API, "
            "переключаться между моделями, использовать авто-каскад при ошибках, "
            "помнить последние сообщения сессии и считать простые выражения вроде 12*8+4. "
            "Сейчас активен локальный режим: %s." % reason_text(reason)
        )

    if "спасибо" in lowered:
        return "Пожалуйста. Если нужно, могу подсказать настройку API или посчитать выражение."

    return (
        "Я Fad AI Red. Сейчас отвечаю локально, потому что %s. "
        "Ваше сообщение сохранено в истории сессии. Проверьте настройки внешнего ИИ, "
        "API-ключ и доступность Base URL либо повторите запрос позже. "
        "Также я могу посчитать простое арифметическое выражение." % reason_text(reason)
    )


def session_cookie_sid():
    sid = request.cookies.get("fad_sid", "")
    if not re.fullmatch(r"[a-f0-9]{32}", sid or ""):
        return uuid.uuid4().hex, True
    return sid, False


def make_response(payload, sid=None, status=200):
    response = jsonify(payload)
    response.status_code = status
    if sid:
        response.set_cookie(
            "fad_sid",
            sid,
            max_age=60 * 60 * 24 * 30,
            httponly=True,
            samesite="Lax",
        )
    return response


def find_model(models, model_id):
    for model in models:
        if model["id"] == model_id:
            return model
    return None


@app.get("/")
def index():
    return render_template("index.html")


@app.get("/health")
def health():
    return jsonify(
        {
            "status": "ok",
            "app": "Fad AI Red",
            "time": now_ts(),
            "optionalModules": {
                "fad_ai_gateway": (BASE_DIR / "fad_ai_gateway.py").exists(),
                "fedriko_mini_nn": (BASE_DIR / "fedriko_mini_nn.py").exists(),
            },
        }
    )


@app.get("/api/bootstrap")
def api_bootstrap():
    sid, _ = session_cookie_sid()
    with STATE_LOCK:
        state = get_state()
        session = get_session(state, sid)
        secrets = load_secrets()
        payload = public_config(state, secrets)
        payload.update(
            {
                "messages": copy.deepcopy(session["messages"]),
                "stats": public_stats(state),
                "sessionId": sid,
                "maxMessageLength": MAX_MESSAGE_LENGTH,
                "serverTime": now_ts(),
            }
        )
        prune_sessions(state)
        save_state(state)
    return make_response(payload, sid)


@app.route("/api/config", methods=["GET", "POST"])
def api_config():
    sid, _ = session_cookie_sid()

    if request.method == "GET":
        with STATE_LOCK:
            state = get_state()
            secrets = load_secrets()
            payload = public_config(state, secrets)
            payload["stats"] = public_stats(state)
        return make_response(payload, sid)

    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return make_response({"ok": False, "error": "Ожидался JSON-объект"}, sid, 400)

    with STATE_LOCK:
        state = get_state()
        secrets = load_secrets()
        new_secrets = copy.deepcopy(secrets)
        config = state["config"]

        if isinstance(payload.get("externalAiEnabled"), bool):
            config["externalAiEnabled"] = payload["externalAiEnabled"]
        if isinstance(payload.get("fallbackCascade"), bool):
            config["fallbackCascade"] = payload["fallbackCascade"]

        if "baseUrl" in payload:
            try:
                config["baseUrl"] = normalize_base_url(payload.get("baseUrl"))
            except ValueError as exc:
                return make_response({"ok": False, "error": str(exc)}, sid, 400)

        if "apiFormat" in payload:
            api_format = clean_text(payload.get("apiFormat"), 20, "auto").lower()
            if api_format not in ("auto", "anthropic", "openai"):
                return make_response(
                    {"ok": False, "error": "Недопустимый формат API"}, sid, 400
                )
            config["apiFormat"] = api_format

        if "contextMessages" in payload:
            config["contextMessages"] = clamp_int(
                payload.get("contextMessages"), 2, 20, config["contextMessages"]
            )
        if "userHourlyLimit" in payload:
            config["userHourlyLimit"] = clamp_int(
                payload.get("userHourlyLimit"), 1, 10000, config["userHourlyLimit"]
            )
        if "globalDailyLimit" in payload:
            config["globalDailyLimit"] = clamp_int(
                payload.get("globalDailyLimit"),
                1,
                1000000,
                config["globalDailyLimit"],
            )
        if "systemPrompt" in payload:
            prompt = payload.get("systemPrompt")
            if not isinstance(prompt, str):
                return make_response(
                    {"ok": False, "error": "Системная инструкция должна быть текстом"},
                    sid,
                    400,
                )
            config["systemPrompt"] = prompt.strip()[:8000] or DEFAULT_SYSTEM_PROMPT

        id_aliases = {}
        if payload.get("clearApiKey") is True:
            new_secrets["defaultApiKey"] = ""
        if "apiKey" in payload:
            api_key = payload.get("apiKey")
            if not isinstance(api_key, str):
                return make_response(
                    {"ok": False, "error": "API-ключ должен быть строкой"}, sid, 400
                )
            if api_key.strip():
                new_secrets["defaultApiKey"] = api_key.strip()[:4096]

        if "models" in payload:
            raw_models = payload.get("models")
            if not isinstance(raw_models, list):
                return make_response(
                    {"ok": False, "error": "models должен быть массивом"}, sid, 400
                )
            if len(raw_models) > MAX_MODELS:
                return make_response(
                    {"ok": False, "error": "Слишком много моделей"}, sid, 400
                )
            normalized_models = []
            used_ids = set()
            key_operations = []
            id_aliases = {}
            try:
                for index, raw_model in enumerate(raw_models):
                    model = normalize_model(raw_model, index, used_ids)
                    normalized_models.append(model)
                    if isinstance(raw_model, dict):
                        key_operations.append((model["id"], raw_model))
                        prev_raw = clean_text(raw_model.get("prevId"), 40).lower()
                        prev_raw = re.sub(r"[^a-z0-9_-]+", "-", prev_raw).strip("-_")
                        if prev_raw:
                            id_aliases[prev_raw] = model["id"]
            except ValueError as exc:
                return make_response(
                    {"ok": False, "error": "Модель %d: %s" % (index + 1, exc)},
                    sid,
                    400,
                )

            for model_id, raw_model in key_operations:
                prev_id = clean_text(raw_model.get("prevId"), 40).lower()
                prev_id = re.sub(r"[^a-z0-9_-]+", "-", prev_id).strip("-_")
                if raw_model.get("clearApiKey") is True:
                    new_secrets["modelKeys"].pop(model_id, None)
                    if prev_id:
                        new_secrets["modelKeys"].pop(prev_id, None)
                model_api_key = raw_model.get("apiKey")
                if model_api_key is not None and not isinstance(model_api_key, str):
                    return make_response(
                        {"ok": False, "error": "Ключ модели должен быть строкой"},
                        sid,
                        400,
                    )
                if isinstance(model_api_key, str) and model_api_key.strip():
                    new_secrets["modelKeys"][model_id] = model_api_key.strip()[:4096]
                elif (
                    prev_id
                    and prev_id != model_id
                    and prev_id in new_secrets["modelKeys"]
                    and model_id not in new_secrets["modelKeys"]
                ):
                    new_secrets["modelKeys"][model_id] = new_secrets["modelKeys"].pop(
                        prev_id
                    )

            new_ids = {model["id"] for model in normalized_models}
            new_secrets["modelKeys"] = {
                key: value
                for key, value in new_secrets["modelKeys"].items()
                if key in new_ids
            }
            state["models"] = normalized_models

        if "defaultModelId" in payload:
            requested_default = clean_text(payload.get("defaultModelId"), 40)
            requested_default = re.sub(
                r"[^a-z0-9_-]+", "-", requested_default.lower()
            ).strip("-_")
            if requested_default in id_aliases:
                requested_default = id_aliases[requested_default]
            if requested_default and not find_model(
                state["models"], requested_default
            ):
                return make_response(
                    {"ok": False, "error": "Основная модель не найдена"}, sid, 400
                )
            state["defaultModelId"] = requested_default

        model_ids = {model["id"] for model in state["models"]}
        if state["defaultModelId"] not in model_ids:
            state["defaultModelId"] = state["models"][0]["id"] if state["models"] else ""

        save_secrets(new_secrets)
        save_state(state)
        response_payload = public_config(state, new_secrets)
        response_payload["ok"] = True
        response_payload["stats"] = public_stats(state)
    return make_response(response_payload, sid)


@app.post("/api/config/test")
def api_config_test():
    sid, _ = session_cookie_sid()
    payload = request.get_json(silent=True) or {}
    model_id = clean_text(payload.get("modelId"), 40)

    with STATE_LOCK:
        state = get_state()
        secrets = load_secrets()
        config = copy.deepcopy(state["config"])
        model = find_model(state["models"], model_id) if model_id else None
        if model is None:
            model = find_model(state["models"], state["defaultModelId"])
        if model is None and state["models"]:
            model = state["models"][0]
        if model is None:
            return make_response(
                {"ok": False, "error": "Нет моделей для проверки"}, sid, 400
            )
        model_config = copy.deepcopy(model)
        api_key, key_source = resolve_api_key(model_config["id"], secrets)
        base_url = model_config.get("baseUrl") or config.get("baseUrl", "")

    if not base_url:
        return make_response(
            {"ok": False, "error": "Не задан Base URL"}, sid, 400
        )
    if not api_key:
        return make_response(
            {
                "ok": False,
                "error": "API-ключ не задан. Сохраните ключ на сервере или задайте переменную окружения.",
            },
            sid,
            400,
        )

    test_messages = [
        {
            "role": "user",
            "content": "Ответь одним коротким словом: соединение установлено.",
        }
    ]
    try:
        result = call_model(model_config, config, api_key, test_messages)
        return make_response(
            {
                "ok": True,
                "modelId": model_config["id"],
                "modelName": model_config["name"],
                "reply": result["text"][:1000],
                "apiFormat": result["apiFormat"],
                "latencyMs": result["latencyMs"],
                "keySource": key_source,
            },
            sid,
        )
    except ModelRequestError as exc:
        return make_response(
            {
                "ok": False,
                "modelId": model_config["id"],
                "modelName": model_config["name"],
                "error": str(exc),
                "kind": exc.kind,
            },
            sid,
            200,
        )
    except Exception:
        return make_response(
            {
                "ok": False,
                "modelId": model_config["id"],
                "modelName": model_config["name"],
                "error": "Непредвиденная ошибка при проверке модели",
            },
            sid,
            200,
        )


@app.post("/api/chat")
def api_chat():
    sid, _ = session_cookie_sid()
    payload = request.get_json(silent=True) or {}
    message_text = payload.get("message")
    if not isinstance(message_text, str) or not message_text.strip():
        return make_response(
            {"ok": False, "error": "Сообщение не должно быть пустым"}, sid, 400
        )
    message_text = message_text.strip()
    if len(message_text) > MAX_MESSAGE_LENGTH:
        return make_response(
            {
                "ok": False,
                "error": "Сообщение длиннее %d символов" % MAX_MESSAGE_LENGTH,
            },
            sid,
            400,
        )
    requested_model_id = clean_text(payload.get("modelId"), 40)

    with STATE_LOCK:
        state = get_state()
        session = get_session(state, sid)
        secrets = load_secrets()
        config = copy.deepcopy(state["config"])
        models = copy.deepcopy(state["models"])
        default_model_id = state["defaultModelId"]

        allowed, limit_reason, retry_after = register_request(state, session)
        user_message = {
            "id": uuid.uuid4().hex,
            "role": "user",
            "content": message_text,
            "ts": now_ts(),
            "modelId": requested_model_id,
            "modelName": "",
            "fallback": False,
        }
        session["messages"].append(user_message)
        session["messages"] = session["messages"][-MAX_HISTORY_MESSAGES:]
        context = build_context(
            session["messages"], int(config.get("contextMessages", 8))
        )
        queue = build_queue(
            models,
            default_model_id,
            requested_model_id,
            bool(config.get("fallbackCascade")),
        )
        prune_sessions(state)
        save_state(state)

    if not allowed:
        reply_text = local_fallback_answer(message_text, limit_reason, config)
        used_model_id = ""
        used_model_name = "Локальный режим"
        fallback = True
        reason = limit_reason
        attempted = []
    elif not config.get("externalAiEnabled"):
        reply_text = local_fallback_answer(message_text, "disabled", config)
        used_model_id = ""
        used_model_name = "Локальный режим"
        fallback = True
        reason = "disabled"
        attempted = []
    elif not queue:
        reply_text = local_fallback_answer(message_text, "no_models", config)
        used_model_id = ""
        used_model_name = "Локальный режим"
        fallback = True
        reason = "no_models"
        attempted = []
    else:
        reply_text = ""
        used_model_id = ""
        used_model_name = ""
        fallback = False
        reason = ""
        attempted = []
        any_key = False
        last_kind = "network_error"
        last_error = ""

        for model_config in queue:
            api_key, _key_source = resolve_api_key(model_config["id"], secrets)
            if not api_key:
                attempted.append(
                    {"modelId": model_config["id"], "error": "API-ключ не задан"}
                )
                continue
            any_key = True
            try:
                result = call_model(model_config, config, api_key, context)
                reply_text = result["text"]
                used_model_id = model_config["id"]
                used_model_name = model_config["name"]
                reason = ""
                attempted.append(
                    {
                        "modelId": model_config["id"],
                        "ok": True,
                        "apiFormat": result["apiFormat"],
                        "latencyMs": result["latencyMs"],
                    }
                )
                break
            except ModelRequestError as exc:
                last_kind = exc.kind
                last_error = str(exc)
                attempted.append(
                    {
                        "modelId": model_config["id"],
                        "ok": False,
                        "error": str(exc)[:300],
                        "kind": exc.kind,
                    }
                )
                continue
            except Exception:
                last_kind = "network_error"
                last_error = "Непредвиденная ошибка"
                attempted.append(
                    {
                        "modelId": model_config["id"],
                        "ok": False,
                        "error": "Непредвиденная ошибка",
                        "kind": "network_error",
                    }
                )
                continue

        if not reply_text:
            if not any_key:
                reason = "no_key"
            else:
                reason = last_kind or "network_error"
            reply_text = local_fallback_answer(message_text, reason, config)
            used_model_id = ""
            used_model_name = "Локальный режим"
            fallback = True
            if last_error:
                app.logger.warning("Fad AI Red fallback: %s", last_error[:300])

    assistant_message = {
        "id": uuid.uuid4().hex,
        "role": "assistant",
        "content": reply_text,
        "ts": now_ts(),
        "modelId": used_model_id,
        "modelName": used_model_name,
        "fallback": fallback,
    }

    with STATE_LOCK:
        state = get_state()
        session = state["sessions"].get(sid)
        if session is not None:
            session["messages"].append(assistant_message)
            session["messages"] = session["messages"][-MAX_HISTORY_MESSAGES:]
            session["lastSeen"] = now_ts()
        stats = state["stats"]
        if fallback:
            stats["fallback"] = int(stats.get("fallback", 0)) + 1
        else:
            stats["successful"] = int(stats.get("successful", 0)) + 1
            if used_model_id:
                usage = stats.setdefault("modelUsage", {})
                usage[used_model_id] = int(usage.get(used_model_id, 0)) + 1
        save_state(state)
        stats_payload = public_stats(state)

    response_payload = {
        "ok": True,
        "reply": reply_text,
        "userMessage": user_message,
        "assistantMessage": assistant_message,
        "modelId": used_model_id,
        "modelName": used_model_name,
        "fallback": fallback,
        "reason": reason,
        "attempted": attempted,
        "stats": stats_payload,
    }
    if not allowed:
        response_payload["retryAfter"] = retry_after
    return make_response(response_payload, sid)


@app.post("/api/chat/reset")
def api_chat_reset():
    sid, _ = session_cookie_sid()
    with STATE_LOCK:
        state = get_state()
        session = get_session(state, sid)
        session["messages"] = []
        session["lastSeen"] = now_ts()
        save_state(state)
    return make_response({"ok": True, "messages": []}, sid)


@app.errorhandler(413)
def too_large(_error):
    return make_response({"ok": False, "error": "Слишком большой запрос"}, status=413)


@app.errorhandler(404)
def not_found(_error):
    if request.path.startswith("/api/"):
        return make_response({"ok": False, "error": "Не найдено"}, status=404)
    return render_template("index.html"), 404


@app.errorhandler(500)
def internal_error(_error):
    if request.path.startswith("/api/"):
        return make_response(
            {"ok": False, "error": "Внутренняя ошибка сервера"}, status=500
        )
    return render_template("index.html"), 500


with STATE_LOCK:
    STATE = load_state()


if __name__ == "__main__":
    port = clamp_int(os.environ.get("PORT"), 1, 65535, 5000)
    app.run(host="0.0.0.0", port=port, debug=False)
