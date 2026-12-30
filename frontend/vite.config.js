import path from 'node:path';
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
export default defineConfig({
  root: import.meta.dirname,
  envDir: false,
  plugins: [vue()],
  server: {
    fs: { allow: [import.meta.dirname, path.resolve(import.meta.dirname, '../shared')] },
  },
  build: { outDir: '../dist/frontend', emptyOutDir: true },
});
