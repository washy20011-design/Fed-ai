"""Постоянное хранилище Fed.ai на Firebase Firestore.

Приоритет credentials:
1. FIREBASE_KEY_JSON (JSON service account в переменной окружения);
2. firebase_key.json в корне проекта;
3. /etc/secrets/firebase_key.json (Render Secret File).

Если Firebase не настроен или недоступен, используется локальный атомарный JSON-fallback.
Модуль не зависит от app.py, поэтому не создаёт циклических импортов.
"""

import base64
import json
import os
import threading
import time
import uuid
import zlib
from typing import Any, Dict, List, Optional


class FirebaseStore:
    def __init__(self, fallback_path: str):
        self.fallback_path = fallback_path
        self.lock = threading.RLock()
        self.client = None
        self.enabled = False
        self.last_error = ""
        self._init_firebase()

    def _init_firebase(self) -> None:
        try:
            import firebase_admin
            from firebase_admin import credentials, firestore
        except Exception as exc:
            self.last_error = f"firebase-admin не установлен: {exc}"
            print("[firebase] " + self.last_error)
            return

        raw = (os.environ.get("FIREBASE_KEY_JSON") or "").strip()
        cert = None
        if raw:
            try:
                cert = credentials.Certificate(json.loads(raw))
            except Exception as exc:
                self.last_error = f"Некорректный FIREBASE_KEY_JSON: {exc}"
                print("[firebase] " + self.last_error)
                return
        else:
            candidates = [
                os.path.join(os.path.dirname(os.path.abspath(__file__)), "firebase_key.json"),
                "/etc/secrets/firebase_key.json",
            ]
            for path in candidates:
                if os.path.isfile(path):
                    try:
                        cert = credentials.Certificate(path)
                        break
                    except Exception as exc:
                        self.last_error = f"Не удалось прочитать {path}: {exc}"
                        print("[firebase] " + self.last_error)

        if cert is None:
            self.last_error = "Firebase credentials не найдены; включён локальный fallback"
            print("[firebase] " + self.last_error)
            return

        try:
            try:
                firebase_admin.get_app()
            except ValueError:
                firebase_admin.initialize_app(cert)
            self.client = firestore.client()
            self.enabled = True
            self.last_error = ""
            print("[firebase] Firestore подключён")
        except Exception as exc:
            self.client = None
            self.enabled = False
            self.last_error = f"Ошибка инициализации Firestore: {exc}"
            print("[firebase] " + self.last_error)

    @property
    def status(self) -> Dict[str, Any]:
        return {
            "enabled": self.enabled,
            "backend": "firestore" if self.enabled else "local-json",
            "fallback_path": self.fallback_path,
            "last_error": self.last_error,
        }

    @staticmethod
    def _encode(state: Dict[str, Any]) -> str:
        raw = json.dumps(state, ensure_ascii=False, separators=(",", ":"), default=str).encode("utf-8")
        return base64.b64encode(zlib.compress(raw, 6)).decode("ascii")

    @staticmethod
    def _decode(blob: str) -> Dict[str, Any]:
        raw = zlib.decompress(base64.b64decode(blob.encode("ascii")))
        data = json.loads(raw.decode("utf-8"))
        return data if isinstance(data, dict) else {}

    def save_snapshot(self, state: Dict[str, Any]) -> bool:
        """Сохраняет снимок всех таблиц. Возвращает True при успешной записи."""
        blob = self._encode(state)
        chunks = [blob[i:i + 600_000] for i in range(0, len(blob), 600_000)] or [""]
        with self.lock:
            if self.enabled and self.client is not None:
                try:
                    col = self.client.collection("store_data")
                    old_snapshot_id = ""
                    try:
                        old_meta = col.document("snapshot_meta").get()
                        if old_meta.exists:
                            old_snapshot_id = str((old_meta.to_dict() or {}).get("snapshot_id") or "")
                    except Exception:
                        pass
                    snapshot_id = uuid.uuid4().hex
                    # Сначала записываем полный новый снимок, затем атомарно
                    # переключаем метаданные. Читатели никогда не увидят смесь чанков.
                    for i, chunk in enumerate(chunks):
                        col.document(f"snapshot_chunk_{snapshot_id}_{i:04d}").set({"data": chunk})
                    col.document("snapshot_meta").set({
                        "snapshot_id": snapshot_id,
                        "chunk_count": len(chunks),
                        "updated_at": time.strftime("%Y-%m-%d %H:%M:%S", time.gmtime()),
                        "version": 2,
                    })
                    # Удаляем только предыдущий снимок. Такой подход безопасен
                    # даже при одновременных записях из нескольких worker'ов Render.
                    if old_snapshot_id:
                        for old in col.stream():
                            name = old.id
                            if name.startswith(f"snapshot_chunk_{old_snapshot_id}_"):
                                try:
                                    old.reference.delete()
                                except Exception:
                                    pass
                    self._mirror_collections(state)
                    self.last_error = ""
                    return True
                except Exception as exc:
                    self.last_error = f"Firestore save failed: {exc}"
                    print("[firebase] " + self.last_error)
                    # Не роняем приложение: пробуем локальный fallback.

            try:
                os.makedirs(os.path.dirname(self.fallback_path) or ".", exist_ok=True)
                tmp = self.fallback_path + ".tmp"
                with open(tmp, "w", encoding="utf-8") as fh:
                    fh.write(blob)
                os.replace(tmp, self.fallback_path)
                return True
            except Exception as exc:
                self.last_error = f"Local fallback save failed: {exc}"
                print("[firebase] " + self.last_error)
                return False

    def load_snapshot(self) -> Optional[Dict[str, Any]]:
        with self.lock:
            if self.enabled and self.client is not None:
                try:
                    col = self.client.collection("store_data")
                    meta = col.document("snapshot_meta").get()
                    if not meta.exists:
                        return None
                    meta_data = meta.to_dict() or {}
                    count = int(meta_data.get("chunk_count") or 0)
                    if count <= 0:
                        return {}
                    snapshot_id = str(meta_data.get("snapshot_id") or "")
                    parts = []
                    for i in range(count):
                        name = (f"snapshot_chunk_{snapshot_id}_{i:04d}" if snapshot_id
                                else f"snapshot_chunk_{i:04d}")
                        doc = col.document(name).get()
                        if not doc.exists:
                            return None
                        parts.append(str((doc.to_dict() or {}).get("data") or ""))
                    self.last_error = ""
                    return self._decode("".join(parts))
                except Exception as exc:
                    self.last_error = f"Firestore load failed: {exc}"
                    print("[firebase] " + self.last_error)

            try:
                with open(self.fallback_path, "r", encoding="utf-8") as fh:
                    blob = fh.read().strip()
                return self._decode(blob) if blob else None
            except FileNotFoundError:
                return None
            except Exception as exc:
                self.last_error = f"Local fallback load failed: {exc}"
                print("[firebase] " + self.last_error)
                return None

    def _mirror_collections(self, state: Dict[str, Any]) -> None:
        """Дублирует ключевые сущности в отдельные коллекции Firestore."""
        if not self.enabled or self.client is None:
            return
        mapping = {
            "users": ("users", lambda row: str(row.get("id"))),
            "chats": ("chats", lambda row: str(row.get("id"))),
            "sessions": ("user_sessions", lambda row: str(row.get("token") or row.get("id") or "")),
        }
        for source, (target, doc_id) in mapping.items():
            rows = state.get(source) or []
            if not isinstance(rows, list):
                continue
            for start in range(0, len(rows), 400):
                batch = self.client.batch()
                used = 0
                for row in rows[start:start + 400]:
                    if not isinstance(row, dict):
                        continue
                    key = doc_id(row)
                    if not key:
                        continue
                    batch.set(self.client.collection(target).document(key), dict(row))
                    used += 1
                if used:
                    batch.commit()
