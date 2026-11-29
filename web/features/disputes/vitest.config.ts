import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  esbuild: { jsx: 'automatic' },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('../..', import.meta.url)),
      '@contracts': fileURLToPath(new URL('../../../packages', import.meta.url)),
    },
  },
  test: { include: ['features/disputes/**/*.test.ts', 'features/disputes/**/*.test.tsx'], maxWorkers: 1 },
});
