const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The short form of a record's reference, one a person can read aloud and
 * compare between two screens. Anything that is not a full reference is shown as
 * written. */
export function shortReference(value: string) {
  return UUID.test(value) ? value.slice(0, 8).toUpperCase() : value;
}
