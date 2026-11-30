import type { Registration } from '../registry-types';
import '../features/saved-watches/saved.css';

// A buyer's saved watches, saved searches and followed sellers. One navigation entry;
// the three pages link to each other with their tabs.
export default {
  lane: 'L22', namespace: 'communications-runtime',
  routes: [
    {path:'/saved',roles:['buyer'],area:'account'},
    {path:'/saved-searches',roles:['buyer'],area:'account'},
    {path:'/following',roles:['buyer'],area:'account'},
  ],
  navigation: [{id:'saved-watches',href:'/saved',label:{en:'Saved',ar:'المحفوظات'},order:42,area:'account',roles:['buyer']}],
  gateway: [
    {service:'communications',path:'/v1/saved-watches',methods:['GET'],roles:['buyer'],maxResponseBytes:262144},
    {service:'communications',path:'/v1/saved-watches/alerts',methods:['GET'],roles:['buyer'],maxResponseBytes:262144},
    {service:'communications',path:'/v1/saved-watches/alerts/:id',methods:['POST'],roles:['buyer'],maxBodyBytes:8192,maxResponseBytes:16384},
    {service:'communications',path:'/v1/saved-watches/operations/:id',methods:['GET'],roles:['buyer'],maxResponseBytes:16384},
    {service:'communications',path:'/v1/saved-watches/:id',methods:['PUT'],roles:['buyer'],maxBodyBytes:8192,maxResponseBytes:16384},
    {service:'communications',path:'/v1/saved-watches/:id',methods:['GET'],roles:['buyer'],maxResponseBytes:16384},
    {service:'communications',path:'/v1/seller-follows',methods:['GET'],roles:['buyer'],maxResponseBytes:262144},
    {service:'communications',path:'/v1/seller-follows',methods:['PUT'],roles:['buyer'],maxBodyBytes:8192,maxResponseBytes:16384},
    {service:'communications',path:'/v1/seller-follows/sellers/:id',methods:['GET'],roles:['buyer'],maxResponseBytes:16384},
    {service:'communications',path:'/v1/seller-follows/operations/:id',methods:['GET'],roles:['buyer'],maxResponseBytes:16384},
    {service:'communications',path:'/v1/seller-follows/notices',methods:['GET'],roles:['buyer'],maxResponseBytes:262144},
    {service:'communications',path:'/v1/seller-follows/notices',methods:['PUT'],roles:['buyer'],maxBodyBytes:8192,maxResponseBytes:16384},
    {service:'communications',path:'/v1/seller-follows/notices/:id/destination',methods:['GET'],roles:['buyer'],maxResponseBytes:16384},
    {service:'communications',path:'/v1/saved-searches',methods:['GET'],roles:['buyer'],maxResponseBytes:262144},
    {service:'communications',path:'/v1/saved-searches/commands',methods:['POST'],roles:['buyer'],maxBodyBytes:8192,maxResponseBytes:16384},
    {service:'communications',path:'/v1/saved-searches/operations/:id',methods:['GET'],roles:['buyer'],maxResponseBytes:16384},
    {service:'communications',path:'/v1/saved-searches/notices',methods:['GET'],roles:['buyer'],maxResponseBytes:262144},
    {service:'communications',path:'/v1/saved-searches/notices/:id/read',methods:['POST'],roles:['buyer'],maxBodyBytes:8192,maxResponseBytes:16384},
    {service:'communications',path:'/v1/saved-searches/notices/:id/clear',methods:['POST'],roles:['buyer'],maxBodyBytes:8192,maxResponseBytes:16384},
    {service:'communications',path:'/v1/saved-searches/notices/:id/destination',methods:['GET'],roles:['buyer'],maxResponseBytes:16384},
  ],
  slots: [{id:'saved-watches',target:'watch.detail',load:()=>import('../features/saved-watches/watch-slot')}],
  dictionaries: { en: {}, ar: {} },
} satisfies Registration;
