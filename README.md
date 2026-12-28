# Workstation Configurator

A portable app for capturing the Windows 11 settings you customize and re-applying them on every new PC.
It is a folder of PowerShell and HTML: nothing to install, nothing to compile. It runs on the
Windows PowerShell 5.1 that ships with every Windows 11 install.

## What it does

- **Library**: about 55 ready-made Windows 11 settings (taskbar, File Explorer, Start, privacy, right-click menus...), each with
  a plain description, its state on this PC, and one-click Apply, Reverse and Undo. Add your own from `.reg` files, a registry key,
  or by watching what changes while you flip a switch in Windows Settings.
- **Folders**: move Desktop, Documents, Downloads and the rest to OneDrive or another drive, with the files.
- **Browser**: one default browser for web links and PDFs, no "make me your default" reminders, and your own start page, such as LaunchPad.
- **PATH**: make a program work from any command prompt.
- **Power**: sleep or hibernate, lid and buttons, screen, Power mode, plugged in and on battery, in one table.
- **Profiles**: save a PC as a snapshot and apply it to a new PC from one list. **Export / Import** moves your whole setup to
  another copy, and a daily backup of your library is kept.
- **Scan this PC** shows how the PC is set now; nothing changes until you click Apply, and what a PC had is saved first so
  **Undo** can put it back. **Help** walks you through it all.

## Get it

1. On this page, click **Code**, then **Download ZIP**, and unzip it to a folder of your own (for example in OneDrive, so it
   follows you to every PC).
2. Double-click **`Start.cmd`** in that folder (see below). The app updates itself from this page after that.

**Needs:** Windows 11, and administrator rights for settings that apply to the whole PC.
Settings of your own account work without them (`Start.cmd -NoElevate`).

**Use at your own risk.** The app changes Windows settings and the registry. It saves what it replaces so Undo can put it back,
but as with any such tool, keep a backup or a restore point of a PC you care about. It comes with no warranty (see `LICENSE`).

## Start it

Double-click **`Start.cmd`**.

1. Approve the UAC prompt (one prompt per session).
2. The app opens in an Edge app window. That is the only window: the app stops by itself about 10 seconds
   after you close it (or at once with **Quit**). If you close it while settings are being applied, it asks first,
   and what is running still finishes and is logged. After a job of more than about 45 seconds, and after a restart,
   it can take up to two and a half minutes to stop. If the browser crashes, it stops after 30 minutes without use.
3. **Restart app** restarts the server with the same admin rights (no new UAC prompt) and reloads the window,
   e.g. after updating the app files or editing `config.json` by hand.

What the server has to say is in **Logs**, under `server`. **Settings** (top right) sets light, dark or the same as
Windows, and the colours of each. It is kept for this browser on this PC.

Options (pass to `Start.cmd`):

| Option | Effect |
|---|---|
| `-NoElevate` | Don't ask for admin rights. HKCU changes work, HKLM changes fail. |
| `-BrowserTab` | Open in your default browser as a normal tab instead of an Edge app window. |
| `-ConfigDir "D:\path"` | Use a different config folder for this run. |
| `-ShowWindow` | Show the server in a window that stays open, to see why the app does not start. |
| `-CheckUpdate` | Check GitHub for a newer release, list what's new, and exit (no admin prompt). |
| `-Update` | Install the newest release, then exit. Close the app first, or click **Restart app** after. |

## Updates

The app checks this repository every time it opens. The button at the top right shows the answer: green **Up to date**, amber
**Update available**, or plain **Check for updates** when it is not known (checks are off, or GitHub could not be reached).
When there is a new release, a bar appears at the top:
**See what's new**, then **Update now**.
- Only the app files are replaced (`app\`, `Start.cmd`, `README.md`, `LICENSE`, `config\starter.json`).
  Your library (`config.json`), profiles, undo data and logs are never touched.
- A zip of the version being replaced is saved in `backups\` first (the newest 5 are kept). To go
  back, quit the app and unzip one over the folder.
- The app restarts by itself with the new version.
- Check any time with that button (or click the version in the footer). Untick **Check for updates when the app opens**
  in **Settings** to stop the check at launch (this is saved per PC).
- From a command prompt: `Start.cmd -CheckUpdate` lists what's new; `Start.cmd -Update` installs it.
- Before anything is replaced, the release is checked: it must be one of the releases GitHub lists
  for this repository, contain every required file, and every PowerShell script in it must parse.
  If installing fails partway, the previous version is put back.
- A copy downloaded from GitHub as a zip shows *version unknown* until its first update.
- A git checkout (a development copy) is never updated by the app: use `git pull`.

The app talks to GitHub only for this and when you click **Get LaunchPad...** (`api.github.com` to list releases and request one, which
GitHub serves from `codeload.github.com`; LaunchPad comes from `raw.githubusercontent.com`), and sends nothing about you or your PC.

## Where your settings live

```
Start.cmd
app\                     the app (PowerShell server, HTML UI)
config\
  starter.json           the starting library shipped with the app
  config.json            your library of settings + profiles (the part you care about)
  config.json.bak        previous version, written on every save
  backups\               daily copies of config.json (the 7 newest), see Profiles > Export / Import
  machines\<PC>-<id>\    per-PC data: undo.json, key backups, logs\, library\ (copies made before an import)
```

Keep the whole folder in OneDrive/Dropbox and it follows you to every PC.
To keep the app in one place and the config in another, create `config-path.txt` next to
`Start.cmd` containing one line, e.g. `%OneDrive%\WorkstationConfig`.

On first run the app copies `starter.json` to `config.json`. `config.json` is yours and is not
tracked by git, so your own edits and folder targets never end up in the repo.

`config.json` is plain, readable JSON and can be edited by hand. If you edit it on two PCs
at the same moment, OneDrive will create a conflict copy; pick one and delete the other.

## Using it

**Help** (top): a walk through the app in 14 steps. Each step opens its tab, dims the rest of the page and outlines what it explains;
**Back**, **Next**, or **Close the tour** (Esc). It starts by itself once, the first time a new copy opens with a brand-new library.

**Scan this PC** (top right): reads everything the app knows about from this PC, read-only: every Library item, the folders, PATH, the
power settings and the browsers. Every tab shows that one reading, and **Scanned 10:42** says how old it is. It runs when the app opens and after every Apply
or Undo, never by itself otherwise, so a change made in Windows Settings shows after the next scan. If the Power tab has changes you have
not applied, it asks whether to keep them.

**Library**: every saved setting ("item"), in groups such as *Taskbar* and *File Explorer*, with the most used ones first.
- Click an item to open its **details**: one line per state, with the Windows default marked, things to know, the versions it
  works on, and whether it needs a restart or administrator rights. The exact registry values are in a second drop-down below.
- Items are named after the part of Windows they change, and most have **two states** in words that say what Windows does:
  *Fast Startup* is **On** or **Off**, *Task View button* **Shown** or **Hidden**, *Taskbar alignment* **Left** or **Center**. The switch on
  a row applies that state straight away, after saving the values it replaces. An item without a reverse has an **Apply** button instead.
- A Windows setting with more choices is one row with a button for each: *Search on the taskbar* (Hidden, Icon, Icon and label,
  Search box) and *Combine taskbar buttons* (Always, When full, Never). The library file keeps such a row as several two-state
  items, so older profiles, exports and undo data go on working. **Edit** on the row shows them.
- **Status**: each row shows the state this PC had at the last scan, **Not set** (nothing is stored, so Windows uses its default) or what it has instead: **Partly On (1 of 2 values)** when
  only some of its values are there, **Another value** when it is something else. Point at it to see which.
  Items without a reverse show Applied / Partly applied / Not applied.
- To go back, click the other state. **Undo**, in an item's details once the app has changed it on this PC, puts back exactly the
  values from before the first change, also when that was neither state. An item without a reverse has it on its row.
- To set many items at once, such as on a new PC, apply a profile. Its **Audit** shows only what differs.
- After applying, the app tells you if Explorer needs a restart (one click), or if you need to sign out or reboot.

**Add settings**: five ways to capture a setting:
- **Import .reg**: load `.reg` files (any encoding, REGEDIT4 or 5.00) or paste text. Comment lines above a key
  or value become item names; decorated headings like `;---- EXPLORER ----` become categories. Lines that
  can't be used are listed rather than silently dropped. Duplicates of existing items are unticked.
- **Read from this PC**: browse to a key and capture its current values.
- **Watch for changes**: take a snapshot, change something in Windows Settings, click Compare, and keep the
  registry changes you want. The snapshot scope and the list of noisy keys to ignore are editable.
- **Power setting**: any other power plan setting. These are stored per plan, not as one registry value, so they
  are entered differently. Enter a setting GUID or alias (`SUB_SLEEP UNATTENDSLEEP`),
  a `...\Power\PowerSettings\...` registry path, or a whole `powercfg /setacvalueindex` command. The app checks
  that the setting exists on this PC, shows its range or choices and current values, and can also unhide it
  in Power Options.
- **Blank item**: type path, value name, type and data yourself.

**Folders**: move your user folders (Desktop, Documents, Downloads, Pictures, Music, Videos, Favorites,
Saved Games, Links, Contacts, Searches) to one place, such as a folder in OneDrive.
- Set a **folder root** once (e.g. `%OneDrive%\Data`). Each folder's target is a name under the root
  (`Desktop - Home`) or a full path.
- Targets are worked out on each PC: `%OneDrive%`, `%USERPROFILE%`, `%USERNAME%` and `%MACHINE%` (the PC's
  name) all work. Tick **Per PC** to give a folder its own copy on each PC (`Desktop - OFFICE-PC`); otherwise all
  your PCs share it.
- Each folder is an On/Off item. It is on this tab only, not in the Library list; profiles and exports include it. On points
  Windows at the target, Off puts the folder back in the user profile.
- Applying shows how many files are in the old folder and asks, per folder, whether to **move**, **copy** or
  **leave** them. Files are never overwritten: a name that already exists in the new folder stays in the old one.
  Folders nested inside the old one (e.g. Saved Games inside Documents) are not moved with it.
- Undo puts the location back but does not move files back; turn the folder Off and choose Move for that.
- Sign out and back in afterwards so every app uses the new location. If a OneDrive policy manages known
  folders on the PC, the tab says so.

**PATH**: make a standalone program (such as `terraform.exe`) available from any command prompt.
- Paste or browse to the program, or paste its folder, and click **Add to PATH**. The folder goes at the **end** of PATH; nothing
  else in PATH is changed, moved or removed.
- **User PATH** (the default) covers your own command prompts and needs no administrator rights. **System PATH** is for
  programs that other accounts or services must find; the app warns if people other than administrators can
  add files to that folder.
- Before adding, it tells you if the folder is missing or already in PATH, or if another program with the same name is in
  PATH and which one Windows will run.
- Each folder becomes an On/Off item in your library, shown on this tab only, so you can turn it on from your other PCs. Off and
  Undo take out only the entry the app added on that PC. Folders in your profile or OneDrive are saved as
  `%USERPROFILE%\...` or `%OneDriveConsumer%\...`, so they work on PCs where those are somewhere else.
- The rest of PATH is listed read-only, with missing folders and duplicates flagged.
- Open a new command prompt afterwards; windows that are already open keep the old PATH.

**Power**: the PC's power settings in one table, filled in from how this PC is set now. Change a row and click **Apply to this PC**
(needs administrator rights).
- **Standby mode** is what the PC does when it rests: **Sleep** (keeps your work in memory, uses a little power) or **Hibernate**
  (saves it to disk, uses none). The power button, sleep button, lid, Start's power menu and the Alt+F4 window follow it, unless
  you give one of them its own choice. Choosing Hibernate turns hibernation on (full-size file) and blocks sleep.
- Times for plugged in and, on PCs with a battery, on battery: standby when idle, screen, hard disks. Also Fast Startup, the power plan,
  Power mode (Best power efficiency, Balanced, Best performance; it counts only with the Balanced plan), wake timers, USB selective suspend, and whether *Unattended sleep timeout* is shown in Power Options.
- **Lock these settings**: Off stores them in the power plan, as Windows Settings does. On stores them as Windows policies, so they count for
  every plan and Windows Settings shows them greyed out.
- **Save as setup...** keeps the table as a named setup (*Laptop*, *Always on*) in your library, so your other PCs can **use** it; settings a PC
  does not have are left alone. Setups travel in the export file.
- **Undo** puts back what this tab changed on this PC.

**Browser**: one browser for everything, no "make me your default" reminders, and your own start page (needs administrator rights).
- **Default browser**: Microsoft Edge, Google Chrome or Firefox, whichever this PC has. It opens web links, `.htm` and `.html` files, and
  PDFs. The app uses Microsoft's way for organizations (a default associations file in `%ProgramData%\Workstation Configurator`
  and the policy that points at it), so Windows sets it at the next sign-in and again at every sign-in, for every user of the PC.
- **Asks to be the default**: turn off each browser's reminder to make it the default.
- **Start page**: a web address or a file of your own, for the home button and the page a browser starts with. Each browser says what it
  really uses now, and you choose per browser.
  - **Firefox** takes the page from this app (a policy; you can still change it in Firefox).
  - **Edge and Chrome** ignore such policies on PCs that no organization manages, and guard their own settings against other programs. So
    **Set it up...** shows the steps with Copy buttons, and **Check again** reads the browser's own settings to see that it worked.
    The app only reads them, for the browser profile used last. It is needed once on each PC.
  - A new tab still opens the browser's own page.
- **Get LaunchPad...** downloads the newest [LaunchPad](https://github.com/mgrussell71/LaunchPad), a start page in one HTML file, to a place you
  choose, and fills it in as the start page. A LaunchPad that is already there is never overwritten, because your links and notes are inside
  it: it is used as it is and updates itself. Undo on this tab leaves the file alone.
- Browsers show "Managed by your organization" once policies are set here.
- Windows opens links from Widgets, Windows Search and Copilot in Edge whatever the default is (except in the European Economic Area).
- **Save as setup...** keeps the browser and the reminders for your other PCs. **Undo** puts back what this tab changed.
**Profiles**, in two parts:
- **Saved profiles**: a profile is a snapshot of everything the app sets on a PC, to set up another PC the same way.
  - **Save this PC as a profile...** keeps, from the last scan, the state of every Library item (which covers Folders and PATH too),
    the Power tab's values, and the default browser, its reminders and the start page. A start page in your OneDrive folder is kept as
    `%OneDrive%\...`, so it works on PCs where OneDrive is somewhere else. Rows you changed but have not applied are not in it.
  - **Apply to this PC...** lists every change the profile would make on this PC, by tab. Untick what you want to leave as it is; one
    Apply does the rest, and Undo on each tab puts back what this PC had. A start page file that this PC does not have is left unticked.
  - **Audit** compares this PC with the profile: how many settings match, differ or could not be checked, with
    this PC's value next to the profile's. Tick **Only what differs** to hide everything that matches. Nothing changes
    until you click **Apply** on a row, which sets only that one; it asks first when there is something to decide, such as a folder's
    files. Rows that follow Standby mode wait for it, and Edge's and Chrome's start pages open the steps on the Browser tab.
  - **Open** shows the profile next to this PC: what differs, everything in the profile, or all settings. Change any row, or set it to
    *Leave as it is* to take it out of the profile. **Apply to this PC...** uses what the table shows, saved or not; **Save changes**
    keeps it in the profile and **Save as new profile...** in another one.
  - **Rename** and **Delete** change only your library.
- **Export / Import**: move your whole configuration to a new copy of this tool.
  - **Export to a file** saves the whole library (every setting, including the ones you added yourself, PATH additions, folder
    redirections), the profiles, the power and browser setups and the folder root to one `.json` file. A profile cannot be exported on its
    own, because it needs the settings it uses.
  - **Import** shows what is in the file before anything changes. **Add to my library** brings in what is new; where the file and your library
    differ, yours stays unless you tick it. **Replace my library** makes it a copy of the file.
  - **New settings in an update** are added to your library when the app opens, and a bar names them. Nothing on the PC changes.
    A setting you deleted is not added again.
  - **Compare with the app's own settings** shows the settings you deleted, to bring them back, and the ones where the app's version
    differs from yours, such as better wording. The app offers this once after an update; items you changed yourself are left unticked.
  - Importing changes only the library. To set up the PC, apply a profile on **Saved profiles**.
  - Your library is copied to `machines\<PC>-<id>\library\` first (the 10 newest are kept). Import such a copy to go back.
  - **Automatic backups**: on each day you change your library, a copy of it as it was before the first change is kept in
    `config\backups\` (the 7 newest). Click a day to open it like an import.
  - The file is readable text and can hold your PC's name, folder names and paths. Undo data and logs are not in it.

**Logs**: every apply and undo run on this PC.

## Item format

```json
{
  "id": "itm-1a2b3c4d5e",
  "type": "registry",
  "name": "File name extensions",
  "category": "File Explorer",
  "requires": "explorer",            // none | explorer | signout | reboot
  "notes": "",                       // one-line summary shown in the list
  "labels": { "on": "Shown", "off": "Hidden" },   // optional: the words for the two states; without it, On and Off
  "details": {                       // optional: the text shown when the item is opened; all fields optional
    "does": "", "on": "", "off": "", "default": "", "works": "", "effects": ""
  },
  "ops": [
    { "action": "set", "path": "HKCU\\Software\\...\\Advanced", "name": "HideFileExt", "kind": "DWord", "data": 0 },
    { "action": "deleteValue", "path": "HKCU\\...", "name": "Something" },
    { "action": "deleteKey",   "path": "HKCU\\Software\\OldThing" },
    { "action": "createKey",   "path": "HKCU\\Software\\NewThing" },
    { "action": "power", "subgroup": "238c9fa8-...", "setting": "7bc4a2f9-...", "label": "Sleep > ...", "ac": 0, "dc": 0 },
    { "action": "hibernate", "on": true },  // powercfg /hibernate on; "type": "full" also asks for a full-size file
    { "action": "plan", "scheme": "381b4222-..." },  // makes this power plan the active one
    { "action": "powermode", "ac": "ded574b5-...", "dc": null }  // Power mode plugged in / on battery; null = as is
    { "action": "defaults", "assoc": [{ "id": "http", "progId": "ChromeHTML", "app": "Google Chrome" }] }  // default apps, applied at sign-in
  ],
  "offOps": [                        // optional: the reverse, same op format
    { "action": "set", "path": "HKCU\\Software\\...\\Advanced", "name": "HideFileExt", "kind": "DWord", "data": 1 }
  ]
}
```

`kind` / `data`: `String`, `ExpandString` (text, kept unexpanded), `MultiString` (array of text),
`DWord` (number), `QWord` (number as text), `Binary` / `None` (hex bytes `"01,00,ff"`).
`name: ""` is the key's (Default) value.

Groups are listed in the order given by `settings.categoryOrder` (an array of category names); any others follow
alphabetically.

A profile lists its item ids in `items`; ids also listed in `off` are applied in their reverse state. A profile saved from a PC
also has `power` (the values of a power setup), `browser` (`{ browser, quiet }`, like a browser setup), `page` (the start page;
`%OneDrive%` stands for the OneDrive folder) and `pageIn` (the browsers that use it: `edge`, `chrome`, `firefox`; all when absent). Copies of the app from before these were added keep only `items` and `off`.

`power` ops set a power setting in the plan that is **active when you apply** (like `powercfg ... SCHEME_CURRENT`)
and take effect immediately. `subgroup` / `setting` are GUIDs or powercfg aliases; `ac` (plugged in) and `dc`
(on battery) are numbers in the setting's units, or `null` to leave that side alone. Items with power ops have
`"type": "power"`; one item can mix registry and power ops. Undo restores the previous values in the same plan.

`folder` ops (`{ "action": "folder", "folder": "Desktop", "path": "%ROOT%\\Desktop" }`, item `"type": "folder"`)
redirect a user folder. `folder` is one of `Desktop`, `Documents`, `Downloads`, `Pictures`, `Music`, `Videos`,
`Favorites`, `SavedGames`, `Links`, `Contacts`, `Searches`. `%ROOT%` is `settings.folderRoot`. Applying writes
`HKCU\...\Explorer\User Shell Folders` (plus the other names Windows keeps for the same folder, and the
`Shell Folders` cache) with the target resolved for this PC, using `%USERPROFILE%` when it is inside the profile.

`path` ops (`{ "action": "path", "mode": "add", "scope": "user", "dir": "C:\\Tools" }`, item `"type": "path"`) add a folder to
the end of PATH, or take it out with `"mode": "remove"`. `scope` is `user` or `machine` (System PATH). `dir` may use the same
variables as folder targets, except `%ROOT%`, and is written as a full path.

## Safety notes

- The app only listens on `localhost`, and every API call needs a random per-session token.
- Before an item deletes a key, the key is exported to `machines\<PC>\keys\` so Undo can re-import it.
  Deleting a top-level key (e.g. `HKLM\SOFTWARE`) is refused.
- If you elevate with a *different* admin account, HKCU settings are still applied to the signed-in user
  (the app writes to `HKEY_USERS\<your SID>`), and the header says so.
- The app never runs your browser or Explorer as administrator.

## Managed (work) PCs

`Start.cmd` checks before starting and explains what is blocking it:
- **Constrained Language Mode** (AppLocker/WDAC): the app cannot run.
- **Execution policy set by Group Policy to AllSigned/Restricted**: the app cannot run.
- **Group Policy RemoteSigned + files marked as downloaded**: it prints the `Unblock-File` command to run once.

The app does not try to bypass your organization's policies.

## Tests

```powershell
powershell -File tests\Test-RegistryEngine.ps1   # sandbox key only: HKCU\Software\WorkstationConfiguratorTest
powershell -File tests\Test-PowerEngine.ps1      # reads power settings; nudges one value by 1 s, then restores it
powershell -File tests\Test-BrowserEngine.ps1    # reads browsers and default apps; writes nothing
powershell -File tests\Test-LaunchPad.ps1        # fake GitHub, temp folders; reads no real browser. -Online gets the real LaunchPad into a temp folder
powershell -File tests\Test-FolderEngine.ps1     # scratch key HKCU\Software\WcTest-Folders + temp folders; redirects nothing
powershell -File tests\Test-PathEngine.ps1       # scratch key HKCU\Software\WcTest-Path + temp folders; the real PATH is not touched
powershell -File tests\Test-ServerLife.ps1       # starts and stops its own servers (temp library): restart, closing pages, long jobs
powershell -File tests\Test-Palettes.ps1         # every palette is complete and readable (WCAG AA); reads files only
node tests\transfer.test.js                      # the export file and the import rules
node tests\regparse.test.js                      # .reg parser + parse-only pass over "Archive\Tweaks\" if present
# API test: start a server first, then
powershell -File app\Server.ps1 -Port 18765 -Token testtoken123 -ConfigDir $env:TEMP\wc-test -TestFolderKey HKCU\Software\WorkstationConfiguratorTest\Folders
powershell -File tests\Test-ServerApi.ps1
powershell -File tests\Test-Updater.ps1          # offline (fake GitHub, temp copies); -Online also installs the real latest release into a temp copy
```

## Releases (for contributors)

Every push to `main` that changes anything under `app\` **is a release**: every installed copy is
offered it, and the commit messages since a copy's version are shown as "What's new". So:
- Write commit messages for the people using the app, and push to `main` only what is ready to ship.
  Changes outside `app\` (docs, tests) are not offered as updates.
- Never rename or remove a field of `config.json` without a migration in `normalizeConfig()` in
  `app\ui\app.js` (raise `schemaVersion`). New fields need defaults so older libraries keep working.
- Never put personal data in the repo: your own library is `config\config.json`, which git ignores.

## Roadmap (Phase 2)

winget app installs, Windows optional features, services, importing whole power plans, environment variables,
files and dotfiles, and *Export profile as a standalone .ps1* for unattended builds.
