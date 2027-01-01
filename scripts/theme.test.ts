import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import {
  THEME_STORAGE_KEY,
  applyTheme,
  initialThemeScript,
  nextTheme,
  readTheme,
  saveTheme,
} from '../src/theme';
import { readThemeTokens, themeCss } from '../theme-plugin';

function environment(stored: string | null, prefersDark: boolean, blocked = false) {
  const data = new Map<string, string>();
  if (stored !== null) data.set(THEME_STORAGE_KEY, stored);
  const classes = new Set<string>();
  const attrs = new Map<string, string>();
  const root = {
    classList: {
      toggle(name: string, on: boolean) { if (on) classes.add(name); else classes.delete(name); },
      contains(name: string) { return classes.has(name); },
    },
    dataset: {} as Record<string, string>,
    style: { colorScheme: '' },
    setAttribute(name: string, value: string) {
      attrs.set(name, value);
      if (name === 'data-theme') this.dataset.theme = value;
      if (name === 'data-theme-preference') this.dataset.themePreference = value;
    },
  };
  const storage = {
    getItem(key: string) { if (blocked) throw new Error('blocked'); return data.get(key) ?? null; },
    setItem(key: string, value: string) { if (blocked) throw new Error('blocked'); data.set(key, value); },
  };
  const media = { matches: prefersDark };
  const window = {
    localStorage: storage,
    matchMedia: () => media,
    dispatchEvent() { return true; },
  };
  return { data, root, media, window, document: { documentElement: root }, localStorage: storage };
}

for (const stored of [null, 'invalid', 'system', 'light', 'dark']) {
  for (const dark of [false, true]) {
    const e = environment(stored, dark);
    vm.runInNewContext(initialThemeScript, e);
    const expected = stored === 'dark' || ((stored === null || stored === 'invalid' || stored === 'system') && dark);
    assert.equal(e.root.classList.contains('dark'), expected);
    assert.equal(e.root.style.colorScheme, expected ? 'dark' : 'light');

    Object.assign(globalThis, { window: e.window, document: e.document });
    applyTheme(readTheme());
    assert.equal(e.root.classList.contains('dark'), expected);
  }
}

{
  const e = environment(null, true);
  Object.assign(globalThis, { window: e.window, document: e.document });
  assert.equal(readTheme(), 'system');
  saveTheme('light');
  assert.equal(e.data.get(THEME_STORAGE_KEY), 'light');
  assert.equal(readTheme(), 'light');
  assert.equal(e.root.classList.contains('dark'), false);

  // A later page load uses the saved choice instead of the system preference.
  const reload = environment(e.data.get(THEME_STORAGE_KEY) ?? null, true);
  vm.runInNewContext(initialThemeScript, reload);
  assert.equal(reload.root.classList.contains('dark'), false);

  saveTheme('dark');
  assert.equal(e.root.classList.contains('dark'), true);
  saveTheme('system');
  assert.equal(e.data.get(THEME_STORAGE_KEY), 'system');
  assert.equal(e.root.classList.contains('dark'), true);
  e.media.matches = false;
  applyTheme(readTheme());
  assert.equal(e.root.classList.contains('dark'), false);

  assert.equal(nextTheme('system'), 'light');
  assert.equal(nextTheme('light'), 'dark');
  assert.equal(nextTheme('dark'), 'system');
}

{
  const e = environment(null, true, true);
  vm.runInNewContext(initialThemeScript, e);
  assert.equal(e.root.classList.contains('dark'), true);
  Object.assign(globalThis, { window: e.window, document: e.document });
  saveTheme('light');
  assert.equal(readTheme(), 'light');
  assert.equal(e.root.classList.contains('dark'), false);
}

const root = path.resolve(import.meta.dirname, '..');
const tokens = readThemeTokens(root);
const css = themeCss(
  '.bg-white{background-color:var(--color-white)}.text-white{color:var(--color-white)}.text-slate-900{color:var(--color-slate-900)}',
  tokens
);
assert.match(css, /background-color:var\(--tt-bg-white\)/);
assert.match(css, /\.text-white\{color:var\(--color-white\)\}/);
assert.match(css, /color:var\(--tt-text-slate-900\)/);
const theme = fs.readFileSync(path.join(root, 'src/theme.css'), 'utf8');
const light = theme.slice(theme.indexOf(':root'), theme.indexOf('html.dark {'));
for (const token of tokens) assert.ok(light.includes(token + ':'), 'light mode defines ' + token);

console.log('Theme persistence, initial paint and CSS token tests passed.');
