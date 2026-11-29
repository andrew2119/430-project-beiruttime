import en from '../features/authorized-work/en.json';
import ar from '../features/authorized-work/ar.json';
import '../features/authorized-work/styles.css';
// The shared dictionaries carry plain strings; the option-list words stay with the page itself.
const words = (copy: Record<string, unknown>) => Object.fromEntries(Object.entries(copy).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
const business = ['brand', 'dealer'] as const;
export default {
  lane:'L19',namespace:'authorized-work',
  routes:[{path:'/business/work',roles:[...business],area:'seller'}],
  navigation:[{id:'business-work',href:'/business/work',label:{en:'Authorized work',ar:'العمل المصرح به'},order:73,area:'seller',roles:[...business]}],
  dictionaries:{en:words(en),ar:words(ar)},
  // Orders answers every current fact behind these routes; the browser reaches Service Operations only.
  gateway:[
    {service:'service-operations',path:'/v1/authorized-work/jobs',methods:['GET'],roles:[...business]},
    {service:'service-operations',path:'/v1/authorized-work/subjects/:id',methods:['GET'],roles:[...business]},
    {service:'service-operations',path:'/v1/authorized-work/subjects/:id/observations',methods:['GET'],roles:[...business]},
    {service:'service-operations',path:'/v1/authorized-work/commands',methods:['POST'],roles:[...business],maxBodyBytes:131072},
    {service:'service-operations',path:'/v1/authorized-work/operations/:operation',methods:['GET'],roles:[...business]}
  ],slots:[]
} satisfies import('../registry-types').Registration;
