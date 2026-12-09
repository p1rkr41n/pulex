import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

function stripBlueprintFontSrc(css: string): string {
  if (!css.includes('blueprint-icons-')) return css;
  return css.replace(/@font-face\s*\{[^}]*\}/g, (block) => {
    if (!block.includes('blueprint-icons-')) return block;
    const woff2Match = block.match(
      /url\(([^)]*\.woff2[^)]*)\)\s*format\((["']?)woff2\2\)/i
    );
    if (!woff2Match) return block;
    return block.replace(
      /src\s*:[^;]+;/i,
      `src:url(${woff2Match[1]}) format("woff2");`
    );
  });
}

function stripRedundantBlueprintFonts(): Plugin {
  const postcssStripBlueprintFonts = {
    postcssPlugin: 'strip-redundant-blueprint-fonts',
    Once(root: {
      walkAtRules: (
        name: string,
        cb: (atRule: {
          walkDecls: (
            prop: string,
            cb: (decl: { value: string }) => void
          ) => void;
        }) => void
      ) => void;
    }) {
      root.walkAtRules('font-face', (atRule) => {
        let isBlueprintIcons = false;
        atRule.walkDecls('font-family', (decl) => {
          if (decl.value.includes('blueprint-icons-')) {
            isBlueprintIcons = true;
          }
        });
        if (!isBlueprintIcons) return;
        atRule.walkDecls('src', (decl) => {
          const woff2Match = decl.value.match(
            /url\(([^)]*\.woff2[^)]*)\)\s*format\((["']?)woff2\2\)/i
          );
          if (woff2Match) {
            decl.value = `url(${woff2Match[1]}) format("woff2")`;
          }
        });
      });
    },
  };

  return {
    name: 'strip-redundant-blueprint-fonts',
    enforce: 'pre',
    config(userConfig) {
      const existingPostcss =
        typeof userConfig.css?.postcss === 'object' ? userConfig.css.postcss : {};
      const existingPlugins = Array.isArray(existingPostcss.plugins)
        ? existingPostcss.plugins
        : [];
      return {
        css: {
          postcss: {
            ...existingPostcss,
            plugins: [...existingPlugins, postcssStripBlueprintFonts],
          },
        },
      };
    },
    transform(code, id) {
      const normId = id.replace(/\\/g, '/');
      if (
        normId.endsWith('.css') &&
        (normId.includes('@blueprintjs/icons') || code.includes('blueprint-icons-'))
      ) {
        const rewritten = stripBlueprintFontSrc(code);
        if (rewritten !== code) {
          return { code: rewritten, map: null };
        }
      }
      return null;
    },
  };
}

export default defineConfig({
  base: './',
  clearScreen: false,
  plugins: [react(), stripRedundantBlueprintFonts()],
  resolve: {
    alias: [
      { find: /^~\//, replacement: path.resolve(__dirname, 'src/') + '/' },
      { find: /^~/, replacement: '' },
      { find: 'path', replacement: 'path-browserify' },
      { find: 'events', replacement: path.resolve(__dirname, 'node_modules/events') },
      { find: 'toadviewer', replacement: path.resolve(__dirname, 'src') },
      { find: 'reltab', replacement: path.resolve(__dirname, 'packages/reltab/src/reltab.ts') },
      { find: 'aggtree', replacement: path.resolve(__dirname, 'packages/aggtree/src/aggtree.ts') },
      { find: 'host-bridge', replacement: path.resolve(__dirname, 'packages/host-bridge/src/index.ts') },
      { find: 'loglevel', replacement: path.resolve(__dirname, 'node_modules/loglevel') },
      { find: 'pretty-hrtime', replacement: path.resolve(__dirname, 'node_modules/pretty-hrtime') },
    ],
  },
  css: {
    preprocessorOptions: {
      less: {
        javascriptEnabled: true,
        math: 'always',
      },
      scss: {
        api: 'modern-compiler',
        silenceDeprecations: ['import', 'global-builtin', 'color-functions'],
      },
    },
  },
  build: {
    target: ['es2021', 'chrome105', 'safari13'],
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 2500,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          const normId = id.replace(/\\/g, '/');
          if (
            normId.includes('/node_modules/react/') ||
            normId.includes('/node_modules/react-dom/') ||
            normId.includes('/node_modules/scheduler/')
          ) {
            return 'react';
          }
          if (normId.includes('/node_modules/@blueprintjs/')) {
            return 'blueprint';
          }
          if (normId.includes('/node_modules/@apache-arrow/')) {
            return 'arrow';
          }
          if (normId.includes('/node_modules/slickgrid-es6/')) {
            return 'slickgrid';
          }
          if (
            normId.includes('/node_modules/victory') ||
            normId.includes('/node_modules/d3-')
          ) {
            return 'victory';
          }
          return undefined;
        },
      },
    },
  },
  optimizeDeps: {
    include: [
      '@apache-arrow/es2015-cjs',
      'react',
      'react-dom',
      '@blueprintjs/core',
      'slickgrid-es6',
      'oneref',
      'he',
      'lodash',
      'immutable',
      'victory',
      'url-regex',
      'path-browserify',
    ],
  },
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
});
