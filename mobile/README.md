# klee 0.46.0 / Prompt4646

Текущая версия: **0.46.0 /112**, `ai.fed.mobile`. Автоматизация APK + Pages, атомарный GitHub push, SHA-привязанная карточка сборки. Подробная настройка Secrets, права PAT, ограничения Node20 и проверки: [README_PROMPT4646.md](README_PROMPT4646.md). Предыдущие UI-исправления4545 сохранены. Удалённая установка workflow/Pages в этой сессии не выполнялась.

---

# klee 0.45.0 — Prompt 4545

Android applicationId **ai.fed.mobile**, versionCode **111**. Сохранён прежний сертификат SHA-256 `6cc03ca606f2efffaeb63ca218044dac7259615355e978d5394c298554eaeb73`. Установка поверх текущей версии без удаления данных. Приватный signing key не входит в архивы.

## Четыре исправления

### 1. Меню Plus — непосредственно от кнопки
`positionAttachmentMenu()` берёт реальный `btnPlus.getBoundingClientRect()`: left=rect.left, bottom=innerHeight-rect.top+8. К карточке добавляется `.plus-menu-popover`. Удалён старый прозрачный отступ размером с композер: видимая карточка, а не пустой контейнер, расположена в 8px над кнопкой. Меню теперь намеренно раскрывается поверх текстового поля, как требует4545.

Анимация280мс: scale(.25)/opacity0 → scale(1)/opacity1, transform-origin bottom left, cubic-bezier(.22,1.12,.36,1). При пользовательском закрытии — обратно. В main.js внесена необходимая однострочная интеграция: повторное нажатие Plus больше не вызывает немедленное display:none и не обрывает CSS-анимацию. Нажатие снаружи тоже закрывает плавно. Немедленное lifecycle-закрытие при teardown/смене экрана сохранено.

Фон rgba(255,255,255,.96) / rgba(28,28,32,.96), blur28px. Шесть действий, switch поиска, tap/hold/drag selection и SVG Plus/X сохранены. Во время скрытия невидимая карточка не перехватывает нажатия.

### 2. Плотная карточка глубины
Фактический ID проекта — `#depthPopover`. При инициализации UI он получает `.effort-popover` и перемещается в `document.body`, иначе z9995 оставался бы заперт в stacking context композера. Карточка привязана к rect композера через resize/visualViewport и MutationObserver состояния; без постоянного polling. При dispose возвращается домой.

Фон rgba(255,255,255,.97) / rgba(28,28,32,.97), тень0/12/32/.16, z9995. Убраны псевдоэлементы рефракции/размывания переднего текста. Существующие ползунок, уровни MIN…ULTRA, сохранение настроек, inert композера, Escape/Back и ошибки сохранения не изменялись.

### 3. Фиксированная непрозрачная шторка
Sidebar fixed: top/bottom/left8px, width min(320px,86vw), radius28, z9998, opacity1. Светлая поверхность #f6f5f2, тёмная #161618. Панель и футер тоже полностью непрозрачны.

Внутренний верхний padding —12px+safe-area. Убран внешний вертикальный скролл всей панели, из-за которого профиль и режимы могли уезжать за верхнюю границу. При открытии сбрасывается прежняя позиция скролла панели. История прокручивается отдельно. На низком экране карточка инструментов кода ограничивает высоту и получает собственную прокрутку; верхние элементы сохраняют положение. На крайне низком viewport доступная область истории естественно ограничена физической высотой экрана.

### 4. Барабан без белого провала
Сохранены body-mounted `#modelWheelBackdrop` z9990 и `#modelWheelPopover` z9999. Композер, его wrapper/капсулы и пилюля понижены до z20. Пилюля и исходное название принудительно остаются видимыми, включая случай устаревших inline-wheel классов.

В первом кадре растущей оболочки есть безопасно скопированная через textContent подпись пилюли: белая начальная поверхность больше не закрывает название пустым прямоугольником. Подпись плавно уступает место списку, а при сжатии возвращается после затухания списка. Сохранены232px/280px геометрия4343, fade120/close260, fuzzy-поиск,36 моделей, права доступа, очередь выбора, наружное закрытие, фокус и teardown.

## Полные файлы
`full-files.zip` / `full-files.txt` содержат полные styles.css, mobile.css, ui.js, model-wheel.js и необходимую интеграцию main.js, тест и метаданные. Не сокращённые patch-фрагменты. `manifest.json` — размеры и SHA-256. `complete.zip` — весь проект, подписанный APK, полные файлы, отчёты и скриншоты.

## Проверки
- **614/614 unit tests** без отключения существующих проверок.
- **102/102 JS syntax + module graph**, ноль циклов.
- `browser-visual-4545.mjs`: light/dark320/390/768; точный видимый якорь Plus/отсутствие моста/материал/закрытие; body-depth z9995 и управление ползунком; drawer inset8/z9998/непрозрачность/неподвижный верх; body-wheel z9999 и подпись в первом кадре; composer20; высота520px и cleanup.
- `browser-wheel-4343.mjs`: портал, принудительное clipping/transform композера, геометрия, fade120/close260, выбор/наружное закрытие/Escape, fuzzy/empty/reopen, resize, hold, reduced motion, remount.
- Actual main.js + Firebase emulators: регистрация, cached reload, UID switch, Menu/NewChat/Model/Plus/Send и mocked SSE, изоляция необязательных сбоев. Финальный прогон выполнен после изменения закрытия Plus.
- Подпись/applicationId/version APK и побайтное совпадение production web assets проверены. Test bridge/fault injection в APK не включены.

## Сборка
Node22.12+, JDK21, Android SDK34/build-tools34.0.0:

```sh
npm ci
npm run build
npx cap sync android
cd android
./gradlew assembleRelease --no-daemon --max-workers=1
```

Для прежней подписи нужны оригинальный keystore и KLEE_KEYSTORE/KLEE_STORE_PASSWORD/KLEE_KEY_ALIAS/KLEE_KEY_PASSWORD. Новый автоматически созданный ключ не даст совместимого обновления. По умолчанию используется существующий debug keystore пользователя. SDK задаётся ANDROID_HOME или локальным local.properties. Ключи, PAT, local.properties и build output в source archive не входят.

```sh
node --test --test-concurrency=2 tests/*.test.js
node tools/check-modules3838.mjs
node tests/browser-visual-4545.mjs
node tests/browser-wheel-4343.mjs
npx --yes firebase-tools@13.35.1 emulators:exec --config startup-emulator3838.json --only auth,firestore --project fed-ai-local-rules-test 'node tests/browser-startup-3838.mjs'
```

Browser tests требуют Chromium/system dependencies Playwright. Абсолютные пути отчётов /home/user/releases/... при переносе замените своими. Старые визуальные harnesses4242/4444 проверяют отменённый прозрачный мост/нулевые отступы шторки и не являются критериями4545.

Физический Android, реальная вибрация/микрофон и120FPS не проверялись. Платные API и настоящий PAT не использовались. Production Firebase rules не публиковались. GitHub этой задачей не обновлялся. Биллинг, серверная авторизация и per-UID данные не менялись.
