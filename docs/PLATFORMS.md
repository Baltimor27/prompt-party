# Prompt Party · Mac & Windows

[Русский](#проверка-и-установка) · [English](#setup) · [README](../README.md)

## Проверка и установка

Из папки игры в Terminal или PowerShell запусти `node setup.mjs`. Команда показывает найденные пути и доступность помощника, без установки и сетевых запросов. Она не проверяет вход в ChatGPT и не записывает звук. Нужен **Node.js 22+**. Рекомендуем Node.js 24. Если используешь nvm на Mac, выполни `nvm use` из папки проекта. Версия указана в `.nvmrc`.

| Что нужно | Команда |
| --- | --- |
| Демо | `node --use-bundled-ca server.mjs` → [localhost:4173](http://localhost:4173) |
| Текстовый ход через OpenRouter | Выбери OpenRouter для всех этапов и сохрани токен |
| Подписка ChatGPT | `node setup.mjs --install --codex`, затем `codex login` |
| Микрофон | `node setup.mjs --install --voice` |
| Звук приложения вместо микрофона | `node setup.mjs --install --app-audio` |

Установщик запускается **только с явным флагом** `--install`. Без него можно проверить выбранные компоненты, например `node setup.mjs --voice`. Код выхода 1 означает, что чего-то не хватает. При переопределении пути в `.env` исправь неверный путь вручную. Установщик пропускает найденные программы и модели. После установки открой новый терминал и перезапусти сервер.

**Голос.** Параметр `--voice` устанавливает FFmpeg и whisper.cpp. Если модели нет, загружает многоязычную [Large v3](https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-large-v3.bin) (3,1 ГБ) в `.prompt-party` в домашней папке и проверяет SHA-256. Параметр `--app-audio` включает эти шаги и отдельно собирает помощника. Для микрофона помощник не нужен.

**Mac.** Нужен [Homebrew](https://brew.sh/). Для голоса используются пакеты `ffmpeg` и [`whisper.cpp`](https://formulae.brew.sh/formula/whisper.cpp), для ChatGPT — `codex`. Модели Large v3 и Medium q5_0 из Meetily подхватываются автоматически. Для аудио приложений нужны macOS 26, Xcode с подходящим SDK и разрешение на запись системного аудио. На турнире использовали настольный «Толк».

**Windows x64 (экспериментально).** Сборка и запись на физическом ПК пока не проверены. Установщик использует WinGet для `Gyan.FFmpeg` и `OpenAI.Codex`. Для whisper.cpp скачивает `whisper-bin-x64.zip` из [релизов whisper.cpp](https://github.com/ggml-org/whisper.cpp/releases/latest), проверяет SHA-256 из метаданных GitHub и распаковывает в `%USERPROFILE%\.prompt-party\whisper`. Можно установить программы вручную. Нужен исполняемый `codex.exe`, обёртка `codex.cmd` не подходит. Для Windows ARM укажи собственные пути к установленным утилитам.

Путь к каждому компоненту можно задать отдельно в `.env` рядом с `server.mjs`. Включи только реально существующие файлы. Пример:

```dotenv
CODEX_BIN="C:/Tools/codex.exe"
FFMPEG_BIN="C:/Tools/ffmpeg.exe"
WHISPER_BIN="C:/Tools/whisper-cli.exe"
WHISPER_MODEL="D:/Models/ggml-large-v3.bin"
```

### Звук приложения на Windows

Нужны Windows 11 или [сборка 20348+](https://learn.microsoft.com/en-us/windows/win32/api/audioclientactivationparams/ne-audioclientactivationparams-audioclient_activation_type), Visual Studio Build Tools с компонентом «Разработка классических приложений на C++» и Windows 11 SDK. Установи средства разработки самостоятельно перед командой `--install --app-audio`. Для сборки только помощника есть `native\windows\build.cmd`.

1. Открой приложение со звонком, затем «Настройки → Источник звука → Обновить». Выбери процесс по имени и PID. В списке видны приложения с открытыми окнами.
2. Запись через WASAPI ограничена выбранным процессом и его дочерними процессами. Если выбрать браузер, слышны и другие вкладки этого браузера. Приложения с отдельной службой воспроизведения могут не передавать звук. Автоматического перехода на общий звук компьютера нет.
3. После перезапуска приложения заново выбери процесс. Если звука нет, можно перейти на микрофон или текст.

## Setup

Run `node setup.mjs` in the project folder with Node.js 22+ (24 recommended). For nvm on macOS, run `nvm use` in the project folder. It checks file locations without downloading anything. Start with `node --use-bundled-ca server.mjs` and open [localhost:4173](http://localhost:4173). Demo mode needs no account. Text play with all three providers set to OpenRouter requires one API key.

| Explicit command | Installs missing components |
| --- | --- |
| `node setup.mjs --install --codex` | Optional Codex CLI. Run `codex login` to connect ChatGPT. |
| `node setup.mjs --install --voice` | FFmpeg, whisper.cpp and multilingual Large v3 (3.1 GB) unless a model is already available. |
| `node setup.mjs --install --app-audio` | Voice tools and the application audio helper. |

Omit `--install` for a readiness check only. Reopen the terminal and restart the server after setup. To use your own files, set the relevant paths in `.env` as shown above.

- **Mac:** install Homebrew first. Application capture requires macOS 26, Xcode and system audio permission. Tested with the desktop Talk app on Mac.
- **Windows x64 (experimental, pending hardware validation):** install WinGet first. Use native executables, including `codex.exe` if needed. The microphone uses the browser. App capture additionally requires Windows build 20348+, Visual Studio Build Tools with Desktop development with C++ and Windows 11 SDK. Choose a visible app by name and PID, then select it again after restarting it. WASAPI captures only the selected process tree, which can include multiple browser tabs. Apps using an unrelated audio service may produce silence. There is no system-wide fallback.

The manual Windows workflow builds the helper and checks its command interface without recording. To validate isolation on a Windows machine, play speech in one app and music in another, select the speech app and verify its recording contains no music. Repeat with the selected app silent. Capture should report no audio.
