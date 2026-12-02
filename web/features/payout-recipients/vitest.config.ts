import {defineConfig} from 'vitest/config';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
export default defineConfig({
 root:fileURLToPath(new URL('../..',import.meta.url)),
 resolve:{alias:[{find:/^@tanstack\/react-query$/,replacement:require.resolve('@tanstack/react-query')},{find:'@',replacement:fileURLToPath(new URL('../../',import.meta.url))},{find:/^react$/,replacement:require.resolve('react')},{find:/^@beirut-time\/ui\/foundation$/,replacement:require.resolve('@beirut-time/ui/foundation')}]},
 esbuild:{jsx:'automatic'},
 test:{include:['features/payout-recipients/*.test.{ts,tsx}','../tests/lanes/L13/O09/*.test.tsx'],maxWorkers:1},
});
