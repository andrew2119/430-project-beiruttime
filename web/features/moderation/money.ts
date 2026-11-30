import { normalizeDigits } from '@beirut-time/i18n';

export function parseDollars(value:string):number|null {
  const normalized=normalizeDigits(value).replace('٫','.');
  if(!/^\d{1,9}(\.\d{1,2})?$/.test(normalized))return null;
  const [whole,fraction='']=normalized.split('.');
  return Number(whole)*100+Number(fraction.padEnd(2,'0'));
}

export function showDollars(cents:number):string {
  return `${Math.floor(cents/100)}.${String(cents%100).padStart(2,'0')}`;
}
