import { defineConfig } from 'vitest/config';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
export default defineConfig({
 resolve:{alias:{'@':fileURLToPath(new URL('../../',import.meta.url)),'@contracts':fileURLToPath(new URL('../../../packages',import.meta.url)),react:realpathSync(fileURLToPath(new URL('../../node_modules/react',import.meta.url))),'react-dom':realpathSync(fileURLToPath(new URL('../../node_modules/react-dom',import.meta.url)))}},
 esbuild:{jsx:'automatic'},
 test:{include:['../tests/lanes/L20/P04/*.test.tsx'],maxWorkers:1},
});
