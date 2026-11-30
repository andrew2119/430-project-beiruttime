import { formatBeirutDateTime } from '../../../packages/ui/src/foundation/numbers';

/** Every quarter hour of a day, starting at six in the morning. */
export const TIMES = Array.from({length:96},(_,step)=>{
  const minutes = (360 + step * 15) % 1440;
  return [Math.floor(minutes / 60),minutes % 60].map(part=>String(part).padStart(2,'0')).join(':');
});

/** A clock time written the way the visit cards write it, from a winter day on which every time exists once. */
export function timeLabel(time:string,locale:'en'|'ar') {
  return formatBeirutDateTime(`2027-01-15T${time}:00+02:00`,locale,'',undefined,{weekday:false}).split(/[,،] /)[1];
}
