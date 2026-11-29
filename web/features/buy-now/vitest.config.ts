import {defineConfig} from 'vitest/config';
import {fileURLToPath} from 'node:url';
export default defineConfig({esbuild:{jsx:'automatic'},resolve:{alias:{'@':fileURLToPath(new URL('../../',import.meta.url))}},test:{include:['features/buy-now/*.test.ts','features/buy-now/*.test.tsx'],maxWorkers:1}});
