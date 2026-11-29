import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, test } from 'node:test';
import { ESLint, RuleTester } from 'eslint';
import nextTs from 'eslint-config-next/typescript';
import { FOUNDATION_ENTRY } from '../foundation-boundary.mjs';
import { RECORD as RECORD_PATH, acceptedRecord, census, recordCeilingIssues, recordIssues } from './census.mjs';
import { scratchHistory } from './scratch-history.mjs';
import {
  DECLARED_CLASSES,
  RECIPES_WITHOUT_A_COMPONENT,
  RECIPE_CLASSES,
  ROOT,
  SHARED_COMPONENTS,
  isRecipeWithoutComponent,
  moduleName,
  recipeFamily,
  recipeOwners,
} from './components.mjs';
import { DESIGN_RULES, designSystem, designSystemCensus, plugin, readRecorded } from './index.mjs';

// Rulebook BT-UI-67 to BT-UI-70: checks that fail when application code rebuilds a
// foundation component by hand. Each rule runs on small samples through ESLint's own rule
// tester, read by the parser the lint setup gives every TypeScript file, under an application
// file name so JSX and types are read as they are in the app.
RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const parser = nextTs.find(config => config.languageOptions?.parser)?.languageOptions?.parser;
const tester = new RuleTester({languageOptions: {parser, parserOptions: {ecmaFeatures: {jsx: true}}}});
const filename = join(ROOT, 'web/features/example.tsx');
const valid = (...sources) => sources.map(code => ({code, filename}));
const invalid = (code, ...errors) => ({code, filename, errors: errors.map(error => (typeof error === 'string' ? {message: error} : error))});

const DOC = 'docs/design-system.md';
const of = (...names) => {
  const parts = names.map(name => `\`${name}\` from "${FOUNDATION_ENTRY}"`);
  return parts.length < 2 ? parts[0] : `${parts.slice(0, -1).join(', ')} or ${parts.at(-1)}`;
};
const native = (use, element) => `Use ${use} instead of a native ${element}. How and when: ${DOC}`;

const SELECT = native(of('Select'), '<select>');
const DIALOG = native(of('Dialog'), '<dialog>');
const BUTTON = native(of('Button'), '<button>');
const TEXTAREA = native(of('Textarea'), '<textarea>');
const IMAGE = native(of('ImageFrame', 'Avatar', 'WatchImage'), '<img>');
const CHECKBOX = native(of('Checkbox', 'Switch'), '<input type="checkbox">');
const RADIO = native(of('Radio'), '<input type="radio">');
const INPUT = type => native(of('Input'), `<input type="${type}">`);
const PLAIN_INPUT = native(of('Input'), '<input>');

tester.run('bt-design/no-native-control', plugin.rules['no-native-control'], {
  valid: valid(
    'const a = <Select value={value} options={options} onValueChange={set} />;',
    `import { Select as Picker } from "${FOUNDATION_ENTRY}"; const a = <Picker value={value} options={options} onValueChange={set} />;`,
    'const a = <Checkbox checked={on} onCheckedChange={flip} label="Remember me" />;',
    'const a = <Button onClick={save}>Save</Button>;',
    // Inputs no foundation component draws.
    'const a = <input type="hidden" name="token" value={token} />;',
    'const a = <input type="file" accept="image/*" />;',
    'const a = <input type="range" min={0} max={10} />;',
    'const a = <input type="checkbox" {...{ type: "hidden" }} />;',
    // A type that is written but not visible is never guessed at.
    'const a = <input type={kind} />;',
    'const a = <input {...props} />;',
    // A dotted tag is a component, whatever its last part is called.
    'const a = <Form.select />;',
    'const a = <motion.button />;',
    'const a = <option value="one">One</option>;',
  ),
  invalid: [
    invalid('const a = <select><option>One</option></select>;', SELECT),
    invalid('const a = <select value={value} onChange={pick} />;', SELECT),
    invalid(`import { Select as select } from "${FOUNDATION_ENTRY}"; const a = <select />;`, SELECT),
    invalid('const a = <dialog open>Hello</dialog>;', DIALOG),
    invalid('const a = <button type="button" onClick={save}>Save</button>;', BUTTON),
    invalid('const a = <textarea rows={3} />;', TEXTAREA),
    invalid('const a = <img src="/demo/watch.webp" alt="Watch" />;', IMAGE),
    // An input with no type is a text field.
    invalid('const a = <input name="query" />;', PLAIN_INPUT),
    invalid('const a = <input type="text" />;', INPUT('text')),
    invalid('const a = <input type="email" />;', INPUT('email')),
    invalid('const a = <input type="search" />;', INPUT('search')),
    invalid('const a = <input type="number" />;', INPUT('number')),
    invalid('const a = <input type="checkbox" checked={on} onChange={flip} />;', CHECKBOX),
    invalid('const a = <input type="radio" name="plan" />;', RADIO),
    invalid('const a = <input type="CHECKBOX" />;', CHECKBOX),
    invalid('const a = <input type="RADIO" />;', RADIO),
    invalid('const a = <input type={"checkbox"} />;', CHECKBOX),
    invalid('const a = <input type={on ? "checkbox" : "text"} />;', CHECKBOX, INPUT('text')),
    invalid('const a = <input type="checkbox" {...rest} />;', CHECKBOX),
    invalid('const a = <input type={on && "checkbox"} />;', CHECKBOX),
    invalid('const a = <input type={kind || "radio"} />;', RADIO),
    invalid('const a = <input type={kind ?? "checkbox"} />;', CHECKBOX),
    invalid('const a = <input type={`radio`} />;', RADIO),
    // A type-only cast around a spread hides nothing.
    invalid('const a = <input {...({ type: "checkbox" } as const)} />;', CHECKBOX),
    invalid('const a = <input {...({ ...({ type: "radio" } satisfies Props) })} />;', RADIO),
    invalid('const a = <input type="hidden" {...{ type: "radio" }} />;', RADIO),
    invalid('const a = <form><select /><label><input type="checkbox" /> Keep</label><dialog /></form>;', SELECT, CHECKBOX, DIALOG),
  ],
});

const wrapped = (use, library) => `Use ${use} instead of importing "${library}". How and when: ${DOC}`;
const RADIX_DIALOG = wrapped(of('Dialog', 'Sheet'), '@radix-ui/react-dialog');
const RADIX_POPOVER = wrapped(of('Popover'), '@radix-ui/react-popover');
const RADIX_MENU = wrapped(of('DropdownMenu'), '@radix-ui/react-dropdown-menu');
const RADIX_DIRECTION = wrapped(of('DirectionProvider'), '@radix-ui/react-direction');
const SONNER = wrapped(of('Toaster', 'toast'), 'sonner');

tester.run('bt-design/no-wrapped-import', plugin.rules['no-wrapped-import'], {
  valid: valid(
    `import { Dialog, DialogContent } from "${FOUNDATION_ENTRY}";`,
    'import Link from "next/link";',
    // The foundation wraps neither of these.
    'import Image from "next/image";',
    'import * as Focus from "@radix-ui/react-focus-scope";',
    `const load = () => import("${FOUNDATION_ENTRY}");`,
    // Only a type: nothing of the library runs.
    'import type { DialogContentProps } from "@radix-ui/react-dialog";',
    'import { type DialogProps, type DialogContentProps } from "@radix-ui/react-dialog";',
    'export type { ExternalToast } from "sonner";',
    'type Loaded = typeof import("sonner");',
    'const toaster = require(packageName);',
    'function load(require) { return require("sonner"); }',
    'import type Notices = require("sonner");',
    'function load(module) { return module.require("sonner"); }',
    'const module = { require: (name: string) => name }; module.require("sonner");',
    'const module = { require: (name: string) => name }; module["require"]("sonner");',
  ),
  invalid: [
    invalid('import * as Primitive from "@radix-ui/react-dialog";', RADIX_DIALOG),
    invalid('import * as PopoverPrimitive from "@radix-ui/react-popover";', RADIX_POPOVER),
    invalid('import { Root, Trigger } from "@radix-ui/react-dropdown-menu";', RADIX_MENU),
    invalid('import { DirectionProvider } from "@radix-ui/react-direction";', RADIX_DIRECTION),
    invalid('import { toast } from "sonner";', SONNER),
    invalid('import "sonner";', SONNER),
    // One value among types still loads the library.
    invalid('import { type DialogProps, Root } from "@radix-ui/react-dialog";', RADIX_DIALOG),
    invalid('const Notices = lazy(() => import("sonner"));', SONNER),
    invalid('const load = () => import(`@radix-ui/react-popover`);', RADIX_POPOVER),
    invalid('const notify = require("sonner").toast;', SONNER),
    invalid('import Notices = require("sonner");', SONNER),
    // A cast around the name, and CommonJS's module.require.
    invalid('const Notices = lazy(() => import("sonner" as string));', SONNER),
    invalid('const notify = require("sonner" as const).toast;', SONNER),
    invalid('const notify = (require as NodeRequire)("sonner");', SONNER),
    invalid('const notify = module.require("sonner");', SONNER),
    invalid('const notify = (module as any).require("sonner");', SONNER),
    invalid('const notify = module["require"]("sonner");', SONNER),
    invalid('const notify = module["require" as const]("sonner");', SONNER),
    {...invalid('const notify = module[<"require">"require"]("sonner");', SONNER), filename: join(ROOT, 'web/features/example.ts')},
    // Passing the library on under another name is importing it.
    invalid('export { Root as Dialog } from "@radix-ui/react-dialog";', RADIX_DIALOG),
    invalid('export * from "@radix-ui/react-popover";', RADIX_POPOVER),
  ],
});

const recipe = (use, word, tag) => `Use ${use} instead of the recipe class "${word}" on a plain <${tag}>. How and when: ${DOC}`;
const FIELD = of('Input', 'Textarea', 'Checkbox', 'Radio', 'Switch');
const CHECK = of('Checkbox', 'Radio', 'Switch');
const IMAGES = of('ImageFrame', 'Avatar', 'WatchImage');
const BUTTONS = of('Button', 'ButtonLink');
// Recipe classes of the shared stylesheets with the components that own them.
const FAMILIES = [
  ['bt-button', BUTTONS],
  ['bt-button-label', BUTTONS],
  ['ui-btn', BUTTONS],
  ['ui-btn-outline', BUTTONS],
  ['ui-chonk', BUTTONS],
  ['bt-input', of('Input', 'Textarea')],
  ['ui-input', of('Input')],
  ['bt-textarea', of('Textarea')],
  ['ui-textarea', of('Textarea')],
  ['bt-field', FIELD],
  ['bt-field-hint', FIELD],
  // The longer family wins: a field's label is the Label's.
  ['bt-field-label', of('Label')],
  ['ui-label', of('Label')],
  ['bt-check', CHECK],
  ['ui-check-box', CHECK],
  ['bt-select-trigger', of('Select')],
  // The Select's own menu class is not the dropdown menu's.
  ['ui-select-menu', of('Select')],
  ['bt-menu-item', of('DropdownMenu')],
  ['ui-menu-item', of('DropdownMenu')],
  ['bt-popup', of('DropdownMenu', 'Popover')],
  ['bt-popover', of('Popover')],
  ['ui-popover', of('Popover')],
  ['bt-surface-panel', of('Dialog', 'Sheet')],
  ['ui-dialog-title', of('Dialog')],
  ['bt-sheet-handle', of('Sheet')],
  ['bt-toast-action', of('Toaster')],
  ['bt-card', of('Card')],
  ['bt-badge', of('Badge', 'StatusBadge')],
  ['ui-badge', of('Badge', 'StatusBadge')],
  ['bt-state-copy', of('State')],
  ['bt-skeleton', of('Skeleton')],
  ['ui-skeleton', of('Skeleton')],
  ['bt-row-skeleton', of('RowSkeleton')],
  ['bt-live-list', of('AnimatedList')],
  ['bt-row-grid', of('AnimatedList')],
  ['bt-avatar', of('Avatar')],
  ['ui-avatar-initials', of('Avatar')],
  ['bt-image-frame', IMAGES],
  ['ui-image-frame', IMAGES],
  ['bt-media-glyph', of('WatchImage')],
  ['bt-scroll-region', of('ScrollRegion')],
  ['ui-scroll-box', of('ScrollRegion')],
  ['bt-fold-body', of('Fold')],
  ['bt-segmented', of('Segmented')],
  ['bt-segment-item', of('Segmented')],
];
const BTN = recipe(BUTTONS, 'bt-button', 'button');
const BTN_ON_DIV = recipe(BUTTONS, 'bt-button', 'div');
const SELECT_ON_DIV = recipe(of('Select'), 'bt-select-value', 'div');
const unknown = (word, family, use, tag) =>
  `The class "${word}" on a plain <${tag}> is named inside the "${family}" family of ${use}, and no stylesheet declares it. Use ${use}, or give your own class a name outside that family. How and when: ${DOC}`;

test('every recipe sample is a class the shared stylesheets declare', () => {
  for (const [word] of FAMILIES) assert.ok(RECIPE_CLASSES.has(word), word);
  for (const word of ['bt-button-big', 'bt-card-made-up']) assert.equal(DECLARED_CLASSES.has(word), false, word);
  assert.ok(DECLARED_CLASSES.has('bt-sheet-bottom') && !RECIPE_CLASSES.has('bt-sheet-bottom'), 'a motion class of the sheet');
});

tester.run('bt-design/no-recipe-class', plugin.rules['no-recipe-class'], {
  valid: valid(
    // Page chrome, motion helpers and type styles share the prefix and are no recipe.
    'const a = <nav className="bt-shell-navigation bt-page-title bt-settings-row" />;',
    'const a = <a className="bt-pressable bt-arrive" href="/" />;',
    'const a = <div className="bt-sheet-bottom" />;',
    'const a = <h2 className="bt-heading">Orders</h2>;',
    'const a = <p className="bt-text">Ready</p>;',
    'const a = <span className="bt-sr-only">Close</span>;',
    'const a = <kbd className="ui-kbd">K</kbd>;',
    // Outside every family, a made-up name under the prefix is the page's own.
    'const a = <div className="ui-made-up bt-made-up" />;',
    // A component owns what it does with a class it is handed.
    'const a = <Button className="bt-button bt-card" />;',
    `import { Button as Action } from "${FOUNDATION_ENTRY}"; const a = <Action className="ui-btn" />;`,
    'const a = <Select.Trigger className="bt-select-trigger" />;',
    'const a = <motion.div className="bt-card" />;',
    // Only a whole word is a class: not a part of another class, and not a selector that
    // reaches into a component from outside.
    'const a = <div className="gbt-button build-bt-button bt- ui-" />;',
    'const a = <div className="page-avatar [&_.bt-avatar-initials]:text-sm" />;',
    'const a = <div className={`${prefix}bt-button`} />;',
    'const a = <div className={prefix + "bt-button"} />;',
    // A class that arrives through a variable is not judged.
    'const a = <div className={classes} />;',
    // Not a className, or not a class at all.
    'const a = <div data-kind="bt-button" title="bt-card" />;',
    'const a = <p className="note" style={{ fontFamily: "ui-sans-serif, system-ui" }} />;',
    'const a = <div className={cn("card", kind === "bt-button" && "card-wide")} />;',
  ),
  invalid: [
    ...FAMILIES.map(([word, use]) => invalid(`const a = <div className="${word}" />;`, recipe(use, word, 'div'))),
    // A spread the source does not show may add props, but the class written before it is
    // still written there.
    invalid('const a = <button className="ui-chonk page-chonk" {...keepPress} />;', recipe(BUTTONS, 'ui-chonk', 'button')),
    // A class inside a component's family that no stylesheet declares is not a name to make up.
    invalid('const a = <div className="bt-button-big card" />;', unknown('bt-button-big', 'bt-button', BUTTONS, 'div')),
    invalid('const a = <section className="bt-card-made-up" />;', unknown('bt-card-made-up', 'bt-card', of('Card'), 'section')),
    // One report for each recipe class, at the class itself.
    invalid(
      'const a = <button className="pg-x bt-button bt-button-label" />;',
      {message: BTN, column: 35, endColumn: 44},
      {message: recipe(BUTTONS, 'bt-button-label', 'button'), column: 45, endColumn: 60},
    ),
    invalid('const a = <a className={"bt-button"} href="/" />;', recipe(BUTTONS, 'bt-button', 'a')),
    // The fixed text of a template, with what is computed beside it.
    invalid('const a = <div className={`bt-button ${extra}`} />;', BTN_ON_DIV),
    invalid('const a = <div className={`${extra} bt-button`} />;', BTN_ON_DIV),
    invalid('const a = <div className={`card ${on ? "bt-button" : ""}`} />;', BTN_ON_DIV),
    invalid('const a = <span className={`bt-select-value${label ? "" : " muted"}`} />;', recipe(of('Select'), 'bt-select-value', 'span')),
    invalid('const a = <div className={"bt-button " + extra} />;', BTN_ON_DIV),
    // A string handed to a class helper.
    invalid('const a = <div className={cn("bt-button", className)} />;', BTN_ON_DIV),
    invalid('const a = <div className={clsx("card", wide && "bt-button")} />;', BTN_ON_DIV),
    invalid('const a = <div className={cn("card", ["bt-button"], { "bt-select-value": open })} />;', BTN_ON_DIV, SELECT_ON_DIV),
    // A conditional, alone or inside the helper.
    invalid('const a = <div className={inline ? "page-camp" : "bt-select-value page-select"} />;', SELECT_ON_DIV),
    invalid('const a = <div className={cn(inline ? "page-camp" : "bt-select-value", className)} />;', SELECT_ON_DIV),
    invalid('const a = <div className={(inline ? "bt-button" : "bt-select-value") as string} />;', BTN_ON_DIV, SELECT_ON_DIV),
    invalid(
      'const a = <label className="bt-check page-check"><span className="bt-check-control"><span className="bt-check-drawing" /></span></label>;',
      recipe(CHECK, 'bt-check', 'label'),
      recipe(CHECK, 'bt-check-control', 'span'),
      recipe(CHECK, 'bt-check-drawing', 'span'),
    ),
  ],
});

const unnamed = name =>
  `Give \`${name}\` from "${FOUNDATION_ENTRY}" a name when it is drawn with size="icon": an aria-label, or a child with the bt-sr-only or sr-only class. How and when: ${DOC}`;
const UNNAMED = unnamed('Button');
const button = code => `import { Button } from "${FOUNDATION_ENTRY}"; ${code}`;

tester.run('bt-design/icon-button-name', plugin.rules['icon-button-name'], {
  valid: valid(
    button('const a = <Button size="icon" aria-label="Close"><X /></Button>;'),
    button('const a = <Button size="icon" aria-label="" {...{ "aria-label": "Close" }}><X /></Button>;'),
    button('const a = <Button size="icon" aria-label={`Remove ${name}`}><Trash2 aria-hidden /></Button>;'),
    button('const a = <Button size="icon" aria-label={label}><X /></Button>;'),
    button('const a = <Button size="icon" aria-label={(ready && "Close") || "Fallback"}><X /></Button>;'),
    button('const a = <Button size="icon" {...rest}><X /></Button>;'),
    // An empty name written before a spread the source does not show: the spread may name it.
    button('const a = <Button size="icon" aria-label="" {...rest}><X /></Button>;'),
    button('const a = <Button size="icon" {...{ "aria-label": label }}><X /></Button>;'),
    button('const a = <Button size="icon" {...{ ...rest }}><X /></Button>;'),
    button('const a = <Button size="icon"><X /><span className="bt-sr-only">Close</span></Button>;'),
    button('const a = <Button size="icon"><X /><span className="sr-only">Close</span></Button>;'),
    button('const a = <Button size="icon"><span><X /><b className={cn("bt-sr-only", tone)}>Close</b></span></Button>;'),
    button('const a = <Button size="icon"><span className="bt-sr-only">{label}</span><X /></Button>;'),
    // A label in every branch names the button; words in every branch of a label are a name.
    button('const a = <Button size="icon">{open ? <span className="bt-sr-only">Close</span> : <span className="bt-sr-only">Open</span>}<X /></Button>;'),
    button('const a = <Button size="icon"><span className="bt-sr-only">{open ? "Close" : "Open"}</span><X /></Button>;'),
    button('const a = <Button size="icon"><span className="bt-sr-only">{count}</span><X /></Button>;'),
    button('const a = <Button size="icon"><span className="bt-sr-only">{label || "Close"}</span><X /></Button>;'),
    button('const a = <Button size="icon"><span className="bt-sr-only">{label ?? "Close"}</span><X /></Button>;'),
    button('const a = <Button size="icon"><span className="bt-sr-only">{(ready && "Close") || "Fallback"}</span><X /></Button>;'),
    button('const a = <Button size="icon">{(ready && <span className="bt-sr-only">Close</span>) || <span className="bt-sr-only">Fallback</span>}<X /></Button>;'),
    button('const a = <Button size="icon">{false || <span className="bt-sr-only">Close</span>}<X /></Button>;'),
    // A namespace import, with a name.
    `import * as Ui from "${FOUNDATION_ENTRY}"; const a = <Ui.Button size="icon" aria-label="Close"><X /></Ui.Button>;`,
    `import { ButtonLink } from "${FOUNDATION_ENTRY}"; const a = <ButtonLink href="/search" size="icon" aria-label="Search"><Search /></ButtonLink>;`,
    button('const a = <Button><X /></Button>;'),
    button('const a = <Button size="sm"><X /></Button>;'),
    button('const a = <Button size={size}><X /></Button>;'),
    `import { Button } from "${FOUNDATION_ENTRY}"; function Row({ Button }) { return <Button size="icon" />; }`,
    // Not the foundation button: a local one, another component, the older package, or no
    // default export to take.
    'const a = <Button size="icon"><X /></Button>;',
    'const a = <Chip size="icon"><X /></Chip>;',
    'const a = <Toolbar.Button size="icon"><X /></Toolbar.Button>;',
    'import { Button } from "@beirut-time/ui"; const a = <Button size="icon"><X /></Button>;',
    `import DefaultButton from "${FOUNDATION_ENTRY}"; const a = <DefaultButton size="icon"><X /></DefaultButton>;`,
    `import * as Ui from "${FOUNDATION_ENTRY}"; const a = <Ui.Other size="icon"><X /></Ui.Other>;`,
    `import type * as Ui from "${FOUNDATION_ENTRY}"; const a = <Ui.Button size="icon"><X /></Ui.Button>;`,
  ),
  invalid: [
    invalid(button('const a = <Button size="icon"><X /></Button>;'), UNNAMED),
    invalid(button('const a = <Button size="icon" variant="ghost" onClick={close} />;'), UNNAMED),
    invalid(button('const a = <Button size={"icon"}><X aria-hidden /></Button>;'), UNNAMED),
    invalid(button('const a = <Button size={compact ? "icon" : "sm"}><X /></Button>;'), UNNAMED),
    invalid(button('const a = <Button size="icon" aria-label=""><X /></Button>;'), UNNAMED),
    invalid(button('const a = <Button size="icon" aria-label={ready ? "Close" : ""}><X /></Button>;'), UNNAMED),
    invalid(button('const a = <Button size="icon" {...{ "aria-label": "" }}><X /></Button>;'), UNNAMED),
    invalid(button('const a = <Button size="icon" aria-label="Close" {...{ "aria-label": "" }}><X /></Button>;'), UNNAMED),
    invalid(button('const a = <Button size="icon" aria-label={undefined}><X /></Button>;'), UNNAMED),
    invalid(button('const a = <Button size="icon" aria-label={null}><X /></Button>;'), UNNAMED),
    invalid(button('const a = <Button size="icon" aria-label><X /></Button>;'), UNNAMED),
    invalid(button('const a = <Button size="icon" aria-label={ready && "Close"}><X /></Button>;'), UNNAMED),
    // The foundation button passes on no title and no aria-labelledby, so neither names it.
    invalid(button('const a = <Button size="icon" title="Cycle theme"><SunMoon /></Button>;'), UNNAMED),
    invalid(button('const a = <Button size="icon" aria-labelledby="save-title"><Check /></Button>;'), UNNAMED),
    invalid(button('const a = <Button size="icon" {...{}}><X /></Button>;'), UNNAMED),
    invalid(button('const a = <Button size="icon"><span className="bt-sr-only" /><X /></Button>;'), UNNAMED),
    invalid(button('const a = <Button size="icon"><X fallback={<span className="bt-sr-only">Close</span>} /></Button>;'), UNNAMED),
    invalid(button('const a = <Button size="icon">{open && <span className="bt-sr-only">Close</span>}<X /></Button>;'), UNNAMED),
    invalid(button('const a = <Button size="icon">{ready || <span className="bt-sr-only">Close</span>}<X /></Button>;'), UNNAMED),
    invalid(button('const a = <Button size="icon">{ready ?? <span className="bt-sr-only">Close</span>}<X /></Button>;'), UNNAMED),
    invalid(button('const a = <Button size="icon">{open ? <span className="bt-sr-only">Close</span> : <X />}</Button>;'), UNNAMED),
    invalid(button('const a = <Button size="icon"><X className="size-4 not-sr-only" /></Button>;'), UNNAMED),
    invalid(button('const a = <Button size="icon" className="bt-sr-only-row"><X /></Button>;'), UNNAMED),
    invalid(button('const a = <div><Button size="icon"><X /></Button><span className="bt-sr-only">Close</span></div>;'), UNNAMED),
    invalid(`import { Button as IconButton } from "${FOUNDATION_ENTRY}"; const a = <IconButton size="icon"><X /></IconButton>;`, UNNAMED),
    invalid(`import { ButtonLink } from "${FOUNDATION_ENTRY}"; const a = <ButtonLink href="/search" size="icon"><Search /></ButtonLink>;`, unnamed('ButtonLink')),
    // A hidden label that can be empty is no name.
    invalid(button('const a = <Button size="icon"><span className="bt-sr-only">{ready ? "Close" : ""}</span><X /></Button>;'), UNNAMED),
    invalid(button('const a = <Button size="icon"><span className="bt-sr-only">{null}</span><X /></Button>;'), UNNAMED),
    invalid(button('const a = <Button size="icon"><span className="bt-sr-only">{""}</span><X /></Button>;'), UNNAMED),
    invalid(button('const a = <Button size="icon"><span className="bt-sr-only">{"  "}</span><X /></Button>;'), UNNAMED),
    invalid(button('const a = <Button size="icon"><span className="bt-sr-only">{undefined}</span><X /></Button>;'), UNNAMED),
    invalid(button('const a = <Button size="icon"><span className="bt-sr-only">{false}</span><X /></Button>;'), UNNAMED),
    invalid(button('const a = <Button size="icon"><span className="bt-sr-only">{ready && "Close"}</span><X /></Button>;'), UNNAMED),
    invalid(button('const a = <Button size="icon"><span className="bt-sr-only">{(ready && "Close") ?? "Fallback"}</span><X /></Button>;'), UNNAMED),
    invalid(
      button('const a = <Button size="icon">{(ready && <span className="bt-sr-only">Close</span>) ?? <span className="bt-sr-only">Fallback</span>}<X /></Button>;'),
      UNNAMED,
    ),
    // A relative path, an /index ending, an extension and a namespace import reach the same Button.
    invalid('import { Button } from "../../packages/ui/src/foundation"; const a = <Button size="icon"><X /></Button>;', UNNAMED),
    invalid('import { Button } from "../../packages/ui/src/foundation/button.tsx"; const a = <Button size="icon"><X /></Button>;', UNNAMED),
    invalid(`import { Button } from "${FOUNDATION_ENTRY}/index"; const a = <Button size="icon"><X /></Button>;`, UNNAMED),
    invalid(`import { Button } from "${FOUNDATION_ENTRY}/index.ts"; const a = <Button size="icon"><X /></Button>;`, UNNAMED),
    invalid(`import * as Ui from "${FOUNDATION_ENTRY}"; const a = <Ui.Button size="icon"><X /></Ui.Button>;`, UNNAMED),
  ],
});

// A lint message tells someone which component to import and from where, so every entry has
// to name something the foundation entry really exports.
describe('foundation component list', () => {
  const index = readFileSync(join(ROOT, 'packages/ui/src/foundation/index.ts'), 'utf8');
  const exported = new Set(
    [...index.matchAll(/^export\s*\{([^}]*)\}\s*from/gm)].flatMap(([, names]) => names.split(',').map(name => name.trim().split(/\s+as\s+/).at(-1)).filter(Boolean)),
  );

  it('names a real export of the foundation entry in every entry', () => {
    assert.ok(exported.size > 20, 'the foundation entry was read');
    for (const component of SHARED_COMPONENTS) {
      assert.equal(component.from, FOUNDATION_ENTRY, component.name);
      assert.ok(exported.has(component.name), `${component.name} is exported by ${FOUNDATION_ENTRY}`);
      assert.ok(existsSync(join(ROOT, component.doc)), `${component.name}: ${component.doc} exists`);
    }
  });

  it('lists each component once', () => {
    const names = SHARED_COMPONENTS.map(component => component.name);
    assert.equal(new Set(names).size, names.length);
  });

  it('lists only libraries the shared package really depends on', () => {
    const {dependencies} = JSON.parse(readFileSync(join(ROOT, 'packages/ui/package.json'), 'utf8'));
    for (const component of SHARED_COMPONENTS) for (const library of component.libraries ?? []) assert.ok(library in dependencies, `${component.name}: ${library}`);
  });
});

// The recipe classes are what bt-components.css declares and the `ui-` classes of ui.css. Each
// one must belong to a listed component, or be named as a recipe no component draws, so a
// recipe added to those sheets cannot be left for anyone to write by hand unnoticed.
describe('recipe classes', () => {
  it('reads the recipes from the two shared sheets and nothing else', () => {
    assert.ok(RECIPE_CLASSES.size > 100, `${RECIPE_CLASSES.size} recipe classes`);
    for (const word of ['bt-button', 'bt-field-label', 'bt-sr-only', 'ui-btn', 'ui-select-menu']) assert.ok(RECIPE_CLASSES.has(word), word);
    // Page chrome, motion helpers and the type scale of other sheets share the prefix only.
    for (const word of ['bt-pressable', 'bt-window', 'bt-shade', 'bt-sheet-bottom', 'bt-arrive', 'bt-caption', 'ui-card', 'ui-filter-chip']) {
      assert.ok(DECLARED_CLASSES.has(word), `${word} is declared`);
      assert.equal(RECIPE_CLASSES.has(word), false, `${word} is no recipe`);
    }
    for (const word of RECIPE_CLASSES) assert.ok(DECLARED_CLASSES.has(word), word);
    assert.equal([...DECLARED_CLASSES].some(word => word.startsWith('bt-shell-') && recipeOwners(word).length), false, 'page chrome has no owner');
  });

  it('gives every recipe class an owner, or names it as having none', () => {
    const homeless = [...RECIPE_CLASSES].filter(word => !recipeOwners(word).length && !isRecipeWithoutComponent(word));
    assert.deepEqual(homeless, []);
  });

  it('names only recipes that exist, each with its reason, and none that a component owns', () => {
    for (const [family, reason] of Object.entries(RECIPES_WITHOUT_A_COMPONENT)) {
      assert.ok(RECIPE_CLASSES.has(family), `${family} is a recipe`);
      assert.deepEqual(recipeOwners(family), [], `${family} has no owner`);
      assert.ok(reason.length > 20, family);
    }
  });

  it('gives every family of an entry at least one recipe class, so none is a name alone', () => {
    for (const component of SHARED_COMPONENTS) {
      for (const family of component.recipes ?? []) {
        assert.ok([...RECIPE_CLASSES].some(word => word === family || word.startsWith(`${family}-`)), `${component.name}: ${family}`);
      }
    }
  });

  it('reports a made-up class only inside a family', () => {
    assert.deepEqual(recipeFamily('bt-button-big').family, 'bt-button');
    assert.deepEqual(recipeFamily('bt-made-up').owners, []);
    assert.deepEqual(recipeFamily('ui-made-up').owners, []);
    assert.deepEqual(recipeFamily('bt-buttons').owners, []);
  });
});

describe('module names', () => {
  it('brings the entry, an /index ending, an extension and a relative path into the foundation to one form', () => {
    for (const source of [FOUNDATION_ENTRY, `${FOUNDATION_ENTRY}/index`, `${FOUNDATION_ENTRY}/index.ts`, `${FOUNDATION_ENTRY}.ts`]) {
      assert.equal(moduleName(source, 'web/features/example.tsx', ROOT), FOUNDATION_ENTRY, source);
    }
    assert.equal(moduleName('../../packages/ui/src/foundation', 'web/features/example.tsx', ROOT), FOUNDATION_ENTRY);
    assert.equal(moduleName('../../packages/ui/src/foundation/button.tsx', 'web/features/example.tsx', ROOT), FOUNDATION_ENTRY);
    assert.equal(moduleName('./button', 'packages/ui/src/foundation/dialog.tsx', ROOT), FOUNDATION_ENTRY);
    assert.equal(moduleName('../../../packages/ui/src/foundation', join(ROOT, 'web/features/listing/view.tsx'), '/'), FOUNDATION_ENTRY);
  });

  it('leaves a package name, the older entries and a path outside the foundation as written', () => {
    for (const source of ['sonner', '@radix-ui/react-dialog', '@beirut-time/ui', '@/shell/primitives', `${FOUNDATION_ENTRY}-extra`, '../../packages/ui/src/state', './view']) {
      assert.equal(moduleName(source, 'web/features/example.tsx', ROOT), source, source);
    }
  });
});

// How the rules reach plain lint: a hard error everywhere except the files recorded.json lists
// under that rule. Every case asks a real ESLint what it would do with a file, never the
// config's own text.
const ON = Object.fromEntries(DESIGN_RULES.map(rule => [rule, 2]));
const ABSENT = Object.fromEntries(DESIGN_RULES.map(rule => [rule, undefined]));

/** A linter that knows only the given config, on top of a parser for every script file, so
 *  the factory is judged alone. */
const linter = config =>
  new ESLint({
    cwd: ROOT,
    overrideConfigFile: true,
    overrideConfig: [{files: ['**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}'], languageOptions: {parser, parserOptions: {ecmaFeatures: {jsx: true}}}}, ...config],
  });

/** What a linter would do with each rule in a file: 2 an error, 0 off, undefined when the rule
 *  does not reach the file at all. */
async function severities(eslint, file) {
  const config = await eslint.calculateConfigForFile(join(ROOT, file));
  const level = entry => {
    const value = Array.isArray(entry) ? entry[0] : entry;
    return value === 'error' ? 2 : value === 'off' ? 0 : value;
  };
  return Object.fromEntries(DESIGN_RULES.map(rule => [rule, level(config?.rules?.[rule])]));
}

const RECORD = {
  'bt-design/no-native-control': {'web/features/old/picker.tsx': 2},
  'bt-design/no-wrapped-import': {'web/features/old/window.tsx': 1},
  'bt-design/no-recipe-class': {'web/features/old/window.tsx': 3, 'web/app/(account)/orders/[id]/page.tsx': 1},
  'bt-design/icon-button-name': {'web/features/old/paid-off.tsx': 0},
};

describe('design system lint config', {timeout: 60_000}, () => {
  it('has the four rules', () => {
    assert.deepEqual(DESIGN_RULES, ['bt-design/no-native-control', 'bt-design/no-wrapped-import', 'bt-design/no-recipe-class', 'bt-design/icon-button-name']);
  });

  it('holds the web app code, and leaves the shared package, tests, fixtures, scripts and public files alone', async () => {
    const eslint = linter(designSystem({}));
    for (const file of ['web/features/orders/view.tsx', 'web/app/(account)/orders/page.tsx', 'web/shell/phone-navigation.tsx', 'web/lib/format.ts', 'web/proxy.ts']) {
      assert.deepEqual(await severities(eslint, file), ON, file);
    }
    for (const file of [
      'packages/ui/src/foundation/select.tsx',
      'packages/ui/src/toaster.tsx',
      ...['js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'mts', 'cts'].flatMap(extension => [`web/features/orders/view.test.${extension}`, `web/lib/format.spec.${extension}`]),
      'web/tests/browser/orders.spec.ts',
      'web/tests/worst-case.ts',
      'web/features/orders/fixtures/order.ts',
      'web/scripts/generate-nav.mjs',
      'web/public/sw.js',
    ]) {
      assert.deepEqual(await severities(eslint, file), ABSENT, file);
    }
  });

  it('turns each rule off only for the files the record lists under that rule', async () => {
    const eslint = linter(designSystem(RECORD));
    assert.deepEqual(await severities(eslint, 'web/features/old/picker.tsx'), {...ON, 'bt-design/no-native-control': 0});
    assert.deepEqual(await severities(eslint, 'web/features/old/window.tsx'), {...ON, 'bt-design/no-wrapped-import': 0, 'bt-design/no-recipe-class': 0});
    // A rule recorded at zero and a file the record has never seen get the hard error.
    assert.deepEqual(await severities(eslint, 'web/features/old/paid-off.tsx'), ON);
    assert.deepEqual(await severities(eslint, 'web/features/new/picker.tsx'), ON);
  });

  it('reads a recorded path as that one file, brackets and all', async () => {
    const eslint = linter(designSystem(RECORD));
    assert.deepEqual(await severities(eslint, 'web/app/(account)/orders/[id]/page.tsx'), {...ON, 'bt-design/no-recipe-class': 0});
    // Read as a pattern, "[id]" would mean a folder called i or d.
    assert.deepEqual(await severities(eslint, 'web/app/(account)/orders/i/page.tsx'), ON);
    assert.deepEqual(await severities(eslint, 'web/app/(account)/orders/d/page.tsx'), ON);
  });

  it('lets a recorded file through and fails the same misuse in any other file', async () => {
    const eslint = linter(designSystem(RECORD));
    const lint = async file => {
      const [result] = await eslint.lintText('export const picker = <select />;\n', {filePath: join(ROOT, file)});
      return result.messages.map(({ruleId, severity}) => ({ruleId, severity}));
    };
    assert.deepEqual(await lint('web/features/old/picker.tsx'), []);
    assert.deepEqual(await lint('web/features/new/picker.tsx'), [{ruleId: 'bt-design/no-native-control', severity: 2}]);
    // Recorded under other rules only: this one still fails.
    assert.deepEqual(await lint('web/features/old/window.tsx'), [{ruleId: 'bt-design/no-native-control', severity: 2}]);
  });

  it('gives the census every rule for every file in scope, a recorded one included', async () => {
    const eslint = linter([...designSystem(RECORD), designSystemCensus()]);
    for (const files of Object.values(RECORD)) for (const file of Object.keys(files)) assert.deepEqual(await severities(eslint, file), ON, file);
    assert.deepEqual(await severities(eslint, 'packages/ui/src/foundation/select.tsx'), ABSENT);
    assert.deepEqual(await severities(eslint, 'web/features/orders/view.test.tsx'), ABSENT);
  });

  it('reads recorded.json when it is given no record', () => {
    assert.deepEqual(designSystem(), designSystem(readRecorded()));
  });
});

describe('the record against a census', () => {
  const rule = 'bt-design/no-recipe-class';
  const at = files => ({[rule]: files});

  it('agrees when every count is the same', () => {
    assert.deepEqual(recordIssues(at({'web/features/a.tsx': 2}), at({'web/features/a.tsx': 2})), []);
  });

  it('fails when a recorded file stops breaking the rule', () => {
    assert.deepEqual(recordIssues(at({'web/features/a.tsx': 2}), at({})), [`web/features/a.tsx: ${rule} no longer finds anything; remove the record so the rule holds this file`]);
  });

  it('fails when a file with no record breaks the rule', () => {
    assert.deepEqual(recordIssues(at({}), at({'web/features/b.tsx': 1})), [`web/features/b.tsx: ${rule} has 1 finding(s) and no record; use the foundation component the message names`]);
  });

  it('fails when a recorded count moves either way, or a record is no positive whole number', () => {
    assert.equal(recordIssues(at({'web/features/a.tsx': 2}), at({'web/features/a.tsx': 3})).length, 1);
    assert.equal(recordIssues(at({'web/features/a.tsx': 2}), at({'web/features/a.tsx': 1})).length, 1);
    assert.equal(recordIssues(at({'web/features/a.tsx': 0}), at({})).length, 1);
    assert.equal(recordIssues({'bt-design/no-such-rule': {}}, {}).length, 1);
  });
});

describe('the record against its accepted ceiling', () => {
  const rule = 'bt-design/no-recipe-class';
  const at = files => ({[rule]: files});

  it('passes an entry at or under its ceiling, and a removed one', () => {
    assert.deepEqual(recordCeilingIssues(at({'web/features/a.tsx': 2}), at({'web/features/a.tsx': 2})), []);
    assert.deepEqual(recordCeilingIssues(at({'web/features/a.tsx': 1}), at({'web/features/a.tsx': 2})), []);
    assert.deepEqual(recordCeilingIssues(at({}), at({'web/features/a.tsx': 2})), []);
  });

  it('fails an entry that is added or raised', () => {
    assert.deepEqual(recordCeilingIssues(at({'web/features/a.tsx': 3}), at({'web/features/a.tsx': 2})), [`web/scripts/lint-design/recorded.json: ${rule} for web/features/a.tsx cannot grow past 2; use the foundation component the rule names instead`]);
    assert.equal(recordCeilingIssues(at({'web/features/b.tsx': 1}), at({})).length, 1);
  });

  it('holds a raise committed on a branch to the anchored ceiling', async t => {
    const native = 'bt-design/no-native-control', file = 'web/features/review/picker.tsx';
    const pickers = count => `export const pickers = <>${'<select />'.repeat(count)}</>;\n`;
    const record = count => Object.fromEntries(DESIGN_RULES.map(name => [name, name === native ? {[file]: count} : {}]));

    const branch = scratchHistory(t);
    branch.commit({[file]: pickers(1), [RECORD_PATH]: record(1)});
    branch.branch('feature');
    branch.commit({[file]: pickers(2), [RECORD_PATH]: record(2)});
    assert.deepEqual((await acceptedRecord(branch.root))[native], {[file]: 1});
    assert.equal(recordCeilingIssues(record(2), await acceptedRecord(branch.root)).length, 1);

    const merged = scratchHistory(t);
    merged.commit({[file]: pickers(1), [RECORD_PATH]: record(1)});
    merged.commit({[file]: pickers(2), [RECORD_PATH]: record(2)});
    assert.deepEqual((await acceptedRecord(merged.root))[native], {[file]: 1}, 'the first copy stays a ceiling on main');

    // Before main holds a record, a census of main's bytes bounds it, so a new entry cannot appear.
    const fresh = scratchHistory(t);
    fresh.commit({[file]: pickers(1)});
    fresh.branch('feature');
    fresh.commit({[file]: pickers(2), 'web/features/review/other.tsx': pickers(1), [RECORD_PATH]: {...record(2), [native]: {[file]: 2, 'web/features/review/other.tsx': 1}}});
    assert.deepEqual((await acceptedRecord(fresh.root))[native], {[file]: 1});
  });
});

describe('design system rules on the real tree', {timeout: 300_000}, () => {
  const recorded = readRecorded();
  // The web app's own lint setup, as the lint script loads it.
  const plain = new ESLint({cwd: ROOT, overrideConfigFile: join(ROOT, 'web/eslint.config.mjs')});

  it('records exactly what a census of the tree finds', async () => {
    assert.deepEqual(recordIssues(recorded, await census()), []);
  });

  it('records nothing past the ceiling its anchors and main allow', async () => {
    assert.deepEqual(recordCeilingIssues(recorded, await acceptedRecord()), []);
  });

  it('excepts in plain lint exactly the recorded rules of each recorded file', async () => {
    const files = new Set(Object.values(recorded).flatMap(Object.keys));
    for (const file of files) {
      const expected = Object.fromEntries(DESIGN_RULES.map(rule => [rule, (recorded[rule]?.[file] ?? 0) > 0 ? 0 : 2]));
      assert.deepEqual(await severities(plain, file), expected, file);
    }
  });

  it('fails plain lint on a misuse in a file with no record', async () => {
    const file = 'web/features/lint-design-probe.tsx';
    assert.deepEqual(await severities(plain, file), ON);
    const [result] = await plain.lintText('export const Probe = () => <select />;\n', {filePath: join(ROOT, file)});
    assert.deepEqual(result.messages.map(({ruleId, severity, message}) => ({ruleId, severity, message})), [{ruleId: 'bt-design/no-native-control', severity: 2, message: SELECT}]);
  });

  it('fails the real lint command on a planted misuse, and passes once it is gone', () => {
    const script = JSON.parse(readFileSync(join(ROOT, 'web/package.json'), 'utf8')).scripts.lint;
    assert.equal(script, 'cd .. && web/node_modules/.bin/eslint --config web/eslint.config.mjs web packages/ui/src --max-warnings 0');
    const run = () =>
      spawnSync(process.execPath, [join(ROOT, 'web/node_modules/eslint/bin/eslint.js'), '--config', 'web/eslint.config.mjs', 'web', 'packages/ui/src', '--max-warnings', '0'], {cwd: ROOT, encoding: 'utf8', timeout: 120_000});
    const probe = join(ROOT, 'web/features/lint-design-probe.tsx');
    assert.equal(existsSync(probe), false);
    try {
      writeFileSync(probe, 'export const Probe = () => <select />;\n');
      const failed = run();
      assert.equal(failed.status, 1, failed.stdout + failed.stderr);
      assert.match(failed.stdout, /web\/features\/lint-design-probe\.tsx/);
      assert.match(failed.stdout, /bt-design\/no-native-control/);
      assert.match(failed.stdout, /1 problem \(1 error, 0 warnings\)/);
    } finally {
      unlinkSync(probe);
    }
    const clean = run();
    assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  });
});
