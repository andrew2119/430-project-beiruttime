import type { Notice } from '@contracts/contracts-comms/inbox';

type EmailWords = {
  title:string;lead:string;notSent:string;recorded:string;language:string;subject:string;closing:string;
  /** A case notice also goes to the person assigned to review it, so its email claims no owner. */
  caseSubject:string;
  body:Record<Notice['kind'],string>;
  empty:string;emptyBody:string;back:string;linkBody:string;link:string;
};

/** The words of the sample emails and their page. An email never names an amount, a person or a watch, and
 * says what happened when it was recorded: the current state is on the record it opens. */
export const emailCopy:Record<'en'|'ar',EmailWords> = {
  en: {
    title: 'Email notices', lead: 'Sample emails for the notices in your inbox, in English and Arabic. None of them was sent.',
    notSent: 'Sample email, not sent', recorded: 'Recorded', language: 'English', subject: 'Subject',
    closing: 'Sign in to see the current record. This message gives no permission and confirms no payment.',
    caseSubject: 'A case has an update',
    body: {
      quote_ready: 'A fee preview was prepared for you.', bid_accepted: 'Your bid was recorded.',
      outbid: 'Another bid went higher than yours.', reservation_ready: 'A reservation was prepared for you.',
      payment_required: 'A payment was requested on your reservation.', case_update: 'A case or review you take part in received an update.',
      offer_received: 'A buyer made an offer on your watch.', offer_accepted: 'The seller accepted your offer.',
      offer_declined: 'The seller declined your offer.', offer_countered: 'The seller answered your offer with a counter price.',
    },
    empty: 'No email notices yet', emptyBody: 'Each notice in your inbox shows here as a sample email.', back: 'Back to inbox',
    linkBody: 'Read your notices as sample emails in English and Arabic. No email is sent.', link: 'Open email notices',
  },
  ar: {
    title: 'إشعارات البريد', lead: 'نماذج بريدية لإشعارات صندوقك، بالإنجليزية والعربية. لم تُرسل أي منها.',
    notSent: 'رسالة تجريبية لم تُرسل', recorded: 'وقت التسجيل', language: 'العربية', subject: 'الموضوع',
    closing: 'سجّل الدخول لمراجعة السجل الحالي. لا تمنح هذه الرسالة أي صلاحية ولا تؤكّد أي دفع.',
    caseSubject: 'تحديث في قضية',
    body: {
      quote_ready: 'أُعدّت لك معاينة رسوم.', bid_accepted: 'سُجّلت مزايدتك.',
      outbid: 'قُدّمت مزايدة أعلى من مزايدتك.', reservation_ready: 'أُعدّ لك حجز.',
      payment_required: 'طُلبت دفعة على حجزك.', case_update: 'أُضيف تحديث إلى قضية أو مراجعة تشارك فيها.',
      offer_received: 'قدّم مشترٍ عرضًا على ساعتك.', offer_accepted: 'قبل البائع عرضك.',
      offer_declined: 'رفض البائع عرضك.', offer_countered: 'ردّ البائع على عرضك بسعر مقابل.',
    },
    empty: 'لا توجد إشعارات بريدية بعد', emptyBody: 'يظهر هنا كل إشعار في صندوقك كرسالة بريد تجريبية.', back: 'العودة إلى الصندوق',
    linkBody: 'اقرأ إشعاراتك كرسائل بريد تجريبية بالإنجليزية والعربية. لا يُرسل أي بريد.', link: 'فتح إشعارات البريد',
  },
};
