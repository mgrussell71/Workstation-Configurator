# Workstation Configurator - notes for Claude

Portable Windows 11 settings tool: `Start.cmd` -> `app\Launch.ps1` -> `app\Server.ps1` (PowerShell 5.1
localhost server) + `app\ui\` (plain HTML/JS, no build step). See README.md for features and tests.

## Rules
- PowerShell files must stay ASCII and run on Windows PowerShell 5.1.
- **This repo is public.** Never commit personal data: names, emails, user paths, PC names, IPs,
  folder layouts. The owner's library is `config\config.json` and is git-ignored; the repo ships
  `config\starter.json` (copied to `config.json` on first run).
- **Every push to `main` that changes `app\` is a release** offered to every installed copy by the
  built-in updater (`app\lib\Updater.ps1`), and its commit message is shown as "What's new". Write
  commit messages for end users; only push to `main` what is ready to ship. Commit or push only when
  the owner asks.
- Never rename or remove a `config.json` field without a migration in `normalizeConfig()`
  (`app\ui\app.js`); new fields need defaults.
- The updater replaces only `app\`, `Start.cmd`, `README.md`, `LICENSE` and `config\starter.json`.
  Anything per-user or per-PC must live outside those (`config\config.json`, `config\machines\`).

- Name an item after the part of Windows it changes, never after an action ("Fast Startup", not "Turn off Fast Startup"), and give its
  states words that say what Windows does (`labels`). `ops` is what Apply sets and may read "Off". Never swap `ops` and `offOps` of an
  existing item: profiles and undo data of installed copies go by them. Show states only through `stateWord()`.
- The export file (`app\ui\transfer.js`) must stay readable by later versions: raise `FORMAT_VERSION` only for a change older copies
  would get wrong. A new op action or field needs a check in `badOp()`, or imports skip it.

## Server without a window
- The server runs hidden, often as administrator, so nothing may leave it behind: never wait for input in it, and keep
  the idle limit. Its messages go through `Write-WcServer` (`logs\server.log`), never with the session token.
- It stops when its last page says goodbye (`POST /api/page`), never because a page was quiet: browsers put background
  tabs to sleep. After a long request goodbyes may be lost (Windows drops requests that wait about 2 minutes), so it
  forgets its pages and lets the open ones speak up (`Reset-WcPages`).

## Look of the page
- Colours come only from `app\ui\palettes.css` (one palette for light, one for dark); `style.css` has none of its own.
  Every palette must pass WCAG AA (`tests\Test-Palettes.ps1`).
- Text has four sizes (`--title`, `--box`, `--body`, `--small`). The accent marks the titles of groups and columns and
  where you are; a box's title sits on `--change-soft`. A state is always a mark and a word.
- Filled button (`primary`) = changes this PC or confirms; tinted (`undo`) = takes a change back; outline = neither, and
  `strong` = the main step of a form.

## Testing
Run the tests listed in README.md (registry, power, browser, LaunchPad, folder, path, parser, transfer, API, server life, palettes, updater) before
committing.
