import { defineConfig } from '../../../../web/node_modules/vitest/dist/config.js';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    alias: [{
      find: /\.\/registry\.generated$/,
      replacement: fileURLToPath(new URL('./registry-fixture.ts', import.meta.url)),
    }],
  },
  test: { include: ['tests/lanes/L19/WIRE-L19/*.test.ts'], maxWorkers: 1 },
});
