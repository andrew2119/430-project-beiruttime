import { words } from '../features/brand-assessment/copy';
import '../features/brand-assessment/styles.css';
// No page of its own: the jobs list and the assessment form live on the Official care page that L11 registers.
export default {
  lane:'L17',namespace:'brand-assessment',
  routes:[],
  dictionaries:{en:words.en,ar:words.ar},
  gateway:[
    {service:'service-operations',path:'/v1/brand-assessments/:id',methods:['GET'],roles:['brand']},
    {service:'service-operations',path:'/v1/brand-assessments/:id/operations/:operation',methods:['GET'],roles:['brand']},
    {service:'service-operations',path:'/v1/brand-assessments/:id/commands',methods:['POST'],roles:['brand'],maxBodyBytes:65536},
    {service:'service-operations',path:'/v1/business-jobs',methods:['GET'],roles:['brand','dealer']},
    // Brand staff choose who handles a customization request; Service operations tells Catalog.
    {service:'service-operations',path:'/v1/customization-assignments/:id',methods:['GET','POST'],roles:['brand']}
  ],slots:[]
} satisfies import('../registry-types').Registration;
