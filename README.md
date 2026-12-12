# Fed.ai

Flask-приложение Fed.ai с чатом, студией Fed Code, загрузкой файлов, веб-поиском и админ-панелью.

## Постоянное хранилище

Приложение поддерживает Firebase Firestore и graceful fallback на локальный сжатый JSON-снимок.

Credentials проверяются в таком порядке:

1. `FIREBASE_KEY_JSON` — полный JSON service account в переменной окружения Render;
2. `firebase_key.json` в корне проекта;
3. `/etc/secrets/firebase_key.json` — Render Secret File.

Если credentials отсутствуют или Firestore недоступен, приложение продолжает работать с локальным fallback и печатает предупреждение в лог. При пустой локальной БД состояние восстанавливается из последнего снапшота.

Firestore использует:

- `store_data/snapshot_meta` и чанки `store_data/snapshot_chunk_*` — атомарный снапшок всех таблиц;
- `users`, `chats`, `user_sessions` — зеркальные коллекции для удобного доступа.

## Переменные окружения Render

Обязательные для продакшена:

- `ADMIN_PASSWORD` — пароль администратора;
- `ADMIN_TOKEN` — токен входа администратора;
- `API_KEY` или `OPENAI_API_KEY` — ключ LLM-шлюза;
- `FIREBASE_KEY_JSON` — JSON service account Firebase (либо Secret File `firebase_key.json`).

Рекомендуемые:

- `DATA_DIR` — каталог на постоянном диске Render, например `/var/data`;
- `DATABASE_URL` — внешний PostgreSQL, если нужен отдельный SQL backend;
- `API_BASE_URL` и `API_BACKUP_URL` — основной и резервный LLM-шлюзы;
- `GITHUB_TOKEN`, `GITHUB_API`, `GITHUB_AUTHOR` — GitHub-инструменты студии;
- `TBANK_PHONE` — телефон для Т-Банк платежей.

Настройки ретраев и агента также доступны в админ-панели:

- `llm_retry_max` — до 3 ретраев по умолчанию;
- `llm_retry_base_delay` — базовая задержка 0.75 секунды;
- `agent_step_delay` — микропауза 0.2 секунды между итерациями.

## Fed Code

- До 100 автономных итераций.
- Планирование, выполнение, проверка и продолжение без вопроса «Продолжить?».
- SSE keep-alive каждые 10 секунд при молчании модели.
- OpenAI/Anthropic native `tool_calls`, `[[TOOL]]`, JSON и DSML.
- Скрытые попытки переформулировки повреждённого вызова инструмента.
- Чтение файлов порциями до 180 строк, `search_code` — до 20 совпадений.
- В истории полными остаются только результаты последних 3 инструментов; старые заменяются короткими заглушками.
- Для простых инструментов используется `reasoning_effort=low`; высокий уровень сохраняется для финального анализа и сложной генерации кода.
- Сырые `[[TOOL]]`/DSML-теги не отправляются в UI.
- Ограничение reasoning до 1200 символов и скрытый перезапуск при повторении токенов.

## Проверка

```bash
python -m py_compile app.py firebase_db.py
python -m unittest discover -s tests -v
```

## Автономный Android-клиент

Новый клиент находится в [`mobile/`](mobile/README.md). Он использует Capacitor, Firebase Client SDK и прямые запросы к LLM без Render. Автосборка APK — workflow `Android APK`. Перед входом необходимо включить Firebase Email/Password Auth и опубликовать проверенные правила Firestore. Полный список реализованных возможностей и ограничений переноса указан в документации клиента.


## klee Android — актуальная мобильная версия

Исходники Capacitor Android находятся в [`mobile/`](mobile/README.md).
Актуальная версия: **0.42.0 / versionCode 108**, applicationId `ai.fed.mobile`.
Редизайн 4242: минимальная шапка, три капсулы композера, меню + с выбором удержанием.
Установочный APK с прежней подписью: [Release v0.42.0](https://github.com/washy20011-design/Fed-ai/releases/tag/v0.42.0).
CI debug APK подписывается отдельным временным CI-сертификатом; для совместимого обновления используйте APK из Release. Закрытый ключ исходной подписи не публикуется.
