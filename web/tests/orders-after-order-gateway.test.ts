import {expect,test} from 'vitest';
import registration from '../registrations/L13';

// The receipts page answered 404 because the web server did not pass its read through.
test('the web server passes every after-order read through to Orders',()=>{
 const reads=registration.gateway.filter(route=>route.service==='orders'&&(route.methods as readonly string[]).includes('GET')).map(route=>route.path);
 expect(reads).toEqual(expect.arrayContaining(['/v1/receipts','/v1/releases/reviewable','/v1/refunds','/v1/payouts','/v1/order-handovers','/v1/order-handovers/:id']));
});
