import {defineConfig} from 'vitest/config';
import {fileURLToPath} from 'node:url';
export default defineConfig({esbuild:{jsx:'automatic'},resolve:{alias:{'@':fileURLToPath(new URL('../../',import.meta.url))}},test:{include:['features/payments/*.test.ts','features/payments/*.test.tsx'],maxWorkers:1}});
