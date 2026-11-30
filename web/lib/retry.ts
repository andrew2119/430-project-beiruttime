/** One read a retry can ask again for. */
export type Retryable = {isError:boolean; refetch:() => Promise<unknown>};

/** A retry asks again only for the answers that failed; the answers that arrived stay as they are.
 * When none of the reads failed (the trouble was a write), every read is asked again so the page shows the latest. */
export function retryFailed(...reads:Retryable[]):Promise<unknown[]> {
  const failed = reads.filter(read => read.isError);
  return Promise.all((failed.length ? failed : reads).map(read => read.refetch()));
}
