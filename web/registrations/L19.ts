import en from '../features/authorized-work/en.json';
import ar from '../features/authorized-work/ar.json';
import '../features/authorized-work/styles.css';
import '../features/care-history/view.css';
// The shared dictionaries carry plain strings; the option-list words stay with the page itself.
const words = (copy: Record<string, unknown>) => Object.fromEntries(Object.entries(copy).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
const business = ['brand', 'dealer'] as const;
export default {
  lane:'L19',namespace:'authorized-work',
  routes:[{path:'/operations/fraud-signals',roles:['operator'],area:'operator'},{path:'/business/work',roles:[...business],area:'seller'},{path:'/business/quality',roles:[...business],area:'seller'},{path:'/care/jobs',roles:['buyer'],area:'account'},{path:'/care/progress',roles:['buyer'],area:'account'},{path:'/care/history',roles:['buyer'],area:'account'}],
  navigation:[
    {id:'business-work',href:'/business/work',label:{en:'Care jobs',ar:'أعمال العناية'},order:73,area:'seller',roles:[...business]},
    {id:'business-quality',href:'/business/quality',label:{en:'Quality and fit',ar:'الجودة والملاءمة'},order:76,area:'seller',roles:[...business]},
    {id:'my-care-jobs',href:'/care/jobs',label:{en:'My care jobs',ar:'أعمال العناية بساعاتي'},order:47,area:'account',roles:['buyer']},
    {id:'my-service-history',href:'/care/history',label:{en:'Service history',ar:'سجل الصيانة'},order:48,area:'account',roles:['buyer']},
    // Fraud signals: operators only.
    {id:'operations-fraud-signals',href:'/operations/fraud-signals',label:{en:'Fraud signals',ar:'إشارات الاحتيال'},order:76,area:'operator',roles:['operator']}
  ],
  dictionaries:{en:words(en),ar:words(ar)},
  // Service Operations answers the work record and asks Orders for every current fact. Only the watch's arrival
  // is written to Orders directly.
  gateway:[
    {service:'service-operations',path:'/v1/authorized-work/jobs',methods:['GET'],roles:[...business]},
    {service:'service-operations',path:'/v1/authorized-work/subjects/:id',methods:['GET'],roles:[...business]},
    {service:'service-operations',path:'/v1/authorized-work/subjects/:id/observations',methods:['GET'],roles:[...business]},
    {service:'service-operations',path:'/v1/authorized-work/subjects/:id/quality',methods:['GET'],roles:[...business]},
    {service:'service-operations',path:'/v1/authorized-work/subjects/:id/quality',methods:['POST'],roles:[...business],maxBodyBytes:131072},
    {service:'service-operations',path:'/v1/authorized-work/commands',methods:['POST'],roles:[...business],maxBodyBytes:131072},
    {service:'service-operations',path:'/v1/authorized-work/operations/:operation',methods:['GET'],roles:[...business]},
    {service:'service-operations',path:'/v1/authorized-work/mine/:id',methods:['GET'],roles:['buyer']},
    // The finished-work history also asks Orders whether the job is this customer's before it answers.
    {service:'service-operations',path:'/v1/history/mine/:id',methods:['GET'],roles:['buyer']},
    {service:'orders',path:'/v1/work-authority/jobs/:id/received',methods:['POST'],roles:[...business]},
    // A shop answers a saved request with its diagnosis; the customer's agreed price then opens the job.
    {service:'service-operations',path:'/v1/service-cases',methods:['GET'],roles:[...business]},
    {service:'service-operations',path:'/v1/service-cases/:id/diagnosis',methods:['PUT'],roles:[...business]},
    {service:'orders',path:'/v1/work-authority/jobs/from-quote',methods:['POST'],roles:['buyer']},
    // A brand's customization job opens from the buyer's accepted quote; brand staff then authorize it to start.
    {service:'orders',path:'/v1/customization-jobs',methods:['POST'],roles:['buyer']},
    {service:'orders',path:'/v1/customization-jobs/:id/authorize',methods:['POST'],roles:[...business]},
    {service:'orders',path:'/v1/customization-jobs/:id/authorization/:operation',methods:['GET'],roles:[...business]},
    // Fraud signals are answered by Trust.
    {service:'trust',path:'/v1/fraud-signals',methods:['GET'],roles:['operator']},
    {service:'trust',path:'/v1/fraud-signals/cases/:id',methods:['GET'],roles:['operator']},
    {service:'trust',path:'/v1/fraud-signals/operations/:id',methods:['GET'],roles:['operator']},
    {service:'trust',path:'/v1/fraud-signals/scans',methods:['POST'],roles:['operator'],maxBodyBytes:4096}
  ],slots:[]
} satisfies import('../registry-types').Registration;
