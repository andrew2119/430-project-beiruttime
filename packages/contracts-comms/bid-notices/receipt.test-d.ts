import type { BidNoticeReceipt } from './index';

type Assert<T extends true> = T;
type Common = {
  event_id: string;
  notice_id: string;
  auction_id: string;
  sequence: number;
  revision: number;
  kind: 'bid_accepted' | 'outbid';
};
type Pending = Common & { inbox_id: null; available_at: null };
type Available = Common & { inbox_id: string; available_at: string };
export type ReceiptRequiresPairedAvailability = Assert<
  BidNoticeReceipt extends Pending | Available
    ? [Pending | Available] extends [BidNoticeReceipt]
      ? Exclude<keyof BidNoticeReceipt, keyof Pending> extends never ? true : false
      : false
    : false
>;
