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

## Testing
Run the tests listed in README.md (registry, power, folder, parser, API, updater) before committing.
