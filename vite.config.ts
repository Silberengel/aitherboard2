import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8')) as {
  version: string;
};

export default defineConfig({
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return;
          if (id.includes('nostr-tools')) return 'nostr-tools';
          if (id.includes('marked')) return 'marked';
          if (id.includes('node-emoji')) return 'emoji';
          if (id.includes('idb')) return 'idb';
        },
      },
    },
  },
});
