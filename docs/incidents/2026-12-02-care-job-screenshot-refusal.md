# Care job screenshot refused by the browser, 2026-12-02

## What failed
The browser spec `web/tests/browser/findings/care-job-pages.spec.ts`, line 141, failed once.
The test is "a shop on repair quotes is led to its requests in ar dark".
The error was `page.screenshot: Protocol error (Page.captureScreenshot): Unable to capture screenshot`.
The call log ended at "fonts loaded".
The call was made at `web/tests/browser/visual/shot.ts` line 25.

## Where it happened
It happened in the Frontend gate run 46825368528 on main 4529d831b, the first attempt.
The job was 143269625795, chromium shard 3 of 6, in the step that runs the shard's share of the specs.
It was the only failure in that shard (617 tests, 2 workers) and it came early in the run.

## What the trace shows
The trace came from the failed shard's failure artifact.
Every read the page makes had finished 55 ms before the capture began.
The page was settled, with no loading or busy state in its snapshot.
The page holds a heading, tabs and one card, so it was exactly as tall as the 900 px window and had nothing left to grow.
The browser refused the capture in 12 ms.

## Repeats
- https://github.com/andrew2119/430-project-beiruttime/actions/runs/46829803139: the whole spec file, forty times each, 1240 tests, all passed (160 of them shop tests).
- https://github.com/andrew2119/430-project-beiruttime/actions/runs/46832643738: the shop name read held back 1.5 s in 160 rounds, one per language and colour theme, forty each.
  Height stayed 900 to 900, the text did not change, and every capture succeeded.
  This was the forced race, and it did not fail.
- https://github.com/andrew2119/430-project-beiruttime/actions/runs/46836532491: chromium shard 3 of 6 run six times as the gate runs it (617 tests, 2 workers).
  All six rounds passed.

## Conclusion
This was a one-time refusal inside the browser engine.
The page was settled and the test did nothing wrong, so no wait, retry or change to the test was made.

## Standing rule
A second occurrence of this refusal, in this spec or in any other screenshot, is treated as real.
Compare the two traces and fix it by its root cause.
