import en from '../features/appointments/en.json';
import ar from '../features/appointments/ar.json';
import '../features/appointments/styles.css';
import '../features/cleaning/styles.css';
import type { Registration, Role } from '../registry-types';

const customer:Role[] = ['buyer'];
const staff:Role[] = ['dealer','brand'];
const signedIn:Role[] = [...customer,...staff];

export default {
  lane:'L23',namespace:'appointments',
  routes:[
    {path:'/appointments',roles:customer,area:'account'},
    {path:'/business/appointments',roles:staff,area:'seller'},
    {path:'/care/cleaning',roles:customer,area:'account'},
    {path:'/care/fit',roles:customer,area:'account'},
    {path:'/care/enlargement',roles:customer,area:'account'},
    {path:'/business/cleaning',roles:staff,area:'seller'},
  ],
  navigation:[
    {id:'visits',href:'/appointments',label:{en:'Visits',ar:'المواعيد'},order:45,area:'account',roles:customer},
    {id:'cleaning',href:'/care/cleaning',label:{en:'Cleaning',ar:'التنظيف'},order:46,area:'account',roles:customer},
    {id:'bracelet-fit',href:'/care/fit',label:{en:'Bracelet fit',ar:'مقاس السوار'},order:47,area:'account',roles:customer},
    {id:'bracelet-enlargement',href:'/care/enlargement',label:{en:'Extra links',ar:'وصلات إضافية'},order:47,area:'account',roles:customer},
    {id:'business-cleaning',href:'/business/cleaning',label:{en:'Cleaning requests',ar:'طلبات التنظيف'},order:67,area:'seller',roles:staff},
    {id:'business-visits',href:'/business/appointments',label:{en:'Visit requests',ar:'طلبات المواعيد'},order:66,area:'seller',roles:staff},
  ],
  dictionaries:{en,ar},
  gateway:[
    {service:'service-operations',path:'/v1/care-cases/current',methods:['GET'],roles:customer},
    {service:'service-operations',path:'/v1/cleaning/requests/:id',methods:['GET'],roles:customer},
    {service:'service-operations',path:'/v1/cleaning/requests/:id',methods:['POST'],roles:customer,maxBodyBytes:16384},
    {service:'service-operations',path:'/v1/cleaning/operations/:id',methods:['GET'],roles:customer},
    {service:'service-operations',path:'/v1/cleaning/business',methods:['GET'],roles:staff},
    {service:'service-operations',path:'/v1/cleaning/business/:id/quote',methods:['POST'],roles:staff,maxBodyBytes:32768},
    {service:'service-operations',path:'/v1/cleaning/business/:id/approval',methods:['POST'],roles:staff,maxBodyBytes:512},
    {service:'service-operations',path:'/v1/fit-measurement/context',methods:['GET'],roles:customer},
    {service:'service-operations',path:'/v1/fit-measurement/records',methods:['POST'],roles:customer,maxBodyBytes:2048},
    {service:'service-operations',path:'/v1/appointments',methods:['GET'],roles:customer},
    {service:'service-operations',path:'/v1/appointments/context',methods:['GET'],roles:customer},
    {service:'service-operations',path:'/v1/appointments/business',methods:['GET'],roles:staff},
    {service:'service-operations',path:'/v1/appointments/commands',methods:['POST'],roles:signedIn,maxBodyBytes:4096},
    {service:'service-operations',path:'/v1/appointments/operations/:id',methods:['GET'],roles:signedIn},
  ],slots:[]
} satisfies Registration;
