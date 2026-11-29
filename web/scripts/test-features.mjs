import { readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

// Each feature keeps its own test aliases and fixtures; run all of them locally.
// The gateway and the shell foundation keep their own runner configs too; they
// run after the feature folders, and a missing one fails the run.
// `--list` prints the configs in order without running them.
const root = fileURLToPath(new URL('../', import.meta.url));
const vitest = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url));
const configs = [
  ...readdirSync(join(root, 'features')).sort().map(feature => join('features', feature, 'vitest.config.ts')).filter(config => existsSync(join(root, config))),
  join('gateway', 'vitest.config.ts'),
  join('shell', 'foundation', 'vitest.config.ts'),
];
if (process.argv.includes('--list')) {
  console.log(configs.join('\n'));
  process.exit(0);
}
for (const config of configs) {
  const result = spawnSync(process.execPath, [vitest, 'run', '--config', config], { cwd: root, stdio: 'inherit' });
  if (result.error) console.error(result.error.message);
  if (result.status !== 0) process.exit(result.status ?? 1);
}
