import type { Binding, Command, Purpose, Visit, VisitSummary } from '@contracts/contracts-service/appointments';

/** One in-memory immutable request survives an uncertain response, so a retry cannot book twice. */
export class VisitCommand {
  pending:Command|null = null;
  begin(command:Command) {
    if (this.pending) return this.pending;
    this.pending = Object.freeze({...command});
    return this.pending;
  }
  acknowledge(visit:Visit) {
    if (!this.pending || visit.operation_id !== this.pending.operation_id || visit.appointment_id !== this.pending.appointment_id) {
      throw new Error('operation_mismatch');
    }
    this.pending = null;
  }
  reject() { this.pending = null; }
  clear() { this.pending = null; }
}

export type Wanted = {purpose:Purpose;date:string;time:string;minutes:number;instant:string|null};

/** A new time: a first request, or another time for a visit the customer already has. */
export function askCommand(binding:Binding,wanted:Wanted,visit:VisitSummary|null,id:()=>string):Command {
  return {...binding,schema_version:'appointments.v1',operation_id:id(),appointment_id:visit?.appointment_id ?? id(),
    expected_revision:visit?.revision ?? 0,kind:visit ? 'reschedule' : 'request',purpose:wanted.purpose,
    civil_time:`${wanted.date}T${wanted.time}`,timezone:'Asia/Beirut',selected_instant:wanted.instant,
    repeated_time_confirmed:wanted.instant !== null,duration_minutes:wanted.minutes};
}

/** True once the visit being moved is no longer what the customer opened. */
export function movedOn(opened:VisitSummary,listed:readonly VisitSummary[]) {
  const now = listed.find(item=>item.appointment_id === opened.appointment_id);
  return !now || now.state === 'cancelled' || now.revision !== opened.revision;
}

/** Confirming or cancelling repeats exactly the visit that was on screen, so a changed visit is refused. */
export function answerCommand(visit:VisitSummary,actor:string,kind:'confirm'|'cancel',id:()=>string):Command {
  return {schema_version:'appointments.v1',operation_id:id(),appointment_id:visit.appointment_id,
    expected_revision:visit.revision,kind,subject_id:visit.subject_id,watch_id:visit.watch_id,actor_id:actor,
    organization_id:visit.organization_id,source_revision:visit.source_revision,policy_revision:visit.policy_revision,
    assignment_revision:visit.assignment_revision,quote_id:visit.quote_id,quote_revision:visit.quote_revision,
    purpose:visit.purpose,civil_time:visit.civil_time,timezone:'Asia/Beirut',
    selected_instant:visit.repeated_time_confirmed ? visit.instant : null,
    repeated_time_confirmed:visit.repeated_time_confirmed,duration_minutes:visit.duration_minutes};
}
