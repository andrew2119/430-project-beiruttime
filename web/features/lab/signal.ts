/** The actions a tour step can wait for. Each is sent from the point where the site has just
 * confirmed the action worked, never when the button is pressed. */
export const labActions = [
  'bid-placed',
  'payment-made',
  'offer-sent',
  'offer-answered',
  'report-sent',
  'decision-recorded',
  'inspection-recorded',
  'job-step-saved',
] as const;
export type LabAction = (typeof labActions)[number];

type Hear = (action: LabAction) => void;
const hearing = new Set<Hear>();

/** Tells the demo Lab that an action just worked, so the tour step waiting for it ticks.
 * Only the Lab listens, and it is drawn on the demo copy alone, so anywhere else this does
 * nothing. It carries the action's name only: no record, no person, no amount. */
export function labSignal(action: LabAction) {
  for (const hear of hearing) hear(action);
}

/** Lets the Lab hear actions; returns the call that stops it hearing. */
export function hearLabSignals(hear: Hear): () => void {
  hearing.add(hear);
  return () => { hearing.delete(hear); };
}
