import type { Registration } from '../registry-types';
import '../features/transaction-reviews/reviews.css';

// Existing public entries remain with their declaring lane.
export default {
  lane: 'L18',
  namespace: 'trust-runtime',
  routes: [{ path: '/reviews', roles: ['public'], area: 'storefront' }],
  navigation: [],
  dictionaries: { en: {}, ar: {} },
  gateway: [
    {service:'trust',path:'/v1/transaction-reviews/sellers/:seller',methods:['GET'],roles:['public']},
    {service:'trust',path:'/v1/transaction-reviews/purchases/:purchase',methods:['POST'],roles:['buyer'],maxBodyBytes:32768},
    {service:'orders',path:'/v1/releases/reviewable',methods:['GET'],roles:['buyer']},
  ],
  slots: [],
} satisfies Registration;
