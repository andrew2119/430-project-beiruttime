import en from '../features/withdrawal/en.json';
import ar from '../features/withdrawal/ar.json';
import paymentEn from '../features/payments/en.json';
import paymentAr from '../features/payments/ar.json';
import {connectedCopy} from '../features/buy-now/connected-copy';
import '../features/withdrawal/styles.css';
import '../features/payments/styles.css';
const sellers=['private_seller','dealer','brand'] as const;
export default {
  lane:'L13',namespace:'winner-withdrawal-payment',
  routes:[{path:'/seller/withdrawals',roles:[...sellers],area:'seller'},{path:'/operations/payouts',roles:['operator'],area:'operator'}],
  navigation:[{id:'l13-withdrawals',href:'/seller/withdrawals',label:{en:'Withdrawals',ar:'سحب الإعلانات'},roles:[...sellers],area:'seller',order:44},
    {id:'operations-payouts',href:'/operations/payouts',label:{en:'Payouts',ar:'الدفعات'},order:77,area:'operator',roles:['operator']}],
  dictionaries:{en:{...en,...Object.fromEntries(Object.entries(paymentEn).map(([k,v])=>['payment_'+k,v])),...Object.fromEntries(Object.entries(connectedCopy.en).map(([k,v])=>['checkout_'+k,v]))},ar:{...ar,...Object.fromEntries(Object.entries(paymentAr).map(([k,v])=>['payment_'+k,v])),...Object.fromEntries(Object.entries(connectedCopy.ar).map(([k,v])=>['checkout_'+k,v]))}},
  gateway:[
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/checkout-context',methods:['GET'],roles:['buyer']},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/exact-reservations',methods:['POST'],roles:['buyer']},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/orders/:id/checkout',methods:['GET'],roles:['buyer']},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/orders/:id/payment-method',methods:['POST'],roles:['buyer']},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/orders/:id/payment-attempts',methods:['POST'],roles:['buyer']},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/payment-attempts/:id/simulate',methods:['POST'],roles:['buyer']},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/orders/:id/journal',methods:['GET'],roles:['buyer',...sellers]},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/orders/:id/record',methods:['GET'],roles:['buyer',...sellers]},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/orders/:id/changes',methods:['GET','POST'],roles:['buyer',...sellers]},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/order-changes',methods:['GET'],roles:['buyer',...sellers]},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/order-changes/:id/answer',methods:['POST'],roles:['buyer',...sellers]},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/receipts',methods:['GET'],roles:['buyer',...sellers]},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/releases/reviewable',methods:['GET'],roles:['buyer']},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/sellers/:id/completed-sales',methods:['GET'],roles:['public']},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/releases/assigned',methods:['GET'],roles:['operator']},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/releases/:id',methods:['GET'],roles:['operator']},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/releases',methods:['POST'],roles:['operator']},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/releases/operations/:id',methods:['GET'],roles:['operator']},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/releases/operations/:id/recover',methods:['POST'],roles:['operator']},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/refunds',methods:['GET'],roles:['buyer','operator']},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/refunds/:id',methods:['POST'],roles:['operator']},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/payout-recipients',methods:['GET','POST'],roles:[...sellers]},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/payout-recipients/operations/:id',methods:['GET'],roles:[...sellers]},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/payouts',methods:['GET'],roles:['buyer',...sellers]},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/order-handovers',methods:['GET'],roles:['buyer',...sellers]},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/order-handovers/:id',methods:['GET'],roles:['buyer',...sellers]},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/order-handovers/:id/handovers',methods:['POST'],roles:[...sellers]},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/order-handovers/:id/buyer-receipts',methods:['POST'],roles:['buyer']},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/order-returns',methods:['GET'],roles:['buyer','operator',...sellers]},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/order-returns/:id',methods:['GET'],roles:['buyer','operator',...sellers]},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/order-returns/:id/requests',methods:['POST'],roles:['buyer']},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/order-returns/:id/decisions',methods:['POST'],roles:['operator']},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/order-returns/:id/receipts',methods:['POST'],roles:[...sellers]},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'catalog',path:'/v1/seller/listings/:id/pause',methods:['POST'],roles:[...sellers]},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'catalog',path:'/v1/seller/listings/:id/resume',methods:['POST'],roles:[...sellers]},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'catalog',path:'/v1/seller/listings/:id/relist',methods:['POST'],roles:[...sellers]},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'catalog',path:'/v1/me/withdrawals',methods:['GET'],roles:[...sellers]},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'catalog',path:'/v1/listings/:id/withdrawals',methods:['POST'],roles:[...sellers]},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'catalog',path:'/v1/listings/:id/withdrawals/current',methods:['GET'],roles:[...sellers]},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'auction',path:'/v1/auctions/:id/result',methods:['GET'],roles:['public']},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'auction',path:'/v1/auctions/:id/my-result',methods:['GET'],roles:['buyer']},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'auction',path:'/v1/auctions/:id/fixed-end-result',methods:['GET'],roles:['public']},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'auction',path:'/v1/auctions/:id/my-fixed-end-result',methods:['GET'],roles:['buyer']},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/cancellations',methods:['POST'],roles:['buyer','operator']},
    {maxBodyBytes:65536,maxResponseBytes:262144,service:'orders',path:'/v1/cancellations/operations/:id',methods:['GET'],roles:['buyer','operator']},
  ],
  slots:[{id:'l13-auction-winner',target:'watch.detail',load:()=>import('../features/buy-now/winner-slot')}]
} satisfies import('../registry-types').Registration;
