/**
 * The browser floors in docs/frontend-rules.md, read one way for every reader:
 * web/scripts/browser-projects.test.mjs holds the table to the browser list and
 * the suite's projects, and the capabilities record in a11y/axe.spec.ts holds
 * each run's engine version to the floors of the browsers that engine stands
 * for.
 */

/** One row of the browser floors table: the browser, its floor, its browser list entry and the projects that run it. */
export type BrowserFloor = { browser: string; floor: string; entry: string; runs: string[] };

/** Which browser list names stand for each engine the suite runs. */
export const ENGINE_BROWSERS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  chromium: Object.freeze(['Chrome', 'Edge']),
  webkit: Object.freeze(['Safari', 'iOS']),
});

/** The rulebook's browser floors table: one row per browser with its browser list entry and the projects that run it. */
export function rulebookFloors(law: string): BrowserFloor[] {
  const section = law.split(/^### Browser floors$/m)[1]?.split(/^#{2,3} /m)[0] ?? '';
  return [...section.matchAll(/^\| ([^|]+?) \| (\d+(?:\.\d+)?) \| `([^`]+)` \| ([^|]*?) \|$/gm)].map(([, browser, floor, entry, runs]) => ({
    browser,
    floor,
    entry,
    runs: [...runs.matchAll(/`([^`]+)`/g)].map(([, name]) => name),
  }));
}

/** A version's numeric parts, major first; a part that is not a number reads as zero. */
const parts = (version: string) => version.split('.').map((part) => Number.parseInt(part, 10) || 0);

/** Whether `version` is `floor` or newer, part by part, a missing part reading as zero. */
export function versionAtLeast(version: string, floor: string): boolean {
  const have = parts(version), need = parts(floor);
  for (let at = 0; at < Math.max(have.length, need.length); at += 1) {
    const difference = (have[at] ?? 0) - (need[at] ?? 0);
    if (difference) return difference > 0;
  }
  return true;
}

/**
 * The lowest floor among the browsers an engine stands for, or null when the
 * engine stands for no browser or the table names none of its browsers. The
 * engine's version is held to it as Playwright reports it: Chromium reports the
 * Chrome release it is built from, and WebKit the Safari release its build
 * tracks, so both read on the floors' own numbering.
 */
export function engineFloor(floors: BrowserFloor[], engine: string): string | null {
  const own = floors.filter(({ browser }) => ENGINE_BROWSERS[engine]?.includes(browser)).map(({ floor }) => floor);
  return own.reduce<string | null>((lowest, floor) => (lowest === null || versionAtLeast(lowest, floor) ? floor : lowest), null);
}
