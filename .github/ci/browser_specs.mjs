// Run the plan's browser specs against the running stack, at desktop and phone size.
// Usage: node .github/ci/browser_specs.mjs <plan.json> <gallery-dir> <result.json>
//
// The specs are the web's own Playwright files (web/playwright.config.ts), run with its
// desktop-chromium (1440x900) and phone-chromium (390x844 at pixel ratio 3) projects. The
// config finds the app already listening on localhost:3000 and reuses it, so the specs see the
// same stack the gallery shot. The run fails naming each failing spec, size and test, a spec
// the plan named that ran no test, any spec it did not name, and any picture that is not a
// sound PNG (the screenshot check the browser stage uses).
//
// Playwright's results, traces, report and every picture the specs wrote are copied into
// <gallery-dir>/specs/; <result.json> lists the tests and pictures for index.json.
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {appendFile, cp, readdir, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {validateScreenshot} from '../../scripts/native-browser.mjs';

const root = resolve(fileURLToPath(import.meta.url), '../../..');
const web = join(root, 'web');
const origin = 'http://localhost:3000';
const projects = {desktop: 'desktop-chromium', phone: 'phone-chromium'};
const sizeOf = Object.fromEntries(Object.entries(projects).map(([size, project]) => [project, size]));
const SECONDS = 30 * 60;
const plain = text => String(text ?? '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
const clip = (text, length = 300) => plain(text).replace(/\s+/g, ' ').trim().slice(0, length);

// Playwright names spec files from its test folder; the plan names them from the repository.
function repositoryPath(file) {
  const path = String(file).split(sep).join('/');
  if (path.startsWith('web/')) return path;
  if (path.startsWith('tests/browser/')) return `web/${path}`;
  return `web/tests/browser/${path}`;
}

function playwright(specs) {
  const args = ['exec', 'playwright', 'test', ...Object.values(projects).map(project => `--project=${project}`),
    ...specs.map(spec => spec.slice('web/'.length))];
  console.log(`pnpm ${args.join(' ')}`);
  return new Promise(done => {
    const child = spawn('pnpm', args, {cwd: web, stdio: 'inherit', env: {...process.env, CI: '1', PLAYWRIGHT_BASE_URL: origin}});
    const timer = setTimeout(() => {console.log(`The specs did not finish within ${SECONDS / 60} minutes.`); child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 10000).unref();}, SECONDS * 1000);
    child.once('error', error => {clearTimeout(timer); done({code: null, problem: `Playwright did not start (${error.message})`});});
    child.once('exit', (code, signal) => {clearTimeout(timer);
      done({code, problem: signal ? `Playwright was stopped (${signal})` : null});});
  });
}

// Every test of the JSON report, with the describe titles above it.
function collect(suite, titles, tests) {
  const here = suite.title && !/\.(spec|visual)\.ts$/.test(suite.title) ? [...titles, suite.title] : titles;
  for (const spec of suite.specs ?? []) {
    for (const test of spec.tests ?? []) {
      const results = test.results ?? [];
      const last = results.at(-1) ?? {};
      const errors = results.flatMap(result => result.errors?.length ? result.errors : result.error ? [result.error] : []);
      tests.push({spec: repositoryPath(spec.file ?? suite.file), size: sizeOf[test.projectName] ?? null,
        project: test.projectName, title: [...here, spec.title].join(' > '), status: test.status,
        ok: test.status === 'expected' || test.status === 'skipped', result: last.status ?? null,
        seconds: Math.round(results.reduce((sum, result) => sum + (result.duration ?? 0), 0) / 100) / 10,
        error: errors.length ? clip(errors[0].message ?? errors[0].value ?? errors[0], 500) : null,
        attachments: results.flatMap(result => result.attachments ?? []).filter(item => item.path)
          .map(item => ({name: item.name, contentType: item.contentType, path: item.path}))});
    }
  }
  for (const child of suite.suites ?? []) collect(child, here, tests);
  return tests;
}

async function files(folder) {
  const found = [];
  for (const entry of await readdir(folder, {withFileTypes: true}).catch(() => [])) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push(...await files(path));
    else if (entry.isFile()) found.push(path);
  }
  return found;
}

// A picture is checked against its own width and height: spec pictures can be any size.
async function picture(path, base, owners) {
  const bytes = await readFile(path);
  const file = relative(base, path).split(sep).join('/');
  const entry = {file, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
    width: null, height: null, size: null, tests: owners.get(path) ?? [], ok: false, problem: null};
  const project = file.split('/').find(part => sizeOf[part]);
  entry.size = project ? sizeOf[project] : null;
  if (bytes.length >= 24 && bytes.toString('ascii', 12, 16) === 'IHDR') {
    entry.width = bytes.readUInt32BE(16);
    entry.height = bytes.readUInt32BE(20);
  }
  try {
    if (!entry.width || !entry.height) throw new Error('Invalid screenshot header');
    await validateScreenshot(path, {width: entry.width, height: entry.height, dpr: 1});
    entry.ok = true;
  } catch (error) {
    entry.problem = clip(error.message, 120);
  }
  return entry;
}

async function summarize(result) {
  const target = process.env.GITHUB_STEP_SUMMARY;
  const {summary} = result;
  const lines = ['## Browser specs', '',
    `${summary.passed} of ${summary.tests} tests passed, ${summary.skipped} skipped, ${summary.failed} failed ` +
    `(${result.specs.length} specs at desktop and phone size, ${result.pictures.length} pictures, ${result.seconds}s).`, ''];
  if (result.problems.length) for (const problem of result.problems) lines.push(`- ${problem.replace(/\n/g, ' ')}`);
  const failed = result.tests.filter(test => !test.ok);
  if (failed.length) {
    lines.push('', '| Spec | Size | Test | Error |', '| --- | --- | --- | --- |');
    for (const test of failed) {
      lines.push(`| \`${test.spec}\` | ${test.size ?? test.project} | ${test.title.replace(/[|\n]/g, ' ')} | ` +
        `${(test.error ?? test.result ?? test.status).replace(/[|\n]/g, ' ')} |`);
    }
  }
  if (target) await appendFile(target, lines.join('\n') + '\n');
}

const [planPath, folderArg, resultPath] = process.argv.slice(2);
if (!planPath || !folderArg || !resultPath) throw new Error('Usage: node .github/ci/browser_specs.mjs <plan.json> <gallery-dir> <result.json>');
const plan = JSON.parse(await readFile(planPath, 'utf8'));
if (plan.schema_version !== 2 || !plan.specs?.length) throw new Error('Invalid plan: no browser specs');
const started = Date.now();
const results = join(web, 'test-results'), report = join(web, 'playwright-report');
await rm(join(results, 'results.json'), {force: true});
const run = await playwright(plan.specs);
const problems = [];
if (run.problem) problems.push(run.problem);
let json = null;
try {
  json = JSON.parse(await readFile(join(results, 'results.json'), 'utf8'));
} catch {
  problems.push(`Playwright wrote no report (exit ${run.code})`);
}
const tests = json ? (json.suites ?? []).flatMap(suite => collect(suite, [], [])) : [];
for (const error of json?.errors ?? []) problems.push(`Playwright: ${clip(error.message ?? error, 300)}`);
for (const spec of plan.specs) if (json && !tests.some(test => test.spec === spec)) problems.push(`${spec}: no test ran`);
for (const spec of new Set(tests.map(test => test.spec))) if (!plan.specs.includes(spec)) problems.push(`${spec}: ran but was not asked for`);
for (const test of tests) if (!test.size) problems.push(`${test.spec}: ran in the ${test.project} project, not at desktop or phone size`);
if (json && run.code !== 0 && tests.every(test => test.ok) && !problems.length) problems.push(`Playwright exited ${run.code}`);

// Copy what Playwright wrote into the gallery, then check and list every picture.
const folder = resolve(folderArg), target = join(folder, 'specs');
for (const [from, name] of [[results, 'test-results'], [report, 'playwright-report']]) {
  if (await stat(from).catch(() => null)) await cp(from, join(target, name), {recursive: true});
}
const owners = new Map();
for (const test of tests) {
  for (const item of test.attachments) {
    const copied = join(target, 'test-results', relative(results, resolve(web, item.path)));
    owners.set(copied, [...(owners.get(copied) ?? []), `${test.spec} (${test.size ?? test.project}): ${test.title}`]);
    item.path = relative(folder, copied).split(sep).join('/');
  }
}
const pictures = [];
for (const path of (await files(join(target, 'test-results'))).filter(path => path.endsWith('.png')).sort()) {
  const entry = await picture(path, folder, owners);
  if (!entry.ok) problems.push(`${entry.file}: ${entry.problem}`);
  pictures.push(entry);
}

for (const test of tests.filter(test => !test.ok)) {
  console.log(`::error title=Browser spec::${test.spec} (${test.size ?? test.project}): ${clip(test.title, 200)}: ${clip(test.error ?? test.result ?? test.status, 300)}`);
}
for (const problem of problems) console.log(`::error title=Browser specs::${clip(problem, 400)}`);
const passed = tests.filter(test => test.status === 'expected').length;
const skipped = tests.filter(test => test.status === 'skipped').length;
const result = {
  ok: problems.length === 0 && tests.length > 0 && tests.every(test => test.ok),
  problems, exit_code: run.code, projects, specs: plan.specs,
  summary: {tests: tests.length, passed, skipped, failed: tests.length - passed - skipped},
  seconds: Math.round((Date.now() - started) / 1000),
  report: await stat(join(target, 'playwright-report', 'index.html')).then(() => 'specs/playwright-report/index.html', () => null),
  tests, pictures,
};
await writeFile(resultPath, JSON.stringify(result, null, 2) + '\n');
await summarize(result);
console.log(`${passed} of ${tests.length} tests passed, ${skipped} skipped; ${pictures.length} pictures; ${result.ok ? 'ok' : 'failed'}.`);
process.exit(result.ok ? 0 : 1);
