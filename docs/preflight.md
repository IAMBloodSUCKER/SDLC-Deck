# Пре-флайт SDLC Deck

Факты собраны до написания кода на рабочей машине разработчика.

## Окружение

| Параметр | Значение |
|----------|----------|
| ОС | Windows 10 Pro, 64-разрядная (10.0.19045) |
| Оболочка | MINGW64_NT-10.0-19045 (Git Bash), x86_64 |
| Графический дисплей | доступен (обычный Windows-десктоп, окно Electron можно открыть вручную) |
| Node.js | v24.14.0 |
| npm | 11.9.0 |
| git | 2.50.0.windows.1 |
| Electron (после `npm install`) | v45.8.2 (`npx electron --version`) |
| electron-builder (после `npm install`) | 26.18.0 (`npx electron-builder --version`) |
| chokidar | 3.6.0 (CJS; версия 6 — ESM-only) |

Команды:

```text
node -v          -> v24.14.0
npm -v           -> 11.9.0
git --version    -> git version 2.50.0.windows.1
npx electron --version          -> v45.8.2
npx electron-builder --version  -> 26.18.0
```

## Zed

- `where.exe zed` → `I:\Zed\bin\zed` (и `I:\Zed\bin\Zed.exe`).
- `zed --version` → `Zed 1.33.0 3b41dc26161f439597e42a189131869c46775d8c  – \\?\I:\Zed\Zed.exe`.
- `zed --help` (полный вывод):

```text
The Zed CLI binary.
This CLI is a separate binary that invokes Zed.

Examples:
    `zed`
          Simply opens Zed
    `zed --foreground`
          Runs in foreground (shows all logs)
    `zed path-to-your-project`
          Open your project in Zed
    `zed -n path-to-file `
          Open file/folder in a new window


Usage: zed.exe [OPTIONS] [PATHS_WITH_POSITION]...

Arguments:
  [PATHS_WITH_POSITION]...
          The paths to open in Zed (space-separated).

          Use `path:line:column` syntax to open a file at the given line and column.

Options:
  -w, --wait
          Wait for all of the given paths to be opened/closed before exiting.

          When opening a directory, waits until the created window is closed.

  -a, --add
          Add files to the currently open workspace

  -n, --new
          Create a new workspace

  -e, --existing
          Open in existing Zed window

      --user-data-dir <DIR>
          Sets a custom directory for all user data (e.g., database, extensions, logs). This
          overrides the default platform-specific data directory location: `%LOCALAPPDATA%\Zed`

  -v, --version
          Print Zed's version and the app path

      --foreground
          Run zed in the foreground (useful for debugging)

      --zed <ZED>
          Path to the Zed binary to use

      --dev-server-token <DEV_SERVER_TOKEN>
          Run zed in dev-server mode

      --wsl <USER@DISTRO>
          The username and WSL distribution to use when opening paths. If not specified, Zed will
          attempt to open the paths directly.

          The username is optional, and if not specified, the default user for the distribution will
          be used.

          Example: `me@Ubuntu` or `Ubuntu`.

          WARN: You should not fill in this field by hand.

      --system-specs
          Not supported in Zed CLI, only supported on Zed binary Will attempt to give the correct
          command to run

      --debug-state
          Print a JSON snapshot of the running Zed's GPUI and platform state (windows, displays,
          frame scheduling, cursor), for debugging

      --dev-container
          Open the project in a dev container.

          Automatically triggers "Reopen in Dev Container" if a `.devcontainer/` configuration is
          found in the project directory.

      --diff <OLD_PATH> <NEW_PATH>
          Pairs of file paths to diff. Can be specified multiple times. When directories are
          provided, recurses into them and shows all changed files in a single multi-diff view

      --completions <SHELL>
          Generate shell completions for Zed

          [possible values: bash, elvish, fish, nushell, powershell, zsh]

  -h, --help
          Print help (see a summary with '-h')

To read from stdin, append '-', e.g. 'ps axf | zed -'
```

**Вывод по Zed:** в `zed --help` нет флага отправки промта агенту (`--prompt`, `--agent` и т.п. отсутствуют). Доступно только открытие путей/проектов (`-n`, `-a`, `-e`, `--diff`, stdin через `-`), `--version`, `--foreground`, `--user-data-dir`, `--dev-container`, `--wsl`, `--system-specs`, `--debug-state`, `--completions`, `--zed`, `--dev-server-token`. Придумывать несуществующие флаги запрещено. Реализация: открытие проекта через CLI (`spawn` с массивом аргументов, `shell: false`) + доставка промта через GUI-автоматизацию (последовательность клавиш из конфига) с честным clipboard fallback; калибровка не блокирует отправку (успешная проверка доставки подтверждает её автоматически), при ошибке драйвера статус доставки — `clipboard`.

## OpenCode

- `where.exe opencode` → не найдено (`ИНФОРМАЦИЯ: не удается найти файлы по заданным шаблонам.`).
- `opencode --version` → команда не найдена, код возврата 127 (`bash: opencode: command not found`).
- `opencode --help`, `opencode run --help`, `opencode serve --help` недоступны (OpenCode не установлен).

**Вывод по OpenCode:** адаптер реализуется в обязательном режиме `cli` (шаблон аргументов `argsTemplate` из конфига, по умолчанию `["run","--file","{promptPath}"]`; флаг не подтверждён справкой установленной версии, поэтому при ошибке выводится подсказка поправить `argsTemplate`). Новая сессия на каждый запуск ревью; локальный `sessionId` генерируется приложением; лог, стрим вывода, «Стоп», таймаут. Если `opencode` не найден — приложение не падает: статус «OpenCode не найден, укажите путь в настройках», ошибка при запуске ревью. Серверный режим `server` недоступен с понятным сообщением (API не подтверждён справкой; выдуманные эндпоинты не используются). Тесты — на фейковом исполняемом файле `opencode`.

## Утилиты буфера обмена и клавиатурной автоматизации

- `clip.exe` → `C:\Windows\System32\clip.exe` (есть; для кириллицы используется PowerShell `Set-Clipboard` с UTF-8 stdin, чтобы не зависеть от кодовой страницы `clip.exe`).
- PowerShell → `C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`, версия 5.1.19041.4291 (есть).
- `pwsh` → не найдено.
- `xclip`, `xdotool` → не найдено (не Windows-инструменты).
- Драйвер клавиш Windows: PowerShell-скрипт `main/drivers/send-keys-win.ps1` (WinAPI `SetForegroundWindow` + `SendInput`, только фиксированные сочетания клавиш из конфига; текст промта никогда не передаётся в скрипт или командную строку — только через буфер обмена). `asarUnpack: [main/drivers/**]` в `electron-builder.yml` обязателен. Для macOS/Linux предусмотрены `osascript`/`xdotool` (на этой машине не проверялись; при недоступности — clipboard fallback).

## Итог по адаптерам

- **Zed:** полноценно открытие проекта/файла через CLI + GUI-автоматизация по последовательности клавиш из конфига (успешная проверка доставки подтверждает калибровку автоматически); при любой ошибке/неподтверждённой фокусировке — честный `clipboard` fallback с баннером «Промт в буфере. Вставь его в чат агента Zed».
- **OpenCode:** полноценный `cli`-адаптер (тесты на фейковом исполняемом файле); на машине без OpenCode — понятная ошибка без падения. `server`-режим недоступен.
- **Jira:** опционально, выключена по умолчанию; подключение только из переменных окружения.

## Доступные цели electron-builder

- Локально (Windows): `portable` (цель релиза — `dist/sdlc-deck-1.0.5-portable.exe`), `nsis`; выполняется `npm run dist` / `npm run dist:win`. Требуется загрузка Electron/NSIS-инструментов electron-builder.
- Кросс-платформенные цели `linux` (AppImage) и `mac` (dmg) описаны в `electron-builder.yml`, но локально на Windows не собираются; собираются в GitHub Actions на соответствующих раннерах (`ubuntu-latest`, `macos-latest`).
