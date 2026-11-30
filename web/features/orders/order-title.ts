import type { Order } from '@contracts/contracts-orders/allocation';

/** A care job is paid for on the customer's own watch, which has no public listing and so no public name. */
export function orderTitle(name:string|undefined,kind:Order['order_kind'],words:{watch:string;serviceJob:string;customizationJob:string}) {
  return name??(kind==='service_job'?words.serviceJob:kind==='customization_job'?words.customizationJob:words.watch);
}
