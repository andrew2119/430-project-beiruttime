type Locale = 'en'|'ar';
type NumberOptions = Omit<Intl.NumberFormatOptions,'numberingSystem'>;
/** Digit shape is a product contract, not an ICU or browser default. */
export function numberFormatter(locale:Locale,options:NumberOptions = {}) {return new Intl.NumberFormat(locale,{...options,numberingSystem:locale === 'ar' ? 'arab' : 'latn'});}
/** Whole numbers, money and dates are written from these shapes, never from the
 * runtime's locale data, so they read the same in every browser. */
const SHAPES:Record<Locale,{digits:string; group:string; decimal:string; minus:string}> = {
  en:{digits:'0123456789',group:',',decimal:'.',minus:'-'},
  ar:{digits:'٠١٢٣٤٥٦٧٨٩',group:'٬',decimal:'٫',minus:'\u061c-'},
};
/** Latin digits written in the language's own digit shape. */
function digitsOf(text:string,locale:Locale) {return text.replace(/[0-9]/g,digit=>SHAPES[locale].digits[Number(digit)]);}
/** A whole number with its thousands grouped, exact at any size. */
function whole(value:bigint,locale:Locale) {
  const {group,minus} = SHAPES[locale], size = String(value < 0n ? -value : value);
  return `${value < 0n ? minus : ''}${digitsOf(size.replace(/\B(?=(?:\d{3})+$)/g,group),locale)}`;
}
export function formatNumber(value:number|bigint|null|undefined,locale:Locale,options?:NumberOptions,missing = '—'):string {
  if (value == null || typeof value === 'number' && !Number.isFinite(value)) return missing;
  if (!options && (typeof value === 'bigint' || Number.isInteger(value))) return whole(BigInt(value),locale);
  return numberFormatter(locale,options).format(value);
}
export type CountWords = Record<Intl.LDMLPluralRule,string>;
const plurals = new Map<Locale,Intl.PluralRules>();
export function formatCount(value:number|null|undefined,locale:Locale,words:CountWords,missing:string):string {
  if (value == null || !Number.isSafeInteger(value) || value < 0) return missing;
  let plural = plurals.get(locale);
  if (!plural) plurals.set(locale,plural = new Intl.PluralRules(locale));
  return words[plural.select(value)].replaceAll('{count}',whole(BigInt(value),locale));
}
/** Decimal strings stay exact, including values beyond safe floating-point
 * precision: an optional sign, always two decimals, and the currency code after
 * the number. Zeros written past the cents are dropped; a finer amount is never
 * rounded, it reads as missing. The caller supplies the missing-value label. */
export function formatAmount(value:string|null|undefined,locale:Locale,currency:string,missing:string):string {
  const match = value?.match(/^(-?)(\d+)(?:\.(\d{1,4}))?$/);if (!match || /[1-9]/.test((match[3] ?? '').slice(2))) return missing;
  const {decimal,minus} = SHAPES[locale], cents = (match[3] ?? '').slice(0,2).padEnd(2,'0');
  return `${match[1] && /[1-9]/.test(match[2] + cents) ? minus : ''}${whole(BigInt(match[2]),locale)}${decimal}${digitsOf(cents,locale)} ${currency}`;
}

/** The one money form in both languages: exact minor units, two decimals and
 * the currency code after the number ("2,100.00 USD", "٢٬١٠٠٫٠٠ USD"). */
export function formatMoney(minor:number|bigint|null|undefined,currency:string,locale:Locale,missing = '—'):string {
  if (minor == null || typeof minor === 'number' && !Number.isSafeInteger(minor) || !/^[A-Z]{3}$/.test(currency)) return missing;
  const value = BigInt(minor), size = value < 0n ? -value : value;
  return formatAmount(`${value < 0n ? '-' : ''}${size / 100n}.${String(size % 100n).padStart(2,'0')}`,locale,currency,missing);
}

const ZONE = 'Asia/Beirut';
type DateOptions = Omit<Intl.DateTimeFormatOptions,'numberingSystem'|'timeZone'|'calendar'>;
/** A Beirut date or time in a page's own shape, written in the same digits as
 * its numbers and money: Arabic digits and Levantine month names in Arabic,
 * Western digits in English. */
export function dateFormatter(locale:Locale,options:DateOptions) {return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-LB' : 'en-US',{...options,timeZone:ZONE,calendar:'gregory',numberingSystem:locale === 'ar' ? 'arab' : 'latn'});}
const calendarDays = new Map<string,Intl.DateTimeFormat>();
/** A calendar day ("2026-12-05", read as the start of that day in UTC) in a
 * page's own shape, in the same digits as its numbers. The day is a date, not
 * an instant, so it is written in UTC and never shifts with a time zone. */
export function formatCalendarDay(time:number,locale:Locale,options:DateOptions):string {
  const key = `${locale}:${JSON.stringify(options)}`;
  let format = calendarDays.get(key);
  if (!format) {format = new Intl.DateTimeFormat(locale === 'ar' ? 'ar' : 'en-US',{...options,timeZone:'UTC',calendar:'gregory',numberingSystem:locale === 'ar' ? 'arab' : 'latn'});calendarDays.set(key,format);}
  return format.format(time);
}
const MONTHS:Record<Locale,readonly string[]> = {
  en:['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'],
  ar:['كانون الثاني','شباط','آذار','نيسان','أيار','حزيران','تموز','آب','أيلول','تشرين الأول','تشرين الثاني','كانون الأول'],
};
const HALVES:Record<Locale,readonly [string,string]> = {en:['AM','PM'],ar:['ص','م']};
const ZONE_LABEL:Record<Locale,string> = {en:'Beirut',ar:'بتوقيت بيروت'};
const COMMA:Record<Locale,string> = {en:',',ar:'،'};
/** Beirut wall-clock fields only; every word and digit shape is ours, so the
 * output is identical in every browser and runtime. */
let wallClock:Intl.DateTimeFormat|undefined;
export type Moment = string|number|Date;
type Civil = {year:number; month:number; day:number; hour?:number; minute?:number};
function civil(value:Moment|null|undefined):Civil|null {
  if (value == null || value === '') return null;
  if (typeof value === 'string') {
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    // A calendar date names a day, not an instant: it never shifts by zone.
    if (day) {const [year,month,date] = day.slice(1).map(Number), check = new Date(Date.UTC(year,month - 1,date));return check.getUTCMonth() === month - 1 && check.getUTCDate() === date ? {year,month,day:date} : null;}
  }
  // Microsecond stamps are cut to milliseconds, which every engine parses.
  const time = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value.replace(/(\.\d{3})\d+/,'$1'));
  if (!Number.isFinite(time)) return null;
  wallClock ??= new Intl.DateTimeFormat('en-US',{timeZone:ZONE,year:'numeric',month:'numeric',day:'numeric',hour:'numeric',minute:'numeric',hourCycle:'h23',numberingSystem:'latn'});
  const parts = Object.fromEntries(wallClock.formatToParts(time).map(part=>[part.type,part.value]));
  return {year:Number(parts.year),month:Number(parts.month),day:Number(parts.day),hour:Number(parts.hour) % 24,minute:Number(parts.minute)};
}
function calendar({year,month,day}:Civil,locale:Locale) {return `${digitsOf(String(day),locale)} ${MONTHS[locale][month - 1]} ${digitsOf(String(year),locale)}`;}
/** The one date form: "29 Nov 2026", "٢٩ تشرين الثاني ٢٠٢٦". Instants read as their Beirut day. */
export function formatDate(value:Moment|null|undefined,locale:Locale,missing = '—'):string {
  const found = civil(value);return found ? calendar(found,locale) : missing;
}
/** The one date and time form, always in Beirut and always labelled:
 * "29 Nov 2026, 4:50 AM Beirut", "٢٩ تشرين الثاني ٢٠٢٦، ٤:٥٠ ص بتوقيت بيروت".
 * A calendar date without a time reads as the date alone. */
export function formatDateTime(value:Moment|null|undefined,locale:Locale,missing = '—'):string {
  const found = civil(value);if (!found) return missing;
  if (found.hour == null || found.minute == null) return calendar(found,locale);
  const hour = found.hour % 12 || 12, minute = String(found.minute).padStart(2,'0');
  return `${calendar(found,locale)}${COMMA[locale]} ${digitsOf(`${hour}:${minute}`,locale)} ${HALVES[locale][found.hour < 12 ? 0 : 1]} ${ZONE_LABEL[locale]}`;
}

/** The first instant of a Beirut calendar day given as `YYYY-MM-DD`, as a UTC stamp; null for anything else.
 * On the day the clocks go forward over midnight, the day starts at one o'clock. */
export function beirutDayStart(day:string):string|null {
  const found = /^\d{4}-\d{2}-\d{2}$/.test(day) ? civil(day) : null;
  if (!found) return null;
  for (const ahead of [3,2]) {
    const instant = Date.UTC(found.year,found.month - 1,found.day) - ahead * 3600000;
    const there = civil(instant);
    if (there && there.day === found.day) return new Date(instant).toISOString().replace('.000Z','Z');
  }
  return null;
}

/** Known Lebanese place names in both languages, with the common other
 * spellings a person types; anything else is shown exactly as written. */
const PLACES:readonly (readonly [en:string,ar:string,...other:string[]])[] = [
  ['Beirut','بيروت'],['Tripoli','طرابلس'],['Sidon','صيدا','Saida'],['Tyre','صور','Sour','Sur'],
  ['Jounieh','جونية','Jounie'],['Byblos','جبيل','Jbeil'],['Zahle','زحلة','Zahleh'],['Baalbek','بعلبك'],
  ['Batroun','البترون'],['Nabatieh','النبطية','Nabatiyeh'],['Aley','عاليه'],['Broummana','برمانا','Brummana'],
  ['Antelias','أنطلياس'],['Dbayeh','ضبية'],['Baabda','بعبدا'],
];
const placeKey = (text:string) => text.trim().toLocaleLowerCase('en');
let placeIndex:Map<string,readonly [string,string]>|undefined;
/** A known place in the reader's language: "Beirut" reads "بيروت" in Arabic. */
export function placeName(value:string|null|undefined,locale:Locale,missing = '—'):string {
  if (value == null || value.trim() === '') return missing;
  placeIndex ??= new Map(PLACES.flatMap(([en,ar,...other])=>[en,ar,...other].map(name=>[placeKey(name),[en,ar] as const])));
  const known = placeIndex.get(placeKey(value));
  return known ? known[locale === 'ar' ? 1 : 0] : value;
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
