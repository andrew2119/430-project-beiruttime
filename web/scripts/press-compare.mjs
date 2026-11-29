/** The press timings of a change against its base, walked on the same runner.
 *
 * scripts/press-speed.mjs writes a packet of timings per page, screen, press and timing;
 * this compares two packets at the 75th percentile of each, with no fixed ceilings, so a
 * slowdown shows as a regression even while every cell of the table still passes.
 *
 * Usage: node scripts/press-compare.mjs <base packet.json> <change packet.json>
 * Prints the comparison; exits 1 on any regression or lost coverage, 2 on a bad packet.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIMENSIONS = ['page', 'screen', 'press', 'metric'];

/** The nearest-rank 75th percentile of the samples actually taken. */
export function p75(values) {
  if (!Array.isArray(values) || !values.length || values.some(value => typeof value !== 'number' || !Number.isFinite(value) || value < 0)) {
    throw Error('Samples must be a nonempty list of finite numbers of 0 or more');
  }
  return [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.75) - 1];
}

function keyOf(sample) {
  return DIMENSIONS.map(field => {
    if (typeof sample[field] !== 'string' || !sample[field]) throw Error(`A sample has no ${field}`);
    return sample[field];
  }).join(' ');
}

function samplesOf(packet) {
  if (packet?.schema !== 1 || !/^[a-f0-9]{40}$/.test(packet.revision ?? '')
    || !packet.context || typeof packet.context !== 'object' || Array.isArray(packet.context) || !Object.keys(packet.context).length
    || !Array.isArray(packet.samples) || !packet.samples.length) {
    throw Error('A packet needs schema 1, an exact revision, its measuring context and samples');
  }
  const found = new Map();
  for (const sample of packet.samples) {
    const key = keyOf(sample);
    if (found.has(key)) throw Error(`The packet measures ${key} twice`);
    p75(sample.values);
    found.set(key, sample);
  }
  return found;
}

function canonical(value) {
  if (Array.isArray(value)) return JSON.stringify(value.map(canonical));
  if (value && typeof value === 'object') return JSON.stringify(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return JSON.stringify(value);
}

/** Every timing of the base against the change's. A change passes when no timing is
 *  slower at the 75th percentile, it measured everything the base did with at least as
 *  many samples, and it measured nothing the base has no figure for. */
export function comparePress(base, change) {
  const before = samplesOf(base);
  const after = samplesOf(change);
  if (canonical(base.context) !== canonical(change.context)) throw Error('The two packets were measured in different contexts');
  const failures = [];
  const comparisons = [];
  for (const [key, old] of before) {
    const current = after.get(key);
    if (!current) { failures.push({ timing: key, reason: 'not measured on the change' }); continue; }
    if (current.values.length < old.values.length) { failures.push({ timing: key, reason: 'fewer samples on the change' }); continue; }
    const was = p75(old.values), now = p75(current.values);
    comparisons.push({ timing: key, base: was, change: now, delta: now - was });
    if (now > was) failures.push({ timing: key, reason: 'slower at the 75th percentile', base: was, change: now });
  }
  for (const key of after.keys()) if (!before.has(key)) failures.push({ timing: key, reason: 'no base figure' });
  return { schema: 1, base: base.revision, change: change.revision, passed: failures.length === 0, comparisons, failures };
}

async function main(args) {
  if (args.length !== 2) throw Error('Usage: node scripts/press-compare.mjs <base packet.json> <change packet.json>');
  const [base, change] = await Promise.all(args.map(async file => JSON.parse(await readFile(file, 'utf8'))));
  const report = comparePress(base, change);
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 2; });
}
