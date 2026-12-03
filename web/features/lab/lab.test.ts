import { beforeEach, describe, expect, it, vi } from 'vitest';
import { samplePagePath, sampleTab } from '@/features/identity/sample-accounts';
import { demoLabOn } from './demo-lab';
import { keepLabKey, readLabKey } from './key';
import { answerSeat, goToSeat, labDrawn, type SeatPlace } from './seats';
import { barePath, currentStep, openStep, orderOf, popupDoes, readProgress, restart, routeDoes, seatFits, setHidden, skip, stepPath, tick } from './progress';
import { backStep, mockPath, nextStep, readPresenting, setPresenting, showStep } from './presenting';
import { tourIds } from './tour-ids';
import { reviewItems, tourSteps } from './tour';
import { LAB_COPY } from './copy';
import { guest, type LabStep, type SampleSeat } from './types';
import auctionAr from '@/features/auction-management/ar.json';
import auctionEn from '@/features/auction-management/en.json';
import { GROWING_LIST_LATEST } from '@beirut-time/ui/foundation';
import customizations from '@/registrations/L15';
import decisionsEn from '@/features/brand-decisions/en.json';
import decisionsAr from '@/features/brand-decisions/ar.json';

vi.mock('next/dynamic', () => ({ default: () => () => null }));

const stored = new Map<string, string>();
const sent: string[] = [];
beforeEach(() => {
  stored.clear(); sent.length = 0;
  vi.stubGlobal('localStorage', {
    getItem: (name: string) => stored.get(name) ?? null,
    setItem: (name: string, value: string) => { stored.set(name, String(value)); },
    removeItem: (name: string) => { stored.delete(name); },
  });
  vi.stubGlobal('window', { dispatchEvent: (event: Event) => { sent.push(event.type); return true; }, addEventListener() {}, removeEventListener() {} });
});

const step = (id: string, done: LabStep['done'], role: SampleSeat['role'] = 'buyer'): LabStep =>
  ({ id, title: { en: id, ar: id }, line: { en: id, ar: id }, sample: { set: 'demo', role }, path: '/watches', done });
const steps = [step('one', { kind: 'route', path: '/watches' }), step('two', { kind: 'popup', deal: 'watch-reserved' }), step('three', { kind: 'route', path: '/offers/', prefix: true }, 'seller')];

describe('Lab switch', () => {
  it('is on only where the demo web service sets it on', () => {
    expect(demoLabOn({ BT_DEMO_LAB: 'on' })).toBe(true);
    for (const value of [undefined, '', 'off', 'true', '1', 'ON']) expect(demoLabOn({ BT_DEMO_LAB: value })).toBe(false);
    expect(demoLabOn({})).toBe(false);
  });
});

describe('tour progress', () => {
  it('ticks steps in order only, shares them through storage, and starts again on restart', () => {
    expect(currentStep(steps, readProgress())?.id).toBe('one');
    tick(steps, 'two');
    expect(readProgress().done).toEqual([]);
    tick(steps, 'one');
    expect(readProgress().done).toEqual(['one']);
    expect(currentStep(steps, readProgress())?.id).toBe('two');
    expect(sent).toContain('bt:lab-progress');
    setHidden(true);
    expect(readProgress()).toEqual({ skipped: [], done: ['one'], hidden: true, order: null, opened: null });
    restart();
    expect(readProgress()).toEqual({ skipped: [], done: [], hidden: false, order: null, opened: null });
  });
  it('folds the panel when a step button is pressed and remembers that step until another is pressed', () => {
    openStep('one');
    expect(readProgress()).toEqual({ skipped: [], done: [], hidden: true, order: null, opened: 'one' });
    tick(steps, 'one');
    setHidden(false);
    expect(readProgress()).toEqual({ skipped: [], done: ['one'], hidden: false, order: null, opened: 'one' });
    openStep('two');
    expect(readProgress().opened).toBe('two');
    restart();
    expect(readProgress().opened).toBeNull();
  });
  it('skips the step to do now, one at a time, and reads it as skipped rather than done', () => {
    skip(steps, 'two');
    expect(readProgress().done).toEqual([]);
    skip(steps, 'one');
    expect(currentStep(steps, readProgress())?.id).toBe('two');
    expect(readProgress().done).toEqual(['one']);
    expect(readProgress().skipped).toEqual(['one']);
    tick(steps, 'two');
    expect(readProgress().skipped).toEqual(['one']);
    skip(steps, 'three');
    expect(currentStep(steps, readProgress())).toBeNull();
    expect(readProgress().skipped).toEqual(['one', 'three']);
    expect(readProgress().done).toEqual(['one', 'two', 'three']);
  });
  it('clears skipped steps on restart and reads old stored progress that has no skipped list', () => {
    skip(steps, 'one');
    restart();
    expect(readProgress().skipped).toEqual([]);
    expect(readProgress().done).toEqual([]);
    stored.set('bt-lab-progress', JSON.stringify({ done: ['one'], hidden: false, order: null, opened: null }));
    expect(readProgress().skipped).toEqual([]);
    expect(currentStep(steps, readProgress())?.id).toBe('two');
  });
  it('loads progress saved before skipping existed with its steps, order and opened step intact', () => {
    const order = '0b7e5d1c-4a3f-4e2b-9c8d-7f6a5b4c3d2e';
    stored.set('bt-lab-progress', JSON.stringify({ done: ['one', 'two'], hidden: true, order, opened: 'two' }));
    expect(readProgress()).toEqual({ done: ['one', 'two'], skipped: [], hidden: true, order, opened: 'two' });
    expect(currentStep(steps, readProgress())?.id).toBe('three');
    tick(steps, 'three');
    expect(readProgress()).toEqual({ done: ['one', 'two', 'three'], skipped: [], hidden: true, order, opened: 'two' });
  });
  it('presenting mode shows any step in any order and never changes the real progress', () => {
    tick(steps, 'one');
    const before = readProgress();
    expect(readPresenting()).toEqual({ on: false, at: 0 });
    setPresenting(true);
    expect(readPresenting().on).toBe(true);
    nextStep(steps);
    nextStep(steps);
    nextStep(steps);
    expect(readPresenting().at).toBe(2);
    showStep(steps, 0);
    backStep(steps);
    expect(readPresenting().at).toBe(0);
    showStep(steps, 2);
    expect(readPresenting().at).toBe(2);
    showStep(steps, 99);
    expect(readPresenting().at).toBe(2);
    expect(readProgress()).toEqual(before);
    expect(stored.has('bt-lab-presenting')).toBe(true);
    setPresenting(false);
    expect(readPresenting().on).toBe(false);
    expect(readProgress()).toEqual(before);
    expect(currentStep(steps, readProgress())?.id).toBe('two');
  });
  it('presenting mode has one mock picture and one line for each of the 33 steps, in both languages', () => {
    expect(tourSteps).toHaveLength(33);
    const pictures = new Set(tourSteps.map((_, at) => mockPath(at)));
    expect(pictures.size).toBe(33);
    expect(mockPath(0)).toBe('/lab-mock/step-01.jpg');
    expect(mockPath(32)).toBe('/lab-mock/step-33.jpg');
    for (const entry of tourSteps) { expect(entry.line.en.length).toBeGreaterThan(0); expect(entry.line.ar.length).toBeGreaterThan(0); }
    const popup = tourSteps[13]!;
    expect(popup.id).toBe('live-deal-popup');
    expect(popup.line.en).toContain('The shop’s tab should show a pop-up');
    expect(popup.line.en).not.toContain('buyer’s tab');
    expect(popup.line.ar).toContain('نافذة المتجر');
    expect([LAB_COPY.en.presenting, LAB_COPY.en.back, LAB_COPY.en.next]).toEqual(['Presenting mode', 'Back', 'Next']);
    expect([LAB_COPY.ar.presenting, LAB_COPY.ar.back, LAB_COPY.ar.next]).toEqual(['وضع العرض', 'السابق', 'التالي']);
  });
  it('the stage shows only while presenting mode is on and the panel is open, and follows the presenting step', async () => {
    const source = (await import('node:fs')).readFileSync(new URL('./lab.tsx', import.meta.url), 'utf8');
    const css = (await import('node:fs')).readFileSync(new URL('./lab.css', import.meta.url), 'utf8');
    expect(source).toContain('{panel && presenting.on && <Stage t={t} locale={locale}/>}');
    expect(source).toMatch(/function Stage[\s\S]*usePresenting\(\)[\s\S]*backStep\(steps\)[\s\S]*nextStep\(steps\)[\s\S]*mockPath\(at\)/);
    // The stage sits beside the panel on its page side and fills the width on a phone.
    expect(css).toMatch(/\.lab-stage\) \{[^}]*inset-inline-end: calc\([^}]*var\(--lab-panel-size\)/);
    expect(css).toMatch(/@media \(max-width: 850px\) \{[\s\S]*:where\(\.lab-stage\) \{[^}]*inset-inline:/);
    expect(css).toContain('object-fit: contain');
    // The panel no longer carries the small picture.
    expect(source.match(/<ImageFrame/g)).toHaveLength(1);
    setPresenting(true);
    showStep(steps, 1);
    expect(readPresenting()).toEqual({ on: true, at: 1 });
    nextStep(steps);
    expect(readPresenting().at).toBe(2);
    setPresenting(false);
    expect(stored.get('bt-lab-progress')).toBeUndefined();
  });
  it('words the skip button and the skipped label in both languages', () => {
    expect([LAB_COPY.en.skip, LAB_COPY.en.skipped]).toEqual(['Skip this step', 'Skipped']);
    expect([LAB_COPY.ar.skip, LAB_COPY.ar.skipped]).toEqual(['تخطَّ هذه الخطوة', 'تم التخطي']);
  });
  it('keeps the order the tour made and opens it as the shop that sold it', () => {
    const order = '0b7e5d1c-4a3f-4e2b-9c8d-7f6a5b4c3d2e';
    const buy: LabStep = { ...step('buy', { kind: 'route', path: '/orders/', prefix: true, keepsOrder: true }), path: '/watches/w' };
    const shop: LabStep = { ...step('shop', { kind: 'route', path: '/orders/', prefix: true }, 'staff'), path: '/orders', tourOrder: { organization: 'org 1' } };
    expect(stepPath(shop, readProgress())).toBe('/orders');
    expect(orderOf(buy, '/orders/not-an-order')).toBeNull();
    expect(orderOf(shop, `/orders/${order}`)).toBeNull();
    tick([buy, shop], 'buy', orderOf(buy, `/orders/${order}`));
    expect(readProgress()).toEqual({ skipped: [], done: ['buy'], hidden: false, order, opened: null });
    expect(stepPath(shop, readProgress())).toBe(`/orders/${order}?organization_id=org%201`);
    expect(samplePagePath(stepPath(shop, readProgress()))).not.toBeNull();
    restart();
    expect(readProgress().order).toBeNull();
    stored.set('bt-lab-progress', JSON.stringify({ skipped: [], done: [], order: '../../admin' }));
    expect(readProgress().order).toBeNull();
  });
  it('sends the shop step to the paid order the tour made, as the demo staff business', () => {
    const buyNow = tourSteps.find(entry => entry.id === 'buy-now');
    const shop = tourSteps.find(entry => entry.id === 'shop-sees-order');
    expect(buyNow?.done).toMatchObject({ kind: 'route', path: '/orders/', keepsOrder: true });
    expect(shop?.tourOrder).toEqual({ organization: tourIds.staffBusiness });
    expect(shop?.path).not.toBe('/business');
    expect(reviewItems.find(entry => entry.id === 'shop-handover')?.tourOrder).toEqual({ organization: tourIds.staffBusiness });
  });
  it('reads damaged storage as a fresh tour', () => {
    for (const raw of ['{', 'null', '[]', '{"done":"one"}', '{"done":[1,"one"]}']) {
      stored.set('bt-lab-progress', raw);
      expect(readProgress().done.every(id => typeof id === 'string')).toBe(true);
    }
  });
  it('matches a page by its path without the locale', () => {
    expect(barePath('/ar/offers/7')).toBe('/offers/7');
    expect(barePath('/en')).toBe('/');
    expect(barePath('/english')).toBe('/english');
    expect(routeDoes(steps[0], '/watches')).toBe(true);
    expect(routeDoes(steps[0], '/watches/9')).toBe(false);
    expect(routeDoes(steps[2], '/offers/12')).toBe(true);
    expect(routeDoes(steps[2], '/offersx')).toBe(false);
    expect(routeDoes(steps[1], '/watches')).toBe(false);
  });
  it('ticks a pop-up step on its own kind of news only', () => {
    expect(popupDoes(steps[1], 'watch-reserved')).toBe(true);
    expect(popupDoes(steps[1], 'offer-made')).toBe(false);
    expect(popupDoes(steps[0], 'watch-reserved')).toBe(false);
  });
  it('lets a sample tab tick only its own person\'s steps, and the presenter\'s tab any', () => {
    expect(seatFits(steps[2], { set: 'demo', role: 'seller' })).toBe(true);
    expect(seatFits(steps[2], { set: 'demo', role: 'buyer' })).toBe(false);
    expect(seatFits(steps[2], { set: 'click-test', role: 'seller' })).toBe(false);
    expect(seatFits(steps[2], null)).toBe(true);
    const open = { ...steps[2], sample: guest };
    expect(seatFits(open, { set: 'demo', role: 'buyer' })).toBe(true);
    expect(seatFits(open, null)).toBe(true);
  });
});

describe('kit key', () => {
  it('keeps only a key of the right shape', () => {
    expect(keepLabKey('short')).toBe(false);
    expect(stored.has('bt-lab-key')).toBe(false);
    expect(readLabKey()).toBe(null);
    expect(keepLabKey(` ${'k'.repeat(40)} `)).toBe(true);
    expect(stored.get('bt-lab-key')).toBe('k'.repeat(40));
    expect(readLabKey()).toBe('k'.repeat(40));
    expect(sent).toContain('bt:lab-key');
  });
});

describe('tour content', () => {
  it('gives every step and review entry a unique id, both languages, a reachable person and a same-site page', () => {
    for (const list of [tourSteps, reviewItems]) {
      const ids = list.map(entry => entry.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const entry of list) {
        expect(entry.title.en && entry.title.ar && entry.line.en && entry.line.ar).toBeTruthy();
        expect(samplePagePath(entry.path)).toBe(entry.path);
        if (entry.sample === guest) continue;
        const seat = sampleTab(entry.sample.set, entry.sample.role);
        expect(seat.site || seat.email !== null).toBe(true);
      }
    }
    for (const entry of tourSteps) if (entry.done.kind === 'route') expect(entry.done.path.startsWith('/')).toBe(true);
  });

  it('sends the bidder to the whole bid history by the button\'s own label, in both languages', () => {
    const step = tourSteps.find(entry => entry.id === 'auction-bid');
    // The button reads "Show all bids (4)": the step names it as the page does, without the count,
    // plain in English and in quotation marks in Arabic, like the tour's other buttons.
    const label = (text: string) => text.replace(/\s*\(\{count\}\)$/, '');
    expect(step?.line.en).toContain(`open ${label(auctionEn.showAllBids)}`);
    expect(step?.line.ar).toContain(`«${label(auctionAr.showAllBids)}»`);
    // The button shows only once the bids outnumber the latest few the list always shows, and the
    // step says so in words, so a changed count must change the line too.
    expect(GROWING_LIST_LATEST, 'the bid list shows the latest three before the button').toBe(3);
    expect(step?.line.en).toContain('more than three bids');
    expect(step?.line.ar).toContain('تزيد المزايدات على ثلاث');
  });
});

describe('who each step runs as', () => {
  it('names in every step line the person its button signs in as, or says no sign-in is needed', () => {
    for (const step of tourSteps) {
      if (step.sample === guest) {
        expect(step.line.en, step.id).toContain('As a guest (no sign-in needed)');
        expect(step.line.ar, step.id).toContain('كزائر (دون تسجيل الدخول)');
        continue;
      }
      expect(step.line.en.toLowerCase(), step.id).toContain(`as ${LAB_COPY.en.roles[step.sample.role]}`);
      expect(step.line.ar, step.id).toContain(LAB_COPY.ar.roles[step.sample.role]);
    }
  });
  it('runs the personalize steps as the buyer, and step 16 names all the 3D watch shows', () => {
    for (const id of ['personalize-options', 'personalize-3d']) expect(tourSteps.find(step => step.id === id)?.sample).toEqual({ set: 'demo', role: 'buyer' });
    const turn = tourSteps.find(step => step.id === 'personalize-3d');
    expect(turn?.line.en).toContain('your chosen case, dial, finishing and engraving');
    expect(turn?.line.ar).toContain('العلبة والميناء والتشطيب والنقش');
  });
  it('names every part step 27 needs, with the page\'s own control names and no control the page lacks', async () => {
    const [{ default: en }, { default: ar }, { default: movementEn }, { default: movementAr }] = await Promise.all([
      import('../brand-options/en.json'), import('../brand-options/ar.json'), import('../movement-option/en.json'), import('../movement-option/ar.json')]);
    const options = tourSteps.find(step => step.id === 'personalize-options')!, turn = tourSteps.find(step => step.id === 'personalize-3d')!;
    // The catalog's validate needs one saved choice of each of these four kinds plus a saved movement; engraving is optional.
    for (const tab of [en.tabColor, en.tabMaterial, en.tabDial, en.tabFinishing]) expect(options.line.en).toContain(tab);
    for (const tab of [ar.tabColor, ar.tabMaterial, ar.tabDial, ar.tabFinishing]) expect(options.line.ar).toContain(tab);
    expect(options.line.en).toContain(en.save);
    expect(options.line.ar).toContain(ar.save);
    expect(turn.line.en).toContain(movementEn.save);
    expect(turn.line.en).toContain(movementEn.savedOption);
    expect(turn.line.ar).toContain(movementAr.save);
    expect(turn.line.ar).toContain(movementAr.savedOption);
    for (const gone of ['Add an engraving', 'See it in 3D']) expect(turn.line.en).not.toContain(gone);
    for (const gone of [ar.engravingOpen, 'شاهدها بالأبعاد الثلاثة']) expect(turn.line.ar).not.toContain(gone);
  });
});

describe('the brand approval steps', () => {
  // A tester following the Lab reaches an accepted quote through the product, and the grant and the
  // brand's decision then run as people who are allowed to do them: Catalog lets only the request's
  // approver decide and refuses the assessor (services/catalog/modules/brand-decisions/authority.py),
  // and Eligibility refuses an operator who is the buyer, the assessor or the approver.
  const order = ['buyer-sends-brand-request', 'staff-chooses-brand-people', 'staff-assesses-brand-request',
    'staff-sends-brand-quote', 'buyer-accepts-brand-quote', 'operator-issues-brand-grant', 'brand-approves-request'];
  const byId = (id: string) => {
    const found = tourSteps.find(entry => entry.id === id);
    if (!found) throw new Error(`no step ${id}`);
    return found;
  };
  const seat = (entry: LabStep) => entry.sample === guest ? 'guest' : `${entry.sample.set}:${entry.sample.role}`;

  it('run after every earlier step, in this order, each as its own person on its own page', () => {
    expect(tourSteps.map(entry => entry.id).slice(-order.length)).toEqual(order);
    const people = order.map(id => [id, seat(byId(id)), byId(id).path]);
    expect(people).toEqual([
      ['buyer-sends-brand-request', 'demo:buyer', '/custom-requests'],
      ['staff-chooses-brand-people', 'demo:approver', '/business/customizations'],
      ['staff-assesses-brand-request', 'demo:brand-staff', '/services'],
      ['staff-sends-brand-quote', 'demo:brand-staff', '/services'],
      ['buyer-accepts-brand-quote', 'demo:buyer', '/brand-quotes'],
      ['operator-issues-brand-grant', 'demo:operator', '/operations/brand-grants'],
      ['brand-approves-request', 'demo:approver', '/business/customizations'],
    ]);
    // The quote form opens from the recorded assessment, so reaching it ticks the quote step.
    expect(byId('staff-sends-brand-quote').done).toEqual({ kind: 'route', path: '/brand-quotes' });
  });

  it('signs the approval in as a different person from the assessor, and keeps all five roles apart', () => {
    const assessor = seat(byId('staff-assesses-brand-request'));
    const approver = seat(byId('brand-approves-request'));
    expect(approver).not.toBe(assessor);
    // The people step chooses the brand assessor to assess, the brand approver to approve and Hana Sleiman,
    // who has no sample tab, to check the quality.
    const choose = byId('staff-chooses-brand-people');
    // The picker shows each person's account name as the seed wrote it, in both languages.
    for (const name of ['Nadim Azar', 'Rami Haddad', 'Hana Sleiman']) {
      expect(choose.line.en, name).toContain(name);
      expect(choose.line.ar, name).toContain(name);
    }
    const cast = [seat(byId('buyer-sends-brand-request')), assessor, approver, 'quality:Hana Sleiman', seat(byId('operator-issues-brand-grant'))];
    expect(new Set(cast).size).toBe(5);
    // Every seat the steps open is a listed sample account the Lab can sign in as.
    const tab = sampleTab('demo', 'approver');
    expect(tab.email).toBe('approver.demo@example.test');
  });

  it('opens each brand step as a person who holds the jobs permission in the brand the request goes to', () => {
    // Atelier Arz's job staff, as the seed makes them (packages/runtime demo_seed SHOP_STAFF): the two with a sample
    // tab. Assigning people, assessing, quoting and deciding all need that permission inside the brand
    // (services/service-operations request-assignments: staff()); a run's shop staff belong to the run's own
    // dealer with stock and records only, so none of these steps may open as `staff`, and no run set holds a seat.
    const brandTeam = new Set(['demo:approver', 'demo:brand-staff']);
    for (const id of ['staff-chooses-brand-people', 'staff-assesses-brand-request', 'staff-sends-brand-quote', 'brand-approves-request']) {
      expect(brandTeam.has(seat(byId(id))), `${id} opens as ${seat(byId(id))}`).toBe(true);
    }
    expect(seat(byId('buyer-accepts-brand-quote'))).toBe('demo:buyer');
    expect(seat(byId('operator-issues-brand-grant'))).toBe('demo:operator');
    // The chosen people are three different members of that team and the recovery person is one of them.
    const line = byId('staff-chooses-brand-people').line.en;
    expect(line).toContain('Nadim Azar for Assesses the request');
    expect(line).toContain('Rami Haddad for Approves the work');
    expect(line).toContain('Hana Sleiman for Checks the quality');
    expect(line).not.toContain('Elie Daher');
  });

  it('tells the buyer to scroll down the watch page to the Buy now box before pressing it', () => {
    // The Buy now box sits well below the first screen of the watch page, so a line that only says "press" is missed.
    const line = byId('buy-now').line;
    expect(line.en).toContain('scroll down the watch page to the Buy now box');
    expect(line.ar).toContain('مرّر صفحة الساعة إلى الأسفل حتى مربع «اشترِ الآن»');
  });

  it('names the pages and buttons as the menu and the pages show them, in both languages', () => {
    const menu = customizations.navigation[0].label;
    const decide = byId('brand-approves-request');
    expect(decide.line.en).toContain(`open ${menu.en}`);
    expect(decide.line.ar).toContain(`«${menu.ar}»`);
    expect(decide.line.en).not.toContain('personalization requests');
    for (const locale of ['en', 'ar'] as const) {
      const words = locale === 'en' ? decisionsEn : decisionsAr;
      for (const label of [words.approve, words.reject]) expect(decide.line[locale]).toContain(label);
      expect(byId('staff-chooses-brand-people').line[locale]).toContain(menu[locale]);
    }
    const review = reviewItems.find(entry => entry.id === 'personalize-requests');
    expect(review?.title.en).toBe(menu.en);
    expect(review?.title.ar).toBe(menu.ar);
  });
});

describe('the demo link', () => {
  const read = async (path: string) => (await import('node:fs')).readFileSync(new URL(path, import.meta.url), 'utf8');
  it('hands the kit key to the Lab from the kit link and from a role link, and strips the fragment from the address bar at once', async () => {
    const kit = await read('../identity/sample-tabs.tsx');
    // The layout effect reads the link through readEntry, before any passive effect runs.
    const layout = kit.slice(kit.indexOf('useLayoutEffect(() => {'), kit.indexOf('}, []);', kit.indexOf('useLayoutEffect(() => {')));
    expect(layout).toContain('readEntry()');
    const effect = kit.slice(kit.indexOf('function readEntry(): Entry {'), kit.indexOf('\n}\n', kit.indexOf('function readEntry(): Entry {')));
    expect(effect.length).toBeGreaterThan(0);
    expect(effect).toContain("window.history.replaceState(null, '', window.location.pathname)");
    expect(effect).toMatch(/if \(set && role\) holdSampleTab\(set, role, key\);\s*(\/\/.*\s*)*if \(key\) keepLabKey\(key\);/);
    expect(effect).not.toContain('else if (key) keepLabKey');
    expect(effect.indexOf('replaceState')).toBeLessThan(effect.indexOf('keepLabKey'));
  });
  it('renders no key input: the key arrives with the link, nothing is typed or pasted', async () => {
    for (const path of ['./lab.tsx', '../identity/sample-tabs.tsx']) {
      const source = await read(path);
      expect(source).not.toMatch(/<Input\b|<input\b|type="password"|forgetLabKey/);
    }
    expect(await read('./copy.ts')).not.toMatch(/keySave|keyForget|keyHint|keyBad/);
  });
  it('builds a sample tab address only at the click, so no link on the page carries the key', async () => {
    for (const path of ['./lab.tsx', '../identity/sample-tabs.tsx']) {
      const source = await read(path);
      expect(source).not.toMatch(/ButtonLink|href=\{|sampleTabHref/);
      expect(source).toContain('goToSeat(');
    }
    const seats = await read('./seats.ts');
    expect(seats).toContain("window.open(href, '_blank', 'noopener,noreferrer')");
  });
});

describe('one tab per person', () => {
  const key = 'k'.repeat(40);
  const buyer = { set: 'demo', role: 'buyer' } as const;
  /** A broadcast channel shared by every "tab" of one test, delivering to all but the sender. */
  function hub() {
    const ears = new Set<{ from: object; hear: (event: Event) => void }>();
    return () => {
      const me = {};
      const mine = new Set<(event: Event) => void>();
      return {
        postMessage(data: unknown) { for (const ear of [...ears]) if (ear.from !== me) ear.hear({ data } as MessageEvent); },
        addEventListener(_: string, hear: (event: Event) => void) { mine.add(hear); ears.add({ from: me, hear }); },
        removeEventListener(_: string, hear: (event: Event) => void) { mine.delete(hear); for (const ear of ears) if (ear.hear === hear) ears.delete(ear); },
        close() { for (const ear of ears) if (ear.from === me) ears.delete(ear); },
      } as unknown as ReturnType<SeatPlace['channel']>;
    };
  }
  function place(channel: SeatPlace['channel'], clock = { now: 1_000 }) {
    const opened: string[] = [];
    return { opened, clock, place: { channel, open: (href: string) => { opened.push(href); }, now: () => clock.now, wait: async () => undefined } satisfies SeatPlace };
  }

  it('signs a person in once: a second step for the same person goes to the tab already open', async () => {
    const stop = labDrawn();
    const channel = hub();
    const button = place(channel);
    expect(await goToSeat('en', buyer, '/watches', key, button.place)).toBe('opened');
    expect(button.opened).toHaveLength(1);
    expect(button.opened[0]).toContain('#');
    expect(button.opened[0].split('#')[0]).not.toContain(key);
    // The buyer's tab arrives and answers for the buyer from now on.
    const went: string[] = [];
    const quiet = answerSeat(buyer, path => went.push(path), { channel });
    expect(await goToSeat('en', buyer, '/offers', key, button.place)).toBe('reused');
    expect(await goToSeat('ar', buyer, '/account', key, button.place)).toBe('reused');
    expect(button.opened).toHaveLength(1);
    expect(went).toEqual(['/offers', '/account']);
    // Another person still gets a tab of their own.
    expect(await goToSeat('en', { set: 'demo', role: 'seller' }, '/watches', key, button.place)).toBe('opened');
    expect(button.opened).toHaveLength(2);
    quiet(); stop();
  });

  it('leaves the page waiting for a tab still loading instead of signing in again', async () => {
    const stop = labDrawn();
    const channel = hub();
    const button = place(channel);
    expect(await goToSeat('en', buyer, '/watches', key, button.place)).toBe('opened');
    button.clock.now += 5_000;
    expect(await goToSeat('en', buyer, '/offers', key, button.place)).toBe('waiting');
    expect(button.opened).toHaveLength(1);
    // The new tab takes the waiting page when it arrives, once.
    const went: string[] = [];
    answerSeat(buyer, path => went.push(path), { channel })();
    expect(went).toEqual(['/offers']);
    expect(JSON.parse(stored.get('bt-lab-seat-waiting') ?? '{}')).toEqual({});
    // A tab that never arrived is given up on after a while, and a fresh one opens.
    button.clock.now += 60_000;
    expect(await goToSeat('en', buyer, '/watches', key, button.place)).toBe('opened');
    expect(button.opened).toHaveLength(2);
    stop();
  });

  it('sends a tab only to a page on this site, from the channel and from the waiting note alike', async () => {
    const channel = hub();
    const went: string[] = [];
    stored.set('bt-lab-seat-waiting', JSON.stringify({ 'demo:buyer': { opened: 1, path: '//elsewhere.example/x' } }));
    const quiet = answerSeat(buyer, path => went.push(path), { channel });
    const sender = channel()!;
    for (const path of ['https://elsewhere.example/', '//elsewhere.example/', '/\\elsewhere.example', 'watches', '/watches']) sender.postMessage({ kind: 'go', ask: path, seat: 'demo:buyer', path });
    expect(went).toEqual(['/watches']);
    quiet();
  });

  it('opens nothing without the kit key, and opens a tab directly where the Lab is not drawn', async () => {
    const stop = labDrawn();
    const button = place(hub());
    expect(await goToSeat('en', buyer, '/watches', null, button.place)).toBe('no-key');
    stop();
    expect(await goToSeat('en', buyer, '/watches', null, button.place)).toBe('no-key');
    expect(await goToSeat('en', buyer, '/watches', key, button.place)).toBe('opened');
    expect(await goToSeat('en', buyer, '/watches', key, button.place)).toBe('opened');
    expect(button.opened).toHaveLength(2);
    expect(stored.has('bt-lab-seat-waiting')).toBe(false);
  });

  it('sends a person and a page over the channel, never the key', async () => {
    const stop = labDrawn();
    const heard: unknown[] = [];
    const channel = hub();
    const ear = channel();
    ear?.addEventListener('message', (event: Event) => { heard.push((event as MessageEvent).data); });
    await goToSeat('en', buyer, '/watches', key, place(channel).place);
    expect(heard).toHaveLength(1);
    expect(JSON.stringify(heard)).not.toContain(key);
    expect(stored.get('bt-lab-seat-waiting')).not.toContain(key);
    stop();
  });
});

describe('the Lab on every page', () => {
  it('is imported after the global sheet, so its sheet never names a style layer first and reorders the layers', async () => {
    const layout = (await import('node:fs')).readFileSync(new URL('../../app/layout.tsx', import.meta.url), 'utf8');
    const globals = layout.indexOf("import './globals.css';");
    expect(globals).toBeGreaterThan(-1);
    expect(layout.indexOf("from '@/features/lab/demo-lab'")).toBeGreaterThan(globals);
  });
});
