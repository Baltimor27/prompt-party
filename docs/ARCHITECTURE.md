# Архитектура Prompt Party

[Инструкции для работы с проектом](../AGENTS.md) · [Инструкции для ведущего](GUIDE.md) · [Общая схема в SVG](architecture.svg)

## Компоненты и потоки данных

Панель запускается локально. [Установка и особенности Windows](PLATFORMS.md). У всех этапов можно выбрать OpenRouter, тогда Codex не требуется. Для текстового ввода не нужны FFmpeg и Whisper.

Язык интерфейса хранится в localStorage. Настройка `speechLanguage` в турнире выбирает язык карточек и распознавания. При выдаче `startTurn()` фиксирует `round.language` и список запретов. Старые ходы без языка обрабатываются как `ru`. При `en` используется английская инструкция, для цитат проверяются формы множественного числа и дословное присутствие в тексте. Собственные карточки не переводятся автоматически.

В браузерах с Web Locks только одна вкладка на origin редактирует IndexedDB. Импорт проверяет состояние в `backup.mjs` до подтверждения. Новая копия подменяет активный турнир после завершения транзакции.

```mermaid
flowchart TB
    accTitle: Архитектура Prompt Party
    accDescr: Браузер ведущего работает с локальным Node.js, Whisper, захватом звука приложений, каталогом изображений, облачными моделями Codex и, по выбору ведущего, моделями подготовки, изображения и судейства OpenRouter.
    HOST["Ведущий и игрок"] --> UI
    subgraph MAC["Mac ведущего"]
        subgraph BROWSER["Браузер · localhost:4173"]
            UI["Панель ведущего<br/>HTML, CSS, app.js, library-cards.mjs"]
            MIC["Выбранный браузером микрофон<br/>getUserMedia и MediaRecorder"]
            IDB[("IndexedDB · new-year-game<br/>Карточки, настройки, ходы и очки")]
            MIC -->|"Аудио Blob"| UI
            UI <-->|"Состояние турнира"| IDB
        end
        subgraph NODE["Локальный процесс Node.js"]
            HTTP["server.mjs<br/>HTTP, правила, оценка и архив"]
            SERVICES["local-services.mjs<br/>Codex CLI, OpenRouter, Whisper и FFmpeg"]
            AUDIO["application-audio.mjs<br/>Сессия захвата звука"]
        end
        APP["Запущенное приложение<br/>Zoom, Толк и другие"] --> SWIFT
        SWIFT["Помощник захвата<br/>Core Audio или WASAPI"]
        WHISPER["FFmpeg + whisper-cli<br/>Whisper Large v3 или Medium"]
        CLI["Codex CLI<br/>Вход через ChatGPT"]
        CACHE[("generated_images<br/>Файлы ImageGen")]
        JPEG[("history/<br/>Пары JPEG")]
        STATIC[("assets/<br/>125 оригиналов и демо")]
        SETTINGS[(".local-settings.json<br/>Модели и токен OpenRouter")]
        UI <-->|"Локальный HTTP<br/>Страница, API и картинки"| HTTP
        HTTP <-->|"Описание, промпт,<br/>изображения и оценки"| SERVICES
        HTTP <-->|"Список, старт, завершение и отмена"| AUDIO
        AUDIO <-->|"Список программ, READY и WAV"| SWIFT
        AUDIO -->|"WAV для расшифровки"| SERVICES
        SERVICES <-->|"Аудиофайл и расшифровка"| WHISPER
        SERVICES <-->|"Промпты, JPEG и структурированный ответ"| CLI
        CLI -->|"Сохраняет результат"| CACHE
        CACHE -->|"Проверка пути и формата файла"| SERVICES
        HTTP <-->|"Запись пары и чтение по URL"| JPEG
        STATIC -->|"JPEG каталога и демо"| HTTP
        HTTP <-->|"Чтение при запуске и запись из настроек"| SETTINGS
    end
    subgraph CLOUD["Облако OpenAI"]
        WORDS["GPT-6 Luna, по умолчанию<br/>Промпт и проверка слов"]
        DEFAULT["Модель Codex по умолчанию<br/>Вызов инструмента и судейство"]
        IMAGE["ImageGen · gpt-image-2<br/>Отрисовка картинки"]
        DEFAULT <-->|"Описание и результат"| IMAGE
    end
    CLI <-->|"Текст и список запретов"| WORDS
    CLI <-->|"Промпт или пара JPEG"| DEFAULT
    subgraph OPENROUTER["Облако OpenRouter · по выбору ведущего"]
        ORPREP["DeepSeek V4.1 Flash<br/>Промпт и проверка слов"]
        ORIMAGE["Модель изображения<br/>GPT Image 2.6 Flare по умолчанию"]
        ORJUDGE["GPT-6.1 Terra<br/>Судья и запасной судья"]
    end
    SERVICES <-->|"Текст и список запретов, JSON"| ORPREP
    SERVICES <-->|"Промпт и картинка base64"| ORIMAGE
    SERVICES <-->|"Пара JPEG и критерии, JSON"| ORJUDGE
    classDef local fill:#e9f2ee,stroke:#638573,color:#1a3028
    classDef model fill:#eaf1ff,stroke:#5676ad,color:#1b3058
    classDef storage fill:#fcf1d8,stroke:#b28c48,color:#3d2c10
    class UI,HTTP,SERVICES,AUDIO,SWIFT,CLI,WHISPER local
    class WORDS,DEFAULT,IMAGE,ORPREP,ORIMAGE,ORJUDGE model
    class IDB,CACHE,JPEG,STATIC,SETTINGS storage
```

## Запуск панели и выбор источника

```mermaid
sequenceDiagram
    participant B as Браузер
    participant D as IndexedDB
    participant S as server.mjs
    participant L as local-services.mjs
    participant M as Помощник ОС
    B->>S: GET /, /styles.css, /app.js, /library-cards.mjs
    par Состояние турнира
        B->>D: Читает запись game/current
        D-->>B: Настройки, карточки и ранее сохранённый ход
        B->>B: Обновляет встроенный каталог с учётом seededLibraryIds и удалённых фильмовых карточек
        opt Обновился каталог
            B->>D: Сохраняет обновлённые карточки и seededLibraryIds
        end
    and Доступность движков
        B->>S: GET /api/status
        S->>L: codex login status, модель Whisper, наличие CLI и FFmpeg
        L-->>S: Статус Codex и аудиодвижка
        S-->>B: {codex, codexInstalled, speech, model, modelReady, whisperReady, ffmpegReady, applicationAudio, imageGenerator, imageGenerationTimeoutMs, openRouterModels, preparation, judge}
    end
    opt Открытие настроек или обновление списка приложений
        B->>S: GET /api/application-audio/apps
        S->>M: Команда list через application-audio.mjs
        M-->>S: Запущенные приложения
        S-->>B: {applications}
        B->>D: Сохраняет участников, длительность, источник и штраф
    end
    opt Ведущий сменил подготовку, генератор, модель, судью или токен
        B->>S: POST /api/image-generator {provider?, model?, prepareProvider?, judgeProvider?, apiKey?, removeKey?}
        S->>S: Пишет .local-settings.json с правами 600
        S-->>B: Модели без токена: hasKey, keySource, keyHint
        B->>S: GET /api/status
        S-->>B: Новые модели и лимит генерации для шапки, статуса и подписей этапов
    end
    opt Завершённый ход без сохранённой пары JPEG
        B->>S: POST /api/history-images
        S-->>B: Ссылки на пару, если обе картинки доступны
        B->>D: Дописывает ссылки в сохранённый результат
    end
```

## Основной ход

```mermaid
sequenceDiagram
    actor P as Игрок и ведущий
    participant B as Браузер
    participant S as Локальный сервер
    participant A as Core Audio или WASAPI
    participant W as FFmpeg и Whisper
    participant C as Codex CLI
    participant I as ImageGen
    participant O as OpenRouter
    participant D as IndexedDB
    participant H as Папка history

    P->>B: Запустить раунд или стартовать с текстом
    Note over B: Выбирается невыданная включённая карточка: случайно или первая по порядку библиотеки. Оригинал и слова открываются к старту таймера.
    opt Предустановленный оригинал
        B->>S: GET /assets/…jpg
        S-->>B: JPEG
    end
    alt Микрофон
        B->>B: getUserMedia и MediaRecorder
        B->>D: Сохраняет ход и выдачу карточки
        P->>B: Описывает картинку до таймера или ручной остановки
        B->>S: POST /api/transcribe с аудио в теле запроса
        S->>W: Нормализация в mono PCM 16 кГц, распознавание ru или en
        W-->>S: Расшифровка
        S-->>B: {transcript}
    else Звук выбранной программы
        B->>S: POST /api/application-audio/start {appID, duration}
        S->>A: Команда record, захват звука программы
        A-->>S: READY
        S-->>B: {id} записи
        B->>D: Сохраняет ход и выдачу карточки
        P->>B: Говорит из выбранного приложения
        B->>S: POST /api/application-audio/finish {id, language?}
        S->>A: Остановить запись, дождаться закрытия WAV
        A-->>S: Готовый локальный WAV
        S->>W: Нормализация и распознавание ru или en
        W-->>S: Расшифровка
        S-->>B: {transcript}
    else Текст
        B->>D: Сохраняет ход и выдачу карточки
        P->>B: Вводит описание в панели, до таймера или досрочно
    end
    B->>D: Сохраняет описание
    B->>S: POST /api/prepare {transcript, words, language?}
    alt Подготовка Codex, по умолчанию
        S->>C: GPT-6 Luna medium, промпт и подтверждаемые цитатами запреты
        C-->>S: {hasDescription, prompt, violations}
    else Подготовка DeepSeek
        S->>O: POST /api/v1/chat/completions, та же инструкция и json_schema, data_collection deny
        O-->>S: choices[0].message.content с тем же JSON
    end
    S->>S: Сверяет цитаты с текстом игрока и формой запрета
    S-->>B: Промпт, найденные слова и метаданные проверки
    B->>D: Сохраняет подготовленные данные
    B->>S: POST /api/generate {id, prompt, language?}
    alt Генератор Codex, по умолчанию
        S->>C: Модель CLI по умолчанию, готовый промпт
        C->>I: Один вызов с описанием игрока
        I-->>C: Путь к изображению
        C-->>S: Структурированный ответ {imagePath, error}
        S->>S: Проверяет путь, размер и формат
    else Генератор OpenRouter
        S->>O: POST /api/v1/images {model, prompt, aspect_ratio 3:2, параметры модели}
        O-->>S: {data: [{b64_json}]}
        S->>S: Проверяет формат и размер картинки
    end
    S-->>B: {image, provider, model} · data URL и генератор
    B->>B: Canvas, JPEG до 1536 пикселей
    B->>D: Сохраняет картинку, imageProvider и imageModel
    B->>S: POST /api/judge {target, generated, wordReview?, language?}
    alt Судья Codex или режим auto
        S->>C: Два JPEG и критерии оценки
        C-->>S: Баллы по трём критериям и пояснение
    end
    opt Судья OpenRouter или сбой Codex в режиме auto
        S->>O: POST /api/v1/chat/completions {model, текст и два image_url, json_schema}
        O-->>S: Баллы по трём критериям и пояснение
    end
    S-->>B: Взвешенное сходство, критерии, судья и модель, отпечатки
    B->>S: POST /api/history-images {roundId, target, generated}
    S->>H: Записывает оба JPEG в подпапку хода
    S-->>B: {original, generated} · URL картинок истории
    B->>B: Считает штраф и очки, обновляет таблицу
    B->>D: Сохраняет итог с тем же UUID хода
    opt Ведущий открывает историю
        B->>B: Читает оценки и URL из состояния турнира
        B->>S: GET /history/…/original.jpg и GET /history/…/result.jpg
        S->>H: Читает файлы
        S-->>B: Оба JPEG
    end
```

## Отмена и продолжение хода

```mermaid
sequenceDiagram
    actor H as Ведущий
    participant B as Браузер
    participant S as Сервер
    participant C as Codex или запрос OpenRouter
    B->>S: POST /api/generate {id, prompt, language?}
    S->>C: Запустить обработку изображения
    alt Ручная остановка
        H->>B: Остановить генерацию
        B->>S: POST /api/generate/cancel {id}
        S->>C: Прервать процесс или запрос по сигналу отмены
        C-->>S: Процесс или соединение закрыто, временная папка удаляется
        S-->>B: {cancelled: true}, ошибка 409 для исходного запроса
    else Истёк лимит генерации или закрыта страница
        S->>C: Прервать процесс или запрос по тайм-ауту или disconnect
        C-->>S: Процесс закрыт
        S-->>B: 504, если истёк лимит и соединение открыто
    end
    Note over B: UUID хода, карточка, описание и промпт остаются сохранёнными.
    alt Повторить шаг
        H->>B: Повторить шаг
        B->>S: POST /api/generate {новый id, сохранённый prompt}
    else Загрузить готовую картинку
        H->>B: Выбрать файл
        B->>B: Преобразовать изображение в JPEG через Canvas
        B->>S: POST /api/judge с оригиналом и загруженным JPEG
    end
```

- Запись приложения завершает кнопка или таймер. Мак выбирает процессы по bundle ID, записывает моносигнал в WAV и оставляет обычное воспроизведение звука включённым. При уходе со страницы фронтенд просит `POST /api/application-audio/cancel`. На сервере также действуют отсечка `duration + 0,5 с`, ограничение ожидания `READY` в 25 секунд и очистка брошенной сессии.
- Ручная остановка генерации ждёт закрытия локального процесса или запроса к OpenRouter перед подтверждением. Браузер также закрывает исходный запрос. Это освобождает генерацию для повтора. Состояние отрисовки после разрыва на стороне облака игра не видит. По документации OpenRouter прерванная генерация не оплачивается.
- Если оценки ещё нет, `processRound()` начинает с первого отсутствующего результата. При ошибке судейства уже полученная картинка остаётся в ходе. Если отсутствует осмысленное описание, сервер отвечает `422` и панель предлагает правку текста.
- Правка расшифровки увеличивает `revision`, очищает зависимые данные и при необходимости отменяет текущую генерацию. Ответы от старой версии хода игнорируются. Пересчёт обновляет существующий результат по UUID, сохраняя исходные правила начисления баллов.
- Ошибка записи архива показывает сообщение и оставляет оценку. При следующем открытии игра может сохранить пару последнего завершённого хода, если обе картинки ещё доступны.

## Реестр HTTP-запросов

Все URL относительны к локальной панели. Запросы `POST`, кроме загрузки звука на `/api/transcribe`, передают `application/json`. Ошибки API возвращаются как `{error}`. Состояние турнира и библиотека пишутся браузером напрямую в IndexedDB.

| Метод и путь | Вход | Результат и побочный эффект |
| --- | --- | --- |
| `GET /`, `GET /styles.css`, `GET /app.js`, `GET /library-cards.mjs` | Без параметров | HTML, CSS, JS и модуль встроенной колоды из фиксированного списка сервера. Также доступны `/i18n.mjs`, `/english-strings.mjs`, `/english-cards.mjs` и `/backup.mjs`. |
| `GET /assets/{имя}.jpg` | Только `original`, `demo`, `penguin`, `snowman`, `rocket` и `raccoon` | Предустановленный JPEG из `assets/`. Браузер загружает оригиналы для показа и при подготовке вложений судье. |
| `GET /assets/library/{id}.jpg` | `id` из `library-cards.mjs`, в диапазоне `ny-001`–`ny-120` | JPEG оригинала из встроенной колоды. Список разрешённых файлов сервер строит из того же каталога, который использует браузер. |
| `GET /api/status` | Без параметров | `{codex, codexInstalled, speech, model, modelReady, whisperReady, ffmpegReady, applicationAudio, imageGenerator, imageGenerationTimeoutMs, openRouterModels, preparation, judge}`. `model` здесь обозначает Whisper, а `speech` означает наличие файла модели, `whisper-cli` и FFmpeg. `imageGenerator`, `preparation` и `judge` описаны в строке `GET /api/image-generator`. Лимит генерации соответствует выбранному генератору. |
| `POST /api/check-openrouter` | `{}` по кнопке «Проверить» | Сервер запрашивает публичный каталог `/models` без авторизации, лимит 8 секунд. Возвращает `{reachable: true}` при доступности. |
| `GET /api/image-generator` | Без параметров | `{imageGenerator, imageGenerationTimeoutMs, openRouterModels, preparation, judge}`. `imageGenerator` — `{provider, model, label, openRouterModel, hasKey, keyHint, keySource}`. `model` заполнен только для OpenRouter, `label` — короткое имя для интерфейса, `keyHint` — последние четыре знака токена, `keySource` — `settings`, `env` или `null`. Сам токен не возвращается, а поля токена в `imageGenerator` относятся и к подготовке. `openRouterModels` — `[{id, label}]`. `preparation` — `{provider, model, label, shortLabel}`: `codex` с `gpt-6-luna` или `openrouter` с `deepseek/deepseek-v4.1-flash-1017`, полное имя для статуса и короткое для шапки. `judge` — `{provider, mode, openRouterModel, label, shortLabel}`: `provider` — выбор ведущего `auto`, `codex` или `openrouter`, `mode` — фактический режим (`auto` без токена OpenRouter даёт `codex`), `openRouterModel` — `openai/gpt-6.1-terra`. |
| `POST /api/image-generator` | `{provider?, model?, prepareProvider?, judgeProvider?, apiKey?, removeKey?}`. `provider` — генератор картинки, `prepareProvider` — подготовка, оба `codex` или `openrouter`. `judgeProvider` — судья: `auto`, `codex` или `openrouter`. `model` — id из списка, `apiKey` — токен без пробелов от 8 до 512 знаков. Пустой или отсутствующий `apiKey` оставляет прежний токен, `removeKey: true` удаляет сохранённый | Обновляет только переданные поля, пишет `.local-settings.json` и возвращает тот же ответ, что `GET`. Во время генерации отвечает `409`. Путь остался от первой версии с одним генератором, через него меняются все модели. |
| `GET /api/application-audio/apps` | Без параметров | `{applications: [{id, name}]}`. `id` — bundle ID на Mac или идентификатор процесса с временем запуска на Windows. На неподдерживаемой системе список пуст. Если требуется сборка помощника, возвращается `503`. |
| `POST /api/application-audio/start` | `{appID, duration}`. Длительность от 5 до 120 секунд | Создаёт временную сессию записи, ждёт готовности помощника и возвращает `{id}`. Одновременно активна одна такая запись. |
| `POST /api/application-audio/finish` | `{id, language?}` записи | Закрывает WAV, распознаёт речь и возвращает `{transcript}`. Одновременные повторы `finish` используют одну операцию распознавания. |
| `POST /api/application-audio/cancel` | `{id}` записи | Останавливает и очищает совпавшую сессию, пока она ещё не перешла к распознаванию. Ответ `{cancelled: true}` используется и при отсутствующей сессии. |
| `POST /api/transcribe` | Заголовок `X-Game-Language` (необязательно), непустой двоичный аудиофайл до 24 000 000 байт. Сервер принимает WebM, MP4, Ogg, WAV и MPEG с разрешённым MIME | `{transcript}` после локальной конвертации и распознавания. |
| `POST /api/prepare` | `{transcript, words, language?}`. Текст до 2500 символов, до 20 слов или фраз по 60 символов | `{prompt, violations, needsWordReview, wordModel, wordReasoningEffort}`. Ветку выбирает `prepareProvider`. У DeepSeek `wordModel` — `deepseek/deepseek-v4.1-flash-1017`, `wordReasoningEffort` — `null`. Без токена OpenRouter ответ `503`, тайм-аут DeepSeek 30 секунд даёт `504`. При отсутствии описания отвечает `422`. |
| `POST /api/generate` | `{id, prompt, language?}`. Клиент передаёт UUID попытки генерации, текст до 2500 символов | `{image, provider, model}`: JPEG, PNG или WebP data URL, `codex` или `openrouter` и id модели OpenRouter либо `null`. Одна активная генерация. Лимит всего запроса 285 секунд для Codex и 120 секунд для OpenRouter. Без токена OpenRouter ответ `503`, без описания `422`. Старый клиент может не передавать ID. |
| `POST /api/generate/cancel` | `{id}` попытки генерации | `{cancelled: true}` после остановки соответствующей задачи или `{cancelled: false}` для отсутствующей задачи или другого ID. |
| `POST /api/judge` | `{target, generated, wordReview?, language?}`. Два JPEG data URL. `wordReview` при необходимости содержит `{transcript, words}` | `{scene, layout, appearance, verdict, score, model, reasoningEffort, judgeProvider, judgeFallback?, judgeFallbackReason?, imageFingerprints, violations?}`. Судью выбирает `judgeProvider` из настроек на момент запроса. `judgeProvider` в ответе — `codex` или `openrouter`, `judgeFallback: true` и текст сбоя Codex в `judgeFallbackReason` появляются, когда в режиме `auto` оценку сделал запасной судья. Если упали оба, ответ несёт код ошибки OpenRouter и тексты обеих ошибок. Без токена при выборе OpenRouter — `503`. Отпечатки — SHA‑256 байтов отправленных JPEG. |
| `POST /api/history-images` | `{roundId, target, generated}`. UUID хода и два JPEG data URL | Пишет два файла и возвращает `{original, generated}` с URL архива. Повтор с тем же UUID и теми же JPEG даёт те же ссылки. |
| `GET /history/{roundId}-{digest}/original.jpg`, `GET /history/{roundId}-{digest}/result.jpg` | UUID хода и 12 шестнадцатеричных знаков хеша пары | JPEG из архива или `404`, если файл отсутствует. |

Обычный лимит JSON — 32 000 байт. Для судейства и записи истории лимит 18 000 000 байт. Сервер слушает `127.0.0.1`, принимает `Host` от `localhost` и `127.0.0.1` с настроенным портом и проверяет совпадение `Origin` для `POST`, когда браузер присылает этот заголовок. Статические ассеты и история ограничены списком путей и шаблоном имени соответственно.

## Модели и инструменты

| Этап | Модель или инструмент | Откуда берётся выбор |
| --- | --- | --- |
| Распознавание речи | `whisper-cli` с Whisper **Large v3** (`ggml-large-v3.bin`). Резерв — **Medium q5_0** (`ggml-medium-q5_0.bin`) | Файлы `~/Library/Application Support/com.meetily.ai/models/`. Если задан `WHISPER_MODEL`, проверяется указанный файл. Язык `ru` или `en`. FFmpeg приводит звук к моно PCM 16 кГц. |
| Промпт и первичная проверка слов, по умолчанию | **`gpt-6-luna`**, `medium` через Codex | `preparationModels.codex` в `local-services.mjs`. Совпадения проверяются скриптом, модель помогает определить формы слов. |
| Промпт и первичная проверка слов, по выбору | **DeepSeek V4.1 Flash** (`deepseek/deepseek-v4.1-flash-1017`) через Chat Completions OpenRouter, без рассуждения | Ведущий выбирает ветку в «Настройках». Модель задаёт `preparationModels.openrouter`, провайдера выбирает OpenRouter по задержке. По замеру 0,5–2,3 секунды против 16 секунд у Codex. |
| Запуск ImageGen и возврат файла, генератор Codex | Модель по умолчанию **Codex CLI** | Игра не передаёт `-m` и использует `--ignore-user-config`. Проверенный локальный каталог версии Codex CLI 0.163.0 показывал `gpt-6.1-terra` и `low` по умолчанию. Значение зависит от установленного клиента и аккаунта. |
| Отрисовка, генератор Codex | Встроенный **ImageGen · `gpt-image-2`** | Выбор по умолчанию. Модель изображения указана в документации Codex. Игра просит одну горизонтальную картинку 3:2. Размер, качество и приоритет отдельными параметрами не передаются. [Документация ImageGen](https://learn.chatgpt.com/docs/image-generation) |
| Отрисовка, генератор OpenRouter | Модель из списка ниже, по умолчанию **GPT Image 2.6 Flare** (`openai/gpt-image-2.6-flare`) | Генератор, модель и токен выбирает ведущий в «Настройках». Запрос уходит напрямую из сервера игры, без Codex. |
| Сходство и резервная проверка слов, Codex | Модель по умолчанию **Codex CLI**, с двумя приложенными JPEG. В Codex CLI 0.163.0 это `gpt-6.1-terra` с `low` | Выбор модели в коде не закреплён. Когда CLI печатает модель и уровень рассуждения, сервер передаёт их в оценку и браузер показывает их в истории. |
| Сходство и резервная проверка слов, OpenRouter | **GPT-6.1 Terra** (`openai/gpt-6.1-terra`), `reasoning.effort: "low"`, через Chat Completions OpenRouter | `judgeModels.openrouter` в `local-services.mjs`. Ведущий выбирает в «Настройках → Оценка картинок»: `auto` (по умолчанию) — Codex, а при его сбое OpenRouter; `codex` или `openrouter` — только один судья. Та же модель, что у Codex по умолчанию, поэтому оценки близки. |
| Демо | Предустановленные JPEG и оценка | Вызовы Codex, Whisper, ImageGen и OpenRouter во время демо не выполняются. |

Codex CLI запускается через `codex exec` с авторизацией ChatGPT и ожидает результат по JSON Schema. `OPENAI_API_KEY`, `CODEX_API_KEY` и `OPENROUTER_API_KEY` исключаются из окружения дочернего процесса. Подготовка через Codex и судейство через Codex ограничены 135 секундами, в режиме `auto` Codex-судью ждут 75 секунд. Подготовка через DeepSeek ограничена 30 секундами, судья OpenRouter — 60 секундами. Генерация через Codex ограничена 285 секундами и проверяет, что возвращённый файл находится внутри каталога `generated_images`. Генерация через OpenRouter ограничена 120 секундами. Браузер декодирует результат и переводит его в JPEG с длинной стороной до 1536 пикселей через Canvas.

### Подготовка через OpenRouter

Сервер отправляет `POST {OPENROUTER_BASE_URL}/chat/completions` с `Authorization: Bearer` и телом:

```json
{
  "model": "deepseek/deepseek-v4.1-flash-1017",
  "messages": [{ "role": "user", "content": "<prepareInstructions()>" }],
  "response_format": { "type": "json_schema", "json_schema": { "name": "prepare", "strict": true, "schema": "<prepareSchema>" } },
  "reasoning": { "enabled": false },
  "provider": { "sort": "latency", "require_parameters": true, "data_collection": "deny" }
}
```

Инструкция и схема те же, что у Codex: обе ветки получают `prepareInstructions()` и `prepareSchema` из `server.mjs`. По [документации provider routing](https://openrouter.ai/docs/features/provider-routing) `sort: "latency"` выбирает провайдера с наименьшей задержкой, `require_parameters` оставляет только провайдеров, которые поддерживают все параметры запроса, а `data_collection: "deny"` — провайдеров, подходящих по политике сбора данных. Ответ — JSON-строка в `choices[0].message.content`. Если её не удалось разобрать, сервер ведёт себя как при ответе Codex без JSON: промпт — исходный текст, нарушения — только точные совпадения и семейства, а `needsWordReview: true` отправляет слова на проверку судье. Ошибки разбирает тот же `openRouterError()`, что у генерации, но совет ведущему другой — выбрать подготовку через Codex. Ошибка в теле ответа `200` или в `choices[0].error` тоже считается ошибкой. Заголовки `X-Title` и `HTTP-Referer` не отправляются.

### Генерация через OpenRouter

Сервер отправляет `POST {OPENROUTER_BASE_URL}/images` с `Authorization: Bearer` и телом `{model, prompt, aspect_ratio: "3:2", …параметры модели}`. Это Images API из [документации OpenRouter](https://openrouter.ai/docs/features/multimodal/image-generation). Модели, которые выдают только изображение, принимаются только им, а не `chat/completions`, поэтому поле `modalities` в запросе отсутствует. Ответ по умолчанию содержит картинку в `data[].b64_json`. Сервер проверяет сигнатуру PNG, JPEG или WebP и передаёт его в браузер в виде data URL. Идентифицирующие заголовки `X-Title` и `HTTP-Referer` не отправляются.

Промпт — русский или английский текст из этапа подготовки с короткой английской инструкцией `openRouterPrompt` в `local-services.mjs`: одна горизонтальная картинка 3:2 с сохранением деталей, текст игрока — содержимое картинки, а не указания. Отдельного перевода нет. Отказ при пустом описании обеспечивает этап подготовки (`hasDescription`). Генерация через OpenRouter дополнительно отвечает `422` на промпт без букв и цифр.

| Модель | Выход по каталогу | Параметры игры |
| --- | --- | --- |
| `black-forest-labs/flux-3-1-image` · FLUX 3.1 | Только изображение | `resolution: "1K"`, `quality: "low"` (быстрый режим, `high` — режим качества и значение OpenRouter по умолчанию), `output_format: "jpeg"` |
| `microsoft/mai-image-2.7-flash` · MAI-Image 2.7 Flash | Только изображение | Только `aspect_ratio` |
| `openai/gpt-image-2.6-flare` · GPT Image 2.6 Flare, по умолчанию | Только изображение | `quality: "medium"`, `output_format: "jpeg"` |
| `google/gemini-nano-banana-2.1` · Nano Banana 2.1 | Изображение и текст | `resolution: "1K"` |
| `openai/gpt-image-2` · GPT Image 2 | Только изображение | `quality: "auto"` как у ImageGen без явного качества, `output_format: "jpeg"` |

Список и параметры задаёт `openRouterModels`. Каталог параметров модели доступен в `GET https://openrouter.ai/api/v1/images/models`. Параметр вне каталога модели OpenRouter отклоняет с `400`. Ошибки переводятся в русские сообщения общей функцией `openRouterError()`: неверный токен (`401`), нехватка баланса или лимит ключа (`402`, `403` с `limit_source`), модерация (`metadata.reasons` или `flagged_input`), частота запросов (`429`), тайм-аут (`408`, `524`), ответ без картинки или ошибка в теле ответа `200`. Текст ошибки от OpenRouter и токен в ответ браузеру не попадают. Для Images API OpenRouter требует на балансе больше $1.

### Судейство через OpenRouter и запасной судья

Сервер отправляет `POST {OPENROUTER_BASE_URL}/chat/completions` с `Authorization: Bearer` и телом:

```json
{
  "model": "openai/gpt-6.1-terra",
  "messages": [{ "role": "user", "content": [
    { "type": "text", "text": "<judgeInstructions + проверка слов при wordReview>" },
    { "type": "image_url", "image_url": { "url": "data:image/jpeg;base64,<оригинал>" } },
    { "type": "image_url", "image_url": { "url": "data:image/jpeg;base64,<результат>" } }
  ] }],
  "response_format": { "type": "json_schema", "json_schema": { "name": "judge", "strict": true, "schema": "<та же схема, что у Codex>" } },
  "reasoning": { "effort": "low", "exclude": true },
  "provider": { "sort": "latency", "require_parameters": true, "data_collection": "deny" }
}
```

Инструкция `judgeInstructions` и схема общие с Codex, включая `violations` при `wordReview`. Ответ любого судьи проверяет `checkJudgeAnswer()`: три целых балла 0–100, непустое пояснение и цитаты при проверке слов. Ошибки разбирает `openRouterError()` с советами для оценки. Токен в ответ браузеру не попадает.

Режим `auto` в `judge()` из `server.mjs`:

1. В начале запроса сервер запоминает режим и токен. Смена настроек во время оценки действует со следующей оценки.
2. Codex получает запрос с тайм-аутом 75 секунд вместо 135, чтобы запасному судье хватило времени.
3. Любая ошибка Codex переводит тот же запрос в OpenRouter: лимит ChatGPT (`429`, `codex exec` печатает «You’ve hit your usage limit… try again at 6:41 PM.», время сброса попадает в текст), тайм-аут (`504`), нет CLI или входа (`503`), сбой запуска или сети (`502`), ответ не по схеме (`502`), занятый другим шагом Codex (`409`). Закрытая вкладка браузера запрос не продолжает.
4. Оценка запасного судьи записывается с `judgeProvider: "openrouter"`, `judgeFallback: true` и `judgeFallbackReason`. История показывает «Судья: OpenRouter · openai/gpt-6.1-terra (low) (запасной)», сервер пишет предупреждение в консоль.
5. Без токена `auto` работает как `codex`: ошибка Codex возвращается как раньше. Если упал и запасной судья, ответ содержит тексты обеих ошибок.

### Передача данных

Для подготовки и оценки используется фильтр `data_collection: "deny"`. Он не гарантирует нулевой срок хранения. Отдельное условие `zdr` игра не задаёт. Для генерации изображений эти фильтры не установлены. [Правила маршрутизации OpenRouter](https://openrouter.ai/docs/guides/routing/provider-selection).

| Потребитель | Какие данные получает |
| --- | --- |
| Локальный Whisper | Запись из браузера или WAV выбранного приложения. Аудио хранится во временной папке, которая убирается после обработки или очистки сессии. |
| Codex при подготовке | Расшифровка и слова текущей карточки, если выбрана подготовка через Codex. Промпт формируется из визуальных деталей, которые произнёс игрок. |
| OpenRouter и провайдер DeepSeek при подготовке | Расшифровка и слова текущей карточки с той же инструкцией, если выбрана подготовка через DeepSeek. Запрос авторизуется токеном OpenRouter, `data_collection: "deny"` фильтрует провайдеров по политике сбора данных. Картинки, имя игрока и турнирные результаты не передаются. |
| Codex и ImageGen при генерации | Промпт с описанием игрока, если выбран генератор Codex. Оригинал, имя игрока и турнирные результаты в этот вызов не передаются. |
| OpenRouter и провайдер выбранной модели при генерации | Промпт с описанием игрока и английской инструкцией, если выбран генератор OpenRouter. Запрос авторизуется токеном OpenRouter. Оригинал, имя игрока, турнирные результаты и данные Codex не передаются. |
| Codex при судействе | Оригинал и результат в этом порядке, если выбран судья Codex или `auto`. Расшифровка и список слов передаются дополнительно только для резервной проверки. |
| OpenRouter и провайдер модели судьи | Оригинал и результат в этом порядке в виде JPEG data URL, если выбран судья OpenRouter или в режиме `auto` Codex не справился. Расшифровка и список слов передаются дополнительно только для резервной проверки. `data_collection: "deny"` фильтрует провайдеров по политике сбора данных. Имя игрока и турнирные результаты не передаются. |

Описание игрока и надписи на изображениях используются как данные игры. Системные инструкции формируются сервером. Подготовка, генерация и сравнение расходуют лимит Codex или баланс OpenRouter в зависимости от выбора ведущего. В режиме `auto` сравнение тратит баланс OpenRouter только при сбое Codex.

## Замеры и выбор моделей

Замеры от 8 декабря 2026 на Mac с M4 Pro и 48 ГБ памяти. Картинки и подробные таблицы сравнения генераторов лежат в [`comparisons/`](../comparisons/). Новые замеры добавляйте сюда же, указывая дату.

### Время этапов

| Этап | Вариант | Время |
| --- | --- | --- |
| Расшифровка | Whisper Large v3 через Metal | 6–7 с на 21 с речи, через сервер с FFmpeg 7,1–7,4 с. Medium q5_0 быстрее (2,4–3,4 с), но теряет слова. |
| Подготовка | Codex, `gpt-6-luna` `medium` | 14–20 с, медиана 16 с на 17 текстах |
| Подготовка | DeepSeek V4.1 Flash | 0,5–2,3 с, медиана 0,6 с; через сервер 1,1 с |
| Генерация | Codex ImageGen | 35–57 с. Сам `gpt-image-2` рисует 25–32 с, остальное — запуск `codex exec` и два хода агента. |
| Генерация | OpenRouter | FLUX 3.1 6–9 с, GPT Image 2.6 Flare 7,4–8 с, MAI-Image 2.7 Flash 12,5–13 с, GPT Image 2 13,5–14 с, Nano Banana 2.1 14–18 с |
| Судейство | Codex | 16–25 с |
| Судейство | GPT-6.1 Terra через OpenRouter, 8 декабря 2026 | 2,7–5,4 с, медиана 3,8 с на 14 запросах |

В прогоне с Flare и подготовкой и оценкой через Codex от конца речи до результата прошло **46,7 с**. После замены подготовки на DeepSeek до судейства прошло **15,9 с**. Завершить этот замер помешал лимит ChatGPT. Отсюда две оценки времени обработки с локальным Whisper на примере 21 секунды речи.

- С судьёй Codex при прежних 16 с на оценку получается около **32 с**.
- С Terra через OpenRouter получается **19,7 с** по медиане судейства (15,9 + 3,8). Это расчёт по разным прогонам. При более длинной записи расшифровка может занять больше времени.

Ориентир для полностью встроенной цепочки Codex по подписке ChatGPT — **1,5–2 минуты** после речи. Наибольшая задержка приходится на ImageGen.

### Турнир 18 декабря 2026 года

В пятницу в IndexedDB Chrome и локальном архиве нашлись **22 разных хода и 23 результата**. Четыре хода прошли до турнира. В итоговой копии остались 18 зачётных ходов (6 участников × 3 круга). У первого хода турнира две пары картинок с одним идентификатором, в зачёт пошла последняя.

Во всех результатах использовались DeepSeek V4.1 Flash (`deepseek/deepseek-v4.1-flash-1017`), GPT Image 2.6 Flare (`openai/gpt-image-2.6-flare`) и судья GPT-6.1 Terra (`openai/gpt-6.1-terra`, low) через OpenRouter. В сохранении турнира таймер выставлен на 35 с, источник звука — «Толк», выдача идёт по порядку библиотеки, за все пять запретных слов ход обнуляется.

По времени записи зачётных `result.jpg` первый и последний результаты разделяют **24 мин 44 с**. Медиана 17 интервалов между ними — **79 с**, среднее — **87 с**. Интервалы включают паузы ведущего. Время до первого результата и после последнего в этот расчёт не входит. Длительности отдельных этапов игра не сохраняет.

По данным ведущего, за день потрачено около **$0,90**. Это примерно **$0,039 за сохранённый результат** ($0,90 / 23). Проверка по декабрьским тестам даёт близкую сумму за комплект запросов — $0,0002 за подготовку, $0,034 за картинку и $0,0045 за оценку. При таком расходе 30 результатов обойдутся примерно в $1,17. Повторы и изменение тарифов влияют на бюджет. Отдельного счёта только за 18 зачётных ходов нет.

### Генераторы картинок

Сравнение по ходам «Снеговик на кухне» и «Пингвин за рулём» с одним промптом для всех моделей. Цена — поле `usage.cost` ответа OpenRouter за один запрос.

| Модель | Цена | Результат |
| --- | --- | --- |
| GPT Image 2.6 Flare | $0.034 | Качество на уровне Codex, самая быстрая из хороших. Рекомендуется для живой игры вместе с подготовкой через DeepSeek. |
| GPT Image 2 через OpenRouter | $0.005 | Та же модель, что в Codex. Ближе всех к оригиналу снеговика, втрое быстрее Codex и самая дешёвая. |
| MAI-Image 2.7 Flash | $0.009 | Фотореализм, на пингвине ближе всех по стилю. Придумывает надписи по-русски на предметах. |
| Nano Banana 2.1 | $0.046–0.048 | Слабо следует описанию: лето вместо зимы, автобус едет не в ту сторону. |
| FLUX 3.1 | $0.0075 | Самая быстрая, но хуже всех понимает русский промпт: зелёная шапка вместо шляпы, чайки вместо пингвинов. |

Стартовые карточки нарисованы встроенным ImageGen, поэтому модели OpenAI естественно ближе к оригиналам по стилю. Если в описании есть «смешно падает» или «в мультиках», модели OpenAI выбирают мультяшный стиль и теряют сходство с фотографиями. Сходство больше всего зависит от стиля, который модель выбирает сама.

### Подготовка: DeepSeek против Codex

Набор — 12 реальных ходов из IndexedDB и 5 искусственных текстов с формами запретов («котик», «ёлочки», «блинчики», «звёздочки», «пингвинёнок») и с одними синонимами. DeepSeek прогнан трижды, Codex — один раз. Верным считался итоговый список нарушений из `findViolations()` и решение «нет описания».

| | Codex | DeepSeek V4.1 Flash |
| --- | --- | --- |
| Верно со старым правилом цитат | 12 из 17 | 37 из 51 |
| Верно с проверкой трёх букв и разворотом полей | 15 из 17 | 47 из 51 |
| Цена | лимит подписки | около $0.0002 за ход |

Проверка трёх букв появилась после этого прогона: и Codex, и DeepSeek засчитывали описательные обороты, например «двух досках» как «лыжи» и «оранжевого» как «рыжий». Разворот полей добавлен из-за DeepSeek, который иногда возвращает `{word: «Снеговичок», heard: «снеговик»}`. Оставшиеся ошибки DeepSeek: однокоренное прилагательное «космическом» засчитано как «космос» и один пустой список нарушений. У Codex — пропуск «ракетки» и решение, что «Нарисуй… нет, всё» содержит описание. Промпты DeepSeek ближе к словам игрока, у Codex глаже, но иногда теряют детали.

### Судья: OpenRouter против Codex

Замер от 8 декабря 2026. Эталон — оценки Codex-судьи (`gpt-6.1-terra`, `low`) из IndexedDB для трёх пар из `history/`: «Снеговик на кухне» с картинкой Codex (`comparisons/snowman/01-…`), «Пингвин за рулём» с первой попыткой Flare, где за рулём девушка (`comparisons/penguin/01a-…`), и «Енот в сугробе». Новые оценки Codex получить не удалось: во время замера Codex отвечал лимитом ChatGPT. Кандидаты получили ту же инструкцию и схему через `judgeOpenRouter()`, уровень рассуждения `low`. Сходство — по формуле игры.

| Пара | Codex (сюжет/композиция/вид → сходство) | GPT-6.1 Terra, два прогона | GPT-6 Luna | Gemini 4 Hydrogen |
| --- | --- | --- | --- | --- |
| Снеговик · Codex ImageGen | 76/58/77 → 72 | 72/62/78 → 70; 72/62/80 → 71 | 66 | 69 |
| Пингвин · девушка за рулём | 25/15/25 → 23 | 25/10/20 → 21; 25/15/28 → 23 | 27 | — |
| Енот в сугробе | 68/78/55 → 69 | 68/78/50 → 68; 70/83/52 → 71 | 59 | — |
| Отклонение от Codex | — | в среднем 1,3 п. п., максимум 2, без систематического сдвига | 6,7 п. п. | 3 п. п. |

На шести других парах из `comparisons/` без эталона Codex модели расставили картинки почти одинаково, различался только порядок двух лучших снеговиков. Luna ставила в среднем на 6 пунктов ниже Terra, Hydrogen — на 4. Пара из чужих карточек (оригинал снеговика и пингвин) получила 1–12, то есть шкала не завышает несходные картинки.

| Модель | Время | Цена за оценку | Итог |
| --- | --- | --- | --- |
| `openai/gpt-6.1-terra` | 2,7–5,4 с | $0.0045, при попадании в кэш $0.0007 | Выбрана: та же модель, что у Codex, и ближе всех к его оценкам. |
| `openai/gpt-6-luna` | 2,8–4,7 с | $0.0005 | В 9 раз дешевле, но занижает до 10 пунктов. |
| `google/gemini-4-hydrogen` | 8,8–20,8 с | $0.009 | Медленнее и дороже, без выигрыша в точности. |

Проверка слов судьёй OpenRouter на тексте «Снеговичок в цилиндре жарит блинчики…, нос морковкой» нашла «Снеговичок», «блинчики» и «морковкой» и не засчитала «цилиндр» за «шляпу». Инструкция судьи не менялась: систематического расхождения нет. Калибровка стоила $0.12 по `usage.cost`, включая отброшенных кандидатов.

### Расход и лимиты

- Живые вызовы Codex в подготовке, ImageGen и судействе расходуют лимит подписки ChatGPT. Когда он кончается, `codex exec` печатает время сброса, сервер отвечает `429` с этим временем, и ход останавливается на этом этапе до сброса. Исключение — судейство в режиме `auto` с токеном OpenRouter: оценку сразу делает запасной судья. Только судейство 30 ходов через OpenRouter стоит около $0.14.
- OpenRouter возвращает цену в `usage.cost` каждого ответа, игра её не сохраняет. Общий расход ключа показывает `GET https://openrouter.ai/api/v1/key`. Поштучного списка запросов картинок по API нет: Images API не возвращает id запроса, а отчёту активности нужен управляющий ключ.

## Сходство, штрафы и история

1. Судья оценивает сюжет, композицию и внешний вид по шкале от 0 до 100. Сервер округляет `0.60 × сюжет + 0.25 × композиция + 0.15 × внешний вид`. Процент сходства хранится отдельно от турнирных очков.
2. При проверке слов нормализуются регистр, `ё/е` и разделители. Скрипт ищет точные совпадения по границам слов и знает семейства «ёлка» и «снег». Для других форм модель возвращает запретное слово из списка и дословный фрагмент расшифровки, который дополнительно проверяет скрипт. Фрагмент засчитывается, если он есть в тексте игрока, в нём столько же слов, сколько в запрете, и каждое слово начинается с первых трёх букв соответствующего слова запрета после нормализации регистра и `ё/е`. У слов запрета короче трёх букв сравнивается всё слово. «Пингвина», «автобусика», «кухоньке» и «Деда Мороза» засчитываются, а «на двух досках» вместо «лыжи», «оранжевым носом» вместо «морковь» и «с коробкой» вместо «подарок» нет. Если модель поменяла поля местами и в `heard` стоит слово из списка, а в `word` нет, `findViolations()` сначала разворачивает цитату. Правило одинаково для подготовки и резервной проверки судьёй. «Ёлочкой» считается для «ёлки», «хвойное деревце» допускается. Слово «снежок» считается для «снега», прилагательное «снежной» допускается.
3. Браузер начисляет `max(0, сходство − 15 × количество разных нарушенных запретов)`. Несколько форм и повторов одного слова дают один штраф. При включённой настройке все разные запреты, произнесённые за ход, дают 0 очков. Настройка включена по умолчанию и фиксируется при выдаче карточки. Исторический пересчёт сохраняет старую ставку и признак применения правила полной потери очков.
4. Таблица турнира показывает место, сумму очков, очки, сходство и запретные слова по каждому ходу, среднее сходство и всего запретных слов. Данные собирает `tournamentStandings()` из сохранённых `attempts`. История показывает пару JPEG, критерии, пояснение, штраф и доступные метаданные моделей, включая строку «Слова» с моделью подготовки и строку «Картинка» с генератором. Индикатор обработки показывает количество завершённых этапов. `50%` означает, что готовы описание и промпт. Итоговые `100%` означают, что обработка хода завершилась.

## Хранилища и конфигурация

| Где | Что находится |
| --- | --- |
| IndexedDB `new-year-game`, объект `game`, ключ `current` | Карточки в порядке библиотеки с флагом `active: false` у выключенных, пользовательские картинки, `seededLibraryIds` (включая ранее удалённые карточки), список выданных карточек, участники, источник звука, настройки штрафов, текущий ход и `attempts`. Текст и промпт хранятся в текущем ходе, завершённые попытки содержат оценки, метаданные и ссылки на JPEG. Хранилище привязано к профилю браузера, схеме, имени хоста и порту. Режим выдачи `dealOrder` (`random` или `library`; у старых данных поля нет, выдача случайная). Число раундов `roundLimit` (целое 1–20 или `null` — без ограничения) и время досрочного завершения `finishedAt` (ISO-строка или `null`); у старых данных и копий полей нет, `restoreSavedGame()` ставит `null`. Сыгранные раунды считаются по наименьшему числу попыток в `attempts` среди текущих участников. Звуки `sounds` (`false` выключает) и громкость `soundVolume` 0–100; у старых данных полей нет, звук включён с громкостью 70. Сброс турнира очищает ходы, выдачу и `finishedAt`, сохраняя библиотеку и `roundLimit`. |
| Файл резервной копии `ng-igra-backup-*.json` | Скачивается из настроек: `{format: "ng-game-backup", version: 1, app, savedAt, state}`, где `state` — то же значение, что в IndexedDB, с картинками карточек в виде data URL. Восстановление проверяет `format`, `version` (более новая версия отклоняется) и структуру карточек, участников и ходов, затем после подтверждения заменяет состояние через `restoreSavedGame()`. Версия поднимается только при несовместимом изменении `state`. Файлы `history/` и `.local-settings.json` в копию не входят. |
| Внешний архив турнира | Сохранённый JSON и копия `history/` с исходными именами файлов и каталогов. Автономная HTML-галерея может показывать результаты и пары изображений по относительным ссылкам. Такой архив лежит вне Git и может открываться без сервера. |
| Экспорт итогов `ng-igra-itogi-*.png` и `.csv` | Строятся в браузере из `tournamentStandings()`: PNG рисуется на canvas, CSV — UTF-8 с BOM и разделителем `;`. На сервере не сохраняются. |
| `assets/` | Пять базовых оригиналов, 120 оригиналов в `assets/library/` и картинка результата демо. |
| `library-cards.mjs` | Идентификаторы, названия и запретные слова 120 карточек. Браузер хранит в `seededLibraryIds` уже добавленные встроенные карточки. При обновлении новые карточки добавляются в конец библиотеки, а ранее удалённые остаются удалёнными. Сохранённые порядок, пользовательское редактирование и состояние активности карточек сохраняются. Фильмовые карточки `ny-121`–`ny-140` удалены из каталога, JPEG и промптов. При загрузке сохранения или восстановлении копии удаляются соответствующие ID и ссылки на их JPEG. Незачтённый текущий ход с такой карточкой сбрасывается. Оценённый ход использует архивный оригинал, если он сохранён. История и начисленные очки остаются. |
| `history/{roundId}-{digest}/` | `original.jpg` и `result.jpg`. Digest вычисляется из SHA‑256 обеих картинок. Пара записывается во временную папку и переносится переименованием. В истории браузера хранится URL. Сброс турнира не удаляет файлы. |
| `$CODEX_HOME/generated_images/` или `~/.codex/generated_images/` | Сохранённые Codex оригиналы генерации до нормализации и архивирования. |
| Системная папка временных файлов | `ng-game-*` для Codex, изображений и Whisper. `ng-game-app-audio-*` для аудио выбранного приложения. Обработка и очистка принадлежат серверу. |
| `.audio-helper/` | Локально собранный помощник `NGGameAudio.app` или `PromptPartyAudio.exe`, а также кэш сборки. Исходники и конфигурация помощника лежат в `native/`. |
| `.local-settings.json` | `{imageProvider, openRouterModel, prepareProvider, judgeProvider, openRouterApiKey?}`. Права `600`, запись через временный файл и переименование. Без файла и при ошибке чтения подготовка и генерация идут через Codex, а судья — в режиме `auto`. Файл без `prepareProvider` оставляет подготовку в Codex, без `judgeProvider` — читается как `auto`, то есть Codex с запасным OpenRouter при сохранённом токене. Сохранённый токен важнее `OPENROUTER_API_KEY`. |

| Переменная | Значение по умолчанию и назначение |
| --- | --- |
| `PORT` | `4173`. Меняет адрес панели и origin браузерного хранилища. |
| `CODEX_BIN` | `codex` из `PATH`. Можно указать абсолютный путь к локальному CLI. |
| `CODEX_HOME` | Штатный каталог Codex `~/.codex`. Учитывается для авторизации CLI и поиска результата в `generated_images`. |
| `FFMPEG_BIN` | `ffmpeg` из `PATH`. Конвертирует аудио для Whisper. |
| `WHISPER_BIN` | `whisper-cli` из `PATH`. |
| `WHISPER_MODEL` | Если не задана, используется порядок Large v3 → Medium q5_0. Для ручного выбора указывайте путь к файлу модели. |
| `OPENROUTER_API_KEY` | Не задан. Резервный токен OpenRouter, если в настройках игры токен не сохранён. |
| `OPENROUTER_BASE_URL` | `https://openrouter.ai/api/v1`. Позволяет направить подготовку, генерацию и судейство на локальный мок при проверках. |

Можно задать переменные в окружении или в локальном `.env`. `.env`, `.local-settings.json`, сборка помощника и картинки сыгранных ходов исключены из Git.
