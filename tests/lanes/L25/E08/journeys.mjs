import {createPaths, createRecoveryPaths, creationRecoveryPath, checkoutPath, paymentMethodPath, withdrawalResource} from './adapters.mjs';
import {scenarioFacts, scenarioRules} from './scenarios.mjs';

const root = '/api/web/v1';
const click = selector => ({action:'click',selector});
const fill = (selector,value) => ({action:'fill',selector,value});
const upload = (selector,file) => ({action:'upload',selector,files:[file]});
const navigate = path => ({action:'navigate',path});
const control = name => ({action:'fault',name});
const submit = 'button[type=submit]';
const resource = '{{resource_id}}';
const agree = '.bt-check-control:has(input[name=decision][value=agree])';
export const selectDispute = r => [
  fill('#dispute-subject',r.subjectId),
  ...(r.organizationId ? [fill('#dispute-organization',r.organizationId)] : []),
  click('form:has(#dispute-subject) '+submit),
];
function required(value) {
  if (typeof value !== 'string' || !value.length) throw Error('live-resource-missing');
  return value;
}
function journey(name,r) {
  const id = key => encodeURIComponent(required(r[key]));
  switch (name) {
    case 'bid': {
      const path = root+'/auction/v2/auctions/'+id('auctionId')+'/maximum';
      const button = '.proxy-actions '+submit;
      return [path,path+'/operations/{{operation_id}}',[fill('.proxy-panel input[inputmode=decimal]',r.amount),click(button),click('.proxy-panel form:has(.proxy-quote) '+submit)]];
    }
    case 'sell': {
      const organization = new URL(r.route,'http://127.0.0.1:3000').searchParams.get('organization_id');
      const scope = organization ? '?organization_id='+encodeURIComponent(organization) : '';
      return [createPaths.sell+scope,createPaths.sell+'/'+resource+scope,[click(required(r.createSelector))]];
    }
    case 'customize': {
      const path = root+'/catalog/v1/request-drafts';
      const detail = r.draftId == null ? null : path+'/'+id('draftId');
      return [detail ?? path,detail ?? path+'/'+resource,[fill('[name=notes]',r.notes),click('.request-form '+submit)]];
    }
    case 'service': {
      const path = root+'/service-operations/v1/appointments';
      return [path+'/commands',path+'/'+resource+'?organization_id='+id('organizationId'),
        [fill('input[type=date]',r.date),fill('form:has(input[type=date]) input[type=text]',r.time),click('form:has(input[type=date]) '+submit)]];
    }
    case 'consent': {
      const path = root+'/eligibility/v1/consents';
      return [path,path+'?page=0',[click(agree),upload('#consent-evidence',r.file),click('form.consent-stack '+submit)]];
    }
    case 'pay': return [root+'/orders/v1/payment-attempts/'+(r.attemptId?id('attemptId'):'{{attempt_id}}')+'/simulate',
      checkoutPath(required(r.orderId)),[...(!r.attemptId ? [
        {action:'accept-quote',selector:'.checkout-slot span:has(> input[type=checkbox]:not(:checked):enabled)',
          startSelector:required(r.startSelector)},
        click(r.startSelector),
      ] : []),click('.checkout-actions button:first-child')]];
    case 'track': {
      const path = root+'/communications/v1/order-timeline/'+id('orderId')+(r.organizationId?'?organization_id='+id('organizationId'):'');
      return [path,path,[{action:'lookup',path}]];
    }
    case 'dispute': {
      const path = root+'/trust/v1/disputes';
      return [path+'/commands',path+'/'+id('subjectId')+(r.organizationId?'?organization_id='+id('organizationId'):''),
        [...selectDispute(r),fill('#dispute-reason',r.reason),upload('#dispute-file',r.file),click('form:has(#dispute-file) '+submit)]];
    }
  }
}

const browserFacts = new Set(['response_lost','signed_in','account_changed','offline','private_state_count','keyboard_completed','reduced_motion','zoom','language_changed','retained_private_values']);
function phaseSteps(name,ui) {
  switch (name) {
    case 'keyboard': return ['Tab','Enter','Escape'].map(key => ({action:'key',key}));
    case 'motion': return [{action:'media',reducedMotion:true}];
    case 'zoom': return [{action:'zoom',value:2}];
    case 'offline': return [{action:'offline',enabled:true},control('offline')];
    case 'reconnect': return [{action:'offline',enabled:false},control('reconnect')];
    case 'lost-response': case 'repeat': return [];
    case 'restart': return [{action:'reload'}];
    case 'logout': case 'switch-account': case 'language': case 'paginate':
      return [click(required(ui.selector)),...(name==='switch-account'?[control(name)]:[])];
    default: return [control(name)];
  }
}
export function liveRecipe(row,context,r) {
  if (!r) throw Error('scenario-capability-missing');
  const actor = context.actors?.[r.actor];
  if (!actor) throw Error('identity-binding-missing');
  const [path,reconcilePath,action] = journey(row.journey,r);
  const recoveryRoute = r.recoveryRoute ?? (row.journey === 'sell'
    ? '/seller/listings/'+resource+path.slice(createPaths.sell.length) : undefined);
  const localized = {...context.ui?.[row.language],...r.ui?.[row.language]};
  const steps = [navigate('/'+row.language+'/account'),fill('[name=email]',actor.email),
    fill('[name=password]',actor.password),click('.account-form '+submit),{action:'wait-identity'},
    navigate('/'+row.language+required(r.route)),...action];
  const lookup = {action:'lookup',path:reconcilePath};
  const phases = scenarioRules[row.scenario].map(name=>{
    const ui = localized?.[name] ?? {};
    const actions = name === 'language' && ui.surfaces ? [] : phaseSteps(name,ui);
    if (name === 'restart' && row.journey === 'dispute') actions.push(...selectDispute(r));
    const faultPath = localized.timeout?.commandPath ?? path;
    const recoveringTimeout = row.scenario === 'timeout' && name === 'recover';
    const recoveryPath = creationRecoveryPath(row.journey,faultPath)
      ?? (row.journey === 'consent' && withdrawalResource(faultPath,'POST') ? createRecoveryPaths.consent : undefined);
    const defaultPath = (recoveringTimeout && recoveryPath) || reconcilePath;
    const phasePath = ui.path ?? defaultPath;
    const restartPath = name === 'restart' && (row.journey === 'sell' || (row.journey === 'customize' && !r.draftId))
      ? ui.restartPath ?? path : ui.restartPath;
    const other = row.language === 'ar' ? 'en' : 'ar';
    if (name==='purged' && row.scenario==='private-language-retention' && !localized.language?.surfaces) {
      const reverse = localized.language?.restoreSelector ?? r.ui?.[other]?.language?.selector ?? context.ui?.[other]?.language?.selector;
      actions.splice(0,actions.length,click(required(reverse)),{action:'wait-language',language:row.language},control('logout'));
    }
    if (name==='purged' && row.scenario==='private-language-retention' && localized.language?.surfaces) {
      actions.splice(0,actions.length,control('logout'));
    }
    if (name==='reconnect') {
      actions.push({...lookup,path:localized.offline?.path ?? reconcilePath});
    }
    if (name!=='offline') actions.push({...lookup,path:phasePath});
    const surfaces = name === 'language' && ui.surfaces?.map(surface => {
      const file = surface.retention?.file;
      return {
        ...surface,
        selector:surface.selector ?? ui.selector,
        restoreSelector:surface.restoreSelector ?? ui.restoreSelector
          ?? r.ui?.[other]?.language?.selector ?? context.ui?.[other]?.language?.selector,
        setup:[navigate('/'+row.language+required(surface.route)),...(surface.populate ?? []),
          ...(file ? [upload(file,required(surface.file ?? r.file))] : [])],
      };
    });
    const fileSelector = name === 'language' && !surfaces ? required(ui.retention?.file) : null;
    const setup = [
      ...(ui.setup ?? []),
      ...(fileSelector ? [
        ...(ui.privateRoute ? [navigate('/'+row.language+ui.privateRoute)] : []),
        ...(row.journey === 'consent' && fileSelector === '#consent-evidence' ? [click(agree)] : []),
        ...(ui.populate ?? []),
        upload(fileSelector,r.file),
      ] : []),
    ];
    const accessChanged = ['logout','switch-account','purged'].includes(name);
    const denialStatus = row.scenario !== 'cross-account' ? 401
      : ['consent','customize'].includes(row.journey) && phasePath === reconcilePath ? 404 : 403;
    const commandPath = ui.commandPath ?? (row.journey === 'pay' && name === 'stale' ? paymentMethodPath(reconcilePath) : undefined);
    return {...ui,name,restartPath,setup,...(commandPath ? {commandPath} : {}),...(surfaces ? {surfaces,reauthenticate:steps.slice(0,4)} : {}),steps:actions,path:phasePath,status:ui.status ?? (accessChanged ? denialStatus : 200),
      fields:Object.fromEntries(Object.keys(scenarioFacts[name]).map(key=>[key,{source:name === 'lost-response' && key === 'state' ? 'lookup' : browserFacts.has(key) ? 'browser' : 'suite'}]))};
  });
  return {steps,assertions:localized?.positive?.assertions,reconcile:[lookup],phases,
    ...(recoveryRoute === undefined ? {} : {recoveryPath:'/'+row.language+recoveryRoute}),
    proof:{path,reconcilePath,actorId:actor.id,status:r.status ?? (row.journey==='sell'?201:200),reconcileStatus:200,
      ...(row.journey==='pay'?{write:{expected:{'attempt.order_id':r.orderId}},read:{expected:{order_id:r.orderId}}}:{}),
      ...((row.journey === 'sell' || (row.journey === 'customize' && !r.draftId)) ? {restartCollection:'items'} : {}),
      resourceId:({track:r.orderId,bid:r.auctionId,pay:r.attemptId,dispute:r.subjectId,customize:r.draftId ?? undefined})[row.journey]}};
}
