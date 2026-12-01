import { defineConfig, globalIgnores } from 'eslint/config';
import next from 'eslint-config-next/core-web-vitals';
import ts from 'eslint-config-next/typescript';
import { fileURLToPath } from 'node:url';
import { designSystem } from './scripts/lint-design/index.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
// The shared package is part of the same interface and follows the same lint bar.
export default defineConfig([
  ...[...next, ...ts].map(config => ({ ...config, basePath: root })),
  // The page-size test's scratch folders come and go while lint walks the tree.
  globalIgnores(['**/.next/**', '**/next-env.d.ts', '**/registry.generated.ts', '**/.size-probe-*/**']),
  {
    basePath: root,
    settings: { next: { rootDir: `${root}web/` } },
    files: ['web/**/*.{js,jsx,mjs,ts,tsx}', 'packages/ui/src/**/*.{ts,tsx}'],
    rules: { '@next/next/no-img-element': 'error' },
  },
  // Application code uses the foundation components instead of rebuilding them by hand.
  ...designSystem(),
]);
