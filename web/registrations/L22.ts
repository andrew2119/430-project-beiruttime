import type { Registration } from '../registry-types';
import '../features/messages/styles.css';

const members = ['buyer', 'private_seller', 'dealer', 'brand'] as const;
const thread = '/v1/messages/threads/:id';

// Messages is this lane's page; other modules retain their public registrations in their owning lanes.
export default {
  lane: 'L22', namespace: 'communications-runtime',
  routes: [{ path: '/messages', roles: [...members], area: 'account' }],
  navigation: [{ id: 'l22-messages', href: '/messages', label: { en: 'Messages', ar: 'الرسائل' }, order: 31, area: 'account', roles: [...members] }],
  gateway: [
    { service: 'communications', path: '/v1/messages/threads', methods: ['GET', 'POST'], roles: [...members] },
    { service: 'communications', path: thread, methods: ['GET'], roles: [...members] },
    { service: 'communications', path: `${thread}/status`, methods: ['GET'], roles: [...members] },
    { service: 'communications', path: `${thread}/commands`, methods: ['POST'], roles: [...members] },
    { service: 'communications', path: `${thread}/operations/:operation`, methods: ['GET'], roles: [...members] },
    { service: 'communications', path: `${thread}/delivery`, methods: ['GET'], roles: [...members] },
    { service: 'communications', path: `${thread}/photos`, methods: ['POST'], roles: [...members], maxBodyBytes: 5 * 1024 * 1024 },
    { service: 'communications', path: `${thread}/photos/:photo`, methods: ['GET'], roles: [...members], maxResponseBytes: 5 * 1024 * 1024 },
  ],
  slots: [{ id: 'l22-message-seller', target: 'watch.detail', load: () => import('../features/messages/watch-slot') }],
  dictionaries: { en: {}, ar: {} },
} satisfies Registration;
