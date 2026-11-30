import type { Registration, Role } from '../registry-types';

const questioners: Role[] = ['buyer', 'private_seller', 'dealer', 'brand'];
// Private question review is for platform operators; communications also checks their questions permission each time.
const moderators: Role[] = ['operator'];

// Existing public entries remain with their declaring lane.
export default {
  lane: 'L18',
  namespace: 'trust-runtime',
  routes: [],
  navigation: [],
  dictionaries: { en: {}, ar: {} },
  gateway: [
    // Listing questions: signed-in buyers ask and the listing's seller answers; communications checks the published listing and the asker each time.
    { service: 'communications', path: '/v1/listing-questions/:listing', methods: ['GET'], roles: questioners },
    { service: 'communications', path: '/v1/listing-questions/:listing/suggest', methods: ['POST'], roles: questioners },
    { service: 'communications', path: '/v1/listing-questions/:listing/commands', methods: ['POST'], roles: questioners },
    { service: 'communications', path: '/v1/listing-questions/:listing/operations/:operation', methods: ['GET'], roles: questioners },
    { service: 'communications', path: '/v1/listing-questions/:listing/review/:question', methods: ['GET'], roles: moderators },
  ],
  slots: [{ id: 'l18-watch-ask', target: 'watch.detail', load: () => import('../features/listing-questions/watch-slot') }],
} satisfies Registration;
