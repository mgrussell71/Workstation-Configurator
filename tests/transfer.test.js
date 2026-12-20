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
t('an id used twice is taken once', () => {
  const r = T.read(JSON.stringify(lib([reg('a', 'One', 1), reg('a', 'Two', 2)])), newId);
  assert.deepStrictEqual([r.config.items.length, r.skipped.length], [1, 1]);
});

console.log(`\nPassed: ${pass}  Failed: ${fail}`);
process.exit(fail ? 1 : 0);
