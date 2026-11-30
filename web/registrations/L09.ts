import en from '../features/moderation/en.json';
import ar from '../features/moderation/ar.json';
import '../features/moderation/styles.css';
import type { Registration, Role } from '../registry-types';
const accounts:Role[]=['buyer','private_seller','dealer','brand','operator'];
// Inspections and disputes: trust checks the permission, the assignment and the party on every call.
// An evidence file is at most 5 MB; a download returns it as base64 text.
const evidenceBytes = 5 * 1024 * 1024, evidenceAnswerBytes = 7 * 1024 * 1024;
export default {
  lane:'L09',namespace:'operations',
  routes:[
    {path:'/operations/moderation',roles:accounts,area:'operator'},
    {path:'/operations/dashboard',roles:['operator'],area:'operator'},
    {path:'/operations/dashboard/queues/:key',roles:['operator'],area:'operator'},
    {path:'/business-intake',roles:['brand','dealer'],area:'seller'},
    {path:'/operations/inspections',roles:['operator'],area:'operator'},
    {path:'/operations/auction-exceptions',roles:['operator'],area:'operator'},
    {path:'/operations/audit',roles:['operator'],area:'operator'}
  ],
  navigation:[
    {id:'operator-desk',href:'/operations/dashboard',label:{en:'Operations',ar:'العمليات'},order:70,area:'operator',roles:['operator'],bottom:true},
    {id:'moderation',href:'/operations/moderation',label:{en:'Trust & safety',ar:'الثقة والسلامة'},order:72,area:'operator',roles:['operator']},
    {id:'operations-inspections',href:'/operations/inspections',label:{en:'Inspections',ar:'الفحوصات'},order:73,area:'operator',roles:['operator']},
    {id:'operations-auction-exceptions',href:'/operations/auction-exceptions',label:{en:'Auction exceptions',ar:'استثناءات المزاد'},order:74,area:'operator',roles:['operator']},
    {id:'operations-audit',href:'/operations/audit',label:{en:'Audit',ar:'التدقيق'},order:75,area:'operator',roles:['operator']},
    {id:'business-intake',href:'/business-intake',label:{en:'Workshop intake',ar:'استلام الورشة'},order:72,area:'seller',roles:['dealer','brand']}
  ],
  dictionaries:{en,ar},
  gateway:[
    {service:'trust',path:'/v1/moderation/reports',methods:['POST'],roles:accounts,maxBodyBytes:32768},
    {service:'trust',path:'/v1/moderation/cases',methods:['GET'],roles:['operator']},
    {service:'trust',path:'/v1/moderation/cases/:id',methods:['GET'],roles:accounts},
    {service:'trust',path:'/v1/moderation/cases/:id/claim',methods:['POST'],roles:['operator']},
    {service:'trust',path:'/v1/moderation/cases/:id/release',methods:['POST'],roles:['operator'],maxBodyBytes:32768},
    {service:'trust',path:'/v1/moderation/cases/:id/decisions',methods:['POST'],roles:['operator'],maxBodyBytes:32768},
    {service:'trust',path:'/v1/moderation/cases/:id/appeals',methods:['POST'],roles:accounts,maxBodyBytes:32768},
    {service:'communications',path:'/v1/operator-workspace/queues',methods:['GET'],roles:['operator']},
    {service:'communications',path:'/v1/operator-workspace/queues/:key',methods:['GET'],roles:['operator']},
    {service:'communications',path:'/v1/audit-references',methods:['GET'],roles:['operator']},
    {service:'communications',path:'/v1/audit-references/operations/:id',methods:['GET'],roles:['operator']},
    {service:'service-operations',path:'/v1/intake/records',methods:['GET','POST'],roles:['dealer','brand'],maxBodyBytes:65536},
    {service:'service-operations',path:'/v1/intake/records/:id',methods:['GET','PUT'],roles:['dealer','brand'],maxBodyBytes:65536},
    {service:'service-operations',path:'/v1/intake/records/:id/evidence',methods:['GET','POST'],roles:['dealer','brand'],maxBodyBytes:524288},
    {service:'service-operations',path:'/v1/intake/evidence/:id',methods:['GET'],roles:['dealer','brand'],maxResponseBytes:524288},
    // An assigned expert's inspections.
    { service: 'trust', path: '/v1/private-inspections/assigned', methods: ['GET'], roles: accounts },
    { service: 'trust', path: '/v1/private-inspections/results', methods: ['POST'], roles: accounts, maxBodyBytes: 65536 },
    { service: 'trust', path: '/v1/private-inspections/:subject/workspace', methods: ['GET'], roles: accounts },
    { service: 'trust', path: '/v1/private-inspections/:subject/current', methods: ['GET'], roles: accounts },
    { service: 'trust', path: '/v1/private-inspections/:subject/return-readiness', methods: ['GET'], roles: accounts },
    { service: 'trust', path: '/v1/private-inspections/:subject/evidence', methods: ['POST'], roles: accounts, maxBodyBytes: evidenceBytes },
    { service: 'trust', path: '/v1/private-inspections/:subject/evidence/:reference', methods: ['GET'], roles: accounts, maxResponseBytes: evidenceAnswerBytes },
    // Disputes between the parties of one order and their reviewer.
    { service: 'trust', path: '/v1/disputes/orders', methods: ['GET'], roles: accounts },
    { service: 'trust', path: '/v1/disputes/queue', methods: ['GET'], roles: accounts },
    { service: 'trust', path: '/v1/disputes/commands', methods: ['POST'], roles: accounts, maxBodyBytes: 65536 },
    { service: 'trust', path: '/v1/disputes/:subject/context', methods: ['GET'], roles: accounts },
    { service: 'trust', path: '/v1/disputes/:subject/claim', methods: ['POST'], roles: accounts },
    { service: 'trust', path: '/v1/disputes/evidence/:subject', methods: ['POST'], roles: accounts, maxBodyBytes: evidenceBytes },
    { service: 'trust', path: '/v1/disputes/evidence/:subject/:reference', methods: ['GET'], roles: accounts, maxResponseBytes: evidenceAnswerBytes }
  ],slots:[]
} satisfies Registration;
