import {isDeepStrictEqual} from 'node:util';
import maximumOperationSchema from '../../../../packages/contracts-auction/proxy/operation.v2.schema.json' with {type:'json'};
import {isTimeline} from '../../../../packages/contracts-comms/order-timeline/index.ts';

export const consentListPath = '/api/web/v1/eligibility/v1/consents';
export const consentOperationPath = consentListPath + '/operations/{{operation_id}}';
export const createPaths = {
  sell:'/api/web/v1/catalog/v1/seller/listings',
  customize:'/api/web/v1/catalog/v1/request-drafts',
  consent:consentListPath,
};
export const createRecoveryPaths = {
  sell:createPaths.sell + '/{{fault_resource_id}}',
  customize:createPaths.customize + '/{{fault_resource_id}}',
  consent:consentListPath + '/operations/{{fault_operation_id}}',
};

export function creationRecoveryPath(journey, commandPath) {
  const queryAt = commandPath.indexOf('?');
  const pathname = queryAt === -1 ? commandPath : commandPath.slice(0, queryAt);
  if (pathname !== createPaths[journey]) return undefined;
  if (queryAt === -1) return createRecoveryPaths[journey];
  if (journey === 'sell') return createRecoveryPaths.sell + commandPath.slice(queryAt);
}

export const checkoutPath = orderId => '/api/web/v1/orders/v1/orders/' + encodeURIComponent(orderId) + '/checkout';

export function paymentMethodPath(checkout) {
  return paymentOrderId(checkout,'checkout') ? checkout.replace(/checkout$/,'payment-method') : undefined;
}

export function paymentOrderId(path, endpoint) {
  const match = /^\/api\/web\/v1\/orders\/v1\/orders\/((?:[a-zA-Z0-9._-]|%3A)+)\/(checkout|payment-method)$/.exec(path);
  if (!match || match[2] !== endpoint) return undefined;
  const id = decodeURIComponent(match[1]);
  return validReference(id) && encodeURIComponent(id) === match[1] ? id : undefined;
}

export function paymentMethodCommand({requestBody}, methodDeadlines) {
  const {expected_revision,route} = requestBody ?? {};
  return Number.isSafeInteger(expected_revision) && expected_revision >= 1
    && typeof route === 'string' && methodDeadlines != null
    && Object.hasOwn(methodDeadlines,route);
}

export function paymentRecovery(guardPath, recoveryPath, commandPath) {
  const checkout = /^\/api\/web\/v1\/orders\/v1\/orders\/((?:[a-zA-Z0-9._-]|%3A)+)\/checkout$/;
  const attempt = /^\/api\/web\/v1\/orders\/v1\/payment-attempts\/((?:[a-zA-Z0-9._-]|%3A)+)\/simulate$/;
  const matchId = (pattern, path) => {
    const segment = pattern.exec(path)?.[1];
    if (!segment) return undefined;
    const id = decodeURIComponent(segment);
    return validReference(id) && encodeURIComponent(id) === segment ? id : undefined;
  };
  const guardOrder = matchId(checkout,guardPath);
  const orderId = matchId(checkout,recoveryPath);
  const attemptId = matchId(attempt,commandPath);
  if (!guardOrder || !orderId || orderId === guardOrder || !attemptId) return null;
  return {orderId,attemptId};
}

export function withdrawalResource(path, method) {
  if (method !== 'POST' || !path.startsWith(consentListPath + '/')) return null;
  const match = /^([a-zA-Z0-9._:-]+)\/withdraw$/.exec(path.slice(consentListPath.length + 1));
  return match?.[1] ?? null;
}

export function sameGuardState(journey, before, after) {
  const timestamp = {track:'as_of',pay:'server_time'}[journey];
  if (!timestamp) return isDeepStrictEqual(before,after);
  const {[timestamp]: beforeObservedAt, ...beforeState} = before;
  const {[timestamp]: afterObservedAt, ...afterState} = after;
  return isDeepStrictEqual(beforeState,afterState);
}

function shape(resource, revision, expected, extra = {}) {
  return {resource, revision, expected, ...extra};
}
const operation = {operation:'operation_id', actor:'actor_id'};
const disputeContract = {schema_version:'disputes.v1',currency:'USD'};
const disputeOperation = {...operation,organization:'organization_id'};

export function matchesDisputeOrganization(value, organization) {
  return (organization === null || validReference(organization)) && value.organization === organization;
}

export function disputeEvidenceReferences(evidence, {allowEmpty = false} = {}) {
  if (!Array.isArray(evidence) || (!allowEmpty && !evidence.length) || evidence.length > 5) return null;
  const references = evidence.map(item => item?.reference);
  if (!references.every(reference => typeof reference === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(reference))
    || new Set(references).size !== references.length) return null;
  return references.sort();
}

const evidenceMediaTypes = ['image/jpeg','image/png','application/pdf'];

export function disputeEvidenceMetadata(evidence, options) {
  const references = disputeEvidenceReferences(evidence,options);
  if (!references || !evidence.every(item => Object.keys(item).length === 4
    && typeof item.sha256 === 'string' && /^[a-f0-9]{64}$/.test(item.sha256)
    && Number.isSafeInteger(item.size) && item.size >= 1 && item.size <= 5_000_000
    && evidenceMediaTypes.includes(item.media_type))) return null;
  const byReference = new Map(evidence.map(item => [item.reference,item]));
  return references.map(reference => byReference.get(reference));
}

export function disputeUploadPath(request) {
  const {subject_id, organization_id} = request.requestBody ?? {};
  if (!validReference(subject_id) || !(organization_id === null || validReference(organization_id))) return null;
  return '/api/web/v1/trust/v1/disputes/evidence/' + encodeURIComponent(subject_id)
    + (organization_id === null ? '' : '?organization_id=' + encodeURIComponent(organization_id));
}

export function matchesDisputeUpload(upload, command) {
  const media = upload?.requestHeaders?.['content-type'];
  const key = operationKey(command);
  const evidence = upload?.body;
  return upload?.method === 'POST' && upload.status === 200 && !upload.cached && !upload.redirected
    && validReference(key) && upload.requestHeaders?.['idempotency-key'] === key
    && /^[a-f0-9]{64}$/.test(upload.requestHeaders?.['x-content-sha256'] ?? '')
    && evidence?.media_type === media && !!disputeEvidenceMetadata([evidence])
    && isDeepStrictEqual(command.requestBody?.evidence,[evidence]);
}

const listing = shape('id','revision',{status:'draft'},{listing:true});
const requestDraft = {status:'draft',approved:false,payment_authority:false};
const draftOptionKeys = ['color','material','movement','dial','sophistication'];

function draftContent(record, submitted = false) {
  if (!record) return null;
  const {kind, watch_context = submitted ? 'undecided' : undefined, watch_reference = submitted ? '' : undefined,
    scope_intent = submitted ? '' : undefined, notes = submitted ? '' : undefined,
    options = submitted ? {} : undefined, brand_id = submitted ? null : undefined,
    configuration_id = null, configuration_revision = null} = record;
  if (!['customization','service'].includes(kind) || !['owned_watch','seller_base','undecided'].includes(watch_context)
    || ![[watch_reference,300],[scope_intent,1000],[notes,4000]].every(([value,max]) => boundedText(value,0,max))
    || !options || typeof options !== 'object' || Array.isArray(options)
    || !Object.entries(options).every(([key,value]) => draftOptionKeys.includes(key) && boundedText(value,0))
    || !(brand_id === null || isUuid(brand_id))
    || !(configuration_id === null ? configuration_revision === null : isUuid(configuration_id)
      && Number.isInteger(configuration_revision) && configuration_revision >= 1 && configuration_revision <= 2147483647)) return null;
  return {kind,watch_context,watch_reference,scope_intent,notes,options:{...options},
    brand_id:brand_id?.toLowerCase() ?? null,configuration_id:configuration_id?.toLowerCase() ?? null,configuration_revision};
}

export function matchesDraftCommand(value, receipt) {
  const submitted = draftContent(receipt.requestBody,true);
  if (!submitted || !value.draftContent) return false;
  if (submitted.configuration_id === null) return isDeepStrictEqual(value.draftContent,submitted);
  // The source configuration may supply the brand and fill in omitted or empty selections.
  const {brand_id,options,...saved} = value.draftContent;
  const {brand_id:requestedBrand,options:requestedOptions,...requested} = submitted;
  return brand_id !== null && (requestedBrand === null || brand_id === requestedBrand)
    && Object.entries(requestedOptions).every(([key,option]) =>
      Object.hasOwn(options,key) && (option === '' || options[key] === option))
    && isDeepStrictEqual(saved,requested);
}
const visit = shape('appointment_id','revision',{
  state:'requested',custody_received:false,work_authorized:false,physical_release_allowed:false,
},
  {...operation,organization:'organization_id',appointment:true});

function appointmentDetails(record) {
  const {subject_id,watch_id,purpose,civil_time,duration_minutes} = record ?? {};
  if (![subject_id,watch_id].every(validReference)
    || !['intake','assessment','fit','collection'].includes(purpose)) return null;
  return typeof civil_time === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(civil_time)
    && Number.isInteger(duration_minutes) && duration_minutes >= 15 && duration_minutes <= 120
    ? {subject_id,watch_id,purpose,civil_time,duration_minutes} : null;
}

export function appointmentCommand({requestBody} = {}) {
  const {appointment_id,organization_id,selected_instant = null} = requestBody ?? {};
  const details = appointmentDetails(requestBody);
  return validReference(appointment_id) && validReference(organization_id) && details
    && (selected_instant === null || isUtcInstant(selected_instant))
    ? {appointment_id,organization_id,details,selected_instant} : null;
}

export function matchesAppointment(value, command) {
  return !!command && value.resource === command.appointment_id && value.organization === command.organization_id
    && !!value.appointment
    && Object.entries(command.details).every(([key,expected]) => value.appointment[key] === expected)
    && (command.selected_instant === null || Date.parse(command.selected_instant) === value.appointment.instant);
}
const timeline = shape('order_id','revision',{schema_version:'order-timeline.v1',currency:'USD'},
  {operation:'operation_id',validate:isTimeline,timelineState:true});
function validConfirmedAttempt(attempt) {
  return [attempt.id,attempt.order_id,attempt.buyer_id,attempt.quote_id,attempt.reference].every(validReference)
    && Number.isSafeInteger(attempt.quote_revision) && attempt.quote_revision >= 1
    && Number.isSafeInteger(attempt.total_minor) && attempt.total_minor >= 1
    && attempt.total_minor <= 9_000_000_000_000_000 && attempt.currency === 'USD'
    && validReference(attempt.route) && attempt.simulated === true;
}

function matchesCheckout({order,quote,method_deadlines,financial_readiness:funds}, attempt) {
  return order?.state === 'paid_held' && order.id === attempt.order_id
    && order.buyer_id === attempt.buyer_id && order.currency === attempt.currency
    && order.total_minor === attempt.total_minor && order.quote_id === attempt.quote_id
    && Number.isSafeInteger(order.revision) && order.revision >= 1
    && funds?.schema_version === 3 && funds.order_id === order.id && funds.state === 'paid_held'
    && Number.isSafeInteger(funds.revision) && funds.revision >= order.revision
    && funds.currency === attempt.currency && funds.held_minor === attempt.total_minor
    && funds.reserved_minor === 0 && funds.movement_status === 'none'
    && funds.simulated === true && funds.payment_authority === false
    && quote?.id === attempt.quote_id && quote.owner_id === attempt.buyer_id && quote.revision === attempt.quote_revision
    && quote.currency === attempt.currency && quote.payable_minor === attempt.total_minor
    && method_deadlines != null && Object.hasOwn(method_deadlines,attempt.route);
}

export function bidCommand({requestBody} = {}) {
  const {fee_quote_id:quote_id, expected_revision} = requestBody ?? {};
  return validReference(quote_id) && Number.isSafeInteger(expected_revision) && expected_revision >= 1
    ? {quote_id,expected_revision} : null;
}

export function ownMaximumMatches(receipt, binding, identity, amount) {
  const value = receipt?.body;
  return receipt?.method === 'GET' && receipt.status === 200 && !receipt.cached && !receipt.redirected
    && identity?.signedIn === true && identity.actorId === binding.actor_id
    && value?.schema_version === 2 && value.actor_id === binding.actor_id
    && value.auction_id === binding.resource_id && Number.isSafeInteger(value.revision)
    && value.revision >= Number(binding.provider_revision) && typeof value.active === 'boolean'
    && Number.isSafeInteger(amount) && amount > 0 && amount <= 9_000_000_000_000_000
    && value.amount_minor === amount;
}

export function bidLookupMatches(body, command) {
  const fields = maximumOperationSchema.required;
  return !!command && body != null && Object.keys(body).length === fields.length
    && fields.every(field => Object.hasOwn(body, field))
    && body.schema_version === 2 && body.organization_id === null
    && [body.operation_id, body.actor_id, body.subject_id, body.watch_id, body.quote_id].every(isUuid)
    && body.quote_id === command.quote_id && body.expected_revision === command.expected_revision
    && [body.expected_revision, body.revision, body.quote_revision].every(value => Number.isSafeInteger(value) && value >= 1)
    && ['accepted','denied','stale','pending'].includes(body.state)
    && boundedText(body.policy_revision, 1)
    && (body.pending_reason === null || boundedText(body.pending_reason, 0))
    && (body.next_actor === null || isUuid(body.next_actor))
    && (body.next_review_at === null || isUtcInstant(body.next_review_at));
}

const isUuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const boundedText = (value, min, max = 100) => typeof value === 'string' && [...value].length >= min && [...value].length <= max;
function isUtcInstant(value) {
  if (typeof value !== 'string'
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|\+00:00|-00:00)$/.test(value)
    || value.startsWith('0000-')) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0,19) === value.slice(0,19);
}

export const dtoAdapters = Object.freeze({
  bid: {
    write:shape('auction_id','revision',{status:'succeeded',code:'accepted'},{operation:'operation_id'}),
    read:shape('subject_id','revision',{schema_version:2,state:'accepted'},operation),
  },
  sell: {write:listing, read:listing},
  customize: {
    write:shape('draft.id','draft.revision',{status:'succeeded','draft.status':'draft',
      'draft.approved':false,'draft.payment_authority':false},{draft:'draft'}),
    read:shape('id','revision',requestDraft,{draft:''}),
  },
  service: {write:visit,read:visit},
  consent: {
    write:shape('consent.id','consent.revision',{'consent.status':'active',effective_grant:false},{actor:'consent.buyer_id',consent:'consent'}),
    read:shape('id','revision',{status:'active'},{actor:'buyer_id',collection:'consents',consent:''}),
  },
  pay: {
    write:shape('attempt.id','attempt.sequence',{status:'succeeded',paid:true,'attempt.state':'confirmed'},{actor:'attempt.buyer_id',payment:'attempt'}),
    read:shape('id','sequence',{state:'confirmed'},{actor:'buyer_id',collection:'attempts',payment:'',checkout:true}),
  },
  track: {write:timeline,read:timeline},
  dispute: {
    write:shape('subject_id','revision',{...disputeContract,state:'open'},disputeOperation),
    read:shape('case.subject_id','case.revision',{'case.schema_version':disputeContract.schema_version,
      'case.currency':disputeContract.currency,'case.state':'open'},{actor:'case.actor_id',operation:'case.operation_id',organization:'case.organization_id'}),
  },
});
export const consentOperationRead = dtoAdapters.consent.write;

export const consentWithdrawal = {
  ...consentOperationRead,
  expected:{...consentOperationRead.expected,'consent.status':'withdrawal_pending'},
};

export const at = (value, path) => path?.split('.').reduce((v,key)=>v?.[key],value);
export const operationKey = receipt => Object.entries(receipt?.requestHeaders ?? {}).find(([key])=>key.toLowerCase()==='idempotency-key')?.[1]
  ?? receipt?.requestBody?.operation_id ?? receipt?.requestBody?.operation_key;
export const validReference = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value)
  && !/(fixture|synthetic|seeded)/i.test(value);

function consentTerms(record) {
  const {request_id,brand_id,request_revision} = record ?? {};
  if (!validReference(request_id) || !validReference(brand_id)
    || !Number.isSafeInteger(request_revision) || request_revision < 1) return null;
  return {request_id,brand_id,request_revision};
}

export function matchesConsentCommand(value, receipt) {
  return !!value.consent && isDeepStrictEqual(value.consent,consentTerms(receipt.requestBody));
}

export function decode(receipt, shape, resourceId) {
  let body = receipt.body;
  if (shape.collection) {
    const rows = at(body,shape.collection);
    if (!Array.isArray(rows)) return null;
    const matches = rows.filter(row=>at(row,shape.resource)===resourceId);
    if (matches.length!==1) return null;
    body = matches[0];
  }
  if (!body || (shape.validate && !shape.validate(body)) || Object.entries(shape.expected ?? {}).some(([key,value])=>JSON.stringify(at(body,key))!==JSON.stringify(value))) return null;
  const value = Object.fromEntries(['operation','actor','resource','revision','organization'].map(key=>[key,at(body,shape[key])]));
  if (['actor','operation'].some(key => shape[key] && !validReference(value[key]))) return null;
  if (!validReference(value.resource) || !Number.isSafeInteger(value.revision) || value.revision<1) return null;
  if (shape.listing) {
    const facts = body.facts;
    if (!facts || typeof facts !== 'object' || Array.isArray(facts) || facts.currency !== 'USD'
      || (facts.price_minor !== null && !(Number.isSafeInteger(facts.price_minor)
        && facts.price_minor >= 1 && facts.price_minor <= 10**12))) return null;
    value.listingFacts = structuredClone(facts);
  }
  if (shape.appointment) {
    const details = appointmentDetails(body);
    if (!details || !isUtcInstant(body.instant)) return null;
    value.appointment = {...details,instant:Date.parse(body.instant)};
  }
  if (shape.consent !== undefined) {
    value.consent = consentTerms(shape.consent ? at(body,shape.consent) : body);
    if (!value.consent) return null;
  }
  if (shape.payment !== undefined) {
    const attempt = shape.payment ? at(body,shape.payment) : body;
    if (!attempt || !validConfirmedAttempt(attempt)
      || (shape.checkout && !matchesCheckout(receipt.body,attempt))) return null;
    const keys = ['order_id','total_minor','currency','quote_id','quote_revision','route','reference'];
    value.payment = Object.fromEntries(keys.map(key=>[key,attempt[key]]));
  }
  if (shape.draft !== undefined) {
    value.draftContent = draftContent(shape.draft ? at(body,shape.draft) : body);
    if (!value.draftContent) return null;
  }
  if (shape.timelineState) {
    const {watch_id,reference,waiting,economics,financial,milestones} = body;
    value.timelineState = structuredClone({watch_id,reference,waiting,economics,financial,milestones});
  }
  return value;
}
export const isTimelineSource = value =>
  ['orders','payments','inspection','custody','progress','settlement'].includes(value);

export function matchesStaleTimeline(receipt, orderId, source) {
  if (!isTimelineSource(source)) return false;
  if (source === 'orders') return matchesUnavailable(receipt);
  const value = receipt.status === 200 && decode(receipt,timeline);
  return !!value && value.resource === orderId
    && receipt.body.milestones.some(row => row.source === source && row.state === 'unavailable')
    && receipt.body.financial.every(entry => entry.source !== source);
}

function publicErrorCode({body}) {
  const error = body?.error;
  return typeof error?.message === 'string' && validReference(error.request_id)
    && error.details && typeof error.details === 'object' && !Array.isArray(error.details)
    ? error.code : undefined;
}

function matchesUnavailable(receipt) {
  const error = receipt.body?.error;
  return receipt.status === 503 && publicErrorCode(receipt) === 'unavailable'
    && isDeepStrictEqual(receipt.body,{error:{code:'unavailable',
      message:'Service is temporarily unavailable.',request_id:error.request_id,details:{}}});
}

export function timeoutState(receipt, journey, operationId, resourceId, request, actorId) {
  const {status,body} = receipt;
  if (matchesUnavailable(receipt)) return 'unavailable';
  if (status === 503 && journey === 'sell' && publicErrorCode(receipt) === 'identity_unavailable'
    && isDeepStrictEqual(body,{error:{code:'identity_unavailable',
      message:'Official business details are temporarily unavailable.',request_id:body.error.request_id,details:{}}})) {
    return 'unavailable';
  }
  if (status === 503 && journey === 'service'
    && isDeepStrictEqual(body,{error:{code:'unavailable',details:{candidates:[]}}})) return 'unavailable';
  if (status === 503 && journey === 'dispute'
    && isDeepStrictEqual(body,{error:{code:'unavailable',message:'unavailable',details:{closing_at:null}}})) return 'unavailable';
  if (status !== 200 && status !== 202) return null;
  const pendingShape = {
    bid:shape('auction_id','revision',{status:'pending',code:'pending'},{operation:'operation_id'}),
    dispute:shape('subject_id','revision',{...disputeContract,state:'hold_pending'},disputeOperation),
  }[journey];
  const pending = pendingShape && decode(receipt,pendingShape);
  return pending && pending.operation === operationId && pending.resource === resourceId
    && (journey !== 'dispute' || (pending.actor === actorId
      && matchesDisputeOrganization(pending,request?.requestBody?.organization_id))) ? 'pending' : null;
}

export function isBidConflictWithoutCode(receipt) {
  return receipt.status === 409 && publicErrorCode(receipt) === 'http_error';
}

export function matchesStaleWrite({status,body}, journey) {
  if (journey === 'pay') {
    return status === 200 && validReference(body?.id) && validReference(body.request_id)
      && isDeepStrictEqual(body,{id:body.id,request_id:body.request_id,status:'denied',code:'stale_revision'});
  }
  if (status !== 409) return false;
  if (journey === 'service') {
    return isDeepStrictEqual(body,{error:{code:'stale_revision',details:{candidates:[]}}});
  }
  if (journey === 'dispute') {
    return body?.error?.code === 'stale' && body.error.message === 'stale'
      && Object.hasOwn(body.error.details ?? {},'closing_at');
  }
  const code = publicErrorCode({body});
  if (journey === 'consent') return ['request_binding_changed','stale_consent'].includes(code);
  return ['bid','sell','customize'].includes(journey) && code === 'stale_revision';
}

const concealedDenials = {
  sell:['not_found','Listing not found.'],
  customize:['not_found','Resource not found.'],
  consent:['not_found','Resource not found.'],
  pay:['attempt_unknown','Payment attempt not found.'],
};

export function matchesDenial(receipt, journey, operationId, resourceId) {
  const {status,body} = receipt;
  if (journey === 'bid' && status === 200) {
    const denial = decode(receipt,shape('auction_id','revision',{status:'denied',code:'denied'},{operation:'operation_id'}));
    return !!denial && isDeepStrictEqual(body,{
      operation_id:operationId,auction_id:resourceId,revision:denial.revision,status:'denied',code:'denied',
    });
  }
  if (journey === 'service' && [403,404].includes(status)) {
    return isDeepStrictEqual(body,{error:{code:status === 403 ? 'denied' : 'not_found',details:{candidates:[]}}});
  }
  if (journey === 'dispute' && status === 403) {
    return isDeepStrictEqual(body,{error:{code:'denied',message:'denied',details:{closing_at:null}}});
  }
  const denial = status === 403 ? ['forbidden','Access denied.']
    : status === 404 ? concealedDenials[journey] : undefined;
  const requestId = receipt.responseRequestId;
  return !!denial && validReference(requestId) && isDeepStrictEqual(body,{
    error:{code:denial[0],message:denial[1],request_id:requestId,details:{}},
  });
}

const pendingLookups = {
  bid:shape('subject_id','revision',{schema_version:2,state:'pending'},operation),
  dispute:shape('subject_id','revision',{...disputeContract,state:'hold_pending'},disputeOperation),
};

export function matchesPendingLookup(receipt, journey, operationId, resourceId, actorId, request) {
  if (journey === 'bid' && !bidLookupMatches(receipt.body,bidCommand(request))) return false;
  const pending = pendingLookups[journey];
  const value = receipt.status === 200 && pending && decode(receipt,pending);
  return !!value && value.operation === operationId && value.resource === resourceId && value.actor === actorId
    && (journey !== 'dispute' || matchesDisputeOrganization(value,request?.requestBody?.organization_id));
}

export function reconcileDto(receipt, proof, journey, first, identity, {allowPendingTimeline = false} = {}) {
  const reading = !!first || journey==='track';
  if (!receipt || receipt.cached || receipt.redirected || receipt.status!==(first ? proof.reconcileStatus : proof.status)
    || (reading ? receipt.method!=='GET' : !['POST','PUT','PATCH','DELETE'].includes(receipt.method))) return null;
  if (!identity || identity.signedIn!==true || identity.actorId!==proof.actorId) return null;
  const value = decode(receipt, proof[first ? 'read' : 'write'], first?.resource_id ?? proof.resourceId);
  if (!value || (value.actor!==undefined && value.actor!==identity.actorId)
    || (proof.resourceId && value.resource!==proof.resourceId)) return null;
  if (journey === 'service' && !first && !matchesAppointment(value,appointmentCommand(receipt))) return null;
  if (journey === 'dispute') {
    if (!matchesDisputeOrganization(value,first ? first.organization_id : receipt.requestBody?.organization_id)) return null;
    value.evidenceMetadata = disputeEvidenceMetadata(
      first ? receipt.body?.case?.evidence : receipt.requestBody?.evidence,
      {allowEmpty:first ? first.evidenceMetadata?.length === 0 : proof.optionalDisputeEvidence === true});
    if (!value.evidenceMetadata) return null;
  }
  if (journey === 'consent' && !first) {
    const withdrawal = withdrawalResource(receipt.path ?? '',receipt.method);
    if (withdrawal ? value.resource !== withdrawal : !matchesConsentCommand(value,receipt)) return null;
  }
  if (journey === 'customize' && !first && !matchesDraftCommand(value,receipt)) return null;
  if (journey === 'pay' && !first && receipt.requestBody?.outcome !== 'confirmed') return null;
  if (!first && proof.path?.includes('{{attempt_id}}') && receipt.path !== proof.path.replace('{{attempt_id}}',encodeURIComponent(value.resource))) return null;
  const operation = first?.operation_id ?? (journey==='track' ? value.operation ?? value.resource : operationKey(receipt));
  if (!validReference(operation) || (value.operation!==undefined && value.operation!==operation)) return null;
  if (journey === 'bid') {
    value.bid = first ? first.bid : bidCommand(receipt);
    if (!value.bid || (first && !bidLookupMatches(receipt.body,value.bid))) return null;
  }
  const binding = dtoBinding(value,operation,identity.actorId);
  if (!first || isDeepStrictEqual(binding,first)) return binding;
  if (allowPendingTimeline && journey === 'track' && first.timelineState) {
    const {financial,milestones} = binding.timelineState;
    const priorFinancial = new Map(first.timelineState.financial.map(entry => [entry.operation_id,entry.state]));
    const priorMilestones = new Map(first.timelineState.milestones.map(entry => [entry.source,entry.state]));
    const pendingComparison = {...binding.timelineState,
      financial:financial.map(entry => entry.state === 'pending'
        ? {...entry,state:priorFinancial.get(entry.operation_id)} : entry),
      milestones:milestones.map(entry => entry.state === 'pending'
        ? {...entry,state:priorMilestones.get(entry.source)} : entry),
    };
    if (isDeepStrictEqual({...binding,timelineState:pendingComparison},first)) return binding;
  }
  return null;
}

export function dtoBinding(value, operation, actor) {
  return {operation_id:operation,actor_id:actor,resource_id:value.resource,provider_revision:String(value.revision),
    ...(value.consent ? {consent:value.consent} : {}),
    ...(value.organization !== undefined ? {organization_id:value.organization} : {}),
    ...(value.appointment ? {appointment:value.appointment} : {}),
    ...(value.evidenceMetadata ? {evidenceMetadata:value.evidenceMetadata,
      evidenceReferences:value.evidenceMetadata.map(item => item.reference)} : {}),
    ...(value.timelineState ? {timelineState:value.timelineState} : {}),
    ...(value.listingFacts ? {listingFacts:value.listingFacts} : {}),
    ...(value.draftContent ? {draftContent:value.draftContent} : {}),
    ...(value.payment ? {payment:value.payment} : {}), ...(value.bid ? {bid:value.bid} : {})};
}
