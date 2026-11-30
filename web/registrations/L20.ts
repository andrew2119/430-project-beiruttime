import type { Registration } from '../registry-types';
import '../features/passports/passports.css';

const sellers = ['private_seller', 'dealer', 'brand'] as const;

// Watch passports: a seller's own watches, and the block on a watch page. Reading a passport is public.
export default {
  lane: 'L20', namespace: 'watch-passports', dictionaries: {en: {}, ar: {}},
  routes: [{path: '/seller/records', roles: [...sellers], area: 'seller'}],
  navigation: [{id: 'l20-passports', href: '/seller/records', label: {en: 'Passports', ar: 'جوازات الساعات'}, order: 46, area: 'seller', roles: [...sellers]}],
  gateway: [{service: 'trust', path: '/v1/passports/watches', methods: ['GET'], roles: ['public'], maxResponseBytes: 32768}],
  slots: [{id: 'l20-watch-passport', target: 'watch.detail', load: () => import('../features/passports/watch-slot')}],
} satisfies Registration;
