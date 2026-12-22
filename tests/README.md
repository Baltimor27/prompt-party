# Проверки Prompt Party

Запускайте команды из корня проекта с Node.js 22 или новее. Тестовые данные изолированы от настроек и турниров ведущего.

## Сервер и модули

```sh
node --test tests/api.test.mjs tests/library.test.mjs tests/platform.test.mjs
```

## Браузер

Нужны Google Chrome и Playwright. Установите Playwright в отдельную папку вне репозитория. При повторном запуске достаточно задать `NODE_PATH` и выполнить последнюю команду.

**macOS / Linux**

```sh
npm install --prefix "$HOME/.prompt-party-tests" playwright@1.62.1
export NODE_PATH="$HOME/.prompt-party-tests/node_modules"
node --test tests/browser.test.mjs
```

**Windows PowerShell**

```powershell
npm install --prefix "$HOME/.prompt-party-tests" playwright@1.62.1
$env:NODE_PATH = "$HOME/.prompt-party-tests/node_modules"
node --test tests/browser.test.mjs
```

С установленным Playwright можно выполнить весь набор командой `node --test`.

Для каждого сценария создаётся отдельный контекст Chrome с виртуальным микрофоном. Playwright перехватывает все запросы страницы. Статику читает из текущей копии проекта, ответы API подменяет. Сервер игры, ключи, вход в ChatGPT и разрешение на реальный микрофон не нужны.

Проверки охватывают демо, библиотеку, обработку хода, повтор и отмену, штрафы и финал, экспорт, резервные копии, ошибку записи, вторую вкладку, OpenRouter без входа в ChatGPT, смену языка и выбор аудиоисточника. Для проверки качества распознавания, реального системного захвата и доступности конкретных моделей нужен отдельный ручной прогон.
