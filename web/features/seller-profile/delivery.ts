import sellerRegistration from './delivery-contract.json';
export { sellerRegistration };

export const sellerDelivery = {
 route: sellerRegistration.route,
 read: sellerRegistration.read,
 key: ['subject_id', 'page', 'operation_id'],
 warming: 'first page on a glance or an open of a seller link',
 retainedAnswers: 'held for the access scope; shown while read again',
 refreshContent: 'read again on an in-place access change or when shown again',
 placeholder: 'the route loading frame, then PageLoading inside the real header',
 arrival: 'root shell; no additional motion',
 firstFrame: 'root theme and direction',
 proof: 'owed',
} as const;
