import type { Registration } from '../registry-types';
export default {
  lane:'L19',namespace:'fraud-signals',
  routes:[{path:'/operations/fraud-signals',roles:['operator'],area:'operator'}],
  navigation:[{id:'operations-fraud-signals',href:'/operations/fraud-signals',label:{en:'Fraud signals',ar:'إشارات الاحتيال'},order:76,area:'operator',roles:['operator']}],
  dictionaries:{en:{title:'Fraud signals'},ar:{title:'إشارات الاحتيال'}},
  gateway:[
    {service:'trust',path:'/v1/fraud-signals',methods:['GET'],roles:['operator']},
    {service:'trust',path:'/v1/fraud-signals/cases/:id',methods:['GET'],roles:['operator']},
    {service:'trust',path:'/v1/fraud-signals/operations/:id',methods:['GET'],roles:['operator']},
    {service:'trust',path:'/v1/fraud-signals/scans',methods:['POST'],roles:['operator'],maxBodyBytes:4096}
  ],slots:[]
} satisfies Registration;
