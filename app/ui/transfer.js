/* transfer.js - the export file (a whole library) and how it is read and merged into another one.
   No page code: works in the browser (window.Transfer) and in Node (module.exports) for tests.
   File: { format, formatVersion, exportedAt, appVersion, config: { schemaVersion, items, profiles, settings } }.
   settings.powerSetups: the named setups of the Power tab (see cleanSetup).
   A plain config.json is read too, so a backup copy of a library can be imported as well. */
(function (root) {
  'use strict';
  const FORMAT = 'workstation-configurator';
  const FORMAT_VERSION = 2;   // 2: labels, the words for an item's two states. Without them "Fast Startup" would read the wrong way round.
  const SCHEMA_VERSION = 1;
  const KINDS = ['String', 'ExpandString', 'MultiString', 'DWord', 'QWord', 'Binary', 'None'];
  const REQUIRES = ['none', 'explorer', 'signout', 'reboot'];
  const GUID = /^\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?$/i;
  const FOLDER_KEYS = ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Videos', 'Favorites', 'SavedGames', 'Links', 'Contacts', 'Searches'];
  const clone = v => JSON.parse(JSON.stringify(v));
  const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
  const text = v => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
  const low = v => String(v == null ? '' : v).toLowerCase();

  // ---------------------------------------------------------------- comparing
  function opSig(o) {
    if (o.action === 'path') return ['path', o.scope, o.mode, low(o.dir)].join('|');
    if (o.action === 'folder') return ['folder', low(o.folder), low(o.path)].join('|');
    if (o.action === 'hibernate') return 'hibernate|' + !!o.on + (o.type === 'full' ? '|full' : '');
    if (o.action === 'plan') return 'plan|' + low(o.scheme);
    if (o.action === 'powermode') return 'powermode|' + low(o.ac) + '|' + low(o.dc);
    if (o.action === 'defaults') return 'defaults|' + (Array.isArray(o.assoc) ? o.assoc.map(a => low(a.id) + '=' + low(a.progId)).sort().join(',') : '');
    if (o.action === 'power') return ['power', low(o.subgroup), low(o.setting), o.ac, o.dc].join('|');
    return [o.action, low(o.path), low(o.name), o.kind || '', JSON.stringify(o.data == null ? '' : o.data)].join('|');
  }
  const sig = ops => (ops || []).map(opSig).sort().join('\n');
  const fullSig = it => sig(it.ops) + '\n--\n' + sig(it.offOps);
  // Everything a person can see of an item, whatever the order of its fields.
  function wordsOf(it) {
    const d = it.details || {};
    return JSON.stringify([it.name, it.category || '', it.requires || 'none', it.notes || '', Object.keys(d).filter(k => d[k]).sort().map(k => [k, d[k]]), it.labels ? [it.labels.on, it.labels.off] : 0]);
  }
  const folderOf = it => { const o = (it.ops || []).find(x => x.action === 'folder'); return o ? low(o.folder) : ''; };
  const profileSig = p => JSON.stringify([p.name, p.description || '', p.items.slice().sort(), p.off.slice().sort(), sorted(p.power || null), sorted(p.browser || null), p.page === undefined ? null : p.page].concat(p.page && Array.isArray(p.pageIn) && p.pageIn.length < BROWSERS.length ? [p.pageIn.slice().sort()] : []));

  // ---------------------------------------------------------------- export
  // pc (optional): { id, name, states } - adds a profile with what is On and Off on that PC.
  function pcProfile(config, pc, date) {
    const on = [], off = [];
    for (const it of config.items) { const s = pc.states[it.id]; if (s === 'on') on.push(it.id); else if (s === 'off') off.push(it.id); }
    if (!on.length && !off.length) return null;
    // The same PC always gives the same id, so importing a newer export updates its profile.
    let h = 5381; for (const c of String(pc.id)) h = ((h * 33) ^ c.charCodeAt(0)) >>> 0;
    return { id: 'prf-pc-' + h.toString(16).padStart(8, '0'), name: `As set on ${pc.name}`, description: `What was On and Off on ${pc.name} on ${date}`, items: on.concat(off), off };
  }
  function build(config, opt) {
    const c = clone(config);
    const at = opt.date || new Date().toISOString();
    const p = opt.pc && pcProfile(c, opt.pc, opt.day || at.slice(0, 10));
    if (p) c.profiles = c.profiles.filter(x => x.id !== p.id).concat(p);
    return { format: FORMAT, formatVersion: FORMAT_VERSION, exportedAt: at, appVersion: opt.appVersion || '', config: c };
  }

  // ---------------------------------------------------------------- reading a file: nothing in it is trusted
  function badOp(o) {
    if (!isObj(o)) return 'an operation is not readable';
    switch (o.action) {
      case 'set': case 'deleteValue': case 'deleteKey': case 'createKey':
        if (typeof o.path !== 'string' || !/^(HK(CU|LM|CR|U|CC)|HKEY_[A-Z_]+)\\./i.test(o.path)) return 'a registry path is not valid';
        if (o.name != null && typeof o.name !== 'string') return 'a value name is not text';
        if (o.action === 'set' && !KINDS.includes(o.kind)) return 'a value type is not known';
        if (o.action === 'set' && (o.kind === 'MultiString' ? !Array.isArray(o.data) : isObj(o.data) || Array.isArray(o.data))) return 'a value has the wrong data';
        return '';
      case 'power':
        if (typeof o.subgroup !== 'string' || typeof o.setting !== 'string') return 'a power setting is not complete';
        return [o.ac, o.dc].some(v => v != null && v !== '' && !/^\d+$/.test(String(v))) ? 'a power value is not a number' : '';
      case 'hibernate':
        return typeof o.on !== 'boolean' || (o.type != null && o.type !== 'full') ? 'a hibernation setting is not complete' : '';
      case 'defaults':
        return !Array.isArray(o.assoc) || !o.assoc.length || o.assoc.some(a => !isObj(a) || !DEFAULT_IDS.includes(low(a.id)) || typeof a.progId !== 'string' || !/^[\w.\-]{1,100}$/.test(a.progId) || typeof a.app !== 'string')
          ? 'a default app is not complete' : '';
      case 'powermode':
        return [o.ac, o.dc].some(v => v != null && !(typeof v === 'string' && POWER_MODES.includes(low(v)))) || (o.ac == null && o.dc == null) ? 'a power mode is not complete' : '';
      case 'plan':
        return typeof o.scheme !== 'string' || !GUID.test(o.scheme) ? 'a power plan is not complete' : '';
      case 'folder':
        return !FOLDER_KEYS.includes(o.folder) || typeof o.path !== 'string' || !o.path ? 'a folder redirection is not complete' : '';
      case 'path':
        return !['add', 'remove'].includes(o.mode) || !['user', 'machine'].includes(o.scope) || typeof o.dir !== 'string' || !o.dir ? 'a PATH entry is not complete' : '';
      default: return `this version does not know "${text(o.action).slice(0, 40)}"`;
    }
  }
  // ---------------------------------------------------------------- power setups (the Power tab)
  // { id, name, values }. A value that is null or missing leaves that setting as it is on the PC the setup is used on.
  // Times are in minutes (0 = never); buttons are Windows' own action numbers, or 'standby' for "as Standby mode".
  const SETUP_PICKS = { standby: ['sleep', 'hibernate'], menu: ['standby', 'both'], altF4: ['standby', 'windows'], fastStartup: ['on', 'off'], unattended: ['shown', 'hidden'] };
  const SETUP_PAIRS = { standbyAfter: 71582788, screen: 71582788, disk: 71582788, wakeTimers: 2, usb: 1 };
  const SETUP_BUTTONS = ['powerButton', 'sleepButton', 'lid'];
  // What a default browser opens (the defaults op, Browser tab).
  const DEFAULT_IDS = ['http', 'https', '.htm', '.html', '.pdf'];
  // Power mode (Windows Settings > Power & battery): best power efficiency, balanced, better performance, best performance.
  const POWER_MODES = ['961cc777-2547-4f9d-8174-7d86181b8a7a', '00000000-0000-0000-0000-000000000000', '3af9b8d9-7c97-431d-ad78-34a8bfea439f', 'ded574b5-45a0-4f42-8737-46345c09c238'];
  const whole = (v, max) => (Number.isInteger(v) && v >= 0 && v <= max ? v : null);
  function cleanSetupValues(v) {
    const o = {};
    if (!isObj(v)) return o;
    for (const k of Object.keys(SETUP_PICKS)) if (SETUP_PICKS[k].includes(v[k])) o[k] = v[k];
    for (const k of Object.keys(SETUP_PAIRS)) {
      if (!isObj(v[k])) continue;
      const p = { ac: whole(v[k].ac, SETUP_PAIRS[k]), dc: whole(v[k].dc, SETUP_PAIRS[k]) };
      if (p.ac !== null || p.dc !== null) o[k] = p;
    }
    // A button is 'standby', a number, or { ac, dc } of those when it differs plugged in and on battery.
    const btn = x => x === 'standby' || whole(x, 4) !== null;
    for (const k of SETUP_BUTTONS) {
      if (btn(v[k])) o[k] = v[k];
      else if (isObj(v[k]) && btn(v[k].ac) && btn(v[k].dc)) o[k] = v[k].ac === v[k].dc ? v[k].ac : { ac: v[k].ac, dc: v[k].dc };
    }
    if (isObj(v.plan) && typeof v.plan.guid === 'string' && GUID.test(v.plan.guid)) o.plan = { guid: low(v.plan.guid).replace(/[{}]/g, ''), name: text(v.plan.name).slice(0, 100) };
    if (isObj(v.powerMode)) {
      const m = x => (typeof x === 'string' && POWER_MODES.includes(low(x)) ? low(x) : null), p = { ac: m(v.powerMode.ac), dc: m(v.powerMode.dc) };
      if (p.ac || p.dc) o.powerMode = p;
    }
    if (typeof v.lock === 'boolean') o.lock = v.lock;
    return o;
  }
  // Browser setups (the Browser tab): { browser: 'edge' | 'chrome' | 'firefox', quiet: { edge: true, ... } }.
  // The start page is not in a setup: it is picked on each PC.
  const BROWSERS = ['edge', 'chrome', 'firefox'];
  function cleanBrowserValues(v) {
    const o = {};
    if (!isObj(v)) return o;
    if (BROWSERS.includes(v.browser)) o.browser = v.browser;
    if (isObj(v.quiet)) { const q = {}; for (const b of BROWSERS) if (typeof v.quiet[b] === 'boolean') q[b] = v.quiet[b]; if (Object.keys(q).length) o.quiet = q; }
    return o;
  }
  // The kinds of setup the library keeps: settings.powerSetups and settings.browserSetups.
  const SETUP_KINDS = {
    power: { key: 'powerSetups', prefix: 'pws-', word: 'Power setup', clean: cleanSetupValues },
    browser: { key: 'browserSetups', prefix: 'brs-', word: 'Browser setup', clean: cleanBrowserValues }
  };
  function cleanSetups(list, newId, kind) {
    const k = SETUP_KINDS[kind || 'power'];
    const ids = new Set();
    return (Array.isArray(list) ? list : []).filter(isObj).map(s => {
      let id = typeof s.id === 'string' && s.id && s.id.length <= 100 ? s.id : newId(k.prefix);
      if (ids.has(id)) id = newId(k.prefix);
      ids.add(id);
      return { id, name: text(s.name).trim().slice(0, 80) || k.word, values: k.clean(s.values) };
    });
  }
  const setupSig = s => JSON.stringify([s.name, Object.keys(s.values).sort().map(k => [k, s.values[k]])]);

  // ---------------------------------------------------------------- profiles
  // { id, name, description, items, off } - the library items and the state each is in (off: the ones in their reverse).
  // A profile saved from a PC (a snapshot) also has power (the values of a power setup), browser (those of a browser
  // setup), page (the start page; %OneDrive% stands for the OneDrive folder) and pageIn (the browsers that use it; all when absent). Older copies keep only the first part.
  function cleanProfileParts(raw, p) {
    if (isObj(raw.power)) p.power = cleanSetupValues(raw.power);
    if (isObj(raw.browser)) p.browser = cleanBrowserValues(raw.browser);
    if (typeof raw.page === 'string') p.page = raw.page.trim().slice(0, 2000);
    if (p.page && Array.isArray(raw.pageIn)) p.pageIn = BROWSERS.filter(b => raw.pageIn.includes(b));
    return p;
  }
  const sorted = v => (isObj(v) ? Object.keys(v).sort().map(k => [k, sorted(v[k])]) : v);

  // ---------------------------------------------------------------- items the Power tab took over
  // They were library items before; the tab now sets the same things, so they leave the library and its profiles.
  const MOVED_TO_POWER_TAB = ['itm-hib-enable', 'itm-hib-menu', 'itm-hib-nosleep', 'itm-hib-power', 'itm-hib-button', 'itm-hib-lid', 'itm-hib-idle',
    'itm-hib-altf4', 'itm-hib-s3', 'itm-146ba0128a', 'itm-192d6e5747'];
  const MOVED_PROFILES = ['prf-hibernate'];
  function dropMoved(config) {
    const gone = new Set(MOVED_TO_POWER_TAB);
    config.items = config.items.filter(i => !gone.has(i.id));
    config.profiles = config.profiles.filter(p => !MOVED_PROFILES.includes(p.id));
    for (const p of config.profiles) {
      if (Array.isArray(p.items)) p.items = p.items.filter(x => !gone.has(x));
      if (Array.isArray(p.off)) p.off = p.off.filter(x => !gone.has(x));
    }
    return config;
  }

  // The groups of the Library were made fewer (2026-12). A library that still has the old ones shows it in its order of
  // groups; that order is replaced here, so this runs once and a group you name yourself later is left alone.
  const GROUP_ORDER = ['Desktop and appearance', 'File Explorer', 'Taskbar', 'Start, suggestions and privacy', 'Keyboard, mouse and windows', 'System, remote access and Office', 'Folder locations', 'Power'];
  const GROUPS_WERE = {
    'Appearance and desktop': GROUP_ORDER[0],
    'File Explorer: view': GROUP_ORDER[1], 'File Explorer: navigation pane': GROUP_ORDER[1], 'File Explorer: This PC shortcuts': GROUP_ORDER[1], 'Right-click menus': GROUP_ORDER[1],
    'Start, search and suggestions': GROUP_ORDER[3], 'Privacy': GROUP_ORDER[3],
    'Startup and sign-in': GROUP_ORDER[5], 'Remote access': GROUP_ORDER[5], 'Office and OneDrive': GROUP_ORDER[5], 'System': GROUP_ORDER[5], 'System and power': GROUP_ORDER[5]
  };
  function regroup(config) {
    const order = config.settings.categoryOrder, now = c => (Object.prototype.hasOwnProperty.call(GROUPS_WERE, c) ? GROUPS_WERE[c] : c);
    if (!Array.isArray(order) || !(order.includes('Appearance and desktop') || order.includes('File Explorer: view'))) return config;
    for (const i of config.items) if (i.category) i.category = now(i.category);
    config.settings.categoryOrder = Array.from(new Set(GROUP_ORDER.concat(order.map(now))));
    return config;
  }

  // The words for the two states of an item: both, short and different, or none.
  function cleanLabels(l) {
    const on = isObj(l) ? text(l.on).trim().slice(0, 24) : '', off = isObj(l) ? text(l.off).trim().slice(0, 24) : '';
    return on && off && low(on) !== low(off) ? { on, off } : null;
  }
  function cleanItem(raw, newId) {
    const it = clone(raw);
    if (typeof it.id !== 'string' || !it.id || it.id.length > 100) it.id = newId('itm-');
    for (const k of ['name', 'category', 'notes']) if (it[k] !== undefined) it[k] = text(it[k]);
    if (!it.name) it.name = 'Untitled';
    if (!REQUIRES.includes(it.requires)) it.requires = 'none';
    if (isObj(it.details)) { for (const k of Object.keys(it.details)) it.details[k] = text(it.details[k]); } else delete it.details;
    const labels = cleanLabels(it.labels);
    if (labels) it.labels = labels; else delete it.labels;
    if (!Array.isArray(it.offOps)) delete it.offOps;
    const has = a => it.ops.some(o => o.action === a);
    it.type = has('path') ? 'path' : has('folder') ? 'folder' : has('power') || has('hibernate') || has('plan') || has('powermode') ? 'power' : has('defaults') ? 'browser' : 'registry';
    return it;
  }
  // Returns { config, exportedAt, skipped: [{ name, why }] } or throws with a message for the person importing.
  function read(fileText, newId) {
    let f;
    try { f = JSON.parse(String(fileText).replace(/^\uFEFF/, '')); } catch (e) { throw new Error('This is not a Workstation Configurator file: it is not readable as JSON.'); }
    const wrapped = isObj(f) && f.format === FORMAT;
    if (wrapped && !(f.formatVersion <= FORMAT_VERSION)) throw new Error('This file was made by a newer version of Workstation Configurator. Update this copy first.');
    const c = wrapped ? f.config : f;
    if (!isObj(c) || !Array.isArray(c.items) || (!wrapped && !Array.isArray(c.profiles))) throw new Error('This is not a Workstation Configurator file: there is no library in it.');
    if (c.schemaVersion > SCHEMA_VERSION) throw new Error('This library was made by a newer version of Workstation Configurator. Update this copy first.');
    const skipped = [], items = [], ids = new Set();
    for (const raw of c.items) {
      const name = (isObj(raw) && text(raw.name)) || 'Untitled';
      if (!isObj(raw) || !Array.isArray(raw.ops)) { skipped.push({ name, why: 'it is not complete' }); continue; }
      const why = raw.ops.concat(Array.isArray(raw.offOps) ? raw.offOps : []).map(badOp).find(Boolean);
      if (why) { skipped.push({ name, why }); continue; }
      const it = cleanItem(raw, newId);
      if (ids.has(it.id)) { skipped.push({ name, why: 'its id is in the file twice' }); continue; }
      ids.add(it.id); items.push(it);
    }
    const pids = new Set();
    const profiles = (Array.isArray(c.profiles) ? c.profiles : []).filter(p => isObj(p) && Array.isArray(p.items)).map(p => {
      const list = [...new Set(p.items)].filter(id => ids.has(id));
      let id = typeof p.id === 'string' && p.id && p.id.length <= 100 ? p.id : newId('prf-');
      if (pids.has(id)) id = newId('prf-');
      pids.add(id);
      return cleanProfileParts(p, { id, name: text(p.name) || 'Untitled', description: text(p.description), items: list, off: (Array.isArray(p.off) ? p.off : []).filter(x => list.includes(x)) });
    });
    const s = isObj(c.settings) ? clone(c.settings) : {};
    for (const k of ['snapshotRoots', 'snapshotExcludes', 'categoryOrder']) if (s[k] !== undefined) { if (Array.isArray(s[k])) s[k] = s[k].filter(x => typeof x === 'string'); else delete s[k]; }
    if (s.folderRoot !== undefined && typeof s.folderRoot !== 'string') delete s.folderRoot;
    for (const kind of Object.keys(SETUP_KINDS)) { const key = SETUP_KINDS[kind].key; if (s[key] !== undefined) s[key] = cleanSetups(s[key], newId, kind); }
    return { config: regroup({ schemaVersion: SCHEMA_VERSION, items, profiles, settings: s }), exportedAt: wrapped ? text(f.exportedAt) : '', skipped };
  }

  // ---------------------------------------------------------------- comparing a file with this library
  // An item is the same one when it has the same id, redirects the same folder, or does exactly the same.
  // rows: [{ item, mine, state: 'new' | 'same' | 'differs', values }] - values: what it does differs, not only its text.
  function compare(mine, file) {
    const byId = new Map(mine.items.map(i => [i.id, i]));
    const bySig = new Map(), byFolder = new Map();
    for (const i of mine.items) { if (i.ops.length && !bySig.has(fullSig(i))) bySig.set(fullSig(i), i); if (folderOf(i) && !byFolder.has(folderOf(i))) byFolder.set(folderOf(i), i); }
    // Same id first, so that a look-alike cannot take the partner of an item that has its own.
    const taken = new Set(file.items.filter(i => byId.has(i.id)).map(i => i.id));
    const rows = file.items.map(item => {
      let m = byId.get(item.id);
      if (!m) { m = bySig.get(fullSig(item)) || (folderOf(item) && byFolder.get(folderOf(item))) || null; if (m && taken.has(m.id)) m = null; if (m) taken.add(m.id); }
      if (!m) return { item, mine: null, state: 'new', values: true };
      const values = fullSig(m) !== fullSig(item);
      return { item, mine: m, state: values || wordsOf(m) !== wordsOf(item) ? 'differs' : 'same', values };
    });
    const idMap = new Map(rows.map(r => [r.item.id, r.mine ? r.mine.id : r.item.id]));
    const toMine = p => Object.assign(clone(p), { items: p.items.map(x => idMap.get(x)), off: p.off.map(x => idMap.get(x)) });
    const profiles = file.profiles.map(p => {
      const profile = toMine(p), m = mine.profiles.find(x => x.id === p.id) || mine.profiles.find(x => profileSig(x) === profileSig(profile)) || null;
      return { profile, mine: m, state: !m ? 'new' : profileSig(m) === profileSig(profile) ? 'same' : 'differs' };
    });
    const a = text(mine.settings.folderRoot), b = text(file.settings.folderRoot);
    // Setups (power and browser): the same one has the same kind and id, or the same kind and name.
    const setups = [];
    for (const kind of Object.keys(SETUP_KINDS)) {
      const key = SETUP_KINDS[kind].key, list = x => (Array.isArray(x.settings[key]) ? x.settings[key] : []);
      for (const s of list(file)) {
        const m = list(mine).find(x => x.id === s.id) || list(mine).find(x => low(x.name) === low(s.name)) || null;
        setups.push({ kind, word: SETUP_KINDS[kind].word, setup: s, mine: m, state: !m ? 'new' : setupSig(m) === setupSig(s) ? 'same' : 'differs' });
      }
    }
    return { rows, profiles, setups, root: { mine: a, file: b, differs: !!b && low(a) !== low(b) } };
  }

  // Does the other version keep everything mine does, at most with something added? (Then only wording or a fix is new.)
  function extendsMine(r) {
    const all = (a, b) => { const s = new Set((b || []).map(opSig)); return (a || []).every(o => s.has(opSig(o))); };
    return !!r.mine && all(r.mine.ops, r.item.ops) && all(r.mine.offOps, r.item.offOps);
  }

  // pick: { items: Set of file item ids, profiles: Set of profile ids, setups: Set of setup ids, root: bool } - what to take from the file.
  // Items keep the id they have here, because the undo data of each PC goes by it.
  function merge(mine, cmp, file, pick) {
    const out = clone(mine);
    for (const r of cmp.rows) {
      if (r.state === 'same' || !pick.items.has(r.item.id)) continue;
      const it = clone(r.item);
      if (r.mine) { it.id = r.mine.id; out.items[out.items.findIndex(i => i.id === it.id)] = it; } else out.items.push(it);
    }
    addProfiles(out, cmp.profiles.filter(r => r.state !== 'same' && pick.profiles.has(r.profile.id)));
    if (pick.root && cmp.root.file) out.settings.folderRoot = cmp.root.file;
    for (const kind of Object.keys(SETUP_KINDS)) {
      const key = SETUP_KINDS[kind].key;
      const list = Array.isArray(out.settings[key]) ? out.settings[key] : [];
      for (const r of cmp.setups || []) {
        if ((r.kind || 'power') !== kind || r.state === 'same' || !pick.setups || !pick.setups.has(r.setup.id)) continue;
        const s = clone(r.setup);
        if (r.mine) { s.id = r.mine.id; list[list.findIndex(x => x.id === s.id)] = s; } else list.push(s);
      }
      if (list.length || out.settings[key] !== undefined) out.settings[key] = list;
    }
    const used = new Set(out.items.map(i => i.category).filter(Boolean));
    const order = Array.isArray(out.settings.categoryOrder) ? out.settings.categoryOrder : [];
    out.settings.categoryOrder = order.concat((file.settings.categoryOrder || []).filter(x => used.has(x) && !order.includes(x)));
    return out;
  }
  // Adds the app's own settings this library has never had (after an update). known: every one it has been given, so
  // that one you delete stays away. Changes no item that is already here. Returns { config, added, changed }.
  function addStarter(mine, starter) {
    const known = new Set(Array.isArray(mine.settings.starterKnown) ? mine.settings.starterKnown : []);
    const cmp = compare(mine, starter), rows = cmp.rows.filter(r => r.state === 'new' && !known.has(r.item.id));
    const fresh = starter.items.filter(i => !known.has(i.id));
    const config = rows.length ? merge(mine, Object.assign({}, cmp, { profiles: [], setups: [] }), starter, { items: new Set(rows.map(r => r.item.id)), profiles: new Set(), setups: new Set(), root: false }) : clone(mine);
    config.settings.starterKnown = Array.from(known).concat(fresh.map(i => i.id));
    return { config, added: rows.map(r => r.item), changed: !!fresh.length };
  }

  function addProfiles(out, rows) {
    const have = new Set(out.items.map(i => i.id));
    for (const r of rows) {
      const p = clone(r.profile);
      p.items = p.items.filter(x => have.has(x)); p.off = p.off.filter(x => p.items.includes(x));
      if (r.mine) { p.id = r.mine.id; out.profiles[out.profiles.findIndex(x => x.id === p.id)] = p; continue; }
      if (out.profiles.some(x => low(x.name) === low(p.name))) p.name += ' (imported)';
      out.profiles.push(p);
    }
  }

  // The file instead of this library. Items that were here under another id keep that id, for their undo data.
  function replace(mine, cmp, file) {
    const out = clone(file);
    out.items = cmp.rows.map(r => Object.assign(clone(r.item), r.mine ? { id: r.mine.id } : {}));
    out.profiles = cmp.profiles.map(r => clone(r.profile));
    out.settings = Object.assign(clone(mine.settings), clone(file.settings));
    // What the file's library was given, not this one: settings that came later are added at the next start.
    if (!Array.isArray(file.settings.starterKnown)) delete out.settings.starterKnown;
    return out;
  }

  const api = { FORMAT, FORMAT_VERSION, MOVED_TO_POWER_TAB, sig, cleanLabels, cleanSetups, dropMoved, regroup, extendsMine, build, read, compare, merge, replace, addStarter };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Transfer = api;
})(typeof window !== 'undefined' ? window : globalThis);
