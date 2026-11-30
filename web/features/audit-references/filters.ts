import { beirutDayStart } from '@beirut-time/ui/foundation';
import type { AuditQuery, Outcome } from '@contracts/contracts-comms/audit-references';
export type Filters = {organization:string;actor:string;resource:string;outcome:string;after:string;before:string;operation:string};
export const emptyFilters:Filters = {organization:'',actor:'',resource:'',outcome:'',after:'',before:'',operation:''};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
export function queryFrom(filters:Filters):AuditQuery|null {
  const {organization,actor,resource,outcome,after,before,operation} = filters;
  if (![organization,operation].every(id=>uuid.test(id)) || [actor,resource].some(id=>id!==''&&!uuid.test(id)) ||
    ![after,before].every(value=>instant.test(value)&&Number.isFinite(Date.parse(value))) ||
    Date.parse(before)<=Date.parse(after) || Date.parse(before)-Date.parse(after)>31*86400000 ||
    !['','accepted','denied','pending','cancelled'].includes(outcome)) return null;
  return {schema_version:'audit-references.v1',operation_id:operation,organization_id:organization,
    ...(actor?{actor_id:actor}:{}),...(resource?{resource_id:resource}:{}),...(outcome?{outcome:outcome as Outcome}:{}),
    after,before,offset:0,limit:20};
}

export type Period = 'day'|'week'|'month'|'dates';
export type Dates = {from:string;to:string};
const hours = {day:24,week:168,month:720} as const;
// The owners read at most 31 days. Thirty whole Beirut days stay inside that when the clocks go back.
const MOST_DAYS = 30;
const stamp = (time:number) => new Date(time).toISOString().replace('.000Z','Z');

/** The UTC range a period asks for: the last day, week or thirty days up to now, or two Beirut dates with both days included. */
export function periodRange(period:Period,dates:Dates,now:number):{after:string;before:string}|null {
  if (period !== 'dates') {
    return {after:stamp(now - hours[period] * 3600000),before:stamp(now)};
  }
  const after = beirutDayStart(dates.from);
  if (!after || !beirutDayStart(dates.to)) return null;
  const last = Date.parse(`${dates.to}T00:00:00Z`);
  const days = (last - Date.parse(`${dates.from}T00:00:00Z`)) / 86400000 + 1;
  const before = beirutDayStart(new Date(last + 86400000).toISOString().slice(0,10));
  return days >= 1 && days <= MOST_DAYS && before ? {after,before} : null;
}
