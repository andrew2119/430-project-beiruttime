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
const facts = {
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
const actorReference = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value)
  && !/(fixture|synthetic|seeded)/i.test(value);
const localPath = value => typeof value === 'string' && value.startsWith('/') && !value.startsWith('//');
export function validatePhases(recipe, row) {
  const names = scenarioRules[row.scenario];
  if (!names) throw Error('scenario-binding-differs');
  if (!names.length) {
    if (recipe.phases?.length) throw Error('scenario-actions-missing');
    return;
  }
  if (!Array.isArray(recipe.phases) || recipe.phases.length !== names.length) throw Error('scenario-actions-missing');
  for (const [index, name] of names.entries()) {
    const phase = recipe.phases[index];
    if (phase.name !== name || !Array.isArray(phase.steps) || !phase.steps.length
      || !phase.steps.every(step => ['navigate','click','fill','key','offline','reload','media','zoom'].includes(step.action)
        && (!['click','fill'].includes(step.action) || typeof step.selector === 'string')
        && (step.action !== 'fill' || typeof step.value === 'string')
        && (step.action !== 'navigate' || localPath(step.path)))
      || !phase.assertions?.length || phase.assertions.some(a => !a.selector || !a.text)) throw Error('scenario-actions-missing');
    if (!localPath(phase.path) || !Number.isInteger(phase.status)
      || !phase.fields || Object.keys(facts[name]).some(key => !phase.fields[key])) throw Error('scenario-observation-missing');
    if ((name === 'switch-account' && !actorReference(phase.targetActor))
      || (name === 'keyboard' && typeof phase.focusSelector !== 'string')
      || (name === 'purged' && (!phase.privateSelectors?.length || !phase.storageKeys?.length))
      || (name === 'speed' && (!(phase.maxFirstFrameMs > 0) || !(phase.maxBytes > 0)))) throw Error('scenario-observation-missing');
    const has = (action, key, value) => phase.steps.some(s => s.action === action && (!key || s[key] === value));
    if ((name === 'offline' && !has('offline','enabled',true))
      || (name === 'reconnect' && !has('offline','enabled',false))
      || (name === 'restart' && !has('reload'))
      || (name === 'keyboard' && !has('key','key','Tab'))
      || (name === 'motion' && !has('media','reducedMotion',true))
      || (name === 'zoom' && !has('zoom','value',2))
      || (['repeat','logout','switch-account','language','paginate'].includes(name) && !has('click'))) throw Error('scenario-actions-missing');
  }
}
const field = (body, path) => path?.split('.').reduce((v,k) => v?.[k], body);
export async function observePhases(page, row, recipe, operationId, deadline, waitFor, binding) {
  if (!binding || !actorReference(binding.actor_id) || !binding.provider_revision) throw Error('scenario-observation-missing');
  let offlinePhase, actor = binding.actor_id, signedIn = true;
  for (const phase of recipe.phases ?? []) {
    const mark = page.mark();
    for (const step of phase.steps) {
      if (['click','fill'].includes(step.action)) await waitFor(() => page.visible(step.selector,''), deadline);
      await page.step(step.action === 'fill' && step.value === '{{operation_id}}' ? {...step,value:operationId} : step);
    }
    for (const assertion of phase.assertions) await waitFor(() => page.visible(assertion.selector,assertion.text), deadline);
    if (phase.name === 'offline') {
      offlinePhase = phase;
      continue;
    }
    const nextActor = phase.name === 'switch-account' ? phase.targetActor : actor;
    const nextSignedIn = phase.name === 'logout' ? false : signedIn;
    if (!actorReference(nextActor) || (phase.name === 'switch-account' && nextActor === actor)) throw Error('scenario-observation-missing');
    const observations = offlinePhase ? [offlinePhase, phase] : [phase];
    for (const observation of observations) await waitFor(async () => {
      const receipt = await page.receipt(observation.path,mark);
      if (!receipt || receipt.cached || receipt.method !== 'GET' || receipt.status !== observation.status
        || field(receipt.body,recipe.proof.operation) !== operationId
        || field(receipt.body,recipe.proof.journey) !== row.journey
        || field(receipt.body,recipe.proof.actor) !== nextActor
        || String(field(receipt.body,recipe.proof.revision) ?? '') !== binding.provider_revision
        || field(receipt.body,recipe.proof.signedIn) !== nextSignedIn) return false;
      return Object.entries(facts[observation.name]).every(([key,value]) => field(receipt.body,observation.fields[key]) === value);
    }, deadline);
    actor = nextActor; signedIn = nextSignedIn;
    offlinePhase = undefined;
    if (['keyboard','motion','zoom','purged','speed'].includes(phase.name)) {
      if (typeof page.inspect !== 'function') throw Error('scenario-observation-missing');
      await waitFor(() => page.inspect(phase.name,phase),deadline);
    }
  }
}
