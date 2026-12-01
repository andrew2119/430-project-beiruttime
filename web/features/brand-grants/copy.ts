export const copy = {
  en: {
    title:'Brand approvals', lead:'Review a quote the buyer accepted, then issue the one-time grant the brand needs to approve or reject the request.',
    denied:'Access denied', deniedBody:'This page needs an operator account. Ask the responsible operator to check your access.',
    signIn:'Open your account', unavailable:'Reviews unavailable', unavailableBody:'The service did not answer. Nothing was changed.',
    loading:'Loading accepted quotes', retry:'Try again',
    listTitle:'Accepted brand quotes', listNote:'You can issue a grant only for a request where you are not the buyer, the assessor or the approver.',
    empty:'No accepted brand quotes', emptyBody:'A quote appears here after the buyer accepts it.',
    request:'Request', quote:'Quote', total:'Accepted total', accepted:'Accepted', expires:'Grant valid until',
    none:'No grant yet', valid:'Grant issued', consumed:'Grant used', revoked:'Grant replaced', expired:'Grant expired',
    issue:'Issue grant', issuing:'Issuing grant', issued:'Grant issued. The brand can now approve or reject this request.',
    notIndependent:'You are the buyer, the assessor or the approver on this request. Another operator must review it.',
    consent:'The buyer has no active consent for this request. Nothing was issued.',
    changed:'The quote or request changed. The list was read again; review the latest details.',
    unconfirmed:'No grant is confirmed. Issue it again; a repeat returns the same grant.',
    older:'Show older accepted quotes'
  },
  ar: {
    title:'موافقات العلامات التجارية', lead:'راجع عرض السعر الذي قبله المشتري، ثم أصدر الإذن الذي يُستخدم مرة واحدة لتوافق العلامة التجارية على الطلب أو ترفضه.',
    denied:'الوصول مرفوض', deniedBody:'تتطلب هذه الصفحة حساب مشغّل. اطلب من المشغّل المسؤول التحقق من صلاحيتك.',
    signIn:'افتح حسابك', unavailable:'المراجعات غير متاحة', unavailableBody:'لم تستجب الخدمة. لم يتغيّر شيء.',
    loading:'جارٍ تحميل عروض الأسعار المقبولة', retry:'إعادة المحاولة',
    listTitle:'عروض أسعار العلامات التجارية المقبولة', listNote:'يمكنك إصدار إذن فقط لطلب لست فيه المشتري ولا المُقيِّم ولا صاحب الموافقة.',
    empty:'لا توجد عروض أسعار مقبولة', emptyBody:'يظهر عرض السعر هنا بعد أن يقبله المشتري.',
    request:'الطلب', quote:'عرض السعر', total:'المبلغ المقبول', accepted:'تاريخ القبول', expires:'الإذن صالح حتى',
    none:'لا يوجد إذن بعد', valid:'تم إصدار الإذن', consumed:'استُخدم الإذن', revoked:'استُبدل الإذن', expired:'انتهت صلاحية الإذن',
    issue:'أصدر الإذن', issuing:'جارٍ إصدار الإذن', issued:'تم إصدار الإذن. يمكن للعلامة التجارية الآن الموافقة على الطلب أو رفضه.',
    notIndependent:'أنت المشتري أو المُقيِّم أو صاحب الموافقة في هذا الطلب. يجب أن يراجعه مشغّل آخر.',
    consent:'لا توجد موافقة سارية من المشتري لهذا الطلب. لم يُصدر شيء.',
    changed:'تغيّر عرض السعر أو الطلب. أُعيدت قراءة القائمة؛ راجع أحدث التفاصيل.',
    unconfirmed:'لم يتأكد إصدار أي إذن. أصدره مرة أخرى؛ التكرار يعيد الإذن نفسه.',
    older:'اعرض عروض الأسعار المقبولة الأقدم'
  }
} as const;
