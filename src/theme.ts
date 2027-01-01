export type ThemePreference = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'timetrack-theme';

export function parseTheme(value: unknown): ThemePreference {
  return value === 'light' || value === 'dark' || value === 'system' ? value : 'system';
}

let memoryPreference: ThemePreference | null = null;

export function readTheme(): ThemePreference {
  if (memoryPreference) return memoryPreference;
  try {
    return parseTheme(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return 'system';
  }
}

export function systemPrefersDark(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function resolveTheme(preference: ThemePreference, prefersDark: boolean): ResolvedTheme {
  if (preference === 'system') return prefersDark ? 'dark' : 'light';
  return preference;
}

export function applyTheme(preference: ThemePreference): ResolvedTheme {
  const resolved = resolveTheme(preference, systemPrefersDark());
  const root = document.documentElement;
  root.classList.toggle('dark', resolved === 'dark');
  root.dataset.theme = resolved;
  root.dataset.themePreference = preference;
  root.style.colorScheme = resolved;
  return resolved;
}

export function saveTheme(preference: ThemePreference): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, preference);
    memoryPreference = null;
  } catch {
    // The switch still works for this visit when storage is unavailable.
    memoryPreference = preference;
  }
  applyTheme(preference);
  window.dispatchEvent(new Event('timetrack-theme-change'));
}

export function nextTheme(preference: ThemePreference): ThemePreference {
  return preference === 'light' ? 'dark' : preference === 'dark' ? 'system' : 'light';
}

// Runs synchronously in <head>, before the body is painted.
export const initialThemeScript =
  "(function(){var p='system';try{var s=localStorage.getItem('" + THEME_STORAGE_KEY + "');" +
  "if(s==='light'||s==='dark'||s==='system')p=s;}catch(e){}" +
  "var d=p==='dark'||(p==='system'&&!!window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches);" +
  "var r=document.documentElement,t=d?'dark':'light';" +
  "r.classList.toggle('dark',d);r.setAttribute('data-theme',t);r.setAttribute('data-theme-preference',p);r.style.colorScheme=t;})();";
