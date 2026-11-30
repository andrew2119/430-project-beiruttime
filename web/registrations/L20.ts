import '../features/dealer-import/styles.css';
import '../features/passports/passports.css';

const dealer={roles:['dealer' as const],area:'seller' as const};
const sellers=['private_seller','dealer','brand'] as const;
const roles=['buyer','private_seller','dealer','brand','operator'] as const;
// The device capability is an HttpOnly cookie that only these routes receive and set.
const device={service:'communications',roles:[...roles],forwardCookies:['bt_push_device']} satisfies Partial<NonNullable<import('../registry-types').Registration['gateway']>[number]>;
export default {
  lane:'L20',namespace:'device-notices',
  routes:[{path:'/notification-devices',roles:['buyer'],area:'account'},{path:'/seller/import',...dealer},{path:'/seller/records',roles:[...sellers],area:'seller'}],
  navigation:[{id:'l20-dealer-import',href:'/seller/import',label:{en:'Import stock',ar:'استيراد المخزون'},order:46,...dealer},
    // Watch passports: a seller's own watches. Reading a passport is public.
    {id:'l20-passports',href:'/seller/records',label:{en:'Passports',ar:'جوازات الساعات'},order:46,area:'seller',roles:[...sellers]}],
  dictionaries:{en:{},ar:{}},
  gateway:[
    {...device,path:'/v1/browser-push/config',methods:['GET']},
    {...device,path:'/v1/browser-push/devices',methods:['POST'],maxBodyBytes:4096},
    {...device,path:'/v1/browser-push/devices/:id',methods:['GET']},
    {...device,path:'/v1/browser-push/operations/:id',methods:['GET']},
    {service:'catalog',path:'/v1/seller/imports',methods:['POST'],roles:['dealer'],maxBodyBytes:1048576,maxResponseBytes:262144},
    {service:'catalog',path:'/v1/seller/imports/:id',methods:['GET'],roles:['dealer'],maxResponseBytes:262144},
    {service:'trust',path:'/v1/passports/watches',methods:['GET'],roles:['public'],maxResponseBytes:32768}
  ],slots:[{id:'l20-watch-passport',target:'watch.detail',load:()=>import('../features/passports/watch-slot')}]
} satisfies import('../registry-types').Registration;
