// regparse.test.js - unit tests for app/ui/regparse.js, plus a parse-only pass over "Registry Keys\*.reg".
// Run:  node tests\regparse.test.js
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const R = require('../app/ui/regparse.js');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('  PASS  ' + name); }
  catch (e) { fail++; console.log('  FAIL  ' + name + '\n        ' + e.message); }
}

console.log('Unit tests');
const sample = [
  'Windows Registry Editor Version 5.00',
  '',
  ';---------------- EXPLORER CUSTOMIZATION ----------------',
  '',
  '; Show file extensions',
  '[HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced]',
  '"HideFileExt"=dword:00000000',
  ';"Commented"=dword:00000001',
  '; Show hidden files',
  '"Hidden"=dword:00000001',
  '',
  ';[HKEY_LOCAL_MACHINE\\SOFTWARE\\Commented\\Out]',
  '; Odd values',
  '[HKEY_CURRENT_USER\\Software\\WcTest]',
  '@="default \\"quoted\\" C:\\\\dir"',
  '"Neg"=dword:ffffff9d',
  '"Exp"=hex(2):25,00,53,00,79,00,73,00,74,00,65,00,6d,00,52,00,6f,00,6f,00,74,\\',
  '  00,25,00,00,00',
  '"Multi"=hex(7):61,00,00,00,62,00,00,00,00,00',
  '"Q"=hex(b):ff,ff,ff,ff,ff,ff,ff,ff',
  '"Bin"=hex:01,02,ff',
  '"Gone"=-',
  '',
  '[-HKEY_CURRENT_USER\\Software\\WcTest\\Old]',
  '[HKEY_CURRENT_USER\\Software\\WcTest\\EmptyKey]',
  ''
].join('\r\n');
const p = R.parse(sample);

t('no warnings', () => assert.deepStrictEqual(p.warnings, []));
t('op count (incl. trailing empty key)', () => assert.strictEqual(p.ops.length, 11));
t('dword', () => assert.deepStrictEqual(p.ops[0], { action: 'set', path: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced', name: 'HideFileExt', kind: 'DWord', data: 0, section: 1, line: 7 }));
t('comment between values starts a new section', () => assert.strictEqual(p.ops[1].section, 2));
t('decorated heading becomes category', () => assert.strictEqual(p.sections[0].category, 'Explorer Customization'));
t('commented-out key/value not used as names', () => assert.ok(!p.sections.some(s => /Commented/.test(s.name))));
t('default value + escapes', () => { assert.strictEqual(p.ops[2].name, ''); assert.strictEqual(p.ops[2].data, 'default "quoted" C:\\dir'); });
t('negative dword unsigned', () => assert.strictEqual(p.ops[3].data, 4294967197));
t('expand string with continuation', () => assert.deepStrictEqual([p.ops[4].kind, p.ops[4].data], ['ExpandString', '%SystemRoot%']));
t('multi string', () => assert.deepStrictEqual(p.ops[5].data, ['a', 'b']));
t('qword max', () => assert.strictEqual(p.ops[6].data, '18446744073709551615'));
t('binary', () => assert.strictEqual(p.ops[7].data, '01,02,ff'));
t('delete value', () => assert.strictEqual(p.ops[8].action, 'deleteValue'));
t('delete key', () => assert.deepStrictEqual([p.ops[9].action, p.ops[9].path], ['deleteKey', 'HKCU\\Software\\WcTest\\Old']));
// EmptyKey flushes at EOF as createKey -> it's op index 10
t('empty key -> createKey', () => {
  const all = R.parse(sample + '\r\n').ops;
  assert.ok(all.some(o => o.action === 'createKey' && o.path === 'HKCU\\Software\\WcTest\\EmptyKey'));
});
t('group by section', () => {
  const g = R.group(p, 'section', { baseName: 'sample' });
  assert.deepStrictEqual(g.map(x => x.name), ['Show file extensions', 'Show hidden files', 'Odd values']);
  assert.strictEqual(g[0].requires, 'explorer');
});
t('group by file', () => assert.strictEqual(R.group(p, 'file', { baseName: 'sample' }).length, 1));
t('group by key', () => assert.strictEqual(R.group(p, 'key', {}).length, 4));
t('REGEDIT4 hex(2) is single-byte', () => {
  const r = R.parse('REGEDIT4\r\n\r\n[HKEY_CURRENT_USER\\X\\Y]\r\n"E"=hex(2):25,54,45,4d,50,25,00\r\n');
  assert.strictEqual(r.ops[0].data, '%TEMP%');
});
t('hive-only key refused', () => assert.strictEqual(R.parse('[HKEY_LOCAL_MACHINE]\r\n"x"="y"').warnings.length >= 1, true));
t('leading BOM character is ignored', () => {
  const r = R.parse(String.fromCharCode(0xFEFF) + 'Windows Registry Editor Version 5.00\r\n[HKEY_CURRENT_USER\\X\\Y]\r\n"a"=dword:1');
  assert.deepStrictEqual([r.warnings.length, r.ops.length, r.ops[0].data], [0, 1, 1]);
});
t('toReg round-trips every value kind and action', () => {
  const ops = [
    { action: 'set', path: 'HKCU\\Software\\WcT', name: 'S', kind: 'String', data: 'a "quoted" C:\\path' },
    { action: 'set', path: 'HKCU\\Software\\WcT', name: '', kind: 'String', data: 'default' },
    { action: 'set', path: 'HKCU\\Software\\WcT', name: 'E', kind: 'ExpandString', data: '%SystemRoot%\\system32\\some\\rather\\long\\path\\to\\wrap' },
    { action: 'set', path: 'HKCU\\Software\\WcT', name: 'M', kind: 'MultiString', data: ['one', 'two'] },
    { action: 'set', path: 'HKCU\\Software\\WcT', name: 'D', kind: 'DWord', data: 4294967197 },
    { action: 'set', path: 'HKCU\\Software\\WcT', name: 'Q', kind: 'QWord', data: '18446744073709551615' },
    { action: 'set', path: 'HKCU\\Software\\WcT', name: 'B', kind: 'Binary', data: '01,02,ff' },
    { action: 'set', path: 'HKCU\\Software\\WcT', name: 'N', kind: 'None', data: 'aa' },
    { action: 'deleteValue', path: 'HKCU\\Software\\WcT', name: 'Old' },
    { action: 'createKey', path: 'HKLM\\SOFTWARE\\WcT\\Empty' },
    { action: 'deleteKey', path: 'HKCR\\.wct\\ShellNew' },
    { action: 'set', path: 'HKU\\.DEFAULT\\Control Panel\\Keyboard', name: 'KeyboardSpeed', kind: 'String', data: '31' }
  ];
  const text = R.toReg([{ name: 'Round trip', ops }], 'Test profile');
  const back = R.parse(text);
  assert.deepStrictEqual(back.warnings, []);
  const strip = o => { const x = Object.assign({}, o); delete x.section; delete x.line; return x; };
  assert.deepStrictEqual(back.ops.map(strip), ops.map(o => Object.assign({ name: o.action === 'set' || o.action === 'deleteValue' ? o.name : undefined }, o)).map(o => { if (o.name === undefined) delete o.name; return o; }));
  assert.ok(text.split('\r\n').every(l => l.length <= 80), 'long lines wrapped');
  const bytes = R.encodeUtf16(text);
  assert.strictEqual(R.decode(bytes), text);
});
t('toReg writes path ops as comments only', () => {
  const text = R.toReg([{ name: 'Tool', ops: [{ action: 'path', mode: 'add', scope: 'user', dir: 'C:\\Tools' }] }]);
  assert.ok(text.includes(';   add C:\\Tools (User PATH)'));
  assert.ok(!/^\[/m.test(text));
});

t('toReg writes power ops as powercfg comments only', () => {
  const ops = [
    { action: 'set', path: 'HKCU\\Software\\WcT', name: 'A', kind: 'DWord', data: 1 },
    { action: 'power', subgroup: 'SUB_SLEEP', setting: 'UNATTENDSLEEP', label: 'Sleep > Unattended', ac: 0, dc: null },
    { action: 'set', path: 'HKCU\\Software\\WcT', name: 'B', kind: 'DWord', data: 2 }
  ];
  const text = R.toReg([{ name: 'Mixed', ops }]);
  assert.ok(text.includes(';   powercfg /setacvalueindex SCHEME_CURRENT SUB_SLEEP UNATTENDSLEEP 0'));
  assert.ok(!text.includes('setdcvalueindex'), 'null DC is left out');
  const back = R.parse(text);
  assert.deepStrictEqual(back.warnings, []);
  assert.deepStrictEqual(back.ops.map(o => o.name), ['A', 'B']);
});
t('decode UTF-16LE BOM', () => {
  const buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('REGEDIT4', 'utf16le')]);
  assert.strictEqual(R.decode(buf), 'REGEDIT4');
});

// Optional corpus: the cleaned tweak .reg files kept (git-ignored) in Archive\Tweaks\<category>\.
// They were generated to be valid, so any warning or empty file is a failure.
const dir = path.join(__dirname, '..', 'Archive', 'Tweaks');
const corpus = [];
(function walk(d) {
  if (!fs.existsSync(d)) return;
  for (const n of fs.readdirSync(d).sort()) {
    const p = path.join(d, n);
    if (fs.statSync(p).isDirectory()) walk(p);
    else if (/\.reg$/i.test(n)) corpus.push(p);
  }
})(dir);
console.log(corpus.length
  ? '\nParse-only pass over "Archive\\Tweaks" (nothing is applied)'
  : '\n(Archive\\Tweaks not present; skipping the corpus pass)');
let files = 0, ops = 0, warnFiles = 0;
for (const p of corpus) {
  files++;
  const f = path.relative(dir, p);
  let r;
  try { r = R.parse(R.decode(fs.readFileSync(p))); } catch (e) { fail++; console.log('  CRASH ' + f + ': ' + e.message); continue; }
  ops += r.ops.length;
  if (r.warnings.length || r.ops.length === 0) {
    warnFiles++;
    fail++;
    console.log(`  FAIL ${f}: ${r.ops.length} ops\n` + r.warnings.map(w => `        line ${w.line}: ${w.message}`).join('\n'));
  }
}
console.log(`\n${files} files, ${ops} ops, ${warnFiles} files with warnings`);
console.log(`Unit passed: ${pass}  Failed: ${fail}`);
process.exit(fail ? 1 : 0);
