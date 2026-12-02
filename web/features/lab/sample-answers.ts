import type { Locale } from '@/lib/i18n';
import type { Bilingual } from './types';

/* Made-up answers for the steps that need typing. The fill button puts them in the boxes of the
 * page the tab is on, and never presses Submit: the presenter does that. Every value is made up;
 * a file is a small DEMO text file created in the browser. A box that cannot be filled this way
 * (a menu the site draws itself, or an amount that depends on the live price) is named in `pick`,
 * with exactly what to choose or type. */

/** How a box is found: by the words of its label (an exact match wins over one that merely
 * contains them), or by a CSS selector where the page gives the box no label of its own. */
type Where = { label: Bilingual; css?: string } | { label?: undefined; css: string };

export type SampleField =
  | (Where & { text: string })
  | (Where & { file: { name: string; body: string } })
  | (Where & { check: true })
  | (Where & { option: Bilingual | 'first' });

export type FillPlan = { fields: readonly SampleField[]; pick?: Bilingual };

const word = (en: string, ar: string): Bilingual => ({ en, ar });
const demoFile = (name: string, what: string) => ({ name, body: `DEMO: ${what}` });

export const fillPlans: Readonly<Record<string, FillPlan>> = {
  'seller-applies': { fields: [
    { label: word('Made-up identity name', 'اسم هوية مختلَق'), text: 'Sample Seller' },
    { label: word('Contact reference', 'مرجع التواصل'), text: 'sample.seller@example.test' },
    { label: word('Made-up payout reference', 'مرجع دفع مختلَق'), text: 'DEMO-PAYOUT-1' },
    { label: word('Made-up identity proof', 'إثبات هوية مختلَق'), css: 'input[name="identity_evidence"]', file: demoFile('identity.txt', 'made up identity proof') },
    { label: word('Made-up proof that you have the watch', 'إثبات مختلَق لحيازة الساعة'), css: 'input[name="possession_evidence"]', file: demoFile('possession.txt', 'made up proof of holding the watch') },
  ] },
  'operator-approves-seller': { fields: [
    { label: word('Decision', 'القرار'), option: word('Approved', 'مقبول') },
    { label: word('Reason for this decision', 'سبب هذا القرار'), text: 'The made-up proof matches the sample seller.' },
  ] },
  'browse-watches': {
    fields: [
      { css: 'input[type="search"]', text: 'sample' },
      { label: word('Minimum price (USD)', 'السعر الأدنى'), text: '1000' },
      { label: word('Maximum price (USD)', 'السعر الأقصى'), text: '50000' },
    ],
    pick: word('Then choose any order under Sort by and press Explore watches.', 'ثم اختر أي ترتيب من «الترتيب» واضغط «استعرض الساعات».'),
  },
  'auction-bid': { fields: [], pick: word('Type a bid a little above the minimum shown, for example the minimum plus 100, then tick the fee box yourself.', 'اكتب مزايدة أعلى قليلًا من الحد الأدنى الظاهر، مثل الحد الأدنى زائد 100، ثم علّم خانة الرسوم بنفسك.') },
  'auction-outbid': { fields: [], pick: word('Type a bid higher than the first buyer’s, for example the highest bid shown plus 200, then tick the fee box yourself.', 'اكتب مزايدة أعلى من مزايدة المشتري الأول، مثل أعلى مزايدة ظاهرة زائد 200، ثم علّم خانة الرسوم بنفسك.') },
  'make-offer': { fields: [], pick: word('Type an offer a little under the asking price shown on the watch.', 'اكتب عرضًا أقل قليلًا من السعر المطلوب الظاهر على الساعة.') },
  'dealer-answers': { fields: [], pick: word('To counter, type a price higher than the one the buyer offered, and press Send a counter price.', 'للرد بسعر مقابل، اكتب سعرًا أعلى من سعر المشتري واضغط «إرسال سعر مقابل».') },
  'business-job-work': { fields: [
    { label: word('Where it is kept', 'مكان حفظها'), text: 'Bench 3, locked cabinet' },
    { label: word('Condition on arrival', 'حالتها عند الوصول'), text: 'Light scratches on the case, runs well' },
    { label: word('What happened', 'ما الذي حدث'), text: 'Opened the case and cleaned the movement.' },
    { label: word('What happens next', 'ما الذي يحدث بعد ذلك'), text: 'Test the timekeeping for two days.' },
  ] },
  'inspections': {
    fields: [
      { label: word('What you found and why', 'ما وجدته وسبب القرار'), text: 'The case, dial and movement match the made-up papers.' },
      { label: word('I examined this watch and the uploaded evidence', 'فحصت هذه الساعة والأدلة المرفوعة'), check: true },
    ],
    pick: word('Upload any small made-up photo or document as the evidence, and choose a result for each check.', 'ارفع أي صورة أو مستند صغير مختلَق كدليل، واختر نتيجة لكل فحص.'),
  },
  'report-listing': { fields: [
    { label: word('Reason', 'السبب'), option: 'first' },
    { label: word('What happened', 'ماذا حدث'), text: 'The dial looks different from the photos (made-up demo report).' },
  ] },
  'operator-handles-report': { fields: [
    { label: word('Decision', 'القرار'), option: 'first' },
    { label: word('Reason for the decision', 'سبب القرار'), text: 'Checked the made-up report for the demo.' },
  ] },
  'buyer-sends-brand-request': { fields: [
    { css: 'input[type="file"]', file: demoFile('consent.txt', 'made up consent for the Lab walk') },
  ] },
  'staff-chooses-brand-people': {
    fields: [],
    pick: word('Under Who handles this request choose Elie Daher for Assesses the request, Rami Haddad for Approves the work, Nadim Azar for Checks the quality and Elie Daher for Steps in if something goes wrong.', 'تحت «من يتولى هذا الطلب» اختر Elie Daher لـ«يقيّم الطلب»، وRami Haddad لـ«يعتمد العمل»، وNadim Azar لـ«يفحص الجودة»، وElie Daher لـ«يتدخل عند أي خلل».'),
  },
  'staff-assesses-brand-request': { fields: [
    { label: word('Feasible', 'قابل للتنفيذ'), option: word('Feasible', 'قابل للتنفيذ') },
    { label: word('Technical limitations', 'القيود الفنية'), text: 'No limits for this made-up request.' },
    { label: word('Lead-time basis', 'أساس مدة التنفيذ'), text: 'Based on the shop’s usual made-up schedule.' },
  ] },
  'staff-sends-brand-quote': { fields: [
    { label: word('Workshop labor', 'عمل الورشة'), text: '150' },
    { label: word('Indicative lead time (days)', 'المدة الاسترشادية بالأيام'), text: '14' },
    { label: word('Warranty terms', 'شروط الضمان'), text: 'Two years on the work done (made-up terms).' },
    { label: word('Modification terms and limits', 'شروط وحدود التعديل'), text: 'Only the agreed changes (made-up terms).' },
    { label: word('Indicative basis, not a valuation', 'أساس استرشادي وليس تقييماً'), text: 'A made-up basis for the demo.' },
  ] },
  'brand-approves-request': { fields: [
    { label: word('Decision reason', 'سبب القرار'), text: 'The made-up request fits the brand’s rules.' },
  ] },
};

const clean = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/** The box for a field on this page, or null. */
function findControl(root: ParentNode, field: SampleField, locale: Locale): Control | null {
  const words = field.label?.[locale];
  if (words) {
    const labels = [...root.querySelectorAll<HTMLLabelElement>('label')].filter(label => !label.closest('.lab'));
    const exact = labels.find(label => clean(label.textContent) === words) ?? labels.find(label => clean(label.textContent).startsWith(words)) ?? labels.find(label => clean(label.textContent).includes(words));
    const control = exact?.control as Control | null | undefined;
    if (control) return control;
    const named = [...root.querySelectorAll<Control>('input, textarea, select')].find(box => !box.closest('.lab') && clean(box.getAttribute('aria-label')).startsWith(words));
    if (named) return named;
  }
  if (field.css) return [...root.querySelectorAll<Control>(field.css)].find(box => !box.closest('.lab')) ?? null;
  return null;
}

/** Sets a value the way typing does, so the page's own listeners (and React) see it. */
function setValue(box: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto = box instanceof HTMLSelectElement ? HTMLSelectElement.prototype : box instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(box, value);
  box.dispatchEvent(new Event('input', { bubbles: true }));
  box.dispatchEvent(new Event('change', { bubbles: true }));
}

function fillOne(box: Control, field: SampleField, locale: Locale): boolean {
  if ('text' in field) {
    if (box instanceof HTMLSelectElement || (box instanceof HTMLInputElement && ['file', 'checkbox', 'radio'].includes(box.type))) return false;
    setValue(box, field.text);
    return true;
  }
  if ('file' in field) {
    if (!(box instanceof HTMLInputElement) || box.type !== 'file') return false;
    const transfer = new DataTransfer();
    transfer.items.add(new File([field.file.body], field.file.name, { type: 'text/plain' }));
    box.files = transfer.files;
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }
  if ('check' in field) {
    if (!(box instanceof HTMLInputElement) || box.type !== 'checkbox') return false;
    if (!box.checked) box.click();
    return true;
  }
  if (!(box instanceof HTMLSelectElement)) return false;
  const options = [...box.options].filter(option => option.value !== '' && !option.disabled);
  const wanted = field.option;
  const choice = wanted === 'first' ? options[0] : options.find(option => clean(option.textContent) === wanted[locale]);
  if (!choice) return false;
  setValue(box, choice.value);
  return true;
}

export type FillResult = { filled: number; missing: Bilingual[] };

/** Fills what this page has of the plan. `missing` lists the boxes it could not find or fill,
 * so the presenter is told what to do by hand instead of being shown a silent half. */
export function fillPage(root: ParentNode, plan: FillPlan, locale: Locale): FillResult {
  const result: FillResult = { filled: 0, missing: [] };
  for (const field of plan.fields) {
    const box = findControl(root, field, locale);
    if (box && fillOne(box, field, locale)) result.filled += 1;
    else result.missing.push(field.label ?? word('a box on this page', 'خانة في هذه الصفحة'));
  }
  return result;
}
