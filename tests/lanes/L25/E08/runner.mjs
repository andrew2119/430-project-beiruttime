import {readFile, writeFile, mkdir, stat, access} from 'node:fs/promises';
import {constants} from 'node:fs';
import {resolve, isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {performance} from 'node:perf_hooks';
import {randomUUID} from 'node:crypto';
import {scenarioRules, validatePhases, observePhases} from './scenarios.mjs';
import {requirements, summarize} from './manifest.mjs';
import {open} from './page.mjs';

export const connectedCases = requirements.filter(row => row.device === '390x844');
const reference = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value)
  && !/(fixture|synthetic|seeded)/i.test(value);
const field = (value, path) => path.split('.').reduce((v, key) => v?.[key], value);
const sleep = () => new Promise(resolve => setTimeout(resolve, 50));
async function waitFor(check, deadline) {
  while (performance.now() < deadline) { const value = await check(); if (value) return value; await sleep(); }
  throw Error('observation-deadline');
}
function recipeFor(bindings, row) { return bindings?.cases?.[row.id]; }
export function validateRecipe(recipe, row) {
  if (row && !scenarioRules[row.scenario]) throw Error('scenario-binding-differs');
  if (!recipe || recipe.boundary !== 'connected' || !Array.isArray(recipe.steps) || !recipe.steps.length
    || !Array.isArray(recipe.reconcile) || !recipe.reconcile.length
    || !Array.isArray(recipe.assertions) || !recipe.assertions.length) throw Error('journey-binding-missing');
  for (const step of [...recipe.steps, ...recipe.reconcile]) {
    if (!['navigate','click','fill','key','offline','reload','media','zoom'].includes(step.action)) throw Error('step-capability-missing');
    if (['click','fill'].includes(step.action) && typeof step.selector !== 'string') throw Error('selector-missing');
    if (step.action === 'fill' && typeof step.value !== 'string') throw Error('field-value-missing');
    if (step.action === 'navigate' && (typeof step.path !== 'string' || !step.path.startsWith('/') || step.path.startsWith('//'))) throw Error('local-route-required');
  }
  for (const assertion of recipe.assertions) if (typeof assertion.selector !== 'string' || typeof assertion.text !== 'string' || !assertion.text.length) throw Error('visible-assertion-missing');
  const proof = recipe.proof;
  if (!proof || !['path','reconcilePath'].every(key => typeof proof[key] === 'string' && proof[key].startsWith('/'))
    || !['operation','actor','revision','signedIn'].every(key => typeof proof[key] === 'string' && proof[key].length)
    || !Number.isInteger(proof.status) || !Number.isInteger(proof.reconcileStatus)
    || !proof.expected || !Object.keys(proof.expected).length) throw Error('producer-proof-missing');
  if (row && (recipe.journey !== row.journey || recipe.scenario !== row.scenario)) throw Error('scenario-binding-differs');
  if (!['journey','state','requestOperation'].every(key => typeof proof[key] === 'string' && proof[key].length)
    || !recipe.steps.some(step => step.action === 'fill' && step.value === '{{operation_id}}')
    || !recipe.steps.some(step => step.action === 'click')) throw Error('mutation-binding-missing');
  if (row) validatePhases(recipe, row);
  return recipe;
}
function verify(receipt, proof, status, row, operationId, mutation) {
  if (receipt?.status !== status || !receipt.body) return null;
  if (receipt.cached || (mutation ? !['POST','PUT','PATCH'].includes(receipt.method) : receipt.method !== 'GET')) return null;
  if (mutation && field(receipt.requestBody, proof.requestOperation) !== operationId) return null;
  const body = receipt.body;
  if (field(body, proof.operation) !== operationId || field(body, proof.journey) !== row.journey
    || field(body, proof.state) !== (proof.expected[proof.state] ?? 'confirmed')) return null;
  if (field(body, proof.signedIn) !== true || !reference(field(body, proof.operation))
    || !reference(field(body, proof.actor)) || !reference(String(field(body, proof.revision) ?? ''))
    || Object.entries(proof.expected).some(([key, value]) => JSON.stringify(field(body,key)) !== JSON.stringify(value))) return null;
  return {operation_id:field(body,proof.operation), actor_id:field(body,proof.actor), provider_revision:String(field(body,proof.revision))};
}
async function observeCase(page, row, recipe, timeoutMs) {
  validateRecipe(recipe, row);
  const operationId = `e08-${randomUUID()}`;
  const deadline = performance.now() + timeoutMs;
  await page.reset();
  const start = page.mark();
  for (const step of recipe.steps) {
    if (performance.now() >= deadline) throw Error('observation-deadline');
    if (['click','fill'].includes(step.action)) await waitFor(() => page.visible(step.selector,''), deadline);
    await page.step(step.action === 'fill' && step.value === '{{operation_id}}' ? {...step,value:operationId} : step);
  }
  for (const assertion of recipe.assertions) await waitFor(() => page.visible(assertion.selector, assertion.text), deadline);
  const first = await waitFor(async () => verify(await page.receipt(recipe.proof.path,start), recipe.proof,recipe.proof.status,row,operationId,true), deadline);
  const mark = page.mark();
  for (const step of recipe.reconcile) await page.step(step);
  const persisted = await waitFor(async () => verify(await page.receipt(recipe.proof.reconcilePath,mark),recipe.proof,recipe.proof.reconcileStatus,row,operationId,false), deadline);
  if (JSON.stringify(first) !== JSON.stringify(persisted)) throw Error('durable-binding-differs');
  await observePhases(page, row, recipe, operationId, deadline, waitFor, first);
  const metrics = await page.metrics();
  if (metrics.innerWidth !== 390 || metrics.innerHeight !== 844 || !metrics.touch
    || metrics.language !== row.language || metrics.theme !== row.theme
    || metrics.direction !== (row.language === 'ar' ? 'rtl':'ltr')) throw Error('measured-cell-differs');
  if (typeof page.geometry !== 'function' || typeof page.screenshot !== 'function') throw Error('browser-observations-missing');
  const geometry = await page.geometry();
  if (!geometry || geometry.overflow !== false || geometry.safe_areas !== true
    || geometry.targets_44 !== true || geometry.inputs_16 !== true || geometry.coarse_pointer !== true
    || !Number.isInteger(geometry.targets_checked) || !Number.isInteger(geometry.inputs_checked)
    || !Array.isArray(geometry.safe_area_insets) || geometry.safe_area_insets.length !== 4) throw Error('browser-geometry-failed');
  const screenshot = await page.screenshot();
  if (!Buffer.isBuffer(screenshot) || !screenshot.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) throw Error('screenshot-missing');
  return {...first, ...metrics, geometry, screenshot};
}

export async function executeCase(page, row, recipe, timeoutMs = 15000) {
  let timer;
  try {
    return await Promise.race([observeCase(page,row,recipe,timeoutMs), new Promise((_,reject)=>{
      timer = setTimeout(()=>reject(Error('observation-deadline')),timeoutMs);
    })]);
  } finally { clearTimeout(timer); }
}

export async function run({runDir, sourceRevision, bindings, browserPath, origin = 'http://127.0.0.1:3000', timeoutMs}, driver = {open}) {
  if (!/^[a-f0-9]{40,64}$/.test(sourceRevision)) throw Error('source-revision-missing');
  if (origin !== 'http://127.0.0.1:3000') throw Error('local-stack-required');
  const directory = resolve(runDir,'scenarios/e08');
  await mkdir(directory,{recursive:true,mode:0o700});
  const report = {schema_version:1, source_revision:sourceRevision, boundary:'connected', scenarios:[], records:[], missing_capabilities:[],
    separate_required:['desktop','physical-phone']};
  for (const language of ['en','ar']) for (const theme of ['light','dark']) {
    let page, unavailable;
    const rows = connectedCases.filter(row => row.language === language && row.theme === theme);
    if (rows.some(row => recipeFor(bindings,row))) {
      try { page = await driver.open({browserPath, origin, cell:{language,theme,width:390,height:844,touch:true}, sandbox:true, download:false}); }
      catch { unavailable = 'installed-browser-unavailable'; }
    }
    try {
      for (const row of rows) {
        const started = performance.now();
        let observation, reason;
        try {
          const recipe = validateRecipe(recipeFor(bindings,row),row);
          if (!page) throw Error(unavailable ?? 'page-driver-missing');
          observation = await executeCase(page,row,recipe,timeoutMs);
          const screenshotPath = `screenshots/${row.id.replaceAll('/','-')}.png`;
          await mkdir(resolve(directory,'screenshots'),{recursive:true,mode:0o700});
          await writeFile(resolve(directory,screenshotPath),observation.screenshot,{mode:0o600});
          observation.screenshot = screenshotPath;
        } catch (error) {
          observation = undefined;
          const allowed = ['journey-binding-missing','step-capability-missing','selector-missing','field-value-missing','local-route-required',
            'browser-observations-missing','browser-geometry-failed','screenshot-missing','visible-assertion-missing','producer-proof-missing','installed-browser-unavailable','page-driver-missing',
            'observation-deadline','durable-binding-differs','measured-cell-differs','scenario-binding-differs','mutation-binding-missing','scenario-actions-missing','scenario-observation-missing'];
          reason = (allowed.includes(error.message) || error.message === `scenario-capability-missing:${row.journey}/${row.scenario}`) ? error.message : 'page-observation-failed';
          if (page && reason === 'observation-deadline') {
            try { await page.close(); } catch { report.missing_capabilities.push(`${language}/${theme}:session-cleanup`); }
            page = null; unavailable = 'page-driver-missing';
          }
        }
        const state = observation ? 'passed':'failed';
        report.scenarios.push({id:row.id,state,operation_ids:observation ? [observation.operation_id]:[],
          seconds:(performance.now()-started)/1000,source_revision:sourceRevision,...(reason ? {reason}: {})});
        report.records.push({id:row.id,result:observation ? 'pass':'fail',source:'connected',
          reference:`e08-${sourceRevision.slice(0,12)}-${report.records.length}`,observed_at:new Date().toISOString(),
          ...(observation ?? {}),...(reason ? {reason}: {})});
        if (reason) report.missing_capabilities.push(`${row.id}:${reason}`);
      }
    } finally {
      if (page) try { await page.close(); } catch { report.missing_capabilities.push(`${language}/${theme}:session-cleanup`); }
    }
  }
  report.summary = summarize(report.records);
  report.complete = report.scenarios.every(row => row.state === 'passed') && !report.missing_capabilities.length;
  await writeFile(resolve(directory,'summary.json'),JSON.stringify(report,null,2)+'\n',{mode:0o600});
  return report;
}
export async function main(args = process.argv.slice(2)) {
  if (args.length !== 2 || args[0] !== '--run-dir' || !args[1]) throw Error('run-directory-required');
  const runDir = resolve(args[1]);
  const browserPath = process.env.BT_NATIVE_BROWSER;
  let browserAvailable = false;
  if (process.platform === 'linux' && browserPath && isAbsolute(browserPath)) {
    try { await access(browserPath,constants.X_OK); browserAvailable = (await stat(browserPath)).isFile(); } catch { /* Report capability below. */ }
  }
  let bindings;
  try { bindings = JSON.parse(await readFile(resolve(runDir,'e08-journeys.json'),'utf8')); } catch { /* Missing bindings fail each required case. */ }
  const sourceRevision = execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
  const driver = browserAvailable ? {open} : {open:async()=>{throw Error('installed-browser-unavailable');}};
  const report = await run({runDir,sourceRevision,bindings,browserPath},driver);
  console.log(JSON.stringify({complete:report.complete,passed:report.summary.passed,failed:report.summary.failed,
    missing_capabilities:report.missing_capabilities,separate_required:report.separate_required}));
  return report.complete ? 0:1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then(code=>{process.exitCode=code;}).catch(()=>{console.error('phone-runner-prerequisite-failed');process.exitCode=1;});
}
