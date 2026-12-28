// transfer.test.js - the export file and the rules for merging it into another library (app/ui/transfer.js).
// Run:  node tests\transfer.test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const T = require('../app/ui/transfer.js');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('  PASS  ' + name); }
  catch (e) { fail++; console.log('  FAIL  ' + name + '\n        ' + e.message); }
}
let n = 0;
const newId = p => p + 'new' + (++n);
const K = 'HKCU\\Software\\WcTest';
const reg = (id, name, data, more) => Object.assign({
  id, type: 'registry', name, category: 'C1', requires: 'none',
  ops: [{ action: 'set', path: K, name, kind: 'DWord', data }], offOps: [{ action: 'deleteValue', path: K, name }]
}, more);
const fold = (id, key, p) => ({
  id, type: 'folder', name: key, category: 'Folder locations', requires: 'signout',
  ops: [{ action: 'folder', folder: key, path: p }], offOps: [{ action: 'folder', folder: key, path: '%USERPROFILE%\\' + key }]
});
const pth = (id, dir) => ({
  id, type: 'path', name: dir, category: 'Command-line PATH', requires: 'none',
  ops: [{ action: 'path', mode: 'add', scope: 'user', dir }], offOps: [{ action: 'path', mode: 'remove', scope: 'user', dir }]
});
const lib = (items, profiles, settings) => ({ schemaVersion: 1, items, profiles: profiles || [], settings: Object.assign({ folderRoot: '', categoryOrder: [] }, settings) });
const prof = (id, name, items, off) => ({ id, name, description: '', items, off: off || [] });
const roundTrip = (c, opt) => T.read(JSON.stringify(T.build(c, Object.assign({ date: '2030-01-02T03:04:05Z' }, opt))), newId);
const all = cmp => ({ items: new Set(cmp.rows.map(r => r.item.id)), profiles: new Set(cmp.profiles.map(r => r.profile.id)), root: true });
const none = { items: new Set(), profiles: new Set(), root: false };
const states = cmp => cmp.rows.map(r => r.state).join();

const src = lib([reg('a', 'One', 1), fold('f', 'Documents', '%ROOT%\\Docs'), pth('p', 'C:\\Tools'),
  { id: 'w', type: 'power', name: 'Sleep', category: 'C1', requires: 'none', ops: [{ action: 'power', subgroup: 'SUB_SLEEP', setting: 'STANDBYIDLE', ac: 0, dc: null }] }],
[prof('x', 'Work', ['a', 'p'], ['p'])], { folderRoot: '%OneDrive%\\Data', categoryOrder: ['C1'] });

console.log('Round trip');
t('a library survives export and reading', () => {
  const r = roundTrip(src);
  assert.deepStrictEqual(r.config, src);
  assert.strictEqual(r.skipped.length, 0);
});
t('the starter library survives too', () => {
  const s = JSON.parse(fs.readFileSync(path.join(__dirname, '../config/starter.json'), 'utf8').replace(/^\uFEFF/, ''));
  const r = roundTrip(s);
  assert.strictEqual(r.skipped.length, 0);
  assert.deepStrictEqual(r.config.items, s.items);
  assert.ok(T.compare(s, r.config).rows.every(x => x.state === 'same'));
});
t('the words of an item survive, and bad ones are dropped', () => {
  const one = l => roundTrip(lib([reg('a', 'One', 1, { labels: l })])).config.items[0].labels;
  assert.deepStrictEqual(one({ on: 'Off', off: 'On' }), { on: 'Off', off: 'On' });
  for (const l of [{ on: 'Left' }, { on: 'Same', off: 'same' }, { on: ' ', off: 'x' }, { on: {}, off: 'x' }, 'x', [1, 2]]) assert.strictEqual(one(l), undefined);
  assert.strictEqual(one({ on: 'x'.repeat(99), off: 'y' }).on.length, 24);
  const c = T.compare(lib([reg('a', 'One', 1)]), lib([reg('a', 'One', 1, { labels: { on: 'Off', off: 'On' } })]));
  assert.deepStrictEqual([c.rows[0].state, c.rows[0].values], ['differs', false]);
});
t('the hibernation action is read, and refused when not complete', () => {
  const hib = v => roundTrip(lib([{ id: 'h', type: 'power', name: 'Hibernation', category: 'Power', requires: 'none', ops: [{ action: 'hibernate', on: v }] }]));
  assert.strictEqual(hib(true).config.items[0].type, 'power');
  assert.strictEqual(hib('yes').skipped.length, 1);
});
t('a newer version of my item: told apart from one I changed', () => {
  const row = (m, f) => T.extendsMine(T.compare(lib([m]), lib([f])).rows[0]);
  const more = reg('a', 'One', 1); more.ops = more.ops.concat(reg('a', 'Two', 1).ops);
  assert.ok(row(reg('a', 'One', 1), reg('a', 'One', 1, { notes: 'x' })));
  assert.ok(row(reg('a', 'One', 1), more));
  assert.ok(!row(reg('a', 'One', 2), reg('a', 'One', 1)));
  assert.ok(!row(more, reg('a', 'One', 1)));
});
t('starter: no name says the opposite of its state, and words fit on a button', () => {
  const s = JSON.parse(fs.readFileSync(path.join(__dirname, '../config/starter.json'), 'utf8').replace(/^\uFEFF/, ''));
  assert.strictEqual(new Set(s.items.map(i => i.id)).size, s.items.length);
  assert.strictEqual(new Set(s.items.map(i => i.name)).size, s.items.length);
  for (const i of s.items.filter(x => x.offOps)) {
    assert.ok(!/^(turn off|hide|remove|disable|stop|keep|block|don't)\b/i.test(i.name), i.name);
    if (i.labels) assert.ok(T.cleanLabels(i.labels) && i.labels.on.length <= 16 && i.labels.off.length <= 16, i.name);
  }
  for (const p of s.profiles) assert.ok(p.items.every(x => s.items.some(i => i.id === x)), p.name);
});
t('starter: the items behind one row set the same values and share the state they go back to', () => {
  const s = JSON.parse(fs.readFileSync(path.join(__dirname, '../config/starter.json'), 'utf8').replace(/^\uFEFF/, ''));
  for (const [name, n] of [['Search on the taskbar: ', 3], ['Combine taskbar buttons: ', 2]]) {
    const mine = s.items.filter(i => i.name.startsWith(name));
    assert.strictEqual(mine.length, n, name);
    assert.strictEqual(new Set(mine.map(i => JSON.stringify([i.offOps, i.labels.off, i.category]))).size, 1, name);
    assert.strictEqual(new Set(mine.map(i => JSON.stringify(i.ops.map(o => o.data)))).size, n, name);
  }
});
t('a plain config.json can be read', () => assert.strictEqual(T.read('\uFEFF' + JSON.stringify(src), newId).config.items.length, 4));
t('export does not change the library', () => {
  const before = JSON.stringify(src);
  T.build(src, { pc: { id: '1', name: 'PC', states: { a: 'on' } } });
  assert.strictEqual(JSON.stringify(src), before);
});
t('replace: an empty library becomes the same library', () => {
  const r = roundTrip(src), e = lib([]);
  assert.deepStrictEqual(T.replace(e, T.compare(e, r.config), r.config), src);
});
t('add: keys, folders, PATH, power, profiles and the root arrive', () => {
  const r = roundTrip(src), e = lib([]), cmp = T.compare(e, r.config);
  assert.deepStrictEqual(T.merge(e, cmp, r.config, all(cmp)), src);
});
t('importing the same file again changes nothing', () => {
  const cmp = T.compare(src, roundTrip(src).config);
  assert.strictEqual(states(cmp), 'same,same,same,same');
  assert.strictEqual(cmp.profiles[0].state, 'same');
  assert.deepStrictEqual(T.merge(src, cmp, src, all(cmp)), src);
});

console.log('This PC as a profile');
t('it holds what is On and Off, and no machine id', () => {
  const p = T.build(src, { day: '2030-01-02', pc: { id: 'guid-1', name: 'PC1', states: { a: 'on', f: 'off', p: 'custom' } } }).config.profiles[1];
  assert.deepStrictEqual([p.items, p.off], [['a', 'f'], ['f']]);
  assert.ok(p.description.includes('2030-01-02'));
  assert.ok(!JSON.stringify(p).includes('guid-1'));
});
t('a newer export of the same PC updates its profile', () => {
  const pc = s => ({ pc: { id: 'guid-1', name: 'PC1', states: s } });
  const one = roundTrip(src, pc({ a: 'on' })).config, two = roundTrip(one, pc({ a: 'off' })).config;
  assert.strictEqual(two.profiles.length, 2);
  const cmp = T.compare(one, two);
  assert.strictEqual(cmp.profiles[1].state, 'differs');
  assert.deepStrictEqual(T.merge(one, cmp, two, all(cmp)).profiles[1].off, ['a']);
});

console.log('Merging');
t('different values: yours stay unless picked', () => {
  const mine = lib([reg('a', 'One', 5)]), file = lib([reg('a', 'One', 1)]), cmp = T.compare(mine, file);
  assert.strictEqual(states(cmp), 'differs');
  assert.ok(cmp.rows[0].values);
  assert.strictEqual(T.merge(mine, cmp, file, none).items[0].ops[0].data, 5);
  assert.strictEqual(T.merge(mine, cmp, file, all(cmp)).items[0].ops[0].data, 1);
});
t('a difference in text only is told apart', () => {
  const r = T.compare(lib([reg('a', 'One', 1)]), lib([reg('a', 'One', 1, { notes: 'x' })])).rows[0];
  assert.deepStrictEqual([r.state, r.values], ['differs', false]);
});
t('the same setting under another id is not added twice, and profiles follow', () => {
  const mine = lib([reg('m', 'One', 1)]), file = lib([reg('a', 'One', 1), reg('b', 'Two', 2)], [prof('x', 'Work', ['a', 'b'], ['a'])]);
  const cmp = T.compare(mine, file), m = T.merge(mine, cmp, file, all(cmp));
  assert.strictEqual(states(cmp), 'same,new');
  assert.deepStrictEqual(m.items.map(i => i.id), ['m', 'b']);
  assert.deepStrictEqual([m.profiles[0].items, m.profiles[0].off], [['m', 'b'], ['m']]);
  assert.deepStrictEqual(T.replace(mine, cmp, file).items.map(i => i.id), ['m', 'b']);
});
t('a folder has one redirection, whatever its id', () => {
  const mine = lib([fold('m', 'Documents', 'D:\\Docs')]), file = lib([fold('f', 'Documents', '%ROOT%\\Docs')]);
  const cmp = T.compare(mine, file), m = T.merge(mine, cmp, file, all(cmp));
  assert.strictEqual(states(cmp), 'differs');
  assert.deepStrictEqual([m.items.length, m.items[0].id, m.items[0].ops[0].path], [1, 'm', '%ROOT%\\Docs']);
});
t('a look-alike does not take the partner of an item with the same id', () => {
  const mine = lib([reg('a', 'One', 1)]), file = lib([reg('z', 'One', 1), reg('a', 'One', 2)]), cmp = T.compare(mine, file);
  assert.strictEqual(states(cmp), 'new,differs');
  const ids = T.merge(mine, cmp, file, all(cmp)).items.map(i => i.id);
  assert.strictEqual(new Set(ids).size, ids.length);
});
t('a profile keeps only items that are there', () => {
  const file = lib([reg('a', 'One', 1), reg('b', 'Two', 2)], [prof('x', 'Work', ['a', 'b'], ['b'])]), e = lib([]), cmp = T.compare(e, file);
  const p = T.merge(e, cmp, file, { items: new Set(['a']), profiles: new Set(['x']) }).profiles[0];
  assert.deepStrictEqual([p.items, p.off], [['a'], []]);
});
t('another profile with the same name gets its own', () => {
  const mine = lib([], [prof('q', 'Work', [])]), file = lib([reg('a', 'One', 1)], [prof('x', 'work', ['a'])]), cmp = T.compare(mine, file);
  assert.deepStrictEqual(T.merge(mine, cmp, file, all(cmp)).profiles.map(p => p.name), ['Work', 'work (imported)']);
});
t('the folder root changes only when picked', () => {
  const mine = lib([], [], { folderRoot: 'D:\\Mine' }), cmp = T.compare(mine, src);
  assert.ok(cmp.root.differs);
  assert.strictEqual(T.merge(mine, cmp, src, none).settings.folderRoot, 'D:\\Mine');
  assert.strictEqual(T.merge(mine, cmp, src, Object.assign({}, none, { root: true })).settings.folderRoot, '%OneDrive%\\Data');
});
t('new groups follow yours', () => {
  const mine = lib([reg('m', 'M', 1, { category: 'Z' })], [], { categoryOrder: ['Z'] }), cmp = T.compare(mine, src);
  assert.deepStrictEqual(T.merge(mine, cmp, src, all(cmp)).settings.categoryOrder, ['Z', 'C1']);
});

console.log('Power tab');
const G = '381b4222-f694-41f0-9685-ff5bb260df2e';
const setup = (id, name, values) => ({ id, name, values });
t('power setups survive export and reading', () => {
  const v = { standby: 'hibernate', standbyAfter: { ac: 0, dc: 15 }, screen: { ac: 10, dc: null }, powerButton: 'standby', lid: 3,
    menu: 'standby', altF4: 'windows', fastStartup: 'off', wakeTimers: { ac: 0, dc: 2 }, usb: { ac: 1, dc: 1 }, unattended: 'shown', plan: { guid: G, name: 'Balanced' }, lock: true };
  const c = lib([], [], { powerSetups: [setup('pws-1', 'Laptop', v)] });
  assert.deepStrictEqual(roundTrip(c).config.settings.powerSetups, [setup('pws-1', 'Laptop', v)]);
});
t('wrong setup values are dropped, and a setup keeps a name and its own id', () => {
  const bad = { standby: 'nap', standbyAfter: { ac: -1, dc: 1.5 }, screen: 'x', lid: 9, sleepButton: 'never', menu: 'all', plan: { guid: 'x' }, lock: 'yes', usb: { ac: 2 } };
  const r = T.cleanSetups([setup('a', ' ', bad), setup('a', 'Two', {}), 'x', setup('', 'Three', null)], newId);
  assert.deepStrictEqual(r.map(s => s.values), [{}, {}, {}]);
  assert.strictEqual(r[0].name, 'Power setup');
  assert.strictEqual(new Set(r.map(s => s.id)).size, 3);
  assert.deepStrictEqual(T.cleanSetups([setup('a', 'P', { plan: { guid: '{' + G.toUpperCase() + '}', name: 'B' } })], newId)[0].values.plan.guid, G);
});
t('a button set differently plugged in and on battery keeps both, and a half-wrong one goes', () => {
  const r = T.cleanSetups([setup('a', 'L', { lid: { ac: 'standby', dc: 1 }, powerButton: { ac: 3, dc: 3 }, sleepButton: { ac: 2, dc: 9 } })], newId)[0].values;
  assert.deepStrictEqual(r, { lid: { ac: 'standby', dc: 1 }, powerButton: 3 });
});
t('power mode: the op and the setup value are read, and wrong ones go', () => {
  const PERF = 'ded574b5-45a0-4f42-8737-46345c09c238', EFF = '961cc777-2547-4f9d-8174-7d86181b8a7a';
  const it = o => lib([{ id: 'm', type: 'registry', name: 'M', category: 'Power', requires: 'none', ops: [o] }]);
  const r = roundTrip(it({ action: 'powermode', ac: PERF, dc: null }));
  assert.deepStrictEqual([r.skipped.length, r.config.items[0].type], [0, 'power']);
  for (const o of [{ action: 'powermode' }, { action: 'powermode', ac: G }, { action: 'powermode', ac: PERF, dc: 7 }])
    assert.strictEqual(roundTrip(it(o)).skipped.length, 1, JSON.stringify(o));
  const v = T.cleanSetups([setup('a', 'L', { powerMode: { ac: PERF.toUpperCase(), dc: EFF } }), setup('b', 'D', { powerMode: { ac: G, dc: 'x' } })], newId).map(s => s.values);
  assert.deepStrictEqual(v, [{ powerMode: { ac: PERF, dc: EFF } }, {}]);
});
t('browser setups: kept, cleaned, and merged apart from power setups', () => {
  const c = lib([], [], { browserSetups: [setup('brs-1', 'Chrome everywhere', { browser: 'chrome', quiet: { edge: true, chrome: true, firefox: false } })] });
  assert.deepStrictEqual(roundTrip(c).config.settings.browserSetups, c.settings.browserSetups);
  const r = T.cleanSetups([setup('a', '', { browser: 'opera', quiet: { edge: 'yes', chrome: false } }), {}], newId, 'browser');
  assert.deepStrictEqual(r.map(s => [s.name, s.values]), [['Browser setup', { quiet: { chrome: false } }], ['Browser setup', {}]]);
  assert.ok(r[1].id.startsWith('brs-'));
  // The same name in power and browser setups are two setups.
  const mine = lib([], [], { powerSetups: [setup('p', 'Laptop', { standby: 'sleep' })] });
  const file = lib([], [], { powerSetups: [setup('p', 'Laptop', { standby: 'sleep' })], browserSetups: [setup('b', 'Laptop', { browser: 'edge' })] });
  const cmp = T.compare(mine, file);
  assert.deepStrictEqual(cmp.setups.map(x => [x.kind, x.state]), [['power', 'same'], ['browser', 'new']]);
  const m = T.merge(mine, cmp, file, Object.assign({}, none, { setups: new Set(['b']) }));
  assert.deepStrictEqual([m.settings.powerSetups.length, m.settings.browserSetups.map(s => s.values.browser)], [1, ['edge']]);
});
t('the default apps op is read, and refused when not complete', () => {
  const it = o => lib([{ id: 'd', type: 'registry', name: 'D', category: 'Browser', requires: 'signout', ops: [o] }]);
  const ok = { action: 'defaults', assoc: [{ id: 'http', progId: 'ChromeHTML', app: 'Google Chrome' }, { id: '.pdf', progId: 'FirefoxPDF-308046B0AF4A39CB', app: 'Firefox' }] };
  const r = roundTrip(it(ok));
  assert.deepStrictEqual([r.skipped.length, r.config.items[0].type], [0, 'browser']);
  for (const o of [{ action: 'defaults' }, { action: 'defaults', assoc: [] }, { action: 'defaults', assoc: [{ id: '.exe', progId: 'x', app: 'x' }] }, { action: 'defaults', assoc: [{ id: 'http', progId: 'a b', app: 'x' }] }])
    assert.strictEqual(roundTrip(it(o)).skipped.length, 1, JSON.stringify(o));
});
t('setups: the same name is the same setup; new ones are added only when picked', () => {
  const mine = lib([], [], { powerSetups: [setup('m', 'Laptop', { standby: 'sleep' })] });
  const file = lib([], [], { powerSetups: [setup('f', 'laptop', { standby: 'hibernate' }), setup('g', 'Desk', { standby: 'sleep' })] });
  const cmp = T.compare(mine, file);
  assert.deepStrictEqual(cmp.setups.map(r => r.state), ['differs', 'new']);
  assert.deepStrictEqual(T.merge(mine, cmp, file, none).settings.powerSetups, mine.settings.powerSetups);
  const m = T.merge(mine, cmp, file, Object.assign({}, none, { setups: new Set(['f', 'g']) })).settings.powerSetups;
  assert.deepStrictEqual(m.map(s => [s.id, s.values.standby]), [['m', 'hibernate'], ['g', 'sleep']]);
  assert.strictEqual(T.compare(file, file).setups.every(r => r.state === 'same'), true);
});
t('a library without setups gets none from a merge', () => {
  const cmp = T.compare(src, src);
  assert.strictEqual(T.merge(src, cmp, src, all(cmp)).settings.powerSetups, undefined);
});
t('the items the Power tab took over leave the library and its profiles', () => {
  const moved = T.MOVED_TO_POWER_TAB[0];
  const c = lib([reg('a', 'One', 1), reg(moved, 'Old', 1)], [prof('x', 'Work', ['a', moved], [moved]), prof('prf-hibernate', 'Hibernate', [moved])]);
  T.dropMoved(c);
  assert.deepStrictEqual([c.items.map(i => i.id), c.profiles.map(p => [p.id, p.items, p.off])], [['a'], [['x', ['a'], []]]]);
  const s = JSON.parse(fs.readFileSync(path.join(__dirname, '../config/starter.json'), 'utf8').replace(/^\uFEFF/, ''));
  assert.ok(!s.items.some(i => T.MOVED_TO_POWER_TAB.includes(i.id)));
});
t('plan and full-size hibernation ops are read, and refused when not complete', () => {
  const it = o => lib([{ id: 'h', type: 'registry', name: 'P', category: 'Power', requires: 'none', ops: [o] }]);
  const r = roundTrip(it({ action: 'plan', scheme: G }));
  assert.deepStrictEqual([r.skipped.length, r.config.items[0].type], [0, 'power']);
  assert.strictEqual(roundTrip(it({ action: 'hibernate', on: true, type: 'full' })).skipped.length, 0);
  for (const o of [{ action: 'plan', scheme: 'Balanced' }, { action: 'plan' }, { action: 'hibernate', on: true, type: 'reduced' }])
    assert.strictEqual(roundTrip(it(o)).skipped.length, 1, JSON.stringify(o));
});

console.log('Files that are wrong');
const refused = (x, re) => assert.throws(() => T.read(typeof x === 'string' ? x : JSON.stringify(x), newId), re);
t('other files are refused', () => {
  refused('hello', /not readable/);
  for (const x of [[], { a: 1 }, { items: [] }, 'null', { format: T.FORMAT, formatVersion: 1 }]) refused(x, /no library/);
});
t('a newer file is refused', () => {
  refused({ format: T.FORMAT, formatVersion: T.FORMAT_VERSION + 1, config: src }, /newer/);
  refused(Object.assign({}, src, { schemaVersion: 2 }), /newer/);
});
t('items that cannot work are skipped and named', () => {
  const op = o => ({ id: newId('i'), name: 'Bad', ops: [o] });
  const bad = [
    op({ action: 'run', path: 'x' }), op({ action: 'set', path: 'C:\\x', kind: 'DWord', data: 1 }), op({ action: 'set', path: K, kind: 'Odd', data: 1 }),
    op({ action: 'set', path: K, kind: 'MultiString', data: 'x' }), op({ action: 'folder', folder: 'System32', path: 'C:\\x' }),
    op({ action: 'path', mode: 'add', scope: 'all', dir: 'C:\\x' }), op({ action: 'power', subgroup: 'a', setting: 'b', ac: '1; x' }),
    op(null), { id: 'q', name: 'Bad' }, null];
  const r = T.read(JSON.stringify(lib(bad.concat(reg('a', 'One', 1)), [prof('x', 'Work', ['a', 'q'])])), newId);
  assert.strictEqual(r.skipped.length, bad.length);
  assert.deepStrictEqual(r.config.items.map(i => i.id), ['a']);
  assert.deepStrictEqual(r.config.profiles[0].items, ['a']);
});
t('odd fields become text or go', () => {
  const odd = reg('a', { x: 1 }, 1, { ops: [{ action: 'createKey', path: K }], offOps: 'x', notes: 7, details: { does: [1] }, requires: 'rm', type: 'weird' });
  const r = T.read(JSON.stringify(lib([odd], [], { folderRoot: 5, categoryOrder: 'x' })), newId).config, it = r.items[0];
  assert.deepStrictEqual([it.name, it.notes, it.details.does, it.requires, it.type, it.offOps, r.settings], ['Untitled', '7', '', 'none', 'registry', undefined, {}]);
});
console.log('Profiles saved from a PC');
const snap = (power, browser, page) => Object.assign(prof('s', 'Desk PC', ['a', 'f'], ['f']), { power, browser, page });
const snapLib = (p) => lib([reg('a', 'One', 1), fold('f', 'Documents', '%ROOT%\\Docs')], [p]);
t('a snapshot keeps its power, browser and start page through export and import', () => {
  const p = snap({ lid: 2, screen: { ac: 10, dc: 5 }, powerMode: { ac: '00000000-0000-0000-0000-000000000000', dc: null } }, { browser: 'chrome', quiet: { edge: true, chrome: true } }, '%OneDrive%\\Start\\start.html');
  const got = roundTrip(snapLib(p)).config.profiles[0];
  assert.deepStrictEqual(got.power, { screen: { ac: 10, dc: 5 }, lid: 2, powerMode: { ac: '00000000-0000-0000-0000-000000000000', dc: null } });
  assert.deepStrictEqual(got.browser, { browser: 'chrome', quiet: { edge: true, chrome: true } });
  assert.strictEqual(got.page, '%OneDrive%\\Start\\start.html');
  assert.deepStrictEqual([got.items, got.off], [['a', 'f'], ['f']]);
});
t('which browsers use the start page is kept, and compared', () => {
  const p = Object.assign(snap(undefined, undefined, 'https://a'), { pageIn: ['firefox', 'opera', 'edge'] });
  const got = roundTrip(snapLib(p)).config.profiles[0];
  assert.deepStrictEqual(got.pageIn, ['edge', 'firefox']);
  assert.strictEqual(roundTrip(snapLib(snap(undefined, undefined, 'https://a'))).config.profiles[0].pageIn, undefined);
  assert.strictEqual(T.compare(snapLib(got), roundTrip(snapLib(snap(undefined, undefined, 'https://a'))).config).profiles[0].state, 'differs');
  assert.strictEqual(T.compare(snapLib(got), roundTrip(snapLib(p)).config).profiles[0].state, 'same');
});
t('odd snapshot parts are cleaned', () => {
  const got = roundTrip(snapLib(snap({ lid: 'x', standby: 'hibernate', evil: 1 }, { browser: 'opera', quiet: { edge: 'yes', firefox: false } }, 7))).config.profiles[0];
  assert.deepStrictEqual([got.power, got.browser, got.page], [{ standby: 'hibernate' }, { quiet: { firefox: false } }, undefined]);
});
t('a profile without them (older copies) still imports, without them', () => {
  const got = roundTrip(snapLib(prof('s', 'Desk PC', ['a'], []))).config.profiles[0];
  assert.deepStrictEqual(Object.keys(got).sort(), ['description', 'id', 'items', 'name', 'off']);
});
t('profiles that differ only in power, browser or page compare as different', () => {
  const mine = snapLib(snap({ lid: 2 }, { browser: 'chrome' }, 'https://a'));
  for (const other of [snap({ lid: 1 }, { browser: 'chrome' }, 'https://a'), snap({ lid: 2 }, { browser: 'edge' }, 'https://a'), snap({ lid: 2 }, { browser: 'chrome' }, 'https://b'), snap(undefined, { browser: 'chrome' }, 'https://a')]) {
    const file = roundTrip(snapLib(other)).config;
    assert.strictEqual(T.compare(mine, file).profiles[0].state, 'differs');
  }
  const same = roundTrip(snapLib(snap({ lid: 2 }, { browser: 'chrome' }, 'https://a'))).config;
  assert.strictEqual(T.compare(mine, same).profiles[0].state, 'same');
});
t('merge brings a snapshot in whole', () => {
  const file = roundTrip(snapLib(snap({ lid: 2 }, { browser: 'firefox' }, 'C:\\x.html'))).config;
  const mine = lib([reg('a', 'One', 1), fold('f', 'Documents', '%ROOT%\\Docs')]);
  const out = T.merge(mine, T.compare(mine, file), file, all(T.compare(mine, file)));
  assert.deepStrictEqual([out.profiles[0].power, out.profiles[0].browser, out.profiles[0].page], [{ lid: 2 }, { browser: 'firefox' }, 'C:\\x.html']);
});

t('new settings of the app are added once, and deleted ones stay away', () => {
  const ids = c => c.items.map(i => i.id), star = (...x) => lib(x.map(n => reg(n, 'Set ' + n, n.charCodeAt(0))));
  const mine = lib([reg('a', 'Set a', 97, { notes: 'my own text' }), reg('own', 'Own', 5)]);
  let r = T.addStarter(mine, star('a', 'b'));
  assert.deepStrictEqual([ids(r.config), r.added.map(i => i.id), r.changed], [['a', 'own', 'b'], ['b'], true]);
  assert.strictEqual(r.config.items[0].notes, 'my own text');
  assert.deepStrictEqual(ids(mine), ['a', 'own']);
  r.config.items = r.config.items.filter(i => i.id !== 'b');
  let n = T.addStarter(r.config, star('a', 'b'));
  assert.deepStrictEqual([ids(n.config), n.added.length, n.changed], [['a', 'own'], 0, false]);
  n = T.addStarter(r.config, star('a', 'b', 'c'));
  assert.deepStrictEqual([ids(n.config), n.config.settings.starterKnown], [['a', 'own', 'c'], ['a', 'b', 'c']]);
});
t('replacing the library takes over what the file was given', () => {
  const mine = lib([reg('a', 'One', 1)]), file = roundTrip(lib([reg('a', 'One', 1)])).config;
  mine.settings.starterKnown = ['a', 'b'];
  assert.deepStrictEqual(T.replace(mine, T.compare(mine, file), file).settings.starterKnown, undefined);
  file.settings.starterKnown = ['a'];
  assert.deepStrictEqual(T.replace(mine, T.compare(mine, file), file).settings.starterKnown, ['a']);
});

t('old groups become the new ones, once, and groups of my own stay', () => {
  const old = lib([reg('a', 'A', 1, { category: 'File Explorer: view' }), reg('b', 'B', 1, { category: 'Privacy' }), reg('c', 'C', 1, { category: 'Mine' }), reg('d', 'D', 1, { category: 'Taskbar' })]);
  old.settings.categoryOrder = ['Mine', 'Appearance and desktop', 'Taskbar', 'File Explorer: view', 'Privacy'];
  const c = roundTrip(old).config;
  assert.deepStrictEqual(c.items.map(i => i.category), ['File Explorer', 'Start, suggestions and privacy', 'Mine', 'Taskbar']);
  assert.deepStrictEqual([c.settings.categoryOrder[0], c.settings.categoryOrder.filter(x => x === 'Taskbar').length, c.settings.categoryOrder.includes('Mine')], ['Desktop and appearance', 1, true]);
  c.items[1].category = 'Privacy';
  assert.strictEqual(roundTrip(c).config.items[1].category, 'Privacy');
});
t('starter: every group has its place, and its settings stand together', () => {
  const s = JSON.parse(fs.readFileSync(path.join(__dirname, '../config/starter.json'), 'utf8').replace(/^\uFEFF/, ''));
  const runs = s.items.map(i => i.category).filter((x, i, l) => x !== l[i - 1]);
  assert.deepStrictEqual(runs, s.settings.categoryOrder.slice(0, runs.length));
  assert.deepStrictEqual(T.regroup(JSON.parse(JSON.stringify(s))), s);
});

t('an id used twice is taken once', () => {
  const r = T.read(JSON.stringify(lib([reg('a', 'One', 1), reg('a', 'Two', 2)])), newId);
  assert.deepStrictEqual([r.config.items.length, r.skipped.length], [1, 1]);
});

// Two elements with one id: the code finds only the first, so the other one does nothing.
t('no id of the page is used again in what app.js draws', () => {
  const ids = f => (fs.readFileSync(path.join(__dirname, '../app/ui', f), 'utf8').match(/\bid="[A-Za-z][\w-]*"/g) || []);
  const page = ids('index.html');
  assert.deepStrictEqual(page.filter((x, i) => page.indexOf(x) !== i || ids('app.js').includes(x)), []);
});

console.log(`\nPassed: ${pass}  Failed: ${fail}`);
process.exit(fail ? 1 : 0);
