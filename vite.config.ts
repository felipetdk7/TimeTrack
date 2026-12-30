import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';
import {readThemeTokens, themeCss} from './theme-plugin';
import {initialThemeScript} from './src/theme';

export default defineConfig(() => {
  const root = __dirname;
  const tokenCache = readThemeTokens(root);
  return {
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'timetrack-theme',
        enforce: 'post',
        generateBundle(_options, bundle) {
          const tokens = readThemeTokens(root);
          for (const item of Object.values(bundle)) {
            if (item.type === 'asset' && item.fileName.endsWith('.css')) {
              item.source = themeCss(String(item.source), tokens);
            }
          }
        },
        transformIndexHtml() {
          return [{ tag: 'script', attrs: { id: 'initial-theme' }, children: initialThemeScript, injectTo: 'head' }];
        },
      },
    ],
    css: {
      postcss: {
        plugins: [{
          postcssPlugin: 'timetrack-theme',
          Declaration(decl: { prop: string; value: string }) {
            if (!decl.value.includes('var(--color-')) return;
            const original = decl.prop + ':' + decl.value;
            const changed = themeCss(original, tokenCache);
            decl.value = changed.slice(decl.prop.length + 1);
          },
        }],
      },
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      proxy: {
        '/api': {
          target: 'http://127.0.0.1:8787',
          changeOrigin: true,
        },
      },
      allowedHosts: true as const,
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
