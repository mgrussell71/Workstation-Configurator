// Appearance kept for this browser on this PC: light or dark, and the palette of each. Loaded first, in the head, so
// the page is never drawn in the wrong colours. A cookie, because the app uses a new port at each start and
// localStorage belongs to one port.
'use strict';
const prefs = (() => {
  let all = {};
  try { all = JSON.parse(decodeURIComponent((/(?:^|; )wccfg=([^;]*)/.exec(document.cookie) || [])[1] || '%7B%7D')) || {}; } catch (e) { all = {}; }
  return {
    get: (k, d) => (all[k] === undefined ? d : all[k]),
    set(k, v) {
      all[k] = v;
      document.cookie = `wccfg=${encodeURIComponent(JSON.stringify(all))}; path=/; max-age=31536000; SameSite=Strict`;
    },
  };
})();
// The palettes of palettes.css, by name; the first of each is the default.
const PALETTES = { light: ['cloud', 'paper', 'silver', 'sky', 'contrast'], dark: ['slate', 'graphite', 'dusk', 'midnight', 'contrast'] };
const paletteOf = (mode) => { const p = prefs.get(mode + 'Palette'); return PALETTES[mode].includes(p) ? p : PALETTES[mode][0]; };
// 'system' follows Windows.
function applyTheme() {
  const t = prefs.get('theme', 'system');
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme;
  for (const mode of ['light', 'dark']) document.documentElement.dataset[mode] = paletteOf(mode);
}
applyTheme();
