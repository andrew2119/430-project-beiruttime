// Check-only, never lands: runs two account tests that no hosted job collects.
import { defineConfig } from '../../node_modules/vitest/dist/config.js';
import { fileURLToPath } from 'node:url';

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
export default defineConfig({
  root: at('../../../'),
  esbuild: { jsx: 'automatic' },
  resolve: { alias: {
    'next/navigation': at('../../node_modules/next/navigation.js'),
    'vitest': at('../../node_modules/vitest/dist/index.js'),
    '@contracts': at('../../../packages'),
    'react': at('../../node_modules/react'),
    '@': at('../../'),
  } },
  test: { include: ['tests/lanes/L19/I09/denial.test.ts', 'web/gateway/route-budgets.test.ts'], maxWorkers: 1 },
});
