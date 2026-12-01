/**
 * Where a recorded ceiling is read from. A branch can rewrite its own commits, so a ceiling is
 * never taken from the branch alone: it is the lowest that each anchor allows, and the anchors
 * are the commit that first added the record, the commit where HEAD left main, and HEAD.
 * Committing a raised count on a branch therefore raises nothing; a count can only be lowered
 * or removed.
 *
 * An anchor bounds only the sections its copy holds. A section no anchor holds yet (the record
 * is new, or a check is new) is bounded by measuring the source bytes where HEAD left main, so a
 * new check starts at the debt main already had and never at what the branch adds.
 *
 * A record can also carry one reviewed re-record (see REVIEWED_RECORDS): a copy taken before it
 * is read as the re-record itself, and every later copy bounds as usual.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The one reviewed re-record of a frozen record, pinned by the sha256 of its exact bytes.
 *
 * Main's sources moved on past these three records while the checks that read them were not
 * run on main, so a record named a hash main no longer held and missed debt main had added. Each
 * re-record states main's debt exactly as it stood then, entry by entry. A copy of the record
 * taken before the re-record (the first copy, a main base, HEAD on an older branch) is read as the
 * re-record, so these exact bytes are admitted once; a copy taken after it bounds as every copy
 * does, so from then on an entry can only be lowered or dropped. Any other bytes match no pin and
 * admit nothing. Changing a pin is a change to this check and is reviewed as one.
 */
export const REVIEWED_RECORDS = Object.freeze({
  'web/tests/ui-rules-baseline.json': '56e26a10adb95333ab42d237ca02e4ae36133889433556c43c757a958740530a',
  'web/tests/legacy-ui-sources.json': '89048989b2ed37b558422821be4d9a409c8b8d3ed52520bc8eb9cad8b303cb90',
  'web/tests/page-migration.json': '8d09ac637fa612126153fcf2caeed3719722769f06d8425624de30d9247dc0f1',
});

/** The copies of main the anchors are taken from: the local branch and the fetched one. */
export const MAIN_REFS = Object.freeze(['main', 'origin/main']);

export const git = (root, args, input) => execFileSync('git', args, { cwd: root, encoding: 'utf8', input, maxBuffer: 1 << 28, stdio: ['pipe', 'pipe', 'pipe'] });
const attempt = (root, args) => { try { return git(root, args).trim(); } catch { return null; } };

/** Where HEAD left each copy of main that is here; on main itself, main's own commit. */
export function mainBases(root) {
  const bases = [...new Set(MAIN_REFS.map(ref => attempt(root, ['merge-base', 'HEAD', ref])).filter(Boolean))];
  if (!bases.length) throw new Error('The recorded ceilings are read from main: fetch main with its history (git fetch origin main) and run the check again.');
  return bases;
}

const sha256 = text => createHash('sha256').update(text).digest('hex');
const shown = (root, commit, path) => { try { return git(root, ['show', `${commit}:${path}`]); } catch { return null; } };
const parsed = (text, path, where) => {
  try { return JSON.parse(text); }
  catch (error) { throw new Error(`${path} at ${where} is not valid JSON: ${error.message}`); }
};

/**
 * The reviewed re-record of `path` that `root` holds: its exact text, its parsed copy, and the
 * first commit on HEAD's history whose copy is those exact bytes, or, before it is committed, the
 * working tree's copy with no commit. Null when the record has no pin or nothing here holds the pinned bytes,
 * and then every copy bounds as it always did.
 * @returns {{ commit: string | null, data: any, text: string } | null}
 */
export function reviewedRecord(root, path) {
  const pin = REVIEWED_RECORDS[path];
  if (!pin) return null;
  for (const commit of attempt(root, ['log', '--reverse', '--format=%H', 'HEAD', '--', path])?.split('\n').filter(Boolean) ?? []) {
    const text = shown(root, commit, path);
    if (text !== null && sha256(text) === pin) return { commit, data: parsed(text, path, commit.slice(0, 12)), text };
  }
  const file = join(root, path);
  if (!existsSync(file)) return null;
  const text = readFileSync(file, 'utf8');
  return sha256(text) === pin ? { commit: null, data: parsed(text, path, 'the working tree'), text } : null;
}

/** Whether the copy at `commit` was taken before `reviewed`: it does not have it in its history. */
export function predates(root, reviewed, commit) {
  if (!reviewed) return false;
  if (!reviewed.commit) return true;
  try { git(root, ['merge-base', '--is-ancestor', reviewed.commit, commit]); return false; } catch { return true; }
}

/**
 * Every anchor commit that holds `path`, each with its parsed copy, plus the commits where HEAD
 * left main. A copy that is not valid JSON is an error, never an empty ceiling. A copy taken
 * before the record's reviewed re-record is read as the re-record.
 * @returns {{ bases: string[], copies: { commit: string, data: any }[] }}
 */
export function anchoredCopies(root, path) {
  const bases = mainBases(root);
  const added = attempt(root, ['log', '--reverse', '--diff-filter=A', '--format=%H', 'HEAD', '--', path])?.split('\n')[0] || null;
  const head = git(root, ['rev-parse', 'HEAD']).trim();
  const reviewed = reviewedRecord(root, path);
  const copies = [];
  for (const commit of [...new Set([added, ...bases, head].filter(Boolean))]) {
    if (attempt(root, ['cat-file', '-e', `${commit}:${path}`]) === null) continue;
    const data = parsed(git(root, ['show', `${commit}:${path}`]), path, commit.slice(0, 12));
    copies.push({ commit, data: predates(root, reviewed, commit) ? reviewed.data : data });
  }
  return { bases, copies };
}

/**
 * The lowest of several per-file ceilings, file by file: a file one bound does not list is held
 * at zero by it, so it stays off the result.
 * @param {Record<string, number>[]} bounds
 */
export function lowest(bounds) {
  const result = {};
  for (const file of new Set(bounds.flatMap(Object.keys))) {
    const ceiling = Math.min(...bounds.map(bound => bound[file] ?? 0));
    if (ceiling > 0) result[file] = ceiling;
  }
  return result;
}

/** The text of every file under `folders` at `commit`, for measuring the bytes main had. */
export function sourcesAt(root, commit, folders, keep = () => true) {
  const files = (attempt(root, ['ls-tree', '-r', '--name-only', commit, '--', ...folders]) ?? '').split('\n').filter(file => file && keep(file));
  if (!files.length) return [];
  const output = Buffer.from(execFileSync('git', ['cat-file', '--batch'], { cwd: root, input: files.map(file => `${commit}:${file}`).join('\n') + '\n', maxBuffer: 1 << 28 }));
  const entries = [];
  let at = 0;
  for (const file of files) {
    const end = output.indexOf(10, at);
    const size = Number(output.subarray(at, end).toString().split(' ')[2]);
    entries.push([file, output.subarray(end + 1, end + 1 + size).toString('utf8')]);
    at = end + 1 + size + 1;
  }
  return entries;
}

/**
 * The checks no copy at main holds yet, so they are bounded by measuring main's bytes as well.
 * @param {{ bases: string[], copies: { commit: string, data: any }[] }} anchors
 * @param {string[]} checks
 * @param {(data: any, check: string) => Record<string, number> | null} read a copy's ceilings for a check, or null when the copy does not hold it
 */
export const unheldAtMain = ({ bases, copies }, checks, read) =>
  checks.filter(check => !copies.some(copy => bases.includes(copy.commit) && read(copy.data, check)));

/**
 * The accepted ceilings of a record, check by check: no more than any anchored copy that holds
 * the check allows, and, where no copy at main holds it, no more than main's bytes measure.
 * @param {{ bases: string[], copies: { commit: string, data: any }[] }} anchors
 * @param {string[]} checks the checks to bound
 * @param {(data: any, check: string) => Record<string, number> | null} read a copy's ceilings for a check, or null when the copy does not hold it
 * @param {(base: string) => Record<string, Record<string, number>>} measure per check and file, the count in the bytes at a base; called only when needed
 * @returns {Record<string, Record<string, number>>} per check and file, the accepted ceiling
 */
export function acceptedCeilings(anchors, checks, read, measure) {
  const unheld = new Set(unheldAtMain(anchors, checks, read));
  const measured = unheld.size ? anchors.bases.map(base => measure(base)) : [];
  const result = {};
  for (const check of checks) {
    const bounds = anchors.copies.map(copy => read(copy.data, check)).filter(Boolean);
    if (unheld.has(check)) bounds.push(...measured.map(counts => counts[check] ?? {}));
    result[check] = lowest(bounds);
  }
  return result;
}

/** Per check and file, as acceptedCeilings reads it, from a one-system style `{file: {check: count}}` map. */
export function byCheck(files) {
  const result = {};
  for (const [file, counts] of Object.entries(files ?? {})) for (const [check, count] of Object.entries(counts ?? {})) (result[check] ??= {})[file] = count;
  return result;
}
