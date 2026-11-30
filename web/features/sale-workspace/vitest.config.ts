import { defineConfig } from 'vitest/config';
export default defineConfig({
  esbuild:{jsx:'automatic'},
  resolve:{alias:{'@':new URL('../../',import.meta.url).pathname,'@contracts':new URL('../../../packages',import.meta.url).pathname}},
  test:{include:['features/sale-workspace/*.test.tsx'],maxWorkers:1},
});
