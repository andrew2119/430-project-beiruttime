const roles=['buyer','private_seller','dealer','brand','operator'] as const;
// The device capability is an HttpOnly cookie that only these routes receive and set.
const device={service:'communications',roles:[...roles],forwardCookies:['bt_push_device']} satisfies Partial<NonNullable<import('../registry-types').Registration['gateway']>[number]>;
export default {
  lane:'L20',namespace:'device-notices',
  routes:[{path:'/notification-devices',roles:['buyer'],area:'account'}],
  navigation:[],
  dictionaries:{en:{},ar:{}},
  gateway:[
    {...device,path:'/v1/browser-push/config',methods:['GET']},
    {...device,path:'/v1/browser-push/devices',methods:['POST'],maxBodyBytes:4096},
    {...device,path:'/v1/browser-push/devices/:id',methods:['GET']},
    {...device,path:'/v1/browser-push/operations/:id',methods:['GET']}
  ],slots:[]
} satisfies import('../registry-types').Registration;
