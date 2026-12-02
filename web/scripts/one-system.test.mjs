import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXEMPT, INTERNALS, ONE_SYSTEM_CHECKS, RATCHETS, ROOT, acceptedOneSystem, audit, auditEntries, auditSource, oneSystemIssues } from './one-system.mjs';
import { scratchHistory } from './lint-design/scratch-history.mjs';

const foundation = 'import { Button, ButtonLink, DialogClose, DialogTrigger, PopoverTrigger, Segmented, SheetClose, SheetTrigger } from "@beirut-time/ui/foundation"; import { Menu, X } from "lucide-react";';
// Inside the shared package, the root parts as the package's own files import them.
const shared = body => `import { Button } from "./button"; import { SheetClose } from "./sheet"; import { X } from "lucide-react"; export function Part() { return ${body}; }`;
const headless = body => `import * as Primitive from "@radix-ui/react-dialog"; import { Button } from "./button"; import { X } from "lucide-react"; export function Part() { return ${body}; }`;
const page = body => `${foundation} export default function Review() { return ${body}; }`;
const fails = (file, text, check) => {
  const measured = auditEntries([[file, text]]);
  assert.ok((measured[file]?.[check] ?? 0) > 0, `${file} did not count ${check}: ${JSON.stringify(measured)}`);
  assert.ok(oneSystemIssues(measured).some(line => line.startsWith(`${file}: ${check} `)), `${check} must fail a new file`);
};
const passes = (file, text) => {
  const measured = auditEntries([[file, text]]);
  assert.deepEqual(oneSystemIssues(measured), [], `${file}: ${JSON.stringify(measured)}`);
};

test('each button failure fails once it is planted', () => {
  fails('web/features/review/view.tsx', page('<button type="button" onClick={() => {}}>Save</button>'), 'raw-button');
  fails('web/features/review/view.tsx', page('<div className="review-row" onClick={() => {}}>Open</div>'), 'clickable-box');
  fails('web/features/review/view.tsx', page('<Button variant="outline" onClick={() => {}}>Edit</Button>'), 'flat-action');
  fails('web/features/review/styles.css', '.review-panel label.review-upload { display:inline-flex; border:.0625rem dashed var(--border); }', 'dashed-button');
  fails('web/features/review/view.tsx', page('<label className="review-upload border-dashed"><input type="file" /></label>'), 'dashed-button');
  fails('web/features/review/view.tsx', page('<a className="ui-btn ui-btn-default" href="/sell">Sell</a>'), 'drawn-button');
});

test('the pop-up parts that draw their own button are actions, and only the close X stays flat', () => {
  // The foundation's trigger and close parts draw the flat look.
  fails('web/features/review/view.tsx', page('<DialogTrigger>Delete</DialogTrigger>'), 'flat-action');
  fails('web/features/review/view.tsx', page('<DialogClose>Cancel</DialogClose>'), 'flat-action');
  fails('web/features/review/view.tsx', page('<PopoverTrigger label="Install">Install</PopoverTrigger>'), 'flat-action');
  fails('web/features/review/view.tsx', page('<SheetTrigger label="Menu"><Menu aria-hidden="true" /></SheetTrigger>'), 'flat-action');
  fails('web/features/review/view.tsx', page('<DialogClose label="Close">{"Close"}<X aria-hidden="true" /></DialogClose>'), 'flat-action');
  // A close part drawn through `asChild` exempts only an icon-size Button, and only as its own child.
  fails('packages/ui/src/review.tsx', shared('<SheetClose asChild><Button>Cancel</Button></SheetClose>'), 'flat-action');
  fails('packages/ui/src/review.tsx', shared('<SheetClose asChild><span><Button size="icon" aria-label="Close"><X aria-hidden="true" /></Button></span></SheetClose>'), 'flat-action');
  // A root or headless part without `asChild` draws a native button by hand.
  fails('packages/ui/src/review.tsx', shared('<SheetClose aria-label="Close"><X aria-hidden="true" /></SheetClose>'), 'raw-button');
  fails('packages/ui/src/review.tsx', headless('<Primitive.Close aria-label="Close"><X aria-hidden="true" /></Primitive.Close>'), 'raw-button');
  fails('packages/ui/src/review.tsx', headless('<Primitive.Trigger>Open</Primitive.Trigger>'), 'raw-button');
  assert.deepEqual(auditSource('web/features/review/view.tsx', page('<><DialogTrigger>Delete</DialogTrigger><SheetTrigger label="Menu"><Menu aria-hidden="true" /></SheetTrigger></>')), {'flat-action': 2});
});

test('the root button is flat unless it asks for the raised look, and the icon size can never ask', () => {
  const root = 'import { Button } from "@beirut-time/ui";';
  fails('web/features/review/view.tsx', `${root} export default () => <Button variant="ghost">Edit</Button>;`, 'flat-action');
  fails('web/features/review/view.tsx', `${root} export default () => <Button chonk size="icon" aria-label="Edit">E</Button>;`, 'flat-action');
  fails('web/features/review/view.tsx', `${root} export default () => <Button chonk={false}>Edit</Button>;`, 'flat-action');
  fails('web/features/review/view.tsx', `${root} export default () => <Button chonk>Edit</Button>;`, 'root-import');
  assert.equal(auditSource('web/features/review/view.tsx', `${root} export default () => <Button chonk>Edit</Button>;`)['flat-action'], undefined);
  // `raised` is the current name of the look; `chonk` is the old one the page batches remove.
  fails('web/features/review/view.tsx', `${root} export default () => <Button raised size="icon" aria-label="Edit">E</Button>;`, 'flat-action');
  fails('web/features/review/view.tsx', `${root} export default () => <Button raised={false}>Edit</Button>;`, 'flat-action');
  assert.equal(auditSource('web/features/review/view.tsx', `${root} export default () => <Button raised>Edit</Button>;`)['flat-action'], undefined);
});

test('the five families are counted when a page draws them by hand', () => {
  fails('web/features/review/view.tsx', page('<div role="tablist"><a role="tab" href="#one">One</a></div>'), 'hand-built-tab');
  fails('web/features/review/view.tsx', page('<span aria-pressed={true} tabIndex={0}>On</span>'), 'hand-built-toggle');
  fails('web/features/review/view.tsx', page('<article className="review-card">Watch</article>'), 'hand-built-card');
  fails('web/features/review/view.tsx', page('<span className="review-status-pill">Live</span>'), 'hand-built-chip');
  fails('web/features/review/styles.css', '.review-panel .review-chip { background: var(--muted); border-radius: 99px; }', 'family-redraw');
  assert.equal(auditSource('web/features/review/view.tsx', page('<p className="review-card-copy">Watch</p>'))['hand-built-card'], undefined, 'a part of a card is not a card');
  assert.equal(auditSource('web/styles/controls.css', '.review-chip { background: var(--muted); }')['family-redraw'], undefined, 'shared sheets are the system itself');
});

test('a sheet rule is a button rule when a page puts that class on a button', () => {
  const measured = auditEntries([
    ['web/features/review/view.tsx', page('<Button raised className="review-go">Go</Button>')],
    ['web/features/review/styles.css', '.review-go { outline: 1px dotted var(--border); }'],
  ]);
  assert.equal(measured['web/features/review/styles.css']?.['dashed-button'], 1);
});

test('each listed exception passes', () => {
  for (const file of INTERNALS) passes(file, 'export function Part() { return <button type="button" role="switch" aria-checked={false} onClick={() => {}}>Part</button>; }');
  for (const file of EXEMPT) passes(file, 'self.addEventListener("fetch", () => "<button type=\\"submit\\" style=\\"border: 1px dashed\\">Try again</button>");');
  passes('web/styles/page-header.css', '.hx-page[data-redlines] .hx-sys :is(.pg-filter-pill, .pg-chonk, .ui-select) { outline: 1px dashed var(--ring); }');
  passes('web/styles/controls.css', '.pg-empty-card { padding: 2.5rem 1.5rem; border: 0.0625rem dashed var(--border); }');
  passes('web/styles/settings.css', '.proto-set-labnote { border-block-start: 0.0625rem dashed var(--border); }');
  passes('web/features/identity/styles.css', '.identity-demo { border-block-start: 0.0625rem dashed var(--border); }');
  // The close X, in each form the shared package can draw it.
  passes('web/features/review/view.tsx', page('<DialogClose label="Close"><X aria-hidden="true" /></DialogClose>'));
  passes('web/features/review/view.tsx', page('<SheetClose label="Close"><X aria-hidden="true" /></SheetClose>'));
  passes('packages/ui/src/review.tsx', shared('<SheetClose asChild><Button size="icon" aria-label="Close"><X aria-hidden="true" /></Button></SheetClose>'));
  passes('packages/ui/src/foundation/review.tsx', headless('<Primitive.Close asChild><Button variant="ghost" size="icon" aria-label="Close"><X aria-hidden="true" /></Button></Primitive.Close>'));
  // The foundation's own parts are where the headless buttons are defined; their uses are counted where they are used.
  passes('packages/ui/src/foundation/review.tsx', headless('<Primitive.Trigger type="button" className="bt-button">Open</Primitive.Trigger>'));
  // A trigger that is a select's field, not an action.
  passes('web/features/review/view.tsx', page('<PopoverTrigger role="combobox" label="Size">Large</PopoverTrigger>'));
  passes('web/features/review/view.tsx', page('<Segmented label="View" value="one" options={[]} onChange={() => {}} />'));
  passes('web/features/review/view.tsx', page('<p>Read the <ButtonLink variant="link" href="/help">help page</ButtonLink> first.</p>'));
  passes('web/features/review/view.tsx', page('<><Button raised variant="default">Buy now</Button><ButtonLink raised variant="outline" href="/offer">Make an offer</ButtonLink></>'));
  passes('web/features/review/view.test.tsx', page('<button>Fixture</button>'));
});

test('a headless part brought in by a named import is the same part as through a namespace import', () => {
  const named = (imports, body) => `import { ${imports} } from "@radix-ui/react-dialog"; import { Button } from "./button"; import { X } from "lucide-react"; export function Part() { return ${body}; }`;
  // Each exported name of a part, plain or renamed, draws a native button by hand outside the foundation.
  fails('packages/ui/src/review.tsx', named('Close', '<Close aria-label="Close"><X aria-hidden="true" /></Close>'), 'raw-button');
  fails('packages/ui/src/review.tsx', named('DialogClose', '<DialogClose>Cancel</DialogClose>'), 'raw-button');
  fails('packages/ui/src/review.tsx', named('Trigger as Open', '<Open>Open</Open>'), 'raw-button');
  fails('packages/ui/src/review.tsx', named('DialogTrigger as Open', '<Open>Open</Open>'), 'raw-button');
  fails('packages/ui/src/review.tsx', `import { Trigger } from "@radix-ui/react-popover"; export function Part() { return <Trigger>Open</Trigger>; }`, 'raw-button');
  fails('packages/ui/src/review.tsx', `import { DropdownMenuTrigger } from "@radix-ui/react-dropdown-menu"; export function Part() { return <DropdownMenuTrigger>Open</DropdownMenuTrigger>; }`, 'raw-button');
  // A named close part drawn through `asChild` is a close part: an unraised text Button there is a flat action.
  fails('packages/ui/src/review.tsx', named('Close', '<Close asChild><Button>Cancel</Button></Close>'), 'flat-action');
  // Its close X, and the foundation where the headless buttons are defined, stay as they are.
  passes('packages/ui/src/review.tsx', named('Close', '<Close asChild><Button size="icon" aria-label="Close"><X aria-hidden="true" /></Button></Close>'));
  passes('packages/ui/src/foundation/review.tsx', named('Trigger', '<Trigger type="button" className="bt-button">Open</Trigger>'));
  // Other exports, another package's parts and type imports are not parts.
  passes('packages/ui/src/review.tsx', named('Title', '<Title>Delete listing</Title>'));
  passes('packages/ui/src/review.tsx', `import { PopoverTrigger } from "@radix-ui/react-dialog"; export function Part() { return <PopoverTrigger>Open</PopoverTrigger>; }`);
  passes('packages/ui/src/review.tsx', `import type { DialogClose } from "@radix-ui/react-dialog"; export function Part() { return <DialogClose>Cancel</DialogClose>; }`);
});

test('the close X under asChild is an icon-size Button with icons only', () => {
  fails('packages/ui/src/review.tsx', shared('<SheetClose asChild><Button size="icon">Cancel</Button></SheetClose>'), 'flat-action');
  fails('packages/ui/src/review.tsx', shared('<SheetClose asChild><Button size="icon" aria-label="Close"><X aria-hidden="true" />{"Close"}</Button></SheetClose>'), 'flat-action');
  fails('packages/ui/src/foundation/review.tsx', headless('<Primitive.Close asChild><Button size="icon">{label}</Button></Primitive.Close>'), 'flat-action');
  passes('packages/ui/src/review.tsx', shared('<SheetClose asChild><Button size="icon" aria-label="Close"><X aria-hidden="true" /></Button></SheetClose>'));
  passes('packages/ui/src/review.tsx', shared('<SheetClose asChild><Button size="icon" aria-label="Close" /></SheetClose>'));
});

test('the alert dialog Cancel and Action are buttons through either import style, and neither is the close X', () => {
  const alert = (imports, body) => `${imports} import { Button } from "./button"; import { X } from "lucide-react"; export function Part() { return ${body}; }`;
  const space = 'import * as AlertDialog from "@radix-ui/react-alert-dialog";';
  const named = names => `import { ${names} } from "@radix-ui/react-alert-dialog";`;
  for (const [imports, cancel, action] of [
    [space, 'AlertDialog.Cancel', 'AlertDialog.Action'],
    [named('Cancel, Action'), 'Cancel', 'Action'],
    [named('AlertDialogCancel, AlertDialogAction'), 'AlertDialogCancel', 'AlertDialogAction'],
    [named('Cancel as Keep, AlertDialogAction as Remove'), 'Keep', 'Remove'],
  ]) {
    // Each draws a native button by hand outside the foundation.
    fails('packages/ui/src/review.tsx', alert(imports, `<${cancel}>Keep listing</${cancel}>`), 'raw-button');
    fails('packages/ui/src/review.tsx', alert(imports, `<${action}>Delete listing</${action}>`), 'raw-button');
    // Through asChild each is a labelled action, so even an icon-only Button there must be raised.
    fails('packages/ui/src/review.tsx', alert(imports, `<${cancel} asChild><Button size="icon" aria-label="Keep"><X aria-hidden="true" /></Button></${cancel}>`), 'flat-action');
    fails('packages/ui/src/review.tsx', alert(imports, `<${action} asChild><Button>Delete listing</Button></${action}>`), 'flat-action');
    passes('packages/ui/src/review.tsx', alert(imports, `<${action} asChild><Button chonk>Delete listing</Button></${action}>`));
    // The foundation, where the headless buttons are defined, stays as it is.
    passes('packages/ui/src/foundation/review.tsx', alert(imports, `<${cancel} className="bt-button">Keep listing</${cancel}>`));
  }
  // Cancel and Action are the alert dialog's own parts; the plain dialog and type imports have none.
  passes('packages/ui/src/review.tsx', alert(named('Title, Description'), '<Title>Delete listing</Title>'));
  passes('packages/ui/src/review.tsx', alert('import * as Primitive from "@radix-ui/react-dialog";', '<Primitive.Action>Delete listing</Primitive.Action>'));
  passes('packages/ui/src/review.tsx', alert('import { Cancel, DialogAction } from "@radix-ui/react-dialog";', '<><Cancel>Keep</Cancel><DialogAction>Delete</DialogAction></>'));
  passes('packages/ui/src/review.tsx', alert('import type { AlertDialogCancel } from "@radix-ui/react-alert-dialog";', '<AlertDialogCancel>Keep</AlertDialogCancel>'));
});

test('the ratchet records exact counts that only fall, and strict folders stay strict', () => {
  const file = 'web/features/review/view.tsx', measured = {[file]: {'raw-button': 2}};
  const recorded = {strict: [], files: {[file]: {'raw-button': 2}}};
  assert.deepEqual(oneSystemIssues(measured, recorded, recorded), []);
  assert.ok(oneSystemIssues({[file]: {'raw-button': 3}}, recorded, recorded).some(line => line.includes('raw-button 3 > 2')));
  assert.ok(oneSystemIssues({[file]: {'raw-button': 1}}, recorded, recorded).some(line => line.includes('lower the recorded raw-button count to 1')));
  assert.ok(oneSystemIssues({}, recorded, recorded).some(line => line.includes('by removing it')));
  assert.ok(oneSystemIssues(measured, recorded, {strict: [], files: {[file]: {'raw-button': 1}}}).some(line => line.includes('cannot grow past 1')));
  assert.ok(oneSystemIssues(measured, {strict: ['web/features/review/'], files: {}}, {strict: [], files: {}}).some(line => line.includes('new and strict files must be clean')));
  assert.ok(oneSystemIssues({}, {strict: [], files: {}}, {strict: ['web/features/review/'], files: {}}).some(line => line.includes('cannot be relaxed')));
  assert.ok(oneSystemIssues({[file]: {'invented-check': 1}}).some(line => line.includes('unregistered one-system check')));
});

test('the recorded counts equal the real tree and no ceiling passes the anchored one', () => {
  const recorded = JSON.parse(readFileSync(join(ROOT, RATCHETS), 'utf8')).oneSystem;
  assert.deepEqual(oneSystemIssues(audit(), recorded, acceptedOneSystem()), []);
});

test('a raise committed on a branch, or on main after the first record, stays held to the anchored ceiling', t => {
  const file = 'web/features/review/view.tsx';
  const buttons = count => page(`<>${'<button type="button">Save</button>'.repeat(count)}</>`);
  const record = count => ({oneSystem: {strict: [], files: {[file]: {'raw-button': count}}}});
  const grows = accepted => oneSystemIssues(auditEntries([[file, buttons(2)]]), record(2).oneSystem, accepted).some(line => line.includes('raw-button cannot grow past 1'));

  const branch = scratchHistory(t);
  branch.commit({[file]: buttons(1), [RATCHETS]: record(1)});
  branch.branch('feature');
  branch.commit({[file]: buttons(2), [RATCHETS]: record(2)});
  assert.equal(acceptedOneSystem(branch.root).files[file]['raw-button'], 1);
  assert.ok(grows(acceptedOneSystem(branch.root)), 'a raise committed on a branch fails');

  const merged = scratchHistory(t);
  merged.commit({[file]: buttons(1), [RATCHETS]: record(1)});
  merged.commit({[file]: buttons(2), [RATCHETS]: record(2)});
  assert.ok(grows(acceptedOneSystem(merged.root)), 'the copy that first added the record stays a ceiling on main');

  const fresh = scratchHistory(t);
  fresh.commit({[file]: buttons(1)});
  fresh.branch('feature');
  fresh.commit({[file]: buttons(2), [RATCHETS]: record(2)});
  assert.ok(grows(acceptedOneSystem(fresh.root)), 'a record new on the branch starts at the count main measures');

  const lowered = scratchHistory(t);
  lowered.commit({[file]: buttons(1), [RATCHETS]: record(1)});
  lowered.branch('feature');
  lowered.commit({[file]: buttons(0), [RATCHETS]: {oneSystem: {strict: [], files: {}}}});
  assert.deepEqual(oneSystemIssues(auditEntries([[file, buttons(0)]]), {strict: [], files: {}}, acceptedOneSystem(lowered.root)), [], 'a count lowered on the branch passes');

  const unanchored = scratchHistory(t, 'trunk');
  unanchored.commit({[file]: buttons(1), [RATCHETS]: record(1)});
  assert.throws(() => acceptedOneSystem(unanchored.root), /read from main/);
});

test('only the foundation Segmented draws a toggle, a tab row or a segmented choice', () => {
  const from = (module, name, body) => `import { ${name} } from '${module}'; export function Part() { return ${body}; }`;
  // Every older part counts, whichever path or local name brings it in.
  fails('web/features/review/view.tsx', from('@/shell/foundation/page', 'HeaderTabs', '<HeaderTabs items={[]} />'), 'second-tab-row');
  fails('web/features/review/view.tsx', from('@beirut-time/ui', 'HeaderTabs as Tabs', '<Tabs items={[]} />'), 'second-tab-row');
  fails('web/features/review/view.tsx', from('@beirut-time/ui', 'Segmented', '<Segmented aria-label="View" />'), 'second-tab-row');
  fails('packages/ui/src/review.tsx', from('./segmented', 'SegmentedGroup', '<SegmentedGroup />'), 'second-tab-row');
  fails('packages/ui/src/review.tsx', from('./segmented', 'SegmentedItem', '<SegmentedItem />'), 'second-tab-row');
  const spaced = (module, body) => `import * as Parts from '${module}'; export function Part() { return ${body}; }`;
  fails('web/features/review/view.tsx', spaced('@/shell/foundation/page', '<Parts.HeaderTabs items={[]} />'), 'second-tab-row');
  fails('web/features/review/view.tsx', spaced('@beirut-time/ui', '<Parts.Segmented aria-label="View" />'), 'second-tab-row');
  fails('web/features/review/view.tsx', page('<div role="radiogroup" aria-label="View"><button type="button">One</button></div>'), 'second-tab-row');
  fails('web/features/review/view.tsx', page('<div role="radiogroup" aria-label="View">{[1].map(item => <span key={item} role="radio" aria-checked="false">{item}</span>)}</div>'), 'second-tab-row');
  // A list of radios is not a row.
  passes('web/features/review/view.tsx', page('<div role="radiogroup" aria-label="Method"><Choice value="card" /></div>'));
  passes('web/features/review/view.tsx', spaced('@beirut-time/ui/foundation', '<Parts.Segmented label="View" value="one" options={[]} />'));
  // The foundation's row is the one allowed, and an on/off setting is a Switch.
  passes('web/features/review/view.tsx', page('<Segmented label="View" value="one" options={[]} onValueChange={() => {}} />'));
  passes('web/features/review/view.tsx', from('@beirut-time/ui/foundation', 'Switch', '<Switch aria-label="Alerts" />'));
});

test('the rulebook names every one-system count in the rule it enforces', () => {
  const law = readFileSync(join(ROOT, 'docs/frontend-rules.md'), 'utf8');
  for (const [check, id] of Object.entries(ONE_SYSTEM_CHECKS)) {
    const row = law.split('\n').find(line => line.startsWith(`| ${id} |`));
    assert.ok(row?.includes(`\`${check}\``), `${id} must name ${check}`);
  }
});

test('a shell navigation row is a foundation part with the exact destination class in the shell folder, and nothing else is', () => {
  const shell = 'web/shell/foundation/review.tsx';
  // A row of the shell's navigation, on each of the three parts, is not a flat action.
  for (const row of [
    '<Button variant="ghost" className="bt-destination bt-destination-foot">Install</Button>',
    '<ButtonLink href="/settings" className="bt-pressable bt-destination">Settings</ButtonLink>',
    '<PopoverTrigger className="bt-destination">Language</PopoverTrigger>',
    '<Button className={`bt-destination ${"bt-destination-foot"}`}>Sign out</Button>',
    // Every branch of a condition, however deep, holds the token.
    '<Button variant="ghost" className={tab ? "bt-destination bt-destination-dock" : "bt-destination bt-destination-dock bt-current"}>More</Button>',
    '<ButtonLink href="/" className={(tab ? "bt-destination bt-destination-tab" : dock ? "bt-destination bt-destination-dock" : "bt-destination")}>Home</ButtonLink>',
  ]) passes(shell, page(row));
  // A folder inside the shell folder is part of it.
  passes('web/shell/foundation/rows/review.tsx', page('<Button variant="ghost" className="bt-destination">Install</Button>'));
  // A class that only contains the token, or no destination class, stays a flat action there.
  for (const action of [
    '<Button variant="ghost" className="bt-destination-foot">Install</Button>',
    '<ButtonLink href="/settings" className="bt-destinations">Settings</ButtonLink>',
    '<PopoverTrigger className="my-bt-destination">Language</PopoverTrigger>',
    '<Button variant="ghost">Sign out</Button>',
    // A class list that only might hold the token: one branch, after `&&` or `||`, an object key,
    // a call argument, or set against an interpolation in a template.
    '<Button className={wide ? "bt-destination" : "bt-chip"}>Install</Button>',
    '<Button className={cn(row && "bt-destination")}>Install</Button>',
    '<Button className={cn({ "bt-destination": false })}>Install</Button>',
    '<Button className={row && "bt-destination"}>Install</Button>',
    '<Button className={extra || "bt-destination"}>Install</Button>',
    '<Button className={cn("bt-destination", extra)}>Install</Button>',
    '<Button className={`bt-destination${suffix}`}>Install</Button>',
    '<Button className={`${prefix}bt-destination`}>Install</Button>',
    '<Button className>Install</Button>',
  ]) fails(shell, page(action), 'flat-action');
  // The exact token anywhere outside the shell folder is still a flat action.
  for (const file of ['web/shell/navigation.tsx', 'web/shell/foundation-copy/review.tsx', 'web/features/review/view.tsx', 'packages/ui/src/foundation/review.tsx']) {
    fails(file, page('<Button variant="ghost" className="bt-destination">Install</Button>'), 'flat-action');
  }
  // A root Button with the class is not a foundation part, so it stays flat in the shell folder too.
  fails(shell, `import { Button } from "@beirut-time/ui"; export default function Review() { return <Button className="bt-destination">Install</Button>; }`, 'flat-action');
});

// Files another change owns, held at their exact record until that change lands: the listing
// editor's old field imports move with its own field change, the page header stays frozen with the
// shell until the shell is rebuilt, the Watches and image credits pages stay frozen until each is
// rebuilt under its page contract, and the brand options page still imports old root parts (Card,
// Input, Select, Label, Radio, Skeleton, AnimatedList) until its own rebuild.
const HELD = {
  'web/app/(browse)/watches/page.tsx': { 'root-import': 1 },
  'web/app/(image-credits)/image-credits/page.tsx': { 'root-import': 1 },
  'web/features/brand-options/view.tsx': { 'root-import': 1 },
  'web/features/listing-editor/editor.tsx': { 'root-import': 1 },
  'web/shell/page-header.tsx': { 'root-import': 1 },
};
test('every page and shared part holds one system, so nothing but the held files is left on the ratchet', () => {
  const recorded = JSON.parse(readFileSync(join(ROOT, RATCHETS), 'utf8')).oneSystem;
  assert.deepEqual(audit(), HELD, 'a page or shared part still breaks the one system');
  assert.deepEqual(recorded.files, HELD, 'the ratchet records files to migrate beyond the held ones');
});
