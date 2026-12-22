# Проверки Prompt Party

Запускайте команды из корня проекта с Node.js 22 или новее. Тестовые данные изолированы от настроек и турниров ведущего.

## Сервер и модули

```sh
node --test tests/api.test.mjs tests/library.test.mjs tests/platform.test.mjs tests/language.test.mjs tests/services.test.mjs tests/backup.test.mjs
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

Для каждого сценария создаётся отдельный контекст Chrome с виртуальным микрофоном. Основные тесты перехватывают запросы страницы и подменяют API. Сквозной тест поднимает временный сервер игры с настоящими обработчиками и локальной заглушкой OpenRouter. Временная копия хранит собственные настройки и историю. Ключи, вход в ChatGPT и реальный микрофон не нужны.

Зависимые от ОС тесты пропускаются на других платформах. На Windows после сборки помощника тест запускает команду `list` и проверяет отказ для устаревшего идентификатора. Для этого предусмотрен ручной процесс Windows platform checks в GitHub Actions. Реальная запись звука в нём не запускается.

Проверки охватывают демо, библиотеку, обработку хода, повтор и отмену, штрафы и финал, экспорт, резервные копии, ошибку записи, вторую вкладку, OpenRouter без входа в ChatGPT, смену языка и выбор аудиоисточника. Для проверки качества распознавания, реального системного захвата и доступности конкретных моделей нужен отдельный ручной прогон.
