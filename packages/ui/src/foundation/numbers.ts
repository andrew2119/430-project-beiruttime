type Locale = 'en'|'ar';
type NumberOptions = Omit<Intl.NumberFormatOptions,'numberingSystem'>;
/** Digit shape is a product contract, not an ICU or browser default. */
export function numberFormatter(locale:Locale,options:NumberOptions = {}) {return new Intl.NumberFormat(locale,{...options,numberingSystem:locale === 'ar' ? 'arab' : 'latn'});}
export function formatNumber(value:number|bigint|null|undefined,locale:Locale,options?:NumberOptions,missing = '—'):string {
  if (value == null || typeof value === 'number' && !Number.isFinite(value)) return missing;
  return (options ? numberFormatter(locale,options) : formatters(locale).number).format(value);
}
export type CountWords = Record<Intl.LDMLPluralRule,string>;
const formats = new Map<Locale,{number:Intl.NumberFormat; plural:Intl.PluralRules; decimal:string; digits:string[]}>();
function formatters(locale:Locale) {
  let found = formats.get(locale);
  if (!found) {const number = numberFormatter(locale), integer = numberFormatter(locale,{useGrouping:false});found = {number,plural:new Intl.PluralRules(locale),decimal:number.formatToParts(1.1).find(part=>part.type === 'decimal')?.value ?? '.',digits:Array.from({length:10},(_,digit)=>integer.format(digit))};formats.set(locale,found);}
  return found;
}
export function formatCount(value:number|null|undefined,locale:Locale,words:CountWords,missing:string):string {
  if (value == null || !Number.isSafeInteger(value) || value < 0) return missing;
  const {number,plural} = formatters(locale);return words[plural.select(value)].replaceAll('{count}',number.format(value));
}
/** Decimal strings stay exact, including values beyond safe floating-point
 * precision. The caller supplies currency words and the missing-value label. */
export function formatAmount(value:string|null|undefined,locale:Locale,currency:string,missing:string):string {
  const match = value?.match(/^(\d+)(?:\.(\d{1,2}))?$/);if (!match) return missing;
  const {number,decimal,digits} = formatters(locale), fraction = (match[2] ?? '').padEnd(2,'0').replace(/\d/g,digit=>digits[Number(digit)]);
  return `${number.format(BigInt(match[1]))}${decimal}${fraction} ${currency}`;
}
type Instant = string|number|Date|null|undefined;
const beirutDates = new Map<string,Intl.DateTimeFormat>();
function instant(value:Instant):number|null {
  if (value == null || value === '') return null;
  const time = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(time) ? time : null;
}
/** One date and time shape for every page: "Mon 30 Nov, 4:50 AM (Beirut)".
 * The pieces come from formatToParts so the order and separators never drift
 * between browsers. The caller supplies the zone word; a missing value shows the
 * same mark as a missing number unless the caller names another label. */
export function formatBeirutDateTime(value:Instant,locale:Locale,zone:string,missing = formatNumber(null,locale),options:{weekday?:boolean} = {}):string {
  const time = instant(value);if (time == null) return missing;
  const weekday = options.weekday ?? true, key = `${locale}:${weekday}`;
  let format = beirutDates.get(key);
  if (!format) {format = new Intl.DateTimeFormat(locale === 'ar' ? 'ar' : 'en-US',{timeZone:'Asia/Beirut',numberingSystem:locale === 'ar' ? 'arab' : 'latn',calendar:'gregory',...(weekday ? {weekday:'short' as const} : {}),day:'numeric',month:'short',hour:'numeric',minute:'2-digit',hourCycle:'h12'});beirutDates.set(key,format);}
  const parts = Object.fromEntries(format.formatToParts(time).map(part=>[part.type,part.value])) as Partial<Record<Intl.DateTimeFormatPartTypes,string>>;
  const day = `${weekday ? `${parts.weekday} ` : ''}${parts.day} ${parts.month}`, clock = `${parts.hour}:${parts.minute} ${parts.dayPeriod}`;
  return `${day}${locale === 'ar' ? '،' : ','} ${clock}${zone ? ` (${zone})` : ''}`;
}
/** Time left before a deadline in whole units, each rounded down: days from
 * two days, hours from one hour, otherwise minutes. The last minute reads as
 * one minute rather than zero while any time is left. Null once the deadline
 * has passed or is unreadable. */
export function formatTimeLeft(deadline:Instant,now:Instant,locale:Locale):string|null {
  const end = instant(deadline), start = instant(now);if (end == null || start == null || end <= start) return null;
  const minutes = Math.floor((end - start) / 60000), hours = Math.floor(minutes / 60);
  const [unit,count] = hours >= 48 ? ['day',Math.floor(hours / 24)] as const : hours >= 1 ? ['hour',hours] as const : ['minute',Math.max(1,minutes)] as const;
  return numberFormatter(locale,{style:'unit',unit,unitDisplay:'long'}).format(count);
}
