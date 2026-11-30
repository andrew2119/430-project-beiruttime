import en from '../features/care-history/en.json';
import ar from '../features/care-history/ar.json';
import '../features/care-history/view.css';
export default {
  lane:'L20',namespace:'care-history',
  routes:[{path:'/care/history',roles:['buyer'],area:'account'}],
  navigation:[{id:'my-service-history',href:'/care/history',label:{en:'Service history',ar:'سجل الصيانة'},order:48,area:'account',roles:['buyer']}],
  dictionaries:{en,ar},
  // Service Operations asks Orders whether the job is this customer's before it answers.
  gateway:[{service:'service-operations',path:'/v1/history/mine/:id',methods:['GET'],roles:['buyer']}],slots:[]
} satisfies import('../registry-types').Registration;
