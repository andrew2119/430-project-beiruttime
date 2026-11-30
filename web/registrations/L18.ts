import type { Registration, Role } from '../registry-types';
import '../features/transaction-reviews/reviews.css';

const questioners: Role[] = ['buyer', 'private_seller', 'dealer', 'brand'];
// Private question review is for platform operators; communications also checks their questions permission each time.
const moderators: Role[] = ['operator'];

// Existing public entries remain with their declaring lane.
export default {
  lane: 'L18',
  namespace: 'trust-runtime',
  routes: [{ path: '/reviews', roles: ['public'], area: 'storefront' }],
  navigation: [],
  dictionaries: { en: {}, ar: {} },
  gateway: [
    // Listing questions: signed-in buyers ask and the listing's seller answers; communications checks the published listing and the asker each time.
    { service: 'communications', path: '/v1/listing-questions/:listing', methods: ['GET'], roles: questioners },
    { service: 'communications', path: '/v1/listing-questions/:listing/suggest', methods: ['POST'], roles: questioners },
    { service: 'communications', path: '/v1/listing-questions/:listing/commands', methods: ['POST'], roles: questioners },
    { service: 'communications', path: '/v1/listing-questions/:listing/operations/:operation', methods: ['GET'], roles: questioners },
    { service: 'communications', path: '/v1/listing-questions/:listing/review/:question', methods: ['GET'], roles: moderators },
    {service:'trust',path:'/v1/transaction-reviews/sellers/:seller',methods:['GET'],roles:['public']},
    {service:'trust',path:'/v1/transaction-reviews/mine',methods:['GET'],roles:['buyer']},
    {service:'trust',path:'/v1/transaction-reviews/purchases/:purchase',methods:['POST'],roles:['buyer'],maxBodyBytes:32768},
  ],
  slots: [{ id: 'l18-watch-ask', target: 'watch.detail', load: () => import('../features/listing-questions/watch-slot') }],
} satisfies Registration;
