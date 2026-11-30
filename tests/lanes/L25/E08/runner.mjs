import {writeFile, mkdir, stat, access} from 'node:fs/promises';
import {constants} from 'node:fs';
import {resolve, isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {performance} from 'node:perf_hooks';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import listingEnglish from '../../../../web/features/listing-editor/en.json' with {type:'json'};
import listingArabic from '../../../../web/features/listing-editor/ar.json' with {type:'json'};
import {scenarioRules, validatePhases, observePhases, hasPrivateRequestId} from './scenarios.mjs';
import {requirements, summarize} from './manifest.mjs';
import {open, replayHeaderNames} from './page.mjs';
import {disputeUploadPath, matchesDisputeUpload} from './adapters.mjs';
import {appointmentCommand, matchesAppointment, matchesDisputeOrganization, disputeEvidenceReferences, disputeEvidenceMetadata, matchesConsentCommand, matchesDraftCommand, bidCommand, bidLookupMatches, dtoBinding, dtoAdapters, operationKey, reconcileDto, at, decode, consentOperationPath, sameGuardState, matchesDenial, matchesPendingLookup, matchesStaleTimeline, matchesStaleWrite, timeoutState, isBidConflictWithoutCode, creationRecoveryPath, paymentRecovery, paymentMethodPath, paymentOrderId, paymentMethodCommand, createRecoveryPaths, consentListPath, consentWithdrawal, withdrawalResource} from './adapters.mjs';

import {lifecycle} from './controls.mjs';
import {liveRecipe, selectDispute} from './journeys.mjs';

export const connectedCases = requirements.filter(row => row.device === '390x844');
const listingMessages = {en:listingEnglish,ar:listingArabic};
const guardedFaults = new Set(['denied','stale','timeout']);
const reference = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value)
  && !/(fixture|synthetic|seeded)/i.test(value);
const field = (value, path) => path.split('.').reduce((v, key) => v?.[key], value);
const sleep = () => new Promise(resolve => setTimeout(resolve, 50));
async function waitFor(check, deadline) {
  while (performance.now() < deadline) { const value = await check(); if (value) return value; await sleep(); }
  throw Error('observation-deadline');
}
function recipeFor(bindings, row) { return bindings?.cases?.[row.id]; }
export async function prepareBindings({runDir, origin, context}) {
  if (origin !== 'http://127.0.0.1:3000') throw Error('local-stack-required');
  if (!context || typeof context.identity !== 'function') throw Error('identity-binding-missing');
  const cases = {};
  for (const row of connectedCases) {
    const supplied = await context.recipeFor?.(row) ?? context.cases?.[row.id];
    const recipe = structuredClone(supplied ?? liveRecipe(row,context,await context.resourceFor?.(row) ?? context.resources?.[row.journey]));
    recipe.boundary = 'connected'; recipe.journey = row.journey; recipe.scenario = row.scenario;
    recipe.proof = {...recipe.proof, adapter:row.journey,
      write:{...dtoAdapters[row.journey].write,expected:{...recipe.proof?.write?.expected,...dtoAdapters[row.journey].write.expected}},
      read:{...dtoAdapters[row.journey].read,expected:{...recipe.proof?.read?.expected,...dtoAdapters[row.journey].read.expected}}};
    if (row.journey === 'consent') {
      for (const phase of recipe.phases ?? []) {
        if (['logout','cross-account'].includes(row.scenario) && phase.path === recipe.proof.reconcilePath) {
          phase.path = consentOperationPath;
        }
      }
    }
    if (row.journey === 'consent' && row.scenario === 'private-language-retention') {
      const purge = recipe.phases?.find(phase => phase.name === 'purged');
      if (purge && purge.path === recipe.proof.reconcilePath) purge.path = consentOperationPath;
    }
    recipe.identity = context.identity;
    recipe.control = context.control;
    recipe.lookup = context.lookup;
    if (row.scenario==='restart' || guardedFaults.has(row.scenario)) {
      recipe.lifecycle = (phase,operationId)=>lifecycle(runDir,row.journey,row.scenario,phase,operationId);
    }
    recipe.observe = context.observe;
    validateRecipe(recipe,row);
    cases[row.id] = recipe;
  }
  // Private inputs remain in memory; only the observations are saved by run().
  if (!runDir) throw Error('run-directory-required');
  return {cases};
}
export function validateRecipe(recipe, row) {
  if (row && !scenarioRules[row.scenario]) throw Error('scenario-binding-differs');
  if (!recipe || recipe.boundary !== 'connected' || !Array.isArray(recipe.steps) || !recipe.steps.length
    || !Array.isArray(recipe.reconcile) || !recipe.reconcile.length
    || !Array.isArray(recipe.assertions) || !recipe.assertions.length) throw Error('journey-binding-missing');
  for (const step of [...recipe.steps, ...recipe.reconcile]) {
    if (!['navigate','click','fill','key','offline','reload','media','zoom','upload','fault','lookup','wait','wait-identity','accept-quote'].includes(step.action)) throw Error('step-capability-missing');
    if (['click','fill'].includes(step.action) && typeof step.selector !== 'string') throw Error('selector-missing');
    if (step.action === 'accept-quote' && (!step.selector || !step.startSelector
      || typeof step.selector !== 'string' || typeof step.startSelector !== 'string')) throw Error('selector-missing');
    if (step.action === 'upload' && (typeof step.selector!=='string' || !Array.isArray(step.files) || !step.files.length || step.files.some(file=>typeof file!=='string'))) throw Error('field-value-missing');
    if (step.action === 'fault' && (typeof step.name!=='string' || typeof recipe.control!=='function')) throw Error('step-capability-missing');
    if (step.action === 'fill' && typeof step.value !== 'string') throw Error('field-value-missing');
    if (step.action === 'navigate' && (typeof step.path !== 'string' || !step.path.startsWith('/') || step.path.startsWith('//'))) throw Error('local-route-required');
  }
  for (const assertion of recipe.assertions) if (typeof assertion.selector !== 'string' || typeof assertion.text !== 'string' || !assertion.text.length) throw Error('visible-assertion-missing');
  if (row && (recipe.journey !== row.journey || recipe.scenario !== row.scenario)) throw Error('scenario-binding-differs');
  const proof = recipe.proof;
  if (proof?.adapter) {
    if (recipe.recoveryPath !== undefined && (typeof recipe.recoveryPath !== 'string'
      || !recipe.recoveryPath.startsWith('/') || recipe.recoveryPath.startsWith('//'))) throw Error('local-route-required');
    if (proof.adapter !== row?.journey || !dtoAdapters[proof.adapter] || typeof recipe.identity !== 'function'
      || !reference(proof.actorId) || !['path','reconcilePath'].every(key=>typeof proof[key]==='string' && proof[key].startsWith('/') && !proof[key].startsWith('//'))
      || !Number.isInteger(proof.status) || !Number.isInteger(proof.reconcileStatus)
      || !proof.write?.resource || !proof.read?.resource) throw Error('producer-proof-missing');
    if (row.journey!=='track' && !recipe.steps.some(step=>step.action==='click')) throw Error('mutation-binding-missing');
    if (row) validatePhases(recipe,row);
    return recipe;
  }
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
function retainedCommand(path, request) {
  const headers = Object.fromEntries(Object.entries(request.requestHeaders ?? {}).filter(([name]) =>
    replayHeaderNames.includes(name)));
  return {path,method:request.method,headers,body:request.postData};
}

function matchesCommand(receipt, original, operationId) {
  return !receipt.redirected && operationKey(receipt) === operationId && !!receipt.bodyDigest
    && receipt.bodyDigest === original.bodyDigest
    && replayHeaderNames.every(name => receipt.requestHeaders?.[name] === original.requestHeaders?.[name]);
}

async function observeCase(page, row, recipe, timeoutMs, signal, faultCleanup) {
  validateRecipe(recipe, row);
  const control = recipe.control;
  if (control) recipe = {...recipe, control: async args => {
    signal.throwIfAborted();
    if (recipe.proof.adapter && row.scenario === 'upstream-isolation') {
      if (args.step.name === 'recover' && faultCleanup.restore) {
        await restore();
        signal.throwIfAborted();
        return;
      }
      if (args.step.name === 'isolate') {
        if (faultCleanup.restore) throw Error('scenario-actions-missing');
        const step = recipe.phases[1].steps.find(step => step.action === 'fault' && step.name === 'recover');
        if (!step) throw Error('scenario-actions-missing');
        const path = step.path?.replaceAll('{{operation_id}}',encodeURIComponent(args.operationId))
          .replaceAll('{{resource_id}}',encodeURIComponent(first.resource_id));
        registerRestoration(async () => {
          const signal = AbortSignal.timeout(12000);
          const acknowledgement = await control({...args,step:{...step,path},signal});
          signal.throwIfAborted();
          if (acknowledgement?.available !== true || acknowledgement.operationId !== args.operationId) {
            throw Error('fault-restoration-failed');
          }
        });
      }
    }
    const result = await control({...args,signal});
    signal.throwIfAborted();
    return result;
  }};
  let operationId = `e08-${randomUUID()}`;
  const deadline = performance.now() + timeoutMs;
  await page.reset();
  let start = page.mark();
  let documentMark = start;
  const methods = row.journey==='track' ? ['GET'] : ['POST','PUT','PATCH','DELETE'];
  const restarting = recipe.proof.adapter && row.scenario==='restart';
  const losingResponse = recipe.proof.adapter && row.scenario === 'lost-response';
  const guarded = recipe.proof.adapter && guardedFaults.has(row.scenario);
  let armedOperation, interrupted, gate, first, firstReceipt;
  let originalGuardState, discardedBinding, restartBinding, lifecycleRequest;
  async function observedDisputeUpload(command) {
    const path = disputeUploadPath(command);
    if (!path) return false;
    const upload = await page.receipt(path,start,['POST'],true);
    return upload?.sequence > start
      && (command.sequence === undefined || upload.sequence < command.sequence)
      && matchesDisputeUpload(upload,command);
  }
  async function waitForIdentity(since) {
    await waitFor(async () => {
      signal.throwIfAborted();
      const identity = await recipe.identity({page,row,since});
      return identity?.signedIn === true && identity.actorId === recipe.proof.actorId;
    },deadline);
  }
  async function lookup(path, since) {
    if (typeof recipe.lookup !== 'function') throw Error('lookup-capability-missing');
    if (recipe.proof.adapter) await waitForIdentity(since);
    await recipe.lookup({page,row,path});
  }
  function registerRestoration(cleanup) {
    let restoration;
    faultCleanup.restore = () => restoration ??= (async () => {
      // Settle the paused request before releasing the producer fault.
      try {
        try {
          await gate?.release();
        } finally {
          await lifecycleRequest?.catch(() => {});
          await cleanup();
        }
      } catch {
        throw Error('fault-restoration-failed');
      }
      faultCleanup.restore = undefined;
      armedOperation = undefined;
    })();
  }
  async function arm(key) {
    signal.throwIfAborted();
    armedOperation = key;
    registerRestoration(() => recipe.lifecycle('restore',key));
    lifecycleRequest = Promise.resolve().then(() => recipe.lifecycle('arm',key));
    await lifecycleRequest;
    signal.throwIfAborted();
  }
  async function restore() {
    await faultCleanup.restore?.();
  }

  async function readAfterRestart({path, request}) {
    const phase = recipe.phases[0];
    const appointment = row.journey === 'service' ? appointmentCommand(request) : null;
    const appointmentId = appointment?.appointment_id;
    const knownResource = row.journey === 'service' ? appointmentId : recipe.proof.resourceId;
    if (row.journey === 'service' && (!reference(appointmentId)
      || (recipe.proof.resourceId && recipe.proof.resourceId !== appointmentId))) {
      throw Error('mutation-binding-missing');
    }
    const resolved = (phase.restartPath ?? phase.path).replaceAll('{{operation_id}}',encodeURIComponent(operationId))
      .replaceAll('{{resource_id}}',knownResource ? encodeURIComponent(knownResource) : '{{resource_id}}');
    if (!recipe.lookup || resolved.includes('{{') || (row.journey === 'track' && resolved !== path)) {
      throw Error('scenario-observation-missing');
    }
    const shape = recipe.proof.restartCollection
      ? {...recipe.proof.read,collection:recipe.proof.restartCollection} : recipe.proof.read;
    const paginated = !!shape.collection && ['sell','customize'].includes(row.journey);
    const query = new URL(resolved,'http://127.0.0.1:3000');
    const seen = new Set(query.searchParams.getAll('before'));
    let lookupPath = resolved;
    while (true) {
      signal.throwIfAborted();
      const since = page.mark();
      await lookup(lookupPath,since);
      const {receipt,identity} = await waitFor(async () => {
        const receipt = await page.receipt(lookupPath,since,['GET'],true);
        if (!(receipt?.sequence > since) || receipt.cached || receipt.method !== 'GET'
          || receipt.status !== phase.status || receipt.status < 200 || receipt.status >= 300) return null;
        const identity = await recipe.identity({page,row,since});
        return identity?.signedIn === true && identity.actorId === recipe.proof.actorId && {receipt,identity};
      },deadline);
      const measured = row.journey !== 'track' && !shape.operation
        ? await recipe.observe?.({page,row,phase,key:'binding',receipt,operationId,since}) : undefined;
      const resource = knownResource ?? measured?.resource_id;
      const value = decode(receipt,shape,resource);
      if (value && row.journey === 'bid') {
        value.bid = bidCommand(request);
        if (!bidLookupMatches(receipt.body,value.bid)) throw Error('durable-binding-differs');
      }
      if (value && row.journey === 'dispute') {
        const expected = disputeEvidenceMetadata(request.requestBody?.evidence);
        value.evidenceMetadata = disputeEvidenceMetadata(receipt.body?.case?.evidence);
        if (!expected || !isDeepStrictEqual(value.evidenceMetadata,expected)) throw Error('durable-binding-differs');
      }
      if (value && (row.journey !== 'service' || matchesAppointment(value,appointment))
        && (row.journey !== 'dispute' || matchesDisputeOrganization(value,request.requestBody?.organization_id))
        && (row.journey !== 'consent' || matchesConsentCommand(value,request))
        && (row.journey !== 'customize' || matchesDraftCommand(value,request))
        && (resource === undefined || value.resource === resource)
        && (value.actor === undefined || value.actor === identity.actorId)) {
        const correlated = shape.operation ? value.operation === operationId
          : measured?.request_sequence === receipt.sequence && measured.operation_id === operationId
            && measured.resource_id === value.resource && measured.actor_id === identity.actorId
            && String(measured.revision) === String(value.revision);
        if (row.journey === 'track' || correlated) {
          return dtoBinding(value,value.operation ?? operationId,identity.actorId);
        }
      }
      const cursor = receipt.body?.next_cursor;
      if (!paginated || !Array.isArray(receipt.body?.[shape.collection])
        || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(cursor) || seen.has(cursor)) {
        throw Error('observation-deadline');
      }
      seen.add(cursor);
      query.searchParams.set('before',cursor);
      lookupPath = query.pathname + query.search;
    }
  }

  async function reconcile({consentGuard = false} = {}) {
    const mark = page.mark();
    const resolvePath = path => path.replaceAll('{{operation_id}}',encodeURIComponent(operationId))
      .replaceAll('{{resource_id}}',encodeURIComponent(first.resource_id ?? ''));
    for (const step of recipe.reconcile) {
      const path = step.path && resolvePath(step.path);
      if (step.action==='lookup') {
        await lookup(path,mark);
      } else if (step.action==='fault') {
        await recipe.control({step:{...step,path},page,row,operationId});
      } else {
        await page.step({...step,...(path ? {path} : {})});
      }
    }
    return waitFor(async () => {
      const receipt = await page.receipt(resolvePath(recipe.proof.reconcilePath),mark,['GET'],!!recipe.proof.adapter);
      if (consentGuard && recipe.proof.read.collection) {
        const identity = await recipe.identity({page,row,since:mark});
        return receipt?.sequence > mark && !receipt.cached && receipt.method === 'GET' && receipt.status === 200
          && identity?.signedIn === true && identity.actorId === first.actor_id && {receipt};
      }
      const persisted = recipe.proof.adapter
        ? reconcileDto(receipt,recipe.proof,row.journey,first,await recipe.identity({page,row,since:mark}))
        : verify(receipt,recipe.proof,recipe.proof.reconcileStatus,row,operationId,false);
      return persisted && {persisted,receipt};
    },deadline);
  }

  async function guardState(receipt) {
    if (row.journey !== 'consent' || !recipe.proof.read.collection) return receipt.body;
    const read = recipe.proof.read;
    for (let index = 0; index <= 1000000; index++) {
      const records = at(receipt.body,read.collection);
      if (!Array.isArray(records)) break;
      const matches = records.filter(record => at(record,read.resource) === first.resource_id);
      if (matches.length === 1) return matches[0];
      const total = receipt.body.total;
      if (matches.length || receipt.body.page !== index || !Number.isSafeInteger(total)
        || records.length !== 25 || (index + 1) * 25 >= total || !recipe.lookup) break;
      const path = consentListPath + '?page=' + (index + 1);
      const since = page.mark();
      await recipe.lookup({page,row,path});
      receipt = await waitFor(async () => {
        const next = await page.receipt(path,since,['GET'],true);
        const identity = await recipe.identity({page,row,since});
        return next?.sequence > since && next.method === 'GET' && !next.cached && next.status === 200
          && identity?.signedIn === true && identity.actorId === first.actor_id && next;
      },deadline);
    }
    throw Error('durable-binding-differs');
  }

  async function dispatchFault(step, phase) {
    if (!page.interceptFirst || !recipe.lifecycle || !recipe.control) throw Error('fault-control-unavailable');
    const stalePayment = row.journey === 'pay' && row.scenario === 'stale';
    const methodPath = stalePayment ? paymentMethodPath(recipe.proof.reconcilePath) : undefined;
    const path = phase.commandPath ?? methodPath ?? recipe.proof.path;
    const staleOrder = stalePayment ? paymentOrderId(path,'payment-method') : undefined;
    if (stalePayment && (!staleOrder || staleOrder !== (phase.commandResourceId ?? first.payment.order_id))) {
      throw Error('scenario-observation-missing');
    }
    const payment = row.journey === 'pay' && row.scenario === 'timeout'
      ? paymentRecovery(recipe.proof.reconcilePath,recipe.phases[1].path,path) : undefined;
    if (payment === null || (payment && (payment.attemptId === first.resource_id
      || (phase.commandResourceId && phase.commandResourceId !== payment.attemptId)))) {
      throw Error('scenario-observation-missing');
    }
    const pathOrder = row.journey === 'track' && path.match(/\/order-timeline\/([a-zA-Z0-9._:-]+)(?:\?|$)/)?.[1];
    const mark = page.mark();
    let appointmentId;
    gate = page.interceptFirst(path,methods,async request => {
      const key = row.journey === 'track' ? pathOrder : operationKey(request);
      if (!reference(key) || key === operationId || (row.journey === 'track' && key === first.resource_id)) {
        throw Error('mutation-binding-missing');
      }
      if (row.journey === 'service') {
        appointmentId = appointmentCommand(request)?.appointment_id;
        if (!reference(appointmentId) || (phase.commandResourceId !== undefined
          && phase.commandResourceId !== appointmentId)) throw Error('mutation-binding-missing');
      }
      if (stalePayment && (request.method !== 'POST'
        || !paymentMethodCommand(request,originalGuardState.method_deadlines))) {
        throw Error('mutation-binding-missing');
      }
      await arm(key);
    });
    const faultSource = row.journey === 'track' && row.scenario === 'stale' ? phase.faultSource : undefined;
    await recipe.control({step:{...step,path,...(faultSource ? {faultSource} : {})},page,row,guard: first});
    const dispatched = await waitFor(() => gate.dispatched(),deadline);
    await gate.release();
    if (!dispatched.networkId) throw Error('fault-request-missing');
    const receipt = await waitFor(async () => {
      const observed = await page.receipt(dispatched.path,mark,[dispatched.request.method],true,
        {networkId:dispatched.networkId});
      return observed?.networkId === dispatched.networkId && observed.sequence > mark
        && !observed.redirected && !observed.cached && observed.method === dispatched.request.method
        && (row.journey === 'track' || matchesCommand(observed,dispatched.request,armedOperation)) && observed;
    },deadline);
    const key = armedOperation;
    const creationPath = dispatched.request.method === 'POST' && creationRecoveryPath(row.journey,dispatched.path);
    const createsResource = !!creationPath;
    const withdrawal = row.journey === 'consent' && withdrawalResource(dispatched.path,dispatched.request.method);
    if (withdrawal && phase.commandResourceId && phase.commandResourceId !== withdrawal) throw Error('mutation-binding-missing');
    const resourceId = createsResource ? undefined : appointmentId || withdrawal || pathOrder
      || payment?.attemptId || staleOrder || phase.commandResourceId || first.resource_id;
    const observedTimeout = row.scenario === 'timeout'
      ? timeoutState(receipt,row.journey,key,resourceId,dispatched.request,first.actor_id) : null;
    const faultReferences = {operation_id:key,resource_id:resourceId,
      organization_id:dispatched.request.requestBody?.organization_id,
      evidenceReferences:row.journey === 'dispute'
        ? disputeEvidenceReferences(dispatched.request.requestBody?.evidence) : undefined};
    let matchesFault = row.scenario === 'denied'
      ? !hasPrivateRequestId(receipt.responseRequestId,first)
        && !hasPrivateRequestId(receipt.responseRequestId,faultReferences)
        && matchesDenial(receipt,row.journey,key,resourceId)
      : row.scenario === 'stale'
        ? (row.journey === 'track' ? matchesStaleTimeline(receipt,resourceId,faultSource) : matchesStaleWrite(receipt,row.journey))
        : observedTimeout;
    if (!matchesFault && row.scenario === 'stale' && row.journey === 'bid'
      && isBidConflictWithoutCode(receipt) && recipe.lookup) {
      const path = dispatched.path + '/operations/' + encodeURIComponent(key);
      const since = page.mark();
      await recipe.lookup({page,row,path});
      matchesFault = await waitFor(async () => {
        const stale = await page.receipt(path,since,['GET'],true);
        const identity = await recipe.identity({page,row,since});
        if (!(stale?.sequence > since) || stale.cached || stale.method !== 'GET' || stale.status !== 200
          || identity?.signedIn !== true || identity.actorId !== first.actor_id) return false;
        const command = bidCommand(dispatched.request);
        const value = decode(stale,{...dtoAdapters.bid.read,expected:{
          schema_version:2,state:'stale',
        }});
        return bidLookupMatches(stale.body,command)
          && value?.operation === key && value.actor === identity.actorId && value.resource === resourceId;
      },deadline);
    }
    if (!matchesFault) throw Error('scenario-observation-missing');
    return {operationId:key,receipt,path:dispatched.path,resourceId,timeoutState:observedTimeout,
      recoveryPath: creationPath || (withdrawal ? createRecoveryPaths.consent : payment ? recipe.phases[1].path : undefined),
      recoveryRead: withdrawal ? consentWithdrawal : payment ? {
        ...recipe.proof.read,expected:{...recipe.proof.read.expected,order_id:payment.orderId},
      } : undefined,
      async recover(step) {
        await restore();
        const since = page.mark();
        await recipe.control({step:{...step,path:dispatched.path},page,row,operationId:key,guard:first,
          command:retainedCommand(dispatched.path,dispatched.request)});
        return waitFor(async () => {
          const retry = await page.receipt(dispatched.path,since,[dispatched.request.method],true);
          if (!retry || ![200,201].includes(retry.status)
            || (row.journey !== 'track' && !matchesCommand(retry,dispatched.request,key))) return null;
          const expectedRevision = dispatched.request.requestBody?.expected_revision;
          if (withdrawal && (retry.status !== 200 || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1)) return null;
          const proof = {...recipe.proof,resourceId,status:retry.status,
            ...(row.journey === 'dispute' ? {optionalDisputeEvidence:true} : {}),
            ...(payment ? {write:{...recipe.proof.write,
              expected:{...recipe.proof.write.expected,'attempt.order_id':payment.orderId}}} : {}),
            ...(withdrawal ? {write:{...consentWithdrawal,
              expected:{...consentWithdrawal.expected,'consent.revision':expectedRevision + 1}}} : {})};
          const identity = await recipe.identity({page,row,since});
          const binding = reconcileDto(retry,proof,row.journey,null,identity);
          return binding && (!createsResource || (retry.status === (row.journey === 'sell' ? 201 : 200)
            && reference(binding.resource_id) && binding.resource_id !== first.resource_id)) && {receipt:retry,binding};
        },deadline);
      }};
  }
  try {
    if (restarting || losingResponse) {
      if (!page.interceptFirst || (restarting && !recipe.lifecycle) || !recipe.control) throw Error('fault-control-unavailable');
      gate = page.interceptFirst(recipe.proof.path,methods,async request => {
        operationId = row.journey==='track' ? recipe.proof.resourceId : operationKey(request);
        if (!reference(operationId)) throw Error('mutation-binding-missing');
        if (row.journey === 'dispute') await waitFor(() => observedDisputeUpload(request),deadline);
        if (restarting) {
          await arm(operationId);
        }
      }, {discardResponse:!!losingResponse});
    }
    for (const step of recipe.steps) {
      signal.throwIfAborted();
      if (performance.now() >= deadline) throw Error('observation-deadline');
      if (step.action === 'accept-quote') {
        const ready = await waitFor(async () => {
          if (await page.visible(step.selector,'')) return 'accept';
          if (await page.visible(step.startSelector,'') && await page.enabled(step.startSelector)) return 'start';
          return null;
        },deadline);
        if (ready === 'accept') await page.step({action:'click',selector:step.selector});
        continue;
      }
      if (['click','fill','upload'].includes(step.action)) await waitFor(() => page.visible(step.selector,''), deadline);
      if (['click','fill','upload'].includes(step.action) && page.enabled) await waitFor(()=>page.enabled(step.selector),deadline);
      if (step.action === 'wait-identity') {
        await waitForIdentity(start);
        continue;
      }
      if (step.action === 'wait') { await waitFor(() => page.visible(step.selector,''),deadline); continue; }
      if (step.action === 'lookup') { await lookup(step.path,documentMark); continue; }
      if (step.action === 'fault') {
        if (typeof recipe.control !== 'function') throw Error('step-capability-missing');
        await recipe.control({step,page,row}); continue;
      }
      if (['navigate','reload'].includes(step.action)) documentMark = page.mark();
      await page.step(step.action === 'fill' && step.value === '{{operation_id}}' ? {...step,value:operationId} : step);
    }
    if (restarting || losingResponse) {
      interrupted = await waitFor(() => gate.failed(),deadline);
      signal.throwIfAborted();
      if (restarting) {
        lifecycleRequest = Promise.resolve().then(() => recipe.lifecycle('restart',operationId));
        await lifecycleRequest;
        signal.throwIfAborted();
      }
      await gate.release();
      if (restarting) {
        restartBinding = await readAfterRestart(interrupted);
        await observePhases(page,row,{...recipe,phases:recipe.phases.slice(0,1)},
          restartBinding.operation_id,deadline,waitFor,restartBinding);
      }
      if (losingResponse) {
        if (interrupted.discarded !== true) throw Error('lost-response-not-discarded');
        const phase = recipe.phases[0];
        const since = page.mark();
        const tracking = row.journey === 'track';
        if (row.journey === 'dispute') {
          const subject = interrupted.request.requestBody?.subject_id;
          if (!reference(subject) || (recipe.proof.resourceId && recipe.proof.resourceId !== subject)) {
            throw Error('mutation-binding-missing');
          }
          recipe = {...recipe,proof:{...recipe.proof,resourceId:subject}};
        }
        discardedBinding = interrupted.reply
          ? reconcileDto(interrupted.reply,recipe.proof,row.journey,null,await recipe.identity({page,row,since}))
          : null;
        if (tracking && discardedBinding?.resource_id !== operationId) throw Error('scenario-observation-missing');
        const resourceId = discardedBinding?.resource_id ?? recipe.proof.resourceId;
        const resolvePath = path => path.replaceAll('{{operation_id}}',encodeURIComponent(operationId))
          .replaceAll('{{resource_id}}',encodeURIComponent(resourceId ?? ''));
        const path = resolvePath(phase.path);
        const typedRead = discardedBinding && path === resolvePath(recipe.proof.reconcilePath);
        const listing = row.journey === 'sell';
        if (!recipe.lookup || path.includes('{{') || path.endsWith('/')
          || (listing && !typedRead) || (tracking && path !== interrupted.path)) throw Error('scenario-observation-missing');
        for (const step of [...(phase.setup ?? []), ...phase.steps]) {
          if (step.action === 'fault' && step.name === 'recover') continue;
          const stepPath = step.path && resolvePath(step.path);
          if (step.selector) await waitFor(() => page.visible(step.selector,''),deadline);
          if (step.action === 'lookup') await recipe.lookup({page,row,path:stepPath ?? path});
          else if (step.action === 'fault') await recipe.control({step:{...step,path:stepPath},page,row,operationId});
          else if (step.action === 'wait-language') {
            await waitFor(async () => (await page.metrics()).language === step.language,deadline);
          } else await page.step({...step,...(stepPath ? {path:stepPath} : {}),
            ...(step.value === '{{operation_id}}' ? {value:operationId} : {})});
        }
        for (const assertion of phase.assertions) {
          await waitFor(() => page.visible(assertion.selector,assertion.text),deadline);
        }
        if (listing) {
          const {error,unavailable} = listingMessages[row.language];
          await waitFor(async () => await page.visible('[role="alert"]',unavailable)
            || await page.visible('[role="alert"]',error),deadline);
        }
        if (!phase.steps.some(step => step.action === 'lookup' && resolvePath(step.path ?? phase.path) === path)) {
          await recipe.lookup({page,row,path});
        }
        await waitFor(async () => {
          const receipt = await page.receipt(path,since,['GET'],true);
          const identity = await recipe.identity({page,row,since});
          const body = receipt?.body;
          if (!(receipt?.sequence > since) || receipt.method !== 'GET' || receipt.cached
            || receipt.status !== phase.status || identity?.signedIn !== true
            || identity.actorId !== recipe.proof.actorId) return false;
          const reconciled = tracking || typedRead
            ? !!reconcileDto(receipt,recipe.proof,row.journey,discardedBinding,identity,{allowPendingTimeline:tracking})
            : matchesPendingLookup(receipt,row.journey,operationId,resourceId,identity.actorId,interrupted.request);
          if (!reconciled) return false;
          const pendingObserved = tracking
            ? [body.milestones,body.financial].some(entries => Array.isArray(entries)
              && entries.some(entry => entry?.state === 'pending'))
            : listing || !typedRead || (phase.pendingAssertion?.selector && phase.pendingAssertion?.text
              && await page.visible(phase.pendingAssertion.selector,phase.pendingAssertion.text));
          if (!pendingObserved) return false;
          const source = phase.fields.response_lost;
          const observe = key => recipe.observe?.({page,row,phase,key,receipt,operationId,since,
            interruption:{discarded:interrupted.discarded}});
          const responseLost = source?.source === 'browser' ? interrupted.discarded
            : source?.source === 'suite' ? await observe('response_lost') : typeof source === 'string' && at(body,source);
          const stateSource = phase.fields.state;
          const pendingState = row.journey === 'dispute' && !typedRead ? 'hold_pending' : 'pending';
          const pending = stateSource?.source === 'lookup' ? pendingObserved
            : stateSource?.source === 'suite' ? await observe('state') === 'pending'
              : typeof stateSource === 'string' && at(body,stateSource) === pendingState;
          return responseLost === true && pending;
        },deadline);
      }
      start = page.mark();
      await recipe.control({step:{action:'fault',name:'recover',path:interrupted.path},page,row,operationId,
        command:retainedCommand(interrupted.path,interrupted.request)});
    }
    if (!interrupted) {
      for (const assertion of recipe.assertions) await waitFor(() => page.visible(assertion.selector, assertion.text), deadline);
    }
    first = await waitFor(async () => {
      const receipt = await page.receipt(interrupted?.path ?? recipe.proof.path,start,methods,!!recipe.proof.adapter);
      if (interrupted && (!receipt || receipt.redirected || receipt.method !== interrupted.request.method
        || (row.journey !== 'track' && !matchesCommand(receipt,interrupted.request,operationId)))) return null;
      const binding = recipe.proof.adapter ? reconcileDto(receipt,recipe.proof,row.journey,null,await recipe.identity({page,row,since:start}))
        : verify(receipt,recipe.proof,recipe.proof.status,row,operationId,true);
      if (binding && recipe.proof.adapter && row.journey === 'dispute' && !interrupted
        && !await observedDisputeUpload(receipt)) return null;
      if (binding) firstReceipt = receipt;
      return binding;
    }, deadline);
    const preReplay = restartBinding ?? discardedBinding;
    if (preReplay && !isDeepStrictEqual(first,preReplay)) throw Error('durable-binding-differs');
    operationId = first.operation_id;
    const {persisted,receipt} = await reconcile();
    if (!isDeepStrictEqual(first,persisted)) throw Error('durable-binding-differs');
    if (interrupted) {
      const reopenDispute = losingResponse && row.journey === 'dispute';
      const since = page.mark();
      if (recipe.recoveryPath) {
        const path = recipe.recoveryPath.replaceAll('{{resource_id}}',encodeURIComponent(first.resource_id))
          .replaceAll('{{operation_id}}',encodeURIComponent(operationId));
        await page.step({action:'navigate',path});
      } else if (reopenDispute) {
        await page.step({action:'reload'});
      }
      if (reopenDispute) {
        await waitForIdentity(since);
        for (const step of selectDispute({subjectId:first.resource_id,organizationId:first.organization_id})) {
          await waitFor(() => page.visible(step.selector,''),deadline);
          if (page.enabled) await waitFor(() => page.enabled(step.selector),deadline);
          await page.step(step);
        }
      }
      for (const assertion of recipe.assertions) await waitFor(() => page.visible(assertion.selector, assertion.text), deadline);
    }
    if (guarded) originalGuardState = await guardState(receipt);
    const repeat = recipe.proof.adapter && row.scenario === 'duplicate' ? async () => {
      const tracking = row.journey === 'track';
      if (!recipe.control) throw Error('step-capability-missing');
      if (!firstReceipt.path || !Number.isSafeInteger(firstReceipt.sequence)
        || (!tracking && !firstReceipt.bodyDigest)) throw Error('mutation-binding-missing');
      const path = firstReceipt.path + (firstReceipt.query ?? '');
      const since = Math.max(page.mark(), firstReceipt.sequence);
      await waitForIdentity(since);
      await recipe.control({step:{action:'fault',name:'repeat',path},page,row,operationId,
        command:retainedCommand(path,firstReceipt)});
      await waitFor(async () => {
        const receipt = await page.receipt(path,since,[firstReceipt.method],true);
        if (!(receipt?.sequence > since) || receipt.method !== firstReceipt.method
          || (!tracking && !matchesCommand(receipt,firstReceipt,operationId))) return false;
        const identity = await recipe.identity({page,row,since});
        return isDeepStrictEqual(reconcileDto(receipt,recipe.proof,row.journey,null,identity),first);
      },deadline);
    } : undefined;
    await observePhases(page,row,{...recipe,
      phases:restarting || losingResponse ? recipe.phases.slice(1) : recipe.phases,
      bidPrivacy:row.journey === 'bid' && {amount:firstReceipt?.requestBody?.amount_minor}},
      operationId,deadline,waitFor,first,guarded ? dispatchFault : undefined,repeat);
  } finally {
    if (faultCleanup.restore) await restore();
    else await gate?.release();
  }
  if (guarded) {
    const {receipt} = await reconcile({consentGuard:row.journey === 'consent'});
    if (!sameGuardState(row.journey,originalGuardState,await guardState(receipt))) throw Error('durable-binding-differs');
  }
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
  const {payment, bid, consent, organization_id, appointment, evidenceMetadata, evidenceReferences, timelineState, draftContent, listingFacts, ...observedBinding} = first;
  return {...observedBinding, ...metrics, geometry, screenshot};
}

export async function executeCase(page, row, recipe, timeoutMs = 15000) {
  const abort = new AbortController();
  const deadlineError = Error('observation-deadline');
  let timer;
  const faultCleanup = {};
  const observation = observeCase(page,row,recipe,timeoutMs,abort.signal,faultCleanup);
  try {
    return await Promise.race([observation, new Promise((_,reject) => {
      timer = setTimeout(() => {
        abort.abort(deadlineError);
        reject(deadlineError);
      },timeoutMs);
    })]);
  } catch (error) {
    if (abort.signal.aborted && faultCleanup.restore) {
      let cleanupTimer;
      try {
        await Promise.race([faultCleanup.restore(), new Promise((_,reject) => {
          cleanupTimer = setTimeout(() => reject(Error('fault-restoration-failed')),12000);
        })]);
      } finally { clearTimeout(cleanupTimer); }
    }
    throw error;
  } finally { clearTimeout(timer); }
}

export async function run({runDir, sourceRevision, bindings, browserPath, origin = 'http://127.0.0.1:3000', timeoutMs}, driver = {open}) {
  if (!/^[a-f0-9]{40,64}$/.test(sourceRevision)) throw Error('source-revision-missing');
  if (origin !== 'http://127.0.0.1:3000') throw Error('local-stack-required');
  const directory = resolve(runDir,'scenarios/e08');
  await mkdir(directory,{recursive:true,mode:0o700});
  const report = {schema_version:1, source_revision:sourceRevision, boundary:'connected', scenarios:[], records:[], missing_capabilities:[],
    separate_required:['desktop','physical-phone']};
  let faultReleased = true;
  for (const language of ['en','ar']) for (const theme of ['light','dark']) {
    let page;
    const rows = connectedCases.filter(row => row.language === language && row.theme === theme);
    try {
      for (const row of rows) {
        const started = performance.now();
        let observation, reason;
        try {
          const recipe = validateRecipe(recipeFor(bindings,row),row);
          if (!faultReleased) throw Error('fault-restoration-failed');
          if (!page) {
            try { page = await driver.open({browserPath,origin,cell:{language,theme,width:390,height:844,touch:true},sandbox:true,download:false}); }
            catch { throw Error('installed-browser-unavailable'); }
          }
          observation = await executeCase(page,row,recipe,timeoutMs);
          const screenshotPath = `screenshots/${row.id.replaceAll('/','-')}.png`;
          await mkdir(resolve(directory,'screenshots'),{recursive:true,mode:0o700});
          await writeFile(resolve(directory,screenshotPath),observation.screenshot,{mode:0o600});
          observation.screenshot = screenshotPath;
        } catch (error) {
          observation = undefined;
          const allowed = ['journey-binding-missing','step-capability-missing','selector-missing','field-value-missing','local-route-required',
            'browser-observations-missing','browser-geometry-failed','screenshot-missing','visible-assertion-missing','producer-proof-missing','installed-browser-unavailable','page-driver-missing',
            'observation-deadline','browser-closed','fault-restoration-failed','fault-control-unavailable','fault-request-missing','restart-response-delivered','lost-response-not-discarded','private-response-not-delivered','private-state-repopulated','durable-binding-differs','measured-cell-differs','scenario-binding-differs','mutation-binding-missing','scenario-actions-missing','scenario-observation-missing'];
          reason = (allowed.includes(error.message) || error.message === `scenario-capability-missing:${row.journey}/${row.scenario}`) ? error.message : 'page-observation-failed';
          if (reason === 'fault-restoration-failed') faultReleased = false;
          if (page && ['observation-deadline','browser-closed','fault-restoration-failed'].includes(reason)) {
            try { await page.close(); } catch { report.missing_capabilities.push(`${language}/${theme}:session-cleanup`); }
            page = null;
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
export async function main(args = process.argv.slice(2), {
  browserPath = process.env.BT_NATIVE_BROWSER,
  revision = () => execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),
} = {}) {
  if (args.length !== 2 || args[0] !== '--run-dir' || !args[1]) throw Error('run-directory-required');
  const runDir = resolve(args[1]);
  const origin = 'http://127.0.0.1:3000';
  const {default:createContext} = await import(pathToFileURL(resolve(runDir,'e08-context.mjs')).href);
  if (typeof createContext !== 'function') throw Error('live-context-factory-required');
  const context = await createContext({runDir,origin});
  const bindings = await prepareBindings({runDir,origin,context});
  let browserAvailable = false;
  if (process.platform === 'linux' && browserPath && isAbsolute(browserPath)) {
    try { await access(browserPath,constants.X_OK); browserAvailable = (await stat(browserPath)).isFile(); } catch { /* Report capability below. */ }
  }
  const driver = browserAvailable ? {open} : {open:async()=>{throw Error('installed-browser-unavailable');}};
  const report = await run({runDir,sourceRevision:revision(),bindings,browserPath,origin},driver);
  console.log(JSON.stringify({complete:report.complete,passed:report.summary.passed,failed:report.summary.failed,
    missing_capabilities:report.missing_capabilities,separate_required:report.separate_required}));
  return report.complete ? 0:1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then(code=>{process.exitCode=code;}).catch(()=>{console.error('phone-runner-prerequisite-failed');process.exitCode=1;});
}
