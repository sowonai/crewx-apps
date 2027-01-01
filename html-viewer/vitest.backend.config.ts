import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  test: {
    maxWorkers: 1,
    environment: 'node',
    include: ['lib/**/*.test.ts', 'test/**/*.test.ts'],
    setupFiles: [],
  },
});
