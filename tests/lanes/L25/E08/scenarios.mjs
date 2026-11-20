import {retainedPrivateState, retentionFields} from './page.mjs';
import {decode, reconcileDto, consentListPath, consentOperationPath, consentOperationRead, isTimelineSource, ownMaximumMatches} from './adapters.mjs';
import {isDeepStrictEqual} from 'node:util';
// Offline outcomes are visible locally; producer observations follow reconnection.
// Fault controls are local UI bindings; their observed effects are mandatory.
export const scenarioRules = Object.freeze({
  positive: [],
  denied: ['denied'], stale: ['stale'], 'cross-account': ['switch-account', 'purged'],
  timeout: ['timeout', 'recover'], 'lost-response': ['lost-response', 'recover'],
  duplicate: ['repeat', 'reconciled'], restart: ['restart', 'recover'],
  offline: ['offline', 'reconnect'], logout: ['logout', 'purged'],
  'upstream-isolation': ['isolate', 'recover'],
  'before-equal-after': ['before', 'equal', 'after'],
  'keyboard-focus': ['keyboard'], 'reduced-motion': ['motion'], 'zoom-200': ['zoom'],
  'private-language-retention': ['language', 'purged'], 'numeric-dollars': ['numbers'],
  'pagination-1000': ['paginate'], 'mixed-content': ['mixed'], 'speed-contract': ['speed'],
});
export const scenarioFacts = {
  denied: {allowed:false, state:'denied', mutation_count:0},
  stale: {stale:true, state:'denied', mutation_count:0},
  'switch-account': {account_changed:true}, purged: {private_state_count:0},
  timeout: {timed_out:true, state:'unavailable'},
  'lost-response': {response_lost:true, state:'pending'},
  recover: {state:'confirmed', mutation_count:1},
  repeat: {duplicate:true}, reconciled: {mutation_count:1},
  restart: {restarted:true}, offline: {offline:true, queued_mutations:0},
  reconnect: {state:'confirmed', mutation_count:1}, logout: {signed_in:false},
  isolate: {upstream_unavailable:true, unrelated_available:true},
  before: {deadline_relation:'before', allowed:true},
  equal: {deadline_relation:'equal', allowed:false}, after: {deadline_relation:'after', allowed:false},
  keyboard: {keyboard_completed:true}, motion: {reduced_motion:true}, zoom: {zoom:2},
  language: {language_changed:true, retained_private_values:true},
  numbers: {currency:'USD', integer_cents:true, zero_checked:true, one_checked:true, large_checked:true},
  paginate: {total:1000, duplicate_count:0, missing_count:0},
  mixed: {arabic:true, latin:true, emoji:true, missing_value:true},
  speed: {ready_before_press:true, intent_warmed:true, answers_retained:true,
    refresh_content_retained:true, placeholders:true, arrivals:1},
};
const facts = scenarioFacts;
const typedScenarios = new Set(['keyboard-focus','logout','cross-account','private-language-retention']);
const keyboardStages = {Tab:'trigger',Enter:'dialog',Escape:'restored'};
const changesIdentity = (row, name) => ['logout','switch-account'].includes(name)
  || (row.scenario === 'private-language-retention' && name === 'purged');
const typedReconciliation = new Set(['recover','reconciled','reconnect']);
const hasSuiteFacts = phase => Object.keys(facts[phase.name]).every(key => phase.fields[key]?.source === 'suite');
const actorReference = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value)
  && !/(fixture|synthetic|seeded)/i.test(value);
const localPath = value => typeof value === 'string' && value.startsWith('/') && !value.startsWith('//');
const text = value => typeof value === 'string' && value.length > 0;
const list = value => Array.isArray(value) && value.length > 0 && value.every(text);
function validSetup(steps) {
  return steps === undefined || (Array.isArray(steps) && steps.every(step => step &&
    ((step.action === 'navigate' && localPath(step.path))
      || (['click','fill','select','upload'].includes(step.action) && text(step.selector)
        && (!['fill','select'].includes(step.action) || text(step.value))
        && (step.action !== 'upload' || list(step.files))))));
}

function validRetention(surface) {
  return surface.retention && Object.entries(surface.retention).every(([key,value]) =>
    retentionFields.includes(key) && (['query','options','filters'].includes(key) ? list(value)
      : key === 'password' ? text(value) || list(value) : text(value)))
    && validSetup(surface.setup);
}

function validLanguageRetention(phase) {
  if (phase.surfaces === undefined) return validRetention(phase)
    && retentionFields.every(key => Object.hasOwn(phase.retention,key))
    && (!phase.fileSelector || phase.fileSelector === phase.retention.file);
  return Array.isArray(phase.surfaces)
    && (phase.surfaces.length === 1 || (phase.reauthenticate?.length && validSetup(phase.reauthenticate)))
    && phase.surfaces.every(surface =>
    validRetention(surface) && Object.keys(surface.retention).length && text(surface.selector)
    && text(surface.restoreSelector) && surface.setup?.[0]?.action === 'navigate')
    && retentionFields.every(key => phase.surfaces.some(surface => Object.hasOwn(surface.retention,key)));
}

function validSurfaceLogout(steps) {
  return Array.isArray(steps) && steps[0]?.action === 'fault' && steps[0].name === 'logout'
    && steps.slice(1).every(step => step.action === 'lookup');
}

export function validatePhases(recipe, row) {
  const names = scenarioRules[row.scenario];
  if (!names) throw Error('scenario-binding-differs');
  if (!names.length) {
    if (recipe.phases?.length) throw Error('scenario-actions-missing');
    return;
  }
  if (typedScenarios.has(row.scenario) && !recipe.proof?.adapter) throw Error('scenario-actions-missing');
  if (!Array.isArray(recipe.phases) || recipe.phases.length !== names.length) throw Error('scenario-actions-missing');
  if (row.scenario === 'private-language-retention') {
    const [language, purge] = recipe.phases;
    const steps = purge?.steps;
    const restoresLocale = steps?.[0]?.action === 'click' && text(steps[0].selector)
      && steps[1]?.action === 'wait-language' && steps[1].language === row.language;
    if (!recipe.proof?.adapter || typeof recipe.control !== 'function' || purge?.setup?.length
      || !Array.isArray(steps) || (!language?.surfaces && !restoresLocale)
      || !validSurfaceLogout(language?.surfaces ? steps : steps.slice(2))) {
      throw Error('scenario-actions-missing');
    }
  }
  for (const [index, name] of names.entries()) {
    const phase = recipe.phases[index];
    if (phase.name !== name || !validSetup(phase.setup) || !Array.isArray(phase.steps) || !phase.steps.length
      || !phase.steps.every(step => ['navigate','click','fill','key','offline','reload','media','zoom','upload','fault','lookup','wait-language'].includes(step.action)
        && (!['click','fill'].includes(step.action) || typeof step.selector === 'string')
        && (step.action !== 'fill' || typeof step.value === 'string')
        && (step.action !== 'navigate' || localPath(step.path)))
      || !phase.assertions?.length || phase.assertions.some(a => !a.selector || !a.text)) throw Error('scenario-actions-missing');
    if (!localPath(phase.path) || (phase.restartPath !== undefined && !localPath(phase.restartPath)) || !Number.isInteger(phase.status)
      || !phase.fields || Object.keys(facts[name]).some(key => !phase.fields[key])) throw Error('scenario-observation-missing');
    if (recipe.proof?.adapter) {
      if (changesIdentity(row,name) && row.journey !== 'bid') {
        const steps = phase.lateResponse?.steps;
        if (!Array.isArray(steps) || !steps.length || !validSetup(steps)
          || steps.some(step => step.action === 'navigate')
          || !steps.some(step => ['click','select'].includes(step.action))) throw Error('scenario-actions-missing');
      }
      if (name === 'keyboard') {
        const keys = phase.steps.filter(step => step.action !== 'lookup');
        if (keys.length !== 3 || Object.keys(keyboardStages).some((key,index) =>
          keys[index]?.action !== 'key' || keys[index].key !== key)) throw Error('scenario-actions-missing');
        if (!text(phase.dialogSelector)) throw Error('scenario-observation-missing');
      }
      const browserFacts = {keyboard:['keyboard_completed'],motion:['reduced_motion'],zoom:['zoom'],
        language:['language_changed','retained_private_values'],purged:['private_state_count']};
      if ((['denied','stale'].includes(name) && !hasSuiteFacts(phase))
        || (typedReconciliation.has(name) && phase.fields.mutation_count?.source !== 'suite')
        || (browserFacts[name] ?? []).some(key=>phase.fields[key]?.source!=='browser')
        || (name === 'stale' && row.journey === 'track' && !isTimelineSource(phase.faultSource))
        || (name==='language' && !validLanguageRetention(phase))) throw Error('scenario-observation-missing');
    }
    if ((name === 'switch-account' && !actorReference(phase.targetActor))
      || (name === 'keyboard' && typeof phase.focusSelector !== 'string')
      || (name === 'purged' && (!phase.privateSelectors?.length || !phase.storageKeys?.length))
      || (name === 'speed' && (!(phase.maxFirstFrameMs > 0) || !(phase.maxBytes > 0)))) throw Error('scenario-observation-missing');
    const has = (action, key, value) => phase.steps.some(s => s.action === action && (!key || s[key] === value));
    if ((recipe.proof?.adapter && row.scenario === 'upstream-isolation'
      && (typeof recipe.control !== 'function' || !has('fault','name',name)))
      || (name === 'offline' && !has('offline','enabled',true))
      || (name === 'reconnect' && !has('offline','enabled',false))
      || (name === 'restart' && !has('reload'))
      || (name === 'keyboard' && !has('key','key','Tab'))
      || (name === 'motion' && !has('media','reducedMotion',true))
      || (name === 'zoom' && !has('zoom','value',2))
      || ((['logout','switch-account','language','paginate'].includes(name) || (name === 'repeat' && !recipe.proof?.adapter))
        && !(name === 'language' && recipe.proof?.adapter && phase.surfaces)
        && !has('click'))) throw Error('scenario-actions-missing');
  }
}
const field = (body, path) => path?.split('.').reduce((v,k) => v?.[k], body);
const denialMessages = {
  401: {unauthorized:['Sign in to continue.','The request could not be completed.']},
  403: {forbidden:['Access denied.','The request could not be completed.']},
  404: {not_found:['Resource not found.','The request could not be completed.','Listing not found.'],
    order_unknown:['Order not found.']},
};

export function hasPrivateRequestId(responseRequestId, binding) {
  return typeof responseRequestId === 'string'
    && [binding.resource_id,binding.operation_id,binding.actor_id,binding.organization_id,
      binding.consent?.request_id,binding.consent?.brand_id,...(binding.evidenceReferences ?? [])].some(reference =>
      typeof reference === 'string' && reference && responseRequestId.toLowerCase().includes(reference.toLowerCase()));
}

function publicDenial({status, body, responseRequestId}, journey, binding) {
  if (hasPrivateRequestId(responseRequestId,binding)) return false;
  const error = body?.error;
  const codes = denialMessages[status];
  const messages = codes && Object.hasOwn(codes,error?.code) ? codes[error.code] : undefined;
  if (messages?.includes(error.message) && typeof responseRequestId === 'string'
    && /^[a-zA-Z0-9_-]{1,64}$/.test(responseRequestId) && error.request_id === responseRequestId) {
    return isDeepStrictEqual(body,{error:{code:error.code,message:error.message,request_id:error.request_id,details:{}}});
  }
  if (journey === 'service' && [403,404].includes(status)) {
    return isDeepStrictEqual(body,{error:{code:status === 403 ? 'denied' : 'not_found',details:{candidates:[]}}});
  }
  return journey === 'dispute' && status === 403
    && isDeepStrictEqual(body,{error:{code:'denied',message:'denied',details:{closing_at:null}}});
}

function publicPhaseResponse(receipt, journey, binding, expectedFacts) {
  if ([401,403,404].includes(receipt.status)) return publicDenial(receipt,journey,binding);
  const {status,body,responseRequestId} = receipt;
  return status >= 200 && status < 300 && !hasPrivateRequestId(responseRequestId,binding)
    && body !== null && typeof body === 'object' && !Array.isArray(body)
    && Object.entries(body).every(([key,value]) => Object.hasOwn(expectedFacts,key) && expectedFacts[key] === value);
}

const consentRowFields = ['id','buyer_id','brand_id','request_id','request_revision','revision',
  'purpose','policy_version','status','created_at','updated_at'];
function exactFields(value, fields) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value,key));
}

function validConsentRow(consent, actor, binding) {
  return exactFields(consent,consentRowFields)
    && ['id','buyer_id','brand_id','request_id'].every(key => actorReference(consent[key]))
    && consent.buyer_id === actor
    && ![binding.resource_id,binding.operation_id,binding.actor_id].some(reference =>
      Object.values(consent).includes(reference))
    && ['request_revision','revision'].every(key => Number.isSafeInteger(consent[key]) && consent[key] >= 1)
    && consent.purpose === 'brand-request-identity' && consent.policy_version === 'demo-identity-v1'
    && ['active','refused','withdrawal_pending','withdrawn'].includes(consent.status)
    && ['created_at','updated_at'].every(key => typeof consent[key] === 'string' && Number.isFinite(Date.parse(consent[key])));
}

async function verifyConsentList(page, row, recipe, binding, actor, deadline, waitFor) {
  const seen = new Set();
  let total;
  for (let index = 0; index === 0 || index * 25 < total; index++) {
    const path = consentListPath + '?page=' + index;
    const mark = page.mark();
    await recipe.lookup({page,row,path});
    const receipt = await waitFor(async () => {
      const receipt = await page.receipt(path,mark,['GET'],true);
      return receipt?.sequence > mark && receipt.method === 'GET' && !receipt.cached
        && receipt.status === 200 && receipt.body && receipt;
    },deadline);
    if (hasPrivateRequestId(receipt.responseRequestId,binding)) throw Error('scenario-observation-missing');
    const list = receipt.body;
    if (!exactFields(list,['consents','total','page']) || list.page !== index || !Number.isSafeInteger(list.total) || list.total < 0 || list.total > 25000025
      || (total !== undefined && total !== list.total) || !Array.isArray(list.consents)
      || list.consents.length !== Math.min(25, list.total - index * 25)) throw Error('scenario-observation-missing');
    total = list.total;
    for (const consent of list.consents) {
      if (!validConsentRow(consent,actor,binding) || seen.has(consent.id)) throw Error('scenario-observation-missing');
      seen.add(consent.id);
    }
  }
}

export async function observePhases(page, row, recipe, operationId, deadline, waitFor, binding, dispatchFault, repeat, mountedSurface, bidProbeRoute) {
  if (!binding || !actorReference(binding.actor_id) || !binding.provider_revision) throw Error('scenario-observation-missing');
  let offlinePhase, observedOffline, actor = binding.actor_id, signedIn = true;
  let fault, retry, outgoingCookies, sessionSince, lateReply;
  let purgeSurface = mountedSurface;
  let retainedSelectors = [], retainedQueryKeys = [];
  const alternateLocale = row.language === 'ar' ? 'en' : 'ar';
  const checkoutOrderId = recipe.proof.adapter === 'pay' ? recipe.proof.read.expected.order_id : undefined;
  const snapshotSurface = surface => page.snapshot?.(surface,checkoutOrderId);
  async function waitForLocale(language) {
    if (typeof page.localeCommitted !== 'function') throw Error('scenario-observation-missing');
    await waitFor(() => page.localeCommitted(language),deadline);
  }
  const bidPrivacy = recipe.proof.adapter === 'bid' && recipe.bidPrivacy;
  const consentPrivacy = recipe.proof.adapter === 'consent' && row.journey === 'consent';
  const privatePath = consentPrivacy ? consentOperationPath : recipe.proof.reconcilePath;
  if (consentPrivacy && ['logout','cross-account','private-language-retention'].includes(row.scenario)) {
    const path = privatePath.replaceAll('{{operation_id}}',encodeURIComponent(operationId));
    const mark = page.mark();
    await recipe.lookup({page,row,path});
    await waitFor(async () => {
      const receipt = await page.receipt(path,mark,['GET'],true);
      const identity = await recipe.identity({page,row,since:mark});
      return receipt?.sequence > mark && receipt.method === 'GET' && !receipt.cached
        && reconcileDto(receipt,{actorId:actor,reconcileStatus:200,read:consentOperationRead},
          row.journey,binding,identity);
    },deadline);
  }
  try {
    for (const phase of recipe.phases ?? []) {
      if (recipe.proof.adapter && phase.name === 'stale'
        && (!dispatchFault || !hasSuiteFacts(phase))) throw Error('scenario-observation-missing');
      let mark = page.mark();
      const nextActor = phase.name === 'switch-account' ? phase.targetActor : actor;
      const signingOut = phase.name === 'logout' || (recipe.proof.adapter
        && row.scenario === 'private-language-retention' && phase.name === 'purged');
      const nextSignedIn = !signingOut && signedIn;
      if (!actorReference(nextActor) || (phase.name === 'switch-account' && nextActor === actor)) throw Error('scenario-observation-missing');
      const privateRead = recipe.proof.adapter && (!nextSignedIn || nextActor !== binding.actor_id);
      const resolvePath = path => {
        const faultResource = retry?.binding.resource_id ?? fault?.resourceId;
        if (path.includes('{{fault_resource_id}}') && !faultResource) throw Error('scenario-observation-missing');
        return path.replaceAll('{{operation_id}}',encodeURIComponent(operationId))
          .replaceAll('{{resource_id}}',encodeURIComponent(binding.resource_id ?? ''))
          .replaceAll('{{fault_operation_id}}',encodeURIComponent(fault?.operationId ?? ''))
          .replaceAll('{{fault_resource_id}}',encodeURIComponent(faultResource ?? ''));
      };
      async function setupSurface(steps = []) {
        for (const step of steps) {
          if (step.selector) {
            await waitFor(() => page.visible(step.selector,''),deadline);
            if (page.enabled) await waitFor(() => page.enabled(step.selector),deadline);
          }
          await page.step({...step,
            ...(step.path ? {path:resolvePath(step.path)} : {}),
            ...(step.value === '{{operation_id}}' ? {value:operationId} : {})});
        }
      }
      async function holdOutgoingReply() {
        const bidRead = bidPrivacy && changesIdentity(row,phase.name);
        if (!bidRead && !phase.lateResponse) return;
        if (!page.holdPrivateResponse) throw Error('private-response-not-delivered');
        const proof = recipe.proof;
        const path = resolvePath(bidRead ? proof.path : proof.reconcilePath);
        const since = page.mark();
        const identity = await recipe.identity({page,row,since:mark});
        if (identity?.signedIn !== true || identity.actorId !== binding.actor_id) {
          throw Error('scenario-observation-missing');
        }
        lateReply = await page.holdPrivateResponse(path);
        if (bidRead) await page.step(bidProbeRoute ?? {action:'reload'});
        else await setupSurface(phase.lateResponse.steps);
        await waitFor(async () => {
          const receipt = await lateReply.pending();
          return bidRead ? ownMaximumMatches(receipt,binding,identity,bidPrivacy.amount)
            : reconcileDto(receipt,{...proof,actorId:binding.actor_id},row.journey,binding,identity);
        },deadline);
        mark = since;
      }
      const identityTransition = phase.name !== 'purged' && changesIdentity(row,phase.name);
      const bidReload = identityTransition && bidPrivacy;
      if (!bidReload) await setupSurface(phase.setup);
      if (identityTransition) {
        await holdOutgoingReply();
        if (bidReload) await setupSurface(phase.setup);
        if (recipe.proof.adapter && phase.name === 'switch-account' && page.sessionCookies) {
          outgoingCookies = await page.sessionCookies();
          sessionSince = page.mark();
        }
        await lateReply?.armTransition();
      }
      if (phase.name === 'repeat' && repeat) {
        await repeat();
        mark = page.mark();
      }
      let observedRetention = false;
      if (phase.name === 'language' && phase.surfaces) {
        for (const surface of phase.surfaces) {
          await setupSurface(surface.setup);
          await waitForLocale(row.language);
          const fields = Object.keys(surface.retention);
          const before = await waitFor(async () => {
            const snapshot = await snapshotSurface(surface);
            return snapshot?.language === row.language && retainedPrivateState(snapshot,snapshot,fields) && snapshot;
          },deadline);
          await setupSurface([{action:'click',selector:surface.selector}]);
          await waitForLocale(alternateLocale);
          for (const assertion of surface.assertions ?? []) {
            await waitFor(() => page.visible(assertion.selector,assertion.text),deadline);
          }
          await waitFor(async () => {
            const after = await snapshotSurface(surface);
            return after?.language === alternateLocale && retainedPrivateState(before,after,fields);
          },deadline);
          const last = surface === phase.surfaces.at(-1);
          if (last) {
            for (const assertion of phase.assertions) {
              await waitFor(() => page.visible(assertion.selector,assertion.text),deadline);
            }
          }
          await setupSurface([{action:'click',selector:surface.restoreSelector}]);
          await waitForLocale(row.language);
          const checkpoint = {surface,before,fields};
          if (last) {
            purgeSurface = checkpoint;
          } else {
            const purge = recipe.phases.find(phase => phase.name === 'purged');
            await observePhases(page,row,{...recipe,phases:[{...purge,lateResponse:undefined}]},operationId,deadline,waitFor,
              binding,undefined,undefined,checkpoint);
            const since = page.mark();
            await setupSurface(phase.reauthenticate);
            await waitFor(async () => {
              const identity = await recipe.identity({page,row,since});
              return identity?.signedIn === true && identity.actorId === binding.actor_id;
            },deadline);
          }
        }
        observedRetention = true;
        mark = page.mark();
      }
      if (phase.name === 'purged' && purgeSurface) {
        const {surface,fields} = purgeSurface;
        retainedQueryKeys = surface.retention.query ?? [];
        retainedSelectors = fields.filter(key => key !== 'query').flatMap(key => surface.retention[key]);
      }
      const privateState = {
        activeSession:privateRead && nextSignedIn,
        outgoingCookies,
        sessionSince,
        sessionActor:nextActor,
        ...(phase.name === 'purged' && retainedSelectors.length
          ? {privateSelectors:[...new Set([...phase.privateSelectors,...retainedSelectors])]} : {}),
        ...(phase.name === 'purged'
          ? {privateQueryKeys:[...new Set([...(phase.privateQueryKeys ?? []),...retainedQueryKeys])]} : {}),
        allowLocale:!!recipe.proof.adapter && phase.name === 'purged',
        publicLocale:row.scenario === 'private-language-retention' && phase.name === 'purged' ? row.language : undefined,
      };
      const singleSurface = recipe.proof.adapter && phase.name === 'language' && !phase.surfaces;
      if (singleSurface) await waitForLocale(row.language);
      const before = singleSurface ? await waitFor(async () => {
        const snapshot = await snapshotSurface(phase);
        return snapshot?.language === row.language && retainedPrivateState(snapshot,snapshot) && snapshot;
      },deadline) : null;
      if (before) purgeSurface = {surface:phase,before,fields:retentionFields};
      let keyboardChecks = 0;
      for (const step of phase.steps) {
        if (['click','fill'].includes(step.action)) await waitFor(() => page.visible(step.selector,''), deadline);
        if (step.action==='wait-language') {
          await waitForLocale(step.language);
          continue;
        }
        if (step.action==='lookup') {
          if (privateRead) continue;
          if (typeof recipe.lookup!=='function') throw Error('lookup-capability-missing');
          const path = resolvePath(step.path);
          if (recipe.proof.adapter && phase.name === 'restart') {
            await waitFor(async () => {
              const identity = await recipe.identity({page,row,since:mark});
              return identity?.signedIn === true && identity.actorId === nextActor;
            },deadline);
          }
          await recipe.lookup({page,row,path});
          continue;
        }
        if (step.action==='fault') {
          if (typeof recipe.control!=='function') throw Error('step-capability-missing');
          if (privateState.publicLocale && step.name === 'logout') {
            if (!bidProbeRoute) await waitForLocale(row.language);
            if (bidProbeRoute) {
              await holdOutgoingReply();
              await waitForLocale(row.language);
              await lateReply.armTransition();
            } else {
              if (!purgeSurface) throw Error('scenario-observation-missing');
              const {surface,before,fields} = purgeSurface;
              const current = await snapshotSurface(surface);
              if (current?.language !== row.language || !retainedPrivateState(before,current,fields)) {
                throw Error('scenario-observation-missing');
              }
              if (!bidPrivacy) {
                await holdOutgoingReply();
                await lateReply?.armTransition();
              }
            }
          }
          if (recipe.proof.adapter && ((row.scenario==='restart' && ['restart','recover'].includes(step.name))
            || (row.scenario==='lost-response' && step.name==='recover'))) continue;
          if (dispatchFault && phase.name === row.scenario && step.name === row.scenario) {
            if (fault) throw Error('scenario-actions-missing');
            fault = await dispatchFault(step,phase);
            mark = page.mark();
          } else if (dispatchFault && phase.name === 'recover' && step.name === 'recover' && fault) {
            retry = await fault.recover(step);
            mark = page.mark();
          } else {
            const recovery = recipe.proof.adapter && phase.name === 'recover' && step.name === 'recover';
            if (recovery && row.scenario !== 'upstream-isolation') mark = page.mark();
            await recipe.control({step:{...step,path:step.path && resolvePath(step.path)},page,row,operationId});
            if (recovery && row.scenario === 'upstream-isolation') mark = page.mark();
          }
          continue;
        }
        if (recipe.proof.adapter && phase.name === 'keyboard' && step.key === 'Tab') {
          if (!page.keyboardFocus) throw Error('scenario-observation-missing');
          for (let tab = 0; tab < 30; tab++) {
            await page.step(step);
            if (await page.keyboardFocus(phase,'trigger')) {
              keyboardChecks++;
              break;
            }
          }
          if (!keyboardChecks) throw Error('scenario-observation-missing');
          continue;
        }
        await page.step(step.action === 'fill' && step.value === '{{operation_id}}' ? {...step,value:operationId} : {...step,
          ...(step.path ? {path:step.path.replaceAll('{{operation_id}}',encodeURIComponent(operationId)).replaceAll('{{resource_id}}',encodeURIComponent(binding.resource_id ?? ''))}: {})});
        if (recipe.proof.adapter && phase.name === 'keyboard' && step.action === 'key') {
          if (!page.keyboardFocus) throw Error('scenario-observation-missing');
          await waitFor(() => page.keyboardFocus(phase,keyboardStages[step.key]),deadline);
          keyboardChecks++;
        }
      }
      if (singleSurface) {
        await waitForLocale(alternateLocale);
        await waitFor(async () => {
          const after = await snapshotSurface(phase);
          return after?.language === alternateLocale && retainedPrivateState(before,after);
        },deadline);
        observedRetention = true;
      }
      if (dispatchFault && (!fault || (phase.name === 'recover' && !retry)
        || resolvePath(phase.path) === resolvePath(recipe.proof.reconcilePath))) throw Error('scenario-observation-missing');
      if (!observedRetention || singleSurface) for (const assertion of phase.assertions) await waitFor(() => page.visible(assertion.selector,assertion.text), deadline);
      if (phase.name === 'offline') {
        if (phase.fields?.offline?.source==='browser') observedOffline = await page.fact('offline',phase,before);
        offlinePhase = phase;
        continue;
      }
      let privateDenial, original, alternateSince;
      if (privateRead) {
        await waitFor(async () => {
          const identity = await recipe.identity({page,row,since:mark});
          return identity?.signedIn === nextSignedIn && (!nextSignedIn || identity.actorId === nextActor);
        },deadline);
        if (lateReply) {
          const purge = phase.name === 'purged' ? phase : recipe.phases.find(phase => phase.name === 'purged');
          const purgeState = {...purge,...privateState,allowLocale:true,
            privateQueryKeys:privateState.privateQueryKeys ?? purge?.privateQueryKeys};
          if (!page.inspect) throw Error('scenario-observation-missing');
          await waitFor(() => page.inspect('purged',purgeState),deadline);
          await lateReply.deliver();
          await waitFor(async () => await lateReply.cancelled() || await lateReply.delivered(),deadline);
          await lateReply.close();
          lateReply = undefined;
          if (!await page.inspect('purged',purgeState)) throw Error('private-state-repopulated');
        }
        if (typeof recipe.lookup !== 'function') throw Error('lookup-capability-missing');
        mark = page.mark();
        original = resolvePath(privatePath);
        await recipe.lookup({page,row,path:original});
        privateDenial = await waitFor(async () => {
          const denial = await page.receipt(original,mark,['GET'],true);
          if (!(denial?.sequence > mark) || denial.method !== 'GET' || denial.cached
            || !(nextSignedIn ? [403,404] : [401,403,404]).includes(denial.status)) return false;
          if (!publicDenial(denial,row.journey,binding)) throw Error('scenario-observation-missing');
          return denial;
        },deadline);
        if (bidProbeRoute) return;
        if (nextSignedIn && consentPrivacy) {
          await verifyConsentList(page,row,recipe,binding,nextActor,deadline,waitFor);
        }
        const alternate = resolvePath(phase.path);
        if (alternate !== original) {
          alternateSince = page.mark();
          await recipe.lookup({page,row,path:alternate});
        }
      }
      const recoveryPath = recipe.proof.adapter && !fault && typedReconciliation.has(phase.name)
        ? resolvePath(recipe.proof.reconcilePath) : null;
      const recoveryProof = recoveryPath && {...recipe.proof,actorId:binding.actor_id,
        reconcileStatus:row.journey === 'track' ? 200 : recipe.proof.reconcileStatus ?? 200};
      const alternateRecovery = recoveryPath && recoveryPath !== resolvePath(phase.path);
      if (alternateRecovery) {
        if (typeof recipe.lookup !== 'function') throw Error('lookup-capability-missing');
        const since = page.mark();
        await recipe.lookup({page,row,path:recoveryPath});
        await waitFor(async () => {
          const receipt = await page.receipt(recoveryPath,since,['GET'],true);
          const identity = await recipe.identity({page,row,since});
          return receipt?.sequence > since && receipt.status >= 200 && receipt.status < 300
            && reconcileDto(receipt,recoveryProof,row.journey,binding,identity);
        },deadline);
      }
      const observations = offlinePhase ? [offlinePhase, phase] : [phase];
      let offlineSequence;
      for (const observation of observations) await waitFor(async () => {
        const path = resolvePath(observation.path);
        const originalDenial = privateRead && path === original;
        const deferredOffline = observation === offlinePhase;
        const pairedReads = offlinePhase && (recipe.proof.adapter || resolvePath(offlinePhase.path) === resolvePath(phase.path));
        const since = pairedReads && !deferredOffline ? offlineSequence : alternateSince ?? mark;
        const receipt = originalDenial ? privateDenial : await page.receipt(path,since,['GET'],
          !!recipe.proof.adapter || !!pairedReads, {earliest:deferredOffline});
        if (pairedReads && !(receipt?.sequence > since)) return false;
        const trackingRead = row.journey === 'track' && typedReconciliation.has(observation.name);
        const expectedFacts = row.journey === 'track' && observation.name === 'stale'
          ? {...facts.stale,state:'unavailable'}
          : observation.name === 'timeout' && fault
            ? {...facts.timeout,state:fault.timeoutState}
            : trackingRead ? {...facts[observation.name],mutation_count:0} : facts[observation.name];
        if (recipe.proof.adapter) {
          const identity = await recipe.identity({page,row,since:mark});
          if (!identity || identity.signedIn!==nextSignedIn || (nextSignedIn && identity.actorId!==nextActor)
            || !receipt || receipt.cached || receipt.method!=='GET'
            || receipt.status!==observation.status) return false;
          if (privateRead && !originalDenial) {
            if (!(receipt.sequence > since)) return false;
            if (!publicPhaseResponse(receipt,row.journey,binding,expectedFacts)) throw Error('scenario-observation-missing');
          }
          const shape = recipe.proof.read;
          const baseLookup = observation.path === recipe.proof.reconcilePath;
          const observedOperation = fault?.operationId ?? operationId;
          const observedResource = fault ? retry?.binding.resource_id ?? fault.resourceId : binding.resource_id;
          const details = fault ? {guard:binding,faultReceipt:fault.receipt,retryReceipt:retry?.receipt,
            commandPath:fault.path,commandResourceId:fault.resourceId} : {};
          if ((fault || observation.name === 'restart') && !(receipt.sequence > mark)) return false;
          if (fault && row.journey === 'pay' && observation.name === 'timeout'
            && await recipe.observe?.({page,row,phase:observation,key:'mutation_count',receipt,
              operationId:observedOperation,since:mark,...details}) !== 0) return false;
          if (recoveryPath && !alternateRecovery && !deferredOffline && (!(receipt.sequence > since)
            || receipt.status < 200 || receipt.status >= 300 || !reconcileDto(receipt,recoveryProof,row.journey,binding,identity))) return false;
          if (trackingRead && !(receipt.sequence > since)) return false;
          if (trackingRead && !recoveryPath && (receipt.status !== 200
            || (!fault && !reconcileDto(receipt,{...recipe.proof,actorId:binding.actor_id,reconcileStatus:200},
              row.journey,binding,identity)))) return false;

          if (observation.name === 'recover' && fault) {
            if (receipt.status < 200 || receipt.status >= 300) return false;
            const proof = {...recipe.proof,resourceId:observedResource,reconcileStatus:observation.status};
            if (fault.recoveryRead) proof.read = fault.recoveryRead;
            else if (fault.recoveryPath && row.journey === 'consent') proof.read = consentOperationRead;
            if (!retry || (fault.recoveryPath && path !== resolvePath(fault.recoveryPath))
              || !reconcileDto(receipt,proof,row.journey,retry.binding,identity)) return false;
          }
          const typed = baseLookup && decode(receipt,shape,binding.resource_id);
          if (typed && nextSignedIn && nextActor === binding.actor_id) {
            if (!reconcileDto(receipt,{...recipe.proof,actorId:binding.actor_id,reconcileStatus:observation.status},
              row.journey,binding,identity)) return false;
          } else if (!originalDenial) {
            if (nextSignedIn && nextActor === binding.actor_id && observation.path === recipe.proof.reconcilePath
              && receipt.status >= 200 && receipt.status < 300 && !typed) return false;
            if (typeof recipe.observe !== 'function') return false;
            const measured = await recipe.observe({page,row,phase:observation,key:'binding',receipt,operationId:observedOperation,since:alternateSince ?? mark,...details});
            if (!Number.isSafeInteger(receipt.sequence) || measured?.request_sequence !== receipt.sequence
              || measured.operation_id !== observedOperation || measured.resource_id !== observedResource
              || measured.actor_id !== nextActor
              || (!fault && !privateRead && String(measured.revision) !== binding.provider_revision)) return false;
          }
          for (const [key,path] of Object.entries(originalDenial ? {} : observation.binding ?? {})) {
            const expected = {operation:observedOperation,actor:nextActor,revision:binding.provider_revision,resource:observedResource}[key];
            if (expected===undefined || String(field(receipt.body,path))!==String(expected)) return false;
          }
          for (const [key,value] of Object.entries(expectedFacts)) {
            const source = observation.fields[key];
            let actual;
            if (typeof source==='string') actual=field(receipt.body,source);
            else if (source?.source==='browser' && key==='account_changed') actual=identity.actorId!==actor;
            else if (source?.source==='browser' && key==='signed_in') actual=identity.signedIn;
            else if (source?.source==='browser' && observedRetention && ['language_changed','retained_private_values'].includes(key)) actual=true;
            else if (source?.source==='browser' && key==='keyboard_completed') actual=keyboardChecks === 3;
            else if (source?.source==='browser' && key==='offline') actual=observedOffline;
            else if (source?.source==='browser' && typeof page.fact==='function') actual=await page.fact(key,{...observation,...privateState},before);
            else if (source?.source==='suite' && typeof recipe.observe==='function') actual=await recipe.observe({page,row,phase:observation,key,receipt,operationId:observedOperation,since:alternateSince ?? mark,...details});
            else return false;
            if (actual!==value) return false;
          }
          if (deferredOffline) offlineSequence = receipt.sequence;
          return true;
        }
        if (!receipt || receipt.cached || receipt.method !== 'GET' || receipt.status !== observation.status
          || field(receipt.body,recipe.proof.operation) !== operationId
          || field(receipt.body,recipe.proof.journey) !== row.journey
          || field(receipt.body,recipe.proof.actor) !== nextActor
          || String(field(receipt.body,recipe.proof.revision) ?? '') !== binding.provider_revision
          || field(receipt.body,recipe.proof.signedIn) !== nextSignedIn) return false;
        const matched = Object.entries(expectedFacts).every(([key,value]) => field(receipt.body,observation.fields[key]) === value);
        if (matched && deferredOffline) offlineSequence = receipt.sequence;
        return matched;
      }, deadline);
      actor = nextActor; signedIn = nextSignedIn;
      offlinePhase = undefined;
      if (['keyboard','motion','zoom','purged','speed'].includes(phase.name)) {
        if (typeof page.inspect !== 'function') throw Error('scenario-observation-missing');
        await waitFor(() => page.inspect(phase.name,{...phase,...privateState}),deadline);
      }
      if (bidPrivacy && privateState.publicLocale && !bidProbeRoute && !mountedSurface) {
        // Mounting the bid view would clear the retained inputs. Exercise their
        // logout first, then use the same actor for the late maximum read.
        const identityStep = recipe.steps.findIndex(step => step.action === 'wait-identity');
        const bidRoute = recipe.steps.slice(identityStep + 1).find(step => step.action === 'navigate');
        if (identityStep < 0 || !bidRoute) throw Error('scenario-actions-missing');
        const since = page.mark();
        await setupSurface(recipe.steps.slice(0,identityStep));
        await waitFor(async () => {
          const identity = await recipe.identity({page,row,since});
          return identity?.signedIn === true && identity.actorId === binding.actor_id;
        },deadline);
        const probe = {...phase,
          privateSelectors:[...phase.privateSelectors,'.proxy-panel input[inputmode=decimal]','.proxy-panel [aria-live=polite] bdi'],
          steps:phase.steps.slice(phase.steps.findIndex(step => step.action === 'fault'))};
        await observePhases(page,row,{...recipe,phases:[probe]},operationId,deadline,waitFor,
          binding,undefined,undefined,undefined,bidRoute);
      }
    }
  } finally {
    await lateReply?.close();
  }
}
