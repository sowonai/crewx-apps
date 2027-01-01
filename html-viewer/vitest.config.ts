import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  test: {
    maxWorkers: 1,
    environment: 'jsdom',
    include: ['src/**/*.test.ts'],
    setupFiles: [],
    css: false,
  },
});
