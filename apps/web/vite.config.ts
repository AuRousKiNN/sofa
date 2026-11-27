import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, import.meta.dirname, 'SOFA_');
  const apiOrigin = env.SOFA_API_ORIGIN?.trim() || 'http://127.0.0.1:4317';
  return {
    root: import.meta.dirname,
    plugins: [react(), tailwindcss()],
    build: {
      outDir: '../../dist/web',
      emptyOutDir: true,
      assetsInlineLimit: 0,
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'vendor-react',
                test: /node_modules\/(?:react|react-dom|scheduler)\//,
                priority: 30,
              },
              {
                name: 'vendor-markdown',
                test: /node_modules\/(?:react-markdown|remark-[^/]+|rehype-[^/]+|unified|micromark[^/]*|mdast-[^/]+|hast-[^/]+|unist-[^/]+|vfile[^/]*|property-information|html-url-attributes|devlop|bail|trough|is-plain-obj|comma-separated-tokens|space-separated-tokens|ccount|escape-string-regexp|markdown-table|decode-named-character-reference|character-entities[^/]*|trim-lines|estree-[^/]+|zwitch|longest-streak)\//,
                priority: 25,
              },
              {
                name: 'vendor-icons',
                test: /node_modules\/lucide-react\//,
                priority: 20,
              },
              {
                name: 'vendor-zod',
                test: /node_modules\/zod\//,
                priority: 15,
              },
            ],
          },
        },
      },
    },
    server: {
      proxy: {
        '/api': {
          target: apiOrigin,
          changeOrigin: true,
        },
      },
    },
  };
});
