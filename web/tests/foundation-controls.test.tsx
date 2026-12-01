import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { KeyboardEvent, KeyboardEventHandler } from 'react';
import { readFileSync } from 'node:fs';
import { Avatar, Badge, Button, ButtonLink, Card, CheckBox, Checkbox, CopySquare, Fold, ImageFrame, Input, Radio, RowSkeleton, Skeleton, State, Switch, Textarea, copyText, identifierKeyboard, initialsOf, isCommitEnter, typedKeyboard } from '@beirut-time/ui/foundation';
import { usableImageSource } from '../../packages/ui/src/foundation/initials';
import { Button as OlderButton } from '../../packages/ui/src/button';
import { ImageFrame as PageImageFrame } from '../../packages/ui/src/image-frame';
import { NAMES, TEXT } from './fixtures/worst-case';

const css = readFileSync(new URL('../styles/bt-components.css',import.meta.url),'utf8');
describe('canonical controls use named native semantics and stable state boxes', () => {
  it('keeps the same label and parts for idle, pending, disabled and success', () => {
    for (const state of ['idle','busy','disabled','success']) {
      const html = renderToStaticMarkup(<Button busy={state === 'busy'} disabled={state === 'disabled'} success={state === 'success'}>{TEXT.expandedLabel}</Button>);
      expect(html).toContain(TEXT.expandedLabel);
      expect(html).toContain('class="bt-button bt-pressable"');
      expect(html).toContain('bt-button-progress');
      expect(html).toContain('bt-button-result');
      expect(html).toContain('type="button"');
      if (state === 'busy') expect(html).toContain('aria-busy="true"');
      if (state === 'busy' || state === 'disabled') expect(html).toContain('disabled=""');
    }
    expect(css).toContain(':where(.bt-button[data-busy] .bt-button-label) { opacity: 0; }');
    expect(css).not.toContain('visibility: hidden');
  });
  it('disabled action links block activation without trapping Tab after a pointer focus', () => {
    const action = ButtonLink({href:'#preview',children:'Unavailable',disabled:true}), key = action.props.onKeyDown as KeyboardEventHandler<HTMLAnchorElement>, preventDefault = vi.fn(), currentTarget = {dataset:{}} as HTMLAnchorElement;
    key({key:'Tab',currentTarget,preventDefault} as unknown as KeyboardEvent<HTMLAnchorElement>);expect(preventDefault).not.toHaveBeenCalled();
    key({key:'Enter',currentTarget,preventDefault} as unknown as KeyboardEvent<HTMLAnchorElement>);expect(preventDefault).toHaveBeenCalledOnce();
  });
  it('requires named input/textarea fields with associated hints/errors and real input modes', () => {
    const input = renderToStaticMarkup(<Input id="bid" label="قيمة العرض" value="123.45" inputMode="decimal" error="تحقق من القيمة" hint="USD" />);
    expect(input).toContain('for="bid"');expect(input).toContain('id="bid"');
    expect(input).toContain('aria-describedby="bid-hint bid-error"');
    expect(input).toContain('aria-invalid="true"');expect(input).toContain('role="alert"');
    expect(input).toContain('inputMode="decimal"');
    const textarea = renderToStaticMarkup(<Textarea id="notes" label="Description" value={TEXT.description} readOnly />);
    expect(textarea).toContain(TEXT.description);expect(textarea).toContain('readOnly=""');
    expect(css).toContain('@media (max-width: 48rem), (pointer: coarse)');
    expect(css).toContain('font-size: max(1rem, 16px)');
  });
  it('checkbox, radio and switch use native inputs with linked labels and an actual full-size hit area', () => {
    const checkbox = renderToStaticMarkup(<Checkbox id="accept" label={TEXT.expandedLabel} checked />);
    expect(checkbox).toContain('type="checkbox"');expect(checkbox).toContain('for="accept"');expect(checkbox).toContain('checked=""');
    expect(renderToStaticMarkup(<Radio name="delivery" label="Collection" checked />)).toContain('type="radio"');
    expect(renderToStaticMarkup(<Switch label="تنبيهات" checked />)).toContain('role="switch"');
    expect(css).toContain(':where(.bt-check-control)');
    expect(css).toContain('inline-size: var(--bt-hit-target); block-size: var(--bt-hit-target)');
    expect(css).toContain('.bt-check:focus-visible + .bt-check-drawing');
  });
  it('empty stays quiet, loading is status and canonical errors are alerts', () => {
    expect(renderToStaticMarkup(<State title="No watches" body={TEXT.arabicTitle} />)).not.toContain('role="alert"');
    expect(renderToStaticMarkup(<State kind="loading" title="Loading" body="Please wait" />)).toContain('role="status"');
    const error = renderToStaticMarkup(<State kind="error" title="تعذر التحميل" body={TEXT.literalMarkup}><Button>Retry</Button></State>);
    expect(error).toContain('role="alert"');expect(error).toContain('&lt;b&gt;');expect(error).not.toContain('<h1');
  });
  it('fold starts at the declared state with keyboard accessibility and no second layout recipe', () => {
    const closed = renderToStaticMarkup(<Fold label="Details" open={false} onOpenChange={()=>{}}><p>{TEXT.description}</p></Fold>);
    expect(closed).toContain('aria-expanded="false"');expect(closed).toContain('inert=""');expect(closed).toContain('class="bt-fold-content"');
    expect(css).not.toContain('grid-template-rows: 0fr');
    expect(renderToStaticMarkup(<Card><Badge>Ready</Badge><Skeleton/><RowSkeleton/></Card>)).toContain('aria-hidden="true"');
  });
});

describe('the one button: raised for every action, flat only where it asks', () => {
  const tags = (html: string) => html.match(/<(?:button|a)\b[^>]*>/)?.[0] ?? '';
  it('draws the raised look in every tone and size from the variant, never with the scaling press', () => {
    for (const variant of ['default','outline','ghost','destructive'] as const) for (const size of ['default','sm'] as const) {
      const button = tags(renderToStaticMarkup(<Button raised variant={variant} size={size}>{TEXT.expandedLabel}</Button>));
      expect(button).toContain('class="bt-button bt-raised"');expect(button).toContain('data-raised=""');
      expect(button).toContain(`data-variant="${variant}"`);expect(button).toContain(`data-size="${size}"`);
      expect(button).not.toContain('bt-pressable');
      const link = tags(renderToStaticMarkup(ButtonLink({href:'/en/sell',raised:true,variant,size,children:NAMES.long})));
      expect(link).toContain('class="bt-button bt-raised"');expect(link).toContain('data-raised=""');expect(link).toContain(`data-variant="${variant}"`);
    }
    expect(tags(renderToStaticMarkup(<Button>{NAMES.short}</Button>))).not.toContain('data-raised');
    expect(tags(renderToStaticMarkup(<Button raised>{NAMES.short}</Button>))).toContain('type="button"');
    expect(tags(renderToStaticMarkup(<Button raised type="submit">{NAMES.short}</Button>))).toContain('type="submit"');
  });
  it('an icon-only action is a raised square at both sizes that carries its own name', () => {
    for (const size of ['icon','icon-sm'] as const) {
      const html = renderToStaticMarkup(<Button raised variant="outline" size={size} aria-label={NAMES.arabic}><svg aria-hidden="true" /></Button>);
      expect(tags(html)).toContain(`data-size="${size}"`);expect(tags(html)).toContain(`aria-label="${NAMES.arabic}"`);expect(tags(html)).toContain('data-raised=""');
    }
    expect(css).toContain(':where(.bt-button[data-raised]:is([data-size="icon"], [data-size="icon-sm"])) { --bt-button-pad: 0px; inline-size: var(--bt-raised-block); padding-inline: 0; flex: none; }');
    expect(css).toContain(':where(.bt-button[data-raised][data-size="icon-sm"]) { inline-size: var(--bt-raised-block-small); block-size: var(--bt-raised-block-small);');
  });
  it('a disabled button with a reason keeps its place and names the reason under it', () => {
    const html = renderToStaticMarkup(<Button raised disabled id="publish" aria-describedby="publish-hint" reason={TEXT.arabicTitle}>{TEXT.expandedLabel}</Button>);
    expect(html.startsWith('<span class="bt-button-reasoned"><button')).toBe(true);
    expect(html).toContain('aria-describedby="publish-hint publish-reason"');expect(html).toContain('disabled=""');
    expect(html).toContain(`<span id="publish-reason" class="bt-button-reason">${TEXT.arabicTitle}</span></span>`);
    expect(html.indexOf('</button>')).toBeLessThan(html.indexOf('bt-button-reason"'));
    const enabled = renderToStaticMarkup(<Button raised id="publish" reason={TEXT.arabicTitle}>{TEXT.expandedLabel}</Button>);
    expect(enabled.startsWith('<span class="bt-button-reasoned"><button')).toBe(true);expect(enabled).not.toContain('bt-button-reason"');expect(enabled).not.toContain('aria-describedby');
    const generated = renderToStaticMarkup(<Button raised disabled reason="Add a photo first">Publish</Button>);
    const id = /<span id="([^"]+)" class="bt-button-reason">/.exec(generated)?.[1];
    expect(id).toBeTruthy();expect(generated).toContain(`aria-describedby="${id}"`);
    expect(renderToStaticMarkup(<Button raised disabled>Publish</Button>).startsWith('<button')).toBe(true);
    expect(css).toContain(':where(.bt-button-reason) { color: var(--bt-muted-foreground); font-size: var(--bt-text-small); line-height: var(--bt-leading-body); text-align: start; overflow-wrap: anywhere; }');
    expect(css).toContain(':where(.bt-button[data-raised]:disabled, .bt-button[data-raised][aria-disabled="true"]) { opacity: 0.5; pointer-events: none; }');
  });
  it('the older button raises every action and keeps the older class names pages select on: neutral tones, icon squares, flat only on request', () => {
    const older = (props: Parameters<typeof OlderButton>[0]) => tags(renderToStaticMarkup(<OlderButton {...props} />));
    for (const variant of ['outline','ghost'] as const) {
      const html = older({variant,children:NAMES.long});
      expect(html).toContain('class="bt-button bt-raised ui-btn"');expect(html).toContain('data-raised=""');expect(html).toContain(`data-variant="${variant}"`);
    }
    expect(older({children:'Save'})).toContain('class="bt-button bt-raised ui-btn"');
    expect(older({variant:'destructive',children:'Withdraw'})).toContain('class="bt-button bt-raised ui-btn"');
    expect(older({size:'sm',variant:'outline',children:'Edit'})).toContain('class="bt-button bt-raised ui-btn"');
    expect(older({chonk:true,size:'sm',className:'pg-head-action',children:'Watch'})).toContain('class="bt-button bt-raised ui-chonk pg-chonk pg-chonk-primary pg-chonk-sm pg-head-action"');
    expect(older({children:'Save'})).toContain('data-variant="default"');expect(older({children:'Save'})).not.toContain('type=');
    expect(older({variant:'destructive',children:'Withdraw'})).toContain('data-variant="destructive"');
    expect(older({size:'sm',variant:'outline',children:'Edit'})).toContain('data-size="sm"');
    expect(older({className:'button-secondary',children:'Cancel'})).toContain('data-variant="outline"');
    const chonk = older({chonk:true,type:'submit',children:'Get prices'});
    expect(chonk).toContain('class="bt-button bt-raised ui-chonk pg-chonk pg-chonk-primary"');expect(older({chonk:true,raised:false,children:'Go'})).toContain('data-raised=""');expect(chonk).toContain('type="submit"');
    const icon = older({size:'icon','aria-label':'Close',children:<svg aria-hidden="true" />});
    expect(icon).toContain('data-raised=""');expect(icon).toContain('data-variant="outline"');expect(icon).toContain('data-size="icon"');expect(icon).toContain('aria-label="Close"');
    expect(icon).toContain('class="bt-button bt-raised ui-btn"');expect(icon).not.toMatch(/pg-iconbtn|pg-chonk/);
    expect(older({chonk:true,size:'icon','aria-label':'Close',children:'x'})).toContain('class="bt-button bt-raised ui-btn"');
    expect(older({size:'icon',variant:'destructive','aria-label':'Remove',children:'x'})).toContain('data-variant="destructive"');
    const flat = renderToStaticMarkup(<OlderButton raised={false} variant="outline">Back</OlderButton>);
    expect(flat).toBe('<button class="ui-btn ui-btn-outline ui-btn-md">Back</button>');
    expect(renderToStaticMarkup(<OlderButton raised={false} variant="ghost" size="icon" aria-label="Close"><svg aria-hidden="true" /></OlderButton>)).toContain('class="ui-btn ui-btn-ghost ui-btn-icon pg-iconbtn"');
    expect(renderToStaticMarkup(<OlderButton raised={false} size="sm">Next</OlderButton>)).toContain('class="ui-btn ui-btn-default ui-btn-sm"');
    expect(renderToStaticMarkup(<OlderButton chonk>Go</OlderButton>)).toContain('<span class="bt-button-label">Go</span>');
  });
  it('draws the recipe from the raised tokens, lifts on hover only for a fine pointer and leaves the press time to the motion sheet', () => {
    expect(css).toContain('block-size: var(--bt-raised-block); padding-block: 0; padding-inline: var(--bt-space-4); border: 0; border-radius: var(--bt-radius-raised); background: transparent;');
    expect(css).toContain('font-size: var(--bt-raised-text); font-weight: var(--bt-weight-strong); letter-spacing: -0.006em; white-space: nowrap;');
    expect(css).toContain('--bt-button-base: oklch(from var(--bt-primary) calc(l - 0.10) c h)');
    expect(css).toMatch(/@media \(hover: hover\) and \(pointer: fine\) \{\n {4}:where\(\.bt-button\[data-raised\]:hover\)::after/);
    expect(css).not.toMatch(/transition|prefers-reduced-motion/);
    // A press moves the layers, never the whole button: nothing scales a raised button.
    expect(css).not.toMatch(/data-raised[^{]*:active[^{]*\{[^}]*scale/);
    expect(css).toContain(':where(.bt-button:not([data-raised]):focus-visible, .bt-input:focus-visible, .bt-scroll-region:focus-visible) { outline: var(--bt-space-half) solid var(--bt-ring); outline-offset: var(--bt-space-half); }');
    expect(css).toContain(':where(.bt-button[data-raised]:not(.ui-chonk):focus-visible) { outline: var(--bt-space-half) solid var(--bt-ring); outline-offset: var(--bt-border-width); }');
    expect(css).toContain(':where(.bt-button[data-raised]:active)::after');expect(css).toContain('translateY(calc(-1 * var(--bt-raised-lift-press)))');
    expect(css.indexOf(':where(.bt-button[data-raised]:hover)::after')).toBeLessThan(css.indexOf(':where(.bt-button[data-raised]:active)::after'));
    expect(css).toMatch(/@media \(pointer: coarse\) \{\n {4}:where\(\.bt-button\[data-raised\] \.bt-button-label\)::before \{ content: ""; position: absolute; inset-block: calc\(50% - var\(--bt-hit-target\) \/ 2\);/);
    expect(css).toContain('inset-block: max(0px, 50% - var(--bt-phone-control) / 2)');
    expect(css).toContain(':where(:is(.pg-tray, [role="dialog"]) .bt-button[data-raised][data-size^="icon"])::after, :where(:is(.pg-tray, [role="dialog"]) .bt-button[data-raised][data-size^="icon"])::before { inset-inline: max(0px, 50% - var(--bt-phone-control) / 2); }');
  });
  it('draws every button at 38px (small 32px) with a 13px (12px) label and grows a plain button to 44px only on a coarse pointer', () => {
    expect(css).toContain('min-inline-size: var(--bt-raised-block); min-block-size: var(--bt-raised-block);');
    expect(css).toContain('font-size: var(--bt-raised-text); font-weight: var(--bt-weight-strong); line-height: var(--bt-leading-body); }');
    expect(css).toContain(':where(.bt-button:not([data-raised])[data-size="sm"]) { min-block-size: var(--bt-raised-block-small); padding-block: var(--bt-space-1); padding-inline: var(--bt-space-3); font-size: var(--bt-raised-text-small); }');
    const coarse = css.indexOf('@media (pointer: coarse) {\n    :where(.bt-button[data-raised] .bt-button-label)::before');
    const plain = css.split('\n').filter((line, index, lines) => line.includes('.bt-button:not([data-raised])') && !line.includes('focus-visible') && lines.slice(0, index).join('\n').length < coarse);
    expect(plain.join('\n')).not.toContain('--bt-hit-target);');
    // The phone check measures each button's own box, so the 44px reach must be real size, not an invisible area.
    expect(css).toMatch(/@media \(pointer: coarse\) \{\n(?: {4}.*\n)* {4}:where\(\.bt-button:not\(\[data-raised\]\)\) \{ min-inline-size: var\(--bt-hit-target\); min-block-size: var\(--bt-hit-target\); \}/);
  });
  it('turns the browser tap flash off once for every element', () => {
    const base = readFileSync(new URL('../styles/foundation.css',import.meta.url),'utf8');
    expect(base).toContain('html, *, ::before, ::after { -webkit-tap-highlight-color: transparent; }');
  });
});
describe('whole-character initials and reserved decoded image frames', () => {
  it('keeps complete first/last lettered graphemes, ignores leading emoji and preserves emoji-only names', () => {
    expect(initialsOf(NAMES.long)).toEqual(['A','M']);
    expect(initialsOf(NAMES.arabic)).toEqual(['ن','ا']);
    expect(initialsOf(NAMES.emojiFirst)).toEqual(['P','N']);
    expect(initialsOf(NAMES.emojiOnly)).toEqual([NAMES.emojiOnly]);
    expect(initialsOf('e\u0301lan Smith')).toEqual(['E\u0301','S']);
    expect(initialsOf('ßeta')).toEqual(['S']);
    expect(initialsOf(NAMES.oneLetter)).toEqual(['J']);expect(initialsOf('   ')).toEqual([]);
  });
  it('rejects unsafe or unapproved transport without requesting a broken fallback', () => {
    for (const source of ['javascript:alert(1)','data:image/png;base64,AAAA','//example.com/a.png','http://example.com/a.png']) expect(usableImageSource(source)).toBeUndefined();
    expect(usableImageSource('/demo/watches/a.webp')).toBe('/demo/watches/a.webp');
    expect(usableImageSource('https://example.com/a.webp')).toBe('https://example.com/a.webp');
    expect(usableImageSource('http://127.0.0.1/a.webp')).toBe('http://127.0.0.1/a.webp');
  });
  it('a seller photo read into memory shows in its frame, and other data sources stay refused', () => {
    const photo = 'data:image/jpeg;base64,AAAA';
    expect(usableImageSource(photo)).toBeUndefined();
    expect(usableImageSource(photo, true)).toBe(photo);
    for (const source of ['data:image/svg+xml;base64,AAAA','data:text/html;base64,AAAA','data:image/png,AAAA','javascript:alert(1)']) expect(usableImageSource(source, true)).toBeUndefined();
    // Pages import the shared wrapper, so both of its shapes must pass the option on.
    for (const html of [
      renderToStaticMarkup(<PageImageFrame localPreview src={photo} alt="Watch" placeholder={<span>Photo</span>} />),
      renderToStaticMarkup(<PageImageFrame localPreview src={photo} alt="Watch" width={480} height={360} placeholder={<span>Photo</span>} />),
    ]) { expect(html).toContain(`src="${photo}"`);expect(html).toContain('data-image-state="loading"'); }
    expect(renderToStaticMarkup(<PageImageFrame src={photo} alt="Watch" placeholder={<span>Photo</span>} />)).not.toContain('<img');
  });
  it('reserves an aspect box and keeps pixels invisible until decode, with a visible named fallback', () => {
    const html = renderToStaticMarkup(<ImageFrame src="/demo/watches/a.webp" alt="Watch" width={480} height={360} placeholder={<span>Photo</span>} />);
    expect(html).toContain('aspect-ratio:480 / 360');expect(html).toContain('aria-label="Watch"');
    expect(html).toContain('data-image-state="loading"');expect(html).toContain('loading="lazy"');expect(html).toContain('decoding="async"');
    expect(html).toContain('width="480"');expect(html).toContain('height="360"');expect(html).not.toContain('data-ready');
    const empty = renderToStaticMarkup(<Avatar name={NAMES.emojiOnly} label={NAMES.emojiOnly} size={24}/>);
    expect(empty).toContain(NAMES.emojiOnly);expect(empty).not.toContain('<img');
    expect(css).toContain('@container bt-avatar (max-width: 27px)');
    expect(css).toContain('font-size: var(--bt-text-caption)');
  });
});

describe('fields, keyboards and the copy square', () => {
  const enter = (fields:Partial<{key:string;isComposing:boolean;keyCode:number}>) => ({key:'Enter',isComposing:false,keyCode:13,...fields}) as unknown as globalThis.KeyboardEvent;
  it('an Enter that confirms a composing word never commits, on either signal', () => {
    expect(isCommitEnter(enter({}))).toBe(true);
    expect(isCommitEnter(enter({isComposing:true}))).toBe(false);
    expect(isCommitEnter(enter({keyCode:229}))).toBe(false);
    expect(isCommitEnter(enter({key:'a',keyCode:65}))).toBe(false);
    expect(isCommitEnter({key:'Enter',nativeEvent:enter({isComposing:true})} as unknown as KeyboardEvent<HTMLInputElement>)).toBe(false);
  });
  it('asks the phone for an identifier keyboard on exact values and the search key on a search', () => {
    expect(identifierKeyboard(false)).toEqual({});
    expect(typedKeyboard('email')).toMatchObject({autoCapitalize:'none',autoCorrect:'off',spellCheck:false});
    expect(typedKeyboard('text')).toEqual({enterKeyHint:undefined});
    expect(typedKeyboard('search').enterKeyHint).toBe('search');
    const html = renderToStaticMarkup(<Input label={TEXT.expandedLabel} identifier enterKeyHint="search"/>);
    expect(html.toLowerCase()).toContain('autocapitalize="none"');
    expect(html.toLowerCase()).toContain('autocorrect="off"');
    expect(html.toLowerCase()).toContain('spellcheck="false"');
    expect(html.toLowerCase()).toContain('enterkeyhint="search"');
    expect(html).toContain('class="bt-field-label"');
  });
  it('keeps the 16px floor on narrow or touch screens and the small strong label', () => {
    expect(css).toContain('@media (max-width: 48rem), (pointer: coarse)');
    expect(css).toContain(':where(.bt-input) { font-size: max(1rem, 16px); }');
    expect(css).toMatch(/:where\(\.bt-field-label\) \{[^}]*font-weight: var\(--bt-weight-strong\)/);
  });
  it('draws one box for a checkbox and a radio, and only the box when compact', () => {
    const box = renderToStaticMarkup(<CheckBox kind="checkbox" compact aria-label={TEXT.expandedLabel} readOnly checked={false}/>);
    expect(box).toContain('data-compact=""');
    expect(box).toContain('bt-check-glyph');
    expect(renderToStaticMarkup(<CheckBox kind="radio" aria-label={TEXT.expandedLabel} readOnly checked/>)).toContain('type="radio"');
    expect(renderToStaticMarkup(<CheckBox kind="switch" aria-label={TEXT.expandedLabel} readOnly checked/>)).not.toContain('bt-check-glyph');
  });
  it('copyText says whether the browser took the text', async () => {
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('refused'));
    vi.stubGlobal('navigator',{clipboard:{writeText}});
    try {
      expect(await copyText(NAMES.mixed)).toBe(true);
      expect(await copyText('BT-REF-1')).toBe(false);
      vi.stubGlobal('navigator',{});
      expect(await copyText('BT-REF-1')).toBe(false);
    } finally { vi.unstubAllGlobals(); }
  });
  it('the copy square is a named raised icon square', () => {
    const html = renderToStaticMarkup(<CopySquare value="BT-REF-1" label="Copy support reference" copiedMessage="Copied." failedMessage="Copying did not work."/>);
    expect(html).toContain('aria-label="Copy support reference"');
    expect(html).toContain('bt-copy-square');
    expect(html).toContain('data-size="icon-sm"');
    expect(css).toContain(':where(.bt-copy-square-done) { color: var(--bt-success-ink); }');
  });
  it('a disabled select option is drawn quiet and cannot be pointed at', () => {
    expect(css).toContain(':where(.bt-select-option:disabled) { opacity: 0.5; cursor: default; pointer-events: none; }');
    expect(css).toContain(':where(.bt-select-trigger[aria-expanded="true"] .bt-select-caret) { transform: rotate(180deg); }');
  });
});

describe('the listing editor and reference fields use the one shared field', () => {
  const web = new URL('../', import.meta.url);
  const rootNames = (source: string) => [...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]@beirut-time\/ui['"]/g)]
    .flatMap(match => match[1].split(',').map(name => name.trim().split(/\s+as\s+/)[0]));
  it('the listing editor takes no older root input or text area', () => {
    const names = rootNames(readFileSync(new URL('features/listing-editor/editor.tsx', web), 'utf8'));
    expect(names.filter(name => name === 'Input' || name === 'Textarea')).toEqual([]);
  });
  it('the listing editor keeps no rules for the older field', () => {
    expect(readFileSync(new URL('features/listing-editor/styles.css', web), 'utf8')).not.toMatch(/\.ui-(input|textarea)\b/);
  });
  it('reference fields ask the phone for the identifier keyboard', () => {
    const fields: [string, RegExp][] = [
      ['features/moderation/moderation-screen.tsx', /<Input identifier label=\{t\('targetId'\)\}/],
      ['features/audit-references/screen.tsx', /<Input identifier label=\{t\.actor\}/],
      ['features/audit-references/screen.tsx', /<Input identifier label=\{t\.resource\}/],
      ['features/audit-references/screen.tsx', /<Input identifier label=\{t\.search\}/],
      ['features/brand-assessment/view.tsx', /<Input identifier label=\{t\.request\}/],
      ['features/care-progress/view.tsx', /<Input identifier id="progress-job"/],
      ['features/custody/view.tsx', /<Input identifier label=\{t\.order\}/],
      ['features/enlargement/view.tsx', /<Input identifier label=\{t\.requestId\}/],
      ['features/releases/view.tsx', /<Input identifier label=\{t\.order\}/],
      ['features/returns/returns.tsx', /<Input identifier label=\{t\.order\}/],
    ];
    for (const [file, field] of fields) expect(readFileSync(new URL(file, web), 'utf8'), file).toMatch(field);
  });
});
