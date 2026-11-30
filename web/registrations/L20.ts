import '../features/dealer-import/styles.css';
import type { Registration } from '../registry-types';

const dealer = {roles: ['dealer' as const], area: 'seller' as const};
export default {
  lane: 'L20', namespace: 'dealer-import',
  routes: [{path: '/seller/import', ...dealer}],
  navigation: [{id: 'l20-dealer-import', href: '/seller/import', label: {en: 'Import stock', ar: 'استيراد المخزون'}, order: 46, ...dealer}],
  dictionaries: {en: {}, ar: {}},
  gateway: [
    {service: 'catalog', path: '/v1/seller/imports', methods: ['POST'], roles: ['dealer'], maxBodyBytes: 1048576, maxResponseBytes: 262144},
    {service: 'catalog', path: '/v1/seller/imports/:id', methods: ['GET'], roles: ['dealer'], maxResponseBytes: 262144},
  ],
} satisfies Registration;
