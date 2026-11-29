/**
 * A throwaway repository for the anchored-ceiling tests: commit a main, branch off it, commit a
 * raised count, and read the ceilings the way the checks do, against real history.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const ENV = (() => {
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) delete env[name];
  return { ...env, GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' };
})();

/**
 * @param {import('node:test').TestContext} t removes the repository when the test ends
 * @param {string} [trunk] the first branch's name
 */
export function scratchHistory(t, trunk = 'main') {
  const root = mkdtempSync(join(tmpdir(), 'bt-anchored-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, env: ENV, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', trunk);
  /** Write each file (null deletes it), then commit everything. */
  const commit = (files, message = 'change') => {
    for (const [file, text] of Object.entries(files)) {
      const path = join(root, file);
      if (text === null) unlinkSync(path);
      else { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, typeof text === 'string' ? text : `${JSON.stringify(text, null, 2)}\n`); }
    }
    git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  return { root, git, commit, branch: name => git('switch', '-q', '-c', name) };
}
