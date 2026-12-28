/* app.js - Workstation Configurator UI. Talks to Server.ps1 over /api with the session token. */
(function () {
  'use strict';

  // ------------------------------------------------------------------ basics
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const KINDS = ['String', 'ExpandString', 'MultiString', 'DWord', 'QWord', 'Binary', 'None'];
  const ACTIONS = { set: 'Set value', deleteValue: 'Delete value', deleteKey: 'Delete key', createKey: 'Create key', power: 'Power setting', hibernate: 'Hibernation' };
  // User folders that can be redirected (key = the folder op's "folder"; label = also the default name under the profile).
  const FOLDERS = [['Desktop', 'Desktop'], ['Documents', 'Documents'], ['Downloads', 'Downloads'], ['Pictures', 'Pictures'], ['Music', 'Music'],
    ['Videos', 'Videos'], ['Favorites', 'Favorites'], ['SavedGames', 'Saved Games'], ['Links', 'Links'], ['Contacts', 'Contacts'], ['Searches', 'Searches']];
  const PER_PC = ' - %MACHINE%';
  // Folders that File Explorer also lists as shortcuts under This PC (hidden by the "Remove X from This PC" items).
  const THIS_PC_SHORTCUTS = ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Videos'];
  const REQUIRES = { none: 'Nothing', explorer: 'Explorer restart', signout: 'Sign out', reboot: 'Reboot' };
  // Headings of the Library's columns, in the title bar of every category.
  const LIB_HEADS = [
    ['Needs', 'What it takes before you see the change: nothing, an Explorer restart, signing out or a reboot'],
    ['This PC now', 'What the last scan found on this PC'],
    ['Change now', 'Click a state to set it right away, and the other one to go back. Edit and Delete change your library, not this PC.', ' actions']
  ].map(([t, tip, cls]) => `<th class="colhead${cls || ''}" title="${tip}">${t}</th>`).join('');
  const REQ_RANK = { none: 0, explorer: 1, signout: 2, reboot: 3 };
  const STATUS = { applied: 'Applied', partial: 'Partly applied', notApplied: 'Not applied', error: 'Error', empty: 'No operations', unsupported: 'Unsupported' };

  const DEFAULT_ROOTS = [
    'HKCU\\Software',
    'HKCU\\Control Panel',
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion',
    'HKLM\\SOFTWARE\\Policies',
    'HKLM\\SYSTEM\\CurrentControlSet\\Control'
  ];
  const DEFAULT_EXCLUDES = [
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\UserAssist',
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\RecentDocs',
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\ComDlg32',
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\SessionInfo',
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FeatureUsage',
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\TypedPaths',
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\RunMRU',
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\CloudStore',
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Search\\RecentApps',
    'HKCU\\Software\\Microsoft\\Windows\\Shell\\BagMRU',
    'HKCU\\Software\\Microsoft\\Windows\\Shell\\Bags',
    'HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\Shell',
    'HKCU\\Software\\Classes\\Local Settings\\MuiCache',
    'HKCU\\Software\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags\\Compatibility Assistant',
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Installer',
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing',
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Appx',
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\SideBySide',
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WINEVT',
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Diagnostics'
  ];

  // ------------------------------------------------------------------ token + API
  let token = sessionStorage.getItem('wcToken') || '';
  const tm = /token=([0-9A-Za-z]+)/.exec(location.hash);
  if (tm) {
    token = tm[1];
    sessionStorage.setItem('wcToken', token);
    history.replaceState(null, '', location.pathname);
  }

  // ------------------------------------------------------------------ open pages
  // The server has no window and stops when its last page closes, so each page says when it opens and closes, and
  // every minute in between. A reload, or a tab the browser put to sleep and dropped, comes back with a new id and
  // takes the old one off with 'was'. A duplicated tab inherits the id of a page that is still open; the lock each
  // page holds on its id tells the two apart.
  const pageId = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');
  let pageWas = sessionStorage.getItem('wcPage') || '';
  sessionStorage.setItem('wcPage', pageId);
  const lockName = id => 'wc-page-' + id;
  if (navigator.locks) navigator.locks.request(lockName(pageId), () => new Promise(() => {}));
  // Not through api(): an older server does not know this call, and that is fine.
  const sayPage = open => fetch('/api/page', { method: 'POST', keepalive: true, headers: { 'X-Token': token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: pageId, was: open ? pageWas : '', open }) }).then(r => { if (r.ok) pageWas = ''; }, () => {});
  async function startPage() {
    try {
      const held = (await navigator.locks.query()).held.map(l => l.name);
      if (held.includes(lockName(pageWas))) pageWas = '';
    } catch (e) { /* no locks: send it as it is */ }
    window.addEventListener('pagehide', () => sayPage(false));
    window.addEventListener('pageshow', e => { if (e.persisted) sayPage(true); });
    setInterval(() => { if (!serverDown) sayPage(true); }, 60000);
    sayPage(true);
  }
  // Ask before closing while something is being changed. The server finishes it either way.
  const CHANGES = ['POST /api/apply', 'POST /api/undo', 'PUT /api/config', 'POST /api/update/apply'];
  let changing = 0;
  window.addEventListener('beforeunload', e => { if (changing) e.preventDefault(); });

  let serverDown = false;
  async function api(method, path, body) {
    const change = CHANGES.includes(method + ' ' + path);
    const began = Date.now();
    if (change) changing++;
    try { return await callApi(method, path, body); }
    finally {
      if (change) changing--;
      // After a long job the server asks its pages to speak up (Reset-WcPages).
      if (Date.now() - began > 30000 && !serverDown) sayPage(true);
    }
  }
  async function callApi(method, path, body) {
    const opt = { method, headers: { 'X-Token': token } };
    if (body !== undefined) {
      opt.headers['Content-Type'] = 'application/json';
      opt.body = typeof body === 'string' ? body : JSON.stringify(body);
    }
    let res;
    try { res = await fetch(path, opt); } catch (e) {
      setServerDown();
      throw new Error('The configurator server is not running. Start it again with Start.cmd.');
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
    if (!res.ok) throw new Error((data && data.error) || ('HTTP ' + res.status));
    return data;
  }

  function setServerDown() {
    if (serverDown) return;
    serverDown = true;
    $('#warnings').insertAdjacentHTML('afterbegin', '<div class="banner bad">The configurator server has stopped. Run Start.cmd again to keep working.</div>');
  }

  // ------------------------------------------------------------------ state
  const state = {
    info: null,
    config: null,
    status: {},           // itemId -> status result
    undoIds: new Set(),
    expanded: new Set(),
    search: '',
    category: '',
    importFiles: [],
    importCands: [],
    importWarnings: [],
    readData: null,
    readSel: new Set(),
    diff: null,
    power: null,
    pw: null,             // the Power tab: { read, plan, base, form, setupId }
    folders: null,        // GET /api/folders: where each user folder points on this PC
    path: null            // GET /api/path: both PATHs on this PC
  };

  function randHex(n) {
    const a = new Uint8Array(n); crypto.getRandomValues(a);
    return Array.from(a, b => b.toString(16).padStart(2, '0')).join('');
  }
  const newItemId = () => 'itm-' + randHex(5);
  const newProfileId = () => 'prf-' + randHex(5);

  function normalizeConfig(c) {
    if (!c || typeof c !== 'object' || Array.isArray(c)) c = {};
    const out = { schemaVersion: 1, items: [], profiles: [], settings: {} };
    out.items = Array.isArray(c.items) ? c.items : [];
    out.profiles = Array.isArray(c.profiles) ? c.profiles : [];
    out.settings = c.settings && typeof c.settings === 'object' ? c.settings : {};
    for (const it of out.items) {
      if (!it.id) it.id = newItemId();
      if (!it.type) it.type = 'registry';
      if (!Array.isArray(it.ops)) it.ops = [];
      if (it.offOps !== undefined && !Array.isArray(it.offOps)) delete it.offOps;
      if (!it.name) it.name = 'Untitled';
      if (it.details !== undefined && (!it.details || typeof it.details !== 'object' || Array.isArray(it.details))) delete it.details;
      // The items this text names were renamed.
      if (it.type === 'folder' && it.details && typeof it.details.effects === 'string') it.details.effects = it.details.effects.replace(/"Remove (\w+) from This PC"/, '"$1 under This PC"');
      if (it.labels !== undefined && !Transfer.cleanLabels(it.labels)) delete it.labels;
    }
    for (const p of out.profiles) {
      if (!p.id) p.id = newProfileId();
      if (!Array.isArray(p.items)) p.items = [];
      if (!Array.isArray(p.off)) p.off = [];
    }
    if (!Array.isArray(out.settings.snapshotRoots)) out.settings.snapshotRoots = DEFAULT_ROOTS.slice();
    if (!Array.isArray(out.settings.snapshotExcludes)) out.settings.snapshotExcludes = DEFAULT_EXCLUDES.slice();
    if (typeof out.settings.folderRoot !== 'string') out.settings.folderRoot = '';
    if (typeof out.settings.starterSeen !== 'string') out.settings.starterSeen = '';
    if (!Array.isArray(out.settings.starterKnown)) out.settings.starterKnown = [];
    if (typeof out.settings.tourSeen !== 'string') out.settings.tourSeen = '';
    if (!Array.isArray(out.settings.categoryOrder)) out.settings.categoryOrder = [];
    // The Power tab took over the hibernate items, Fast Startup and the unattended sleep timeout.
    Transfer.dropMoved(out);
    out.settings.powerSetups = Transfer.cleanSetups(out.settings.powerSetups, randId);
    out.settings.browserSetups = Transfer.cleanSetups(out.settings.browserSetups, randId, 'browser');
    // This group was split in two; keep its place.
    const was = out.settings.categoryOrder.indexOf('System and power');
    if (was >= 0) out.settings.categoryOrder.splice(was + 1, 0, ...['Power', 'System'].filter(x => !out.settings.categoryOrder.includes(x)));
    Transfer.regroup(out);
    return out;
  }

  let saveChain = Promise.resolve();
  function saveConfig() {
    const text = JSON.stringify(state.config, null, 2);
    saveChain = saveChain
      .then(() => api('PUT', '/api/config', text))
      .catch(e => toast('Could not save the library: ' + e.message, 'error'));
    return saveChain;
  }
  let saveTimer;
  function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(saveConfig, 400); }

  // ------------------------------------------------------------------ ui helpers
  let toastTimer;
  function toast(msg, kind) {
    const t = $('#toast');
    t.textContent = msg;
    t.className = 'show ' + (kind || '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = ''; }, kind === 'error' ? 9000 : 3500);
  }

  async function busy(label, fn) {
    $('#busyText').textContent = label;
    $('#busy').hidden = false;
    try { return await fn(); }
    catch (e) { toast(e.message, 'error'); return undefined; }
    finally { $('#busy').hidden = true; }
  }

  function confirmDialog(title, html, okLabel, danger, noCancel) {
    return new Promise(resolve => {
      const d = $('#confirmDlg');
      $('#cfTitle').textContent = title;
      $('#cfBody').innerHTML = html;
      $('#cfCancel').hidden = !!noCancel;
      const ok = $('#cfOk');
      ok.textContent = okLabel || 'OK';
      ok.className = danger ? 'primary danger-bg' : 'primary';
      const done = v => { d.close(); ok.onclick = null; $('#cfCancel').onclick = null; d.oncancel = null; resolve(v); };
      ok.onclick = () => done(true);
      $('#cfCancel').onclick = () => done(false);
      d.oncancel = () => done(false);
      d.showModal();
    });
  }

  const firstLine = s => String(s || '').split('\n')[0];
  const opName = n => (n === '' || n == null ? '(Default)' : n);
  const isPower = o => o && o.action === 'power';
  const isHib = o => o && o.action === 'hibernate';
  const isPlan = o => o && o.action === 'plan';
  const isFolder = o => o && o.action === 'folder';
  const isFolderItem = it => it && (it.type === 'folder' || (it.ops || []).some(isFolder));
  const isPath = o => o && o.action === 'path';
  const isPathItem = it => it && (it.type === 'path' || (it.ops || []).some(isPath));
  const scopeLabel = s => (s === 'machine' ? 'System PATH' : 'User PATH');
  const folderLabel = key => (FOLDERS.find(f => f[0] === key) || [key, key])[1];
  const itemTypeOf = ops => (ops.some(isPath) ? 'path' : ops.some(isFolder) ? 'folder' : ops.some(o => isPower(o) || isHib(o) || isPlan(o)) ? 'power' : 'registry');
  function fmtBytes(n) {
    n = Number(n) || 0;
    const u = ['bytes', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    return (i ? n.toFixed(n < 10 ? 1 : 0) : n) + ' ' + u[i];
  }
  const hasVal = v => v !== undefined && v !== null && v !== '';

  // "120" seconds -> "120 (2 min)"
  function fmtPowerVal(v, units) {
    if (!hasVal(v)) return '<span class="muted">unchanged</span>';
    const n = Number(v);
    let extra = '';
    if (/^seconds$/i.test(units || '') && n >= 60) extra = n % 3600 === 0 ? `${n / 3600} h` : n % 60 === 0 ? `${n / 60} min` : '';
    return esc(n) + (units ? ` <span class="muted">${esc(String(units).toLowerCase())}</span>` : '') + (extra ? ` <span class="muted">(${extra})</span>` : '');
  }
  const powerPair = (ac, dc, units) => `<span class="kind">AC</span> ${fmtPowerVal(ac, units)} &nbsp; <span class="kind">DC</span> ${fmtPowerVal(dc, units)}`;
  const powerName = o => o.label || `${o.subgroup || ''} ${o.setting || ''}`.trim();
  // Groups in settings.categoryOrder come first, in that order; any others follow alphabetically.
  function compareCategories(a, b) {
    const order = state.config.settings.categoryOrder;
    const rank = c => { const i = order.indexOf(c); return i < 0 ? order.length : i; };
    return rank(a) - rank(b) || a.localeCompare(b);
  }
  // Inside a group: the app's own settings in the order of config\starter.json (most used first), then yours from A to Z.
  let starterRank = new Map();
  const rankOf = it => Math.min(...(it.items || [it]).map(i => (starterRank.has(i.id) ? starterRank.get(i.id) : Infinity)));
  const compareRows = (a, b) => { const x = rankOf(a), y = rankOf(b); return (x === y ? 0 : x < y ? -1 : 1) || a.name.localeCompare(b.name); };
  // The Library leaves out what has a tab of its own: PATH items, and the one item the Folders tab shows for each folder.
  // Items that change the same Windows value are one row (familyRows).
  const libItems = () => {
    const own = new Set(FOLDERS.map(([k]) => folderItemFor(k))), rows = familyRows();
    return state.config.items.filter(i => i.type !== 'path' && !own.has(i)).map(i => rows.get(i.id) || i).filter((x, n, all) => all.indexOf(x) === n);
  };
  const categories = () => Array.from(new Set(libItems().map(i => i.category || 'Uncategorized'))).sort(compareCategories);

  // ---- one Windows setting with more than two choices, kept as several two-state items ("icon, or box", "hidden, or box").
  // They stay separate in the library file, because profiles, exports and undo data go by their ids; the page shows one row.
  // values: what each item must set, in both states. order and def: the data of the first value.
  const EXPLORER_ADV = 'hkcu\\software\\microsoft\\windows\\currentversion\\explorer\\advanced|';
  const FAMILIES = [
    { name: 'Search on the taskbar', notes: 'How search appears on the taskbar.', values: ['hkcu\\software\\microsoft\\windows\\currentversion\\search|searchboxtaskbarmode'], order: [0, 1, 3, 2], def: 2 },
    { name: 'Combine taskbar buttons', notes: 'One button per app, or a labelled button for each window.', values: [EXPLORER_ADV + 'mmtaskbarglomlevel', EXPLORER_ADV + 'taskbarglomlevel'], order: [0, 1, 2], def: 0 }
  ];
  // An item somebody changed, so that it sets anything else, is a row of its own again.
  const familyOf = it => {
    if (!hasOff(it)) return null;
    const sets = ops => (ops.every(o => o.action === 'set') ? ops.map(o => `${o.path}|${o.name}`.toLowerCase()).sort().join('\n') : '');
    const on = sets(it.ops);
    return (on && on === sets(it.offOps) && FAMILIES.find(f => f.values.join('\n') === on)) || null;
  };
  // Map of item id -> row. A row: { id, family, items, choices: [{ key, word, text, def, ops, pairs: [{ item, to }] }], name, notes, category, requires }.
  function familyRows() {
    const found = new Map();
    for (const it of state.config.items) {
      const f = familyOf(it);
      if (!f) continue;
      const k = FAMILIES.indexOf(f) + '|' + (it.category || '');
      if (!found.has(k)) found.set(k, { id: it.id, family: f, items: [], choices: [], name: f.name, notes: f.notes, category: it.category, requires: 'none' });
      found.get(k).items.push(it);
    }
    const out = new Map();
    for (const row of found.values()) {
      if (row.items.length < 2) continue;
      for (const it of row.items) {
        if ((it.requires || 'none') !== 'none') row.requires = it.requires;
        for (const to of ['on', 'off']) {
          const ops = opsFor(it, to), first = ops.find(o => `${o.path}|${o.name}`.toLowerCase() === row.family.values[row.family.values.length - 1]);
          const key = ops.map(o => `${o.name}=${o.data}`.toLowerCase()).sort().join(';');
          let c = row.choices.find(x => x.key === key);
          if (!c) row.choices.push(c = { key, data: Number(first.data), word: stateWord(it, to), text: '', def: Number(first.data) === row.family.def, ops, pairs: [] });
          c.pairs.push({ item: it, to });
          const d = it.details || {}, more = to === 'on' ? (d.effects || '').replace(/\s*Changes the same setting as "[^"]*"[^.]*\.(\s*Use one or the other[^.]*\.)?/g, '').trim() : '';
          if (!c.text) c.text = [d[to], more].filter(Boolean).join(' ');
        }
        out.set(it.id, row);
      }
      const at = c => { const i = row.family.order.indexOf(c.data); return i < 0 ? 99 : i; };
      row.choices.sort((a, b) => at(a) - at(b));
    }
    return out;
  }
  const rowOf = id => familyRows().get(id);
  const shownName = it => (rowOf(it.id) || it).name;
  // What this PC has: { cur: a choice or null, word, why, unset, blind }, or null when it was not scanned.
  function familyNow(row) {
    const sides = row.choices.map(c => {
      const p = c.pairs.find(x => state.status[x.item.id]), st = p && state.status[p.item.id];
      return { word: c.word, ops: p ? opsFor(p.item, p.to) : [], res: !p ? [] : (p.to === 'on' ? st.ops : st.offOps) || [] };
    });
    if (!sides.some(x => x.res.length)) return null;
    const cur = row.choices.find(c => c.pairs.some(p => (state.status[p.item.id] || {}).state === p.to)) || null;
    if (cur) return { cur, word: cur.word, why: '' };
    const all = sides.flatMap(x => x.res);
    if (all.every(o => o.status === 'missing' || o.status === 'match') && !all.some(o => o.current)) return { cur, word: 'Not set', why: '', unset: true };
    const o = otherState(sides);
    return { cur, word: o.word, why: o.why, blind: o.word === UNREAD };
  }
  // The choice a profile holds. It can name several of the items; the last one counts, as when they are applied in turn.
  function familyHeld(row, p) {
    const id = p.items.filter(x => row.items.some(i => i.id === x)).pop();
    return id ? row.choices.find(c => c.pairs.some(x => x.item.id === id && x.to === (p.off.includes(id) ? 'off' : 'on'))) : null;
  }
  // The result of an Apply or Undo. What the other items of the row said is old now, until the scan that follows.
  function keepStatus(id, st) {
    const row = rowOf(id);
    if (row) for (const i of row.items) delete state.status[i.id];
    state.status[id] = st;
  }

  // What an item's details can say, as the editor lists it.
  const DETAIL_FIELDS = [['does', 'What it does'], ['on', 'On'], ['off', 'Off'], ['default', 'Windows default'], ['works', 'Works on'], ['effects', 'Good to know']];
  const NEEDS = { none: 'Takes effect straight away, or when the app next opens', explorer: 'Needs an Explorer restart', signout: 'Needs you to sign out and back in', reboot: 'Needs a restart of the PC' };
  // Machine-wide keys need admin rights, and so do per-user policies: Windows lets users read those but not change them.
  const isMachineWide = o => /^HK(LM|CR|U\\|CC)/i.test(o.path || '') || (isPath(o) && o.scope === 'machine') || isHib(o);
  const needsAdmin = ops => ops.some(o => isMachineWide(o) || /^HKCU\\Software\\(Policies|Microsoft\\Windows\\CurrentVersion\\Policies)(\\|$)/i.test(o.path || ''));
  // Is most of a text already said by the others?
  function saysLittle(text, others) {
    const words = t => new Set(String(t || '').toLowerCase().match(/[a-z]{4,}/g) || []);
    const mine = Array.from(words(text)), theirs = words(others.join(' '));
    return mine.length > 0 && mine.filter(w => theirs.has(w)).length / mine.length >= 0.75;
  }
  // One line per state, then only what those do not say already.
  function detailsHtml(it) {
    const d = it.details || {}, plain = t => String(t || '').toLowerCase().replace(/[.\s]+$/, '').trim();
    const states = it.choices || (hasOff(it) ? stateOrder(it) : ['on']).map(w => ({ word: hasOff(it) ? stateWord(it, w) : 'Result', text: d[w] || '',
      def: hasOff(it) && !!d.default && [plain(stateWord(it, w)), plain(d[w])].includes(plain(d.default)) }));
    const rows = [];
    if (d.does && !saysLittle(d.does, [it.name, it.notes].concat(states.map(x => x.text)))) rows.push(['What it does', esc(d.does)]);
    for (const x of states) if (x.text || x.def) rows.push([x.word, esc(x.text) + (x.def ? ' <span class="muted">(Windows default)</span>' : '')]);
    if (d.default && !states.some(x => x.def)) rows.push(['Windows default', esc(d.default)]);
    if (d.effects) rows.push(['Good to know', esc(d.effects)]);
    const items = it.items || [it], works = Array.from(new Set(items.map(i => ((i.details || {}).works || '').trim().replace(/\.$/, '')).filter(Boolean)));
    const facts = works.map(w => 'Works on ' + w).concat(NEEDS[it.requires || 'none'] || it.requires, items.some(i => needsAdmin(allOps(i))) ? 'Needs administrator rights' : 'No administrator rights needed');
    return '<dl class="details">' + rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('') + `</dl><p class="muted small">${facts.map(esc).join(' &middot; ')}</p>`;
  }
  const profileById = id => state.config.profiles.find(p => p.id === id);
  const itemById = id => state.config.items.find(i => i.id === id);

  // Toggles: item.ops is the state the item is for, item.offOps (optional) the reverse. In the code and the files they are
  // called on and off. What people read is the item's own words (item.labels), which say what Windows does: the item
  // "Fast Startup" turns it off, so its on state reads Off. Never show on or off without stateWord().
  const stateWord = (it, w) => (w === 'custom' ? 'Custom' : (it && it.labels && it.labels[w]) || (w === 'off' ? 'Off' : 'On'));
  const isLess = word => /^(off|hidden|not |none$|no |disabled|refused|blocked|windows default|power plan)/i.test(word);
  // The order people expect: On before Off, Shown before Hidden.
  const stateOrder = it => (isLess(stateWord(it, 'on')) && !isLess(stateWord(it, 'off')) ? ['off', 'on'] : ['on', 'off']);
  const hasOff = it => Array.isArray(it.offOps) && it.offOps.length > 0;
  const allOps = it => it.ops.concat(it.offOps || []);
  const opsFor = (it, which) => (which === 'off' ? it.offOps || [] : it.ops);
  function fmtData(kind, data) {
    switch (kind) {
      case 'DWord': {
        const n = Number(data);
        return `<span class="kind">DWORD</span> ${esc(n)} <span class="muted">(0x${(n >>> 0).toString(16)})</span>`;
      }
      case 'QWord': return `<span class="kind">QWORD</span> ${esc(data)}`;
      case 'MultiString': {
        const arr = Array.isArray(data) ? data : [data];
        return `<span class="kind">MULTI</span> ${arr.length ? arr.map(x => `<code>${esc(x)}</code>`).join(' ') : '<span class="muted">(empty)</span>'}`;
      }
      case 'Binary':
      case 'None': {
        const t = String(data || '');
        return `<span class="kind">${kind === 'None' ? 'NONE' : 'BINARY'}</span> <code>${esc(t.length > 72 ? t.slice(0, 72) + '...' : t)}</code>`;
      }
      case 'ExpandString': return `<span class="kind">EXPAND</span> <code>${esc(data)}</code>`;
      case 'String': return `<span class="kind">SZ</span> <code>${esc(data)}</code>`;
      default: return `<span class="kind">${esc(kind || '?')}</span> <code>${esc(data)}</code>`;
    }
  }

  function opsTableHtml(ops, st) {
    const showSt = !!(st && st.ops && st.ops.length);
    let h = `<table class="ops"><thead><tr><th>Action</th><th>Key</th><th>Value</th><th>Desired</th>${showSt ? '<th>On this PC</th>' : ''}</tr></thead><tbody>`;
    ops.forEach((o, i) => {
      if (isFolder(o)) {
        const s = showSt ? st.ops[i] : null;
        h += `<tr><td><span class="act folder">Redirect folder</span></td>
          <td class="path">${esc(folderLabel(o.folder))}</td>
          <td class="muted">User Shell Folders</td>
          <td><code>${esc(o.path)}</code>${s && s.current && s.current.target ? `<div class="muted small">on this PC: ${esc(s.current.target)}</div>` : ''}</td>
          ${showSt ? `<td>${opStatusHtml(s)}</td>` : ''}</tr>`;
        return;
      }
      if (isPath(o)) {
        const s = showSt ? st.ops[i] : null;
        h += `<tr><td><span class="act folder">${o.mode === 'remove' ? 'Remove from PATH' : 'Add to PATH'}</span></td>
          <td class="path">${esc(scopeLabel(o.scope))}</td>
          <td class="muted">${o.mode === 'remove' ? 'only if this app added it' : 'at the end'}</td>
          <td><code>${esc(o.dir)}</code>${s && s.current && s.current.target && s.current.target !== o.dir ? `<div class="muted small">on this PC: ${esc(s.current.target)}</div>` : ''}</td>
          ${showSt ? `<td>${opStatusHtml(s)}</td>` : ''}</tr>`;
        return;
      }
      if (isPower(o)) {
        h += `<tr><td><span class="act power">${esc(ACTIONS.power)}</span></td>
          <td class="path">${esc(powerName(o))}<div class="muted mono small">${esc(o.subgroup)} ${esc(o.setting)}</div></td>
          <td class="muted">active power plan</td>
          <td>${powerPair(o.ac, o.dc, o.units)}</td>
          ${showSt ? `<td>${opStatusHtml(st.ops[i])}</td>` : ''}</tr>`;
        return;
      }
      if (isHib(o)) {
        h += `<tr><td><span class="act power">${esc(ACTIONS.hibernate)}</span></td><td class="path">Runs <code>powercfg /hibernate ${o.on ? 'on' : 'off'}</code>${o.on && o.type === 'full' ? ' and makes the file full size' : ''}</td><td></td><td>${o.on ? 'On' : 'Off'}</td>${showSt ? `<td>${opStatusHtml(st.ops[i])}</td>` : ''}</tr>`;
        return;
      }
      if (isPlan(o)) {
        h += `<tr><td><span class="act power">Power plan</span></td><td class="path mono">${esc(o.scheme)}</td><td></td><td>Active</td>${showSt ? `<td>${opStatusHtml(st.ops[i])}</td>` : ''}</tr>`;
        return;
      }
      const isVal = o.action === 'set' || o.action === 'deleteValue';
      h += `<tr><td><span class="act ${esc(o.action)}">${esc(ACTIONS[o.action] || o.action)}</span></td>
        <td class="path">${esc(o.path)}</td>
        <td>${isVal ? esc(opName(o.name)) : ''}</td>
        <td>${o.action === 'set' ? fmtData(o.kind, o.data) : ''}</td>
        ${showSt ? `<td>${opStatusHtml(st.ops[i])}</td>` : ''}</tr>`;
    });
    return h + '</tbody></table>';
  }

  function opStatusHtml(s) {
    if (!s) return '';
    const cls = { match: 'ok', differs: 'warn', missing: '', error: 'bad' }[s.status] || '';
    const label = { match: 'Matches', differs: 'Differs', missing: 'Missing', error: 'Error' }[s.status] || s.status;
    let h = `<span class="st ${cls}">${esc(label)}</span>`;
    if (s.status !== 'match') {
      if (s.current && s.current.folder) h += `<div class="cur">now: <code>${esc(s.current.path)}</code>${s.status === 'error' ? `<br><span class="muted">${esc(s.message)}</span>` : ''}</div>`;
      else if (s.current && s.current.pathEntry) h += `<div class="cur">${esc(s.message)}</div>`;
      else if (s.current && s.current.plan) h += `<div class="cur">now: ${esc(s.current.name)}</div>`;
      else if (s.current && s.current.hibernate) h +=`<div class="cur">now: ${s.current.on ? 'On' : 'Off'}${s.message ? `<br><span class="muted">${esc(s.message)}</span>` : ''}</div>`;
      else if (s.current && s.current.power) h += `<div class="cur">now: ${powerPair(s.current.ac, s.current.dc, s.current.units)}<br><span class="muted">${esc(s.message)}</span></div>`;
      else if (s.current) h += `<div class="cur">now: ${fmtData(s.current.kind, s.current.data)}</div>`;
      else if (s.message) h += `<div class="cur">${esc(s.message)}</div>`;
    }
    return h;
  }

  const statusKey = st => (st && st.state ? st.state : st && st.status);

  // Neither state, and nothing is written on this PC at all: Windows uses its default.
  const isUnset = st => st.state === 'custom' && st.ops.concat(st.offOps || []).every(o => o.status === 'missing' || o.status === 'match') && !st.ops.concat(st.offOps || []).some(o => o.current);

  // Neither state, but something is stored: say what, as { word, why }. A state counts as partly there when this PC has a
  // stored value that belongs to it and not to the other one; a value that is just absent proves nothing.
  const UNREAD = 'Could not be read';
  function customState(it, st) {
    return otherState(stateOrder(it).map(w => ({ word: stateWord(it, w), ops: opsFor(it, w), res: (w === 'on' ? st.ops : st.offOps) || [] })), isFolderItem(it));
  }
  // sides: the states it could have, as { word, ops, res: what the scan found for each of the ops }.
  function otherState(sides, folder) {
    if (sides.some(x => x.res.some(o => o.status === 'error'))) return { word: UNREAD, why: 'Part of this setting could not be read on this PC.' };
    const sigs = sides.map(x => new Set(x.ops.map(o => JSON.stringify(o))));
    const hits = sides.filter((x, n) => x.ops.some((o, i) => { const r = x.res[i]; return r && r.status === 'match' && (r.current || o.action === 'createKey') && !sigs.some((y, m) => m !== n && y.has(JSON.stringify(o))); }));
    const words = sides.map(x => x.word), or = words.slice(0, -1).join(', ') + ' or ' + words[words.length - 1];
    if (hits.length > 1) return { word: 'Between ' + hits.map(x => x.word).join(' and '), why: `Some of its values on this PC are those for ${hits.map(x => x.word).join(', others those for ')}.` };
    if (!hits.length) return { word: folder ? 'Another folder' : 'Another value', why: `What this PC has is ${words.length === 2 ? `neither ${words[0]} nor ${words[1]}` : 'not ' + or}.` };
    const { word, ops, res } = hits[0], n = res.filter(r => r.status === 'match').length;
    const rest = ops.filter((o, i) => res[i] && res[i].status !== 'match').map(o => opName(o.name) === '(Default)' ? firstLine(o.path) : o.name);
    return { word: `Partly ${word} (${n} of ${ops.length} values)`, why: `This PC has ${n} of the ${ops.length} values for ${word}. Missing or different: ${rest.slice(0, 5).join(', ')}${rest.length > 5 ? ' and more' : ''}.` };
  }

  function statusPill(it, st) {
    if (!st) return '<span class="pill none">Not checked</span>';
    if (st.state && isUnset(st)) return `<span class="pill other" title="${esc('Not set on this PC, so Windows uses its default' + (it.details && it.details.default ? ': ' + it.details.default : '.'))}">Not set</span>`;
    if (st.state) {
      const custom = st.state === 'custom' ? customState(it, st) : null, word = custom ? custom.word : stateWord(it, st.state);
      // A tick only where one state is the one you asked for: a redirected folder, a folder in PATH.
      const done = st.state === 'on' && (isFolderItem(it) || isPathItem(it));
      const title = custom ? custom.why : `On this PC now: ${word}.`;
      return `<span class="pill ${st.state === 'custom' ? 'partial' : done ? 'applied' : 'other'}" title="${esc(title)}">${esc(word)}</span>`;
    }
    return `<span class="pill ${esc(st.status)}">${esc(STATUS[st.status] || st.status)}</span>`;
  }

  // The two states of an item that has a reverse. Clicking one applies it.
  function toggleHtml(it, st) {
    const cur = st && st.state;
    return `<span class="seg" role="group" aria-label="${esc(it.name)}">` +
      stateOrder(it).map(w => `<button class="${cur === w ? 'cur' : ''}" aria-pressed="${cur === w}" data-turn="${w}" data-id="${esc(it.id)}" title="${cur === w ? 'This is how this PC is set now' : `Set ${esc(it.name)} to ${esc(stateWord(it, w))} on this PC now`}">${esc(stateWord(it, w))}</button>`).join('') + '</span>';
  }

  function familyPill(row) {
    const now = familyNow(row);
    if (!now) return '<span class="pill none">Not checked</span>';
    const def = row.choices.find(c => c.def);
    const title = now.unset ? `Not set on this PC, so Windows uses its default${def ? ': ' + def.word : ''}.` : now.why || `On this PC now: ${now.word}.`;
    return `<span class="pill ${now.cur || now.unset ? 'other' : 'partial'}" title="${esc(title)}">${esc(now.word)}</span>`;
  }
  function familyToggle(row) {
    const now = familyNow(row);
    return `<span class="seg" role="group" aria-label="${esc(row.name)}">` + row.choices.map(c => {
      const on = !!now && now.cur === c, p = c.pairs[0];
      return `<button class="${on ? 'cur' : ''}" aria-pressed="${on}" data-turn="${p.to}" data-id="${esc(p.item.id)}" title="${on ? 'This is how this PC is set now' : `Set ${esc(row.name)} to ${esc(c.word)} on this PC now`}">${esc(c.word)}</button>`;
    }).join('') + '</span>';
  }

  function itemSig(it) {
    return Transfer.sig(it.ops);
  }

  function riskTags(ops) {
    const t = [];
    if (ops.some(o => o.action === 'deleteKey')) t.push('<span class="tag danger">deletes keys</span>');
    if (ops.some(o => /^HKLM\\SYSTEM\\/i.test(o.path || ''))) t.push('<span class="tag warn">HKLM\\SYSTEM</span>');
    return t.join(' ');
  }

  function requiresOptions(sel) {
    return Object.keys(REQUIRES).map(k => `<option value="${k}" ${k === sel ? 'selected' : ''}>${esc(REQUIRES[k])}</option>`).join('');
  }

  // ------------------------------------------------------------------ header / tabs
  function renderHeader() {
    const i = state.info;
    $('#machine').innerHTML =
      `<span title="The PC you are changing. ${esc(i.os)}"><span class="lb">PC</span>${esc(i.machine)}</span>` +
      (i.isAdmin ? '<span class="st ok" title="The app can change settings for the whole PC">Administrator</span>' : '<span class="st warn" title="Settings for the whole PC cannot be changed">Not elevated</span>') +
      `<span title="The Windows account the app runs as"><span class="lb">Running as</span>${esc(i.user)}</span>`;
    const w = [];
    if (!i.isAdmin) w.push('The server is not running as administrator, so changes under HKLM will fail. Restart with Start.cmd and approve the UAC prompt.');
    if (i.hkcuRedirected) w.push(`Running elevated as ${i.user}. HKCU settings are read and written for the signed-in user ${i.interactiveUser}.`);
    $('#warnings').innerHTML = w.map(x => `<div class="banner warn">${esc(x)}</div>`).join('');
    renderFooter();
  }

  function renderFooter() {
    const i = state.info;
    $('#footerInfo').innerHTML =
      `<button class="link" id="btnCheckUpdate" title="Check for updates">Workstation Configurator ${esc(versionLabel())}</button>` +
      `<span class="sep">|</span>Library: ${esc(i.configDir)}\\config.json<span class="sep">|</span>Undo data and logs for this PC: machines\\${esc(i.stateName || i.machineId)}<span class="sep">|</span>${esc(i.os)}`;
    $('#btnCheckUpdate').addEventListener('click', () => checkForUpdate(true));
  }

  // ------------------------------------------------------------------ settings: updates, appearance (theme.js, palettes.css)
  function openSettings() {
    const auto = $('#updAuto');
    $('#setVersion').textContent = `You have ${versionLabel()}.`;
    auto.disabled = true;
    api('GET', '/api/update/settings').then(s => { auto.checked = s.auto; auto.disabled = false; }, e => toast(e.message, 'error'));
    const cap = s => s[0].toUpperCase() + s.slice(1);
    const radio = (name, value, on) => `<input type="radio" name="${name}" value="${value}" ${on ? 'checked' : ''}>`;
    const modes = ['system', 'light', 'dark'].map(m => `<label>${radio('theme', m, prefs.get('theme', 'system') === m)}${cap(m)}</label>`).join('');
    // Each palette drawn small, in its own colours.
    const pals = mode => `<h3>${cap(mode)} palette</h3><div class="pals" role="radiogroup" aria-label="Palette when ${mode}">` + PALETTES[mode].map(p =>
      `<label><span class="pv" data-${mode}="${p}" aria-hidden="true"><span><span>Library</span><span class="on">Folders</span><span>PATH</span></span>` +
      '<span class="box"><span>Dark mode</span><span class="ok">\u2713 On</span><span class="sub">Taskbar</span><span class="go">Apply</span></span></span>' +
      `<span class="name">${radio(mode + 'Palette', p, p === paletteOf(mode))}${cap(p)}</span></label>`).join('') + '</div>';
    $('#lookBody').innerHTML = `<div class="modes" role="radiogroup" aria-label="Light or dark">${modes}</div> <span class="muted small">System follows Windows.</span>${pals('light')}${pals('dark')}`;
    $$('#lookBody input').forEach(x => x.addEventListener('change', () => { prefs.set(x.name, x.value); applyTheme(); }));
    $('#settingsDlg').showModal();
  }

  async function setAutoCheck(e) {
    const on = e.target.checked;
    try { await api('POST', '/api/update/settings', { auto: on }); } catch (x) { e.target.checked = !on; toast(x.message, 'error'); return; }
    if (on) checkForUpdate(false);
  }

  // ------------------------------------------------------------------ updates
  // Every commit on main that changes app\ is a release; its commit message is the "What's new" text.
  function versionLabel() {
    const v = state.info.version;
    if (!v || !v.commit) return state.info.devCheckout ? '(development copy)' : '(version unknown)';
    const d = v.date ? new Date(v.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
    return `version ${v.build || v.commit.slice(0, 7)}${d ? ` (${d})` : ''}`;
  }

  // Header button: green = up to date, amber = an update can be installed, plain = not known (checks off, offline, not
  // checked yet, or a git checkout, which has no version to compare).
  const upd = { known: '', checking: false };
  function showUpdateState() {
    const b = $('#btnUpdate');
    b.textContent = upd.checking ? 'Checking...' : { ok: 'Up to date', new: 'Update available' }[upd.known] || 'Check for updates';
    b.className = 'ghost small' + (upd.checking || !upd.known ? '' : ' upd-' + upd.known);
    b.title = `You have ${versionLabel()}. ` + (upd.known === 'new' ? "Click to see what's new" : 'Click to check for updates');
  }

  async function checkForUpdate(manual) {
    if (manual && upd.checking) return;
    let u;
    if (manual) { upd.checking = true; showUpdateState(); }
    try {
      u = await api('GET', '/api/update/check?mode=' + (manual ? 'manual' : 'auto'));
      upd.known = u.available ? 'new' : u.latest && !u.newer ? 'ok' : '';
    } catch (e) {
      if (upd.known === 'ok') upd.known = '';
      if (manual) toast('Could not check for updates: ' + e.message, 'error');
      return;
    } finally {
      if (manual) upd.checking = false;
      showUpdateState();
    }
    const old = $('#updateBanner');
    if (old) old.remove();
    if (u.available && (manual || !u.skipped)) {
      const n = u.changes.length;
      $('#warnings').insertAdjacentHTML('beforeend',
        `<div class="banner warn" id="updateBanner">An update to Workstation Configurator is available${u.unknownBase ? '' : ` (${n} change${n === 1 ? '' : 's'})`}.` +
        `<span class="spacer"></span><button class="link" id="updSkip">Skip this one</button><button class="link" id="updSee">See what's new</button></div>`);
      $('#updSkip').addEventListener('click', async () => {
        $('#updateBanner').remove();
        try { await api('POST', '/api/update/settings', { skip: u.latest.sha }); } catch (e) { /* not important */ }
      });
      $('#updSee').addEventListener('click', () => updateDialog(u));
    }
    if (!manual) return;
    if (u.newer) updateDialog(u);
    else if (!u.latest) toast(u.message || 'No releases were found on GitHub.', 'error');
  }

  // What's new, for a release newer than this copy.
  async function updateDialog(u) {
    const fmtDate = d => (d ? new Date(d).toLocaleDateString() : '');
    let ok = null;
    const list = u.changes.map(c => {
      const lines = String(c.msg || '').split('\n');
      const rest = lines.slice(1).join('\n').replace(/^\s*Co-Authored-By:.*$/gim, '').trim();
      return `<li><b>${esc(lines[0])}</b> <span class="muted small">${esc(fmtDate(c.date))}</span>${rest ? `<div class="muted small prewrap">${esc(rest)}</div>` : ''}</li>`;
    }).join('');
    let html = `<p class="muted">You have ${esc(versionLabel())}.</p>
      <h3>${u.unknownBase ? 'Recent changes' : "What's new"}</h3><ul class="changes">${list}</ul>`;
    if (!u.available) {
      html += `<div class="banner warn">${esc(u.message || 'This copy cannot be updated from here.')}</div>`;
    } else {
      html += '<p class="hint">Only the app files are replaced. Your library, profiles, undo data and logs are not touched. A copy of the current version is saved in the <code>backups</code> folder first, and the app restarts when the update is installed.</p>';
      ok = 'Update now';
    }
    const go = await confirmDialog('Update Workstation Configurator', html, ok || 'Close', false, !ok);
    if (go && ok) installUpdate(u.latest.sha);
  }

  async function installUpdate(sha) {
    $('#busyText').textContent = 'Downloading and installing the update...';
    $('#busy').hidden = false;
    let r;
    try { r = await api('POST', '/api/update/apply', { sha }); }
    catch (e) { $('#busy').hidden = true; toast('Update failed: ' + e.message, 'error'); return; }
    await restartServer((r && r.message ? r.message + ' ' : '') + 'Restarting with the new version...');
  }

  function showTab(name) {
    $$('.tabs button[data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
    $$('.tab').forEach(s => s.classList.toggle('active', s.id === 'tab-' + name));
    if (name === 'library') renderLibrary();
    if (name === 'profiles') {
      renderProfiles();
      loadBackups();
      // The library may have changed since the file was opened.
      if (state.transfer) { state.transfer.cmp = Transfer.compare(state.config, state.transfer.file.config); renderTransfer(); }
    }
    if (name === 'logs') loadLogs();
    // Folders, PATH and Power show the last scan; opening them does not read the PC again.
    if (name === 'folders') renderFolders();
    if (name === 'path') renderPath();
    if (name === 'power') renderPowerTab();
    if (name === 'browser') renderBrowserTab();
  }

  // The small tabs inside one tab (Add settings, Profiles).
  function showSub(name) {
    const tab = $('#sub-' + name).closest('.tab');
    $$('.subtabs button', tab).forEach(b => b.classList.toggle('active', b.dataset.sub === name));
    $$('.subtab', tab).forEach(s => s.classList.toggle('active', s.id === 'sub-' + name));
  }

  // ------------------------------------------------------------------ library
  function visibleItems() {
    let items = libItems();
    if (state.category) items = items.filter(i => (i.category || 'Uncategorized') === state.category);
    const q = state.search.trim().toLowerCase();
    if (q) {
      items = items.filter(x => (x.items || [x]).some(i => [x.name, x.notes, i.name, i.category, i.notes].concat(Object.values(i.details || {}), (i.ops || []).map(o => isPath(o) ? scopeLabel(o.scope) + ' ' + o.dir : isFolder(o) ? folderLabel(o.folder) + ' ' + o.path : isHib(o) ? 'powercfg' : isPower(o) ? powerName(o) + ' ' + o.subgroup + ' ' + o.setting : o.path + ' ' + (o.name || ''))).join(' ').toLowerCase().includes(q)));
    }
    return items;
  }

  function renderLibrary() {
    const cats = categories();
    if (state.category && !cats.includes(state.category)) state.category = '';
    $('#libCategory').innerHTML = '<option value="">All categories</option>' + cats.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    $('#libCategory').value = state.category;
    $('#categoryList').innerHTML = cats.map(c => `<option value="${esc(c)}">`).join('');

    const items = visibleItems();
    const list = $('#libList');
    if (!libItems().length) {
      list.innerHTML = `<div class="empty">Your library is empty.<br>Use <b>Add settings</b> to import .reg files, read keys from this PC, or watch for changes.</div>`;
    } else if (!items.length) {
      list.innerHTML = '<div class="empty">No items match the current filters.</div>';
    } else {
      const groups = new Map();
      for (const it of items) {
        const c = it.category || 'Uncategorized';
        if (!groups.has(c)) groups.set(c, []);
        groups.get(c).push(it);
      }
      let html = '';
      for (const c of Array.from(groups.keys()).sort(compareCategories)) {
        const g = groups.get(c).sort(compareRows);
        html += `<table class="items"><colgroup><col class="c-name"><col class="c-req"><col class="c-st"><col class="c-act"></colgroup><thead><tr><th>${esc(c)}<span class="count">${g.length}</span></th>${LIB_HEADS}</tr></thead><tbody>`;
        for (const it of g) html += itemRowHtml(it);
        html += '</tbody></table>';
      }
      list.innerHTML = html;
    }
    updateSummary();
  }

  // The row of a setting whose choices are several items (familyRows).
  function familyRowHtml(row) {
    const open = state.expanded.has(row.id);
    let detail = '';
    if (open) {
      detail = detailsHtml(row);
      if (row.items.some(i => state.undoIds.has(i.id))) detail += undoLine(row.id);
      detail += '<details class="regvals"><summary>Exact registry values</summary>' + row.choices.map(c => {
        const p = c.pairs[0], st = state.status[p.item.id], res = st && (p.to === 'on' ? st.ops : st.offOps);
        const own = c.pairs.length === 1 ? ` <button class="small" data-edit="${esc(p.item.id)}" title="Edit the item of your library behind this choice">Edit</button>` : '';
        return `<h4 class="opshead">${esc(c.word)}${own}</h4>` + opsTableHtml(c.ops, res ? { ops: res } : null);
      }).join('') + `<p class="muted small">Your library keeps this row as ${row.items.length} items, one for each choice besides ${esc((row.choices.find(c => c.pairs.length > 1) || row.choices[0]).word)}. An item you edit to set something else gets a row of its own.</p></details>`;
    }
    return `<tr class="item" data-id="${esc(row.id)}">
      <td class="name"><button class="link" data-toggle="${esc(row.id)}">${open ? '&#9662;' : '&#9656;'} ${esc(row.name)}</button><div class="notes">${esc(row.notes)}</div></td>
      <td class="meta">${row.requires !== 'none' ? `<span class="tag">${esc(REQUIRES[row.requires] || row.requires)}</span>` : ''}</td>
      <td>${familyPill(row)}</td>
      <td class="actions wrap">${familyToggle(row)} <button class="small" data-editrow="${esc(row.id)}" title="Show the choices and their values, each with its own Edit">Edit</button><button class="small ghost danger" data-del="${esc(row.id)}">Delete</button></td>
    </tr>` + (open ? `<tr class="detail"><td colspan="4">${detail}</td></tr>` : '');
  }
  const undoButton = id => `<button class="small undo" data-undo="${esc(id)}" title="Put back what this PC had before the app first changed it">Undo</button>`;
  const undoLine = id => `<p class="muted small">${undoButton(id)} puts back what this PC had before the app first changed it.</p>`;

  function itemRowHtml(it) {
    if (it.choices) return familyRowHtml(it);
    const st = state.status[it.id];
    const open = state.expanded.has(it.id);
    const off = hasOff(it);
    // Two states: the other one is the way back, so Undo is only in the details, for a PC that had neither.
    const undo = state.undoIds.has(it.id) ? undoButton(it.id) : '';
    let detail = '';
    if (open) {
      detail = it.notes && it.notes.includes('\n') ? `<div class="notes" style="white-space:pre-wrap;margin-bottom:6px">${esc(it.notes)}</div>` : '';
      detail += detailsHtml(it);
      if (off && undo) detail += undoLine(it.id);
      detail += `<details class="regvals"><summary>${it.ops.every(o => isFolder(o) || isPath(o)) ? 'Exact change' : it.ops.every(isHib) ? 'Exact change' : it.ops.every(isPower) ? 'Exact power settings' : 'Exact registry values'}</summary>`;
      if (off) {
        detail += stateOrder(it).map(w => `<h4 class="opshead">${esc(stateWord(it, w))}</h4>` + (w === 'on' ? opsTableHtml(it.ops, st) : opsTableHtml(it.offOps, st && st.offOps ? { ops: st.offOps } : null))).join('');
      } else {
        detail += opsTableHtml(it.ops, st) + '<p class="muted small">There is no way back other than Undo. Use Edit to add a reverse.</p>';
      }
      detail += '</details>';
    }
    return `<tr class="item" data-id="${esc(it.id)}">
      <td class="name"><button class="link" data-toggle="${esc(it.id)}">${open ? '&#9662;' : '&#9656;'} ${esc(it.name)}</button>${it.notes ? `<div class="notes">${esc(firstLine(it.notes))}</div>` : ''}</td>
      <td class="meta">${it.requires && it.requires !== 'none' ? `<span class="tag">${esc(REQUIRES[it.requires] || it.requires)}</span>` : ''} ${riskTags(allOps(it))}</td>
      <td>${statusPill(it, st)}</td>
      <td class="actions">${off ? toggleHtml(it, st)
        : `${undo}<button class="small" data-turn="on" data-id="${esc(it.id)}" ${st && st.status === 'applied' ? 'disabled title="This PC already has it"' : `title="Set ${esc(it.name)} on this PC now"`}>Apply</button>`}<button class="small" data-edit="${esc(it.id)}">Edit</button><button class="small ghost danger" data-del="${esc(it.id)}">Delete</button></td>
    </tr>` + (open ? `<tr class="detail"><td colspan="4">${detail}</td></tr>` : '');
  }

  function updateSummary() {
    const vis = visibleItems(), all = libItems().length;
    $('#libSummary').textContent = `${vis.length}${vis.length < all ? ' of ' + all : ''} item${all === 1 ? '' : 's'} shown` + (state.checking ? ' - checking this PC...' : '');
  }

  function saveFile(name, data) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  async function restartExplorer() {
    if (!(await confirmDialog('Restart Explorer', '<p>Restart Windows Explorer now? The taskbar and desktop will disappear for a few seconds and open File Explorer windows will close.</p>', 'Restart'))) return;
    const x = await busy('Restarting Explorer...', () => api('POST', '/api/explorer/restart'));
    if (x) toast(x.restarted ? 'Explorer restarted.' : x.message, x.restarted ? '' : 'error');
  }

  async function refreshUndo() {
    try {
      const u = await api('GET', '/api/undo');
      state.undoIds = new Set(u.itemIds || []);
    } catch (e) { /* shown elsewhere */ }
    renderLibrary();
  }

  async function checkStatus(items) {
    if (!items.length) return;
    const r = await api('POST', '/api/status', { items });
    for (const s of r.results || []) state.status[s.id] = s;
    renderLibrary();
  }

  // ------------------------------------------------------------------ scan: one reading of this PC for every tab
  // Runs when the app opens, when you click Scan this PC, and after every Apply or Undo; never by itself otherwise,
  // so "Scanned 10:42" says exactly how old what every tab shows is.
  const SCAN_OLD_MS = 15 * 60 * 1000;
  async function scanPc(manual) {
    if (state.scanning) return state.scanning;
    let keep = null, keepBr = null;
    if (manual) {
      const ch = state.pw ? pwChanged(state.pw.base, state.pw.form) : new Set();
      const brCh = brEdited();
      const n = (ch.size ? pwPlanOps().changed.size || ch.size : 0) + brCh.length;   // the rows the tables mark
      if (n) {
        const a = await keepDialog(n);
        if (!a) return;
        const copy = (form, keys) => { const o = {}; for (const k of keys) o[k] = JSON.parse(JSON.stringify(form[k])); return o; };
        if (a === 'keep') { if (ch.size) keep = copy(state.pw.form, ch); if (brCh.length) keepBr = copy(state.br.form, brCh); }
        else { if (state.pw) state.pw.setupId = ''; if (state.br) state.br.setupId = ''; }
      }
    }
    const run = (async () => {
      state.checking = true;
      renderScanStamp(); updateSummary();
      const errs = [];
      const part = (what, p) => p.catch(e => { errs.push(`${what}: ${e.message}`); });
      await Promise.all([
        state.config.items.length ? part('Library', checkStatus(state.config.items)) : null,
        part('Folders', api('GET', '/api/folders').then(x => { state.folders = x; })),
        part('PATH', api('GET', '/api/path').then(x => { state.path = x; })),
        part('Power', loadPowerTab(keep)),
        part('Browser', loadBrowserTab(keepBr))
      ]);
      state.checking = false;
      state.scannedAt = new Date();
      state.scanErrors = errs;
      renderScanStamp(); updateSummary();
      renderLibrary(); renderFolders(); renderPath(); renderPowerTab(); renderBrowserTab(); renderProfile();
      if (errs.length) toast('Part of the scan did not work:\n' + errs.join('\n'), 'error');
      else if (manual) toast('Scanned this PC.');
    })();
    state.scanning = run;
    try { await run; } finally { state.scanning = null; }
  }

  function renderScanStamp() {
    const el = $('#scanStamp');
    $('#btnScan').disabled = !!state.checking;
    el.className = 'scanstamp';
    if (state.checking) { el.textContent = 'Scanning this PC...'; return; }
    if (!state.scannedAt) { el.textContent = ''; return; }
    const at = state.scannedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const old = Date.now() - state.scannedAt.getTime() > SCAN_OLD_MS;
    const partly = state.scanErrors && state.scanErrors.length;
    el.textContent = `Scanned ${at}` + (partly ? ', partly' : old ? ' \u00b7 may be out of date' : '');
    if (partly || old) el.className = 'scanstamp st warn';
    el.title = partly ? state.scanErrors.join('\n') : 'Every tab shows this PC as it was then. Changes made outside the app show after the next scan.';
  }

  // Unapplied changes on the Power tab when you scan: 'keep', 'discard', or null (do not scan).
  function keepDialog(n) {
    return new Promise(resolve => {
      const d = $('#confirmDlg'), ok = $('#cfOk'), no = $('#cfCancel');
      $('#cfTitle').textContent = 'Scan this PC';
      $('#cfBody').innerHTML = `<p>${plural(n, 'row')} on the Power or Browser tab ${n === 1 ? 'has a change' : 'have changes'} you have not applied. Keep ${n === 1 ? 'it' : 'them'}?</p>
        <p class="muted">Keep: the scan updates the other rows, and yours stay marked for Apply. Discard: every row shows what this PC has.</p>`;
      no.hidden = false;
      ok.textContent = 'Keep my changes'; ok.className = 'primary';
      no.textContent = 'Discard them';
      const done = v => { d.close(); ok.onclick = null; no.onclick = null; d.oncancel = null; no.textContent = 'Cancel'; resolve(v); };
      ok.onclick = () => done('keep');
      no.onclick = () => done('discard');
      d.oncancel = () => done(null);
      d.showModal();
    });
  }

  // Asks first when there is something to decide or lose: a folder's files, whole registry keys.
  async function runApply(jobs) {
    let ask = false;
    const opsOf = j => opsFor(j.item, j.to);
    const nOps = jobs.reduce((n, j) => n + opsOf(j).length, 0);
    const hklm = jobs.filter(j => opsOf(j).some(isMachineWide)).length;
    const power = jobs.filter(j => opsOf(j).some(isPower)).length;
    const dels = jobs.filter(j => opsOf(j).some(o => o.action === 'deleteKey'));
    const nameOf = j => esc(shownName(j.item)) + (hasOff(j.item) ? `: <b>${esc(stateWord(j.item, j.to))}</b>` : '');
    // Folders: always ask what to do with the files already in the old location.
    const folderJobs = jobs.filter(j => opsOf(j).some(isFolder));
    let plans = [];
    let policy = null;
    if (folderJobs.length) {
      const pr = await busy('Looking at the folders on this PC...', () => api('POST', '/api/folders/plan', { items: folderJobs.map(j => Object.assign({}, j.item, { applyState: j.to })) }));
      if (!pr) return;
      plans = pr.plans || [];
      policy = pr.policy;
      ask = true;
    }
    if (ask || dels.length) {
      let body = `<p>Apply <b>${jobs.length}</b> item${jobs.length === 1 ? '' : 's'} (${nOps} operation${nOps === 1 ? '' : 's'}) to <b>${esc(state.info.machine)}</b>?</p>
        <ul>${jobs.slice(0, 12).map(j => `<li>${nameOf(j)}</li>`).join('')}${jobs.length > 12 ? `<li>...and ${jobs.length - 12} more</li>` : ''}</ul>
        <p class="muted">The current values are saved first, so each item can be undone on this PC.</p>`;
      if (hklm) body += `<p class="muted">${hklm} item${hklm === 1 ? '' : 's'} change machine-wide settings.</p>`;
      if (power) body += `<p class="muted">${power} item${power === 1 ? '' : 's'} change settings in the power plan that is active now.</p>`;
      if (dels.length) body += `<div class="banner bad">${dels.length} item${dels.length === 1 ? '' : 's'} delete whole registry keys: ${dels.map(j => esc(j.item.name)).join(', ')}. A backup .reg is exported first.</div>`;
      if (plans.length) body += folderPlansHtml(plans, policy);
      if (!(await confirmDialog('Apply settings', body, 'Apply'))) return;
    }
    const fileAction = {};
    $$('#cfBody [data-fileact]').forEach(s => { fileAction[s.dataset.fileact] = s.value; });
    const items = jobs.map(j => Object.assign({}, j.item, { applyState: j.to }, fileAction[j.item.id] ? { fileAction: fileAction[j.item.id] } : {}));
    const r = await busy('Applying settings...', () => api('POST', '/api/apply', { items }));
    if (!r) return;
    const failed = [];
    for (const res of r.results) {
      if (res.status) keepStatus(res.id, res.status);
      if (!res.ok) failed.push({ item: itemById(res.id), errors: res.errors });
    }
    await refreshUndo();
    showApplyBanner(r, failed, items.length);
    scanPc(false);
    if ($('#tab-path').classList.contains('active')) {
      if (failed.length) toast(failed.map(f => f.errors.join('; ')).join('\n'), 'error');
      else toast(jobs[0].to === 'off' ? 'Removed from PATH. Windows that are already open keep the old PATH.' : 'Added to PATH. Open a new command prompt or terminal window to use it.');
    }
    if ($('#tab-folders').classList.contains('active')) {
      // The result banner lives on the Library tab, so say it here too.
      if (failed.length) toast(failed.map(f => `${f.item ? f.item.name : '?'}: ${f.errors.join('; ')}`).join('\n'), 'error');
      else toast(`Done. ${r.requires === 'signout' ? 'Sign out and back in so every app uses the new location.' : ''} Details are in the log.`);
    }
  }

  // The part of the Apply dialog that asks, per folder, what to do with the files in the old location.
  function folderPlansHtml(plans, policy) {
    let h = '<h3 class="fphead">Folders</h3>';
    if (policy) h += `<div class="banner warn">${esc(policy)}</div>`;
    for (const p of plans) {
      h += `<div class="fplan"><div><b>${esc(p.label)}</b></div>`;
      if (p.error) { h += `<div class="banner bad">${esc(p.error)}</div></div>`; continue; }
      h += `<div class="mono small">${esc(p.current)}<br>&rarr; ${esc(p.target)}</div>`;
      if (p.same) { h += '<div class="muted">Already points there. Nothing to move.</div></div>'; continue; }
      const old = p.old || {};
      const blocked = (p.warnings || []).some(w => /inside the other/.test(w));
      if (!old.exists) h += '<div class="muted">The old folder does not exist, so there are no files to move.</div>';
      else if (!old.files) h += '<div class="muted">The old folder has no files.</div>';
      else {
        h += `<div>The old folder has <b>${old.capped ? 'more than ' : ''}${esc(old.files)} file${old.files === 1 ? '' : 's'}</b> (${esc(fmtBytes(old.bytes))}).</div>`;
        h += `<label class="inline">Files <select data-fileact="${esc(p.id)}" ${blocked ? 'disabled' : ''}>
          <option value="move" ${blocked ? '' : 'selected'}>Move them to the new folder</option>
          <option value="copy">Copy them (the old folder keeps a copy)</option>
          <option value="leave" ${blocked ? 'selected' : ''}>Leave them where they are</option></select></label>`;
      }
      if (p.warnings && p.warnings.length) h += `<ul class="warnlist">${p.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul>`;
      h += '</div>';
    }
    h += '<p class="muted small">Files are never overwritten: a file whose name already exists in the new folder stays in the old one. Undo puts the location back but does not move files back; to bring them back, turn the folder Off and choose Move.</p>';
    return h;
  }

  // The two-state switch on a Library row: apply one state of one item, asking only if it deletes keys.
  async function turnItem(id, to) {
    const it = itemById(id);
    if (it) await runApply([{ item: it, to }]);
  }

  function showApplyBanner(r, failed, total) {
    const b = $('#applyBanner');
    const ok = total - failed.length;
    let h = '';
    if (failed.length) {
      h += `<div class="banner bad"><div><b>${failed.length} of ${total} item${total === 1 ? '' : 's'} had errors.</b><ul>` +
        failed.map(f => `<li>${esc(f.item ? shownName(f.item) : '?')}: ${f.errors.map(esc).join('; ')}</li>`).join('') + '</ul></div></div>';
    }
    if (ok) {
      let next = '';
      if (r.requires === 'explorer') next = 'Explorer needs to restart for some changes to show. <button class="small" data-explorer>Restart Explorer now</button>';
      else if (r.requires === 'signout') next = 'Sign out and back in for some changes to take effect.';
      else if (r.requires === 'reboot') next = 'Restart the PC for some changes to take effect.';
      h += `<div class="banner ok">Applied ${ok} item${ok === 1 ? '' : 's'}. ${next} <span class="spacer"></span><button class="link" data-log="${esc(r.log)}">view log</button><button class="link" id="closeBanner">dismiss</button></div>`;
    }
    b.innerHTML = h;
    const cb = $('#closeBanner');
    if (cb) cb.onclick = () => { b.innerHTML = ''; };
    $$('[data-log]', b).forEach(x => { x.onclick = () => { showTab('logs'); openLog(x.dataset.log); }; });
  }

  async function undoItem(it) {
    // The server lists the ids with the oldest saved value last, so of items that share a value the original one is what stays.
    const row = it && rowOf(it.id), ids = !it ? [] : row ? row.items.map(i => i.id) : [it.id];
    const items = Array.from(state.undoIds).filter(x => ids.includes(x)).map(itemById);
    if (!items.length) return;
    const name = row ? row.name : it.name;
    const body = `<p>Put <b>${esc(name)}</b> on <b>${esc(state.info.machine)}</b> back to what it was before this app first changed it?</p>` +
      (items.some(isFolderItem) ? '<p class="muted">Undo only changes where Windows points. Files that were moved stay in the new folder; to bring them back, turn the folder Off and choose Move.</p>' : '');
    if (!(await confirmDialog('Undo', body, 'Undo'))) return;
    const r = await busy('Restoring previous values...', () => api('POST', '/api/undo', { ids: items.map(i => i.id), items }));
    if (!r) return;
    const bad = r.results.filter(x => !x.ok);
    for (const x of r.results) if (x.status) keepStatus(x.id, x.status);
    await refreshUndo();
    scanPc(false);
    if (bad.length) toast('Some values could not be restored:\n' + bad.map(x => x.errors.join('; ')).join('\n'), 'error');
    else toast(`Put back "${name}".`);
  }

  async function deleteItem(id) {
    const it = itemById(id);
    if (!it) return;
    const row = rowOf(id), ids = row ? row.items.map(i => i.id) : [id];
    const inProfiles = state.config.profiles.filter(p => p.items.some(x => ids.includes(x))).map(p => p.name);
    const body = `<p>Delete <b>${esc(row ? row.name : it.name)}</b> from the library?${row ? ' All its choices go.' : ''}</p>` +
      (inProfiles.length ? `<p class="muted">It is also removed from: ${inProfiles.map(esc).join(', ')}.</p>` : '') +
      (isPathItem(it) && state.undoIds.has(id) ? '<p class="muted">Its folder stays in PATH on this PC. To take it out, turn the item Off first, or use Remove on the PATH tab.</p>' : '') +
      (isFolderItem(it) ? '<p class="muted">The folder stays where it is on this PC. To put it back in the user profile, turn it Off first.</p>' : '') +
      '<p class="muted">This does not change the registry on this PC. Undo data already saved on this PC is kept.</p>';
    if (!(await confirmDialog('Delete item', body, 'Delete', true))) return;
    state.config.items = state.config.items.filter(i => !ids.includes(i.id));
    for (const p of state.config.profiles) { p.items = p.items.filter(x => !ids.includes(x)); p.off = p.off.filter(x => !ids.includes(x)); }
    for (const x of ids) delete state.status[x];
    await saveConfig();
    renderLibrary();
    if ($('#tab-folders').classList.contains('active')) renderFolders();
    if ($('#tab-path').classList.contains('active')) renderPath();
  }

  // ------------------------------------------------------------------ item editor
  let editing = null;

  function openEditor(item, isNew) {
    editing = { item: JSON.parse(JSON.stringify(item)), isNew };
    $('#edTitle').textContent = isNew ? 'New item' : 'Edit item';
    $('#edName').value = item.name || '';
    $('#edCategory').value = item.category || '';
    $('#edRequires').innerHTML = requiresOptions(item.requires || 'none');
    $('#edNotes').value = item.notes || '';
    $('#edOnWord').value = (item.labels && item.labels.on) || '';
    $('#edOffWord').value = (item.labels && item.labels.off) || '';
    $('#edDetails').innerHTML = DETAIL_FIELDS.map(([k, label]) => `<label>${esc(label)}<textarea data-detail="${k}" rows="2">${esc((item.details || {})[k] || '')}</textarea></label>`).join('');
    $('#edError').textContent = '';
    renderOpRows(editing.item.ops, 'edOps');
    renderOpRows(editing.item.offOps || [], 'edOffOps');
    $('#editor').showModal();
    $('#edName').focus();
  }

  function dataToInput(kind, data) {
    if (kind === 'MultiString') return (Array.isArray(data) ? data : [data]).join('\n');
    if (data == null) return '';
    return String(data);
  }

  function renderOpRows(ops, box) {
    box = box || 'edOps';
    if (!ops.length && box === 'edOffOps') { $('#' + box).innerHTML = '<p class="muted small">No reverse.</p>'; return; }
    let h = '<div class="oprow head"><div>Action</div><div>Key path</div><div>Value name</div><div>Type</div><div>Data</div><div></div></div>';
    ops.forEach((o, i) => {
      const actSel = `<select data-f="action">${Object.keys(ACTIONS).map(a => `<option value="${a}" ${a === o.action ? 'selected' : ''}>${ACTIONS[a]}</option>`).join('')}</select>`;
      if (isPower(o)) {
        h += `<div class="oprow" data-i="${i}">${actSel}
          <div class="powerrow">
            <input data-f="setting" class="mono" value="${esc([o.subgroup, o.setting].filter(Boolean).join(' '))}" placeholder="group and setting GUIDs or aliases, e.g. SUB_SLEEP UNATTENDSLEEP" title="${esc(powerName(o))}">
            <label class="inline">AC <input data-f="ac" class="mono" value="${esc(hasVal(o.ac) ? o.ac : '')}" placeholder="unchanged"></label>
            <label class="inline">DC <input data-f="dc" class="mono" value="${esc(hasVal(o.dc) ? o.dc : '')}" placeholder="unchanged"></label>
            <input type="hidden" data-f="label" value="${esc(o.label || '')}"><input type="hidden" data-f="units" value="${esc(o.units || '')}">
          </div>
          <button class="x" data-rm="${i}" title="Remove">&times;</button>
        </div>`;
        return;
      }
      if (isHib(o)) {
        h += `<div class="oprow" data-i="${i}">${actSel}<div class="powerrow"><select data-f="hib" aria-label="Hibernation"><option value="on">On</option><option value="off" ${o.on === false ? 'selected' : ''}>Off</option></select></div>
          <button class="x" data-rm="${i}" title="Remove">&times;</button></div>`;
        return;
      }
      const isVal = o.action === 'set' || o.action === 'deleteValue';
      const isSet = o.action === 'set';
      const kind = o.kind || 'String';
      const dataField = kind === 'MultiString'
        ? `<textarea data-f="data" rows="3" class="mono" placeholder="one string per line">${esc(dataToInput(kind, o.data))}</textarea>`
        : `<input data-f="data" class="mono" value="${esc(dataToInput(kind, o.data))}" placeholder="${kind === 'DWord' || kind === 'QWord' ? 'decimal or 0x hex' : kind === 'Binary' || kind === 'None' ? 'hex bytes, e.g. 01,00,ff' : ''}">`;
      h += `<div class="oprow" data-i="${i}">
        ${actSel}
        <input data-f="path" class="mono" value="${esc(o.path || '')}" placeholder="HKCU\\Software\\...">
        <input data-f="name" class="mono" value="${esc(o.name || '')}" placeholder="(Default)" ${isVal ? '' : 'disabled'}>
        <select data-f="kind" ${isSet ? '' : 'disabled'}>${KINDS.map(k => `<option ${k === kind ? 'selected' : ''}>${k}</option>`).join('')}</select>
        ${isSet ? dataField : '<span></span>'}
        <button class="x" data-rm="${i}" title="Remove">&times;</button>
      </div>`;
    });
    $('#' + box).innerHTML = h;
  }

  // Read raw rows back from the editor (strings, not yet validated).
  function collectRows(box) {
    return $$('#' + (box || 'edOps') + ' .oprow[data-i]').map(row => {
      const f = n => { const el = $(`[data-f="${n}"]`, row); return el ? el.value : ''; };
      if (f('action') === 'power') {
        const parts = f('setting').trim().split(/[\s\\]+/).filter(Boolean);
        const o = { action: 'power', subgroup: parts.length > 1 ? parts[parts.length - 2] : '', setting: parts.length ? parts[parts.length - 1] : '', ac: f('ac'), dc: f('dc') };
        if (f('label')) o.label = f('label');
        if (f('units')) o.units = f('units');
        return o;
      }
      if (f('action') === 'hibernate') return { action: 'hibernate', on: f('hib') !== 'off' };
      const o = { action: f('action'), path: f('path'), name: f('name'), kind: f('kind') };
      const d = $('[data-f="data"]', row);
      if (d) o.data = o.kind === 'MultiString' ? d.value.split(/\r?\n/) : d.value;
      return o;
    });
  }

  const POWER_ID = /^(\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?|[A-Z][A-Z0-9_]*)$/i;
  function parsePowerVal(v, side, n) {
    const s = String(v == null ? '' : v).trim();
    if (s === '') return null;
    let x;
    if (/^0x[0-9a-f]{1,8}$/i.test(s)) x = parseInt(s, 16);
    else if (/^\d+$/.test(s)) x = Number(s);
    if (x === undefined || x > 0xFFFFFFFF) throw new Error(`Row ${n}: the ${side} value must be a whole number (0-4294967295) or blank to leave it unchanged.`);
    return x;
  }

  function parseOp(raw, n) {
    if (isHib(raw)) return { action: 'hibernate', on: raw.on !== false };
    if (raw.action === 'power') {
      const sub = String(raw.subgroup || '').trim().replace(/[{}]/g, '').toLowerCase();
      const set = String(raw.setting || '').trim().replace(/[{}]/g, '').toLowerCase();
      if (!set || !POWER_ID.test(set) || (sub && !POWER_ID.test(sub))) throw new Error(`Row ${n}: enter the power setting as a GUID or alias, optionally after its group (e.g. SUB_SLEEP UNATTENDSLEEP).`);
      const op = { action: 'power', subgroup: /^[0-9a-f-]{36}$/.test(sub) ? sub : sub.toUpperCase(), setting: /^[0-9a-f-]{36}$/.test(set) ? set : set.toUpperCase() };
      if (raw.label) op.label = raw.label;
      if (raw.units) op.units = raw.units;
      op.ac = parsePowerVal(raw.ac, 'AC', n);
      op.dc = parsePowerVal(raw.dc, 'DC', n);
      if (op.ac === null && op.dc === null) throw new Error(`Row ${n}: give an AC (plugged in) or DC (on battery) value.`);
      return op;
    }
    const path = RegParse.normalizePath(raw.path);
    if (!path) throw new Error(`Row ${n}: the key path must start with HKLM, HKCU, HKCR, HKU or HKCC.`);
    if (path.indexOf('\\') < 0) throw new Error(`Row ${n}: the key path needs at least one sub key.`);
    const op = { action: raw.action, path };
    if (raw.action === 'deleteKey' && path.split('\\').length < 3) throw new Error(`Row ${n}: refusing to delete a top-level key.`);
    if (raw.action === 'set' || raw.action === 'deleteValue') op.name = raw.name || '';
    if (raw.action !== 'set') return op;
    op.kind = raw.kind;
    let d = raw.data;
    switch (raw.kind) {
      case 'DWord': {
        const s = String(d).trim();
        let v;
        if (/^0x[0-9a-f]{1,8}$/i.test(s)) v = parseInt(s, 16);
        else if (/^\d+$/.test(s)) v = Number(s);
        else if (/^-\d+$/.test(s) && Number(s) >= -2147483648) v = Number(s) >>> 0;
        if (v === undefined || v > 0xFFFFFFFF) throw new Error(`Row ${n}: DWORD data must be 0-4294967295 or 0x00000000-0xFFFFFFFF.`);
        op.data = v; break;
      }
      case 'QWord': {
        const s = String(d).trim();
        let v;
        try { v = /^0x[0-9a-f]{1,16}$/i.test(s) ? BigInt(s) : (/^\d+$/.test(s) ? BigInt(s) : undefined); } catch (e) { v = undefined; }
        if (v === undefined || v > 0xFFFFFFFFFFFFFFFFn) throw new Error(`Row ${n}: QWORD data must be a whole number or 0x hex.`);
        op.data = v.toString(); break;
      }
      case 'Binary':
      case 'None': {
        const s = String(d).replace(/[\s,]/g, '');
        if (s.length % 2 || !/^[0-9a-f]*$/i.test(s)) throw new Error(`Row ${n}: binary data must be hex bytes, e.g. 01,00,ff.`);
        op.data = (s.match(/../g) || []).join(',').toLowerCase(); break;
      }
      case 'MultiString': {
        const arr = Array.isArray(d) ? d.slice() : [String(d)];
        while (arr.length && arr[arr.length - 1] === '') arr.pop();
        op.data = arr; break;
      }
      default:
        op.data = String(d == null ? '' : d);
    }
    return op;
  }

  async function saveEditor() {
    const err = $('#edError');
    err.textContent = '';
    const name = $('#edName').value.trim();
    if (!name) { err.textContent = 'Give the item a name.'; return; }
    let ops;
    try {
      ops = collectRows('edOps').map((r, i) => parseOp(r, i + 1));
    } catch (e) { err.textContent = 'On: ' + e.message; return; }
    if (!ops.length) { err.textContent = 'Add at least one On operation.'; return; }
    let offOps;
    try {
      offOps = collectRows('edOffOps').map((r, i) => parseOp(r, i + 1));
    } catch (e) { err.textContent = 'Reverse: ' + e.message; return; }
    const words = { on: $('#edOnWord').value.trim(), off: $('#edOffWord').value.trim() };
    if (!words.on !== !words.off) { err.textContent = 'Give both states a word, or neither.'; return; }
    if (words.on && words.on.toLowerCase() === words.off.toLowerCase()) { err.textContent = 'The two states need different words.'; return; }
    const it = editing.item;
    const labels = words.on ? Transfer.cleanLabels(words) : null;
    if (labels) it.labels = labels; else delete it.labels;
    it.name = name;
    it.category = $('#edCategory').value.trim() || 'Uncategorized';
    it.requires = $('#edRequires').value;
    it.notes = $('#edNotes').value;
    it.details = {};
    $$('#edDetails [data-detail]').forEach(t => { if (t.value.trim()) it.details[t.dataset.detail] = t.value.trim(); });
    it.ops = ops;
    if (offOps.length) it.offOps = offOps; else delete it.offOps;
    it.type = itemTypeOf(ops.concat(offOps));
    if (editing.isNew) {
      state.config.items.push(orderItem(it));
    } else {
      const idx = state.config.items.findIndex(i => i.id === it.id);
      if (idx >= 0) state.config.items[idx] = orderItem(it);
    }
    delete state.status[it.id];
    $('#editor').close();
    await saveConfig();
    renderLibrary();
    toast(editing.isNew ? 'Item added to the library.' : 'Item saved.');
  }

  function orderItem(it) {
    const o = { id: it.id, type: it.type || 'registry', name: it.name, category: it.category, requires: it.requires || 'none', notes: it.notes || '', ops: it.ops };
    if (it.offOps && it.offOps.length) o.offOps = it.offOps;
    if (it.labels) o.labels = it.labels;
    if (it.details && DETAIL_FIELDS.some(([k]) => it.details[k])) o.details = it.details;
    return o;
  }

  // ------------------------------------------------------------------ add: shared
  async function addCandidates(cands) {
    const ids = [];
    for (const c of cands) {
      const it = orderItem({
        id: newItemId(), type: itemTypeOf(c.ops), name: (c.name || '').trim() || 'Untitled',
        category: (c.category || '').trim() || 'Imported', requires: c.requires || 'none', notes: c.notes || '', ops: c.ops
      });
      state.config.items.push(it);
      ids.push(it.id);
    }
    await saveConfig();
    renderLibrary();
    toast(`Added ${ids.length} item${ids.length === 1 ? '' : 's'} to the library.`);
    return ids;
  }

  function candFormHtml(prefix, name, requires, count) {
    return `<div class="row">
      <label class="grow">Item name<input id="${prefix}Name" value="${esc(name)}"></label>
      <label>Category<input id="${prefix}Cat" list="categoryList" placeholder="Imported"></label>
      <label>After applying, needs<select id="${prefix}Req">${requiresOptions(requires)}</select></label>
      <label>&nbsp;<button id="${prefix}Add" class="strong" ${count ? '' : 'disabled'}>Add ${count} selected as one item</button></label>
    </div>`;
  }

  // ------------------------------------------------------------------ add: import
  async function loadImportFiles(files) {
    state.importFiles = [];
    for (const f of files) {
      const buf = await f.arrayBuffer();
      state.importFiles.push({ name: f.name, text: RegParse.decode(buf) });
    }
    $('#impFileInfo').textContent = state.importFiles.length ? `${state.importFiles.length} file${state.importFiles.length === 1 ? '' : 's'} loaded` : '';
    if (state.importFiles.length) parseImport();
  }

  function parseImport() {
    const sources = state.importFiles.slice();
    const pasted = $('#impText').value.trim();
    if (pasted) sources.push({ name: 'Pasted text', text: pasted });
    if (!sources.length) { toast('Choose .reg files or paste .reg text first.'); return; }
    const mode = $('#impGroup').value;
    const cat = $('#impCategory').value.trim();
    const existing = new Set(state.config.items.map(itemSig));
    state.importCands = [];
    state.importWarnings = [];
    for (const s of sources) {
      const parsed = RegParse.parse(s.text);
      for (const w of parsed.warnings) state.importWarnings.push(`${s.name}${w.line ? ' line ' + w.line : ''}: ${w.message}`);
      const base = s.name.replace(/\.reg$/i, '');
      for (const g of RegParse.group(parsed, mode, { baseName: base, category: cat })) {
        const dup = existing.has(itemSig(g));
        state.importCands.push(Object.assign(g, { source: s.name, include: !dup, dup, open: false }));
      }
    }
    renderImport();
  }

  function renderImport() {
    const c = state.importCands;
    let h = '';
    if (state.importWarnings.length) {
      h += `<div class="banner warn"><div><b>${state.importWarnings.length} line${state.importWarnings.length === 1 ? '' : 's'} could not be used</b> (they are skipped):<div class="warnlist">${state.importWarnings.map(w => esc(w)).join('<br>')}</div></div></div>`;
    }
    if (!c.length) { $('#impPreview').innerHTML = h + '<div class="empty">No registry operations found.</div>'; return; }
    const n = c.filter(x => x.include).length;
    h += `<div class="card"><div class="row" style="margin-top:0"><b>${c.length} item${c.length === 1 ? '' : 's'} found</b><span class="spacer"></span>
      <button class="link" id="impAll">select all</button><button class="link" id="impNone">select none</button>
      <button id="impAdd" class="strong" ${n ? '' : 'disabled'}>Add ${n} selected to library</button></div>
      <table class="cands"><thead><tr><th>Use</th><th>Name</th><th>Category</th><th>Needs</th><th>Operations</th><th>Source</th></tr></thead><tbody>`;
    c.forEach((x, i) => {
      h += `<tr class="${x.dup ? 'dup' : ''}">
        <td><input type="checkbox" data-ci="${i}" data-cf="include" ${x.include ? 'checked' : ''}></td>
        <td><input type="text" data-ci="${i}" data-cf="name" value="${esc(x.name)}"></td>
        <td><input type="text" data-ci="${i}" data-cf="category" value="${esc(x.category)}" list="categoryList"></td>
        <td><select data-ci="${i}" data-cf="requires">${requiresOptions(x.requires)}</select></td>
        <td><button class="link" data-copen="${i}">${x.open ? '&#9662;' : '&#9656;'} ${x.ops.length} op${x.ops.length === 1 ? '' : 's'}</button> ${riskTags(x.ops)} ${x.dup ? '<span class="tag">already in library</span>' : ''}</td>
        <td class="muted">${esc(x.source)}</td></tr>`;
      if (x.open) h += `<tr><td></td><td colspan="5">${opsTableHtml(x.ops)}</td></tr>`;
    });
    h += '</tbody></table></div>';
    $('#impPreview').innerHTML = h;
  }

  // ------------------------------------------------------------------ add: read from PC
  async function readKey(path) {
    if (!path.trim()) return;
    const norm = RegParse.normalizePath(path);
    if (!norm) { toast('The path must start with HKLM, HKCU, HKCR, HKU or HKCC.', 'error'); return; }
    const r = await busy('Reading registry...', () => api('POST', '/api/reg/read', { path: norm }));
    if (!r) return;
    state.readData = r;
    state.readSel = new Set();
    $('#readPath').value = r.path;
    renderRead();
  }

  function renderRead() {
    const r = state.readData;
    const parts = r.path.split('\\');
    let h = '<div class="crumbs">' + parts.map((p, i) => `<button class="link" data-crumb="${esc(parts.slice(0, i + 1).join('\\'))}">${esc(p)}</button>`).join('\\') + '</div>';
    if (!r.exists) { $('#readResult').innerHTML = h + '<div class="empty">This key does not exist on this PC.</div>'; return; }
    const subs = r.subkeys || [];
    if (subs.length) {
      h += `<div class="muted">${subs.length} sub key${subs.length === 1 ? '' : 's'}${subs.length > 400 ? ' (first 400 shown)' : ''}</div><div class="subkeys">` +
        subs.slice(0, 400).map(s => `<button data-sub="${esc(s)}">${esc(s)}</button>`).join('') + '</div>';
    }
    const vals = r.values || [];
    if (!vals.length) {
      h += '<div class="empty">No values in this key.</div>';
    } else {
      h += `<div class="card"><table class="cands"><thead><tr><th><input type="checkbox" id="readAll"></th><th>Name</th><th>Data</th></tr></thead><tbody>` +
        vals.map((v, i) => `<tr><td><input type="checkbox" data-rv="${i}" ${state.readSel.has(i) ? 'checked' : ''} ${v.kind === 'Error' || v.kind === 'Unknown' ? 'disabled' : ''}></td><td class="mono">${esc(opName(v.name))}</td><td>${fmtData(v.kind, v.data)}</td></tr>`).join('') +
        '</tbody></table>' + candFormHtml('rd', parts[parts.length - 1], RegParse.guessRequires([{ path: r.path }]), state.readSel.size) + '</div>';
    }
    $('#readResult').innerHTML = h;
  }

  // ------------------------------------------------------------------ add: watch
  function renderWatchScope() {
    $('#watchRoots').value = state.config.settings.snapshotRoots.join('\n');
    $('#watchExcludes').value = state.config.settings.snapshotExcludes.join('\n');
  }
  const linesOf = id => $(id).value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);

  async function takeSnapshot() {
    const roots = linesOf('#watchRoots');
    if (!roots.length) { toast('Add at least one key to watch.', 'error'); return; }
    const bad = roots.concat(linesOf('#watchExcludes')).filter(p => !RegParse.normalizePath(p));
    if (bad.length) { toast('Not a registry path: ' + bad[0], 'error'); return; }
    const r = await busy('Taking the before snapshot... (large hives can take a little while)', () =>
      api('POST', '/api/snapshot/take', { roots, excludes: linesOf('#watchExcludes') }));
    if (!r) return;
    state.diff = null;
    $('#watchResult').innerHTML = '';
    $('#btnDiff').disabled = false;
    $('#btnSnap').textContent = 'Retake before snapshot';
    $('#watchStatus').textContent = `Before snapshot: ${r.keys.toLocaleString()} keys, ${r.values.toLocaleString()} values in ${r.seconds}s${r.errors ? ` (${r.errors} unreadable)` : ''}. Now change the setting in Windows, then click Compare.`;
  }

  async function compareSnapshot() {
    const r = await busy('Comparing with the before snapshot...', () => api('POST', '/api/snapshot/diff', {}));
    if (!r) return;
    state.diff = (r.changes || []).map(c => Object.assign(c, { include: true }));
    $('#watchStatus').textContent = `Compared ${r.keys.toLocaleString()} keys in ${r.seconds}s. You can compare again after more changes; the before snapshot is kept.`;
    renderDiff();
  }

  function changeToOp(c) {
    switch (c.type) {
      case 'added':
      case 'changed':
        if (!c.current || !KINDS.includes(c.current.kind)) return null;
        return { action: 'set', path: c.path, name: c.name, kind: c.current.kind, data: c.current.data };
      case 'removed': return { action: 'deleteValue', path: c.path, name: c.name };
      case 'keyRemoved': return { action: 'deleteKey', path: c.path };
      case 'keyAdded': return { action: 'createKey', path: c.path };
      default: return null;
    }
  }

  function renderDiff() {
    const d = state.diff;
    if (!d.length) { $('#watchResult').innerHTML = '<div class="empty">No registry changes found in the watched keys.</div>'; return; }
    const label = { added: 'Added', changed: 'Changed', removed: 'Removed', keyAdded: 'Key added', keyRemoved: 'Key removed' };
    const n = d.filter(c => c.include && changeToOp(c)).length;
    let h = `<div class="card"><div class="row" style="margin-top:0"><b>${d.length} change${d.length === 1 ? '' : 's'}</b><span class="muted">Untick anything that is just noise (timestamps, counters, window positions).</span><span class="spacer"></span><button class="link" id="dAll">select all</button><button class="link" id="dNone">select none</button></div>
      <table class="cands"><thead><tr><th>Use</th><th>Change</th><th>Key</th><th>Value</th><th>Before</th><th>After</th></tr></thead><tbody>`;
    d.forEach((c, i) => {
      const usable = !!changeToOp(c);
      h += `<tr><td><input type="checkbox" data-di="${i}" ${c.include && usable ? 'checked' : ''} ${usable ? '' : 'disabled title="This value type cannot be captured"'}></td>
        <td><span class="act ${c.type === 'removed' || c.type === 'keyRemoved' ? 'deleteKey' : ''}">${esc(label[c.type] || c.type)}</span></td>
        <td class="path mono">${esc(c.path)}</td>
        <td class="mono">${c.type === 'keyAdded' || c.type === 'keyRemoved' ? '' : esc(opName(c.name))}</td>
        <td>${c.oldKind ? fmtData(c.oldKind, c.oldData) : ''}</td>
        <td>${c.current ? fmtData(c.current.kind, c.current.data) : (c.kind ? fmtData(c.kind, c.data) : '')}</td></tr>`;
    });
    h += '</tbody></table>' + candFormHtml('wd', 'Captured setting', RegParse.guessRequires(d.map(c => ({ path: c.path }))), n) + '</div>';
    $('#watchResult').innerHTML = h;
  }

  // ------------------------------------------------------------------ add: power setting
  async function lookupPower() {
    const q = $('#pwQuery').value.trim();
    if (!q) { toast('Enter a power setting GUID, alias or powercfg command.'); return; }
    const r = await busy('Looking up the power setting...', () => api('POST', '/api/power/lookup', { query: q }));
    if (!r) return;
    state.power = r;
    renderPower();
  }

  function powerInput(id, r, val) {
    if (r.choices && r.choices.length) {
      return `<select id="${id}"><option value="">(leave unchanged)</option>${r.choices.map(c => `<option value="${c.index}" ${String(c.index) === String(val) ? 'selected' : ''}>${c.index} - ${esc(c.name)}</option>`).join('')}</select>`;
    }
    return `<input id="${id}" class="mono" value="${esc(hasVal(val) ? val : '')}" placeholder="leave unchanged">`;
  }

  function renderPower() {
    const r = state.power;
    const desired = hasVal(r.value) ? Number(r.value) : null;
    const now = v => (r.choices && r.choices.length ? esc((r.choices.find(c => c.index === v) || { name: v }).name) + ` <span class="muted">(${v})</span>` : fmtPowerVal(v, r.units));
    const range = r.choices && r.choices.length ? `${r.choices.length} choices` : (r.max != null ? `${r.min} to ${r.max} ${esc((r.units || '').toLowerCase())}` : '');
    const ids = [r.subgroupAlias || r.subgroup, r.settingAlias || r.setting].join(' ');
    let h = `<div class="card">
      <h3 style="margin-top:0">${esc(r.settingName || r.setting)} <span class="muted">in ${esc(r.subgroupName || r.subgroup)}</span></h3>
      ${r.description ? `<p class="muted">${esc(r.description)}</p>` : ''}
      <table class="ops"><tbody>
        <tr><td class="muted">IDs</td><td class="mono">${esc(r.subgroup)} \\ ${esc(r.setting)}${r.settingAlias ? ` <span class="tag">${esc(r.subgroupAlias || '')} ${esc(r.settingAlias)}</span>` : ''}</td></tr>
        <tr><td class="muted">Allowed</td><td>${range || '<span class="muted">not stated</span>'}</td></tr>
        <tr><td class="muted">Now, in ${esc(r.schemeName)}</td><td><span class="kind">AC</span> ${now(r.ac)} &nbsp; <span class="kind">DC</span> ${now(r.dc)}</td></tr>
        <tr><td class="muted">Power Options</td><td>${r.hidden ? 'Hidden (Attributes = ' + esc(r.attributes) + ')' : 'Shown'}</td></tr>
      </tbody></table>
      <div class="row">
        <label>Plugged in (AC)${powerInput('pwAc', r, desired != null ? desired : r.ac)}</label>
        <label>On battery (DC)${powerInput('pwDc', r, desired != null ? desired : r.dc)}</label>
        ${r.hidden ? `<label class="inline"><input type="checkbox" id="pwShow" checked> Also show this setting in Power Options (sets Attributes to 2)</label>` : ''}
      </div>
      <div class="row">
        <label class="grow">Item name<input id="pwName" value="${esc(r.settingName || 'Power setting')}"></label>
        <label>Category<input id="pwCat" list="categoryList" value="Power"></label>
        <label>After applying, needs<select id="pwReq">${requiresOptions('none')}</select></label>
        <label>&nbsp;<button id="pwAdd" class="strong">Add to library</button></label>
      </div>
      <p class="muted">Applies to whichever power plan is active when you apply it, and takes effect straight away. Same as <code>powercfg /setacvalueindex SCHEME_CURRENT ${esc(ids)} &lt;value&gt;</code>.</p>
    </div>`;
    $('#pwResult').innerHTML = h;
  }

  async function addPowerItem() {
    const r = state.power;
    const val = id => { const v = $(id).value.trim(); return v; };
    let op;
    try {
      op = parseOp({ action: 'power', subgroup: r.subgroup, setting: r.setting, label: r.label, units: r.units, ac: val('#pwAc'), dc: val('#pwDc') }, 1);
    } catch (e) { toast(e.message.replace(/^Row 1: /, ''), 'error'); return; }
    for (const side of ['ac', 'dc']) {
      if (op[side] === null) continue;
      if (r.max != null && !(r.choices && r.choices.length) && (op[side] < r.min || op[side] > r.max)) { toast(`${side.toUpperCase()} value must be between ${r.min} and ${r.max}.`, 'error'); return; }
      if (r.choices && r.choices.length && op[side] >= r.choices.length) { toast(`${side.toUpperCase()} value must be one of the listed choices.`, 'error'); return; }
    }
    const ops = [];
    const show = $('#pwShow');
    if (show && show.checked) ops.push({ action: 'set', path: r.registryPath, name: 'Attributes', kind: 'DWord', data: ((Number(r.attributes) & ~1) | 2) >>> 0 });
    ops.push(op);
    const notes = [r.description, `Applies to the active power plan. powercfg: ${[r.subgroupAlias || r.subgroup, r.settingAlias || r.setting].join(' ')}` + (r.units ? ` (${r.units.toLowerCase()})` : '')].filter(Boolean).join('\n');
    await addCandidates([{ name: $('#pwName').value, category: $('#pwCat').value, requires: $('#pwReq').value, notes, ops }]);
  }

  // ------------------------------------------------------------------ profiles
  // A profile is a snapshot of what this app sets on a PC, made from the last scan: the state of each library item
  // (items/off, which also covers Folders and PATH), the Power tab (power, like a power setup), the default browser and
  // its reminders (browser), and the start page (page, with the OneDrive folder as %OneDrive%). Applying one shows
  // every change it would make, by tab; each line can be left out, and one Apply does the rest.
  const ONEDRIVE_VAR = '%OneDrive%';
  function toOneDrive(page) {
    const od = state.folders && state.folders.oneDrive;
    const p = String(page || '');
    return od && p.toLowerCase().startsWith(od.toLowerCase() + '\\') ? ONEDRIVE_VAR + p.slice(od.length) : p;
  }
  function fromOneDrive(page) {
    const od = state.folders && state.folders.oneDrive;
    const p = String(page || '');
    return od && p.toLowerCase().startsWith(ONEDRIVE_VAR.toLowerCase()) ? od + p.slice(ONEDRIVE_VAR.length) : p;
  }
  const isWebAddress = p => /^[a-z][a-z0-9+.-]+:\/\//i.test(String(p || '').trim());

  // What is in a profile, in words.
  function profileParts(p) {
    const items = p.items.map(itemById).filter(Boolean);
    const n = t => items.filter(i => i.type === t).length;
    const rows = familyRows();
    const lib = new Set(items.filter(i => i.type !== 'folder' && i.type !== 'path').map(i => rows.get(i.id) || i)).size;
    return [lib && plural(lib, 'Library setting'), n('folder') && plural(n('folder'), 'folder'), n('path') && plural(n('path'), 'PATH folder'),
      p.power && 'Power', p.browser && 'Browser', p.page && 'start page'].filter(Boolean).join(' \u00b7 ') || 'Nothing';
  }

  function renderProfiles() {
    renderProfile();
    const ps = state.config.profiles;
    if (!ps.length) { $('#profList').innerHTML = '<div class="empty">No profiles yet. When this PC is set up the way you like, click <b>Save this PC as a profile</b>.</div>'; return; }
    let h = `<table class="items power"><colgroup><col><col class="c-pfact"></colgroup><thead><tr><th>Profile</th><th class="actions">Use or change it</th></tr></thead><tbody>`;
    for (const p of ps) {
      h += `<tr class="item"><td class="name"><b>${esc(p.name)}</b>${p.description ? `<div class="notes">${esc(p.description)}</div>` : ''}<div class="notes">${esc(profileParts(p))}</div></td>
        <td class="actions"><button class="small" data-pfaudit="${esc(p.id)}" title="Compare this PC with it, setting by setting. Nothing changes.">Audit</button><button class="small" data-pfopen="${esc(p.id)}" title="See it next to this PC, change it, save it or apply it">Open</button><button class="primary small" data-pfapply="${esc(p.id)}">Apply to this PC...</button><button class="small" data-pfrename="${esc(p.id)}">Rename</button><button class="small ghost danger" data-pfdel="${esc(p.id)}">Delete</button></td></tr>`;
    }
    $('#profList').innerHTML = h + '</tbody></table>';
  }

  // The scan every tab shows; on a PC that has not been scanned yet, scan first.
  async function lastScan() {
    if (state.scanning) await state.scanning;
    if (!state.scannedAt) await scanPc(false);
    return !!state.scannedAt;
  }

  async function saveSnapshot() {
    if (!(await lastScan())) return;
    const at = state.scannedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const two = x => String(x).padStart(2, '0'), d = new Date(), day = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
    const edited = (state.pw && pwChanged(state.pw.base, state.pw.form).size) || brEdited().length;
    const body = `<p>Keep everything this app sets on <b>${esc(state.info.machine)}</b> as a profile: the settings in the Library, Folders, PATH, Power, and the default browser, its reminders and the start page.</p>
      <label>Name<input id="snapName" maxlength="80" value="${esc(state.info.machine + ' ' + day)}"></label>
      <p class="muted">It uses the scan from ${esc(at)}. If you changed something outside the app since then, cancel and click Scan this PC first.` +
      (edited ? ' Rows you changed on the Power or Browser tab but have not applied are not in it: it keeps what this PC has.' : '') + ' A profile with the same name is replaced.</p>';
    const dlg = confirmDialog('Save this PC as a profile', body, 'Save');
    $('#snapName').select();
    if (!(await dlg)) return;
    const name = $('#snapName').value.trim().slice(0, 80) || state.info.machine;
    const items = [], off = [];
    for (const it of state.config.items) {
      const s = state.status[it.id];
      if (!s) continue;
      const w = hasOff(it) ? s.state : s.status === 'applied' ? 'on' : '';
      if (w === 'on' || (w === 'off' && hasOff(it))) { items.push(it.id); if (w === 'off') off.push(it.id); }
    }
    const list = state.config.profiles;
    let p = list.find(x => x.name.toLowerCase() === name.toLowerCase());
    if (!p) { p = { id: newProfileId() }; list.push(p); }
    Object.assign(p, { name, description: `Saved on ${state.info.machine}, ${day}`, items, off });
    delete p.power; delete p.browser; delete p.page; delete p.pageIn;
    if (state.pw) p.power = pwSetupFromForm(state.pw.base);
    if (state.br) {
      p.browser = { browser: state.br.init.browser, quiet: Object.assign({}, state.br.base.quiet) };
      p.page = toOneDrive(state.br.base.page);
      if (p.page) p.pageIn = state.br.read.browsers.map(b => b.kind).filter(k => { const u = brUses(state.br.read, k, state.br.base.page); return u.start && u.home; });
    }
    await saveConfig();
    renderProfiles();
    toast(`Saved the profile "${name}": ${profileParts(p)}.`);
  }

  async function renameProfile(p) {
    const dlg = confirmDialog('Rename profile', `<label>Name<input id="pfNewName" maxlength="80" value="${esc(p.name)}"></label>`, 'Rename');
    $('#pfNewName').select();
    if (!(await dlg)) return;
    const name = $('#pfNewName').value.trim().slice(0, 80);
    if (!name) return;
    if (state.config.profiles.some(x => x !== p && x.name.toLowerCase() === name.toLowerCase())) { toast(`There is already a profile called "${name}".`, 'error'); return; }
    p.name = name;
    await saveConfig();
    renderProfiles();
  }

  async function deleteProfile(p) {
    if (!(await confirmDialog('Delete profile', `<p>Delete the profile <b>${esc(p.name)}</b> from your library? Nothing on this PC changes.</p>`, 'Delete', true))) return;
    state.config.profiles = state.config.profiles.filter(x => x.id !== p.id);
    await saveConfig();
    renderProfiles();
  }

  // ---- one profile opened: this PC next to the profile, every row can be changed
  // state.prof = { id, draft, base, show, touched }. The draft is a copy: Save changes writes it to the library, Apply uses
  // it as it is, saved or not. What the draft leaves out ("Leave as it is") stays as each PC has it.
  const PF_LEAVE = 'Leave as it is';
  // The browsers a profile gives its start page. Profiles from before this was kept: all of them.
  const pfPageIn = p => (Array.isArray(p.pageIn) ? p.pageIn : Object.keys(BR_NAMES));
  const pfClone = x => JSON.parse(JSON.stringify(x));
  const pfSig = p => {
    const s = v => (v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v).sort().map(k => [k, s(v[k])]) : v);
    return JSON.stringify([p.items.slice().sort(), p.off.slice().sort(), s(p.power || {}), s(p.browser || {}), typeof p.page === 'string' ? p.page : null, p.page ? pfPageIn(p).slice().sort() : null]);
  };
  const pfDirty = () => !!state.prof && pfSig(state.prof.draft) !== state.prof.base;

  // audit: the same table to read only. It starts with all the profile holds; Only what differs hides the rest.
  async function openProfile(p, audit) {
    if (!(await lastScan())) return;
    $('#profResult').innerHTML = '';
    state.prof = { id: p.id, draft: pfClone(p), base: pfSig(p), show: audit ? 'in' : 'diff', touched: new Set(), audit: !!audit };
    renderProfiles();
    $('main').scrollTop = 0;
  }
  async function closeProfile() {
    if (pfDirty() && !(await confirmDialog('Close the profile', `<p>You changed <b>${esc(state.prof.draft.name)}</b> and have not saved it. Close it without your changes?</p>`, 'Discard my changes', true))) return;
    state.prof = null;
    renderProfiles();
  }

  // Each row: { key, name, note, now, control, diff, away, unread, hand, info, inProfile }. hand: only
  // you can change it, in the browser. info: belongs to the rows below it and is not counted. away: this PC does not have it, so nothing
  // changes here. unread: the scan could not tell how this PC has it.
  function pfSections() {
    const d = state.prof.draft, out = [];
    const pick = (key, cur, choices, label, leave) => {
      const list = choices.slice();
      if (cur != null && !list.some(c => String(c[0]) === String(cur))) list.push([cur, 'Another value']);
      return `<select data-pf="${esc(key)}" aria-label="${esc(label)}">${leave === false ? '' : `<option value="">${PF_LEAVE}</option>`}${list.map(([v, t]) => `<option value="${esc(v)}" ${cur != null && String(v) === String(cur) ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
    };
    // The library items: its groups, then Folders and PATH.
    const jobs = new Set(profileJobs(d).map(j => j.item.id));
    const groups = new Map(), tail = { Folders: [], PATH: [] }, rows = familyRows();
    const add = (c, row) => { if (!groups.has(c)) groups.set(c, []); groups.get(c).push(row); };
    for (const it of state.config.items) {
      const fam = rows.get(it.id);
      if (fam) {
        if (fam.id !== it.id) continue;
        const now = familyNow(fam), held = familyHeld(fam, d);
        add(fam.category || 'Uncategorized', { key: 'item:' + fam.id, item: fam, name: fam.name, note: fam.notes, now: now ? now.word : 'Not checked', why: now ? now.why : '',
          control: pick('item:' + fam.id, held ? held.key : null, fam.choices.map(c => [c.key, c.word]), fam.name),
          diff: fam.items.some(i => jobs.has(i.id)), unread: !now || !!now.blind, inProfile: !!held });
        continue;
      }
      const st = state.status[it.id], to = !d.items.includes(it.id) ? null : hasOff(it) && d.off.includes(it.id) ? 'off' : 'on';
      const word = w => (hasOff(it) ? stateWord(it, w) : 'Applied');
      const custom = st && st.state === 'custom' && !isUnset(st) ? customState(it, st) : null;
      const row = {
        key: 'item:' + it.id, item: it, name: it.name, note: firstLine(it.notes),
        now: !st ? 'Not checked' : !st.state ? STATUS[st.status] || st.status : isUnset(st) ? 'Not set' : custom ? custom.word : stateWord(it, st.state), why: custom ? custom.why : '',
        control: pick('item:' + it.id, to, (hasOff(it) ? stateOrder(it) : ['on']).map(w => [w, word(w)]), it.name),
        diff: jobs.has(it.id), unread: !st || st.status === 'error' || !!custom && custom.word === UNREAD, inProfile: to !== null
      };
      const c = it.category || 'Uncategorized';
      if (isFolderItem(it)) tail.Folders.push(row);
      else if (isPathItem(it)) tail.PATH.push(row);
      else add(c, row);
    }
    const byName = (a, b) => a.name.localeCompare(b.name);
    for (const c of Array.from(groups.keys()).sort(compareCategories)) out.push({ title: c, rows: groups.get(c).sort((a, b) => compareRows(a.item, b.item)) });
    for (const c of Object.keys(tail)) if (tail[c].length) out.push({ title: c, rows: tail[c].sort(byName) });
    if (state.pw) out.push(pfPower(d, pick));
    if (state.br) out.push(pfBrowser(d, pick));
    return out;
  }

  function pfPower(d, pick) {
    const { read: r, base } = state.pw, v = d.power || {}, bat = r.caps.battery;
    const { form, note } = pwFormFromValues(v);
    const plan = d.power ? pwPlanOps(form, r) : { items: [], changed: new Set() };
    const mode = v.standby || base.standby;
    const has = key => !!(r.settings[key] && r.settings[key].exists);
    const acts = (key, names) => { const c = pwWinChoices(r, key); return c.length ? c : names.map((t, i) => [i, t]); };
    const buttons = key => [['standby', `Standby mode (${v.standby ? PW_MODE[mode] : 'as this PC has it'})`]].concat(acts(key, ['Do nothing', 'Sleep', 'Hibernate', 'Shut down', 'Turn off the display']));
    const names = (r.powerMode && r.powerMode.names) || {};
    const times = PW_TIMES.map(n => [n, pwTimeLabel(n)]);
    const onOff = [['on', 'On'], ['off', 'Off']];
    const plans = r.plans.map(x => [x.guid, x.name]);
    if (v.plan && !plans.some(x => x[0] === v.plan.guid)) plans.push([v.plan.guid, v.plan.name || 'Another plan']);
    // [key, name, choices, now (a list for wording), the PC has it]
    const defs = [
      ['standby', 'Standby mode', [['sleep', 'Sleep'], ['hibernate', 'Hibernate']], [['mixed', 'Mixed']]],
      ['standbyAfter', 'Standby when idle', times],
      ['screen', 'Screen turns off', times, null, has('VIDEOIDLE')],
      ['disk', 'Hard disks turn off', times, null, has('DISKIDLE')],
      ['powerButton', 'Power button', buttons('PBUTTONACTION'), [['standby', PW_MODE[base.standby]]], has('PBUTTONACTION')],
      ['sleepButton', 'Sleep button', buttons('SBUTTONACTION'), [['standby', PW_MODE[base.standby]]], has('SBUTTONACTION')],
      ['lid', 'Lid', buttons('LIDACTION'), [['standby', PW_MODE[base.standby]]], has('LIDACTION')],
      ['menu', 'Power menu in Start', [['standby', 'Standby mode only'], ['both', 'Sleep and Hibernate']], [['standby', PW_MODE[base.standby] + ' only']]],
      ['altF4', 'Alt+F4 window', [['standby', 'Hibernate'], ['windows', 'Windows default']]],
      ['fastStartup', 'Fast Startup', onOff],
      ['plan', 'Power plan', plans, null, !note],
      ['powerMode', 'Power mode', Object.keys(names).map(g => [g, names[g]]), null, !!r.powerMode],
      ['wakeTimers', 'Wake timers', acts('RTCWAKE', ['Disable', 'Enable', 'Important Wake Timers Only']), null, has('RTCWAKE')],
      ['usb', 'USB selective suspend', acts('USBSUSPEND', ['Disabled', 'Enabled']), null, has('USBSUSPEND')],
      ['unattended', 'Unattended sleep timeout', [['shown', 'Shown in Power Options'], ['hidden', 'Hidden']]],
      ['lock', 'Lock these settings', onOff]
    ];
    const PAIRS = ['standbyAfter', 'screen', 'disk', 'powerMode', 'wakeTimers', 'usb'];
    const rows = [];
    for (const [k, name, choices, nowList, here] of defs) {
      const away = here === false;
      if (away && v[k] == null) continue;
      const say = x => {
        if (x == null) return 'Unknown';
        if (choices === times) return pwTimeLabel(x);
        const c = (nowList || []).concat(choices).find(y => String(y[0]) === String(x));
        return c ? c[1] : 'Another value';
      };
      const b = k === 'lock' ? (base.lock ? 'on' : 'off') : base[k];
      const now = away && k !== 'plan' ? 'Not on this PC' : !pwSplit(b) ? say(b) : !bat || b.ac === b.dc ? say(b.ac) : `Plugged in: ${say(b.ac)}\nOn battery: ${say(b.dc)}`;
      let control;
      if (PAIRS.includes(k) || (k !== 'plan' && pwSplit(v[k]))) {
        const x = pwSplit(v[k]) ? v[k] : {}, dc = bat || x.dc != null;
        const one = (s, t) => (dc ? `<label class="inline pfside"><span>${t}</span>` : '') + pick(`power:${k}.${s}`, x[s], choices, name + (dc ? ' ' + t.toLowerCase() : '')) + (dc ? '</label>' : '');
        control = one('ac', 'Plugged in') + (dc ? one('dc', 'On battery') : '');
      } else control = pick('power:' + k, v[k] == null ? null : k === 'lock' ? (v[k] ? 'on' : 'off') : k === 'plan' ? v.plan.guid : v[k], choices, name);
      rows.push({ key: 'power:' + k, name, now, control, away, diff: !away && plan.changed.has(k), inProfile: v[k] != null,
        note: k === 'lock' ? 'On: Windows policies that count for every power plan. Off: kept in the power plan.' : '' });
    }
    // Sleep follows Standby mode; it has no value of its own.
    if (plan.changed.has('sleep')) rows.splice(1, 0, { key: 'power:sleep', name: 'Sleep', note: 'Follows Standby mode.', now: pwSplit(base.sleep) ? 'Blocked in part' : base.sleep === 'blocked' ? 'Blocked' : 'Allowed',
      control: esc(form.sleep === 'blocked' ? 'Blocked' : 'Allowed'), diff: true, inProfile: true });
    const notes = [];
    if (note) notes.push(note);
    if (!bat && ['standbyAfter', 'screen', 'disk', 'powerMode', 'wakeTimers', 'usb'].concat('powerButton', 'sleepButton', 'lid').some(k => pwSplit(v[k]) && v[k].dc != null)) notes.push('This PC has no battery, so it uses only the plugged-in values. The others stay in the profile for your other PCs.');
    if (plan.items.length && !rows.some(x => x.diff)) notes.push('Every row matches, but Apply still has something to finish: ' + plan.items.map(x => x.name).join(', ') + '.');
    return { title: 'Power', rows, notes, more: plan.items.length > 0 };
  }

  const BR_NAMES = { edge: 'Microsoft Edge', chrome: 'Google Chrome', firefox: 'Firefox' };
  function pfBrowser(d, pick) {
    const { read: r, base, init } = state.br, v = d.browser || {}, q = v.quiet || {};
    const { form } = profileBrowserForm(d);
    const marks = d.browser || typeof d.page === 'string' ? brPlanOps(form).marks : new Set();
    const here = k => r.browsers.some(b => b.kind === k), nameOf = k => (r.browsers.find(b => b.kind === k) || { name: BR_NAMES[k] || 'None' }).name;
    const kinds = Object.keys(BR_NAMES);
    const rows = [{ key: 'browser:browser', name: 'Default browser', note: 'For web links and PDFs.', now: nameOf(init.browser),
      control: pick('browser:browser', v.browser, kinds.map(k => [k, nameOf(k) + (here(k) ? '' : ' (not on this PC)')]), 'Default browser'),
      diff: marks.has('browser'), away: !!v.browser && !here(v.browser), inProfile: !!v.browser }];
    for (const k of kinds) {
      if (!here(k) && typeof q[k] !== 'boolean') continue;
      const name = `${nameOf(k)} asks to be the default`;
      rows.push({ key: 'browser:quiet.' + k, name, now: !here(k) ? 'Not on this PC' : base.quiet[k] ? 'Off' : 'Allowed', away: !here(k),
        control: pick('browser:quiet.' + k, typeof q[k] !== 'boolean' ? null : q[k] ? 'quiet' : 'asks', [['quiet', 'Off'], ['asks', 'Allowed']], name),
        diff: marks.has('quiet.' + k), inProfile: typeof q[k] === 'boolean' });
    }
    const has = typeof d.page === 'string', own = 'Each browser\'s own';
    const which = !has ? null : d.page || state.prof.pagePicked ? 'page' : 'own';
    rows.push({ key: 'page', name: 'Start page', note: '%OneDrive% stands for the OneDrive folder of each PC.', now: base.page ? toOneDrive(base.page) : own, info: true, diff: false, inProfile: has,
      control: pick('page', which, [['own', own], ['page', 'This page:']], 'Start page') +
        (which === 'page' ? `<div class="row pfpage"><input id="pfPage" class="mono grow" spellcheck="false" aria-label="Address of the start page" placeholder="https://... or C:\\...\\start.html" value="${esc(d.page)}"><button id="pfBrowse" class="small">Browse...</button></div>` : '') });
    // Which browsers use it: Firefox takes it from this app, Edge and Chrome only from you.
    const at = has ? fromOneDrive(d.page) : '', using = [];
    for (const k of kinds) {
      if (!here(k) || (has && !d.page && k !== 'firefox')) continue;
      const u = brUses(r, k, at), name = `${nameOf(k)} uses the start page`, wants = !!d.page && pfPageIn(d).includes(k);
      const now = u.now.split('\n').map(x => x.replace(/^(When it starts: |Home button: )?(.*)$/, (m, a, b) => (a || '') + toOneDrive(b))).join('\n');
      if (has && !d.page) using.push({ key: 'use:' + k, name, now, control: esc(state.prof.pagePicked ? '' : 'No, its own pages'), diff: marks.has('page'), inProfile: true });
      else using.push({ key: 'use:' + k, name, now, control: d.page ? pick('use:' + k, wants ? 'page' : null, [['page', 'Yes']], name) : '', unread: !u.read,
        hand: k !== 'firefox', note: wants && k !== 'firefox' && !(u.start && u.home) ? 'You set this in the browser: the Browser tab shows how.' : '',
        diff: wants && (k === 'firefox' ? marks.has('page') : !(u.start && u.home)), inProfile: wants });
    }
    rows[rows.length - 1].lead = using.map(x => x.key);
    return { title: 'Browser', rows: rows.concat(using) };
  }

  // A choice in the table goes into the draft. '' = leave it as it is: the profile then says nothing about it.
  function pfEdit(key, value) {
    const s = state.prof, d = s.draft, at = key.indexOf(':'), kind = at < 0 ? key : key.slice(0, at), rest = key.slice(at + 1);
    const [k, side] = kind === 'item' ? [rest] : rest.split('.');
    s.touched.add(kind === 'power' ? 'power:' + k : key);
    if (kind === 'item') {
      const row = rowOf(rest), ids = row ? row.items.map(i => i.id) : [rest];
      d.items = d.items.filter(x => !ids.includes(x)); d.off = d.off.filter(x => !ids.includes(x));
      // All the items that have this choice, as Save this PC as a profile does.
      const c = row && row.choices.find(x => x.key === value);
      for (const x of row ? (c ? c.pairs : []) : value ? [{ item: { id: rest }, to: value }] : []) { d.items.push(x.item.id); if (x.to === 'off') d.off.push(x.item.id); }
    } else if (kind === 'page') {
      s.pagePicked = value === 'page';
      delete d.pageIn;
      if (!value) delete d.page; else if (value === 'own') d.page = ''; else d.page = d.page || toOneDrive(state.br.base.page);
    } else if (kind === 'use') {
      const on = pfPageIn(d).filter(x => x !== rest).concat(value ? [rest] : []);
      if (Object.keys(BR_NAMES).every(x => on.includes(x))) delete d.pageIn; else d.pageIn = on;
    } else if (kind === 'browser') {
      const v = d.browser = d.browser || {};
      if (k === 'browser') { if (value) v.browser = value; else delete v.browser; }
      else {
        v.quiet = v.quiet || {};
        if (value) v.quiet[side] = value === 'quiet'; else delete v.quiet[side];
        if (!Object.keys(v.quiet).length) delete v.quiet;
      }
      if (!Object.keys(v).length) delete d.browser;
    } else if (kind === 'power') {
      const v = d.power = d.power || {}, was = v.standby;
      const x = value === '' ? null : /^\d+$/.test(value) ? Number(value) : value;
      if (side) {
        const pair = Object.assign({ ac: null, dc: null }, v[k], { [side]: x });
        // A button needs both sides; the others can leave one out.
        const button = ['powerButton', 'sleepButton', 'lid'].includes(k);
        if (button ? x == null : pair.ac == null && pair.dc == null) delete v[k]; else v[k] = pair;
      } else if (x == null) delete v[k];
      else if (k === 'lock') v.lock = x === 'on';
      else if (k === 'plan') { const p = state.pw.read.plans.find(y => y.guid === x); if (p) v.plan = { guid: p.guid, name: p.name }; }
      else v[k] = x;
      if (k === 'standby' && x) {
        for (const b of ['powerButton', 'sleepButton', 'lid']) if (v[b] != null) v[b] = pwFollow(v[b], was, x);
        if (v.menu != null) v.menu = 'standby';
        if (v.altF4 != null) v.altF4 = x === 'hibernate' ? 'standby' : 'windows';
      }
      if (!Object.keys(v).length) delete d.power;
    }
    renderProfile();
  }

  // The bar above the table. Kept apart from the rows, so typing an address does not redraw the field.
  function pfBar(sections, blind) {
    const s = state.prof, all = sections.flatMap(x => x.rows).filter(x => !x.info), dirty = pfDirty();
    const differs = all.filter(x => x.diff).length, hand = all.filter(x => x.diff && x.hand).length, n = differs - hand;
    $('#profOpen').classList.toggle('audit', s.audit);
    $('#pfOnly').checked = s.show === 'diff';
    $('#pfName').textContent = s.draft.name;
    $('#pfAbout').textContent = [s.draft.description, profileParts(s.draft)].filter(Boolean).join(' \u00b7 ');
    $('#pfCount').innerHTML = (n ? `<span class="st warn">Applying it changes ${plural(n, 'setting')} on ${esc(state.info.machine)}</span>` : `<span class="st ok">${hand ? 'Apply has nothing left to change on ' + esc(state.info.machine) : esc(state.info.machine) + ' matches this profile'}</span>`) +
      (hand ? ` <span class="st warn">${plural(hand, 'start page')} for you to set in the browser</span>` : '') +
      (dirty ? ' <span class="st warn">Your changes are not saved</span>' : '');
    const more = sections.some(x => x.more);
    if (s.audit) {
      const has = all.filter(x => x.inProfile), num = f => has.filter(f).length;
      const away = num(x => x.away), unread = num(x => !x.away && x.unread), differ = num(x => !x.away && !x.unread && x.diff), ok = has.length - away - unread - differ;
      $('#pfName').textContent = 'Audit: ' + s.draft.name;
      $('#pfCount').innerHTML = (!has.length ? '<span class="st warn">Nothing in this profile could be compared</span>'
        : !differ && !unread && !blind && !more ? `<span class="st ok">${esc(state.info.machine)} matches this profile: ${plural(ok, 'setting')}</span>`
        : `<span class="st ${differ || more ? 'warn' : 'ok'}">${esc(state.info.machine)}: ${differ} of ${plural(has.length - away, 'setting')} ${differ === 1 ? 'differs' : 'differ'}, ${ok} ${ok === 1 ? 'matches' : 'match'}</span>`) +
        (unread ? ` <span class="st warn">${unread} could not be checked</span>` : '') + (blind ? ' <span class="st warn">Part of the profile could not be compared, see below</span>' : '') +
        (away ? ` <span class="muted">${away} not used on this PC</span>` : '') +
        ` <span class="muted">Compared with the scan of ${esc(state.scannedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</span>`;
    }
    $('#pfApply').disabled = !n && !more;
    $('#pfSave').disabled = $('#pfReset').disabled = !dirty;
    for (const [v, t] of [['diff', `What differs from this PC (${differs})`], ['in', `Everything in the profile (${all.filter(x => x.inProfile).length})`], ['all', `All settings (${all.length})`]]) $(`#pfShow option[value=${v}]`).textContent = t;
    $('#pfShow').value = s.show;
  }

  function renderProfile() {
    const s = state.prof, saved = s && profileById(s.id);
    if (!saved) state.prof = null;
    $('#profHome').hidden = !!state.prof;
    $('#profOpen').hidden = !state.prof;
    if (!state.prof) return;
    // The library changed (an import, a deleted setting): show the new version, unless you have changes of your own.
    if (pfSig(saved) !== s.base && !pfDirty()) { s.draft = pfClone(saved); s.base = pfSig(saved); }
    const sections = pfSections();
    const gone = s.draft.items.filter(id => !itemById(id)).length;
    const blind = gone > 0 || (!state.pw && !!s.draft.power) || (!state.br && (!!s.draft.browser || typeof s.draft.page === 'string'));
    pfBar(sections, blind);
    const a = document.activeElement, focus = a && a.dataset && a.dataset.pf, top = $('main').scrollTop;
    let h = '';
    if (gone) h += `<div class="banner warn"><div>${plural(gone, 'setting')} in this profile ${gone === 1 ? 'is' : 'are'} no longer in your library and ${gone === 1 ? 'is' : 'are'} left out.</div></div>`;
    if (!state.pw && s.draft.power) h += '<div class="banner warn"><div>The power settings of this PC could not be read, so that part is not shown. It stays in the profile.</div></div>';
    if (!state.br && (s.draft.browser || typeof s.draft.page === 'string')) h += '<div class="banner warn"><div>The browsers of this PC could not be read, so that part is not shown. It stays in the profile.</div></div>';
    let shown = 0;
    for (const sec of sections) {
      const see = x => s.show === 'all' || s.touched.has(x.key) || (s.show === 'in' ? x.inProfile : x.diff || (x.unread && x.inProfile));
      const rows = sec.rows.filter(x => see(x) || (x.lead && x.inProfile && sec.rows.some(y => x.lead.includes(y.key) && see(y))));
      if (!rows.length && !sec.more) continue;
      shown += rows.length;
      h += `<table class="items power pf"><colgroup><col class="c-pwname"><col class="c-pfnow"><col><col class="c-pwmark">${s.audit ? '<col class="c-pfone">' : ''}</colgroup>
        <thead><tr><th>${esc(sec.title)}</th><th>This PC now</th><th>In the profile</th><th>Compared</th>${s.audit ? '<th class="actions">Change now</th>' : ''}</tr></thead><tbody>`;
      for (const x of rows) {
        h += `<tr class="item" data-row="${esc(x.key)}"><td class="name"><b>${esc(x.name)}</b>${x.note ? `<div class="notes">${esc(x.note)}</div>` : ''}</td><td class="pfnow">${esc(x.now)}${x.why ? `<div class="notes">${esc(x.why)}</div>` : ''}</td><td>${x.control}</td>
          <td>${x.info ? '' : x.away ? '<span class="pill none" title="This PC does not have it, so nothing changes here">Not used here</span>' : x.unread && x.inProfile ? '<span class="pill partial" title="The scan could not read this setting on this PC">Not checked</span>' : s.audit && x.diff ? '<span class="pill other" title="This PC has it differently">Differs</span>' : x.diff && x.hand ? '<span class="pill other" title="Only you can change it, in the browser. The Browser tab shows how.">By hand</span>' : x.diff ? '<span class="pill other" title="Applying the profile changes this on this PC">Changes</span>' : x.inProfile ? '<span class="pill applied" title="This PC already has it">Same</span>' : ''}</td>${s.audit ? `<td class="actions">${pfOneButton(x)}</td>` : ''}</tr>`;
      }
      if (sec.notes && sec.notes.length) h += `<tr><td colspan="${s.audit ? 5 : 4}" class="notes">${sec.notes.map(esc).join('<br>')}</td></tr>`;
      h += '</tbody></table>';
    }
    if (!shown) h += `<div class="empty">${s.show === 'diff' ? s.audit ? 'Nothing differs. Untick Only what differs to see all that was compared.' : 'Nothing differs. Choose Everything in the profile above to see or change what it holds.' : 'Nothing here yet. Choose All settings above to add some.'}</div>`;
    $('#pfRows').innerHTML = h;
    if (s.audit) {   // to read only: the choices become words
      $$('#pfRows select').forEach(e => { const t = document.createElement('span'); t.textContent = e.selectedOptions.length ? e.selectedOptions[0].textContent : ''; e.replaceWith(t); });
      const page = $('#pfPage');
      if (page) { const t = document.createElement('code'); t.textContent = page.value; page.parentElement.replaceWith(t); }
    }
    $('main').scrollTop = top;
    if (focus) { const e = $$('#pfRows [data-pf]').find(x => x.dataset.pf === focus); if (e) e.focus({ preventScroll: true }); }
  }

  // Put the draft into a profile of the library.
  function pfStore(p) {
    const d = pfClone(state.prof.draft), items = d.items.filter(id => itemById(id));
    Object.assign(p, { items, off: d.off.filter(id => items.includes(id)) });
    delete p.power; delete p.browser; delete p.page; delete p.pageIn;
    if (d.power) p.power = Transfer.cleanSetups([{ id: 'x', name: 'x', values: d.power }], randId)[0].values;
    if (d.browser) p.browser = Transfer.cleanSetups([{ id: 'x', name: 'x', values: d.browser }], randId, 'browser')[0].values;
    if (typeof d.page === 'string') p.page = toOneDrive(d.page.trim());
    if (p.page && Array.isArray(d.pageIn)) p.pageIn = d.pageIn.slice();
    Object.assign(state.prof, { id: p.id, draft: pfClone(p), base: pfSig(p), pagePicked: false });
  }
  async function pfSave() {
    const p = profileById(state.prof.id);
    pfStore(p);
    await saveConfig();
    renderProfiles();
    toast(`Saved "${p.name}". Nothing on this PC has changed.`);
  }
  async function pfSaveAs() {
    const dlg = confirmDialog('Save as new profile', `<p>Keep what the table shows as another profile. <b>${esc(state.prof.draft.name)}</b> stays as it was saved.</p><label>Name<input id="pfAsName" maxlength="80" value="${esc((state.prof.draft.name + ' copy').slice(0, 80))}"></label>`, 'Save');
    $('#pfAsName').select();
    if (!(await dlg)) return;
    const name = $('#pfAsName').value.trim().slice(0, 80);
    if (!name) return;
    if (state.config.profiles.some(x => x.name.toLowerCase() === name.toLowerCase())) { toast(`There is already a profile called "${name}".`, 'error'); return; }
    const p = { id: newProfileId(), name, description: state.prof.draft.description || '' };
    pfStore(p);
    state.config.profiles.push(p);
    await saveConfig();
    renderProfiles();
    toast(`Saved the profile "${name}". It is open now.`);
  }

  // The library items a profile would change on this PC: [{ item, to }].
  function profileJobs(p) {
    const jobs = [], rows = familyRows(), done = new Set();
    for (const id of p.items) {
      const it = itemById(id);
      if (!it) continue;
      const row = rows.get(id);
      if (row) {   // one change, however many of its items the profile names
        const c = familyHeld(row, p), now = familyNow(row);
        if (!done.has(row) && c && !(now && now.cur === c)) jobs.push({ item: c.pairs[0].item, to: c.pairs[0].to });
        done.add(row);
        continue;
      }
      const to = hasOff(it) && p.off.includes(id) ? 'off' : 'on';
      const st = state.status[id];
      const already = st && (hasOff(it) && st.state ? st.state === to : to === 'on' && st.status === 'applied');
      if (!already) jobs.push({ item: it, to });
    }
    return jobs;
  }
  // The Browser tab's values with the profile's on top: { form, note }.
  function profileBrowserForm(p) {
    const { form, note } = brFormFromValues(p.browser || {});
    // Web links already open in that browser: nothing to change, even if this app does not keep it yet.
    const r = state.br.read;
    if (!state.br.base.browser && form.browser === brKindOf(r, r.current.http && r.current.http.progId)) form.browser = '';
    if (typeof p.page === 'string' && (!p.page || pfPageIn(p).includes('firefox'))) { form.page = fromOneDrive(p.page); form.firefox = !!p.page; }
    return { form, note };
  }

  // ---- Audit: apply one row. The part of the profile a row stands for, as a profile of its own.
  function pfPart(key) {
    const d = state.prof.draft, at = key.indexOf(':'), kind = key.slice(0, at), rest = key.slice(at + 1);
    const p = { id: d.id, name: d.name, items: [], off: [] };
    if (kind === 'item') { const row = rowOf(rest), mine = x => (row ? row.items.some(i => i.id === x) : x === rest); p.items = d.items.filter(mine); p.off = d.off.filter(mine); }
    else if (kind === 'power') { const k = rest === 'sleep' ? 'standby' : rest; p.power = { [k]: pfClone(d.power[k]) }; }
    else if (rest === 'browser') p.browser = { browser: d.browser.browser };
    else if (rest.startsWith('quiet.')) { const k = rest.slice(6); p.browser = { quiet: { [k]: d.browser.quiet[k] } }; }
    else { p.page = d.page; if (d.page) p.pageIn = ['firefox']; }
    return p;
  }
  // What a row says depends on Standby mode when it follows it, so Standby mode goes first.
  function pfWaits(key) {
    const v = state.prof.draft.power, k = key.slice(6);
    if (!key.startsWith('power:') || !v || !v.standby || v.standby === state.pw.base.standby) return false;
    return ['sleep', 'standbyAfter', 'menu', 'altF4'].includes(k) || (['powerButton', 'sleepButton', 'lid'].includes(k) && pwHasStandby(v[k]));
  }
  function pfOneButton(x) {
    if (x.info || x.away || x.unread || !x.diff) return '';
    if (x.hand) return `<button class="small" data-pfhand="${esc(x.key.slice(4))}" title="Only you can change it, in the browser. This opens the steps on the Browser tab.">Set it up...</button>`;
    if (pfWaits(x.key)) return '<span class="notes" title="What this row means depends on Standby mode, so apply that row first">After Standby mode</span>';
    const locked = !x.key.startsWith('item:') && !state.info.isAdmin;
    return `<button class="small" data-pfone="${esc(x.key)}" data-name="${esc(x.name)}" aria-label="Apply ${esc(x.name)}" ${locked ? 'disabled' : ''} title="${locked ? 'Needs the app to run as administrator: restart it with Start.cmd' : 'Set only this on this PC now, as the profile has it'}">Apply</button>`;
  }
  // The steps for Edge or Chrome, with the page of the profile.
  async function pfHand(kind) {
    state.br.form.page = fromOneDrive(state.prof.draft.page);
    state.br.steps = '';
    showTab('browser');
    await brSteps(kind);
    renderBrowserTab();
    const e = $('.brsteps');
    if (e) e.scrollIntoView({ block: 'center' });
  }

  // Everything applying a profile would change on this PC: { jobs, pw, br, notes, pageWarn }.
  async function profilePlan(p) {
    const out = { jobs: profileJobs(p), pw: [], br: [], notes: [], pageWarn: '' };
    const gone = p.items.filter(id => !itemById(id)).length;
    if (gone) out.notes.push(`${plural(gone, 'setting')} in the profile ${gone === 1 ? 'is' : 'are'} no longer in your library and ${gone === 1 ? 'is' : 'are'} left out.`);
    if (p.power && state.pw) {
      const { form, note } = pwFormFromValues(p.power);
      if (note) out.notes.push(note);
      let planRead = state.pw.read;
      if (form.plan !== state.pw.read.active) planRead = await api('GET', '/api/power/tab?scheme=' + encodeURIComponent(form.plan));
      out.pw = pwPlanOps(form, planRead).items;
    }
    if ((p.browser || typeof p.page === 'string') && state.br) {
      const { form, note } = profileBrowserForm(p);
      if (note) out.notes.push(note);
      if (p.page) {
        const at = fromOneDrive(p.page), left = state.br.read.browsers.filter(b => b.kind !== 'firefox' && pfPageIn(p).includes(b.kind)).filter(b => { const u = brUses(state.br.read, b.kind, at); return !(u.start && u.home); });
        if (left.length) out.notes.push(`${left.map(b => b.name).join(' and ')} ${left.length === 1 ? 'takes its' : 'take their'} start page only from you. The Browser tab shows how to set it.`);
      }
      if (p.page && form.firefox) {
        const page = form.page;
        if (page.startsWith(ONEDRIVE_VAR)) out.pageWarn = `This PC has no OneDrive folder, so the start page ${p.page} cannot be found.`;
        else if (page && !isWebAddress(page)) {
          const c = await api('POST', '/api/browser/check', { page });
          if (!c.ok) out.pageWarn = c.message;
        }
      }
      out.br = brPlanOps(form).items;
    }
    return out;
  }

  // one: { key, name } of a single row of the audit. It asks only when there is something to decide.
  async function applyProfile(p, one) {
    if (!(await lastScan())) return;
    const plan = await busy('Comparing the profile with this PC...', () => profilePlan(p));
    if (!plan) return;
    const { jobs, pw, br, notes, pageWarn } = plan;
    if (!jobs.length && !pw.length && !br.length) { toast(one ? `${state.info.machine} already has "${one.name}" as the profile does.` : (notes.length ? `Apply has nothing to change on ${state.info.machine}.\n` + notes.join('\n') : `${state.info.machine} already matches "${p.name}".`)); return; }
    const admin = state.info.isAdmin;
    const folderJobs = jobs.filter(j => opsFor(j.item, j.to).some(isFolder));
    let plans = [], policy = null;
    if (folderJobs.length) {
      const pr = await busy('Looking at the folders on this PC...', () => api('POST', '/api/folders/plan', { items: folderJobs.map(j => Object.assign({}, j.item, { applyState: j.to })) }));
      if (!pr) return;
      plans = pr.plans || []; policy = pr.policy;
    }
    const line = (key, html, on, off) => `<label class="inline trline"><input type="checkbox" data-pfline="${esc(key)}" ${on && !off ? 'checked' : ''} ${off ? 'disabled' : ''}>${html}</label>`;
    const section = (title, lines) => (lines.length ? `<h3 class="fphead">${title}</h3>` + lines.join('') : '');
    const brName = it => {
      if (it.id === 'brw-default') { const a = it.ops[0].assoc[0]; return `Default browser: <b>${esc(a ? a.app : '')}</b>`; }
      if (it.id === 'brw-pages') return esc(it.name);
      return 'Reminders to make a browser the default';
    };
    const dels = jobs.filter(j => opsFor(j.item, j.to).some(o => o.action === 'deleteKey'));
    let body = (one ? `<p>Set only <b>${esc(one.name)}</b> on <b>${esc(state.info.machine)}</b>, as the profile <b>${esc(p.name)}</b> has it.</p>`
      : `<p>Make <b>${esc(state.info.machine)}</b> match the profile <b>${esc(p.name)}</b>. Untick anything you want to leave as it is.</p>`) +
      (state.prof && p === state.prof.draft && pfDirty() ? '<p class="muted">This includes the changes you have not saved to the profile.</p>' : '') +
      section('Library, Folders and PATH', jobs.map(j => line('lib:' + j.item.id, esc(shownName(j.item)) + (hasOff(j.item) ? `: <b>${esc(stateWord(j.item, j.to))}</b>` : ''), true))) +
      section('Power', pw.map(it => line('pw:' + it.id, esc(it.name), true, !admin))) +
      section('Browser', br.map(it => line('br:' + it.id, brName(it), !(it.id === 'brw-pages' && pageWarn), !admin) +
        (it.id === 'brw-pages' && pageWarn ? `<div class="notes st warn">${esc(pageWarn)} It is left out unless you tick it.</div>` : '')));
    if (!admin && (pw.length || br.length)) body += '<p class="muted">The app is not running as administrator, so it cannot change Power and Browser. Restart it with Start.cmd and approve the prompt.</p>';
    if (notes.length) body += `<ul class="warnlist">${notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>`;
    if (dels.length) body += `<div class="banner bad">${dels.map(j => esc(j.item.name)).join(', ')}: deletes whole registry keys. A backup .reg is exported first.</div>`;
    if (plans.length) body += folderPlansHtml(plans, policy);
    body += '<p class="muted">What this PC has now is saved first, so Undo on each tab can put it back.</p>';
    const ask = !one || folderJobs.length || dels.length || pageWarn || jobs.length + pw.length + br.length > 1;
    if (ask && !(await confirmDialog(one ? `Apply "${one.name}"` : `Apply "${p.name}"`, body, 'Apply'))) return;
    const ticked = ask ? new Set($$('#cfBody [data-pfline]').filter(x => x.checked).map(x => x.dataset.pfline))
      : new Set([].concat(jobs.map(j => 'lib:' + j.item.id), pw.map(x => 'pw:' + x.id), br.map(x => 'br:' + x.id)));
    const fileAction = {};
    if (ask) $$('#cfBody [data-fileact]').forEach(s => { fileAction[s.dataset.fileact] = s.value; });
    const items = jobs.filter(j => ticked.has('lib:' + j.item.id))
      .map(j => Object.assign({}, j.item, { applyState: j.to }, fileAction[j.item.id] ? { fileAction: fileAction[j.item.id] } : {}));
    // A power part that needs hibernation goes only with it.
    const pwOn = pw.filter(it => ticked.has('pw:' + it.id));
    items.push(...pwOn.filter(it => !it.needs || pwOn.some(x => x.id === it.needs)));
    items.push(...br.filter(it => ticked.has('br:' + it.id)));
    if (!items.length) return;
    const r = await busy(`Applying "${p.name}"...`, () => api('POST', '/api/apply', { items }));
    if (!r) return;
    const failed = r.results.filter(x => !x.ok);
    for (const x of r.results) if (x.status) keepStatus(x.id, x.status);
    await refreshUndo();
    if (one && state.prof) state.prof.touched.add(one.key);   // stays in the list, so you see it match
    await scanPc(false);
    const names = Object.fromEntries(items.map(i => [i.id, shownName(i)]));
    const next = { explorer: 'Restart Explorer (or sign out) for some changes to show.', signout: 'Sign out and back in for some changes to take effect.', reboot: 'Restart the PC so every change counts.' }[r.requires] || '';
    $('#profResult').innerHTML = (failed.length ? `<div class="banner bad"><div><b>${failed.length} of ${items.length} parts had errors.</b><ul>${failed.map(x => `<li>${esc(names[x.id] || x.id)}: ${x.errors.map(esc).join('; ')}</li>`).join('')}</ul></div></div>` : '') +
      (items.length > failed.length ? `<div class="banner ok"><div>Applied ${one ? `"${esc(one.name)}"` : `${plural(items.length - failed.length, 'part')} of "${esc(p.name)}"`}. ${esc(next)}${r.requires === 'explorer' ? ' <button class="small" data-explorer>Restart Explorer now</button>' : ''}</div><span class="spacer"></span><button class="link" data-pflog="${esc(r.log)}">view log</button><button class="link" data-pfclose>dismiss</button></div>` : '');
    if (one) {   // the banner may be out of sight above the table
      const tab = one.key.startsWith('power:') ? 'Power' : !one.key.startsWith('item:') ? 'Browser' : isFolderItem(itemById(one.key.slice(5))) ? 'Folders' : 'Library';
      if (failed.length) toast(failed.map(x => `${names[x.id] || x.id}: ${x.errors.join('; ')}`).join('\n'), 'error');
      else toast(`Applied "${one.name}". ${next}${next ? ' ' : ''}${isPathItem(itemById(one.key.slice(5))) ? 'You can switch it back on the PATH tab.' : tab === 'Library' && hasOff(itemById(one.key.slice(5))) ? 'You can switch it back on the Library tab.' : `Undo is on the ${tab} tab.`}`);
    }
  }

  // ---- automatic backups: config\backups, one a day, made before the first change of the day (Server.ps1)
  async function loadBackups() {
    const box = $('#bkView');
    let r;
    try { r = await api('GET', '/api/config/backups'); } catch (e) { box.textContent = e.message; return; }
    const files = r.files || [];
    box.innerHTML = `<p>On each day you change your library, a copy of it as it was before the first change is kept in <code>${esc(r.dir)}</code>. The ${esc(String(r.keep))} newest stay.</p>` +
      (files.length ? `<div class="row">${files.map(f => `<button class="small" data-bkopen="${esc(f.name)}" title="Open it to see what is in it and import what you want back">${esc(f.day)}</button>`).join('')}</div>` : '<p class="muted">None yet.</p>');
  }
  async function openBackup(name) {
    try {
      const text = await api('GET', '/api/config/backups/file?name=' + encodeURIComponent(name));
      $('#trFile').value = '';
      showTransfer(Transfer.read(typeof text === 'string' ? text : JSON.stringify(text), randId), '');
      $('#trInfo').textContent = 'Automatic backup ' + name;
    } catch (e) { toast(e.message, 'error'); }
  }

  // ------------------------------------------------------------------ folders
  // Each user folder is a library item (type 'folder'): On = redirect it to its target, Off = back to the
  // Windows default. The target is usually "%ROOT%\<name>"; %ROOT% is settings.folderRoot.
  const folderItemFor = key => state.config.items.find(i => i.type === 'folder' && i.ops.some(o => isFolder(o) && o.folder === key));
  const folderOp = it => it.ops.find(isFolder);

  function newFolderItem(key) {
    const label = folderLabel(key);
    return {
      id: 'fld-' + key.toLowerCase(), type: 'folder', name: `Redirect the ${label} folder`, category: 'Folder locations', requires: 'signout',
      notes: `Changes where Windows keeps your ${label} folder.`,
      details: {
        does: `Points ${label} at another place, such as OneDrive or a second drive, for every app that uses it. Set the target on the Folders tab.`,
        on: `${label} points at the target set on the Folders tab.`,
        off: `${label} points at %USERPROFILE%\\${label}.`,
        default: `%USERPROFILE%\\${label}, unless OneDrive backup has moved it.`,
        works: 'Windows 10 and 11.',
        effects: 'Applying asks whether to move, copy or leave the files already there, and never overwrites a file. Undo changes the location back but does not move files back.' +
          (THIS_PC_SHORTCUTS.includes(key) ? ` This does not change whether ${label} is listed under This PC; for that, use "${label} under This PC".` : '')
      },
      ops: [{ action: 'folder', folder: key, path: `%ROOT%\\${label}` }],
      offOps: [{ action: 'folder', folder: key, path: `%USERPROFILE%\\${label}` }]
    };
  }

  // Split a target template into what the row shows: under the root (name only) or a full path, and per PC.
  function splitTarget(path) {
    let p = String(path || '');
    const perPc = p.endsWith(PER_PC);
    if (perPc) p = p.slice(0, -PER_PC.length);
    const under = /^%ROOT%\\/i.test(p);
    return { under, perPc, text: under ? p.replace(/^%ROOT%\\/i, '') : p };
  }
  function joinTarget(under, text, perPc) {
    let p = String(text || '').trim().replace(/[\\/]+$/, '');
    if (under) p = '%ROOT%\\' + p.replace(/^[\\/]+/, '');
    return p + (perPc ? PER_PC : '');
  }

  async function loadFolders(recheck) {
    try { state.folders = await api('GET', '/api/folders'); } catch (e) { toast(e.message, 'error'); return; }
    const items = FOLDERS.map(f => folderItemFor(f[0])).filter(Boolean);
    if (recheck && items.length) { try { await checkStatus(items); } catch (e) { toast(e.message, 'error'); } }
    renderFolders();
  }

  function renderFolders() {
    const f = state.folders;
    const box = $('#folderView');
    if (!f) { box.innerHTML = '<div class="empty">Reading this PC\'s folders...</div>'; return; }
    const cur = {};
    for (const x of f.folders || []) cur[x.folder] = x;
    const root = state.config.settings.folderRoot || '';
    let h = `<div class="card">
      <div class="row"><label class="inline grow">Folder root <input id="fdRoot" class="mono grow" spellcheck="false" value="${esc(root)}" placeholder="%OneDrive%\\Data"></label>
      <button id="fdRootSave" class="strong">Save root</button></div>
      <div class="muted small">${f.rootError ? `<span class="bad-text">${esc(f.rootError)}</span>` : f.rootFull ? `On this PC: <code>${esc(f.rootFull)}</code>` : 'No root set yet.'}
        &nbsp; Profile: <code>${esc(f.profile)}</code>${f.oneDrive ? ` &nbsp; OneDrive: <code>${esc(f.oneDrive)}</code>` : ''}</div>
      <p class="hint">The root and the targets can use <code>%OneDrive%</code>, <code>%USERPROFILE%</code>, <code>%USERNAME%</code> and <code>%MACHINE%</code> (this PC's name). They are worked out on each PC, so the same library works on all your machines. Tick <b>Per PC</b> to give a folder a separate copy on each PC (for example <i>Desktop - ${esc(state.info.machine)}</i>).</p>
    </div>`;
    if (f.policy) h += `<div class="banner warn" style="margin:0 0 12px">${esc(f.policy)}</div>`;
    h += `<table class="items folders"><colgroup><col class="c-fname"><col class="c-now"><col><col class="c-st"><col class="c-fact"></colgroup>
      <thead><tr><th>Folder</th><th>Now on this PC</th><th>Redirect to</th><th>Status</th><th class="actions">Change</th></tr></thead><tbody>`;
    for (const [key, label] of FOLDERS) {
      const it = folderItemFor(key);
      const now = cur[key] ? cur[key].current : '';
      if (!it) {
        h += `<tr class="item"><td class="name">${esc(label)}</td><td class="mono small">${esc(now)}</td>
          <td class="muted">Not set up</td><td></td><td class="actions"><button class="small" data-fadd="${esc(key)}">Set up</button></td></tr>`;
        continue;
      }
      const st = state.status[it.id];
      const op = folderOp(it);
      const t = splitTarget(op.path);
      const s0 = st && st.ops && st.ops[0];
      const resolved = s0 && s0.current ? (s0.status === 'error' ? `<div class="bad-text small">${esc(s0.message)}</div>` : `<div class="muted small mono">&rarr; ${esc(s0.current.target)}</div>`) : '';
      h += `<tr class="item" data-id="${esc(it.id)}"><td class="name">${esc(label)}</td>
        <td class="mono small">${esc(now)}</td>
        <td><div class="ftarget">
          <select class="small" data-fmode="${esc(it.id)}"><option value="root" ${t.under ? 'selected' : ''}>Root \\</option><option value="full" ${t.under ? '' : 'selected'}>Full path</option></select>
          <input class="mono grow" data-fpath="${esc(it.id)}" spellcheck="false" value="${esc(t.text)}">
          <label class="inline small" title="Append &quot;${esc(PER_PC)}&quot; so each PC gets its own folder"><input type="checkbox" data-fperpc="${esc(it.id)}" ${t.perPc ? 'checked' : ''}>Per PC</label>
        </div>${resolved}</td>
        <td>${statusPill(it, st)}</td>
        <td class="actions">${toggleHtml(it, st)}<button class="small undo" data-fundo="${esc(it.id)}" ${state.undoIds.has(it.id) ? '' : 'disabled'} title="Point Windows at the place this folder had before this app first changed it. Files do not move.">Undo</button><button class="small ghost danger" data-del="${esc(it.id)}" title="Take this row's target out of your library. The folder and its files stay where they are.">Remove</button></td></tr>`;
    }
    h += '</tbody></table>';
    h += '<p class="muted small">On redirects the folder; Off puts it back in the user profile. Applying asks what to do with the files already in the old folder. Signing out and back in makes every app pick up the change. Profiles include these folders.</p>' +
      '<p class="muted small">Redirecting changes where a folder is stored, not what File Explorer shows. To hide the Desktop, Documents, Downloads, Music, Pictures or Videos shortcuts under This PC, use the "Remove ... from This PC" items in the Library (category File Explorer: This PC shortcuts). The two work independently.</p>';
    box.innerHTML = h;
  }

  async function saveFolderTarget(id) {
    const it = itemById(id);
    if (!it) return;
    const mode = $(`[data-fmode="${id}"]`).value;
    const text = $(`[data-fpath="${id}"]`).value;
    const perPc = $(`[data-fperpc="${id}"]`).checked;
    if (!text.trim()) { toast('Enter a folder name or path.', 'error'); return; }
    folderOp(it).path = joinTarget(mode === 'root', text, perPc);
    delete state.status[it.id];
    await saveConfig();
    try { await checkStatus([it]); } catch (e) { toast(e.message, 'error'); }
    renderFolders();
  }

  // ------------------------------------------------------------------ PATH
  // Each folder is a library item (type 'path'): On = add it at the end of PATH, Off = take out the entry
  // this app added. The rest of PATH is only listed, never edited.
  const pathOp = it => it.ops.find(isPath);

  function newPathItem(plan) {
    const what = plan.program ? plan.program.replace(/\.[^.]+$/, '') : plan.dir.split('\\').filter(Boolean).pop();
    const op = mode => ({ action: 'path', mode, scope: plan.scope, dir: plan.template });
    const sys = plan.scope === 'machine';
    return {
      id: newItemId(), type: 'path', name: 'Add ' + what + ' to PATH' + (sys ? ' (System)' : ''), category: 'Command-line PATH', requires: 'none',
      notes: 'Runs programs in ' + plan.template + ' from any command prompt.',
      details: {
        does: 'Adds ' + plan.template + ' at the end of the ' + scopeLabel(plan.scope) + ', so programs in it can be run by name' + (sys ? ' by every user of the PC.' : '.'),
        on: 'The folder is in PATH.',
        off: 'The folder is taken out of PATH, but only if this app added it on this PC.',
        default: 'Not in PATH.',
        works: 'Windows 10 and 11.',
        effects: 'Windows that are already open keep the old PATH. If a folder earlier in PATH has a program with the same name, Windows runs that one. The folder must exist on the PC.'
      },
      ops: [op('add')], offOps: [op('remove')]
    };
  }

  function renderPath() {
    const box = $('#pathView');
    const p = state.path;
    if (!p) { box.innerHTML = '<div class="empty">Reading PATH on this PC...</div>'; return; }
    const items = state.config.items.filter(i => i.type === 'path').sort((a, b) => a.name.localeCompare(b.name));
    let h = '';
    if (items.length) {
      h += '<table class="items paths"><colgroup><col class="c-pname"><col><col class="c-pscope"><col class="c-st"><col class="c-pact"></colgroup><thead><tr><th>In your library</th><th>Folder</th><th>PATH</th><th>Status</th><th class="actions">Change</th></tr></thead><tbody>';
      for (const it of items) {
        const st = state.status[it.id];
        const op = pathOp(it);
        const s0 = st && st.ops && st.ops[0];
        const cur = s0 && s0.current;
        const note = s0 && s0.status === 'error' ? s0.message : cur && !cur.folderExists ? 'This folder was not found on this PC.' : '';
        h += '<tr class="item"><td class="name">' + esc(it.name) + '</td><td class="mono small">' + esc(op.dir) +
          (cur && cur.target && cur.target !== op.dir ? '<div class="muted">&rarr; ' + esc(cur.target) + '</div>' : '') + (note ? '<div class="bad-text">' + esc(note) + '</div>' : '') + '</td>' +
          '<td class="meta">' + (op.scope === 'machine' ? 'System' : 'User') + '</td><td>' + statusPill(it, st) + '</td>' +
          '<td class="actions">' + toggleHtml(it, st) + '<button class="small ghost danger" data-del="' + esc(it.id) + '">Delete</button></td></tr>';
      }
      h += '</tbody></table>';
    }
    h += '<h3 class="fphead">PATH on this PC <span class="muted small">- read-only. Windows looks in the System folders first, then the User folders, and runs the first match.</span></h3>';
    for (const s of ['machine', 'user']) {
      const x = p[s];
      const flagged = x.entries.filter(e => !e.exists || e.duplicateOf).length;
      h += '<table class="items paths"><colgroup><col><col class="c-pflag"></colgroup><thead><tr><th>' + esc(x.label) + '<span class="count">' + x.entries.length + (flagged ? ', ' + flagged + ' flagged' : '') + '</span></th><th>Notes</th></tr></thead><tbody>';
      if (x.error) h += '<tr><td colspan="2" class="bad-text">' + esc(x.error) + '</td></tr>';
      else if (!x.entries.length) h += '<tr><td colspan="2" class="muted">Empty</td></tr>';
      for (const e of x.entries) {
        const tags = [];
        if (e.itemId) tags.push('<span class="tag undo">added by this app</span>');
        if (!e.full) tags.push('<span class="tag">empty entry</span>');
        else if (!e.exists) tags.push('<span class="tag warn">folder not found</span>');
        if (e.duplicateOf) tags.push('<span class="tag warn">duplicate</span>');
        if (e.itemId && !itemById(e.itemId)) tags.push('<button class="small" data-prm="' + esc(e.itemId) + '">Remove</button>');
        h += '<tr><td class="mono small">' + esc(e.raw) + (e.full && e.full !== e.raw.replace(/\\$/, '') ? '<div class="muted">&rarr; ' + esc(e.full) + '</div>' : '') + '</td><td>' + tags.join(' ') + '</td></tr>';
      }
      h += '</tbody></table>';
    }
    h += '<p class="muted small">Flags are for information: a missing folder may be on a drive that is not connected. To edit entries this app did not add, search Windows for <b>Edit the system environment variables</b>.</p>';
    box.innerHTML = h;
  }

  async function addToPath() {
    const path = $('#paPath').value.trim();
    const scope = $('#paScope').value;
    if (!path) { toast('Enter a folder or program, or click Browse.', 'error'); return; }
    if (scope === 'machine' && !state.info.isAdmin) { toast('Changing the System PATH needs administrator rights. Restart the app with Start.cmd and approve the prompt, or use the User PATH.', 'error'); return; }
    const plan = await busy('Checking the folder...', () => api('POST', '/api/path/plan', { path, scope }));
    if (!plan) return;
    if (plan.error) { toast(plan.error, 'error'); return; }
    if (plan.already) { toast(plan.dir + ' is already in the ' + scopeLabel(plan.already) + '. Nothing to add.'); return; }
    const progs = plan.programs;
    let body = '<p>Add this folder at the end of the <b>' + esc(scopeLabel(scope)) + '</b> on <b>' + esc(state.info.machine) + '</b>?</p><p class="mono">' + esc(plan.dir) + '</p>';
    if (progs.length) body += '<p class="muted">Programs in it: ' + progs.slice(0, 8).map(esc).join(', ') + (progs.length > 8 ? ' and ' + (progs.length - 8) + ' more' : '') + '</p>';
    for (const w of plan.warnings) body += '<div class="banner warn">' + esc(w) + '</div>';
    if (plan.conflicts.length) {
      body += '<div class="banner warn"><div><b>The same program name is already in PATH.</b><ul>' + plan.conflicts.slice(0, 8).map(c => '<li>' + esc(c.program) + ': ' +
        (c.wins === 'new' ? 'the one in this folder would run instead of ' : 'Windows will keep running ') + '<code>' + esc(c.other) + '</code></li>').join('') +
        (plan.conflicts.length > 8 ? '<li>...and ' + (plan.conflicts.length - 8) + ' more</li>' : '') + '</ul></div></div>';
    }
    body += '<p class="muted">It is also saved to your library, so you can turn it on from your other PCs.</p>';
    if (!(await confirmDialog('Add to PATH', body, 'Add to PATH'))) return;
    const sig = it => { const o = pathOp(it); return o.scope + '|' + o.dir.toLowerCase(); };
    const want = scope + '|' + plan.template.toLowerCase();
    let it = state.config.items.find(i => i.type === 'path' && sig(i) === want);
    if (!it) {
      it = newPathItem(plan);
      state.config.items.push(it);
      await saveConfig();
    }
    $('#paPath').value = '';
    await runApply([{ item: it, to: 'on' }]);
  }

  async function browsePath() {
    const r = await busy('Choose a program in the Windows file picker...', () => api('POST', '/api/path/browse'));
    if (r && r.path) { $('#paPath').value = r.path; $('#btnPaAdd').focus(); }
  }

  // An entry this app added whose library item has been deleted: remove it using its undo record.
  async function removePathEntry(id) {
    const r = await busy('Removing from PATH...', () => api('POST', '/api/undo', { ids: [id], items: [] }));
    if (!r) return;
    const bad = r.results.filter(x => !x.ok);
    toast(bad.length ? bad[0].errors.join('; ') : 'Removed from PATH.', bad.length ? 'error' : '');
    await refreshUndo();
    scanPc(false);
  }

  // ------------------------------------------------------------------ power
  // One table for how this PC rests and saves power, filled in with what Windows does now (GET /api/power/tab).
  // Apply changes only what differs, through the normal Apply as built-in items (ids pwr-*) that are never in the
  // library, so Undo and the logs work as everywhere else. Lock on = Windows policy values (every plan, greyed out in
  // Settings); lock off = the power plan's values, and the policy values this tab manages are taken away.
  const PW = {
    ids: ['pwr-plan', 'pwr-mode', 'pwr-hibernate', 'pwr-standby', 'pwr-menu', 'pwr-altf4', 'pwr-other'],
    policyKey: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Power\\PowerSettings',
    menuKey: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FlyoutMenuSettings',
    menuPolicyKey: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Windows\\Explorer',
    altF4Key: 'HKCU\\SOFTWARE\\Policies\\Microsoft\\Windows\\Explorer',
    fastKey: 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Power',
    attrKey: 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Power\\PowerSettings\\238c9fa8-0aad-41ed-83f4-97be242c8f20\\7bc4a2f9-d8fc-4469-b07b-33eb785aaca0',
    // Settings that go with Standby mode: they wait for hibernation to work (see "needs" in Server.ps1).
    standbyKeys: ['STANDBYIDLE', 'HIBERNATEIDLE', 'ALLOWSTANDBY', 'PBUTTONACTION', 'SBUTTONACTION', 'LIDACTION'],
    // Rows that follow Standby mode when it changes.
    follows: ['standbyAfter', 'sleep', 'powerButton', 'sleepButton', 'lid', 'menu', 'altF4']
  };
  const PW_TIMES = [0, 1, 2, 3, 5, 10, 15, 20, 25, 30, 45, 60, 90, 120, 180, 240, 300, 360];
  const PW_ACTION = { sleep: 1, hibernate: 2 };   // Windows' numbers for what the lid and the buttons do
  const PW_MODE = { sleep: 'Sleep', hibernate: 'Hibernate', mixed: 'Mixed' };
  const pwSides = () => (state.pw.read.caps.battery ? ['ac', 'dc'] : ['ac']);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  // A row whose plugged-in and on-battery values differ holds { ac, dc }; otherwise one value for both.
  const pwSplit = x => x !== null && typeof x === 'object';
  const pwHasStandby = x => x === 'standby' || (pwSplit(x) && (x.ac === 'standby' || x.dc === 'standby'));

  // What Windows uses for a setting: its policy value if there is one, otherwise the plan's.
  function pwEff(r, key, side) {
    const s = r.settings[key];
    if (!s || !s.exists) return null;
    const p = side === 'ac' ? s.polAc : s.polDc;
    return p != null ? p : s[side];
  }
  // Hibernate when sleep is blocked, or when the PC never sleeps but does hibernate after a while.
  function pwStandbyOf(r, side) {
    if (pwEff(r, 'ALLOWSTANDBY', side) === 0) return 'hibernate';
    if (pwEff(r, 'STANDBYIDLE', side) === 0 && pwEff(r, 'HIBERNATEIDLE', side) > 0) return 'hibernate';
    return 'sleep';
  }
  function pwMenuShown(r, which) {
    const m = r.menu, pol = which === 'hib' ? m.polHib : m.polSleep, v = which === 'hib' ? m.hib : m.sleep;
    return pol != null ? pol !== 0 : v != null ? v !== 0 : which === 'sleep';
  }
  // Settings that are Windows policies now. All of them: locked. Some: partly locked.
  function pwLocked(r) {
    let n = 0, of = 0;
    for (const k of Object.keys(r.settings)) {
      const s = r.settings[k];
      if (!s.exists) continue;
      of++;
      if (s.polAc != null || s.polDc != null) n++;
    }
    return { n, of, partly: n > 0 && n < of };
  }
  const toMin = v => (v == null ? null : Math.round(v / 60));

  // The table's values from what Windows does now.
  function pwModel(r) {
    const ac = pwStandbyOf(r, 'ac'), dc = r.caps.battery ? pwStandbyOf(r, 'dc') : ac;
    const standby = ac === dc ? ac : 'mixed';
    const modeOf = side => (standby === 'mixed' ? (side === 'ac' ? ac : dc) : standby);
    const pair = (key, f) => ({ ac: f(pwEff(r, key, 'ac')), dc: f(pwEff(r, key, 'dc')) });
    const idle = side => toMin(pwEff(r, modeOf(side) === 'hibernate' ? 'HIBERNATEIDLE' : 'STANDBYIDLE', side));
    const btnSide = v => (standby !== 'mixed' && v === PW_ACTION[standby] ? 'standby' : v);
    const btn = key => { const a = pwEff(r, key, 'ac'), d = pwEff(r, key, 'dc'); return r.caps.battery && a !== d ? { ac: btnSide(a), dc: btnSide(d) } : btnSide(a); };
    const allow = side => (pwEff(r, 'ALLOWSTANDBY', side) === 0 ? 'blocked' : 'allowed');
    const mine = standby === 'hibernate' ? 'hib' : 'sleep', other = standby === 'hibernate' ? 'sleep' : 'hib';
    return {
      standby,
      standbyAfter: { ac: idle('ac'), dc: idle('dc') },
      sleep: r.caps.battery && allow('ac') !== allow('dc') ? { ac: allow('ac'), dc: allow('dc') } : allow('ac'),
      screen: pair('VIDEOIDLE', toMin), disk: pair('DISKIDLE', toMin),
      powerButton: btn('PBUTTONACTION'), sleepButton: btn('SBUTTONACTION'), lid: btn('LIDACTION'),
      menu: standby !== 'mixed' && pwMenuShown(r, mine) && !pwMenuShown(r, other) ? 'standby' : 'both',
      altF4: standby === 'hibernate' && r.altF4 === 64 ? 'standby' : 'windows',
      fastStartup: r.fastStartup === 0 ? 'off' : 'on',
      plan: r.active,
      powerMode: { ac: r.powerMode ? r.powerMode.ac : null, dc: r.powerMode ? r.powerMode.dc : null },
      wakeTimers: pair('RTCWAKE', v => v), usb: pair('USBSUSPEND', v => v),
      unattended: r.unattended === 2 ? 'shown' : 'hidden',
      lock: pwLocked(r).n > 0
    };
  }

  // Part of the scan. keep: rows you changed and have not applied, put back on top of what was read.
  async function loadPowerTab(keep) {
    const r = await api('GET', '/api/power/tab');
    const base = pwModel(r);
    const form = Object.assign(JSON.parse(JSON.stringify(base)), keep || {});
    state.pw = { read: r, plan: r, base, form, setupId: (state.pw && state.pw.setupId) || '' };
    await pwLoadPlan();
  }

  // Which rows differ from what this PC has now. Rows that follow Standby mode count as changed when it changes.
  function pwChanged(base, f) {
    const moved = f.standby !== base.standby;
    const out = new Set();
    for (const k of Object.keys(f)) if (!same(f[k], base[k]) || (moved && PW.follows.includes(k))) out.add(k);
    return out;
  }

  // Every change to make, as ops, grouped into the built-in items that Apply runs in order.
  const BR_OLD_NAME = 'Old start page settings that Edge and Chrome ignore: removed';
  // form: the values to reach (the table's, unless a profile gives others); planRead: the reading of the plan they go to.
  function pwPlanOps(form, planRead) {
    const { read: r, base } = state.pw, rp = planRead || state.pw.plan, f = form || state.pw.form;
    const ch = pwChanged(base, f);
    const mode = f.standby;
    const g = { plan: [], mode: [], hibernate: [], standby: [], menu: [], altf4: [], other: [] };
    const sides = ['ac', 'dc'];
    // What each setting should end up as. Starts as it is; rows you changed say otherwise.
    const want = {};
    for (const k of Object.keys(r.settings)) if (r.settings[k].exists) want[k] = { ac: pwEff(r, k, 'ac'), dc: pwEff(r, k, 'dc') };
    const put = (key, pair, mul) => {
      if (!want[key] || !pair) return;
      for (const s of sides) if (pair[s] != null && (s === 'ac' || r.caps.battery)) want[key][s] = pair[s] * (mul || 1);
      if (!r.caps.battery && pair.ac != null && PW.standbyKeys.includes(key) && key !== 'STANDBYIDLE' && key !== 'HIBERNATEIDLE') want[key].dc = pair.ac * (mul || 1);
    };
    if (mode !== 'mixed') {
      if (ch.has('standbyAfter')) {
        if (mode === 'hibernate') { put('HIBERNATEIDLE', f.standbyAfter, 60); put('STANDBYIDLE', { ac: 0, dc: 0 }); }
        else {
          put('STANDBYIDLE', f.standbyAfter, 60);
          // Coming from Hibernate: its idle timer would still hibernate the PC.
          if (base.standby === 'hibernate') put('HIBERNATEIDLE', { ac: 0, dc: 0 });
        }
      }
      const sv = x => (x === 'blocked' ? 0 : 1);
      if (ch.has('sleep')) put('ALLOWSTANDBY', pwSplit(f.sleep) ? { ac: sv(f.sleep.ac), dc: sv(f.sleep.dc) } : { ac: sv(f.sleep), dc: sv(f.sleep) });
    }
    if (ch.has('screen')) put('VIDEOIDLE', f.screen, 60);
    if (ch.has('disk')) put('DISKIDLE', f.disk, 60);
    for (const [row, key] of [['powerButton', 'PBUTTONACTION'], ['sleepButton', 'SBUTTONACTION'], ['lid', 'LIDACTION']]) {
      if (!ch.has(row)) continue;
      const act = x => (x === 'standby' ? PW_ACTION[mode] : x);
      const pair = pwSplit(f[row]) ? { ac: act(f[row].ac), dc: act(f[row].dc) } : { ac: act(f[row]), dc: act(f[row]) };
      if (pair.ac != null || pair.dc != null) put(key, pair);
    }
    if (ch.has('wakeTimers')) put('RTCWAKE', f.wakeTimers);
    if (ch.has('usb')) put('USBSUSPEND', f.usb);
    let anyPolicy = { standby: false, other: false };
    for (const k of Object.keys(want)) {
      const s = r.settings[k], grp = PW.standbyKeys.includes(k) ? 'standby' : 'other', w = want[k];
      const pol = { ac: s.polAc, dc: s.polDc };
      if (f.lock) {
        for (const side of sides) {
          if (w[side] == null || pol[side] === w[side]) continue;
          g[grp].push({ action: 'set', path: `${PW.policyKey}\\${s.setting}`, name: side === 'ac' ? 'ACSettingIndex' : 'DCSettingIndex', kind: 'DWord', data: w[side] });
          anyPolicy[grp] = true;
        }
      } else {
        const ps = rp.settings[k];
        if (ps && ps.exists) {
          const op = { action: 'power', subgroup: s.subgroup, setting: s.setting, label: s.name, ac: null, dc: null };
          for (const side of sides) if (w[side] != null && ps[side] !== w[side]) op[side] = w[side];
          if (op.ac != null || op.dc != null) g[grp].push(op);
        }
        for (const side of sides) {
          if (pol[side] == null) continue;
          g[grp].push({ action: 'deleteValue', path: `${PW.policyKey}\\${s.setting}`, name: side === 'ac' ? 'ACSettingIndex' : 'DCSettingIndex' });
          anyPolicy[grp] = true;
        }
      }
    }
    // Start's power menu.
    let show = { hib: pwMenuShown(r, 'hib'), sleep: pwMenuShown(r, 'sleep') };
    if (mode !== 'mixed' && ch.has('menu')) show = f.menu === 'both' ? { hib: true, sleep: true } : { hib: mode === 'hibernate', sleep: mode === 'sleep' };
    for (const [w, name] of [['hib', 'ShowHibernateOption'], ['sleep', 'ShowSleepOption']]) {
      const pol = w === 'hib' ? r.menu.polHib : r.menu.polSleep;
      if (f.lock) {
        if (pol == null || (pol !== 0) !== show[w]) g.menu.push({ action: 'set', path: PW.menuPolicyKey, name, kind: 'DWord', data: show[w] ? 1 : 0 });
      } else {
        const v = w === 'hib' ? r.menu.hib : r.menu.sleep;
        if ((v != null ? v !== 0 : w === 'sleep') !== show[w]) g.menu.push({ action: 'set', path: PW.menuKey, name, kind: 'DWord', data: show[w] ? 1 : 0 });
        if (pol != null) g.menu.push({ action: 'deleteValue', path: PW.menuPolicyKey, name });
      }
    }
    // The choice the Alt+F4 window starts with. Only Hibernate has a known number; otherwise Windows picks.
    if (ch.has('altF4')) {
      const v = mode === 'hibernate' && f.altF4 === 'standby' ? 64 : null;
      if (v == null && r.altF4 != null) g.altf4.push({ action: 'deleteValue', path: PW.altF4Key, name: 'PowerButtonAction' });
      if (v != null && r.altF4 !== v) g.altf4.push({ action: 'set', path: PW.altF4Key, name: 'PowerButtonAction', kind: 'DWord', data: v });
    }
    if (ch.has('fastStartup')) g.other.push({ action: 'set', path: PW.fastKey, name: 'HiberbootEnabled', kind: 'DWord', data: f.fastStartup === 'on' ? 1 : 0 });
    if (ch.has('unattended')) { g.other.push({ action: 'set', path: PW.attrKey, name: 'Attributes', kind: 'DWord', data: f.unattended === 'shown' ? 2 : 1 }); anyPolicy.other = true; }
    // The plan first: the plan's values go to whichever plan is active when they are written.
    if (f.plan !== r.active) g.plan.push({ action: 'plan', scheme: f.plan });
    // Power mode: one value for each power source; a PC without a battery gets the same on both.
    const pm = r.powerMode;
    if (pm && ch.has('powerMode')) {
      const op = { action: 'powermode', ac: null, dc: null }, dc = r.caps.battery ? f.powerMode.dc : f.powerMode.ac;
      if (f.powerMode.ac && f.powerMode.ac !== pm.ac) op.ac = f.powerMode.ac;
      if (dc && dc !== pm.dc) op.dc = dc;
      if (op.ac || op.dc) g.mode.push(op);
    }
    const h = r.hibernation;
    if (mode === 'hibernate' && (!h.on || h.reduced)) g.hibernate.push({ action: 'hibernate', on: true, type: 'full' });
    const needs = g.hibernate.length && mode === 'hibernate' ? 'pwr-hibernate' : undefined;
    const items = [];
    const add = (id, name, ops, requires, need) => { if (ops.length) items.push(Object.assign({ id, type: 'power', name, requires, ops }, need ? { needs: need } : {})); };
    add('pwr-plan', 'Power plan', g.plan, 'none');
    add('pwr-mode', 'Power mode', g.mode, 'none');
    add('pwr-hibernate', 'Hibernation', g.hibernate, 'none');
    add('pwr-standby', 'Standby mode, buttons and lid', g.standby, anyPolicy.standby ? 'reboot' : 'none', needs);
    add('pwr-menu', 'Power menu in Start', g.menu, 'explorer', needs);
    add('pwr-altf4', 'Alt+F4 window', g.altf4, 'signout', needs);
    add('pwr-other', 'Screen, hard disks, wake timers, USB and Fast Startup', g.other, anyPolicy.other ? 'reboot' : 'none');
    // The rows to mark: what you changed, and what does something else now because Standby mode changed.
    const marks = new Set(Array.from(ch).filter(k => !same(f[k], base[k]) || k === 'standbyAfter' || k === 'menu' || pwHasStandby(f[k])));
    return { items, changed: marks };
  }

  // ---- drawing the Power tab
  function pwTimeLabel(n) {
    if (n == null) return 'Unknown';
    if (n === 0) return 'Never';
    return n >= 60 && n % 60 === 0 ? `${n / 60} hour${n === 60 ? '' : 's'}` : `${n} min`;
  }
  function pwTimeSelect(field, side, v, disabled) {
    const list = PW_TIMES.includes(v) || v == null ? PW_TIMES : PW_TIMES.concat(v).sort((a, b) => a - b);
    return `<select data-pw="${field}.${side}" aria-label="${esc(field)} ${side === 'ac' ? 'plugged in' : 'on battery'}" ${disabled ? 'disabled' : ''}>${v == null ? '<option value="">Unknown</option>' : ''}${list.map(n => `<option value="${n}" ${n === v ? 'selected' : ''}>${esc(pwTimeLabel(n))}</option>`).join('')}</select>`;
  }
  function pwChoiceSelect(field, v, choices, disabled, label) {
    return `<select data-pw="${field}" aria-label="${esc(label)}" ${disabled ? 'disabled' : ''}>${choices.map(([k, t]) => `<option value="${esc(k)}" ${String(k) === String(v) ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
  }
  const pwWinChoices = (r, key) => ((r.settings[key] && r.settings[key].choices) || []).map(c => [c.index, c.name]);

  // The first list in powercfg /a: the sleep states this PC has. English Windows only; elsewhere the line is left out.
  function pwAvailable(text) {
    const m = /available on this system:\s*\n((?:[ \t]+\S.*\n?)+)/.exec(String(text || '').replace(/\r/g, ''));
    if (!m) return '';
    const list = m[1].split('\n').map(s => s.trim()).filter(Boolean).map(s => s.replace(/^Standby \(S0 Low Power Idle\).*/, 'Modern Standby'));
    return list.length ? ' Available: ' + list.join(', ') + '.' : '';
  }

  function renderPowerTab() {
    const box = $('#powerView');
    const p = state.pw;
    if (!p) { box.innerHTML = '<div class="empty">Reading the power settings of this PC...</div>'; return; }
    const r = p.read, f = p.form, base = p.base, bat = r.caps.battery;
    const { items, changed } = pwPlanOps();
    const nOps = items.reduce((n, i) => n + i.ops.length, 0);
    const mode = f.standby, modeWord = PW_MODE[mode];
    const notes = [];
    if (!state.info.isAdmin) notes.push(['bad', 'The app is not running as administrator, so it cannot change power settings. Restart it with Start.cmd and approve the prompt.']);
    const h = r.hibernation;
    if (mode === 'hibernate' && (!h.on || h.reduced)) {
      if (h.reduced) notes.push(['warn', 'The hibernation file is reduced: Windows keeps only enough for Fast Startup, so the PC cannot hibernate. Apply makes it full size.']);
      else if (!h.supported) notes.push(['bad', 'This PC may not be able to hibernate. Apply tries, and if it does not work, Standby mode, sleep, the buttons, the lid and the menus are left as they are.', h.windowsSays]);
      else notes.push(['warn', 'Hibernation is off. Apply turns it on first. If that does not work, Standby mode, sleep, the buttons, the lid and the menus are left as they are.']);
      const d = r.disk;
      if (d && d.free < Math.max(0, d.needed - d.file) + 1073741824) notes.push(['warn', `Only ${fmtBytes(d.free)} is free on ${d.drive}. The hibernation file needs about ${fmtBytes(d.needed)}.`]);
    }
    if (r.caps.modernStandby) notes.push(['warn', 'This PC uses Modern Standby, a kind of sleep in which it stays connected. Blocking sleep and changing the buttons may not stop it completely.' + pwAvailable(h.windowsSays), h.windowsSays]);
    const lk = pwLocked(r);
    if (lk.partly) notes.push(['warn', `Only ${lk.n} of ${lk.of} of these settings are locked by Windows policy. Apply locks all of them, or unlocks all of them if you untick Lock these settings.`]);
    else if (base.lock) notes.push(['ok', 'These settings are locked by Windows policy, by this app or by your organization. If your organization manages this PC, it may set them back.']);
    // A row: name, what it is, the plugged-in and battery cells (or one cell for both).
    const mark = k => (changed.has(k) ? '<span class="pill other" title="Apply changes this on this PC">Changes</span>' : '');
    const row = (k, name, note, cells) => `<tr class="item"><td class="name"><b>${esc(name)}</b>${note ? `<div class="notes">${esc(note)}</div>` : ''}</td>${cells}<td>${mark(k)}</td></tr>`;
    const both = html => `<td colspan="${bat ? 2 : 1}">${html}</td>`;
    const pairCells = (k, fn) => pwSides().map(s => `<td>${fn(s)}</td>`).join('');
    const missing = key => !r.settings[key] || !r.settings[key].exists;
    const modeChoices = [['sleep', 'Sleep'], ['hibernate', 'Hibernate']].concat(mode === 'mixed' ? [['mixed', `Mixed: plugged in ${PW_MODE[pwStandbyOf(r, 'ac')]}, on battery ${PW_MODE[pwStandbyOf(r, 'dc')]}`]] : []);
    const btnChoices = key => (mode === 'mixed' ? [] : [['standby', `Standby mode (${modeWord})`]]).concat(pwWinChoices(r, key));
    const btnCells = (k, key, name) => (missing(key) ? both('<span class="muted">Not on this PC</span>')
      : pwSplit(f[k]) ? ['ac', 'dc'].map(s => `<td>${pwChoiceSelect(k + '.' + s, f[k][s], btnChoices(key), false, name + (s === 'ac' ? ' plugged in' : ' on battery'))}</td>`).join('')
      : both(pwChoiceSelect(k, f[k], btnChoices(key), false, name)));
    const btnRow = (k, key, name, has, what) => row(k, name, !has ? `This PC reports no ${what}.` : pwSplit(f[k]) ? 'Windows does something different plugged in and on battery.' : '', btnCells(k, key, name));
    const sleepWord = x => `<span class="st ${x === 'blocked' ? 'ok' : ''}">${x === 'blocked' ? 'Blocked' : 'Allowed'}</span>`;
    let h2 = '';
    for (const [cls, text, pre] of notes) h2 += `<div class="banner ${cls}"><div>${esc(text)}${pre ? `<details class="pwsays"><summary>What Windows says</summary><pre class="log pwsays">${esc(pre)}</pre></details>` : ''}</div></div>`;
    const setups = state.config.settings.powerSetups;
    h2 += `<div class="card"><div class="row">
      <label class="inline">Setup <select id="pwSetup"><option value="">Choose a setup to use on this PC</option>${setups.map(s => `<option value="${esc(s.id)}" ${s.id === p.setupId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
      <button id="pwSave" title="Keep the values in the table under a name, to use them on your other PCs">Save as setup...</button>
      ${p.setupId ? '<button id="pwDelSetup" class="small ghost danger">Delete setup</button>' : ''}
      <span class="spacer"></span><span class="muted small">Setups are kept in your library, so every PC that uses it sees them.</span></div></div>`;
    h2 += `<table class="items power"><colgroup><col class="c-pwname">${bat ? '<col><col>' : '<col>'}<col class="c-pwmark"></colgroup>
      <thead><tr><th>Setting</th><th>${bat ? 'Plugged in' : 'This PC'}</th>${bat ? '<th>On battery</th>' : ''}<th>Status</th></tr></thead><tbody>`;
    h2 += row('standby', 'Standby mode', 'What the PC does when it rests: Sleep keeps your work in memory and uses a little power; Hibernate saves it to disk and uses none.', both(pwChoiceSelect('standby', mode, modeChoices, false, 'Standby mode')));
    h2 += row('standbyAfter', 'Standby when idle', mode === 'mixed' ? 'Choose a Standby mode first.' : `Goes to ${modeWord.toLowerCase()} after this long without use.`, pairCells('standbyAfter', s => pwTimeSelect('standbyAfter', s, f.standbyAfter[s], mode === 'mixed')));
    const sleepNote = pwSplit(f.sleep) ? 'Windows blocks it only ' + (f.sleep.ac === 'blocked' ? 'plugged in' : 'on battery') + '. Choose Sleep, then Hibernate again, to block it on both.' : mode === 'hibernate' ? 'Blocked with Hibernate, so the PC never sleeps by itself.' : '';
    h2 += row('sleep', 'Sleep', sleepNote, pwSplit(f.sleep) ? ['ac', 'dc'].map(s => `<td>${sleepWord(f.sleep[s])}</td>`).join('') : both(sleepWord(f.sleep)));
    h2 += row('screen', 'Screen', 'Turns off after this long without use.', pairCells('screen', s => pwTimeSelect('screen', s, f.screen[s], missing('VIDEOIDLE'))));
    h2 += row('disk', 'Hard disks', 'Turn off after this long without use. It rarely matters for SSDs.', pairCells('disk', s => pwTimeSelect('disk', s, f.disk[s], missing('DISKIDLE'))));
    h2 += btnRow('powerButton', 'PBUTTONACTION', 'Power button', r.caps.powerButton, 'power button');
    h2 += btnRow('sleepButton', 'SBUTTONACTION', 'Sleep button', r.caps.sleepButton, 'sleep button');
    h2 += btnRow('lid', 'LIDACTION', 'Lid', r.caps.lid, 'lid');
    h2 += row('menu', 'Power menu in Start', 'Also the power menu on the sign-in screen.', both(pwChoiceSelect('menu', f.menu, mode === 'mixed' ? [['both', 'Sleep and Hibernate']] : [['standby', `${modeWord} only`], ['both', 'Sleep and Hibernate']], mode === 'mixed', 'Power menu in Start')));
    h2 += row('altF4', 'Alt+F4 window', 'The choice the Shut Down Windows window starts with.', both(pwChoiceSelect('altF4', f.altF4, mode === 'hibernate' ? [['standby', 'Hibernate'], ['windows', 'Windows default']] : [['windows', 'Windows default']], mode !== 'hibernate', 'Alt+F4 window')));
    h2 += row('fastStartup', 'Fast Startup', 'On: Shut down saves part of Windows for a quicker start. Off: every start is a fresh one. Hibernating works either way.', both(pwChoiceSelect('fastStartup', f.fastStartup, [['on', 'On'], ['off', 'Off']], false, 'Fast Startup')));
    h2 += row('plan', 'Power plan', f.lock ? 'With Lock on, the settings above count for every plan.' : 'The settings above go into this plan.', both(pwChoiceSelect('plan', f.plan, r.plans.map(x => [x.guid, x.name]), false, 'Power plan')));
    if (r.powerMode) {
      const names = r.powerMode.names, BALANCED = '381b4222-f694-41f0-9685-ff5bb260df2e';
      // Windows 11 offers three; Better performance (Windows 10) is listed only where a PC has it now.
      const pmChoices = s => Object.keys(names).filter(g => g !== '3af9b8d9-7c97-431d-ad78-34a8bfea439f' || f.powerMode[s] === g).map(g => [g, names[g]])
        .concat(names[f.powerMode[s]] ? [] : [[f.powerMode[s], 'Other']]);
      h2 += row('powerMode', 'Power mode', f.plan === BALANCED ? 'How much Windows favors battery life over speed (Settings, Power & battery).' : 'Windows uses Power mode only while the Balanced plan is active.',
        pairCells('powerMode', s => pwChoiceSelect('powerMode.' + s, f.powerMode[s], pmChoices(s), false, 'Power mode')));
    }
    h2 += row('wakeTimers', 'Wake timers', 'Let scheduled tasks and updates wake the PC.', pairCells('wakeTimers', s => missing('RTCWAKE') ? '<span class="muted">Not on this PC</span>' : pwChoiceSelect('wakeTimers.' + s, f.wakeTimers[s], pwWinChoices(r, 'RTCWAKE'), false, 'Wake timers')));
    h2 += row('usb', 'USB selective suspend', 'Lets Windows power down USB devices that are not in use. Turn it off if a mouse, dock or drive drops out.', pairCells('usb', s => missing('USBSUSPEND') ? '<span class="muted">Not on this PC</span>' : pwChoiceSelect('usb.' + s, f.usb[s], pwWinChoices(r, 'USBSUSPEND'), false, 'USB selective suspend')));
    h2 += row('unattended', 'Unattended sleep timeout', 'A setting Windows hides in Power Options: how soon the PC sleeps again after waking by itself.', both(pwChoiceSelect('unattended', f.unattended, [['shown', 'Shown in Power Options'], ['hidden', 'Hidden']], false, 'Unattended sleep timeout')));
    h2 += '</tbody></table>';
    const undoable = PW.ids.concat(Transfer.MOVED_TO_POWER_TAB).filter(id => state.undoIds.has(id));
    h2 += `<div class="card"><label class="inline pwlock"><input type="checkbox" id="pwLock" ${f.lock ? 'checked' : ''}> Lock these settings</label>
      <p class="hint">On: stored as Windows policies, so they count for every power plan and Windows Settings shows them greyed out. Off: stored in the power plan like Windows Settings does, and you can still change them there; another plan has its own.</p>
      <div class="row"><button id="pwApply" class="primary" ${nOps ? '' : 'disabled'}>${nOps ? `Apply to this PC (${plural(changed.size || nOps, 'change')})` : 'Nothing to change'}</button>
      <button id="pwReset" ${nOps ? '' : 'disabled'}>Start again from this PC</button>
      <button id="pwUndo" class="undo" ${undoable.length ? '' : 'disabled'} title="Put back what this PC had before the Power tab, or the older hibernate items, changed it">Undo</button>
      <span class="spacer"></span><span id="pwDone"></span></div></div>`;
    box.innerHTML = h2;
  }

  // A button or the lid when Standby mode goes from was to v.
  function pwFollow(x, was, v) {
    if (pwSplit(x)) return { ac: pwFollow(x.ac, was, v), dc: pwFollow(x.dc, was, v) };
    return x === 'standby' || x === PW_ACTION[was] || x === PW_ACTION[v] ? 'standby' : x;
  }
  // A change in the table. Standby mode decides what Sleep is.
  function pwEdit(el) {
    const f = state.pw.form, [k, side] = el.dataset.pw.split('.');
    let v = el.value;
    if (v === '') v = null;
    else if (/^\d+$/.test(v) && k !== 'plan') v = Number(v);
    if (side) f[k] = Object.assign({}, f[k], { [side]: v }); else f[k] = v;
    if (k === 'standby') {
      f.sleep = v === 'hibernate' ? 'blocked' : 'allowed';
      // What did as Standby mode did before keeps doing so; a choice of its own (Shut down...) stays.
      const was = state.pw.base.standby;
      for (const b of ['powerButton', 'sleepButton', 'lid']) f[b] = pwFollow(f[b], was, v);
      f.menu = 'standby';
      f.altF4 = v === 'hibernate' ? 'standby' : 'windows';
    }
    if (k === 'plan') return pwLoadPlan();
    renderPowerTab();
  }
  // The table's values go into the plan chosen in it, so compare with that plan's values.
  async function pwLoadPlan() {
    const p = state.pw;
    if (p.form.plan === p.read.active) { p.plan = p.read; renderPowerTab(); return; }
    try { p.plan = await api('GET', '/api/power/tab?scheme=' + encodeURIComponent(p.form.plan)); } catch (e) { toast(e.message, 'error'); }
    renderPowerTab();
  }

  async function pwApply() {
    const { items, changed } = pwPlanOps();
    if (!items.length) return;
    const p = state.pw;
    const label = { standby: 'Standby mode', standbyAfter: 'Standby when idle', sleep: 'Sleep', screen: 'Screen', disk: 'Hard disks', powerButton: 'Power button', sleepButton: 'Sleep button', lid: 'Lid',
      menu: 'Power menu in Start', altF4: 'Alt+F4 window', fastStartup: 'Fast Startup', plan: 'Power plan', powerMode: 'Power mode', wakeTimers: 'Wake timers', usb: 'USB selective suspend', unattended: 'Unattended sleep timeout', lock: 'Lock these settings' };
    const rows = Array.from(changed).filter(k => label[k]).map(k => `<li>${esc(label[k])}</li>`);
    if (items.some(i => i.id === 'pwr-hibernate')) rows.unshift('<li>Hibernation: on, with a full-size file</li>');
    const nOps = items.reduce((n, i) => n + i.ops.length, 0);
    const body = `<p>Change these on <b>${esc(state.info.machine)}</b> (${plural(nOps, 'Windows setting')})?</p><ul>${rows.join('') || '<li>Finish locking or unlocking the settings</li>'}</ul>
      <p class="muted">What this PC has now is saved first, so Undo on this tab can put it back.</p>` +
      (p.form.standby === 'hibernate' && items.some(i => i.id === 'pwr-hibernate') ? '<p class="muted">Hibernation is turned on first. If that does not work, nothing that hibernates is changed.</p>' : '');
    if (!(await confirmDialog('Apply power settings', body, 'Apply'))) return;
    const r = await busy('Applying power settings...', () => api('POST', '/api/apply', { items }));
    if (!r) return;
    const failed = r.results.filter(x => !x.ok);
    await refreshUndo();
    await scanPc(false);
    const next = { explorer: 'Restart Explorer to see the new power menu.', signout: 'Sign out and back in for the Alt+F4 window.', reboot: 'Restart the PC so every change counts.' }[r.requires] || '';
    const res = $('#pwDone');
    if (failed.length) {
      const names = Object.fromEntries(items.map(i => [i.id, i.name]));
      toast(failed.map(x => `${names[x.id]}: ${x.errors.join('; ')}`).join('\n'), 'error');
      if (res) res.innerHTML = `<span class="st bad">${esc(plural(failed.length, 'part'))} did not work.</span> <button class="link" data-pwlog="${esc(r.log)}">view log</button>`;
    } else if (res) res.innerHTML = `<span class="st ok">Applied.</span> ${esc(next)} <button class="link" data-pwlog="${esc(r.log)}">view log</button>`;
  }

  async function pwUndo() {
    const ids = PW.ids.concat(Transfer.MOVED_TO_POWER_TAB).filter(id => state.undoIds.has(id));
    if (!ids.length) return;
    if (!(await confirmDialog('Undo power settings', `<p>Put back the power settings <b>${esc(state.info.machine)}</b> had before the Power tab${ids.some(id => !id.startsWith('pwr-')) ? ' and the older hibernate items' : ''} changed them?</p>`, 'Undo'))) return;
    const r = await busy('Restoring power settings...', () => api('POST', '/api/undo', { ids, items: [] }));
    if (!r) return;
    const bad = r.results.filter(x => !x.ok);
    await refreshUndo();
    await scanPc(false);
    toast(bad.length ? 'Some settings could not be put back:\n' + bad.map(x => x.errors.join('; ')).join('\n') : 'Put back. Restart the PC so every change counts.', bad.length ? 'error' : '');
  }

  // ---- setups: the table's values under a name, in the library
  // f: the table's values (the form), or what this PC has (base) for a profile.
  function pwSetupFromForm(f) {
    const p = state.pw, plan = p.read.plans.find(x => x.guid === f.plan);
    const v = { screen: f.screen, disk: f.disk, powerButton: f.powerButton, sleepButton: f.sleepButton, lid: f.lid, menu: f.menu, altF4: f.altF4,
      fastStartup: f.fastStartup, wakeTimers: f.wakeTimers, usb: f.usb, unattended: f.unattended, lock: f.lock, powerMode: f.powerMode };
    if (f.standby !== 'mixed') { v.standby = f.standby; v.standbyAfter = f.standbyAfter; }
    if (plan) v.plan = { guid: plan.guid, name: plan.name };
    if (!p.read.caps.battery) for (const k of ['standbyAfter', 'screen', 'disk', 'wakeTimers', 'usb', 'powerMode']) if (v[k]) v[k] = { ac: v[k].ac, dc: null };
    return Transfer.cleanSetups([{ id: 'x', name: 'x', values: v }], randId)[0].values;
  }

  async function pwSaveSetup() {
    const p = state.pw, cur = state.config.settings.powerSetups.find(s => s.id === p.setupId);
    const body = `<p>Keep the values in the table as a setup, to use on your other PCs.</p>
      <label>Name<input id="pwSetupName" maxlength="80" value="${esc(cur ? cur.name : state.info.machine + ' power')}"></label>
      <p class="muted">A setup with the same name is replaced.</p>`;
    const dlg = confirmDialog('Save as setup', body, 'Save');
    $('#pwSetupName').select();
    if (!(await dlg)) return;
    const name = $('#pwSetupName').value.trim().slice(0, 80) || 'Power setup';
    const list = state.config.settings.powerSetups;
    let s = list.find(x => x.name.toLowerCase() === name.toLowerCase());
    if (!s) { s = { id: randId('pws-'), name, values: {} }; list.push(s); }
    s.values = pwSetupFromForm(p.form);
    p.setupId = s.id;
    await saveConfig();
    renderPowerTab();
    toast(`Saved the setup "${name}".`);
  }

  // Fill the table from a setup. What the setup leaves out stays as this PC has it.
  async function pwUseSetup(id) {
    const p = state.pw;
    p.setupId = id;
    const s = state.config.settings.powerSetups.find(x => x.id === id);
    if (!s) { renderPowerTab(); return; }
    const { form, note } = pwFormFromValues(s.values);
    p.form = form;
    await pwLoadPlan();
    toast(`The table now shows "${s.name}". Nothing has changed yet: check it and click Apply.` + (note ? '\n' + note : ''), note ? 'error' : '');
  }

  // A setup's (or a profile's) values on top of what this PC has: { form, note }. note: what could not be used here.
  function pwFormFromValues(v) {
    const p = state.pw, f = JSON.parse(JSON.stringify(p.base)), bat = p.read.caps.battery;
    for (const k of ['standby', 'powerButton', 'sleepButton', 'lid', 'menu', 'altF4', 'fastStartup', 'unattended', 'lock']) if (v[k] != null) f[k] = v[k];
    // A button set differently plugged in and on battery: a PC without a battery takes the plugged-in one.
    for (const k of ['powerButton', 'sleepButton', 'lid']) if (pwSplit(f[k]) && (!bat || f[k].ac === f[k].dc)) f[k] = f[k].ac;
    for (const k of ['standbyAfter', 'screen', 'disk', 'wakeTimers', 'usb', 'powerMode']) {
      if (!v[k] || !f[k]) continue;
      if (v[k].ac != null) f[k].ac = v[k].ac;
      if (bat && v[k].dc != null) f[k].dc = v[k].dc;
    }
    if (v.standby && f.standby !== 'mixed') f.sleep = f.standby === 'hibernate' ? 'blocked' : 'allowed';
    let note = '';
    if (v.plan) {
      const m = p.read.plans.find(x => x.guid === v.plan.guid) || p.read.plans.find(x => x.name.toLowerCase() === String(v.plan.name).toLowerCase());
      if (m) f.plan = m.guid; else note = `This PC has no plan "${v.plan.name}", so the plan stays as it is.`;
    }
    return { form: f, note };
  }

  async function pwDeleteSetup() {
    const p = state.pw, s = state.config.settings.powerSetups.find(x => x.id === p.setupId);
    if (!s || !(await confirmDialog('Delete setup', `<p>Delete the setup <b>${esc(s.name)}</b> from your library? Nothing on this PC changes.</p>`, 'Delete', true))) return;
    state.config.settings.powerSetups = state.config.settings.powerSetups.filter(x => x.id !== s.id);
    p.setupId = '';
    await saveConfig();
    renderPowerTab();
  }

  // ------------------------------------------------------------------ browser
  // One browser for web links and PDFs (Windows' default associations file and policy, applied at every sign-in), the
  // browsers' own "make me your default" reminders, and the page they start with. Only Firefox takes that page from an app
  // (its home page policy, not locked). Edge and Chrome ignore such policies on PCs no organization manages and guard their
  // own settings, so the tab reads what they really use (r.own) and shows the steps to set it by hand. Built-in items brw-*,
  // never in the library, so Undo and the logs work as everywhere else. GET /api/browser/tab reads it (part of the scan).
  const BR = {
    ids: ['brw-default', 'brw-quiet', 'brw-pages'],
    edge: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge',
    chrome: 'HKLM\\SOFTWARE\\Policies\\Google\\Chrome',
    firefox: 'HKLM\\SOFTWARE\\Policies\\Mozilla\\Firefox'
  };
  // What keeps each browser from asking to be the default: [path, name, value].
  const BR_QUIET = {
    edge: [[BR.edge, 'DefaultBrowserSettingEnabled', 0], [BR.edge, 'DefaultBrowserSettingsCampaignEnabled', 0]],
    chrome: [[BR.chrome, 'DefaultBrowserSettingEnabled', 0]],
    firefox: [[BR.firefox, 'DontCheckDefaultBrowser', 1]]
  };
  // Firefox's start page: [path, name, kind, value].
  function brFirefoxValues(url) {
    const k = BR.firefox + '\\Homepage';
    return [[k, 'URL', 'String', url], [k, 'StartPage', 'String', 'homepage'], [k, 'Locked', 'DWord', 0]];
  }
  // What earlier versions set for Edge and Chrome, which ignore it. Taken away with the next change on the tab. The one they
  // do follow, ShowHomeButton, stays: the home button may be on only because of it.
  const BR_OLD = ['edge', 'chrome'].flatMap(k => ['HomepageLocation', 'HomepageIsNewTabPage', 'RestoreOnStartup', 'NewTabPageLocation'].map(n => [BR[k] + '\\Recommended', n])
    .concat([[BR[k] + '\\Recommended\\RestoreOnStartupURLs', '1']]));
  const brReg = (r, path, name) => { const v = r.reg[path + '|' + name]; return v === undefined ? null : v; };
  // A file path becomes a file:/// address; a web address stays as it is.
  const brUrl = page => {
    const p = String(page || '').trim();
    if (!p || /^[a-z][a-z0-9+.-]+:\/\//i.test(p)) return p;
    return 'file:///' + encodeURI(p.replace(/\\/g, '/')).replace(/#/g, '%23');
  };
  const brPageText = url => {
    if (!url || !/^file:\/\/\//i.test(url)) return url || '';
    try { return decodeURI(url.slice(8)).replace(/%23/g, '#').replace(/\//g, '\\'); } catch (e) { return url; }
  };
  const brKindOf = (r, progId) => { const b = r.browsers.find(x => Object.values(x.progIds).some(p => p.toLowerCase() === String(progId || '').toLowerCase())); return b ? b.kind : ''; };

  const brSame = (a, b) => { const n = x => brPageText(brUrl(x)).toLowerCase().replace(/[\\/]+$/, ''); return !!n(a) && n(a) === n(b); };
  // How one browser uses a page: { start, home, now (in words), read }.
  function brUses(r, kind, page) {
    if (kind === 'firefox') {
      const url = brReg(r, BR.firefox + '\\Homepage', 'URL') || '', on = brSame(url, page);
      return { start: on, home: on, read: true, now: url ? brPageText(url) : 'Its own pages, or what you set in Firefox' };
    }
    const o = r.own && r.own[kind];
    if (!o || !o.read) return { start: false, home: false, read: false, now: 'Could not be read. Open the browser once, then check again.' };
    const start = o.start || [], shown = o.homeShown == null ? brReg(r, BR[kind] + '\\Recommended', 'ShowHomeButton') === 1 : o.homeShown;
    const home = shown && o.home ? o.home : '';
    const windows = start.length ? start.map(brPageText).join(', ') : 'its own page';
    return { start: start.some(x => brSame(x, page)), home: brSame(home, page), read: true,
      now: start.length === 1 && brSame(start[0], home) ? brPageText(home) : `When it starts: ${windows}\nHome button: ${home ? brPageText(home) : shown ? 'the new tab page' : 'hidden'}` };
  }

  // The table's values from the scan. browser: the one this app keeps as the default ('' when the app keeps none).
  // page: the page Firefox was given, else the one an earlier version was told, else what Chrome or Edge starts with.
  function brModel(r) {
    const pol = r.policy;
    const web = pol.ours && pol.assoc.length ? (pol.assoc.find(a => a.id === 'http') || pol.assoc[0]) : null;
    const quiet = {}, has = k => r.browsers.some(b => b.kind === k);
    for (const b of r.browsers) quiet[b.kind] = BR_QUIET[b.kind].every(([p, n, v]) => brReg(r, p, n) === v);
    const fx = (has('firefox') && brReg(r, BR.firefox + '\\Homepage', 'URL')) || '';
    const own = k => (has(k) && r.own && r.own[k] && r.own[k].start[0]) || '';
    const old = k => (has(k) && brReg(r, BR[k] + '\\Recommended', 'HomepageLocation')) || '';
    return { browser: web ? brKindOf(r, web.progId) : '', quiet, page: brPageText(fx || old('edge') || old('chrome') || own('chrome') || own('edge')), firefox: !!fx };
  }

  // Part of the scan. keep: rows you changed and have not applied, put back on top of what was read.
  async function loadBrowserTab(keep) {
    const r = await api('GET', '/api/browser/tab');
    const base = brModel(r), form = JSON.parse(JSON.stringify(base));
    // Not kept by this app yet: start from what opens web links now, so Apply keeps that one.
    if (!form.browser) form.browser = brKindOf(r, r.current.http && r.current.http.progId);
    const init = JSON.parse(JSON.stringify(form));
    Object.assign(form, keep || {});
    // A page you typed for Edge or Chrome is nothing to apply, so a scan does not ask about it and just keeps it.
    const was = state.br;
    if (was && !('page' in (keep || {})) && !brFirefoxPart(was) && was.form.page !== was.init.page) form.page = was.form.page;
    state.br = { read: r, base, form, init, setupId: (was && was.setupId) || '', steps: (was && was.steps) || '' };
    renderBrowserTab();
  }
  // Rows you changed since the scan (not what Apply would change, which can include keeping today's default).
  const brFirefoxPart = s => s.form.firefox || s.init.firefox;
  const brEdited = () => (state.br ? Object.keys(state.br.form).filter(k => (k !== 'page' || brFirefoxPart(state.br)) && !same(state.br.form[k], state.br.init[k])) : []);

  // form: the values to reach (the table's, unless a profile gives others).
  function brPlanOps(form) {
    const { read: r, base } = state.br, f = form || state.br.form;
    const marks = new Set(), items = [];
    const b = r.browsers.find(x => x.kind === f.browser);
    if (b && f.browser !== base.browser) {
      const assoc = Object.keys(b.progIds).map(id => ({ id, progId: b.progIds[id], app: b.name }));
      items.push({ id: 'brw-default', type: 'browser', name: 'Default browser', requires: 'signout', ops: [{ action: 'defaults', assoc }] });
      marks.add('browser');
    }
    const q = [];
    for (const x of r.browsers) {
      if (!!f.quiet[x.kind] === !!base.quiet[x.kind]) continue;
      marks.add('quiet.' + x.kind);
      for (const [path, name, v] of BR_QUIET[x.kind]) {
        if (f.quiet[x.kind]) { if (brReg(r, path, name) !== v) q.push({ action: 'set', path, name, kind: 'DWord', data: v }); }
        else if (brReg(r, path, name) != null) q.push({ action: 'deleteValue', path, name });
      }
    }
    if (q.length) items.push({ id: 'brw-quiet', type: 'registry', name: 'Default browser reminders', requires: 'none', ops: q });
    const pg = [];
    const fx = r.browsers.some(x => x.kind === 'firefox'), url = fx && f.firefox ? brUrl(f.page) : '', had = brReg(r, BR.firefox + '\\Homepage', 'URL') || '';
    if (fx && (url ? !brSame(url, had) : !!had)) {
      marks.add('page');
      for (const [path, name, kind, v] of brFirefoxValues(url)) {
        const now = brReg(r, path, name);
        if (url) { if (now !== v) pg.push({ action: 'set', path, name, kind, data: v }); }
        else if (now != null) pg.push({ action: 'deleteValue', path, name });
      }
    }
    if (items.length || pg.length) for (const [path, name] of BR_OLD) if (brReg(r, path, name) != null) pg.push({ action: 'deleteValue', path, name });
    if (pg.length) items.push({ id: 'brw-pages', type: 'registry', name: marks.has('page') ? 'Start page in Firefox' : BR_OLD_NAME, requires: 'none', ops: pg });
    return { items, marks };
  }

  // Edge and Chrome: what to do in the browser, in its own words.
  const BR_STEPS = {
    edge: { settings: 'edge://settings/startHomeNTP', start: 'Under <b>On startup</b> choose <b>Open custom sites</b>, click <b>Add site</b>, paste the start page and click <b>Add</b>. Remove other pages listed there.',
      home: 'Under <b>Home button</b> turn on <b>Show home button on the toolbar</b> (if it is off), choose <b>Set custom site</b> and paste the start page again. Then click an empty part of the page: Edge saves it only then.' },
    chrome: { settings: 'chrome://settings/onStartup', start: 'Choose <b>Open a specific page or set of pages</b>, click <b>Add a new page</b> and paste the start page. Remove other pages listed there.',
      home: 'Click <b>Appearance</b> on the left, turn on <b>Show home button</b> (if it is off), choose the empty address line below it, paste the start page again and press Enter.' }
  };
  function brStepsHtml(b, page) {
    const t = BR_STEPS[b.kind], copy = (v, label) => `<button class="small" data-brcopy="${esc(v)}">Copy</button> <code>${esc(label || v)}</code>`;
    return `<div class="card brsteps"><p>${esc(b.name)} lets only you change these two, so no app can. It takes a minute, once on each PC.</p><ol class="steps">
      <li>Open ${esc(b.name)} and paste this into its address bar: ${copy(t.settings)}</li>
      <li>Copy the start page: ${copy(brUrl(page))}</li><li>${t.start}</li><li>${t.home}</li>
      <li>Wait about 10 seconds, so ${esc(b.name)} saves it, then: <button class="small strong" id="brCheck">Check again</button></li></ol></div>`;
  }
  async function brSteps(kind) {
    const s = state.br;
    if (s.steps === kind) s.steps = '';
    else {
      const c = await busy('Checking the start page...', () => api('POST', '/api/browser/check', { page: s.form.page }));
      if (!c) return;
      if (!c.ok) { toast(c.message, 'error'); return; }
      s.steps = kind;
    }
    renderBrowserTab();
  }
  async function brCheck() {
    const kind = state.br.steps, keep = {};
    for (const k of brEdited()) keep[k] = state.br.form[k];
    if (await busy('Reading the browsers...', async () => { await loadBrowserTab(keep); return true; }) !== true) return;
    renderProfile();
    const s = state.br, b = s.read.browsers.find(x => x.kind === kind);
    if (!b) return;
    const u = brUses(s.read, kind, s.form.page);
    if (u.start && u.home) { s.steps = ''; renderBrowserTab(); toast(`${b.name} uses the start page now.`); }
    else toast(`${b.name} does not use it for ${[!u.start && 'startup', !u.home && 'the home button'].filter(Boolean).join(' and ')} yet. If you just changed it, wait a few seconds and check again.`, 'error');
  }
  // LaunchPad: pick a place, and the server downloads it there. A LaunchPad that is there already is used as it is.
  async function brGetPad() {
    const at = await busy('Choose where LaunchPad goes in the Windows file picker...', () => api('POST', '/api/launchpad/browse'));
    if (!at || !at.path) return;
    const r = await busy('Getting LaunchPad...', () => api('POST', '/api/launchpad/get', { path: at.path }));
    if (!r) return;
    state.br.form.page = r.path;
    renderBrowserTab();
    toast(`${r.message} ${r.path}\nNow choose which browsers use it.`);
  }

  function renderBrowserTab() {
    const box = $('#browserView');
    const s = state.br;
    if (!s) { box.innerHTML = '<div class="empty">Reading the browsers of this PC...</div>'; return; }
    const r = s.read, f = s.form, base = s.base;
    const { items, marks } = brPlanOps();
    const nOps = items.reduce((n, i) => n + i.ops.length, 0);
    const notes = [];
    if (!state.info.isAdmin) notes.push(['bad', 'The app is not running as administrator, so it cannot change these. Restart it with Start.cmd and approve the prompt.']);
    if (!r.browsers.length) notes.push(['warn', 'None of Microsoft Edge, Google Chrome or Firefox is installed on this PC.']);
    if (r.policy.path && !r.policy.ours) notes.push(['warn', `Another file sets the default apps for this PC: ${r.policy.path}. Apply replaces it with this app's; Undo puts it back.`]);
    if (brReg(r, BR.firefox + '\\Homepage', 'Locked') === 1) notes.push(['warn', 'A locked start page is set for Firefox by policy on this PC, by your organization or another tool.']);
    notes.push(['ok', 'Windows opens links from Widgets, Windows Search and Copilot in Edge, whatever the default browser is (except in the European Economic Area). No app can change that.']);
    const mark = k => (marks.has(k) ? '<span class="pill other" title="Apply changes this on this PC">Changes</span>' : '');
    const row = (k, name, note, cell) => `<tr class="item"><td class="name"><b>${esc(name)}</b>${note ? `<div class="notes">${esc(note)}</div>` : ''}</td><td>${cell}</td><td>${mark(k)}</td></tr>`;
    let h = notes.map(([cls, text]) => `<div class="banner ${cls}"><div>${esc(text)}</div></div>`).join('');
    const setups = state.config.settings.browserSetups;
    h += `<div class="card"><div class="row">
      <label class="inline">Setup <select id="brSetup"><option value="">Choose a setup to use on this PC</option>${setups.map(x => `<option value="${esc(x.id)}" ${x.id === s.setupId ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
      <button id="brSave" title="Keep the browser and the reminder choices under a name, to use them on your other PCs">Save as setup...</button>
      ${s.setupId ? '<button id="brDelSetup" class="small ghost danger">Delete setup</button>' : ''}
      <span class="spacer"></span><span class="muted small">A setup keeps the browser and the reminders. The start page is chosen on each PC.</span></div></div>`;
    h += `<table class="items power"><colgroup><col class="c-pwname"><col><col class="c-pwmark"></colgroup>
      <thead><tr><th>Setting</th><th>This PC</th><th>Status</th></tr></thead><tbody>`;
    const b = r.browsers.find(x => x.kind === f.browser);
    const cur = id => (r.current[id] && r.current[id].name) || 'nothing set';
    const defNote = `Opens web links, .htm and .html files, and PDFs. Now: web links open in ${cur('http')}, PDFs in ${cur('.pdf')}. ` +
      (base.browser ? 'This app keeps it: Windows sets it again at every sign-in.' : 'Not kept yet: Apply makes Windows set it at the next sign-in, and again at every sign-in.') +
      (b && !b.progIds['.pdf'] ? ` ${b.name} does not offer to open PDFs on this PC, so PDFs stay as they are.` : '');
    const choices = (f.browser ? [] : [['', 'Choose a browser']]).concat(r.browsers.map(x => [x.kind, x.name]));
    h += row('browser', 'Default browser', defNote, pwChoiceSelect('br.browser', f.browser, choices, !r.browsers.length, 'Default browser'));
    for (const x of r.browsers) {
      h += row('quiet.' + x.kind, `${x.name} asks to be the default`, x.kind === 'edge' ? 'Also Edge\'s offers to use its recommended settings.' : '',
        pwChoiceSelect('br.quiet.' + x.kind, f.quiet[x.kind] ? 'quiet' : 'asks', [['quiet', 'Off'], ['asks', 'Allowed']], false, `${x.name} asks to be the default`));
    }
    const page = String(f.page || '').trim();
    h += row('start', 'Start page', 'A web address or a file of your own, for the home button and the page a browser starts with. LaunchPad is a start page for your links, notes, weather and more, kept in one file of yours. Choose below which browsers use the page.',
      `<div class="row" style="margin:0"><input id="brPage" class="mono grow" spellcheck="false" aria-label="Start page" placeholder="https://... or C:\\...\\LaunchPad.html" value="${esc(f.page || '')}"><button id="brBrowse">Browse...</button><button id="brPad" title="Download the newest LaunchPad from GitHub to a place you choose, or use the one you have">Get LaunchPad...</button></div>`);
    for (const x of r.browsers) {
      const u = brUses(r, x.kind, page), name = `${x.name} uses the start page`;
      if (x.kind === 'firefox') { h += row('page', name, `Now: ${u.now}`, pwChoiceSelect('br.firefox', f.firefox ? 'page' : 'own', [['page', 'Yes'], ['own', 'No, its own pages']], !page && !f.firefox, name)); continue; }
      const done = u.start && u.home, open = s.steps === x.kind;
      h += `<tr class="item"><td class="name"><b>${esc(name)}</b><div class="notes brnow">Now: ${esc(u.now)}</div></td><td>${done ? 'Yes' : `<button data-brsteps="${x.kind}" aria-expanded="${open}" ${page ? '' : 'disabled'}>${open ? 'Hide the steps' : 'Set it up...'}</button>`}${!done && (u.start || u.home) ? `<div class="notes">${u.start ? 'It starts with the page; the home button is left.' : 'The home button is done; the page it starts with is left.'}</div>` : ''}</td>
        <td>${done ? '<span class="pill applied" title="Read from the browser\'s own settings">In use</span>' : u.read ? '<span class="pill other" title="Read from the browser\'s own settings">Not yet</span>' : '<span class="pill partial">Not checked</span>'}</td></tr>`;
      if (open && !done && page) h += `<tr><td colspan="3">${brStepsHtml(x, page)}</td></tr>`;
    }
    h += '</tbody></table>';
    const undoable = BR.ids.filter(id => state.undoIds.has(id));
    h += `<div class="card"><div class="row"><button id="brApply" class="primary" ${nOps && state.info.isAdmin ? '' : 'disabled'}>${nOps ? `Apply to this PC (${plural(marks.size || nOps, 'change')})` : 'Nothing to change'}</button>
      <button id="brReset" ${brEdited().length ? '' : 'disabled'}>Start again from this PC</button>
      <button id="brUndo" class="undo" ${undoable.length ? '' : 'disabled'} title="Put back what this PC had before the Browser tab changed it">Undo</button>
      <span class="spacer"></span><span id="brResult"></span></div></div>`;
    box.innerHTML = h;
  }

  async function brApply() {
    const { items, marks } = brPlanOps();
    if (!items.length) return;
    const s = state.br, f = s.form;
    if (marks.has('page') && f.firefox && String(f.page || '').trim()) {
      const c = await busy('Checking the start page...', () => api('POST', '/api/browser/check', { page: f.page }));
      if (!c) return;
      if (!c.ok) { toast(c.message, 'error'); return; }
    }
    const b = s.read.browsers.find(x => x.kind === f.browser);
    const rows = [];
    if (marks.has('browser') && b) rows.push(`<li>Default browser: <b>${esc(b.name)}</b> for web links${b.progIds['.pdf'] ? ' and PDFs' : ''}</li>`);
    for (const x of s.read.browsers) if (marks.has('quiet.' + x.kind)) rows.push(`<li>${esc(x.name)} asks to be the default: <b>${f.quiet[x.kind] ? 'Off' : 'Allowed'}</b></li>`);
    if (marks.has('page')) rows.push(`<li>Start page in Firefox: <b>${esc((f.firefox && String(f.page || '').trim()) || 'its own')}</b></li>`);
    if (items.some(i => i.ops.some(o => BR_OLD.some(([p, n]) => o.path === p && o.name === n)))) rows.push(`<li>${esc(BR_OLD_NAME)}</li>`);
    const body = `<p>Change these on <b>${esc(state.info.machine)}</b>?</p><ul>${rows.join('')}</ul>` +
      (marks.has('browser') ? '<p class="muted">Windows sets the default browser at your next sign-in, and again at every sign-in, for every user of this PC.</p>' : '') +
      (marks.has('page') || items.some(i => i.id === 'brw-quiet') ? '<p class="muted">Restart the browsers to see it. They show "Managed by your organization" from now on, because these are policies.</p>' : '') +
      '<p class="muted">What this PC has now is saved first, so Undo on this tab can put it back.</p>';
    if (!(await confirmDialog('Apply browser settings', body, 'Apply'))) return;
    const r = await busy('Applying browser settings...', () => api('POST', '/api/apply', { items }));
    if (!r) return;
    const failed = r.results.filter(x => !x.ok);
    await refreshUndo();
    await scanPc(false);
    const res = $('#brResult');
    if (failed.length) {
      const names = Object.fromEntries(items.map(i => [i.id, i.name]));
      toast(failed.map(x => `${names[x.id]}: ${x.errors.join('; ')}`).join('\n'), 'error');
      if (res) res.innerHTML = `<span class="st bad">${esc(plural(failed.length, 'part'))} did not work.</span> <button class="link" data-brlog="${esc(r.log)}">view log</button>`;
    } else if (res) res.innerHTML = `<span class="st ok">Applied.</span> ${marks.has('browser') ? 'Sign out and back in for the default browser.' : 'Restart the browsers.'} <button class="link" data-brlog="${esc(r.log)}">view log</button>`;
  }

  async function brUndo() {
    const ids = BR.ids.filter(id => state.undoIds.has(id));
    if (!ids.length) return;
    if (!(await confirmDialog('Undo browser settings', `<p>Put back the browser settings <b>${esc(state.info.machine)}</b> had before the Browser tab changed them?</p>`, 'Undo'))) return;
    const r = await busy('Restoring browser settings...', () => api('POST', '/api/undo', { ids, items: [] }));
    if (!r) return;
    const bad = r.results.filter(x => !x.ok);
    await refreshUndo();
    await scanPc(false);
    toast(bad.length ? 'Some settings could not be put back:\n' + bad.map(x => x.errors.join('; ')).join('\n') : 'Put back. Sign out and back in, and restart the browsers.', bad.length ? 'error' : '');
  }

  async function brBrowse() {
    const r = await busy('Choose the page in the Windows file picker...', () => api('POST', '/api/browser/browse'));
    if (r && r.path) { state.br.form.page = r.path; renderBrowserTab(); }
  }

  // ---- browser setups: the browser and the reminders under a name, in the library
  async function brSaveSetup() {
    const s = state.br, cur = state.config.settings.browserSetups.find(x => x.id === s.setupId);
    const body = `<p>Keep the default browser and the reminder choices as a setup, to use on your other PCs. The start page is not kept: it is chosen on each PC.</p>
      <label>Name<input id="brSetupName" maxlength="80" value="${esc(cur ? cur.name : state.info.machine + ' browser')}"></label>
      <p class="muted">A setup with the same name is replaced.</p>`;
    const dlg = confirmDialog('Save as setup', body, 'Save');
    $('#brSetupName').select();
    if (!(await dlg)) return;
    const name = $('#brSetupName').value.trim().slice(0, 80) || 'Browser setup';
    const list = state.config.settings.browserSetups;
    let x = list.find(y => y.name.toLowerCase() === name.toLowerCase());
    if (!x) { x = { id: randId('brs-'), name, values: {} }; list.push(x); }
    x.values = Transfer.cleanSetups([{ id: 'x', name: 'x', values: { browser: s.form.browser, quiet: s.form.quiet } }], randId, 'browser')[0].values;
    s.setupId = x.id;
    await saveConfig();
    renderBrowserTab();
    toast(`Saved the setup "${name}".`);
  }

  // Fill the table from a setup. A browser this PC does not have stays as it is.
  function brUseSetup(id) {
    const s = state.br;
    s.setupId = id;
    const x = state.config.settings.browserSetups.find(y => y.id === id);
    if (!x) { renderBrowserTab(); return; }
    const { form, note } = brFormFromValues(x.values);
    s.form = form;
    renderBrowserTab();
    toast(`The table now shows "${x.name}". Nothing has changed yet: check it and click Apply.` + (note ? '\n' + note : ''), note ? 'error' : '');
  }

  // A setup's (or a profile's) browser and reminders on top of what this PC has: { form, note }.
  function brFormFromValues(v) {
    const s = state.br, f = JSON.parse(JSON.stringify(s.init));
    let note = '';
    if (v.browser) { if (s.read.browsers.some(b => b.kind === v.browser)) f.browser = v.browser; else note = `This PC does not have ${v.browser === 'edge' ? 'Microsoft Edge' : v.browser === 'chrome' ? 'Google Chrome' : 'Firefox'}, so the default browser stays as it is.`; }
    for (const b of s.read.browsers) if (v.quiet && typeof v.quiet[b.kind] === 'boolean') f.quiet[b.kind] = v.quiet[b.kind];
    return { form: f, note };
  }

  async function brDeleteSetup() {
    const s = state.br, x = state.config.settings.browserSetups.find(y => y.id === s.setupId);
    if (!x || !(await confirmDialog('Delete setup', `<p>Delete the setup <b>${esc(x.name)}</b> from your library? Nothing on this PC changes.</p>`, 'Delete', true))) return;
    state.config.settings.browserSetups = state.config.settings.browserSetups.filter(y => y.id !== x.id);
    s.setupId = '';
    await saveConfig();
    renderBrowserTab();
  }
  // ------------------------------------------------------------------ export and import of the whole library (transfer.js)
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const randId = prefix => prefix + randHex(5);
  async function exportAll() {
    const now = new Date(), two = n => String(n).padStart(2, '0');
    const day = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
    const opt = { appVersion: versionLabel(), day };
    const name = `Workstation Configurator ${day}.json`;
    const out = Transfer.build(state.config, opt);
    saveFile(name, JSON.stringify(out, null, 2));
    toast(`Exported ${plural(out.config.items.length, 'item')} and ${plural(out.config.profiles.length, 'profile')} to ${name}, in your Downloads folder unless your browser asked where.`);
  }

  async function openTransferFile(file) {
    state.transfer = null;
    $('#trPreview').innerHTML = '';
    $('#trInfo').textContent = '';
    if (!file) return;
    try {
      if (file.size > 20 * 1024 * 1024) throw new Error('This file is too large to be a Workstation Configurator library.');
      showTransfer(Transfer.read(await file.text(), randId), '');
    } catch (e) { $('#trPreview').innerHTML = `<div class="banner bad">${esc(e.message)}</div>`; }
  }

  // The settings that come with the app (config\starter.json), compared with this library. seen: which version of them.
  async function readStarter() {
    const raw = JSON.stringify(await api('GET', '/api/starter'));
    let h = 5381; for (let i = 0; i < raw.length; i++) h = ((h * 33) ^ raw.charCodeAt(i)) >>> 0;
    return { file: Transfer.read(raw, randId), seen: h.toString(16) };
  }
  async function openStarter() {
    try {
      const s = await readStarter();
      $('#trFile').value = '';
      $('#trInfo').textContent = '';
      showTab('profiles');
      showSub('transfer');
      showTransfer(s.file, s.seen);
    } catch (e) { toast(e.message, 'error'); }
  }
  // After an update: put the new settings of the app in the library. Runs before the first scan, so they are scanned too.
  async function addNewSettings() {
    try {
      const s = await readStarter();
      starterRank = new Map(s.file.config.items.map((i, n) => [i.id, n]));
      const r = Transfer.addStarter(state.config, s.file.config);
      if (r.changed) { state.config = normalizeConfig(r.config); await saveConfig(); }
      return { s, added: r.added.map(i => itemById(i.id)).filter(Boolean) };
    } catch (e) { return null; }
  }
  // Say which settings were added, and offer (once) other versions of settings that are already here: those may be your own.
  function tellStarter(got) {
    if (!got) return;
    const { s, added } = got;
    if (added.length) {
      // A new choice on a row that was here already: say which choice.
      const isNew = i => added.includes(i), nameOf = i => { const row = rowOf(i.id); return !row ? i.name : row.items.every(isNew) ? row.name : `${row.name} (new choice: ${stateWord(i, 'on')})`; };
      const names = Array.from(new Set(added.map(nameOf))), more = names.length - 8;
      $('#warnings').insertAdjacentHTML('beforeend', `<div class="banner ok" id="addedBanner"><div><b>Added to your library:</b> ${names.slice(0, 8).map(esc).join(', ')}${more > 0 ? ` and ${more} more` : ''}. Nothing on this PC has changed.</div><span class="spacer"></span><button class="link" id="stOk">OK</button></div>`);
      $('#stOk').addEventListener('click', () => $('#addedBanner').remove());
    }
    if (state.config.settings.starterSeen === s.seen) return;
    const n = Transfer.compare(state.config, s.file.config).rows.filter(r => r.state === 'differs').length;
    if (!n) return;
    $('#warnings').insertAdjacentHTML('beforeend', `<div class="banner ok" id="starterBanner">This version of the app comes with a different version of ${plural(n, 'setting')} you have.<span class="spacer"></span><button class="link" id="stSkip">Not now</button><button class="link" id="stSee">See them</button></div>`);
    $('#stSkip').addEventListener('click', () => { $('#starterBanner').remove(); state.config.settings.starterSeen = s.seen; saveConfig(); });
    $('#stSee').addEventListener('click', openStarter);
  }

  // starter: '' for a file, else the version of the app's own settings.
  function showTransfer(f, starter) {
    const cmp = Transfer.compare(state.config, f.config);
    // The app's own settings that are not here were deleted here: new ones are added at the start.
    const pick = r => (r.state === 'new' && !starter) || (!!starter && r.state === 'differs' && Transfer.extendsMine(r));
    state.transfer = {
      file: f, cmp, starter, mode: 'add', root: !starter && !!cmp.root.file && !cmp.root.mine,
      // New things are picked. Where both have their own version, yours stays unless you say so; only the app's own
      // newer wording, or the same settings with something added, is picked too.
      items: new Set(cmp.rows.filter(pick).map(r => r.item.id)),
      profiles: new Set(cmp.profiles.filter(r => (r.state === 'new' && !starter) || (r.state === 'differs' && r.profile.id.startsWith('prf-pc-'))).map(r => r.profile.id)),
      setups: new Set(cmp.setups.filter(r => r.state === 'new').map(r => r.setup.id))
    };
    $('#trInfo').textContent = f.exportedAt && !isNaN(new Date(f.exportedAt)) ? 'Exported ' + new Date(f.exportedAt).toLocaleString() : '';
    renderTransfer();
  }

  const kindLabel = it => ({ path: 'PATH', folder: 'Folder', power: 'Power', registry: 'Registry' }[itemTypeOf(it.ops)]);
  function transferRowHtml(r, picked) {
    const it = r.item;
    const both = r.state === 'differs' && r.values;
    const ops = (label, x) => stateOrder(x).filter(w => w === 'on' || hasOff(x)).map(w => `<h4 class="opshead">${label}${esc(hasOff(x) ? stateWord(x, w) : 'What it does')}</h4>${opsTableHtml(opsFor(x, w))}`).join('');
    const what = r.state === 'differs' && !r.values ? ' <span class="tag">only the text differs</span>' : '';
    return `<tr><td class="cb"><input type="checkbox" data-tritem="${esc(it.id)}" ${picked ? 'checked' : ''} aria-label="${esc(it.name)}"></td>
      <td><details><summary>${esc(it.name)}${what}</summary>${r.mine && r.mine.name !== it.name ? `<div class="notes">Yours is called ${esc(r.mine.name)}</div>` : ''}${both ? ops('Yours: ', r.mine) + ops('File: ', it) : ops('', it)}</details></td>
      <td>${esc(it.category || 'Uncategorized')}</td><td>${kindLabel(it)} ${riskTags(allOps(it))}</td></tr>`;
  }

  function renderTransfer() {
    const t = state.transfer;
    if (!t) return;
    const add = t.mode === 'add';
    const by = s => t.cmp.rows.filter(r => r.state === s);
    const fresh = by('new'), diff = by('differs'), same = by('same');
    const radio = (v, label) => `<label><input type="radio" name="trMode" value="${v}" ${t.mode === v ? 'checked' : ''}>${label}</label>`;
    let h = '<div class="card">' + (t.starter ? '<h3>Settings that come with the app</h3>' : `<h3>What to do with this file</h3>
      <div class="modes" role="radiogroup" aria-label="What to do with this file">${radio('add', 'Add to my library')}${radio('replace', 'Replace my library')}</div>`) +
      `<p>${plural(t.file.config.items.length, 'item')}${t.starter ? '' : ' in the file'}: <b>${fresh.length}</b> ${t.starter ? 'not in your library' : 'new'}, <b>${diff.length}</b> different from yours, <b>${same.length}</b> the same.</p>`;
    if (t.file.skipped.length) {
      h += `<div class="banner warn"><div><b>${plural(t.file.skipped.length, 'item')} cannot be imported:</b><ul>${t.file.skipped.slice(0, 20).map(s => `<li>${esc(s.name)}: ${esc(s.why)}</li>`).join('')}</ul></div></div>`;
    }
    if (add) {
      const table = (title, hint, rows, key) => (rows.length ? `<h3 class="fphead">${title} <span class="muted small">${hint}</span></h3>
        <div class="trlist" data-key="${key}"><table class="cands"><thead><tr><th class="cb"><input type="checkbox" data-trall="${key}" ${rows.every(r => t.items.has(r.item.id)) ? 'checked' : ''} aria-label="Select all"></th><th>Name</th><th>Category</th><th>Kind</th></tr></thead><tbody>${rows.map(r => transferRowHtml(r, t.items.has(r.item.id))).join('')}</tbody></table></div>` : '');
      h += table(t.starter ? 'Not in your library' : 'New', t.starter ? '- you deleted these; tick the ones you want back' : '- will be added', fresh, 'new') + table('Different from yours', t.starter ? '- ticked ones get the version of the app; untick any you changed yourself and want to keep' : '- tick the ones to replace with the version in the file', diff, 'differs');
      const pr = t.cmp.profiles.filter(r => r.state !== 'same');
      if (pr.length) {
        h += '<h3 class="fphead">Profiles</h3>' + pr.map(r => `<label class="inline trline"><input type="checkbox" data-trprof="${esc(r.profile.id)}" ${t.profiles.has(r.profile.id) ? 'checked' : ''}>${esc(r.profile.name)} (${plural(r.profile.items.length, 'item')})${r.state === 'differs' ? ' <span class="tag">replaces yours</span>' : ''}</label>`).join('');
      }
      const su = t.cmp.setups.filter(r => r.state !== 'same');
      if (su.length) {
        h += '<h3 class="fphead">Setups</h3>' + su.map(r => `<label class="inline trline"><input type="checkbox" data-trsetup="${esc(r.setup.id)}" ${t.setups.has(r.setup.id) ? 'checked' : ''}>${esc(r.word || 'Power setup')}: ${esc(r.setup.name)}${r.state === 'differs' ? ' <span class="tag">replaces yours</span>' : ''}</label>`).join('');
      }
      if (t.cmp.root.differs && !t.starter) {
        h += `<h3 class="fphead">Folder root</h3><label class="inline trline"><input type="checkbox" id="trRoot" ${t.root ? 'checked' : ''}>Use the file's root: <code>${esc(t.cmp.root.file)}</code></label>` +
          (t.cmp.root.mine ? `<p class="hint">Yours is <code>${esc(t.cmp.root.mine)}</code>. The targets of redirected folders usually start at the root, so changing it changes where they point.</p>` : '');
      }
    } else {
      const matched = new Set(t.cmp.rows.filter(r => r.mine).map(r => r.mine.id));
      const gone = state.config.items.filter(i => !matched.has(i.id));
      h += '<p>Your library becomes a copy of the file, with its profiles, folder root and groups.</p>' +
        (gone.length ? `<div class="banner warn"><div><b>${plural(gone.length, 'item')} in your library ${gone.length === 1 ? 'is' : 'are'} not in the file and will be removed from it:</b> ${gone.slice(0, 12).map(i => esc(i.name)).join(', ')}${gone.length > 12 ? ` and ${gone.length - 12} more` : ''}. Settings already applied on your PCs stay as they are.</div></div>` : '');
    }
    const n = t.items.size, m = t.profiles.size, q = t.setups.size;
    const nothing = add ? !n && !m && !q && !t.root : !t.file.config.items.length;
    h += `<p class="hint">A copy of your library is saved first, so you can go back. If you share the library between PCs, the import is for all of them.</p>
      <button id="trGo" class="strong" ${nothing ? 'disabled' : ''}>${add ? (nothing ? 'Nothing to import' : `${t.starter ? 'Add' : 'Import'} ${[n && plural(n, 'item'), m && plural(m, 'profile'), q && plural(q, 'power setup'), t.root && 'the folder root'].filter(Boolean).join(', ')}`) : 'Replace my library'}</button></div>`;
    // Drawn again after every tick: keep what was opened and scrolled.
    const rowId = d => d.closest('tr').querySelector('input').dataset.tritem;
    const scroll = {}, open = new Set($$('#trPreview tr details[open]').map(rowId));
    $$('.trlist').forEach(x => { scroll[x.dataset.key] = x.scrollTop; });
    $('#trPreview').innerHTML = h;
    $$('#trPreview tr details').forEach(d => { d.open = open.has(rowId(d)); });
    $$('.trlist').forEach(x => { x.scrollTop = scroll[x.dataset.key] || 0; });
  }

  async function runTransfer() {
    const t = state.transfer;
    if (!t) return;
    if (t.mode === 'replace' && !(await confirmDialog('Replace my library', `<p>Replace your whole library (${plural(state.config.items.length, 'item')}) with the ${plural(t.file.config.items.length, 'item')} in the file? A copy of yours is saved first.</p>`, 'Replace', true))) return;
    const next = normalizeConfig(t.mode === 'replace' ? Transfer.replace(state.config, t.cmp, t.file.config) : Transfer.merge(state.config, t.cmp, t.file.config, t));
    if (t.starter) next.settings.starterSeen = t.starter;
    const copy = await busy('Importing...', async () => {
      clearTimeout(saveTimer);
      await saveConfig();   // anything still waiting to be saved belongs in the copy
      const b = await api('POST', '/api/config/backup');
      await api('PUT', '/api/config', JSON.stringify(next, null, 2));
      return b;
    });
    if (!copy) return;   // the library on disk and on screen is still the old one
    state.config = next;
    state.transfer = null;
    state.status = {};
    state.category = '';
    if (t.starter && $('#starterBanner')) $('#starterBanner').remove();
    $('#trFile').value = '';
    $('#trInfo').textContent = '';
    $('#trPreview').innerHTML = `<div class="banner ok"><div><b>Imported.</b> Your library has ${plural(next.items.length, 'item')} and ${plural(next.profiles.length, 'profile')}. Nothing on this PC has changed yet.
      ${copy.file ? `<div class="notes">Your previous library: <code>${esc(copy.file)}</code>. Import that file to go back.</div>` : ''}</div><span class="spacer"></span>
      ${next.profiles.length ? '<button class="small" data-trprofiles>Show the profiles</button>' : ''}</div>`;
    renderLibrary();
    renderProfiles();
    checkStatus(next.items).catch(e => toast('Could not check status: ' + e.message, 'error'));
  }

  // ------------------------------------------------------------------ the walk-through (Help)
  // Step by step through the app: each step opens its tab, dims the page except its areas (a ring round each) and
  // explains them. Help starts it; a brand-new library (made from starter.json) starts it once by itself.
  // at: the areas, as selectors; one ending in '*' takes every match, the others the first.
  const TOUR = [
    { tab: 'library', at: ['#scanStamp', '#btnScan'], title: 'Scan this PC',
      text: 'Reads every setting this app knows about from this PC, without changing anything. Every tab shows that reading, and the time next to it says how old it is. It runs when the app opens and after each Apply or Undo; click it after you change something in Windows yourself.' },
    { tab: 'library', at: ['#libList'], title: 'The Library',
      text: 'Every setting you keep, in groups such as Taskbar and File Explorer. The app comes with a starter set, and you can add your own.' },
    { tab: 'library', at: ['#libList tr.item'], title: 'One setting',
      text: 'Click its name to see what it does and what each state means. The status shows how this PC is set now, and Needs says if it takes a restart or signing out to show.' },
    { tab: 'library', at: ['#libList tr.item td.actions'], title: 'Change one setting',
      text: 'Click a state and this PC has it straight away; click the other one to go back. What the PC had before is saved first, and Undo in the details of the setting puts exactly that back. To set up a whole PC at once, use a profile.' },
    { tab: 'folders', at: ['#folderView'], title: 'Folders',
      text: 'Move Desktop, Documents, Downloads and the others to one place, such as OneDrive. On points Windows at the new place and Off puts it back; you choose whether the files move with it.' },
    { tab: 'browser', at: ['#browserView table'], title: 'Browser',
      text: 'One default browser for web links and PDFs, no more "make me your default" reminders, and your own start page, such as LaunchPad. Firefox takes the page from here; for Edge and Chrome the tab shows the steps and checks them.' },
    { tab: 'path', at: ['#tab-path .card'], title: 'PATH',
      text: 'Make a program such as terraform.exe work from any command prompt by adding its folder to PATH. Nothing else in PATH is touched.' },
    { tab: 'power', at: ['#powerView table'], title: 'Power',
      text: 'Sleep or hibernate, the lid and buttons, the screen and Power mode, plugged in and on battery, in one table. Change rows, then Apply changes only what differs.' },
    { tab: 'power', at: ['#pwSetup', '#pwSave'], title: 'Setups',
      text: 'Keep the Power table (or the Browser one) under a name such as Laptop, then pick it from the same list on your other PCs.' },
    { tab: 'profiles', sub: 'profiles', at: ['#btnSnapProfile'], title: 'Save this PC as a profile',
      text: 'When a PC is set up the way you like, keep all of it as a profile: the Library\'s settings, Folders, PATH, Power and Browser.' },
    { tab: 'profiles', sub: 'profiles', at: ['#profList'], title: 'Audit, open or apply a profile',
      text: 'Audit compares this PC with a profile, and can apply a single row. Open shows a profile next to this PC and lets you change it. Apply to this PC lists every change the profile would make, tab by tab. Untick what you want to leave as it is, and one Apply sets the rest.' },
    { tab: 'profiles', sub: 'transfer', at: ['#sub-transfer .card*'], title: 'Export, Import and backups',
      text: 'Export saves your whole library to a file, to set up a new copy of the app; Import shows what is in a file before it changes anything. A copy of your library is also kept each day you change it.' },
    { tab: 'add', at: ['#tab-add .subtabs'], title: 'Add settings',
      text: 'Capture a setting the Library does not have yet: import a .reg file, read a registry key, or watch what changes while you flip a switch in Windows Settings.' },
    { tab: 'logs', at: ['.tabs [data-tab=logs]', '#btnUpdate', '#btnHelp'], title: 'Logs, updates and Help',
      text: 'Logs records every Apply and Undo on this PC. Check for updates installs new versions of the app and leaves your library as it is. Help shows this tour again any time.' }
  ];
  const tour = { i: -1, back: '' };

  function startTour() {
    if (tour.i >= 0) return;
    const a = $('.tabs button.active');
    tour.back = a ? a.dataset.tab : 'library';
    tour.prof = state.prof;   // the steps show the list of profiles
    state.prof = null;
    $('#tour').hidden = false;
    if (!state.config.settings.tourSeen) { state.config.settings.tourSeen = '1'; saveConfig(); }
    showTourStep(0);
  }
  function endTour() {
    if (tour.i < 0) return;
    tour.i = -1;
    $('#tour').hidden = true;
    state.prof = tour.prof;
    showTab(tour.back || 'library');
  }
  function tourAreas(step) {
    const els = [];
    for (const s of step.at) {
      if (s.endsWith('*')) els.push(...$$(s.slice(0, -1)));
      else { const e = $(s); if (e) els.push(e); }
    }
    return els.filter(e => e.offsetParent !== null || e.getClientRects().length);
  }
  async function showTourStep(i) {
    tour.i = i;
    const step = TOUR[i];
    showTab(step.tab);
    if (step.sub) showSub(step.sub);
    const els = tourAreas(step);
    if (els.length) els[0].scrollIntoView({ block: els[0].getBoundingClientRect().height > innerHeight * 0.6 ? 'start' : 'center' });
    $('#tourCount').textContent = `Step ${i + 1} of ${TOUR.length}`;
    $('#tourTitle').textContent = step.title;
    $('#tourText').textContent = step.text;
    $('#tourBack').disabled = i === 0;
    $('#tourNext').textContent = i === TOUR.length - 1 ? 'Done' : 'Next';
    // Let the tab draw and the scroll settle first.
    await new Promise(r => setTimeout(r, 80));
    if (tour.i !== i) return;
    placeTour();
    $('#tourNext').focus();
  }
  // The holes in the shade and the rings go round the areas as they are on screen now; the card goes below them,
  // above them, or in a corner when they fill the window.
  function placeTour() {
    if (tour.i < 0) return;
    const pad = 6, vw = innerWidth, vh = innerHeight;
    const rects = tourAreas(TOUR[tour.i]).map(e => e.getBoundingClientRect()).map(r => ({
      left: Math.max(4, r.left - pad), top: Math.max(4, r.top - pad), right: Math.min(vw - 4, r.right + pad), bottom: Math.min(vh - 4, r.bottom + pad)
    })).filter(r => r.right > r.left && r.bottom > r.top);
    $('#tourHoles').innerHTML = rects.map(r => `<rect x="${r.left}" y="${r.top}" width="${r.right - r.left}" height="${r.bottom - r.top}" rx="8" fill="black"></rect>`).join('');
    $('#tourRings').innerHTML = rects.map(r => `<div class="tourring" style="left:${r.left}px;top:${r.top}px;width:${r.right - r.left}px;height:${r.bottom - r.top}px"></div>`).join('');
    const card = $('#tourCard'), cw = card.offsetWidth, ch = card.offsetHeight, gap = 14;
    let left = 16, top = vh - ch - 16;
    if (rects.length) {
      const box = { left: Math.min(...rects.map(r => r.left)), top: Math.min(...rects.map(r => r.top)), right: Math.max(...rects.map(r => r.right)), bottom: Math.max(...rects.map(r => r.bottom)) };
      left = Math.min(Math.max(16, box.left), vw - cw - 16);
      if (box.bottom + gap + ch <= vh - 8) top = box.bottom + gap;
      else if (box.top - gap - ch >= 8) top = box.top - gap - ch;
      else { left = vw - cw - 24; top = vh - ch - 24; }
    } else { left = (vw - cw) / 2; top = (vh - ch) / 2; }
    card.style.left = left + 'px';
    card.style.top = top + 'px';
  }

  // ------------------------------------------------------------------ logs
  async function loadLogs() {
    let r;
    try { r = await api('GET', '/api/logs'); } catch (e) { toast(e.message, 'error'); return; }
    const logs = r.logs || [];
    $('#logList').innerHTML = logs.length
      ? logs.map(l => `<button class="navitem" data-logname="${esc(l.name)}">${esc(l.name.replace(/\.log$/, ''))}<small>${new Date(l.time).toLocaleString()}</small></button>`).join('')
      : '<p class="muted">No apply or undo runs on this PC yet.</p>';
    if (logs.length && !$('#logView').textContent) openLog(logs[0].name);
  }

  async function openLog(name) {
    $$('#logList .navitem').forEach(b => b.classList.toggle('active', b.dataset.logname === name));
    try { $('#logView').textContent = await api('GET', '/api/log?name=' + encodeURIComponent(name)); }
    catch (e) { $('#logView').textContent = e.message; }
  }

  // Restart the configurator server (same port and token), wait until it answers, then reload this page.
  async function restartApp() {
    if (!(await confirmDialog('Restart app', '<p>Restart Workstation Configurator? The server restarts with the same admin rights and this window reloads. Your library is already saved.</p>', 'Restart'))) return;
    await restartServer('Restarting the configurator...');
  }

  async function restartServer(label) {
    $('#busyText').textContent = label;
    $('#busy').hidden = false;
    try { await fetch('/api/restart', { method: 'POST', headers: { 'X-Token': token } }); } catch (e) { /* the old server may close the connection first */ }
    await new Promise(r => setTimeout(r, 1000));
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      try {
        const res = await fetch('/api/ping', { headers: { 'X-Token': token } });
        if (res.ok) { location.reload(); return; }
      } catch (e) { /* not up yet */ }
      await new Promise(r => setTimeout(r, 500));
    }
    $('#busy').hidden = true;
    setServerDown();
    toast('The configurator did not come back. Start it again with Start.cmd.', 'error');
  }

  // ------------------------------------------------------------------ events
  function bind() {
    $$('.tabs button[data-tab]').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));
    $$('.subtabs button').forEach(b => b.addEventListener('click', () => showSub(b.dataset.sub)));

    $('#btnSettings').addEventListener('click', openSettings);
    $('#btnHelp').addEventListener('click', startTour);
    $('#tourNext').addEventListener('click', () => (tour.i < TOUR.length - 1 ? showTourStep(tour.i + 1) : endTour()));
    $('#tourBack').addEventListener('click', () => { if (tour.i > 0) showTourStep(tour.i - 1); });
    $('#tourSkip').addEventListener('click', endTour);
    document.addEventListener('keydown', e => {
      if (tour.i < 0) return;
      if (e.key === 'Escape') { e.preventDefault(); endTour(); }
      else if (e.key === 'ArrowRight') $('#tourNext').click();
      else if (e.key === 'ArrowLeft' && tour.i > 0) showTourStep(tour.i - 1);
    });
    window.addEventListener('resize', placeTour);
    window.addEventListener('scroll', placeTour, true);
    $('#settingsClose').addEventListener('click', () => $('#settingsDlg').close());
    $('#updAuto').addEventListener('change', setAutoCheck);
    $('#btnRestartApp').addEventListener('click', restartApp);
    $('#btnQuit').addEventListener('click', async () => {
      if (!(await confirmDialog('Quit', '<p>Stop the Workstation Configurator server? Your library is already saved.</p>', 'Quit'))) return;
      try { await api('POST', '/api/shutdown'); } catch (e) { /* already gone */ }
      document.body.innerHTML = '<div class="stopped">Workstation Configurator has stopped. You can close this window.</div>';
    });

    // library toolbar
    $('#libCategory').addEventListener('change', e => { state.category = e.target.value; renderLibrary(); });
    $('#libSearch').addEventListener('input', e => { state.search = e.target.value; renderLibrary(); });
    $('#btnScan').addEventListener('click', () => scanPc(true));
    $('#btnRestartExplorer').addEventListener('click', restartExplorer);
    document.addEventListener('click', e => { if (e.target.closest('[data-explorer]')) restartExplorer(); });   // in the result of an Apply
    $('#expandAll').addEventListener('click', () => { visibleItems().forEach(i => state.expanded.add(i.id)); renderLibrary(); });
    $('#collapseAll').addEventListener('click', () => { state.expanded.clear(); renderLibrary(); });

    $('#libList').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.toggle) {
        const id = b.dataset.toggle;
        if (state.expanded.has(id)) state.expanded.delete(id); else state.expanded.add(id);
        renderLibrary();
      } else if (b.dataset.edit) {
        const it = itemById(b.dataset.edit);
        if (isFolderItem(it)) showTab('folders'); else if (isPathItem(it)) showTab('path'); else openEditor(it, false);
      } else if (b.dataset.editrow) {
        state.expanded.add(b.dataset.editrow);
        renderLibrary();
        const box = $(`#libList tr.item[data-id="${CSS.escape(b.dataset.editrow)}"] + tr.detail details.regvals`);
        if (box) { box.open = true; box.scrollIntoView({ block: 'nearest' }); }
      } else if (b.dataset.del) {
        deleteItem(b.dataset.del);
      } else if (b.dataset.turn) {
        turnItem(b.dataset.id, b.dataset.turn);
      } else if (b.dataset.undo) {
        undoItem(itemById(b.dataset.undo));
      }
    });

    // editor
    for (const box of ['edOps', 'edOffOps']) {
      $('#' + box).addEventListener('change', e => {
        const f = e.target.dataset.f;
        if (f === 'action' || f === 'kind') {
          const rows = collectRows(box);
          const i = Number(e.target.closest('.oprow').dataset.i);
          if (f === 'kind') rows[i].data = rows[i].kind === 'MultiString' ? [] : '';
          renderOpRows(rows, box);
        }
      });
      $('#' + box).addEventListener('click', e => {
        const b = e.target.closest('[data-rm]');
        if (!b) return;
        const rows = collectRows(box);
        rows.splice(Number(b.dataset.rm), 1);
        renderOpRows(rows, box);
      });
    }
    $$('[data-addop]').forEach(btn => btn.addEventListener('click', () => {
      const box = btn.dataset.addop;
      const rows = collectRows(box);
      // A new Off row starts from the matching On row, so usually only the data needs changing.
      const on = box === 'edOffOps' ? collectRows('edOps')[rows.length] : null;
      const last = rows[rows.length - 1];
      rows.push(on ? Object.assign({}, on) : { action: 'set', path: last && last.path ? last.path : 'HKCU\\Software\\', name: '', kind: 'DWord', data: '' });
      renderOpRows(rows, box);
    }));
    $('#edCancel').addEventListener('click', () => $('#editor').close());
    $('#edSave').addEventListener('click', saveEditor);

    // add: import
    $('#impFiles').addEventListener('change', e => loadImportFiles(Array.from(e.target.files)));
    $('#impClearFiles').addEventListener('click', () => { state.importFiles = []; $('#impFiles').value = ''; $('#impFileInfo').textContent = ''; });
    $('#btnParse').addEventListener('click', parseImport);
    $('#impGroup').addEventListener('change', () => { if (state.importCands.length) parseImport(); });
    $('#impPreview').addEventListener('change', e => {
      const t = e.target;
      if (t.dataset.ci === undefined) return;
      const c = state.importCands[Number(t.dataset.ci)];
      if (t.dataset.cf === 'include') { c.include = t.checked; renderImport(); }
      else c[t.dataset.cf] = t.value;
    });
    $('#impPreview').addEventListener('input', e => {
      const t = e.target;
      if (t.dataset.ci !== undefined && t.dataset.cf !== 'include') state.importCands[Number(t.dataset.ci)][t.dataset.cf] = t.value;
    });
    $('#impPreview').addEventListener('click', async e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.copen !== undefined) { const c = state.importCands[Number(b.dataset.copen)]; c.open = !c.open; renderImport(); }
      else if (b.id === 'impAll') { state.importCands.forEach(c => { c.include = true; }); renderImport(); }
      else if (b.id === 'impNone') { state.importCands.forEach(c => { c.include = false; }); renderImport(); }
      else if (b.id === 'impAdd') {
        const chosen = state.importCands.filter(c => c.include);
        await addCandidates(chosen);
        state.importCands = state.importCands.filter(c => !c.include).map(c => Object.assign(c, { dup: true }));
        renderImport();
      }
    });

    // add: read
    $('#btnRead').addEventListener('click', () => readKey($('#readPath').value));
    $('#readPath').addEventListener('keydown', e => { if (e.key === 'Enter') readKey($('#readPath').value); });
    $('#readResult').addEventListener('click', async e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.crumb) readKey(b.dataset.crumb);
      else if (b.dataset.sub) readKey(state.readData.path + '\\' + b.dataset.sub);
      else if (b.id === 'rdAdd') {
        const r = state.readData;
        const ops = Array.from(state.readSel).sort((a, b2) => a - b2).map(i => r.values[i]).map(v => ({ action: 'set', path: r.path, name: v.name, kind: v.kind, data: v.data }));
        await addCandidates([{ name: $('#rdName').value, category: $('#rdCat').value, requires: $('#rdReq').value, ops }]);
        state.readSel.clear();
        renderRead();
      }
    });
    $('#readResult').addEventListener('change', e => {
      const t = e.target;
      if (t.id === 'readAll') {
        state.readSel = new Set(t.checked ? state.readData.values.map((v, i) => i).filter(i => !['Error', 'Unknown'].includes(state.readData.values[i].kind)) : []);
        keepFormAndRender(renderRead, 'rd');
      } else if (t.dataset.rv !== undefined) {
        const i = Number(t.dataset.rv);
        if (t.checked) state.readSel.add(i); else state.readSel.delete(i);
        keepFormAndRender(renderRead, 'rd');
      }
    });

    // add: watch
    $('#btnSnap').addEventListener('click', takeSnapshot);
    $('#btnDiff').addEventListener('click', compareSnapshot);
    $('#btnSaveScope').addEventListener('click', async () => {
      state.config.settings.snapshotRoots = linesOf('#watchRoots');
      state.config.settings.snapshotExcludes = linesOf('#watchExcludes');
      await saveConfig();
      toast('Snapshot scope saved.');
    });
    $('#btnResetScope').addEventListener('click', () => {
      state.config.settings.snapshotRoots = DEFAULT_ROOTS.slice();
      state.config.settings.snapshotExcludes = DEFAULT_EXCLUDES.slice();
      renderWatchScope();
      saveConfig();
    });
    $('#watchResult').addEventListener('change', e => {
      const t = e.target;
      if (t.dataset.di !== undefined) { state.diff[Number(t.dataset.di)].include = t.checked; keepFormAndRender(renderDiff, 'wd'); }
    });
    $('#watchResult').addEventListener('click', async e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.id === 'dAll' || b.id === 'dNone') { state.diff.forEach(c => { c.include = b.id === 'dAll'; }); keepFormAndRender(renderDiff, 'wd'); }
      else if (b.id === 'wdAdd') {
        const ops = state.diff.filter(c => c.include).map(changeToOp).filter(Boolean);
        await addCandidates([{ name: $('#wdName').value, category: $('#wdCat').value, requires: $('#wdReq').value, ops }]);
        state.diff = state.diff.filter(c => !c.include);
        if (state.diff.length) renderDiff();
        else $('#watchResult').innerHTML = '<div class="empty">Saved to the library. Make another change and click Compare again, or retake the before snapshot.</div>';
      }
    });

    // add: power
    $('#btnPwLookup').addEventListener('click', lookupPower);
    $('#pwQuery').addEventListener('keydown', e => { if (e.key === 'Enter') lookupPower(); });
    $('#pwResult').addEventListener('click', e => { if (e.target.id === 'pwAdd') addPowerItem(); });

    // add: blank
    $('#btnBlank').addEventListener('click', () => openEditor({
      id: newItemId(), type: 'registry', name: '', category: '', requires: 'none', notes: '',
      ops: [{ action: 'set', path: 'HKCU\\Software\\', name: '', kind: 'DWord', data: '' }]
    }, true));

    // profiles
    $('#btnSnapProfile').addEventListener('click', saveSnapshot);
    $('#profList').addEventListener('click', e => {
      const b = e.target.closest('button');
      const p = b && profileById(b.dataset.pfopen || b.dataset.pfaudit || b.dataset.pfapply || b.dataset.pfrename || b.dataset.pfdel);
      if (!p) return;
      if (b.dataset.pfopen) openProfile(p);
      else if (b.dataset.pfaudit) openProfile(p, true);
      else if (b.dataset.pfapply) applyProfile(p);
      else if (b.dataset.pfrename) renameProfile(p);
      else deleteProfile(p);
    });
    $('#pfBack').addEventListener('click', closeProfile);
    $('#pfOnly').addEventListener('change', e => { state.prof.show = e.target.checked ? 'diff' : 'in'; renderProfile(); });
    $('#pfEdit').addEventListener('click', () => { const p = profileById(state.prof.id); if (p) openProfile(p); });
    $('#pfApply').addEventListener('click', () => applyProfile(state.prof.draft));
    $('#pfSave').addEventListener('click', pfSave);
    $('#pfSaveAs').addEventListener('click', pfSaveAs);
    $('#pfReset').addEventListener('click', () => { const s = state.prof; s.draft = pfClone(profileById(s.id)); s.base = pfSig(s.draft); s.pagePicked = false; s.touched.clear(); renderProfile(); });
    $('#pfShow').addEventListener('change', e => { state.prof.show = e.target.value; state.prof.touched.clear(); renderProfile(); });
    $('#pfRows').addEventListener('change', e => { if (e.target.dataset.pf) pfEdit(e.target.dataset.pf, e.target.value); else if (e.target.id === 'pfPage') renderProfile(); });
    $('#pfRows').addEventListener('input', e => {
      if (e.target.id !== 'pfPage') return;
      const s = state.prof;
      s.draft.page = e.target.value; s.pagePicked = true; s.touched.add('page');
      pfBar(pfSections());
    });
    $('#pfRows').addEventListener('click', async e => {
      const one = e.target.closest('[data-pfone]'), hand = e.target.closest('[data-pfhand]');
      if (one) { applyProfile(pfPart(one.dataset.pfone), { key: one.dataset.pfone, name: one.dataset.name }); return; }
      if (hand) { pfHand(hand.dataset.pfhand); return; }
      if (e.target.id !== 'pfBrowse') return;
      const r = await busy('Choose the page in the Windows file picker...', () => api('POST', '/api/browser/browse'));
      if (r && r.path && state.prof) { state.prof.draft.page = toOneDrive(r.path); state.prof.touched.add('page'); renderProfile(); }
    });
    $('#profResult').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.pflog) { showTab('logs'); openLog(b.dataset.pflog); }
      else if (b.dataset.pfclose !== undefined) $('#profResult').innerHTML = '';
    });
    $('#bkView').addEventListener('click', e => { const b = e.target.closest('[data-bkopen]'); if (b) openBackup(b.dataset.bkopen); });
    // folders
    $('#folderView').addEventListener('click', async e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.id === 'fdRootSave') {
        state.config.settings.folderRoot = $('#fdRoot').value.trim();
        await saveConfig();
        toast('Folder root saved.');
        loadFolders(true);
      } else if (b.dataset.fundo) {
        undoItem(itemById(b.dataset.fundo));
      } else if (b.dataset.del) {
        deleteItem(b.dataset.del);
      } else if (b.dataset.fadd) {
        const it = newFolderItem(b.dataset.fadd);
        if (itemById(it.id)) it.id = newItemId();
        state.config.items.push(it);
        await saveConfig();
        try { await checkStatus([it]); } catch (x) { toast(x.message, 'error'); }
        renderFolders();
      } else if (b.dataset.turn) {
        turnItem(b.dataset.id, b.dataset.turn);
      }
    });
    $('#folderView').addEventListener('change', e => {
      const t = e.target;
      const id = t.dataset.fmode || t.dataset.fpath || t.dataset.fperpc;
      if (id) saveFolderTarget(id);
    });
    $('#folderView').addEventListener('keydown', e => {
      if (e.key === 'Enter' && e.target.id === 'fdRoot') $('#fdRootSave').click();
      else if (e.key === 'Enter' && e.target.dataset.fpath) e.target.blur();
    });

    // power
    $('#powerView').addEventListener('change', e => {
      const x = e.target;
      if (!state.pw) return;
      if (x.dataset.pw) pwEdit(x);
      else if (x.id === 'pwLock') { state.pw.form.lock = x.checked; renderPowerTab(); }
      else if (x.id === 'pwSetup') { if (x.value) pwUseSetup(x.value); else { state.pw.setupId = ''; renderPowerTab(); } }
    });
    $('#powerView').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b || !state.pw) return;
      if (b.id === 'pwApply') pwApply();
      else if (b.id === 'pwUndo') pwUndo();
      else if (b.id === 'pwSave') pwSaveSetup();
      else if (b.id === 'pwDelSetup') pwDeleteSetup();
      else if (b.id === 'pwReset') { const p = state.pw; p.form = JSON.parse(JSON.stringify(p.base)); p.plan = p.read; p.setupId = ''; renderPowerTab(); }
      else if (b.dataset.pwlog) { showTab('logs'); openLog(b.dataset.pwlog); }
    });

    // browser (its select boxes come from pwChoiceSelect, so they carry data-pw="br.*")
    $('#browserView').addEventListener('change', e => {
      const x = e.target, s = state.br;
      if (!s) return;
      const k = x.dataset.pw || (x.id === 'brPage' ? 'br.page' : '');
      if (k === 'br.browser') s.form.browser = x.value;
      else if (k.startsWith('br.quiet.')) s.form.quiet = Object.assign({}, s.form.quiet, { [k.slice(9)]: x.value === 'quiet' });
      else if (k === 'br.page') s.form.page = x.value.trim();
      else if (k === 'br.firefox') s.form.firefox = x.value === 'page';
      else if (x.id === 'brSetup') { if (x.value) brUseSetup(x.value); else { s.setupId = ''; renderBrowserTab(); } return; }
      else return;
      renderBrowserTab();
    });
    $('#browserView').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b || !state.br) return;
      if (b.id === 'brApply') brApply();
      else if (b.id === 'brUndo') brUndo();
      else if (b.id === 'brBrowse') brBrowse();
      else if (b.id === 'brPad') brGetPad();
      else if (b.id === 'brCheck') brCheck();
      else if (b.dataset.brsteps) brSteps(b.dataset.brsteps);
      else if (b.dataset.brcopy) navigator.clipboard.writeText(b.dataset.brcopy).then(() => toast('Copied.'), () => toast('Copying did not work. Select the text and press Ctrl+C.', 'error'));
      else if (b.id === 'brSave') brSaveSetup();
      else if (b.id === 'brDelSetup') brDeleteSetup();
      else if (b.id === 'brReset') { const s = state.br; s.form = JSON.parse(JSON.stringify(s.init)); s.setupId = ''; s.steps = ''; renderBrowserTab(); }
      else if (b.dataset.brlog) { showTab('logs'); openLog(b.dataset.brlog); }
    });

    // PATH
    $('#btnPaAdd').addEventListener('click', addToPath);
    $('#btnPaBrowse').addEventListener('click', browsePath);
    $('#paPath').addEventListener('keydown', e => { if (e.key === 'Enter') addToPath(); });
    $('#pathView').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.turn) turnItem(b.dataset.id, b.dataset.turn);
      else if (b.dataset.del) deleteItem(b.dataset.del);
      else if (b.dataset.prm) removePathEntry(b.dataset.prm);
    });

    // export and import
    $('#btnExportAll').addEventListener('click', exportAll);
    $('#trFile').addEventListener('change', e => openTransferFile(e.target.files[0]));
    $('#btnStarter').addEventListener('click', openStarter);
    $('#trPreview').addEventListener('change', e => {
      const t = state.transfer, x = e.target;
      if (!t) return;
      const flip = (set, id) => (x.checked ? set.add(id) : set.delete(id));
      if (x.name === 'trMode') t.mode = x.value;
      else if (x.dataset.tritem) flip(t.items, x.dataset.tritem);
      else if (x.dataset.trprof) flip(t.profiles, x.dataset.trprof);
      else if (x.dataset.trsetup) flip(t.setups, x.dataset.trsetup);
      else if (x.dataset.trall) t.cmp.rows.filter(r => r.state === x.dataset.trall).forEach(r => flip(t.items, r.item.id));
      else if (x.id === 'trRoot') t.root = x.checked;
      renderTransfer();
    });
    $('#trPreview').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.id === 'trGo') runTransfer();
      else if (b.dataset.trprofiles !== undefined) showSub('profiles');
    });

    // logs
    $('#logList').addEventListener('click', e => {
      const b = e.target.closest('[data-logname]');
      if (b) openLog(b.dataset.logname);
    });
  }

  // Re-render a panel that contains a candidate form without losing what the user typed.
  function keepFormAndRender(fn, prefix) {
    const keep = {};
    for (const s of ['Name', 'Cat', 'Req']) { const el = $('#' + prefix + s); if (el) keep[s] = el.value; }
    fn();
    for (const s of Object.keys(keep)) { const el = $('#' + prefix + s); if (el) el.value = keep[s]; }
  }

  // ------------------------------------------------------------------ start
  async function init() {
    bind();
    if (!token) {
      document.body.innerHTML = '<div class="stopped">Open Workstation Configurator with <b>Start.cmd</b>.<br>This page needs the session link that Start.cmd opens.</div>';
      return;
    }
    startPage();
    try {
      state.info = await api('GET', '/api/info');
      state.config = normalizeConfig(await api('GET', '/api/config'));
    } catch (e) {
      document.body.innerHTML = `<div class="stopped">${esc(e.message)}</div>`;
      return;
    }
    const got = await addNewSettings();
    renderHeader();
    renderWatchScope();
    renderLibrary();
    refreshUndo();
    // Scan this PC on launch (read-only), without blocking the window. The time it shows is checked each minute.
    scanPc(false);
    setInterval(renderScanStamp, 60000);
    // A brand-new library: walk through the app once, when the first scan has filled the tabs.
    if (state.info.newLibrary && !state.config.settings.tourSeen) (state.scanning || Promise.resolve()).then(startTour);

    $('#btnUpdate').addEventListener('click', () => checkForUpdate(true));
    showUpdateState();
    checkForUpdate(false);
    tellStarter(got);
  }

  init();
})();
