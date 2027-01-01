import { useEffect, useState } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import {
  applyTheme,
  nextTheme,
  readTheme,
  saveTheme,
  THEME_STORAGE_KEY,
  type ThemePreference,
} from './theme';

const labels: Record<ThemePreference, string> = {
  light: 'Claro',
  dark: 'Oscuro',
  system: 'Sistema',
};

export function ThemeToggle() {
  const [preference, setPreference] = useState<ThemePreference>(() => readTheme());

  useEffect(() => {
    const sync = () => {
      const current = readTheme();
      setPreference(current);
      applyTheme(current);
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_STORAGE_KEY || e.key === null) sync();
    };
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    const onSystem = () => {
      const current = readTheme();
      if (current === 'system') applyTheme(current);
      else {
        const active = document.documentElement.dataset.themePreference;
        applyTheme(active === 'light' || active === 'dark' ? active : current);
      }
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('timetrack-theme-change', sync);
    media?.addEventListener('change', onSystem);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('timetrack-theme-change', sync);
      media?.removeEventListener('change', onSystem);
    };
  }, []);

  const next = nextTheme(preference);
  const Icon = preference === 'light' ? Sun : preference === 'dark' ? Moon : Monitor;
  return (
    <button
      type="button"
      data-testid="theme-toggle"
      data-preference={preference}
      onClick={() => {
        saveTheme(next);
        setPreference(next);
      }}
      aria-label={'Tema: ' + labels[preference] + '. Cambiar a ' + labels[next]}
      title={'Tema: ' + labels[preference] + '. Cambiar a ' + labels[next]}
      className="theme-toggle shrink-0 bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-100 px-2.5 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
    >
      <Icon className="w-3.5 h-3.5" aria-hidden="true" />
      <span>{labels[preference]}</span>
    </button>
  );
}
