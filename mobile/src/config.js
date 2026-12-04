// Fed AI — клиентская конфигурация (Android / Capacitor).
// Firebase web-конфиг не является секретом, но API-ключ LLM по умолчанию
// встроен в приложение по требованию владельца и может быть переопределён
// в настройках внутри APK. Рекомендуется ограничить ключ по IP/лимитам на стороне шлюза.
export const firebaseConfig = {
  apiKey: "AIzaSyCR-MezJVTbhNNRenLHWz-GV1doK6Nqi1A",
  authDomain: "fedriko-shops.firebaseapp.com",
  projectId: "fedriko-shops",
  storageBucket: "fedriko-shops.firebasestorage.app",
  messagingSenderId: "89955876472",
  appId: "1:89955876472:web:ba181021688d11f8cab78d",
  measurementId: "G-BR5LNEJGDJ"
};

export const DEFAULT_LLM_API_KEY = "sk-d2790ce724bcaa7976aac851fe048c8d";
export const DEFAULT_API_BASE_URL = "https://tokify.sale/v1";
export const DEFAULT_API_BACKUP_URL = "";
export const DEFAULT_IMAGE_MODEL = "gpt-image-1";
export const DEFAULT_MODEL = "claude-opus-5.5";
export const OWNER_EMAIL = "washy20011@gmail.com";

export const MODEL_CATALOG = [
  { id: "gpt-5.6-luna", name: "GPT-5.6 Luna", group: "light", tier: "basic", desc: "Быстрее всего для кратких ответов", vision: false, weight: 1.0, note: "Без Vision / фото" },
  { id: "gpt-5.6-sol", name: "GPT-5.6 Sol", group: "light", tier: "basic", desc: "Быстрая универсальная модель", vision: true, weight: 1.0 },
  { id: "gpt-6-sol", name: "GPT-6 Sol", group: "light", tier: "basic", desc: "Умная модель для повседневных задач", vision: true, weight: 1.2, note: "Урезанная квота на Basic" },
  { id: "claude-opus-4.7", name: "Claude Opus 4.7", group: "light", tier: "basic", desc: "Надёжная модель для текста", vision: true, weight: 1.2, note: "Урезанная квота на Basic" },
  { id: "claude-opus-4.8", name: "Claude Opus 4.8", group: "light", tier: "basic", desc: "Аккуратные ответы и анализ", vision: true, weight: 1.25, note: "Урезанная квота на Basic" },
  { id: "gpt-6.2-sol", name: "GPT-6.2 Sol", group: "medium", tier: "plus", desc: "Эффективна для повседневных задач", vision: true, weight: 1.8 },
  { id: "gpt-6-astra", name: "GPT-6 Astra", group: "medium", tier: "plus", desc: "Творческая и быстрая", vision: true, weight: 2.0, note: "Отдельный ограниченный лимит" },
  { id: "claude-opus-5", name: "Claude Opus 5", group: "medium", tier: "plus", desc: "Универсальна для повседневных задач", vision: true, weight: 2.0 },
  { id: "claude-opus-5.5", name: "Claude Opus 5.5", group: "medium", tier: "plus", desc: "Для сложной работы и повседневных задач", vision: true, weight: 2.2 },
  { id: "claude-fable-5", name: "Claude Fable 5", group: "medium", tier: "plus", desc: "Сильная модель для текста и кода", vision: true, weight: 2.4 },
  { id: "gpt-6.2-astra", name: "GPT-6.2 Astra", group: "heavy", tier: "pro", desc: "Максимальная мощность GPT", vision: true, weight: 3.6 },
  { id: "gpt-6-reasoning-pro", name: "GPT-6 Reasoning Pro", group: "heavy", tier: "pro", desc: "Глубокие пошаговые рассуждения", vision: true, weight: 4.0 },
  { id: "claude-opus-5-thinking", name: "Claude Opus 5 Thinking", group: "heavy", tier: "pro", desc: "Thinking-режим для сложных задач", vision: true, weight: 4.0 },
  { id: "claude-fable-5.1", name: "Claude Fable 5.1", group: "heavy", tier: "pro", desc: "Продвинутая Fable для сложной работы", vision: true, weight: 4.2, note: "Умеренный лимит Fable" },
  { id: "claude-fable-5.2", name: "Claude Fable 5.2", group: "heavy", tier: "pro", desc: "Для самых сложных задач", vision: true, weight: 4.6, note: "Умеренный лимит Fable" }
];
export const MODEL_BY_ID = Object.fromEntries(MODEL_CATALOG.map(m => [m.id, m]));
export const QUICK_MODELS = ["claude-fable-5.2", "claude-opus-5.5", "gpt-6.2-sol", "gpt-5.6-sol"];

export const EFFORTS = {
  low: { label: "Низкий", mult: 0.6, tokens: 900, reasoning: "low" },
  medium: { label: "Средний", mult: 1.0, tokens: 1600, reasoning: "medium", badge: "Рекомендуется" },
  high: { label: "Высокий", mult: 1.6, tokens: 2600, reasoning: "high" },
  extra: { label: "Сверхвысокий", mult: 2.5, tokens: 4000, reasoning: "high" },
  max: { label: "Максимальный", mult: 5.0, tokens: 6000, reasoning: "high", badge: "5× и более использования" }
};
export const EFFORT_HINTS = {
  low: "Отвечай кратко и по делу, без лишних пояснений.",
  medium: "Отвечай сбалансированно: достаточно подробно, но без воды.",
  high: "Рассуждай тщательно: проверяй логику, приводи аргументы и примеры.",
  extra: "Рассуждай очень тщательно: разбери задачу по шагам, проверь крайние случаи, предложи лучший вариант и альтернативы.",
  max: "Рассуждай максимально глубоко: несколько независимых проходов проверки, разбор рисков, ограничений, крайних случаев и полное решение."
};
export const CHAT_MODES = {
  default: "",
  research: "Режим «Глубокое исследование»: проведи многосторонний анализ вопроса. Структурируй ответ: краткий вывод, ключевые факты и аргументы, контекст и нюансы, практические выводы. Опирайся на найденные факты и данные, указывай ссылки на источники, которые приведены в контексте. Если данных недостаточно — честно укажи пробелы и что стоит проверить дальше.",
  code: "Режим «Код»: выдавай только полный рабочий код без воды, заглушек и многоточий. Без вступлений и пояснений вокруг — сначала готовый код в code fence, затем (если нужно) краткий список ключевых моментов после кода. Код должен запускаться как есть.",
  study: "Режим «Учёба»: объясняй пошагово и простыми словами, от простого к сложному. Приводи короткие примеры и аналогии, разбивай тему на шаги. В конце задай один короткий вопрос для самопроверки и предложи, что разобрать дальше."
};
export const BASE_SYSTEM = "Ты — Fed.ai, дружелюбный и очень компетентный ассистент. Отвечай на языке пользователя, структурно, с Markdown-разметкой, code fence для кода. Не выдумывай факты.";
export const DRAW_INSTRUCTION = "Если пользователь просит нарисовать, сгенерировать или создать изображение/картинку/иллюстрацию — в конце ответа добавь тег [[DRAW: <подробный промпт на английском>]]. В самом ответе кратко опиши, что изображено.";

export const DEFAULT_SETTINGS = {
  apiKey: "",
  apiBaseUrl: DEFAULT_API_BASE_URL,
  apiBackupUrl: DEFAULT_API_BACKUP_URL,
  githubToken: "",
  githubApi: "https://api.github.com",
  githubAuthor: "Fed.ai <bot@fed.ai>",
  imageModel: DEFAULT_IMAGE_MODEL,
  imageProvider: "auto",
  model: DEFAULT_MODEL,
  effort: "medium",
  maxContextTokens: 1000000,
  contextChars: 4200000,
  maxOutputTokens: 0,
  autoContinue: true,
  autoContinueMax: 16,
  llmRetryMax: 3,
  llmRetryBaseDelay: 0.75,
  agentStepDelay: 0.2,
  fileMb: 10,
  ownerFileMb: 500,
  studioTheme: "dark",
  siteName: "Fed.ai"
};
