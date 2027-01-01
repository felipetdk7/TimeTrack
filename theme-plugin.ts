import fs from 'node:fs';
import path from 'node:path';

// Map Tailwind color utilities to role-specific theme tokens.
// bg-slate-900 (a dark surface) and text-slate-900 (text) need different dark colors.
export function themeCss(css: string, tokens: Set<string>): string {
  return css.replace(
    /(^|[;{])(\s*)(--?[a-zA-Z0-9-]+|[a-zA-Z-]+)(\s*:\s*)([^;{}]*var\(--color-[^;{}]*)/g,
    (whole, start: string, space: string, prop: string, sep: string, value: string) => {
      let role = '';
      if (prop === 'background-color' || prop === 'background' || prop.startsWith('--tw-gradient')) role = 'bg';
      else if (['color', 'fill', 'stroke', 'caret-color', 'text-decoration-color', 'accent-color'].includes(prop)) role = 'text';
      else if (
        prop.startsWith('border') ||
        prop.startsWith('outline') ||
        ['--tw-ring-color', '--tw-ring-offset-color', '--tw-inset-ring-color'].includes(prop) ||
        prop === 'column-rule-color'
      ) role = 'border';
      if (!role) return whole;
      const changed = value.replace(/var\(--color-([a-z]+(?:-\d+)?)\)/g, (original, color: string) => {
        const name = '--tt-' + role + '-' + color;
        return tokens.has(name) ? 'var(' + name + ')' : original;
      });
      return start + space + prop + sep + changed;
    }
  );
}

export function readThemeTokens(root: string): Set<string> {
  const css = fs.readFileSync(path.join(root, 'src/theme.css'), 'utf8');
  return new Set([...css.matchAll(/(--tt-[a-z]+-[a-z]+(?:-\d+)?)\s*:/g)].map((m) => m[1]));
}
