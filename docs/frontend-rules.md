# Beirut Time frontend rules

These rules govern the marketplace in English and Arabic, light and dark, on a computer and a phone.
This file is the one rulebook: [the design contract](design-system.md) describes the shared pieces these rules protect, and [design verification](design-verification.md) records how they were proven in a browser.
A static pass proves only the patterns it measures, not that a page looks or works correctly.
Each change also receives a line-by-line review against every applicable row below.
A rule marked **Review** requires the named review step; it is not an unimplemented automatic guarantee.
The **Skill** column names the design skill to apply when building or reviewing the rule's area.

## Checks

From the repository root, with the pinned package manager:

- `pnpm --filter beirut-time-web lint` runs exactly `cd .. && web/node_modules/.bin/eslint --config web/eslint.config.mjs web packages/ui/src --max-warnings 0` from `web/`. Both application and shared components are included, together with the `bt-design` rules; one warning fails.
- `pnpm --filter beirut-time-web typecheck` checks application and imported shared component types.
- `pnpm --filter beirut-time-web ui:rules` checks production CSS and script in `web/` and `packages/ui/src/`, including shell, features and libraries, then the page, delivery and foundation contracts.
- `pnpm --filter beirut-time-web test:ui-rules` tests the checker, lint threshold, rulebook coverage and worst-case fixtures only.
- `pnpm --filter beirut-time-web one-system` audits buttons, cards, chips, tabs and toggles across every page and shared sheet (BT-UI-73 to BT-UI-78).
- `pnpm --filter beirut-time-web docs:components` checks that every public foundation component has its usage doc (BT-UI-72).
- `pnpm --filter beirut-time-web test:design-rules` tests the `bt-design` lint rules, the one-system audit and the component docs check.
- `pnpm --filter beirut-time-web test:scripts` runs every node test in `web/scripts`, and `test` runs it after the unit and feature tests.
- `pnpm --filter beirut-time-web test:e2e` runs the browser checks in `web/tests/browser`, and `pnpm --filter beirut-time-web a11y` runs only their accessibility scan. They run on the continuous integration browser job, not as a quick local check.

### Browser floors

The marketplace supports the browsers below at the version shown and newer.
`browserslist` in `web/package.json` lists the same floors, so the build compiles for them and no older browser.
Grid, oklch colours, colour mixing and container queries carry layout and colour with no fallback, and every floor supports all four.
The browser suite runs Chromium and WebKit only, in the projects each row names; every run records its engine, its version and those four features, and a run without them fails (`web/tests/browser/a11y/axe.spec.ts`).
A run also fails when its engine's version is below the lowest floor of the browsers that engine stands for: Chromium for Chrome and Edge, WebKit for Safari and iOS (`web/tests/browser/helpers/browser-floors.ts`).
Firefox is supported at its floor and is not run in the browser suite.
`web/scripts/browser-projects.test.mjs` holds this table, the browser list and the suite's projects to one another.

| Browser | Oldest supported | Browser list entry | Run in the browser suite |
|---|---|---|---|
| Chrome | 119 | `Chrome >= 119` | `desktop-chromium`, `phone-chromium`, `reduced-motion` |
| Edge | 119 | `Edge >= 119` | `desktop-chromium`, `phone-chromium`, `reduced-motion` |
| Firefox | 128 | `Firefox >= 128` |  |
| Safari | 16.4 | `Safari >= 16.4` | `phone-webkit`, `desktop-webkit` |
| iOS | 16.4 | `iOS >= 16.4` | `phone-webkit`, `desktop-webkit` |

### Recorded debt

`web/tests/ui-rules-baseline.json` records older debt by exact file, rule count and SHA-256 of its bytes.
Unchanged files may not increase their recorded counts.
**New or changed production files must have zero findings**, even when an old violation is on an unchanged line.
A file cannot borrow another file's allowance.
When a count falls, lower the ledger in that change; do not refresh its hash.
The first committed ledger is the permanent ceiling, and every later proposal is also compared with the latest accepted ledger: removed files and checks cannot return, lowered counts cannot rise again, and hashes cannot change.
There is no update-baseline command.
`ui:rules --strict` disallows all debt, and `--report` prints findings without changing files.

A ratchet is debt that survives edits but only shrinks.
`web/scripts/lint-design/ratchets.json` holds three ratchets: per-file ceilings for `bt-palette-step` (BT-UI-71), exact one-system counts per file and check (BT-UI-73 to BT-UI-78), and the list of foundation components still without a usage doc (BT-UI-72).
An edited file keeps its ceiling, a new file starts at zero, a ceiling or count can only go down, and a listed folder that has become clean is marked strict and can never be relaxed.
When a count falls, lower its entry in the same change.
The lint record `web/scripts/lint-design/recorded.json` follows the same law: an entry can be lowered or removed, never added or raised.
So does the spacing record `web/scripts/spacing-baseline.json`: the spacing gate (`bt-spacing-token`, BT-UI-63) runs inside `ui:rules` from its own module, and once main holds that module it cannot be removed.
A branch cannot raise a ceiling by committing it: each ceiling is the lowest allowed by the commit that first added its file, by the commit where the branch left main, and by the branch itself.
A check or record that main does not hold yet starts at the debt measured in main's own files, never at what the branch adds.
The checks read main's history, so a copy without main fails until main is fetched.
Debt is not a release waiver: a page rebuild removes its debt rather than moving it.

### Foundation boundary

`@beirut-time/ui/foundation` is the one component entry.
The package root and the shell re-export serve only unchanged older callers; their implementations and styles are frozen by `web/tests/legacy-ui-sources.json`.
Every new or changed file imports its controls from the foundation entry, never their root counterparts, aliases, namespace imports or dynamic root loads.
The import check admits only the root, the two declared motion readers and this exact foundation subpath, never a private path.
Each older root implementation and its export are deleted when its final caller is rebuilt.
The older root State's missing error alert stays exactly one recorded finding until its callers move to the foundation State, which announces errors.

`web/styles/bt-motion.css` is the one owner for duration and curve tokens, keyframes, motion recipes and reduced-motion handling.
`web/styles/motion.css` is a frozen compatibility sheet accepted only at the exact bytes the checker pins; it is never extended or retuned, and an edit fails.
New or changed CSS and script files may not name its keyframes or classes, including inside shared class-recipe strings.
A copied file at another path, or an old consumer restored after a rebuild, receives no allowance.
The frozen sheet is deleted with its last consumer and its import.

### Review steps

- **Content review** (break-ui): feed the shared worst-case fixture through real props or mocked responses; inspect 1440, 390, 360 and 320px, the component's actual narrow container, 200% text, right-to-left, both languages and both themes. Try empty, one, page-size, page-size-plus-one and 1,000-row collections. Check every value and control, not just the first row.
- **Visual review** (frontend-design): compare stable geometry and every control state on the drawing board and affected pages; record intentional differences. Review colour contrast independently of the screenshot.
- **Motion review** (find-animation-opportunities, animate, review-animations): first decide frequency and purpose, then implement, then review the finished motion. Apply improve-animations, remove-animations, choreograph and animation-performance where relevant. Inspect interruption, slow playback, reduced motion and input modality. Keep a before-and-after record and a one-step revert.
- **Gesture review** (gestures): exercise distance, flick, reversal, re-grab, nested scrolling, nested surfaces and focus restoration on each shared piece; record real-phone evidence separately.
- **Phone review** (mobile-native): check hover, tap feedback, safe areas, viewport height, field zoom and keyboard behaviour on a real phone.
- **Keyboard review** (frontend-design): Tab and Shift-Tab reach every action, Enter and Space activate it, Escape closes layers, and focus is visible, unobscured and restored. Check screen-reader announcements and WCAG 2.2 AA, including 4.5:1 ordinary text and 3:1 focus and non-text contrast.
- **Reuse review** (frontend-design): search all pages for the old recipe whenever its shared version changes. A repeated recipe moves into one shared piece, with no local opt-out. Each newly approved design is recorded as a rule here and applied across every page it touches in the same change. An approved drawing-board composition is imported into the page, not recreated.
- **Delivery review** (animation-performance for motion cost): inspect imports and the page-size comparison; exercise first load, warm navigation, stale revisit and identity or access changes. Heavy measurement remains a separate proof, not inferred from source.

## What the automatic checks cannot see

The checks guard against drift; they do not certify a design or all runtime behaviour.
They cannot prove the final cascade, contrast, runtime content or arbitrary cross-module behaviour.
Indirection the checker cannot read at recognized styling or animation sites is reported as `bt-style-opaque` for review, not certified.
Mutable bindings, referenced containers, unknown spreads and shadowed shared imports are deliberately conservative findings, not a full data-flow analysis.
The one-system audit reads source shapes, so a button painted through an unrecognized class name can still escape it; the Visual review catches what it misses.
The line-by-line review of every change remains the main control, alongside the browser checks and the owed proofs below.

## Rulebook

| Id | Rule in plain words | Why | Skill | Check |
|---|---|---|---|---|
| BT-UI-01 | A data box must wrap, deliberately clamp, grow or scroll; text never spills, overlaps or loses half a letter, at 1440, 390 and 360px. | Real marketplace data does not fit a convenient demo width. | break-ui | Content review with `web/tests/fixtures/worst-case.ts`; the browser bounded-box check in `web/tests/browser`. |
| BT-UI-02 | Every result remains reachable through paging, loading more or a complete-list link; adjacent counts are server totals, not the loaded slice's length. | A busy market must not silently hide watches, bids or messages. | break-ui | Content review: walk beyond each page boundary and compare the server total. |
| BT-UI-03 | Exercise realistic extremes before accepting any new or changed screen, including long and one-letter names, unbreakable emails and links, missing values, counts of 0, 1 and huge, other scripts, emoji and a thousand records. | Long text alone misses empty-state, plurality and scale failures. | break-ui | Fixture unit tests and Content review. |
| BT-UI-04 | Text columns may shrink, fixed media and actions may not, identifiers may break anywhere, and badges remain whole on one line. | An identifier must not push a neighbouring action out of reach. | break-ui | Content review of flex and grid shrink rules and trailing actions. |
| BT-UI-05 | Choose wrapping or truncation per field: identifying names wrap in headers and pop-ups; dense rows truncate only when the full value is one press away; menu options wrap to two lines; filenames and emails sharing a domain truncate in the middle, keeping both identifying ends; amounts, dates and numbers never truncate. | The part that distinguishes a watch or transaction must remain readable. | break-ui | Content review of every field's overflow policy and full-value access. |
| BT-UI-06 | Format reader-facing numbers through the shared helper: explicit `arab` digits for Arabic and `latn` for English, correct zero and one wording and stable changing digits. Omit or explain absent values; never show NaN, undefined or an empty dash. Identifiers keep their exact source text. | Counts and money must remain trustworthy in either language. | break-ui | `foundation-numbers.test.ts` locks resolved systems and exact parts, including opposite-default hosts; Content review at 0, 1, huge and missing values. |
| BT-UI-07 | Avatar initials use complete graphemes from the first and last letter-starting words; a name with no letters uses its first complete character, emoji joiners included. Missing or broken photos use that fallback. | Slicing a code unit breaks Arabic and joined emoji. | break-ui | Content review of avatar fallback and grapheme unit tests when the avatar changes. |
| BT-UI-08 | Phone text is never clipped. | A label that cannot be read cannot guide a purchase. | break-ui | Content review at 390 and 360px, including long Arabic labels. |
| BT-UI-09 | The look is substantial and warm: raised controls, clear colour and flat surfaces, with no coloured edge stripe down one side of a card, row, box or pop-up. | One visual language makes the market feel coherent. | frontend-design | Visual review of the drawing board and every affected page. |
| BT-UI-10 | A computer dialog takes one step of the shared window scale by its purpose (confirm 28rem, form 36rem, read 44rem, wide 60rem), never a phone-width panel. | Desktop space should serve the task rather than constrain it. | frontend-design | Visual review at desktop widths and short heights. |
| BT-UI-11 | Idle, hover, press, pending, disabled and success keep a button's footprint and position. | State changes must not move the target under the pointer. | frontend-design | Visual review of all button states, including long labels. |
| BT-UI-12 | Balance colour across the screen; icons carry colour, and the mark of an offer or listing that is no longer live uses one neutral solid disc. | Colour communicates live state instead of decorating everything. | frontend-design | Visual review with live and inactive offers side by side. |
| BT-UI-13 | Expansion and collapse use the one shared folding recipe, without an abrupt jump. | Repeated patterns must answer consistently. | animate | Motion and Reuse review; check `bt-fold-detour`. |
| BT-UI-14 | Tokens, shared keyframes and recipes, and script token readers form one motion system; extend it instead of adding a private ladder. The frozen compatibility sheet serves only unchanged older consumers. | A timing adjustment should reach all its consumers at once. | animate | Motion review; checks `bt-motion-owner` and `bt-motion-legacy`. |
| BT-UI-15 | Entrances, exits and feedback use the strong ease-out token; the interface never uses ease-in. | Response must begin at the moment a person acts. | animate | Check `bt-slow-start`; Motion review. |
| BT-UI-16 | Ordinary motion stays at or below 300ms: presses 100 to 160ms, small popovers 125 to 200ms, menus 150 to 250ms, overlays on their shared step. Longer or unreadable tokens require a named reason. | Delay accumulates across everyday actions. | animate | Check `bt-time-budget`; Motion review of usage, not only token definitions. |
| BT-UI-17 | Curves are shared tokens: strong ease-out for response, strong ease-in-out for travel, drawer for edge settling, ease for colour, linear for constant motion. | Each kind of motion has a predictable character. | animate | Motion review; check `bt-motion-literal`. |
| BT-UI-18 | Never type a duration or curve in a consumer or use an off-system motion utility or bare spinner or pulse. | Private literals bypass future corrections. | animate | Checks `bt-motion-literal`, `bt-timing-detour`, `bt-loop-detour`. |
| BT-UI-19 | List transition properties explicitly; never transition everything. | A later layout change must not accidentally become an animation. | animate | Check `bt-property-sweep`. |
| BT-UI-20 | An entrance starts at 0.9 to 0.97 scale together with opacity 0, never grows from zero. | A visible starting shape feels grounded. | animate | Check `bt-vanishing-scale`; Motion review of entrance scales. |
| BT-UI-21 | Animate transform and opacity only, with clip-path or filter when needed. Layout properties never animate except the shared 0fr to 1fr fold or an exact named allowance. | Layout work can miss the phone's frame budget. | animation-performance | Check `bt-reflow-motion`; Motion review. |
| BT-UI-22 | Give every motion a purpose; keyboard and high-frequency actions stay immediate, and displayed data moves only for an actual value change. | Motion must explain, not slow reading. | find-animation-opportunities | Motion review, applying remove-animations to anything without a purpose. |
| BT-UI-23 | A rapidly repeated or reversible interaction uses a retargetable transition or spring, not a restarting keyframe. | A second press or a reversing finger must not cause a jump. | review-animations | Motion review; interrupt mid-flight. |
| BT-UI-24 | Anchored menus and popovers grow from their trigger; unanchored dialogs remain centred. | Origin communicates the relationship between control and surface. | animate | Motion review of transform origin and collision changes. |
| BT-UI-25 | Feedback starts on press-down: raised controls shrink subtly to 0.95 to 0.98; flat rows may answer with a wash instead. | The first touched frame should acknowledge the action. | animate | Motion review of pointer-down and keyboard paths. |
| BT-UI-26 | Reduced motion is gentler, not none: movement goes, opacity and colour changes that explain state stay, and a spinner for a wait still under way turns slowly instead of freezing. | Accessibility should preserve meaning without unnecessary travel. | animate | Motion review in reduced-motion mode, including final visible states. |
| BT-UI-27 | Related parts share one timing family; rare stagger is 30 to 80ms and never blocks input. Exits fade before neighbours close the gap and finish faster than entrances. | A component should read as one response, not competing pieces. | choreograph | Motion review of grouped, rapid and live-list changes. |
| BT-UI-28 | No React state on every frame, no inherited parent variable driving a child's drag, no animated blur of 20px or more; add will-change only for a measured need. | A rich list must remain responsive on modest phones. | animation-performance | Motion review plus a real-phone recording. |
| BT-UI-29 | Preserve accepted Beirut Time motion, change it only through the shared system, and keep before-and-after evidence with a one-step revert. | A polish pass must not undo an established interaction. | review-animations | Motion review against the affected page's accepted behaviour. |
| BT-UI-30 | New motion follows opportunity assessment, implementation, then an explicit review of the finished motion. | Writing motion and judging it are different steps. | find-animation-opportunities | Motion review records the find-animation-opportunities, animate and review-animations passes. |
| BT-UI-31 | A dialog or sheet's shade arrives and leaves with its surface on the same shared tokens. | A snapping shade makes an otherwise smooth overlay feel broken. | animate | Motion review of both opening and closing frames. |
| BT-UI-32 | A release toward freshly measured geometry may use element.animate only with script-read duration and curve tokens; reduced motion lands immediately. | Dynamic destinations need measured positions without a second timing system. | gestures | Motion and Gesture review of the release path and token readers. |
| BT-UI-33 | Sheets use one of four shared forms: bottom; inline-end at every width; inline-end on desktop switching to bottom on phone; or a dialog becoming a bottom sheet on phone only. No page keyframes. | Gesture direction and entrance direction must agree. | animate | Motion and Reuse review; check `bt-motion-owner`. |
| BT-UI-34 | Track a finger one to one without easing; release by distance or a roughly 0.11px per ms flick, then settle quickly with a spring seeded by the release speed or the shared drawer curve. A finger can catch the surface mid-settle. | The surface should stay attached to the gesture. | gestures | Gesture review of distance, velocity and reversal cases. |
| BT-UI-35 | Wrong-direction dragging meets increasing friction rather than a hard wall. | A boundary should feel resistant, not disconnected. | gestures | Gesture review of the rubber-band path. |
| BT-UI-36 | Dialogs, toasts and bottom sheets dismiss downward. Side drawers follow their declared arrival side; only a pop-up without an entrance declaration infers its screen edge. | Spatial consistency makes dismissal discoverable. | gestures | Gesture review in left-to-right and right-to-left. |
| BT-UI-37 | Phone pop-ups share drag dismissal. Nested pop-ups drag alone; scrolling gets first claim until its edge; fields, sliders, axis-owning controls and `data-drag-dismiss="off"` opt out. | Closing a window must not steal editing or scrolling. | gestures | Gesture review of the shared hook and nested ownership. |
| BT-UI-38 | Every toast has a named close X and also swipes down to dismiss, with resistance upward; an undo toast stays until it is used or closed, and local styling never breaks either dismissal. | Toast dismissal must remain predictable everywhere. | ask-sonner | Gesture review of success, warning and error toasts; the browser toast-hold check. |
| BT-UI-39 | Declare scrolling axes with touch-action and provide targets at least 44 by 44px. | The browser and finger need clear ownership and sufficient room. | gestures | Gesture and Content review, measuring actual hit boxes; the browser touch-target check. |
| BT-UI-40 | Hover movement requires both hover capability and a fine pointer. | A phone tap must not leave a hover transform stuck on. | mobile-native | Check `bt-touch-hover`; Phone review. |
| BT-UI-41 | Disable the browser's tap flash once globally and give controls their own pressed state. | A platform flash should not replace designed feedback. | mobile-native | Motion review of the first tapped frame; Reuse review. |
| BT-UI-42 | Editable text is at least 16px below 48rem or with a coarse primary pointer; never disable zoom. | Small phone fields cause involuntary zoom. | mobile-native | Content review in portrait, landscape and coarse-pointer modes. |
| BT-UI-43 | Full-height app layouts use dvh, first screens may use svh, never 100vh. | Browser chrome changes the visible height on a phone. | mobile-native | Check `bt-viewport-unit`; Phone review with browser bars changing. |
| BT-UI-44 | Fixed bars, shades, sheets and toasts clear notches and the home indicator. | Safe areas must not cover an action. | mobile-native | Visual review in portrait and landscape and on a real phone. |
| BT-UI-45 | A scrollable inner region contains overscroll only while it has content to scroll; otherwise input can reach the page. | An empty panel must not trap a swipe or wheel. | mobile-native | Gesture review with overflowing and fitting content; the browser scroll-box check. |
| BT-UI-46 | Control labels resist long-press selection; ordinary content remains selectable. | Touching a button should not select text, but copying content should work. | mobile-native | Phone review of controls and body text. |
| BT-UI-47 | Browser-bar colour follows the theme, landscape keeps text sizing, and the keyboard resizes the available content. | The app should remain integrated and usable outside portrait mode. | mobile-native | Visual review of viewport metadata, theme changes and keyboard opening. |
| BT-UI-48 | Phone emulation is not final phone-feel proof. | A desktop cannot reproduce a phone's graphics, keyboard or touch physics. | mobile-native | A recorded real-phone review before release, kept as owed until performed. |
| BT-UI-49 | Error boundaries render the shared error state as an alert; the root boundary announces its own alert. Empty, missing and redirect states stay quiet. | Failures need an announcement without noisy ordinary states. | frontend-design | Checks `bt-boundary-quiet` and `bt-state-alert-gap`; Keyboard review. |
| BT-UI-50 | Removing an outline requires a visible focus treatment on that control or its focus-following label; a script-only focus target, a heading or main with tabindex -1, may draw no ring. | Keyboard users must always know the active target. | frontend-design | Check `bt-focus-lost`; Keyboard review of wrapper rings; the browser focus-indicator check. |
| BT-UI-51 | Account and signed-in pages have descriptive document titles. | Browser history and assistive navigation need a page identity. | frontend-design | Check `bt-title-absent`; Keyboard review after client navigation. |
| BT-UI-52 | Use native buttons and links, name fields and dialogs, hide decorative icons, and avoid click-only containers. | Pointer access alone is not access. | frontend-design | Check `jsx-a11y` through lint; Keyboard review of landmarks, labels and actions; the browser accessibility scan. |
| BT-UI-53 | Open dialogs never make toasts inert or hidden: pressing a toast keeps the dialog open, Alt+T reaches toasts, and Escape restores dialog focus. | A notification action must remain reachable above a modal. | ask-sonner | Keyboard and Gesture review of the shared overlay and toaster integration. |
| BT-UI-54 | Titles end consistently with ` · Beirut Time` or ` · بيروت تايم`. Every ordinary page metadata path names a title; only layouts and parallel slots may defer to children. Opaque imports and re-exports are not evidence. | A single tab-title convention should survive dynamic routes. | frontend-design | Check `bt-title-format`; inspect every metadata return path. |
| BT-UI-55 | Modal surfaces come from the shared Dialog or Sheet, never a page-built screen-covering layer, and a yes-or-no question uses the shared confirm pop-up, never the browser's own box. | Focus, dismissal and announcements must improve together. | frontend-design | Check `bt-modal-detour`; Reuse review. |
| BT-UI-56 | A single-choice segmented switch uses the shared control and one sliding thumb. | Independent active fills drift in behaviour and geometry. | frontend-design | Check `bt-choice-detour`; Reuse review. |
| BT-UI-57 | Controls come from the one foundation entry. No new or changed caller imports their frozen root or shell counterparts, even through relative paths, extension or index spellings or aliases; no second component family and no deep-imported private controls. | A second component set becomes a permanent escape from the shared rules. | frontend-design | Check `bt-control-detour`; Reuse review of imports. |
| BT-UI-58 | Render photos through the shared image frame, avatar and watch media components. Only reviewed shared delivery boundaries may render an img. | Geometry, decoding, loading and failure treatment belong in one place. | frontend-design | Lint `@next/next/no-img-element` as error; Reuse review of image exceptions. |
| BT-UI-59 | A recipe used twice becomes one shared class or component. Pages do not locally switch off shared rules. | A fix must reach every use, not just the page that exposed it. | frontend-design | Reuse review: search all consumers and remove the old copies in the same change. |
| BT-UI-60 | Build new elements first on the internal drawing board using real components; ship that composition directly after approval. | Recreating a mock-up loses the behaviour that was reviewed. | frontend-design | Reuse and Visual review comparing drawing board and product imports; actual prop and controller tests in `component-board.test.tsx` and `board-state-paths.test.tsx`, never catalogue annotations alone. |
| BT-UI-61 | Do not add important overrides. Shared floor rules expose only the exact hit-area, reduced-motion and fallback contracts below; no generic escape hatch. | Fighting specificity on every page prevents uniform fixes. | frontend-design | Check `bt-force-priority`; Reuse review of any new escape hatch. |
| BT-UI-62 | Every nontrivial z-index comes from the shared layer ladder; no arbitrary utility or raw number. | Local layers must not overtake navigation, dialogs or toasts unpredictably. | frontend-design | Check `bt-stack-escape`; Visual review of stacking contexts. |
| BT-UI-63 | Theme tokens own colours, type, spacing, radii, weight and shadow. Outside the token file no source types a colour by hand (hex, a colour function or a named colour such as white), and no source uses a stock palette utility or variable such as `bg-amber-500`, `text-white` or `bg-black/40`; colours are role utilities such as `bg-card` and `text-foreground`. | Both themes must change through one contract. | frontend-design | Checks `bt-palette-inline`, `bt-style-opaque` and `bt-spacing-token`; unknown styling expressions require review rather than silently passing, and every margin, padding and gap reads the spacing scale, with a per-file record that may only fall. The one reviewed colour swatch boundary is `web/features/brand-options/swatch.tsx`, whose single span may paint `background-color` only from a value its own strict six-digit hex test admitted. Reuse review of token use. |
| BT-UI-64 | No remote font runtime, Material Symbols, chart.js or gsap in the interface. three is allowed only as the lazily loaded part of the watch viewer: an `import()` inside `web/features/watch3d/` (or a type-only import there, which the build erases); a static import, or any import elsewhere, fails. Local fonts and lightweight task-specific rendering are the default. | A decorative dependency must not tax every marketplace page; the turnable watch loads three only when its viewer opens, so no other page carries it. | animation-performance | Check `bt-runtime-weight`; Delivery review of manifests and imports. |
| BT-UI-65 | Touch-only or action-only code loads on demand. A mouse-only page never downloads the touch drag engine. | A shared piece should not enlarge every first load. | animation-performance | Delivery review; focused lazy-import unit tests; the browser page-weight check. |
| BT-UI-66 | Lint passes with zero warnings. A justified inline disable turns its rule on at error in that file, so the exception stays checked. | A warning is actionable debt, not a successful check. | frontend-design | `lint`; lint threshold unit test, including a warning planted in the shared package. |
| BT-UI-67 | A control that has a shared component is that component, never the plain HTML element: a dropdown is the shared Select, a pop-up the shared Dialog, a checkbox the shared Checkbox and a pick-one row the shared Radio. | The shared control carries the focus, sizing and language behaviour a plain element lacks. | frontend-design | Lint rule `bt-design/no-native-control`; Reuse review. |
| BT-UI-68 | Application code never imports a library that a shared component stands in for, such as the dialog, popover or menu parts or the framework image; it imports the shared component. Importing only a type is allowed. | A direct import is a quiet second component family. | frontend-design | Lint rule `bt-design/no-wrapped-import`; Reuse review of imports. |
| BT-UI-69 | A shared component's own recipe class is never written by hand on a plain element; the component is used instead, and it still takes other classes. A made-up class under a shared prefix counts too. | Copying a recipe class copies its look without its behaviour. | frontend-design | Lint rule `bt-design/no-recipe-class`; Reuse review. |
| BT-UI-70 | A button drawn as an icon alone names itself through an accessible label or a child only a screen reader reads. | An unnamed icon button is silent to a screen reader. | frontend-design | Lint rule `bt-design/icon-button-name`; Keyboard review. |
| BT-UI-71 | A colour is read by its role, never by its place in a palette ramp: a raw ramp step (`--bt-burgundy-*`, `--bt-sand-*`, `--bt-brass-*` and their older bordeaux, sand and camel spellings, or a ramp utility such as `bg-sand-200`) appears only in the token file, which gives each step a role such as `--bt-primary`, `--bt-card` or `--bt-border`. | A ramp step does not follow the theme, so the page breaks in the other theme. | frontend-design | Check `bt-palette-step` (ratchet in `web/scripts/lint-design/ratchets.json`); Reuse review. |
| BT-UI-72 | Every public foundation component has a usage doc beside it that says what it is, when to use it, when not to and what to use instead, how to use it, its props and the rules a caller must keep. | A component no one can read about gets rebuilt by hand. | frontend-design | `docs:components` (ratchet of the still undocumented components); Reuse review. |
| BT-UI-73 | Every action is the one shared Button from the foundation (ButtonLink when it navigates), drawn raised. A pop-up's trigger or close part that draws its own button is an action too. No plain button element, no clickable box, and no link, label or span painted to look like a button. | One button with one press, focus and disabled behaviour reads as one product. | frontend-design | One-system audit counts `raw-button`, `clickable-box` and `drawn-button`; Visual review. |
| BT-UI-74 | Tone follows the action: primary for a screen's main action and its pair (Buy now with Make an offer), destructive for a destructive confirmation, and neutral for every other action, including icon-only square buttons, which take the small size in dense rows. An approve and reject pair on a card is two raised icon-only buttons with screen-reader names, and the card never changes size. | The strongest colour must point at the one decision that matters. | frontend-design | Visual review of every screen's action tones. |
| BT-UI-75 | Only three things are flat: the pop-up close X, an inline text link inside a sentence, and the Segmented switch, whose options are raised pills and never underline tabs. | A flat button reads as text, so it hides the action. | frontend-design | One-system audit counts `flat-action`; Visual review. |
| BT-UI-76 | No button, upload label or button-like link has a dashed or dotted outline. A dashed empty-card border or divider is not a button and stays allowed. | A dashed outline reads as a placeholder, not an action. | frontend-design | One-system audit counts `dashed-button`; Visual review. |
| BT-UI-77 | A button that cannot be used stays solid in exactly its usable place, in the shared disabled look, with its reason written start-aligned beneath it; nothing centres or moves. | A person should see what is blocked and why without the layout shifting. | frontend-design | Visual and Keyboard review of every disabled action. |
| BT-UI-78 | A page draws buttons, cards, chips, tabs and toggles only through the foundation's shared pieces: it imports them from `@beirut-time/ui/foundation`, never builds them by hand from roles or class names, and its feature sheet never repaints them. | Five families drawn one way make every page feel like the same product. | frontend-design | One-system audit counts `root-import`, `family-redraw`, `hand-built-tab`, `hand-built-toggle`, `hand-built-card` and `hand-built-chip`; Reuse review. |
| BT-UI-79 | A list that keeps growing (bids, payments, messages, history) shows only its latest few entries, and "Show all (N)" opens the rest inside a fixed-height area with its own scroll, so its card never stretches. Repeated same-day actions fold into one line. | A card that grows without end pushes everything else off the screen. | break-ui | Content review at 0, 1, the visible limit and a thousand entries. |
| BT-UI-80 | A new or changed chip, tag or button is never a shaded, filled pill; an untouched screen keeps its pills until it is rebuilt. | Shaded pills blur the line between a status and an action. | frontend-design | Visual review. |
| BT-UI-81 | A link to an outside brand or social profile is the site's white raised button holding only that brand's own mark in its own colours, with no tile behind the mark, and it keeps its screen-reader name. | One link button keeps outside links recognisable and calm. | frontend-design | Visual and Keyboard review. |
| BT-UI-82 | A status written as words (a listing, auction or order status) is the one shared status word: its own colour from the status palette after a dot of that colour. | One status word is learned once and read everywhere. | frontend-design | Visual and Reuse review. |
| BT-UI-83 | An inline editor (a note, a reply, a short field) opens and closes smoothly in the shared fold, Cancel closes it the same way, and its Save and Cancel are the shared raised buttons. | An editor that snaps open feels like a page jump. | animate | Motion and Visual review. |
| BT-UI-84 | A small endless loop that shows a live state (a live auction marker, an online presence ring) is settled motion: it keeps running without a pause control and holds still in reduced motion. A decorative endless loop is not added. | A live signal earns constant motion; decoration does not. | review-animations | Motion review in normal and reduced motion. |
| BT-UI-85 | A field for a handle, link, email address, reference or code uses the shared Input's identifier option, so a phone keyboard does not capitalise, correct or spell-check the value. | An autocorrected email or watch reference is a wrong value. | mobile-native | Phone review of every identifier field. |
| BT-UI-86 | The compiler's strictness only goes up: `strict` stays on with none of its parts switched off, and a stricter flag joins as soon as the code is clean for it and never leaves. | Loosening types hides real mistakes. | frontend-design | `typecheck`; Review of every compiler option change. |
| BT-UI-87 | Every TypeScript file of the frontend is type-checked, and no two files differ only by `.ts` and `.tsx`, which would hide one of them. | A file outside the compiler's list can break silently. | frontend-design | `typecheck`; Review of the compiler's file list. |
| BT-UI-88 | Every frontend test file runs somewhere: the unit runner (`test`) or the browser runner (`test:e2e`) picks it up. | A test that never runs proves nothing. | frontend-design | Review of each runner's file list when a test is added. |
| BT-UI-89 | After a page change, focus moves to the page heading for its announcement, and that programmatically focusable heading draws no ring; controls reached by keyboard keep their visible ring. | A ring on a heading looks like a stray control. | frontend-design | Keyboard review after client navigation. |
| BT-UI-90 | A text-entry action never treats the Enter that confirms composed text (Arabic or other input methods) as a send, save, add or search; Enter handlers use the shared composition-safe guard. | A half-typed Arabic word must not be sent. | frontend-design | Keyboard review with an input method. |
| BT-UI-91 | A page-wide search is a search landmark that asks a phone keyboard for its Search action, and keeps the site's own clear control instead of the browser's. | Search should be easy to find and finish on any device. | mobile-native | Keyboard and Phone review. |
| BT-UI-92 | An explanation never lives only in a mouse tooltip: the reason for a disabled control, a cost or a status mark is written as visible words; a title may add to them, never replace them. | A phone has no hover, and a screen reader may skip a tooltip. | frontend-design | Visual and Keyboard review. |
| BT-UI-93 | The desktop sidebar has no collapse control; it keeps its full width. At 850px and below, the phone dock and drawer are the collapsed state. | A sidebar that hides its labels makes every page harder to find. | frontend-design | Visual review of the shell. |
| BT-UI-94 | The language switch is a row in the sidebar footer, drawn like the other footer rows. Changing language is one cross-fade through the motion system, never a snap. | Changing language should feel like part of the page, not a reload. | animate | Visual and Motion review of the shell in both languages. |
| BT-UI-95 | Every toggle, tab row and segmented choice is the foundation's `Segmented`: one raised, opaque bar of options with one sliding thumb, an icon beside each label (above it where the row is tight), and links where the options have their own pages. There are no opt-outs and no second tab component. An on/off setting is a `Switch`, and a choice that needs a sentence for each option is a radio list. | Rows that look and move alike are learned once. | emil-design-eng | One-system audit counts `second-tab-row`; Visual, Keyboard and Phone review. |

### Number contract (BT-UI-06)

The foundation entry exports `numberFormatter`, `formatNumber`, `formatCount` and `formatAmount`.
Arabic always passes `numberingSystem: 'arab'`; English always passes `numberingSystem: 'latn'`.
Number, currency, percentage, compact and any future date or time part formatter use that explicit choice, never the host's locale default.
Plural categories follow the reader's locale; decimal money strings keep their exact value rather than round through a floating-point number.
Codes, identifiers, references, URLs and machine-readable values are never reformatted.
Older formatters stay unchanged until their pages adopt the shared helper.
Focused tests assert both languages' exact parts, negative, zero, one, large, decimal and currency cases, and independence from a host choosing the opposite default.

### One-system audit (BT-UI-73 to BT-UI-78, BT-UI-95)

The audit reads every page and shared component in `web/` and `packages/ui/src/`, skipping tests, scripts and fixtures.
A raised Button is one that asks for the raised look; a Button inside a pop-up's close part and a ButtonLink drawn as an inline link are the flat exceptions BT-UI-75 allows.
A row of the shell's navigation is a destination, not an action, so it stays outside the `flat-action` count: a foundation Button, ButtonLink or PopoverTrigger in `web/shell/foundation/` or any folder inside it, whose class list always holds the exact token `bt-destination`.
"Always" means every class value the expression can give holds it: a plain string, the fixed text of a template, or every branch of a condition; a token reached only through `&&`, `||`, an object key or a call argument does not count.
The controls' own internals draw their native buttons and stay outside the button counts: the Button, Switch, Select, select menu and select option parts, and the Segmented switch and its thumb.
The offline page in `web/public/sw.js` is a plain document outside the app and is not audited.
The design redlines overlay drawn under `[data-redlines]` outlines components on purpose and is not a button outline.
A dashed rule on something that is not a button, such as an empty card's border or a divider, stays outside BT-UI-76.

## Token and cascade contract

`web/app/globals.css` remains the one ordered global entry: tokens, document base, motion, shared controls, shell, then page composition and phone adaptation.
Shared component recipes have zero specificity in the components layer; named composition classes outrank those recipes; utilities outrank that layer.
Do not add unlayered page rules to defeat this order.
Tailwind @theme declarations stay top-level and unlayered.
Feature code consumes global tokens; it never defines a private global palette, type scale or motion ladder.
Only a shared accessibility or phone floor may be unlayered, with its override mechanism documented beside it.

`web/styles/tokens.css` owns visual primitive values, semantic light and dark roles, scales and compatibility aliases.
The one pacing, keyframe and recipe owner is `web/styles/bt-motion.css`; its duration and curve properties are `--bt-motion-*` and `--bt-ease-*`.
A surface and its ink are a pair: `background/foreground`, `card/card-foreground`, `popover/popover-foreground`, `primary/primary-foreground`, `muted/muted-foreground`.
Coloured text uses readable ink roles, not a dark fill token.
Fonts are local Latin and Arabic faces.
Layout uses logical inline and block properties; isolate left-to-right watch references and money where necessary rather than reversing the whole shell.
Arabic is a layout direction, not a separate page tree.

The foundation extends tokens in Beirut Time's vocabulary (`--bt-*` and `bt-*` recipes).
Older semantic roles and aliases remain bridges until their last consumer is rebuilt; never add a new consumer of a legacy-only name.
Script reads motion values from CSS at the action instead of holding a duplicate runtime table.
Twenty exact older timing and curve declarations remain in their original contexts in `web/styles/tokens.css` only for compatibility; the owner check rejects additions or retuning there.
Per-part reduced-motion kept properties are the narrow floor contract, not another duration ladder.

The layer ladder, owned in the token file, is: local decoration and content < pinned page chrome < navigation and dock < shade < dialog and sheet < nested popover and menu < toast < emergency loading surface < skip link.
The registered names are `--bt-layer-content`, `--bt-layer-pinned`, `--bt-layer-navigation`, `--bt-layer-shade`, `--bt-layer-window`, `--bt-layer-menu`, `--bt-layer-toast`, `--bt-layer-loading` and `--bt-layer-skip`.
Only `web/styles/tokens.css` may define them.
A reference passes only after its name is actually declared there; numeric fallbacks and consumer-owned definitions fail.
The declared `--z-avatar`, `--z-loading-overlay` and `--z-skip-link` are narrow migration aliases.
Local zero and one layers are still named when they interoperate with shared surfaces.
A component's stacking context is part of its contract; a number alone does not prove it draws over another context.

### Narrow cascade contracts

These are shared-floor contracts in the foundation, not per-page permissions.
`--bt-phone-hit-floor: 0px` applies only when the control draws its own 44px hit area; `--bt-phone-hit-floor: max-content` applies only when its words need intrinsic width and it supplies its own 44px height.
Reduced motion reads separately registered, non-inheriting `--bt-motion-kept-animation`, `--bt-motion-kept-transition` and `--bt-motion-kept-iterations`, so a named part keeps only its documented gentle change and descendants do not inherit an exemption.
`--bt-flat-ground` supplies an explicit token-derived solid ground to the no-glass fallback before a dark ground is painted.
Each floor reads exactly its own property; none permits important declarations or unrelated overrides.

Frozen shared full-screen layer exceptions stay confined to `web/styles/ui.css`, `packages/ui/src/dialog.tsx` and `packages/ui/src/sheet.tsx`.
New modal coverage is allowed only in `web/styles/bt-components.css`, in the components layer and exactly the `:where(.bt-surface-stage)` or `:where(.bt-surface-shade)` selector.
These two shared hosts alone cover the viewport for focus-managed Dialog and Sheet composition; another file, selector union, wrapper or private host gets no allowance.
The `second-tab-row` count reads every older tab or toggle part (`HeaderTabs`, `SegmentedGroup`, `SegmentedItem`, and a `Segmented` from anywhere but the foundation) and every `radiogroup` a page fills with its own buttons or links (a list of radios is allowed); main's counts are the ceilings and they only fall.
Selected-thumb paint is confined to the foundation's Segmented; the older rows and their thumb are retired, and the count still catches any part that returns under those names.
Placing another file in the shared package grants neither exception.
The image delivery boundary alone may forward its native `img` rest parameter in `packages/ui/src/image-frame.tsx`; this does not exempt caller spreads, other tags, other files or opaque style and animation expressions from review.

### Named allowances

`web/app/layout.tsx` alone may compose its html font classes as `[lexendDeca.variable, arabic.variable].join(' ')` without an opaque-class finding.
`ui-bootstrap.mjs` validates the two exact same-file local-font declarations and their import, and rejects another object, an alias, write or extra reference, extra class composition, a changed font configuration or a copied file.
This is one compiler-generated class expression, not a root-file exemption.

The only frozen motion allowances are the pinned compatibility sheet and the twenty fixed older timing declarations in the visual token owner.
They grant no new consumer, class, keyframe, duration or curve.
The fold's `grid-template-rows` transition is confined to the shared `.bt-fold` 0fr to 1fr recipe in `web/styles/bt-motion.css`; its inner box clips only collapsed content.
Every other allowance must specify **one file, one check, one selector or declaration shape and one reason**, be listed here, and be tested for rejection in another file and for a broader shape.
Unknown or unresolvable duration tokens fail closed.
Long motion tokens keep the exact names and reasons below; they are not permission for a long menu transition.
Even a named token must resolve to a finite nonnegative time.

| Token | Reason |
|---|---|
| `--bt-motion-theme` | Occasional whole-document theme crossfade. |
| `--bt-motion-icon` | Occasional single-play navigation icon arc. |
| `--bt-motion-pulse` | Loading placeholder cycle, not an interaction delay. |
| `--bt-motion-safety` | Safety deadline, not visible motion. |
| `--bt-motion-highlight` | Single-play row highlight after a change. |
| `--bt-motion-rise` | Single-play section arrival. |
| `--ds-motion-theme` | Compatibility name for the document crossfade. |
| `--ds-motion-expressive` | Compatibility name for the single-play icon arc. |
| `--ds-motion-shimmer` | Compatibility name for the loading placeholder cycle. |
| `--ds-motion-loader-safety` | Compatibility name for the safety deadline. |

### Shared recipe inventory

The following are shared work, not independent page solutions: folding sections, pressed feedback, reduced-motion handling, avatar initials, number and plural formatting, decoded image frames, skeleton rows, state faces, segmented thumbs, overlay and shade timing, drag dismissal, toast focus and reach, page headers, first-frame geometry and data-read and warming policy.
Before adding a recipe, search these areas and all feature consumers.
At the second use, extract the first use too.
No per-page switch suppresses a shared correction.

## Speed and proof boundary

Every page eventually has an explicit entry proving six methods: code and the full destination server page payload ready before press (not merely the loading boundary), first reads ready on intent, access-partitioned data kept between visits, stale content kept while refreshing, placeholders only when no answer exists, and one short arrival fade without replay or stutter.
Permission changes clear kept answers immediately.
Warming never performs a mutation or an audited read.
The proof of the first method must tell full-page prefetch apart from loading-boundary-only prefetch and show no destination-page request at the press.

The internal route prefix alone adopts the foundation shell while other routes rebuild.
`ShellBoundary` selects one family using the trusted server path and committed client path; providers and language-switch behaviour stay the same.
The component board keeps its own outlet as the one outlet on that exact route; other adopted pages use the shell's outlet.
The template, shared read and intent policy, explicit frozen-route inventory and byte-exact page-size comparison are documented in [Page delivery](page-delivery.md).
Every new page needs a contract; none can join frozen debt.
An unmeasured row is always owed, never a passing verdict.

Lint, types, these checks and focused unit tests are quick local evidence.
The browser checks in `web/tests/browser` (bounded boxes, focus rings, touch targets, scroll boxes, toast reach, the accessibility scan, at-rest screenshots and page weight) run on the continuous integration browser job.
Production builds, slow-network speed measurements, assistive technology and real-phone traces are **owed**, not passed by this document.
Do not infer runtime parity from a static pass.

A feature declares its product pages in `web/features/<feature>/delivery-contract.json` as one object or an array, with exactly `route`, `file`, `view`, `kind`, `reason`, `content`, `read` and `proof`.
The route matches the page file without route groups; the view stays in that feature folder and composes the shared `PageFrame` and `PageHeader`.
Static pages use `read: "none"`; reads pages name their read and use the shared `usePageRead`.
Keep `proof: "owed"` until separate acceptance.
Routes and files must be unique across all declarations and tables; internal, home and settings pages stay with the foundation.
The root shell supplies the same access-scoped read provider on feature routes without shared registration edits.
A declaration alone does not implement data warming or certify connected speed.
