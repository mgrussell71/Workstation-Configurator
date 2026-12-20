/* regparse.js - parse Windows .reg files into Workstation Configurator ops.
   Works in the browser (window.RegParse) and in Node (module.exports) for tests. */
(function (root) {
  'use strict';

  const HIVES = {
    HKEY_LOCAL_MACHINE: 'HKLM', HKLM: 'HKLM',
    HKEY_CURRENT_USER: 'HKCU', HKCU: 'HKCU',
    HKEY_CLASSES_ROOT: 'HKCR', HKCR: 'HKCR',
    HKEY_USERS: 'HKU', HKU: 'HKU',
    HKEY_CURRENT_CONFIG: 'HKCC', HKCC: 'HKCC'
  };

  function normalizePath(p) {
    let s = String(p || '').trim()
      .replace(/^(Microsoft\.PowerShell\.Core\\)?Registry::/i, '')
      .replace(/\//g, '\\').replace(/\\{2,}/g, '\\').replace(/\\+$/, '');
    const i = s.indexOf('\\');
    const hive = HIVES[(i >= 0 ? s.slice(0, i) : s).replace(/:$/, '').toUpperCase()];
    if (!hive) return null;
    const rest = i >= 0 ? s.slice(i + 1) : '';
    return rest ? hive + '\\' + rest : hive;
  }

  function td(enc) {
    try { return new TextDecoder(enc); } catch (e) { return null; }
  }

  /** Decode file bytes (ArrayBuffer/Uint8Array) honouring BOMs; falls back to UTF-8, then Windows-1252. */
  function decode(buffer) {
    const b = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    if (b.length >= 2 && b[0] === 0xFF && b[1] === 0xFE) return td('utf-16le').decode(b.subarray(2));
    if (b.length >= 3 && b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) return td('utf-8').decode(b.subarray(3));
    // UTF-16LE without BOM: lots of zero bytes in odd positions.
    if (b.length >= 4 && b[1] === 0 && b[3] === 0 && b[0] !== 0) return td('utf-16le').decode(b);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch (e) { /* not UTF-8 */ }
    const w = td('windows-1252') || td('latin1');
    return w.decode(b);
  }

  function hexBytes(s) {
    const clean = s.replace(/[\s\\]/g, '');
    if (clean === '') return [];
    const out = [];
    for (const p of clean.split(',')) {
      if (p === '') continue;
      if (!/^[0-9a-fA-F]{1,2}$/.test(p)) throw new Error('bad hex byte "' + p + '"');
      out.push(parseInt(p, 16));
    }
    return out;
  }

  function bytesToHex(bytes) {
    return Array.from(bytes, x => x.toString(16).padStart(2, '0')).join(',');
  }

  function decodeStr(bytes, v4) {
    if (v4) return (td('windows-1252') || td('latin1')).decode(new Uint8Array(bytes));
    if (bytes.length % 2) bytes = bytes.concat([0]);
    return td('utf-16le').decode(new Uint8Array(bytes));
  }

  // Read a quoted .reg string starting at s[0] === '"'. Only \\ and \" are escapes (as regedit writes).
  function readQuoted(s) {
    let j = 1, out = '';
    while (j < s.length) {
      const c = s[j];
      if (c === '\\' && (s[j + 1] === '\\' || s[j + 1] === '"')) { out += s[j + 1]; j += 2; continue; }
      if (c === '"') return { text: out, end: j + 1 };
      out += c; j++;
    }
    return null;
  }

  function parseValueLine(t) {
    let name, rest;
    if (t[0] === '@') { name = ''; rest = t.slice(1); }
    else {
      const q = readQuoted(t);
      if (!q) return null;
      name = q.text; rest = t.slice(q.end);
    }
    rest = rest.trimStart();
    if (rest[0] !== '=') return null;
    return { name, raw: rest.slice(1).trim() };
  }

  function parseData(raw, v4) {
    if (raw === '-') return { action: 'deleteValue' };
    if (raw[0] === '"') {
      const q = readQuoted(raw);
      if (!q) throw new Error('unterminated string');
      return { action: 'set', kind: 'String', data: q.text };
    }
    let m = /^dword:([0-9a-fA-F]{1,8})$/i.exec(raw);
    if (m) return { action: 'set', kind: 'DWord', data: parseInt(m[1], 16) >>> 0 };
    m = /^hex(?:\(([0-9a-fA-F]+)\))?:(.*)$/i.exec(raw);
    if (!m) throw new Error('unrecognised value data "' + raw.slice(0, 40) + '"');
    const t = m[1] === undefined ? 3 : parseInt(m[1], 16);
    const bytes = hexBytes(m[2]);
    switch (t) {
      case 0: return { action: 'set', kind: 'None', data: bytesToHex(bytes) };
      case 1:
      case 2: {
        const s = decodeStr(bytes, v4).replace(/\0+$/, '');
        return { action: 'set', kind: t === 1 ? 'String' : 'ExpandString', data: s };
      }
      case 3: return { action: 'set', kind: 'Binary', data: bytesToHex(bytes) };
      case 4: {
        if (bytes.length !== 4) throw new Error('hex(4) DWORD needs 4 bytes');
        return { action: 'set', kind: 'DWord', data: (bytes[0] | bytes[1] << 8 | bytes[2] << 16 | bytes[3] << 24) >>> 0 };
      }
      case 7: {
        const s = decodeStr(bytes, v4).replace(/\0+$/, '');
        return { action: 'set', kind: 'MultiString', data: s === '' ? [] : s.split('\0') };
      }
      case 0xb: {
        if (bytes.length !== 8) throw new Error('hex(b) QWORD needs 8 bytes');
        let v = 0n;
        for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(bytes[i]);
        return { action: 'set', kind: 'QWord', data: v.toString() };
      }
      default:
        throw new Error('unsupported value type hex(' + m[1] + ')');
    }
  }

  function titleCase(s) {
    if (s !== s.toUpperCase()) return s;
    return s.toLowerCase().replace(/\b([a-z])([a-z]*)/g, (w, a, b) => (w.length <= 2 ? w.toUpperCase() : a.toUpperCase() + b));
  }

  /**
   * Parse .reg text.
   * Returns { ops, sections, warnings, version }.
   * ops: { action, path, name?, kind?, data?, section, line }
   * sections: { id, name, notes, category } built from comments (";" lines) preceding keys/values.
   */
  function parse(text) {
    const warnings = [];
    const ops = [];
    const sections = [];
    let src = String(text);
    if (src.charCodeAt(0) === 0xFEFF) src = src.slice(1);   // strip a byte-order mark
    const lines = src.split(/\r\n|\r|\n/);
    let v4 = false, sawHeader = false;
    let key = null, keyDeleted = false, keyHasValues = false, keySection = 0, keyLine = 0;
    let section = 0, category = null, categoryChanged = false;
    let pending = [];

    const warn = (line, msg) => warnings.push({ line, message: msg });

    function takePending() {
      if (pending.length) {
        sections.push({ id: sections.length + 1, name: pending[0], notes: pending.slice(1).join('\n'), category });
        section = sections.length;
      } else if (categoryChanged) {
        sections.push({ id: sections.length + 1, name: category, notes: '', category });
        section = sections.length;
      }
      pending = [];
      categoryChanged = false;
    }

    function flushKey() {
      if (key && !keyDeleted && !keyHasValues) ops.push({ action: 'createKey', path: key, section: keySection, line: keyLine });
      key = null;
    }

    function handleComment(t) {
      const body = t.replace(/^;+/, '').trim();
      if (!body) return;
      // Commented-out registry lines are not descriptions.
      if (/^-?\[/.test(body) || /^"[^"]*"\s*=/.test(body) || /^@\s*=/.test(body)) return;
      const decorated = /^[-=*#_~]{3,}|[-=*#_~]{3,}$/.test(body);
      const clean = body.replace(/^[-=*#_~\s]+|[-=*#_~\s]+$/g, '').trim();
      if (!clean) return;
      if (decorated) { category = titleCase(clean); categoryChanged = true; pending = []; return; }
      pending.push(clean);
    }

    for (let i = 0; i < lines.length; i++) {
      const lineNo = i + 1;
      let t = lines[i].trim();
      if (!t) continue;
      if (/^Windows Registry Editor Version/i.test(t)) { sawHeader = true; v4 = false; continue; }
      if (/^REGEDIT4$/i.test(t)) { sawHeader = true; v4 = true; continue; }
      if (t[0] === ';') { handleComment(t); continue; }

      if (t[0] === '[') {
        flushKey();
        const close = t.lastIndexOf(']');
        if (close < 0) { warn(lineNo, 'key line has no closing ]'); continue; }
        let p = t.slice(1, close).trim();
        const del = p[0] === '-';
        if (del) p = p.slice(1).trim();
        const np = normalizePath(p);
        if (!np) { warn(lineNo, 'unknown hive in [' + p + ']'); continue; }
        if (np.indexOf('\\') < 0) { warn(lineNo, 'refusing a whole hive [' + p + ']'); continue; }
        takePending();
        key = np; keyDeleted = del; keyHasValues = false; keySection = section; keyLine = lineNo;
        if (del) ops.push({ action: 'deleteKey', path: np, section, line: lineNo });
        continue;
      }

      if (t[0] === '"' || t[0] === '@') {
        // Join hex continuation lines (trailing backslash).
        while (/\\$/.test(t) && /^(@|"(?:[^"\\]|\\.)*")\s*=\s*hex/i.test(t) && i + 1 < lines.length) {
          t = t.slice(0, -1) + lines[++i].trim();
        }
        const pv = parseValueLine(t);
        if (!pv) { warn(lineNo, 'could not parse value line'); continue; }
        if (!key) { warn(lineNo, 'value outside of any [key] (or under an invalid key)'); continue; }
        if (keyDeleted) { warn(lineNo, 'value under a deleted key ignored'); continue; }
        takePending();
        try {
          const d = parseData(pv.raw, v4);
          const op = { action: d.action, path: key, name: pv.name, section, line: lineNo };
          if (d.action === 'set') { op.kind = d.kind; op.data = d.data; }
          ops.push(op);
          keyHasValues = true;
        } catch (e) {
          warn(lineNo, (pv.name || '(Default)') + ': ' + e.message);
        }
        continue;
      }
      warn(lineNo, 'unrecognised line: ' + t.slice(0, 60));
    }
    flushKey();
    if (!sawHeader && ops.length) warnings.unshift({ line: 0, message: 'No "Windows Registry Editor Version 5.00" header; assuming 5.00 format.' });
    return { ops, sections, warnings, version: v4 ? 'REGEDIT4' : '5.00' };
  }

  function cleanOp(op) {
    const o = { action: op.action, path: op.path };
    if (op.action === 'set' || op.action === 'deleteValue') o.name = op.name || '';
    if (op.action === 'set') { o.kind = op.kind; o.data = op.data; }
    return o;
  }

  function keyLabel(path) {
    const parts = path.split('\\');
    return parts.slice(-2).join('\\');
  }

  const REQ_RANK = { none: 0, explorer: 1, signout: 2, reboot: 3 };

  /** Best guess at what an item needs after applying. The user can change it. */
  function guessRequires(ops) {
    let r = 'none';
    const bump = v => { if (REQ_RANK[v] > REQ_RANK[r]) r = v; };
    for (const op of ops) {
      const p = op.path || '';
      if (/^HKLM\\SYSTEM\\/i.test(p)) bump('reboot');
      else if (/^HKCU\\Control Panel\\/i.test(p) || /\\Policies\\/i.test(p)) bump('signout');
      else if (/\\Explorer(\\|$)/i.test(p) || /^HKCR\\|\\Classes\\/i.test(p)) bump('explorer');
    }
    return r;
  }

  /**
   * Group parsed ops into candidate library items.
   * mode: 'section' (comment-headed blocks), 'file' (one item), 'key' (one item per registry key).
   */
  function group(parsed, mode, opts) {
    opts = opts || {};
    const base = opts.baseName || 'Imported settings';
    const defCat = opts.category || '';
    const secById = new Map(parsed.sections.map(s => [s.id, s]));
    const firstCat = (parsed.sections.find(s => s.category) || {}).category;
    const groups = new Map();
    for (const op of parsed.ops) {
      const sec = secById.get(op.section);
      let gk, name, cat, notes = '';
      if (mode === 'file') {
        gk = 'f'; name = base; cat = defCat || firstCat || 'Imported';
      } else if (mode === 'key') {
        gk = 'k:' + op.path.toLowerCase(); name = keyLabel(op.path); cat = defCat || (sec && sec.category) || 'Imported';
      } else {
        gk = 's:' + op.section; name = (sec && sec.name) || base; notes = (sec && sec.notes) || '';
        cat = defCat || (sec && sec.category) || 'Imported';
      }
      if (!groups.has(gk)) groups.set(gk, { name, category: cat, notes, ops: [] });
      groups.get(gk).ops.push(cleanOp(op));
    }
    const items = Array.from(groups.values());
    for (const it of items) it.requires = guessRequires(it.ops);
    return items;
  }

  // ------------------------------------------------------------------ writing .reg files
  const HIVE_LONG = { HKLM: 'HKEY_LOCAL_MACHINE', HKCU: 'HKEY_CURRENT_USER', HKCR: 'HKEY_CLASSES_ROOT', HKU: 'HKEY_USERS', HKCC: 'HKEY_CURRENT_CONFIG' };

  function longPath(p) {
    const n = normalizePath(p);
    if (!n) throw new Error('Not a registry path: ' + p);
    const i = n.indexOf('\\');
    return HIVE_LONG[n.slice(0, i)] + n.slice(i);
  }

  const regEsc = s => String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');

  function utf16Hex(s) {
    const out = [];
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); out.push(c & 0xff, c >> 8); }
    return bytesToHex(out);
  }

  function cleanHex(h) {
    const s = String(h || '').replace(/[\s,]/g, '');
    return (s.match(/../g) || []).join(',').toLowerCase();
  }

  // Wrap long hex lines the way regedit does: <= 80 chars, trailing backslash, 2-space indent.
  function wrapHex(line) {
    if (line.length <= 80 || line.indexOf('=hex') < 0) return [line];
    const out = [];
    let cur = line;
    while (cur.length > 78) {
      const cut = cur.lastIndexOf(',', 76) + 1;
      out.push(cur.slice(0, cut) + '\\');
      cur = '  ' + cur.slice(cut);
    }
    out.push(cur);
    return out;
  }

  function valueLine(op) {
    const name = op.name ? '"' + regEsc(op.name) + '"' : '@';
    if (op.action === 'deleteValue') return name + '=-';
    const d = op.data;
    switch (op.kind) {
      case 'String': return name + '="' + regEsc(d == null ? '' : d) + '"';
      case 'DWord': return name + '=dword:' + ((Number(d) >>> 0).toString(16).padStart(8, '0'));
      case 'QWord': {
        let v = BigInt(String(d));
        const b = [];
        for (let i = 0; i < 8; i++) { b.push(Number(v & 0xffn)); v >>= 8n; }
        return name + '=hex(b):' + bytesToHex(b);
      }
      case 'ExpandString': return name + '=hex(2):' + utf16Hex(String(d == null ? '' : d) + '\0');
      case 'MultiString': return name + '=hex(7):' + utf16Hex((Array.isArray(d) ? d : [d]).map(x => x + '\0').join('') + '\0');
      case 'Binary': return name + '=hex:' + cleanHex(d);
      case 'None': return name + '=hex(0):' + cleanHex(d);
      default: throw new Error('Unsupported value type ' + op.kind);
    }
  }

  /**
   * Build .reg file text (Regedit 5.00, CRLF line endings) from library items.
   * items: [{ name, ops }]; title: optional first comment line.
   */
  function toReg(items, title) {
    const lines = ['Windows Registry Editor Version 5.00', ''];
    if (title) lines.push('; ' + title);
    for (const it of items) {
      lines.push('', '; ---- ' + it.name);
      let cur = null;
      for (const op of it.ops || []) {
        if (op.action === 'power') {
          // A .reg file cannot change a power plan; leave the equivalent commands as comments.
          const ids = ((op.subgroup ? op.subgroup + ' ' : '') + op.setting).trim();
          lines.push('; Power setting' + (op.label ? ' "' + op.label + '"' : '') + ' - not applied by this file. Run in an admin prompt:');
          if (op.ac !== null && op.ac !== undefined && op.ac !== '') lines.push(';   powercfg /setacvalueindex SCHEME_CURRENT ' + ids + ' ' + op.ac);
          if (op.dc !== null && op.dc !== undefined && op.dc !== '') lines.push(';   powercfg /setdcvalueindex SCHEME_CURRENT ' + ids + ' ' + op.dc);
          lines.push(';   powercfg /setactive SCHEME_CURRENT');
          cur = null;
          continue;
        }
        if (op.action === 'hibernate') {
          lines.push('; Hibernation - not applied by this file. Run in an admin prompt:', ';   powercfg /hibernate ' + (op.on ? 'on' : 'off'));
          cur = null;
          continue;
        }
        if (op.action === 'folder') {
          // Folder targets depend on each PC (user profile, OneDrive, PC name), so a .reg file cannot hold them.
          lines.push('; Folder redirection - not applied by this file. Use Workstation Configurator (Folders tab):');
          lines.push(';   ' + op.folder + ' -> ' + op.path);
          cur = null;
          continue;
        }
        if (op.action === 'path') {
          // A .reg file can only replace the whole PATH, which would lose entries other programs added.
          lines.push('; PATH folder - not applied by this file. Use Workstation Configurator (PATH tab):');
          lines.push(';   ' + op.mode + ' ' + op.dir + ' (' + (op.scope === 'machine' ? 'System' : 'User') + ' PATH)');
          cur = null;
          continue;
        }
        if (op.action === 'deleteKey') { lines.push('[-' + longPath(op.path) + ']'); cur = null; continue; }
        const lp = longPath(op.path);
        if (lp !== cur || op.action === 'createKey') { lines.push('[' + lp + ']'); cur = lp; }
        if (op.action === 'set' || op.action === 'deleteValue') lines.push(...wrapHex(valueLine(op)));
      }
    }
    return lines.join('\r\n') + '\r\n';
  }

  /** Encode text as UTF-16LE with BOM (the format regedit writes). */
  function encodeUtf16(text) {
    const buf = new Uint8Array(2 + text.length * 2);
    buf[0] = 0xff; buf[1] = 0xfe;
    for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); buf[2 + i * 2] = c & 0xff; buf[3 + i * 2] = c >> 8; }
    return buf;
  }

  const api = { decode, parse, group, normalizePath, guessRequires, bytesToHex, toReg, encodeUtf16 };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RegParse = api;
})(typeof self !== 'undefined' ? self : this);
