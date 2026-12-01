// Use the guest journeys of the live site as a signed-out visitor, one journey per row of the
// feature list, and keep pictures and what the page showed. Read only: every request to the site
// other than GET or HEAD is stopped in the browser and listed, except the sign-in renewal the app
// sends for every visitor, which a signed-out visitor gets refused and which writes nothing.
//
// Usage: node .github/ci/row_walk.mjs <desktop|phone> <en|ar> <out-dir>   (SITE_ORIGIN is the site)
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {mkdir, mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const require = createRequire(new URL('../../web/package.json', import.meta.url));
const {chromium} = require('@playwright/test');

const [size, language, out] = process.argv.slice(2);
const origin = new URL(process.env.SITE_ORIGIN || '').origin;
const SIZES = {
    desktop: {viewport: {width: 1440, height: 900}},
    phone: {viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true},
};
if (!SIZES[size] || !['en', 'ar'].includes(language) || !out) {
    throw new Error('usage: row_walk.mjs <desktop|phone> <en|ar> <out-dir>');
}
const SELLER = '3f9e86ec-faab-4c1f-bd2b-d6e275749799';
const DEMO = 'https://web-production-fbffc537.up.railway.app';
const RENEWAL = '/api/web/v1/identity/v1/accounts/refresh';
const SEARCH = '/api/web/v1/catalog/v1/discovery/watches';
const WORDS = {
    en: {compare: 'Compare', more: 'More filters', refine: 'Refine your search', show: 'Show watches',
        apply: 'Explore watches', min: 'Minimum price (USD)', max: 'Maximum price (USD)', sort: 'Sort by',
        high: 'Price: high to low', dialog: 'Watches side by side', similar: 'Similar watches',
        explore: 'Explore services'},
    ar: {compare: 'قارن', more: 'فلاتر إضافية', show: 'اعرض الساعات', dialog: 'الساعات جنباً إلى جنب',
        similar: 'ساعات مشابهة', explore: 'استكشف الخدمات'},
}[language];

const clip = (text, length = 300) => (text || '').replace(/\s+/g, ' ').trim().slice(0, length);
const rows = {};
const blocked = [];
const visitor = {...SIZES[size], locale: language === 'ar' ? 'ar-LB' : 'en-US', timezoneId: 'Asia/Beirut',
    colorScheme: 'light', reducedMotion: 'reduce'};

await mkdir(join(out, 'shots'), {recursive: true});
const browser = await chromium.launch();

async function open(options = {}) {
    const context = await browser.newContext({...visitor, ...options});
    await context.route('**/*', (route) => {
        const request = route.request();
        const target = new URL(request.url());
        const renewal = request.method() === 'POST' && target.pathname === RENEWAL;
        if ([origin, DEMO].includes(target.origin) && !renewal && !['GET', 'HEAD'].includes(request.method())) {
            blocked.push(`${request.method()} ${target.pathname}`);
            return route.abort();
        }
        return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    return {context, page};
}

const settle = async (page) => {
    await page.waitForLoadState('networkidle', {timeout: 10000}).catch(() => {});
    await page.waitForTimeout(1500);
};
const liveGo = async (page, path) => go(page, path);
const go = async (page, path) => {
    const response = await page.goto(origin + path, {waitUntil: 'domcontentloaded', timeout: 30000});
    await settle(page);
    return response?.status();
};
const text = (page) => page.evaluate(() => (document.querySelector('main') || document.body).innerText);
const lines = async (page, pattern, count = 12) => [...new Set((await text(page)).split('\n')
    .map((line) => line.trim()).filter((line) => pattern.test(line)))].slice(0, count).map((line) => clip(line, 200));
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

// The whole page: the app scrolls inside its own panel, so the window is made tall for the picture.
async function picture(page, row, name, {screen = false} = {}) {
    const before = page.viewportSize();
    if (!screen) {
        const extra = await page.evaluate(() => Math.max(0, ...[...document.querySelectorAll('body *')]
            .filter((node) => node.scrollHeight > node.clientHeight + 1 && node.clientHeight > innerHeight / 2
                && /auto|scroll/.test(getComputedStyle(node).overflowY))
            .map((node) => node.scrollHeight - node.clientHeight)));
        if (extra) {
            await page.setViewportSize({width: before.width, height: Math.min(before.height + extra, 5000)});
            await page.waitForTimeout(600);
        }
    }
    const file = `shots/${row}-${name}.jpg`;
    await page.screenshot({path: join(out, file), fullPage: !screen, type: 'jpeg', quality: 70});
    rows[row].shots.push(file);
    if (!screen) await page.setViewportSize(before);
}

async function step(row, name, work) {
    const record = rows[row] ||= {facts: {}, shots: [], problems: []};
    let timer;
    try {
        await Promise.race([work(record.facts), new Promise((_, fail) => {
            timer = setTimeout(() => fail(new Error('step took too long')), ['BC', 'C1'].includes(row) ? 900000 : 100000);
        })]);
    } catch (error) {
        record.problems.push(`${name}: ${clip(error.message, 400)}`);
    } finally {
        clearTimeout(timer);
    }
    console.log(row, name, JSON.stringify(record).slice(0, 700));
    await writeFile(join(out, 'rows.json'), JSON.stringify({origin, size, language,
        taken: new Date().toISOString(), blocked: [...new Set(blocked)], rows}, null, 1));
}

// Rows to walk now; empty walks every row.
const focus = ['L'];
// One browser tab per row, closed afterwards; a failed step leaves a picture of where it stopped.
async function journey(row, name, work, options) {
    if (focus.length && !focus.includes(row)) return;
    const {context, page} = await open(options);
    await step(row, name, async (facts) => {
        try {
            await work(page, facts, context);
        } catch (error) {
            await picture(page, row, `${name}-stopped`, {screen: true}).catch(() => {});
            throw error;
        }
    });
    await context.close().catch(() => {});
}

const cards = (page) => page.locator('.discovery-listing').evaluateAll((nodes) => nodes.map((node) => ({
    text: node.innerText.replace(/\s+/g, ' ').trim().slice(0, 240),
    href: node.querySelector('a[href*="/watches/"]')?.getAttribute('href') || null,
    photo: [...node.querySelectorAll('img')].some((image) => image.naturalWidth > 0),
})));

let watches = [];
await journey('F11', 'all', async (page, facts) => {
    facts.status = await go(page, `/${language}/watches`);
    watches = await cards(page);
    facts.total = await lines(page, /(Total matching|إجمالي)/);
    facts.cards = watches.map((card) => card.text);
    facts.overflow = await overflow(page);
    await picture(page, 'F11', '1-all');
});

if (language === 'en') {
    await journey('F11', 'search', async (page, facts) => {
        await go(page, '/en/watches');
        await page.locator('input[name=q]').first().fill('Seiko');
        await page.getByRole('button', {name: WORDS.apply}).first().click();
        await settle(page);
        facts.searchAddress = page.url().replace(origin, '');
        facts.searchCards = (await cards(page)).map((card) => card.text.slice(0, 80));
        await picture(page, 'F11', '2-search');
    });
    await journey('F11', 'filters', async (page, facts) => {
        await go(page, '/en/watches');
        if (size === 'phone') {
            await page.getByRole('button', {name: WORDS.refine}).click();
        } else {
            await page.getByRole('button', {name: WORDS.more}).click();
        }
        await page.locator('input[name=min_price]:visible').first().fill('200');
        await page.locator('input[name=max_price]:visible').first().fill('3000');
        await page.getByRole('combobox', {name: WORDS.sort}).locator('visible=true').first().click();
        await page.getByRole('option', {name: WORDS.high}).click();
        await page.waitForTimeout(500);
        await picture(page, 'F11', '3-filters-typed', {screen: true});
        await page.getByRole('button', {name: size === 'phone' ? WORDS.show : WORDS.apply}).first().click();
        await settle(page);
        facts.filterAddress = page.url().replace(origin, '');
        facts.filterCards = (await cards(page)).map((card) => card.text);
        await picture(page, 'F11', '4-filtered');
    });
    await journey('F11', 'shared', async (page, facts) => {
        await go(page, '/en/watches?min_price=200&max_price=3000&sort=price_desc');
        facts.sharedCards = (await cards(page)).map((card) => card.text);
    });
}

// Six watches are fewer than one page, so this browser asks the live search for two at a time; the
// site itself answers each page and its "next" position.
await journey('F11', 'paging', async (page, facts) => {
    let asked = 0;
    await page.route((url) => url.pathname === SEARCH, (route) => {
        const url = new URL(route.request().url());
        url.searchParams.set('limit', '2');
        asked += 1;
        return route.continue({url: url.toString()});
    });
    await go(page, `/${language}/watches?sort=price_desc`);
    const pages = facts.pages = [];
    for (let number = 1; number <= 4; number += 1) {
        pages.push({address: page.url().replace(origin, ''),
            cards: (await cards(page)).map((card) => card.href?.split('/').pop())});
        await picture(page, 'F11', `5-page-${number}`);
        const links = page.locator('.discovery-pagination a');
        pages.at(-1).controls = await links.allInnerTexts();
        const forward = links.filter({hasText: /Next|التالي/});
        if (!(await forward.count())) break;
        await forward.first().click();
        await settle(page);
    }
    facts.asked = asked;
    const back = page.locator('.discovery-pagination a').filter({hasNotText: /Next|التالي/});
    if (await back.count()) {
        await back.first().click();
        await settle(page);
        facts.back = {address: page.url().replace(origin, ''),
            cards: (await cards(page)).map((card) => card.href?.split('/').pop())};
    }
}, {serviceWorkers: 'block'});

// Watch pages: the first of each distinct kind among the listed watches.
const pick = [];
const kinds = new Set();
for (const card of watches.filter((card) => card.href)) {
    const kind = [/Sample listing|إعلان تجريبي/.test(card.text), /Auction|مزاد/.test(card.text),
        /Ended|Sold|انتهى|بيعت|مباع/.test(card.text), /Dealer|تاجر|Private|خاص/.exec(card.text)?.[0],
        card.text.split(' ')[0]].join('|');
    if (!kinds.has(kind) && pick.length < 7) {
        kinds.add(kind);
        pick.push(card);
    }
}
let number = 0;
for (const card of pick) {
    number += 1;
    await journey('F12', `watch-${number}`, async (page, facts) => {
        await go(page, card.href);
        const seen = facts[`watch${number}`] = {address: card.href, card: card.text.slice(0, 120)};
        seen.heading = clip(await page.locator('h1').first().innerText());
        seen.lines = await lines(page, /(photo|illustrat|disclos|modif|seller|dealer|inspect|verif|assurance|onboard|sale|sold|ended|auction|reserve|winner|unavailable|similar|matching|passport|صور|بائع|تاجر|فحص|تحقق|مزاد|انتهى|بيع|احتياطي|مشابه|جواز|غير متاح)/i, 40);
        seen.links = await page.locator('main a[href]').evaluateAll((nodes) => [...new Set(nodes.map((n) => n.getAttribute('href')))].slice(0, 25));
        seen.brokenImages = await page.evaluate(() => [...document.images].filter((i) => i.getClientRects().length && i.complete && !i.naturalWidth).length);
        seen.overflow = await overflow(page);
        await picture(page, 'F12', `watch-${number}`);
        if (number <= 3) {
            const similar = page.getByRole('region', {name: WORDS.similar});
            if (await similar.count()) {
                await similar.first().scrollIntoViewIfNeeded();
                await page.waitForTimeout(800);
                rows.F14 ||= {facts: {}, shots: [], problems: []};
                rows.F14.facts[`watch${number}`] = {text: clip(await similar.first().innerText(), 500),
                    links: await similar.first().locator('a[href]').evaluateAll((nodes) => nodes.map((n) => n.getAttribute('href')))};
                await picture(page, 'F14', `similar-${number}`, {screen: true});
                const all = similar.first().locator('a[href*="/watches?"], a[href*="/search"]');
                if (await all.count()) {
                    await all.first().click();
                    await settle(page);
                    rows.F14.facts[`watch${number}`].brandLink = page.url().replace(origin, '');
                    rows.F14.facts[`watch${number}`].brandCards = (await cards(page)).map((c) => c.text.slice(0, 60));
                    await picture(page, 'F14', `brand-${number}`);
                }
            }
        }
    });
}

await journey('F13', 'compare', async (page, facts) => {
    await go(page, `/${language}/watches`);
    const listed = page.locator('.discovery-listing');
    const texts = (await cards(page)).map((card) => card.text);
    // A watch that is no longer for sale comes first when one is listed.
    const gone = texts.findIndex((line) => /(Ended|Sold|Reserved|انتهى|مباع|محجوز)/.test(line));
    const chosen = [...new Set([gone, 0, 1, 2, 3].filter((index) => index >= 0 && index < texts.length))].slice(0, 3);
    for (const index of chosen) await listed.nth(index).getByRole('checkbox').click();
    facts.chosen = chosen.map((index) => texts[index].slice(0, 100));
    facts.fourthDisabled = await listed.nth([0, 1, 2, 3, 4].find((i) => !chosen.includes(i))).getByRole('checkbox').isDisabled().catch(() => null);
    facts.tray = clip(await page.locator('.discovery-compare-tray').innerText());
    await picture(page, 'F13', '1-tray', {screen: true});
    await page.locator('.discovery-compare-tray button').first().click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    await page.waitForTimeout(1500);
    facts.dialog = clip(await dialog.innerText(), 1500);
    await picture(page, 'F13', '2-side-by-side', {screen: true});
    // Down first, then across: bringing a whole row into view moves it sideways again.
    await dialog.locator('tbody tr').last().scrollIntoViewIfNeeded().catch(() => {});
    // Only areas a visitor can scroll themselves are moved.
    facts.scrollers = await dialog.locator('.discovery-compare-table').evaluate((table) => {
        const seen = [];
        const end = document.documentElement.dir === 'rtl' ? -1e6 : 1e6;
        for (let node = table; node; node = node.parentElement) {
            if (node.scrollWidth <= node.clientWidth + 1) continue;
            const across = getComputedStyle(node).overflowX;
            if (across === 'auto' || across === 'scroll') node.scrollLeft = end;
            seen.push({node: String(node.className || node.tagName).slice(0, 80), across, wide: node.scrollWidth,
                room: node.clientWidth, moved: node.scrollLeft});
        }
        return seen;
    }).catch((error) => String(error).slice(0, 200));
    await page.waitForTimeout(500);
    const box = await dialog.boundingBox();
    const last = await dialog.locator('.discovery-compare-table thead tr > *').last().boundingBox().catch(() => null);
    facts.lastColumn = last && box ? {left: Math.round(last.x), right: Math.round(last.x + last.width),
        dialogLeft: Math.round(box.x), dialogRight: Math.round(box.x + box.width)} : null;
    await picture(page, 'F13', '3-side-by-side-end', {screen: true});
});
// One watch answers "not found" inside this browser only, standing in for a watch that disappeared.
await journey('F13', 'disappeared', async (page, facts) => {
    await go(page, `/${language}/watches`);
    const listed = page.locator('.discovery-listing');
    const hrefs = (await cards(page)).map((card) => card.href);
    const id = hrefs[1]?.split('/').pop();
    let stood = 0;
    await page.route((url) => url.pathname.startsWith('/api/') && url.pathname.endsWith(`/${id}`), (route) => {
        stood += 1;
        return route.fulfill({status: 404, contentType: 'application/json', body: '{"error":{"code":"not_found"}}'});
    });
    for (const index of [0, 1]) await listed.nth(index).getByRole('checkbox').click();
    await page.waitForTimeout(2500);
    await page.locator('.discovery-compare-tray button').first().click();
    await page.getByRole('dialog').waitFor();
    await page.waitForTimeout(2000);
    facts.standIns = stood;
    facts.goneDialog = clip(await page.getByRole('dialog').innerText(), 900);
    await picture(page, 'F13', '4-one-gone', {screen: true});
});

const plain = {
    F16: [`/sellers/${SELLER}`], F17: ['/reviews'], F20: ['/auction-policy'], F43: ['/customize'],
    F49: ['/services'], F60: ['/seller/records'], F64: ['/help', '/about', '/questions'],
    F9: ['/seller/lifecycle', '/seller/listings'], F10: ['/seller/import'], F24: ['/offers'], F30: ['/operations/inspections'],
    F32: ['/disputes'], F34: ['/refunds'], F48: ['/business/job-changes', '/care/progress'],
    F52: ['/repair-quotes', '/brand-quotes'], F56: ['/business/quality', '/care/fit'], F57: ['/care/history'],
    F59: ['/operations/fraud-signals'], F2: ['/account', '/business/contacts'],
    F58: ['/operations/dashboard', '/operations/dashboard/queues/moderation', '/operations/moderation', '/operations/verification'],
    F26: ['/orders', '/deliveries', '/receipts'], F33: ['/seller/payouts', '/returns', '/cancellations'],
};
for (const [row, paths] of Object.entries(plain)) {
    for (const path of paths) {
        const name = path.slice(1).split('/').slice(0, path.startsWith('/sellers/') ? 1 : path.includes('/queues/') ? 4 : 2).join('-');
        await journey(row, name, async (page, facts) => {
            const status = await go(page, `/${language}${path}`);
            const body = await text(page);
            facts[name] = {status, final: page.url().replace(origin, ''), characters: body.length,
                headings: await page.locator('main h1, main h2').allInnerTexts().then((h) => h.map((t) => clip(t, 100)).slice(0, 30)),
                start: clip(body, 700), codes: body.match(/\b[A-Z]{1,3}-?\d{2,3}\b/g)?.slice(0, 10) || [],
                trouble: await lines(page, /(unavailable|not found|could not|synthetic|sample|cannot|contact|غير متاح|تعذ)/i),
                overflow: await overflow(page)};
            await picture(page, row, name);
        });
    }
}
// The watch record as a visitor: the watch page and any public record page it links to.
await journey('F60', 'watch-record', async (page, facts) => {
    await go(page, `/${language}/watches`);
    const first = (await cards(page)).find((card) => card.href);
    facts.watch = first.href;
    await go(page, first.href);
    facts.lines = await lines(page, /(record|passport|history|سجل|جواز)/i);
    await picture(page, 'F60', 'watch-record');
    const link = page.locator('main a[href*="/passports/"]:visible');
    facts.links = await link.count();
    if (!facts.links) return;
    await link.first().click();
    await page.waitForTimeout(4000);
    facts.record = {final: page.url().replace(origin, ''), start: clip(await text(page), 700), overflow: await overflow(page)};
    await picture(page, 'F60', 'public-record');
});
// Reporting a listing as a visitor, from the watch page and from the seller page.
for (const from of ['watch', 'seller']) {
    await journey('F59', `report-${from}`, async (page, facts) => {
        if (from === 'watch') {
            await go(page, `/${language}/watches`);
            await go(page, (await cards(page)).find((card) => card.href).href);
        } else {
            await go(page, `/${language}/sellers/${SELLER}`);
        }
        const link = page.locator('main a[href*="/operations/moderation?"]:visible');
        facts.links = await link.count();
        facts.from = page.url().replace(origin, '');
        if (!facts.links) return;
        facts.label = clip(await link.first().innerText(), 80);
        await picture(page, 'F59', `report-${from}-link`);
        await link.first().click();
        await page.waitForTimeout(4000);
        facts.after = {final: page.url().replace(origin, ''), start: clip(await text(page), 700), overflow: await overflow(page)};
        await picture(page, 'F59', `report-${from}-after`);
    });
}
// Buy Now as a visitor: the watch page and where the button leads.
await journey('F27', 'buy-now', async (page, facts) => {
    await go(page, `/${language}/watches`);
    const first = (await cards(page)).find((card) => card.href);
    facts.watch = first.href;
    await go(page, first.href);
    const buy = page.locator('main button:visible, main a:visible').filter({hasText: /^\s*(Buy now|اشتر.{0,2} ?الآن)\s*$/i});
    facts.buttons = await buy.count();
    await buy.first().scrollIntoViewIfNeeded();
    await picture(page, 'F27', '1-watch-buy-now', {screen: true});
    await buy.first().click();
    await settle(page);
    facts.address = page.url().replace(origin, '');
    facts.text = clip(await text(page), 900);
    facts.dialog = (await page.getByRole('dialog').count()) ? clip(await page.getByRole('dialog').first().innerText(), 600) : null;
    await picture(page, 'F27', '2-after-buy-now', {screen: true});
});
for (const path of ['/orders', '/checkout', '/buying']) {
    const name = path.slice(1);
    await journey('F27', name, async (page, facts) => {
        const status = await go(page, `/${language}${path}`);
        facts[name] = {status, final: page.url().replace(origin, ''), start: clip(await text(page), 500), overflow: await overflow(page)};
        await picture(page, 'F27', name);
    });
}
// Browser notices as a visitor.
await journey('F42', 'devices', async (page, facts) => {
    const status = await go(page, `/${language}/notification-devices`);
    await page.waitForTimeout(1500);
    const config = await page.request.get(`${origin}/api/web/v1/communications/v1/browser-push/config`, {timeout: 20000})
        .then(async (response) => {
            const body = await response.json().catch(() => ({}));
            return {status: response.status(), delivery: body.delivery ?? null, key: typeof body.application_server_key === 'string' ? body.application_server_key.length : null,
                code: body.error?.code ?? body.detail?.code ?? null};
        }).catch((error) => ({error: error.message}));
    facts.devices = {status, final: page.url().replace(origin, ''), text: clip(await text(page), 700), overflow: await overflow(page), config};
    await picture(page, 'F42', 'devices');
});
// F16 on the demo: the shop of released sale bf3919a1 (Watch Me Lebanon) lists its completed sales, read only.
await journey('F16', 'demo-shop-sales', async (page, facts) => {
    const site = origin;
    await page.route(`${site}/**`, (route) => ['GET', 'HEAD'].includes(route.request().method()) ? route.continue()
        : (blocked.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`), route.abort()));
    const shop = '27fe364e-a31a-5e87-bd1b-5849dd4a217c';
    const sales = page.waitForResponse((response) => response.url().includes(`/sellers/${shop}/completed-sales`), {timeout: 30000})
        .then(async (response) => ({status: response.status(), body: clip(await response.text(), 1200)})).catch((error) => ({error: error.message}));
    const response = await page.goto(`${site}/${language}/sellers/${shop}`, {waitUntil: 'domcontentloaded', timeout: 30000});
    await settle(page);
    const read = await sales;
    await page.locator('.seller-sales, .seller-sales-failed, .seller-history p').first().waitFor({timeout: 20000}).catch(() => {});
    const history = page.locator('.seller-history');
    const said = clip(await history.innerText().catch(() => ''), 900);
    facts['demo-shop-sales'] = {status: response?.status(), read, history: said, lines: await page.locator('.seller-sale').count(),
        price: /\$|USD|236|دولار/.test(said), overflow: await overflow(page)};
    await picture(page, 'F16', 'demo-shop-sales');
});
// Seller auctions as a visitor: the page must ask for a sign-in, not break.
await journey('F18', 'seller-auctions', async (page, facts) => {
    const status = await go(page, `/${language}/seller/auctions`);
    facts['seller-auctions'] = {status, final: page.url().replace(origin, ''), text: clip(await text(page), 700), overflow: await overflow(page)};
    await picture(page, 'F18', 'seller-auctions');
});
// Pages the next releases change, as a visitor with no sign-in reaches them.
const changed = ['/orders', '/deliveries', '/returns', '/receipts', '/seller/payout-recipient', '', '/sell', '/account', '/account/security', '/account/data', '/account/external', '/inbox', '/inbox/email', '/seller/lifecycle', '/seller/payouts', '/seller/verification', '/seller/dashboard', '/business/contacts', '/consent', '/repair-quotes', '/notification-devices', '/care/reduction', '/settings', '/buyer', '/business/membership', '/prices', '/business', '/offers', '/operations/dashboard', '/buying', '/brand-quotes', '/business-intake', '/business/customizations', '/business/job-changes', '/business/work', '/cancellations', '/care/cleaning', '/care/fit', '/checkout', '/custom-requests', '/image-credits', '/operations/auction-exceptions', '/operations/inspections', '/operations/moderation', '/care/enlargement'];
for (const path of changed) {
    const name = path.slice(1).replaceAll('/', '-') || 'home';
    await journey('NEW', name, async (page, facts) => {
        const status = await go(page, `/${language}${path}`);
        const body = await text(page);
        facts[name] = {status, final: page.url().replace(origin, ''), characters: body.length, start: clip(body, 500),
            overflow: await overflow(page)};
        await picture(page, 'NEW', name);
    });
}
// Buyer opinions reached the way a buyer reaches them: from the shop's public page.
await journey('F17', 'from-seller', async (page, facts) => {
    await go(page, `/${language}/sellers/${SELLER}`);
    const onward = page.locator('main a[href*="/reviews"]');
    await onward.first().waitFor({timeout: 8000}).catch(() => {});
    facts.shop = {link: (await onward.count()) ? await onward.first().getAttribute('href') : null,
        text: clip(await text(page), 900)};
    if (!facts.shop.link) return picture(page, 'F17', 'from-seller-no-link');
    await onward.first().click();
    await settle(page);
    facts.opened = {address: page.url().replace(origin, ''), text: clip(await text(page), 1200),
        overflow: await overflow(page)};
    await picture(page, 'F17', 'from-seller');
    await page.reload();
    await settle(page);
    facts.reloaded = {address: page.url().replace(origin, ''), text: clip(await text(page), 1200),
        overflow: await overflow(page)};
    await picture(page, 'F17', 'from-seller-reload');
});
// The seller page reached the way a buyer reaches it.
for (const card of pick.slice(0, 4)) {
    await journey('F16', `from-watch-${pick.indexOf(card) + 1}`, async (page, facts) => {
        await go(page, card.href);
        const link = page.locator('main a[href*="/sellers/"]');
        const key = `from${pick.indexOf(card) + 1}`;
        await link.first().waitFor({timeout: 8000}).catch(() => {});
        facts[key] = {watch: card.href, link: (await link.count()) ? await link.first().getAttribute('href') : null};
        if (facts[key].link) await link.first().scrollIntoViewIfNeeded();
        await picture(page, 'F16', `link-${pick.indexOf(card) + 1}`, {screen: Boolean(facts[key].link)});
        if (!facts[key].link) return;
        await link.first().click();
        await settle(page);
        facts[key].address = page.url().replace(origin, '');
        facts[key].text = clip(await text(page), 900);
        await picture(page, 'F16', `from-watch-${pick.indexOf(card) + 1}`);
    });
}
await journey('F49', 'choose', async (page, facts) => {
    await go(page, `/${language}/services`);
    await page.getByRole('button', {name: WORDS.explore}).or(page.getByRole('link', {name: WORDS.explore})).first().click();
    await settle(page);
    facts.opened = clip(await text(page), 1200);
    facts.address = page.url().replace(origin, '');
    await picture(page, 'F49', '1-business-opened');
    const service = page.locator('main [role=combobox]:visible');
    if (await service.count()) {
        await service.last().click();
        facts.services = await page.getByRole('option').allInnerTexts();
        await page.getByRole('option').last().click();
        await page.waitForTimeout(800);
    } else {
        const radios = page.locator('main [role=radio]:visible, main input[type=radio]:visible');
        facts.radios = await radios.count();
        if (facts.radios) await radios.last().click();
    }
    facts.chosen = clip(await text(page), 1200);
    await picture(page, 'F49', '2-service-chosen');
});

// Language switch: what was typed and chosen must still be there.
async function switchLanguage(page, facts) {
    let control = page.locator('.bt-locale-control:visible');
    if (!(await control.count())) {
        const openers = page.locator('header button:visible, nav button:visible, button[aria-haspopup]:visible');
        const total = await openers.count();
        for (let index = 0; index < total && !(await control.count()); index += 1) {
            facts.openedMenu = clip(await openers.nth(index).getAttribute('aria-label') || await openers.nth(index).innerText(), 60);
            await openers.nth(index).click().catch(() => {});
            await page.waitForTimeout(600);
            control = page.locator('.bt-locale-control:visible');
            if (!(await control.count())) await page.keyboard.press('Escape');
        }
    }
    await control.first().click();
    await settle(page);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(600);
}
await journey('F62', 'watches', async (page, facts) => {
    await go(page, `/${language}/watches`);
    await page.locator('input[name=q]').first().fill('Seiko 5');
    const listed = page.locator('.discovery-listing');
    for (const index of [0, 1]) await listed.nth(index).getByRole('checkbox').click();
    facts.before = {address: page.url().replace(origin, ''), search: await page.locator('input[name=q]').first().inputValue(),
        tray: clip(await page.locator('.discovery-compare-tray').innerText())};
    await picture(page, 'F62', '1-watches-before', {screen: true});
    const top = async (name) => {
        await page.locator('input[name=q]').first().scrollIntoViewIfNeeded();
        await page.waitForTimeout(500);
        await picture(page, 'F62', name, {screen: true});
    };
    await top('1b-search-before');
    await switchLanguage(page, facts);
    facts.after = {address: page.url().replace(origin, ''), dir: await page.evaluate(() => document.documentElement.dir),
        search: await page.locator('input[name=q]').first().inputValue(),
        tray: clip(await page.locator('.discovery-compare-tray').innerText({timeout: 4000}).catch(() => 'no tray'))};
    await picture(page, 'F62', '2-watches-after', {screen: true});
    await top('2b-search-after');
});
await journey('F62', 'filters', async (page, facts) => {
    await go(page, `/${language}/watches?min_price=200&max_price=3000&sort=price_desc`);
    const ids = async () => (await cards(page)).map((card) => card.href.split('/').pop());
    const before = await ids();
    facts.filtersBefore = {address: page.url().replace(origin, ''), watches: before.length};
    await picture(page, 'F62', '5-filters-before', {screen: true});
    await switchLanguage(page, facts);
    const after = await ids();
    facts.filtersAfter = {address: page.url().replace(origin, ''), watches: after.length,
        sameOrder: JSON.stringify(before) === JSON.stringify(after)};
    await picture(page, 'F62', '6-filters-after', {screen: true});
});
await journey('F62', 'sign-in', async (page, facts) => {
    await go(page, `/${language}/account`);
    const secret = page.locator('input[type=password]:visible');
    const first = page.locator('main input:visible:not([type=password]):not([type=checkbox])');
    if (!(await secret.count())) {
        facts.noPasswordField = clip(await text(page), 400);
        await picture(page, 'F62', '3-sign-in-before');
        return;
    }
    // Made-up text that is typed and never sent.
    if (await first.count()) await first.first().fill('typed-only-never-sent');
    await secret.first().fill('typed-only-never-sent');
    await picture(page, 'F62', '3-sign-in-before', {screen: true});
    await switchLanguage(page, facts);
    facts.signInAfter = {address: page.url().replace(origin, ''), dir: await page.evaluate(() => document.documentElement.dir),
        password: (await secret.count()) ? await secret.first().inputValue() : null,
        name: (await first.count()) ? await first.first().inputValue() : null};
    await picture(page, 'F62', '4-sign-in-after', {screen: true});
});

// Install details and what shows with no connection.
await journey('F63', 'install-offline', async (page, facts, context) => {
    await go(page, `/${language}/watches`);
    facts.manifest = await page.evaluate(async () => {
        const link = document.querySelector('link[rel=manifest]')?.getAttribute('href');
        if (!link) return null;
        const body = await (await fetch(link)).json();
        const icons = await Promise.all((body.icons || []).map(async (icon) => `${icon.sizes} ${(await fetch(icon.src)).status}`));
        return {link, name: body.name, display: body.display, start: body.start_url, icons};
    });
    facts.worker = await page.evaluate(() => Promise.race([navigator.serviceWorker.ready.then((r) => r.active?.scriptURL),
        new Promise((done) => setTimeout(() => done(null), 15000))]));
    await page.reload({waitUntil: 'domcontentloaded'});
    await settle(page);
    facts.controlled = await page.evaluate(() => Boolean(navigator.serviceWorker.controller));
    await picture(page, 'F63', '1-online', {screen: true});
    await context.setOffline(true);
    await page.waitForTimeout(2500);
    facts.openPageOffline = await lines(page, /(offline|دون اتصال|غير متصل)/i);
    await picture(page, 'F63', '2-open-page-offline', {screen: true});
    await page.goto(`${origin}/${language}/auction-policy`, {waitUntil: 'domcontentloaded', timeout: 20000});
    await page.waitForTimeout(1500);
    facts.newPageOffline = clip(await page.locator('body').innerText(), 500);
    await picture(page, 'F63', '3-new-page-offline', {screen: true});
});

// Whether the browser would offer to install the demo site, as the browser itself judges it. A
// lasting profile is used because a throwaway one is never installable. The same call is made on two
// made-up pages that cannot be installed, so an empty answer is only trusted where those are refused.
// It is asked twice: without a screen, and with a virtual screen.
for (const mode of ['no-screen', 'virtual-screen']) {
    await journey('F63', `installability-${mode}`, async (_page, facts) => {
        const demo = 'https://web-production-fbffc537.up.railway.app';
        const result = facts[mode] = {};
        let screen;
        if (mode === 'virtual-screen') {
            screen = spawn('Xvfb', [':99', '-screen', '0', '1600x1000x24'], {stdio: 'ignore'});
            screen.on('error', (error) => { result.screenError = error.message; });
            await new Promise((done) => setTimeout(done, 3000));
        }
        const profile = await mkdtemp(join(tmpdir(), 'profile-'));
        const lasting = await chromium.launchPersistentContext(profile, {...visitor, channel: 'chromium',
            ...(screen ? {headless: false, env: {...process.env, DISPLAY: ':99'}} : {})});
        try {
            await lasting.route('**/*', (route) => {
                const request = route.request();
                const target = new URL(request.url());
                const renewal = request.method() === 'POST' && target.pathname === RENEWAL;
                if (target.origin === demo && !renewal && !['GET', 'HEAD'].includes(request.method())) {
                    blocked.push(`${request.method()} ${target.pathname}`);
                    return route.abort();
                }
                return route.continue();
            });
            const page = lasting.pages()[0] || await lasting.newPage();
            const session = await lasting.newCDPSession(page);
            await session.send('Page.enable');
            const errors = async () => (await session.send('Page.getInstallabilityErrors')).installabilityErrors;
            const response = await page.goto(`${demo}/${language}`, {waitUntil: 'load', timeout: 30000});
            await settle(page);
            result.worker = await page.evaluate(() => Promise.race([navigator.serviceWorker.ready.then((r) => ({
                script: r.active?.scriptURL, state: r.active?.state, scope: r.scope})),
            new Promise((done) => setTimeout(() => done(null), 15000))]));
            await page.reload({waitUntil: 'load'});
            await settle(page);
            result.controlled = await page.evaluate(() => Boolean(navigator.serviceWorker.controller));
            const manifest = await session.send('Page.getAppManifest');
            result.manifest = {url: manifest.url, errors: manifest.errors};
            result.installabilityErrors = await errors();
            result.home = {code: response?.status(), final: page.url().replace(demo, ''),
                overflow: await overflow(page), browser: lasting.browser()?.version(), at: new Date().toISOString()};
            await picture(page, 'F63', `demo-home-${mode}`, {screen: true});
            const made = 'https://made-up.example';
            await page.route(`${made}/**`, (route) => {
                const path = new URL(route.request().url()).pathname;
                if (path === '/bare.webmanifest') {
                    return route.fulfill({contentType: 'application/manifest+json', body: '{"name":"Bare"}'});
                }
                const link = path === '/bare' ? '<link rel="manifest" href="/bare.webmanifest">' : '';
                return route.fulfill({contentType: 'text/html', body: `<!doctype html><title>plain</title>${link}<p>plain</p>`});
            });
            for (const name of ['plain', 'bare']) {
                await page.goto(`${made}/${name}`, {waitUntil: 'load'});
                await page.waitForTimeout(2000);
                result[`${name}Errors`] = await errors();
                result[`${name}Address`] = page.url();
            }
        } finally {
            await lasting.close();
            screen?.kill();
        }
    });
}

// F30 (pull 378): the private sale custody pages a guest can open, the expert's inspections list and a delivery.
for (const name of ['operations/inspections', 'deliveries', 'deliveries/00000000-0000-4000-8000-000000000000']) {
    const shot = name.startsWith('deliveries/') ? 'delivery-one' : name.replace('/', '-');
    await journey('F30', shot, async (page, facts) => {
        const status = await go(page, `/${language}/${name}`);
        await page.waitForTimeout(1500);
        facts[shot] = {status, final: page.url().replace(origin, ''), start: clip(await text(page), 400), overflow: await overflow(page)};
        await picture(page, 'F30', shot);
    });
}

// Catalogue part 1 on the demo, signed out: every listed watch, four watch pages, a search, image credits.
const fileOf = (src) => {
    try {
        const url = new URL(src, DEMO);
        const inner = url.searchParams.get('url');
        return decodeURIComponent((inner || url.pathname).split('?')[0]).split('/').pop();
    } catch { return src; }
};
const demoGo = async (page, path) => {
    const response = await page.goto(DEMO + path, {waitUntil: 'domcontentloaded', timeout: 30000});
    await settle(page);
    return response?.status();
};
const shared = (page) => page.evaluate(() => ({
    dir: document.documentElement.getAttribute('dir'), lang: document.documentElement.getAttribute('lang'),
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    footer: (document.querySelector('footer')?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 200),
    notes: [...new Set((document.body.innerText.match(/[^\n]*(not affiliated|بلا ارتباط|غير تابع)[^\n]*/gi) || []).map((line) => line.trim()))].slice(0, 6),
}));
const photos = (page, scope) => page.evaluate((selector) => [...document.querySelectorAll(`${selector} img`)].map((image) => ({
    src: image.currentSrc || image.src, alt: image.alt, loaded: image.complete && image.naturalWidth > 0,
    width: image.naturalWidth})), scope);
const scrollAll = async (page) => {
    for (let pass = 0; pass < 40; pass += 1) {
        const more = await page.evaluate(() => {
            const panes = [document.scrollingElement, ...[...document.querySelectorAll('body *')].filter((node) =>
                node.scrollHeight > node.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(node).overflowY))];
            let moved = false;
            for (const pane of panes) {
                const before = pane.scrollTop;
                pane.scrollTop = before + innerHeight * 0.8;
                if (pane.scrollTop > before) moved = true;
            }
            return moved;
        });
        await page.waitForTimeout(350);
        if (!more) break;
    }
    await page.waitForTimeout(1500);
    await page.evaluate(() => { document.scrollingElement.scrollTop = 0; document.querySelectorAll('body *').forEach((node) => { if (node.scrollTop) node.scrollTop = 0; }); });
};
let listed = [];
await journey('C1', 'list', async (page, facts) => {
    facts.status = await demoGo(page, `/${language}/watches`);
    const pages = facts.pages = [];
    for (let number = 1; number <= 10; number += 1) {
        await scrollAll(page);
        const here = await page.locator('.discovery-listing').evaluateAll((nodes) => nodes.map((node) => ({
            text: node.innerText.replace(/\s+/g, ' ').trim().slice(0, 240),
            title: (node.querySelector('h2, h3')?.innerText || '').trim(),
            href: node.querySelector('a[href*="/watches/"]')?.getAttribute('href') || null,
            images: [...node.querySelectorAll('img')].map((image) => ({src: image.currentSrc || image.src, loaded: image.complete && image.naturalWidth > 0})),
        })));
        listed.push(...here);
        pages.push({address: page.url().replace(DEMO, ''), cards: here.length, total: await lines(page, /(Total matching|إجمالي|watches|ساعة)/i, 3), ...(await shared(page))});
        await picture(page, 'C1', `list-${number}`);
        const forward = page.locator('.discovery-pagination a').filter({hasText: /Next|التالي/});
        if (!(await forward.count())) break;
        await forward.first().click();
        await settle(page);
    }
    facts.cards = listed.length;
    facts.noPhoto = listed.filter((card) => !card.images.some((image) => image.loaded)).map((card) => card.title || card.text.slice(0, 60));
    facts.sampleTitles = listed.filter((card) => /sample|demo|تجريبي/i.test(card.title)).map((card) => card.title);
    facts.noPrice = listed.filter((card) => !/(USD|\$|دولار)/.test(card.text)).map((card) => card.title || card.text.slice(0, 60));
    facts.files = [...new Set(listed.flatMap((card) => card.images.map((image) => fileOf(image.src))))];
    facts.titles = listed.map((card) => card.title);
}, {serviceWorkers: 'block'});
let creditFiles = [];
await journey('C1', 'credits', async (page, facts) => {
    facts.status = await demoGo(page, `/${language}/image-credits`);
    await scrollAll(page);
    const all = await photos(page, 'main');
    creditFiles = [...new Set(all.map((image) => fileOf(image.src)))];
    facts.photos = all.length;
    facts.notLoaded = all.filter((image) => !image.loaded).map((image) => fileOf(image.src));
    facts.start = clip(await text(page), 300);
    Object.assign(facts, await shared(page));
    await picture(page, 'C1', 'credits');
});
await journey('C1', 'coverage', async (page, facts) => {
    const used = [...new Set(listed.flatMap((card) => card.images.map((image) => fileOf(image.src))))];
    facts.used = used.length;
    facts.credited = creditFiles.length;
    facts.uncredited = used.filter((file) => !creditFiles.includes(file));
});
const spread = listed.filter((card) => card.href);
const chosen = [...new Set([0, Math.floor(spread.length / 3), Math.floor(2 * spread.length / 3), spread.length - 1])]
    .filter((index) => index >= 0 && index < spread.length).map((index) => spread[index]);
for (const [index, card] of chosen.entries()) {
    await journey('C1', `watch-${index + 1}`, async (page, facts) => {
        const path = card.href.startsWith('http') ? new URL(card.href).pathname : card.href;
        const key = `watch-${index + 1}`;
        const status = await demoGo(page, path);
        await scrollAll(page);
        const all = await photos(page, 'main');
        const title = (await page.locator('main h1').first().innerText().catch(() => '')).trim();
        facts[key] = {path, status, title, photos: all.length, loaded: all.filter((image) => image.loaded).length,
            files: [...new Set(all.map((image) => fileOf(image.src)))],
            uncredited: [...new Set(all.map((image) => fileOf(image.src)))].filter((file) => creditFiles.length && !creditFiles.includes(file)),
            sample: /sample|demo|تجريبي/i.test(title), price: await lines(page, /(USD|\$)/, 4), start: clip(await text(page), 300), ...(await shared(page))};
        await picture(page, 'C1', key);
    }, {serviceWorkers: 'block'});
}
await journey('C1', 'search', async (page, facts) => {
    const word = (listed.find((card) => card.title)?.title || 'watch').split(/\s+/)[0];
    facts.word = word;
    facts.status = await demoGo(page, `/${language}/watches?q=${encodeURIComponent(word)}`);
    await scrollAll(page);
    const found = await page.locator('.discovery-listing').evaluateAll((nodes) => nodes.map((node) => ({
        title: (node.querySelector('h2, h3')?.innerText || '').trim(),
        photo: [...node.querySelectorAll('img')].some((image) => image.complete && image.naturalWidth > 0)})));
    facts.found = found.length;
    facts.titles = found.map((card) => card.title).slice(0, 30);
    facts.total = await lines(page, /(Total matching|إجمالي)/i, 3);
    Object.assign(facts, await shared(page));
    await picture(page, 'C1', 'search');
}, {serviceWorkers: 'block'});

// Landing walk: what a guest sees on live after a landing (no sign-in, no write).
const LANDING = 'L503';
// One demo walk for the twelve landings the demo build now carries.
const DSET = ['L504', 'D504'].includes(LANDING) ? ['L502'] : LANDING === 'DALL' ? ['L436', 'L384', 'L455', 'L484', 'L482', 'L485', 'L489', 'L494', 'L423', 'L444', 'L500', 'L502'] : [];
const is = (key) => LANDING === key || DSET.includes(key);
const ONEWATCH = LANDING.startsWith('D') ? '0092e430-a0c5-5ef6-9d05-681a8594fc71' : '1ffc5d98-5c8a-4a64-8600-6df6fd956e41';
const CUSTOMIZE = false;
const BASE = LANDING.startsWith('D') ? DEMO : origin;
const RELOOK = ['L5103', 'L435', 'L450'].includes(LANDING);
const LPAGES = LANDING === 'L503' ? [['watches', '/watches'], ['watch', null], ['auction', '/watches/e87347a1-1c58-4524-8899-0c279f54c308'], ['buyer-auction', '/buyer/auctions/e87347a1-1c58-4524-8899-0c279f54c308'], ['policy-auction', '/auction-policy/e87347a1-1c58-4524-8899-0c279f54c308'], ['help', '/help']] : LANDING === 'L511' ? [['watches', '/watches'], ['watch', null], ['dealer', `/watches/${ONEWATCH}`], ['buyer', '/buyer'], ['buying', '/buying'], ['checkout', '/checkout'], ['orders', '/orders'], ['care-jobs', '/care/jobs']] : ['L504', 'D504'].includes(LANDING) ? [['watches', '/watches'], ['help', '/help'], ['watch', null]] : LANDING === 'DALL' ? [['watches', '/watches'], ['watch', null], ['auction', '/watches/5c3ae5cd-b77e-47e1-bda7-0591203857aa'], ['help', '/help'], ['customize', '/customize'], ['prices', '/prices'], ['buying', '/buying'], ['seller-listings', '/seller/listings'], ['policy', '/auction-policy']] : ['D098', 'D410', 'D125', 'D139'].includes(LANDING) ? [] : is('L423') ? [['help', '/help'], ['customize', '/customize']] : LANDING === 'L502' ? [] : is('L444') ? [['help', '/help'], ['customize', '/customize'], ['watches', '/watches'], ['watch', null]] : ['L455', 'L494'].some(is) ? [['ended', '/watches/26ffaab6-0689-4517-b38c-302790994def'], ['auction1', '/watches/e87347a1-1c58-4524-8899-0c279f54c308'], ['auction3b', '/watches/34e289d8-3d99-4323-95a5-97fc7fc774b2'], ['auction0', '/watches/debb2f1e-8e81-47c3-a48b-9e1bd06a81a9'], ['watches', '/watches'], ['buying', '/buying']] : is('L384') ? [['watches', '/watches'], ['watch', null], ['prices', '/prices'], ['buying', '/buying'], ['seller-listings', '/seller/listings'], ['help', '/help']] : is('L436') ? [['watches', '/watches'], ['watch', null], ['auction3', '/watches/26ffaab6-0689-4517-b38c-302790994def'], ['prices', '/prices'], ['buying', '/buying'], ['seller-listings', '/seller/listings'], ['policy', '/auction-policy']] : LANDING === 'D447' ? [['buyer-auction', '/buyer/auctions/5c3ae5cd-b77e-47e1-bda7-0591203857aa'], ['buyer', '/buyer']] : LANDING === 'L447' ? [['buyer-auction', '/buyer/auctions/26ffaab6-0689-4517-b38c-302790994def'], ['buyer-auction1', '/buyer/auctions/e87347a1-1c58-4524-8899-0c279f54c308'], ['buyer', '/buyer']] : LANDING === 'L110' ? [['home', ''], ['watches', '/watches'], ['watch', null], ['account', '/account'], ['help', '/help'], ['customize', '/customize']] : LANDING === 'D473' ? [['seller-auctions', '/seller/auctions'], ['settings', '/settings'], ['watches', '/watches'], ['help', '/help'], ['watch', null]] : ['L421', 'L482', 'L477'].some(is) ? [['watches', '/watches'], ['watch', null]] : ['L485', 'L489', 'L500'].some(is) ? [['watches', '/watches'], ['watch', null], ['prices', '/prices']] : ['L442', 'L484'].some(is) ? [['watches', '/watches'], ['help', '/help']] : LANDING === 'L393' ? [['seller-auctions', '/seller/auctions'], ['settings', '/settings'], ['watches', '/watches'], ['watch', null]] : LANDING === 'L432' ? [['seller-listings', '/seller/listings'], ['moderation', '/operations/moderation'], ['audit', '/operations/audit'], ['returns', '/returns']] : LANDING === 'L435' ? [['buyer', '/buyer'], ['buyer-auction', '/buyer/auctions/26ffaab6-0689-4517-b38c-302790994def'], ['watches', '/watches'], ['auction3', '/watches/26ffaab6-0689-4517-b38c-302790994def'], ['auction1', '/watches/e87347a1-1c58-4524-8899-0c279f54c308'], ['policy', '/auction-policy']] : LANDING === 'L426' ? [['watches', '/watches'], ['help', '/help']] : LANDING === 'L385' ? [['watches', '/watches']] : LANDING === 'L412' ? [['home', ''], ['watches', '/watches'], ['customize', '/customize']] : LANDING === 'L417' ? [['auction3', '/watches/26ffaab6-0689-4517-b38c-302790994def'], ['auction3b', '/watches/34e289d8-3d99-4323-95a5-97fc7fc774b2'], ['auction1', '/watches/e87347a1-1c58-4524-8899-0c279f54c308'], ['auction0', '/watches/debb2f1e-8e81-47c3-a48b-9e1bd06a81a9']] : [['home', ''], ['watches', '/watches'], ['watch', null], ['kit', '/sample-tabs'], ['customize', '/customize'], ['offers', '/offers']];
for (const when of (LANDING === 'L413' ? ['commit', 'domcontentloaded'] : [])) {
    await journey('L', `offline-${when}`, async (page, all, context) => {
        const facts = all[`offline-${when}`] = {};
        const errors = [], after = [];
        let online = false;
        page.on('pageerror', (error) => errors.push(clip(String(error.message || error), 200)));
        page.on('request', (request) => { if (online) after.push(request.url().replace(origin, '').split('?')[0].slice(0, 90)); });
        await page.goto(`${origin}/${language}/watches`, {waitUntil: when}).catch((error) => { facts.goto = clip(error.message, 160); });
        await context.setOffline(true);
        facts.offlineAt = when;
        await page.waitForTimeout(6000);
        const look = () => page.evaluate(() => ({len: document.body.innerText.length, h1: document.querySelector('h1')?.innerText || null,
            crash: /application error|something went wrong|client-side exception|حدث خطأ/i.test(document.body.innerText), cards: document.querySelectorAll('.discovery-listing').length,
            start: document.body.innerText.replace(/\s+/g, ' ').slice(0, 200)}));
        facts.offline = await look();
        facts.offlineErrors = [...new Set(errors)].slice(0, 8);
        await picture(page, 'L', `${LANDING.toLowerCase()}-offline-${when}`);
        online = true;
        await context.setOffline(false);
        await page.waitForTimeout(8000);
        facts.back = await look();
        facts.afterRequests = [...new Set(after)].slice(0, 20);
        facts.afterScripts = after.filter((url) => url.includes('/_next/static/')).length;
        facts.errors = [...new Set(errors)].slice(0, 8);
        facts.overflow = await overflow(page);
        await picture(page, 'L', `${LANDING.toLowerCase()}-online-${when}`);
    });
}
for (const [name, path] of LPAGES) {
    await journey('L', name, async (page, all) => {
        const origin = BASE, go = BASE === DEMO ? demoGo : liveGo;
        const facts = all[name] = {};
        const errors = [], bad = [];
        page.on('pageerror', (error) => errors.push(clip(String(error.message || error), 160)));
        page.on('console', (message) => { if (message.type() === 'error') errors.push(clip(message.text(), 160)); });
        const renewals = [], reads = [];
        page.on('request', (request) => { const url = request.url(); if (['fetch', 'xhr'].includes(request.resourceType()) && /[0-9a-f]{8}-[0-9a-f]{4}-/.test(url)) reads.push(url.replace(origin, '').split('?')[0].slice(0, 110)); });
        page.on('response', (response) => {
            const url = response.url();
            if (url.includes(RENEWAL)) renewals.push(response.status());
            if (response.status() >= 400 && url.startsWith(origin)) bad.push(`${response.status()} ${url.replace(origin, '').split('?')[0].slice(0, 90)}`);
        });
        const fails = [];
        page.on('requestfailed', (request) => { if (request.url().startsWith(origin)) fails.push(`${request.url().replace(origin, '').split('?')[0].slice(0, 90)} ${request.failure()?.errorText || ''}`); });
        // 507 and 511: every seller, discovery or order read the page makes, with its status.
        const sellerReads = [];
        if (LANDING === 'L511') page.on('response', (response) => { const url = response.url(); if (/discovery|seller|identity|orders|reservation|workspace|care/i.test(url) && !/\.(js|css|png|jpe?g|webp|svg|woff2?)(\?|$)/.test(url)) sellerReads.push(`${response.status()} ${url.replace(origin, '').split('?')[0].slice(0, 100)}`); });
        let target = path !== null ? `/${language}${path}` : null;
        if (!target) {
            await go(page, `/${language}/watches`);
            const href = await page.locator('.discovery-listing a[href*="/watches/"]').first().getAttribute('href').catch(() => null);
            target = href ? (href.startsWith('http') ? new URL(href).pathname : href) : `/${language}/watches`;
        }
        facts.landing = LANDING;
        facts.status = await go(page, target);
        await page.waitForTimeout(4000);
        facts.final = page.url().replace(origin, '');
        facts.overflow = await overflow(page);
        if (LANDING === 'L503') {
            facts.back = await page.evaluate(() => [...document.querySelectorAll('.hx-lead a, .hx-lead button, [class*=back] a, a[class*=back], button[class*=back]')].map((el) => { const r = el.getBoundingClientRect(); const st = getComputedStyle(el); return {tag: el.tagName, cls: String(el.className).slice(0, 80), text: el.innerText.replace(/\s+/g, ' ').trim().slice(0, 80), label: el.getAttribute('aria-label'), href: el.getAttribute('href'), box: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)], visible: r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && +st.opacity > 0}; }).slice(0, 8)).catch((e) => String(e));
            facts.final = page.url().replace(origin, '');
            facts.h1 = await page.locator('h1').first().innerText({timeout: 3000}).catch(() => null);
        }
        if (LANDING === 'L511') {
            facts.sellerReads = sellerReads.slice(0, 30);
            facts.text = await page.evaluate(() => (document.querySelector('main') || document.body).innerText.split('\n').map((line) => line.trim()).filter(Boolean).slice(0, 140));
            facts.careWords = facts.text.filter((line) => /service job|care|طلب خدمة|reserved watch|no longer listed|View the watch|track record|completed sales|joined|assurance|watch record|not available right now|unavailable|سجل|مبيعات|انضم|ضمان|غير متاح/i.test(line)).slice(0, 30);
            facts.signIn = await page.locator('main a[href*="sign-in"], main a[href*="login"], main button').evaluateAll((ns) => ns.map((n) => n.innerText.replace(/\s+/g, ' ').trim()).filter((t) => /sign in|دخول/i.test(t)).slice(0, 4));
        }
        facts.dialogs = await page.evaluate(() => [...document.querySelectorAll('[role=dialog], [role=alertdialog], dialog[open]')]
            .filter((node) => node.getBoundingClientRect().height > 0).map((node) => node.innerText.replace(/\s+/g, ' ').slice(0, 120)));
        facts.errors = [...new Set(errors)].slice(0, 8);
        facts.bad = [...new Set(bad)].slice(0, 12);
        facts.fails = [...new Set(fails)].slice(0, 12);
        facts.renewals = renewals;
        if (is('L384')) {
            facts.controls = await page.evaluate(() => {
                const seen = (n) => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight * 3; };
                const btns = [...document.querySelectorAll('button, [role=button], a.button, [class*=button]')].filter(seen);
                const small = btns.map((n) => { const r = n.getBoundingClientRect(); return [(n.getAttribute('aria-label') || n.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 24), Math.round(r.width), Math.round(r.height)]; }).filter(([, w, h]) => w < 24 || h < 24 || (innerWidth < 500 && h < 40));
                const seg = [...document.querySelectorAll('[role=tablist], [role=radiogroup], [class*=segment]')].filter(seen).map((n) => { const r = n.getBoundingClientRect(); return `${n.getAttribute('role') || n.className.split(' ')[0]} ${Math.round(r.width)}x${Math.round(r.height)} items ${n.querySelectorAll('[role=tab], [role=radio], button').length}`; }).slice(0, 6);
                return {buttons: btns.length, small: small.slice(0, 10), segments: seg};
            });
            const opener = page.locator('main button').filter({hasText: /^\s*(Enlarge|تكبير|Filters|الفلاتر|عوامل التصفية|Sort|ترتيب)/}).first();
            if (await opener.count()) {
                facts.dialog = {opener: clip((await opener.innerText()).trim(), 30)};
                await opener.click({timeout: 4000}).catch((e) => { facts.dialog.fail = clip(e.message, 100); });
                await page.waitForTimeout(800);
                facts.dialog.open = await page.evaluate(() => { const d = [...document.querySelectorAll('dialog[open], [role=dialog]')].find((n) => n.getBoundingClientRect().width > 0); if (!d) return null; const r = d.getBoundingClientRect(); return {box: `${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}`, label: d.getAttribute('aria-label') || d.getAttribute('aria-labelledby') || null, modal: d.getAttribute('aria-modal') || (d.tagName === 'DIALOG' ? 'dialog' : null), focusInside: d.contains(document.activeElement), overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth}; });
                await picture(page, 'L', `l384-${name}-dialog`);
                await page.keyboard.press('Escape'); await page.waitForTimeout(600);
                facts.dialog.afterEscape = await page.evaluate(() => [...document.querySelectorAll('dialog[open], [role=dialog]')].filter((n) => n.getBoundingClientRect().width > 0).length);
                facts.dialog.focusBack = await page.evaluate(() => (document.activeElement?.innerText || document.activeElement?.tagName || '').trim().slice(0, 30));
            }
        }
        if (is('L455') && name !== 'watches' && name !== 'buying') {
            const t0 = Date.now(), timed = [];
            const onReq = (request) => { if (['fetch', 'xhr'].includes(request.resourceType())) timed.push([Math.round((Date.now() - t0) / 1000), request.url().replace(origin, '').split('?')[0].slice(0, 100)]); };
            page.on('request', onReq);
            const line = () => page.evaluate(() => { const t = document.querySelector('main')?.innerText || ''; const m = t.match(/(Ended on[^\n]*|Time remaining[^\n]*\n?[^\n]*|انتهى في[^\n]*|الوقت المتبقي[^\n]*\n?[^\n]*|Live[^\n]*|مباشر[^\n]*)/g); return (m || []).map((x) => x.replace(/\s+/g, ' ').trim()).slice(0, 4); });
            facts.line0 = await line();
            await page.waitForTimeout(15000); facts.line15 = await line();
            await page.waitForTimeout(30000); facts.line45 = await line();
            page.off('request', onReq);
            const by = (lo, hi) => Object.entries(timed.filter(([t]) => t >= lo && t < hi).reduce((m, [, u]) => ({...m, [u]: (m[u] || 0) + 1}), {}));
            facts.reads0to15 = by(0, 15); facts.reads15to45 = by(15, 60);
            facts.allReadsBefore = Object.entries(reads.reduce((m, u) => ({...m, [u]: (m[u] || 0) + 1}), {})).slice(0, 10);
            facts.state = await page.evaluate(() => (document.querySelector('main')?.innerText.match(/(Ended|Open|Closed|منتهية|مفتوح|انتهى)/) || [])[0] || null);
        }
        if (is('L436')) facts.mixed = await page.evaluate(() => {
            const iso = [...document.querySelectorAll('main bdi, main [dir=ltr], main [dir=auto]')];
            const styled = [...document.querySelectorAll('main *')].filter((n) => /isolate/.test(getComputedStyle(n).unicodeBidi));
            const runs = [...document.querySelectorAll('main *')].filter((n) => n.children.length === 0 && /[0-9\u0660-\u0669]/.test(n.textContent) && /[A-Za-z\u0600-\u06FF]/.test(n.textContent)).map((n) => n.textContent.replace(/\s+/g, ' ').trim()).filter((t) => t.length < 90).slice(0, 14);
            return {isolated: iso.length, styledIsolate: styled.length, samples: iso.slice(0, 8).map((n) => n.textContent.replace(/\s+/g, ' ').trim().slice(0, 60)), runs};
        });
        if (is('L502')) facts.waitText = await page.evaluate(() => (document.body.innerText.match(/[^\n]*(when the connection returns|عند عودة الاتصال)[^\n]*/g) || []).slice(0, 6));
        if (is('L444')) facts.switches = [];
        if (is('L444')) for (const sw of await page.locator('[role=switch]:visible, input[type=checkbox]:visible').all().then((a) => a.slice(0, 4))) {
            const read = () => sw.evaluate((n) => ({label: (n.getAttribute('aria-label') || n.closest('label')?.innerText || n.id || '').replace(/\s+/g, ' ').trim().slice(0, 40), role: n.getAttribute('role'), on: n.getAttribute('aria-checked') ?? String(n.checked), cls: String(n.className).slice(0, 40)}));
            const one = {before: await read()};
            await sw.click({timeout: 4000}).catch((e) => { one.fail = clip(e.message, 80); });
            await page.waitForTimeout(600);
            one.after = await read();
            await sw.click({timeout: 4000}).catch(() => {});
            await page.waitForTimeout(400);
            one.back = (await read()).on;
            facts.switches.push(one);
        }
        if (['L423', 'L444'].some(is)) {
            const measure = () => page.evaluate(() => [...document.querySelectorAll('.bt-segmented, [role=tablist]')].filter((n) => n.getBoundingClientRect().width > 0).map((row) => {
                const thumb = row.querySelector('.bt-segment-thumb'), cur = row.querySelector('[aria-checked="true"], [aria-selected="true"], [aria-pressed="true"], [aria-current]');
                const t = thumb?.getBoundingClientRect(), c = cur?.getBoundingClientRect();
                return {label: row.getAttribute('aria-label'), role: row.getAttribute('role'), fit: row.getAttribute('data-fit'), overflow: row.hasAttribute('data-overflow'), scrollLeft: Math.round(row.scrollLeft),
                    current: (cur?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 30), thumb: !!thumb, gap: t && c ? Math.round(Math.max(Math.abs(t.left - c.left), Math.abs(t.width - c.width)) * 10) / 10 : null,
                    origin: thumb ? getComputedStyle(thumb).transformOrigin : null, start: thumb ? getComputedStyle(thumb).insetInlineStart : null, dir: thumb ? getComputedStyle(thumb).direction : null};
            }));
            facts.thumbs = {load: await measure(), picks: []};
            const rows = page.locator('.bt-segmented:visible, [role=tablist]:visible');
            const nrows = await rows.count();
            for (let r = 0; r < nrows; r++) {
                const opts = rows.nth(r).locator('[role=radio], [role=tab], button');
                const n = Math.min(await opts.count(), 5);
                for (let i = n - 1; i >= 0; i--) {
                    await opts.nth(i).click({timeout: 4000}).catch((e) => facts.thumbs.picks.push({row: r, i, fail: clip(e.message, 80)}));
                    await page.waitForTimeout(700);
                    facts.thumbs.picks.push({row: r, i, now: (await measure())[r]});
                    if (i === n - 1) await picture(page, 'L', `${LANDING.toLowerCase()}-${name}-row${r}-last`);
                }
            }
            if (page.viewportSize().width < 500 && nrows) {
                await rows.first().evaluate((node) => { node.parentElement.style.maxInlineSize = '96px'; });
                await page.waitForTimeout(700);
                const opts = rows.first().locator('[role=radio], [role=tab], button');
                const n = Math.min(await opts.count(), 5);
                facts.thumbs.narrow = [];
                for (let i = 0; i < n; i++) {
                    await opts.nth(i).click({timeout: 4000}).catch(() => {});
                    await page.waitForTimeout(700);
                    facts.thumbs.narrow.push((await measure())[0]);
                    if (i === n - 1) await picture(page, 'L', `${LANDING.toLowerCase()}-${name}-narrow`);
                }
                await rows.first().evaluate((node) => { node.parentElement.style.maxInlineSize = ''; });
                await page.waitForTimeout(500);
            }
            facts.overflowAfter = await overflow(page);
            facts.errors = [...new Set(errors)].slice(0, 8); facts.bad = [...new Set(bad)].slice(0, 12);
        }
        if (is('L494') && name !== 'watches' && name !== 'buying') {
            facts.state = await page.evaluate(() => (document.querySelector('main')?.innerText || '').replace(/\s+/g, ' ').slice(0, 400)).catch(() => null);
            const start = reads.length;
            await page.waitForTimeout(45000);
            facts.readsAfterLoad45s = Object.entries(reads.slice(start).reduce((m, u) => ({...m, [u]: (m[u] || 0) + 1}), {}));
            facts.readsAtLoad = start;
            facts.errors = [...new Set(errors)].slice(0, 8); facts.bad = [...new Set(bad)].slice(0, 12);
        }
        if (LANDING === 'L435') { await page.waitForTimeout(2000); facts.reads = Object.entries(reads.reduce((m, u) => ({...m, [u]: (m[u] || 0) + 1}), {})).slice(0, 14); facts.names = await page.evaluate(() => [...document.querySelectorAll('main h1, main h2, main h3')].map((n) => n.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 10)); }
        facts.dir = await page.evaluate(() => document.documentElement.dir);
        facts.start = clip(await text(page), 240);
        facts.lab = await page.evaluate(() => {
            const seen = (node) => { const box = node.getBoundingClientRect(); return box.width > 0 && box.height > 0; };
            const count = (selector) => [...document.querySelectorAll(selector)].filter(seen).length;
            const words = [...document.querySelectorAll('button, a, [role=status]')].filter(seen)
                .map((node) => (node.getAttribute('aria-label') || node.innerText || '').replace(/\s+/g, ' ').trim())
                .filter((label) => /^lab$|lab tools|how to try it|demo link|review list|restart the tour|المختبر|كيف تجرّب/i.test(label));
            const html = document.documentElement.outerHTML;
            return {launcher: count('.lab-launcher'), bar: count('.lab-bar'), panel: count('.lab-panel'), note: count('.lab-note'), words: words.slice(0, 6),
                inHtml: html.includes('lab-launcher'), signedInText: /Opens signed in as|تفتح بحساب/.test(document.body.innerText), signedInHtml: /Opens signed in as|tour-session|demo-login|sample sign/i.test(html),
                sampleButtons: [...document.querySelectorAll('button, a, [role=button]')].filter(seen).map((n) => (n.getAttribute('aria-label') || n.innerText || '').replace(/\s+/g, ' ').trim()).filter((t) => /signed in as|sign in as|sample (buyer|seller|operator|brand)|demo (login|sign)|try (it )?as|بحساب تجريبي|تفتح بحساب|ادخل ك/i.test(t)).slice(0, 6), entry: [...document.querySelectorAll('a[href]')].map((n) => n.getAttribute('href')).filter((h) => /lab|tour|demo-?login|sign-in-as|\?as=/i.test(h)).slice(0, 4)};
        });
        await picture(page, 'L', `${LANDING.toLowerCase()}-${name}`);
        if (LANDING === 'L417') {
            await page.locator('.live-auction').first().waitFor({timeout: 15000}).catch(() => {});
            await page.waitForTimeout(1500);
            facts.digits = await page.evaluate(() => {
                const runs = (text) => ({latin: (text.match(/[0-9][0-9.,:\/]*/g) || []).slice(0, 20), arabic: (text.match(/[\u0660-\u0669][\u0660-\u0669\u066B\u066C.,:\/]*/g) || []).slice(0, 20)});
                const card = document.querySelector('.live-auction');
                const pick = (sel) => [...(card || document).querySelectorAll(sel)].map((n) => n.innerText.replace(/\s+/g, ' ')).slice(0, 6);
                return {card: !!card, cardRuns: card ? runs(card.innerText) : null, stats: pick('.live-auction-stats'), rows: pick('.live-auction-history-row'),
                    times: [...(card || document).querySelectorAll('time')].map((n) => n.innerText).slice(0, 8), page: runs((document.querySelector('main') || document.body).innerText)};
            });
            await page.locator('.live-auction').first().screenshot({path: join(out, `shots/L-l417-${name}-card.jpg`), type: 'jpeg', quality: 80}).then(() => rows.L.shots.push(`shots/L-l417-${name}-card.jpg`)).catch(() => {});
        }
        if (LANDING === 'L410') {
            await page.locator('.live-auction').first().waitFor({timeout: 15000}).catch(() => {});
            await page.waitForTimeout(1500);
            facts.auction = await page.evaluate(() => {
                const card = document.querySelector('.live-auction');
                if (!card) return null;
                const word = card.querySelector('.bt-status-word');
                const ws = word ? getComputedStyle(word) : null;
                const rest = card.querySelector('.bt-growing-list-rest');
                const more = card.querySelector('.bt-growing-list-more');
                const r = card.getBoundingClientRect();
                return {word: word ? word.innerText : null, wordHue: word && word.dataset.hue, wordBg: ws && ws.backgroundColor, wordBorder: ws && ws.borderRadius,
                    dot: !!card.querySelector('.bt-status-word-dot'), pills: card.querySelectorAll('.live-auction-stats [class*=badge]').length,
                    shown: [...card.querySelectorAll('.bt-growing-list > .bt-growing-list-entries .live-auction-history-row')].map((row) => row.innerText.replace(/\s+/g, ' ')),
                    restCount: card.querySelectorAll('.bt-growing-list-rest .live-auction-history-row').length,
                    more: more ? more.innerText : null, rows: card.querySelectorAll('.live-auction-history-row').length,
                    history: (card.querySelector('.live-auction-history') || {}).innerText?.slice(0, 400), stats: (card.querySelector('.live-auction-stats') || {}).innerText,
                    width: Math.round(r.width), right: Math.round(r.right), left: Math.round(r.left), vw: innerWidth};
            });
            if (facts.auction) {
                const card = page.locator('.live-auction').first();
                await card.scrollIntoViewIfNeeded().catch(() => {});
                await card.screenshot({path: join(out, `shots/L-${LANDING.toLowerCase()}-${name}-card.jpg`), type: 'jpeg', quality: 80}).then(() => rows.L.shots.push(`shots/L-${LANDING.toLowerCase()}-${name}-card.jpg`)).catch((e) => { facts.cardShot = String(e).slice(0, 120); });
                const more = card.locator('.bt-growing-list-more');
                if (await more.count()) {
                    await more.click(); await page.waitForTimeout(800);
                    facts.opened = await page.evaluate(() => { const rest = document.querySelector('.bt-growing-list-rest'); const st = rest && getComputedStyle(rest);
                        return rest ? {h: rest.clientHeight, sh: rest.scrollHeight, overflowY: st.overflowY, maxH: st.maxHeight, rows: rest.querySelectorAll('.live-auction-history-row').length} : null; });
                    await card.screenshot({path: join(out, `shots/L-${LANDING.toLowerCase()}-${name}-open.jpg`), type: 'jpeg', quality: 80}).then(() => rows.L.shots.push(`shots/L-${LANDING.toLowerCase()}-${name}-open.jpg`)).catch(() => {});
                }
            }
            facts.overflow = await overflow(page);
        }
        if (name === 'watch' && LANDING === 'L408') {
            facts.profileReads = bad.filter((line) => line.includes('public-profiles'));
            const link = page.locator('a').filter({hasText: /see this seller|view seller|seller page|صفحة البائع/i}).first();
            facts.sellerLink = await link.getAttribute('href').catch(() => null);
            facts.sellerLinkText = facts.sellerLink ? clip(await link.innerText(), 60) : null;
            if (facts.sellerLink) {
                const before = bad.length;
                await link.scrollIntoViewIfNeeded().catch(() => {});
                await link.click();
                await page.waitForLoadState('domcontentloaded').catch(() => {});
                await page.waitForTimeout(4000);
                facts.seller = {final: page.url().replace(origin, ''), overflow: await overflow(page), dir: await page.evaluate(() => document.documentElement.dir),
                    heading: clip(await page.locator('main h1').first().innerText().catch(() => ''), 80), start: clip(await text(page), 300),
                    bad: bad.slice(before), dialogs: await page.evaluate(() => [...document.querySelectorAll('[role=dialog], [role=alertdialog], dialog[open]')].filter((node) => node.getBoundingClientRect().height > 0).length)};
                await picture(page, 'L', `${LANDING.toLowerCase()}-seller`);
            }
            facts.errors = [...new Set(errors)].slice(0, 8);
            facts.bad = [...new Set(bad)].slice(0, 12);
        }
        if (LANDING === 'L385') {
            const layer = async (tag, open) => {
                const f = {};
                try {
                    await page.keyboard.press('Escape').catch(() => {});
                    await page.evaluate(() => window.scrollTo(0, 0));
                    f.opened = await open();
                    if (!f.opened) return f;
                    await page.waitForTimeout(90);
                    const read = () => page.evaluate(() => {
                        const seen = (n) => n.getClientRects().length > 0;
                        const d = [...document.querySelectorAll('[role=dialog], [role=alertdialog], [role=listbox], [role=menu], dialog[open]')].filter(seen).pop();
                        if (!d) return null;
                        const r = d.getBoundingClientRect(), cs = getComputedStyle(d);
                        return {role: d.getAttribute('role'), cls: d.className.toString().slice(0, 80), left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom),
                            vw: innerWidth, vh: innerHeight, opacity: cs.opacity, transform: cs.transform, form: d.getAttribute('data-form') || d.dataset.side || null,
                            title: (d.querySelector('h2,[id$=title]') || {}).innerText || null, text: d.innerText.replace(/\s+/g, ' ').slice(0, 100), scrollLock: getComputedStyle(document.body).overflow};
                    });
                    f.early = await read();
                    await page.waitForTimeout(700);
                    f.open = await read();
                    f.overflow = await overflow(page);
                    await picture(page, 'L', `l385-${name}-${tag}`);
                    await page.keyboard.press('Escape');
                    await page.waitForTimeout(500);
                    f.after = await read();
                    f.focus = await page.evaluate(() => { const a = document.activeElement; return a ? (a.getAttribute('aria-label') || a.innerText || a.tagName).replace(/\s+/g, ' ').slice(0, 40) : null; });
                } catch (e) { f.error = String(e).slice(0, 160); }
                return f;
            };
            facts.layers = {};
            const sheet = async () => { const b = page.getByRole('button', {name: /refine your search|تخصيص البحث|خصّص البحث|more filters|فلاتر إضافية/i}).first(); if (!(await b.isVisible().catch(() => false))) return false; await b.click(); return true; };
            facts.layers.sheet = await layer('sheet', sheet);
            facts.layers.sheetSelect = await layer('sheet-select', async () => {
                if (!(await sheet())) return false;
                await page.waitForTimeout(900);
                const c = page.locator('[role=dialog] [role=combobox]').first();
                if (!(await c.isVisible().catch(() => false))) { facts.sheetCombos = await page.locator('[role=combobox]').count(); return false; }
                facts.sheetSelectLabel = clip(await c.innerText().catch(() => ''), 60);
                await c.click(); return true;
            });
            facts.afterSheetSelect = await page.evaluate(() => [...document.querySelectorAll('[role=dialog]')].filter((n) => n.getClientRects().length > 0).length);
            await page.keyboard.press('Escape').catch(() => {});
            await page.waitForTimeout(400);
            facts.afterSecondEscape = await page.evaluate(() => [...document.querySelectorAll('[role=dialog]')].filter((n) => n.getClientRects().length > 0).length);
            if (false) facts.layers.drawer = await layer('drawer', async () => { const b = page.locator('.bt-shell-topbar button[aria-haspopup="dialog"]').first(); if (!(await b.isVisible().catch(() => false))) return false; await b.click(); return true; });
            facts.layers.dockMenu = await layer('dock-menu', async () => { const b = page.locator('.bt-shell-dock button[aria-haspopup="dialog"]').first(); if (!(await b.isVisible().catch(() => false))) return false; await b.click(); return true; });
            if (name === 'watches') {
                facts.layers.filters = await layer('filters', async () => { const b = page.getByRole('button', {name: WORDS.more}).first(); if (!(await b.isVisible().catch(() => false))) return false; await b.click(); return true; });
                facts.layers.select = await layer('select', async () => { const b = page.locator('main [role=combobox]').first(); if (!(await b.isVisible().catch(() => false))) return false; await b.click(); return true; });
            }
            if (name === 'customize') facts.layers.select = await layer('select', async () => { const b = page.locator('main [role=combobox]').first(); if (!(await b.isVisible().catch(() => false))) return false; await b.click(); return true; });
            facts.errors = [...new Set(errors)].slice(0, 8);
            facts.bad = [...new Set(bad)].slice(0, 12);
        }
        if (name === 'customize' && LANDING === 'L412') {
            await page.evaluate(() => window.scrollTo(0, 0));
            await page.waitForTimeout(800);
            facts.first = await page.evaluate(() => {
                const vh = window.innerHeight, vw = window.innerWidth;
                const seen = (n) => n && n.getClientRects().length > 0;
                const tabs = [...document.querySelectorAll('.bo-categories')].find(seen);
                const box = (n) => { if (!n) return null; const r = n.getBoundingClientRect(); return {top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right)}; };
                const items = tabs ? [...tabs.querySelectorAll('button,[role=radio],[role=tab]')].map((b) => {
                    const r = b.getBoundingClientRect();
                    const pts = [[r.left + 3, r.top + 3], [r.right - 3, r.top + 3], [r.left + 3, r.bottom - 3], [r.right - 3, r.bottom - 3]];
                    const covered = pts.filter(([x, y]) => { const hit = document.elementFromPoint(x, y); return !hit || !b.contains(hit); }).length;
                    return {label: b.innerText.replace(/\s+/g, ' ').trim(), top: Math.round(r.top), bottom: Math.round(r.bottom), inView: r.top >= 0 && r.bottom <= vh && r.left >= 0 && r.right <= vw, covered};
                }) : [];
                const binding = document.querySelector('.bo-binding');
                return {vh, place: tabs ? tabs.className : null, tabs: box(tabs), watch: box(document.querySelector('.bt-watch3d')), note: box(document.querySelector('.bo-note')), pickers: box(binding), items,
                    tabsBeforePickers: !!(tabs && binding && (tabs.compareDocumentPosition(binding) & Node.DOCUMENT_POSITION_FOLLOWING))};
            });
            await picture(page, 'L', `l412-${name}-first`);
            facts.parts = await page.evaluate(() => {
                const seen = (n) => n.getClientRects().length > 0;
                const binding = document.querySelector('.bo-binding');
                const choices = binding ? [...binding.querySelectorAll('button,[role=radio],input[type=radio],label')].filter(seen).map((n) => (n.innerText || n.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim()).filter(Boolean) : [];
                const text = (document.querySelector('main') || document.body).innerText;
                const engrave = [...document.querySelectorAll('input,textarea')].filter(seen).map((n) => (n.getAttribute('aria-label') || n.placeholder || n.name || '')).filter((l) => /engrav|نقش|حفر/i.test(l));
                return {choices: choices.slice(0, 14), choiceCount: choices.length, engraveFields: engrave, engraveWord: /engrav|نقش|حفر/i.test(text),
                    prices: (text.match(/(USD|\$)\s?[0-9\u0660-\u0669][0-9\u0660-\u0669.,\u066B\u066C]*|[0-9\u0660-\u0669][0-9\u0660-\u0669.,\u066B\u066C]*\s?(USD|\$)/g) || []).slice(0, 10)};
            });
        }
        if (name === 'customize' && ['L380', 'L412'].includes(LANDING)) {
            const ask = page.locator('.bt-watch3d-turn button').first();
            facts.askShown = await ask.isVisible().catch(() => false);
            facts.askLabel = facts.askShown ? clip(await ask.innerText(), 60) : null;
            if (facts.askShown) {
                await ask.scrollIntoViewIfNeeded().catch(() => {});
                await ask.click();
            }
            const view = page.locator('.bt-watch3d-view').first();
            const started = Date.now();
            facts.canvas = await page.locator('canvas.bt-watch3d-canvas').first().waitFor({ state: 'attached', timeout: 30000 }).then(() => true, () => false);
            facts.ready = await page.locator('.bt-watch3d[data-ready=true]').first().waitFor({ timeout: 30000 }).then(() => Date.now() - started, () => null);
            facts.viewLabel = await view.getAttribute('aria-label').catch(() => null);
            await view.scrollIntoViewIfNeeded().catch(() => {});
            await page.waitForTimeout(1500);
            await picture(page, 'L', `${LANDING.toLowerCase()}-${name}-before`);
            const box = await view.boundingBox().catch(() => null);
            facts.turnTarget = box ? `${Math.round(box.width)}x${Math.round(box.height)}` : null;
            if (box) {
                const x = box.x + box.width / 2, y = box.y + box.height / 2;
                await page.mouse.move(x, y);
                await page.mouse.down();
                await page.mouse.move(x + Math.min(160, box.width / 3), y, { steps: 12 });
                await page.mouse.up();
                await page.waitForTimeout(1500);
                await picture(page, 'L', `${LANDING.toLowerCase()}-${name}-turned`);
                await view.focus().catch(() => {});
                for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowLeft');
                await page.waitForTimeout(1200);
                await picture(page, 'L', `${LANDING.toLowerCase()}-${name}-keys`);
            }
            facts.overflowAfterTurn = await overflow(page);
            facts.errors = [...new Set(errors)].slice(0, 8);
            facts.bad = [...new Set(bad)].slice(0, 12);
        }
    });
}

// Demo Personalize with the Lab on (guest, no key): the turnable watch with the chosen parts and
// engraving, the parts, engraving and prices, and what the Lab's Personalize step says.
if (['L421', 'L393'].includes(LANDING)) for (const [key, base, move, tag] of [['seller-link', origin, go, 'l421'], ['demo-seller-link', DEMO, demoGo, 'd421']]) await journey('L', key, async (page, all) => {
    const facts = all[key] = {};
    const errors = [], bad = [];
    page.on('pageerror', (error) => errors.push(clip(String(error.message || error), 160)));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(clip(message.text(), 160)); });
    page.on('response', (response) => { const url = response.url(); if (response.status() >= 400 && url.startsWith(base)) bad.push(`${response.status()} ${url.replace(base, '').split('?')[0].slice(0, 90)}`); });
    await move(page, `/${language}/watches`);
    const href = await page.locator('.discovery-listing a[href*="/watches/"]').first().getAttribute('href').catch(() => null);
    facts.watch = href ? (href.startsWith('http') ? new URL(href).pathname : href) : null;
    facts.watchStatus = await move(page, facts.watch || `/${language}/watches`);
    await page.waitForTimeout(3000);
    const links = () => page.evaluate(() => [...document.querySelectorAll('a[href*="/sellers/"]')].filter((n) => n.getBoundingClientRect().height > 0)
        .map((n) => ({text: n.innerText.replace(/\s+/g, ' ').trim(), label: n.getAttribute('aria-label'), href: n.getAttribute('href')})).slice(0, 8));
    facts.watchLinks = await links();
    const seller = page.locator('a[href*="/sellers/"]').filter({hasText: /View seller|عرض البائع|See this seller|عرض صفحة البائع/}).first();
    facts.found = await seller.count();
    await seller.scrollIntoViewIfNeeded().catch(() => {});
    await picture(page, 'L', `${tag}-watch`);
    await seller.click({timeout: 8000}).catch((error) => { facts.click = clip(error.message, 160); });
    await page.waitForURL(/\/sellers\//, {timeout: 15000}).catch(() => {});
    await page.waitForTimeout(5000);
    const where = () => page.url().replace(base, '');
    const kept = () => page.evaluate(() => { try { return Object.keys(sessionStorage).filter((k) => k.startsWith('bt:profile-read')); } catch { return ['no-storage']; } });
    facts.afterClick = where();
    facts.keptAfterClick = await kept();
    facts.h1 = await page.evaluate(() => document.querySelector('h1')?.innerText || null);
    facts.sellerOverflow = await overflow(page);
    await picture(page, 'L', `${tag}-seller`);
    const bare = facts.afterClick.split('?')[0].split('#')[0];
    await page.reload({waitUntil: 'domcontentloaded'}).catch(() => {});
    await page.waitForTimeout(5000);
    facts.afterReload = where();
    facts.h1Reload = await page.evaluate(() => document.querySelector('h1')?.innerText || null);
    facts.oldStatus = await move(page, `${bare}?profile_read=old-reference-1`);
    await page.waitForTimeout(5000);
    facts.afterOld = where();
    facts.h1Old = await page.evaluate(() => document.querySelector('h1')?.innerText || null);
    await picture(page, 'L', `${tag}-seller-old`);
    facts.errors = [...new Set(errors)].slice(0, 8);
    facts.bad = [...new Set(bad)].slice(0, 12);
});
if (['L447', 'D447'].includes(LANDING)) for (const id of (LANDING === 'D447' ? ['5c3ae5cd-b77e-47e1-bda7-0591203857aa'] : ['26ffaab6-0689-4517-b38c-302790994def', 'e87347a1-1c58-4524-8899-0c279f54c308'])) await journey('L', `back-${id.slice(0, 4)}`, async (page, all) => {
    const origin = BASE, go = BASE === DEMO ? demoGo : liveGo;
    const facts = all[`back-${id.slice(0, 4)}`] = {};
    const errors = [];
    page.on('pageerror', (error) => errors.push(clip(String(error.message || error), 160)));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(clip(message.text(), 160)); });
    facts.status = await go(page, `/${language}/buyer/auctions/${id}`);
    await page.waitForTimeout(3000);
    facts.header = await page.evaluate(() => {
        const seen = (n) => { const b = n.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
        const box = (n) => { const b = n.getBoundingClientRect(); return `${Math.round(b.x)},${Math.round(b.y)} ${Math.round(b.width)}x${Math.round(b.height)}`; };
        const h1 = document.querySelector('main h1');
        const backs = [...document.querySelectorAll('main a, main button')].filter(seen).filter((n) => /back|العودة|رجوع|buying|مشترياتي/i.test(`${n.innerText} ${n.getAttribute('aria-label') || ''}`))
            .map((n) => ({tag: n.tagName, text: n.innerText.replace(/\s+/g, ' ').trim(), label: n.getAttribute('aria-label'), href: n.getAttribute('href'), box: box(n)}));
        return {h1: h1?.innerText || null, h1Box: h1 ? box(h1) : null, backs: backs.slice(0, 6), start: (document.querySelector('main')?.innerText || '').replace(/\s+/g, ' ').slice(0, 260)};
    });
    const back = page.locator('main a, main button').filter({hasText: /My buying|مشترياتي|Back|العودة/}).first();
    facts.found = await back.count();
    if (!facts.found) { const byLabel = page.getByRole('link', {name: /Back to my buying|العودة إلى مشترياتي/}).first(); facts.foundByLabel = await byLabel.count(); }
    const target = facts.found ? back : page.getByRole('link', {name: /Back to my buying|العودة إلى مشترياتي/}).first();
    await target.click({timeout: 6000}).catch((error) => { facts.click = clip(error.message, 140); });
    await page.waitForTimeout(4000);
    facts.after = page.url().replace(origin, '');
    facts.afterH1 = await page.evaluate(() => document.querySelector('main h1')?.innerText || null);
    facts.overflow = await overflow(page);
    await picture(page, 'L', `${LANDING.toLowerCase()}-back-${id.slice(0, 4)}-after`);
    facts.errors = [...new Set(errors)].slice(0, 8);
});
if (!['L504', 'D504'].includes(LANDING) && is('L502')) await journey('L', 'offline-on-watch', async (page, all, context) => {
    const origin = BASE;
    const facts = all['offline-on-watch'] = {};
    const errors = [], log = [], t0 = Date.now();
    const at = () => Math.round((Date.now() - t0) / 100) / 10;
    page.on('pageerror', (error) => errors.push(clip(String(error.message || error), 200)));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(clip(message.text(), 200)); });
    const short = (u) => u.replace(origin, '').split('?')[0].slice(0, 90);
    page.on('response', (r) => { if (['fetch', 'xhr', 'document'].includes(r.request().resourceType())) log.push(`${at()}s ${r.status()} ${r.request().resourceType()} ${short(r.url())}`); });
    page.on('requestfailed', (r) => { if (['fetch', 'xhr', 'document'].includes(r.resourceType())) log.push(`${at()}s FAIL ${r.failure()?.errorText || ''} ${short(r.url())}`); });
    const look = () => page.evaluate(() => {
        const t = document.body.innerText;
        return {url: location.pathname, h1: document.querySelector('h1')?.innerText || null, price: /USD|دولار/.test(document.querySelector('main')?.innerText || ''),
            waits: (t.match(/[^\n]*(when the connection returns|عند عودة الاتصال)[^\n]*/g) || []).map((x) => x.trim().slice(0, 100)).slice(0, 8),
            otherWait: (t.match(/[^\n]*(offline|no connection|غير متصل|loading|جارٍ التحميل|try again|حاول)[^\n]*/gi) || []).map((x) => x.trim().slice(0, 100)).slice(0, 4),
            busy: [...document.querySelectorAll('[aria-busy=true], [class*=skeleton]')].filter((n) => n.getBoundingClientRect().width > 0).length,
            crash: /application error|something went wrong|client-side exception|حدث خطأ/i.test(t), len: t.length, online: navigator.onLine,
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth};
    }).catch((e) => ({fail: String(e).slice(0, 80)}));
    facts.status = (await page.goto(`${origin}/${language}/watches/${ONEWATCH}`, {waitUntil: 'load', timeout: 30000}).catch(() => null))?.status();
    await page.waitForTimeout(4000);
    facts.loaded = await look(); await picture(page, 'L', 'l502-ow-1-loaded');
    await context.setOffline(true); log.push(`${at()}s -- offline`);
    await page.waitForTimeout(3000);
    facts.offline3s = await look(); await picture(page, 'L', 'l502-ow-2-offline');
    await page.waitForTimeout(20000);
    facts.offline23s = await look(); await picture(page, 'L', 'l502-ow-3-offline-23s');
    await page.mouse.wheel(0, 1600); await page.waitForTimeout(1000);
    facts.offlineLower = await look(); await picture(page, 'L', 'l502-ow-4-offline-lower');
    await page.mouse.wheel(0, -3000);
    await context.setOffline(false); log.push(`${at()}s -- online`);
    await page.waitForTimeout(3000);
    facts.back3s = await look(); await picture(page, 'L', 'l502-ow-5-back-3s');
    await page.waitForTimeout(12000);
    facts.back15s = await look(); await picture(page, 'L', 'l502-ow-6-back-15s');
    await page.mouse.wheel(0, 1600); await page.waitForTimeout(1000);
    facts.backLower = await look(); await picture(page, 'L', 'l502-ow-7-back-lower');
    facts.log = log.slice(0, 80);
    facts.errors = [...new Set(errors)].slice(0, 8);
});
if (is('L502')) await journey('L', 'offline-held', async (page, all, context) => {
    const origin = BASE;
    const facts = all['offline-held'] = {};
    const errors = [];
    page.on('pageerror', (error) => errors.push(clip(String(error.message || error), 200)));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(clip(message.text(), 200)); });
    facts.status = (await page.goto(`${origin}/${language}/watches`, {waitUntil: 'load', timeout: 30000}).catch(() => null))?.status();
    facts.worker = await page.evaluate(async () => { if (!navigator.serviceWorker) return 'none'; await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(r, 8000))]); return navigator.serviceWorker.controller ? 'controlling' : 'ready-not-controlling'; }).catch((e) => String(e).slice(0, 60));
    await page.waitForTimeout(3000);
    const link = page.locator('.discovery-grid:not([role="status"]) .discovery-listing a[href*="/watches/"]').first();
    facts.href = await link.getAttribute('href').catch(() => null);
    await link.hover().catch(() => {});
    await page.waitForTimeout(4000);
    const look = () => page.evaluate(() => {
        const t = document.body.innerText;
        return {url: location.pathname, h1: document.querySelector('h1')?.innerText || null, cards: document.querySelectorAll('.discovery-grid:not([role="status"]) .discovery-listing').length,
            waits: (t.match(/[^\n]*(when the connection returns|عند عودة الاتصال)[^\n]*/g) || []).map((x) => x.trim().slice(0, 100)).slice(0, 8),
            otherWait: (t.match(/[^\n]*(offline|no connection|غير متصل|loading|جارٍ التحميل)[^\n]*/gi) || []).map((x) => x.trim().slice(0, 100)).slice(0, 4),
            busy: [...document.querySelectorAll('[aria-busy=true], [class*=skeleton]')].filter((n) => n.getBoundingClientRect().width > 0).length,
            crash: /application error|something went wrong|client-side exception|حدث خطأ/i.test(t), len: t.length,
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, online: navigator.onLine,
            photo: [...document.querySelectorAll('main img')].filter((i) => i.getBoundingClientRect().width > 120).map((i) => i.complete && i.naturalWidth > 0 ? 'shown' : 'empty').slice(0, 3),
            photoGone: /Photograph temporarily unavailable|الصورة غير متاحة مؤقتاً/.test(t)};
    });
    facts.before = await look();
    await context.setOffline(true);
    await page.waitForTimeout(5000);
    facts.listOffline = await look();
    await picture(page, 'L', 'l502-list-offline');
    await page.mouse.wheel(0, 900); await page.waitForTimeout(1500);
    facts.listOfflineScrolled = await look();
    await page.mouse.wheel(0, -900); await page.waitForTimeout(500);
    await link.click({timeout: 4000}).catch((e) => { facts.clickFail = clip(e.message, 100); });
    await page.waitForTimeout(5000);
    facts.watchOffline = await look();
    await picture(page, 'L', 'l502-watch-offline');
    await page.mouse.wheel(0, 1600); await page.waitForTimeout(1500);
    facts.watchOfflineLower = await look();
    await picture(page, 'L', 'l502-watch-offline-lower');
    await page.mouse.wheel(0, -3000); await page.waitForTimeout(500);
    await context.setOffline(false);
    facts.back = [];
    for (const [wait, tag] of [[1000, '1s'], [2000, '3s'], [5000, '8s'], [7000, '15s']]) {
        await page.waitForTimeout(wait);
        facts.back.push({at: tag, ...(await look())});
        await picture(page, 'L', `l502-watch-back-${tag}`);
    }
    facts.watchBack = facts.back.at(-1);
    await page.mouse.wheel(0, 1600); await page.waitForTimeout(1200);
    facts.watchBackLower = await look();
    await picture(page, 'L', 'l502-watch-back-lower');
    facts.errors = [...new Set(errors)].slice(0, 8);
});
if (!['L504', 'D504'].includes(LANDING) && is('L502') && size === 'desktop' && language === 'en') await journey('L', 'burst-watch', async (page, all, context) => {
    const facts = all['burst-watch'] = {};
    const target = `/en/watches/${ONEWATCH}`, go = BASE === DEMO ? demoGo : liveGo;
    const pages = await Promise.all([0, 1, 2, 3, 4, 5].map(() => context.newPage()));
    facts.tabs = await Promise.all(pages.map(async (p, i) => {
        const reads = [], bad = [];
        p.on('response', (r) => { const u = r.url(); if (u.includes(`/discovery/watches/${ONEWATCH.slice(0, 8)}`)) reads.push(`${r.status()} ${u.split('?')[0].split('/catalog/')[1] || u.slice(-60)}`); if (r.status() >= 400) bad.push(`${r.status()} ${u.split('?')[0].slice(-70)}`); });
        const s = await go(p, target).catch((e) => String(e).slice(0, 80));
        await p.waitForTimeout(5000);
        const seen = await p.evaluate(() => {
            const t = document.querySelector('main')?.innerText || '';
            return {h1: document.querySelector('h1')?.innerText || null, chars: t.trim().length, price: /USD|\$/.test(t),
                offline: /offline|no connection|connection|غير متصل|الاتصال/i.test(t), error: /went wrong|try again|unavailable|could not|حاول|تعذر|غير متاح/i.test(t),
                notice: [...document.querySelectorAll('[role=status], [role=alert], .notice, [class*=offline], [class*=error]')].map((n) => n.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 4),
                text: t.replace(/\s+/g, ' ').slice(0, 200)};
        }).catch((e) => ({fail: String(e).slice(0, 80)}));
        await p.screenshot({path: join(out, `shots/L-l502-burst-tab${i}.jpg`), type: 'jpeg', quality: 70}).catch(() => {});
        return {tab: i, s, reads, bad: bad.slice(0, 8), ...seen};
    }));
    await Promise.all(pages.map((p) => p.close().catch(() => {})));
});
if (['L482', 'L500'].some(is)) await journey('L', 'burst', async (page, all, context) => {
    const facts = all.burst = {};
    const go = BASE === DEMO ? demoGo : liveGo;
    facts.status = await go(page, `/${language}/watches`);
    await page.waitForTimeout(1500);
    facts.waves = [];
    for (const size of [8, 16, 24]) facts.waves.push(await page.evaluate(async ([url, n]) => {
        const t0 = performance.now();
        const got = await Promise.all(Array.from({length: n}, () => fetch(url, {cache: 'no-store', credentials: 'omit'}).then(async (r) => ({s: r.status, n: ((await r.json().catch(() => null))?.items || []).length, ms: Math.round(performance.now() - t0)})).catch((e) => ({s: 0, e: String(e).slice(0, 80)}))));
        const counts = got.reduce((m, g) => ({...m, [g.s]: (m[g.s] || 0) + 1}), {});
        return {n, counts, items: [...new Set(got.map((g) => g.n))], slowest: Math.max(...got.map((g) => g.ms || 0))};
    }, [SEARCH, size]));
    const pages = await Promise.all([0, 1, 2, 3, 4, 5].map(() => context.newPage()));
    facts.pages = await Promise.all(pages.map(async (p) => {
        const bad = []; p.on('response', (r) => { if (r.status() >= 400) bad.push(`${r.status()} ${r.url().split('?')[0].slice(-60)}`); });
        const s = await go(p, `/${language}/watches`).catch((e) => String(e).slice(0, 80));
        await p.waitForTimeout(2500);
        const v = await p.evaluate(() => ({cards: document.querySelectorAll('.discovery-listing').length, h1: document.querySelector('h1')?.innerText || null, err: /application error|something went wrong|try again|حاول مجدداً/i.test(document.body.innerText)})).catch(() => null);
        return {s, ...v, bad: bad.slice(0, 6)};
    }));
    await pages[0].screenshot({path: join(out, `shots/L-${LANDING.toLowerCase()}-burst.jpg`), type: 'jpeg', quality: 80}).then(() => all.__shots?.push?.('shots/L-l482-burst.jpg')).catch(() => {});
    await Promise.all(pages.map((p) => p.close().catch(() => {})));
});
// Message 125: the captain's Customize walk on the demo, guest half (Dial prices, 3D watch, engraving, Lab steps 15 and 16 wording).
if (LANDING === 'D125' || CUSTOMIZE) await journey('L', 'customize-guest', async (page, all) => {
    const facts = all['customize-guest'] = {};
    const errors = [], bad = [];
    page.on('pageerror', (error) => errors.push(clip(String(error.message || error), 200)));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(clip(message.text(), 200)); });
    page.on('response', (response) => { if (response.status() >= 400) bad.push(`${response.status()} ${response.url().replace(DEMO, '').split('?')[0].slice(0, 90)}`); });
    facts.status = await demoGo(page, `/${language}/customize`);
    await page.waitForTimeout(2500);
    const tag = (name) => `d125-${name}`;
    const design = () => page.evaluate(() => {
        const h = [...document.querySelectorAll('h2,h3')].find((n) => /Your design|تصميمك/.test(n.innerText));
        const box = h ? (h.closest('section, article, aside') || h.parentElement.parentElement) : null;
        const text = box ? box.innerText.replace(/\s+/g, ' ').trim() : null;
        const main = (document.querySelector('main') || document.body).innerText.replace(/\s+/g, ' ');
        const label = [...document.querySelectorAll('main *')].find((n) => n.children.length === 0 && /^(Price change|فرق السعر)$/.test((n.textContent || '').trim()));
        const totals = label ? [label.parentElement.innerText.replace(/\s+/g, ' ').trim().slice(0, 80)] : [];
        const w3 = document.querySelector('.bt-watch3d');
        return {design: text ? text.slice(0, 900) : null, totals: totals.slice(0, 6),
            w3: w3 ? [...w3.attributes].map((a) => `${a.name}=${a.value}`.slice(0, 80)).filter((a) => a.startsWith('data-')) : null,
            w3label: document.querySelector('.bt-watch3d-view')?.getAttribute('aria-label') || null};
    });
    const options = () => page.evaluate(() => [...document.querySelectorAll('.bo-option')].filter((n) => n.getClientRects().length > 0)
        .map((n) => ({text: n.innerText.replace(/\s+/g, ' ').trim().slice(0, 90), selected: n.getAttribute('data-selected'), inputs: [...n.querySelectorAll('input')].map((i) => `${i.type}:${i.checked}`)})));
    // Hide the floating Lab panel while choosing, so it does not cover the options.
    const shut = page.locator('.lab-panel button[aria-label]').filter({visible: true}).first();
    facts.labClose = await shut.getAttribute('aria-label').catch(() => null);
    if (facts.labClose) await shut.click().catch(() => {});
    await page.waitForTimeout(700);
    facts.labOpenAfterClose = await page.locator('.lab-panel').first().isVisible().catch(() => false);
    const ask = page.locator('.bt-watch3d-turn button').first();
    if (await ask.isVisible().catch(() => false)) await ask.click().catch(() => {});
    facts.ready = await page.locator('.bt-watch3d[data-ready=true]').first().waitFor({timeout: 30000}).then(() => true, () => false);
    const view = page.locator('.bt-watch3d-view').first();
    const look = async () => { await view.scrollIntoViewIfNeeded().catch(() => {}); await page.waitForTimeout(1200); return view.screenshot({timeout: 8000}).catch(() => null); };
    facts.start = await design();
    await picture(page, 'L', tag('start'));
    const tabs = page.locator('.bo-categories [role=tab], .bo-categories button, .bo-categories [role=radio]').filter({visible: true});
    facts.tabs = await tabs.allInnerTexts().catch(() => []);
    const openTab = async (re, index) => {
        const named = tabs.filter({hasText: re});
        const tab = (await named.count()) ? named.first() : tabs.nth(index);
        await tab.click({timeout: 4000}).catch(() => {});
        await page.waitForTimeout(900);
    };
    const choose = async (n) => {
        const card = page.locator('.bo-option').filter({visible: true}).nth(n);
        const one = {option: clip(await card.innerText().catch(() => ''), 90)};
        await card.scrollIntoViewIfNeeded().catch(() => {});
        const radio = card.locator('input[type=radio], input[type=checkbox]').first();
        if (await radio.count()) await radio.check({force: true, timeout: 4000}).catch((e) => { one.checkFail = clip(e.message, 80); });
        if ((await card.getAttribute('data-selected').catch(() => null)) !== 'true') await card.click({timeout: 4000}).catch((e) => { one.clickFail = clip(e.message, 80); });
        await page.waitForTimeout(1500);
        one.selected = await card.getAttribute('data-selected').catch(() => null);
        return one;
    };
    let last = await look();
    // 1 and 2: each Dial option, the price and the 3D watch.
    await openTab(/Dial|الميناء|المينا|القرص/, 2);
    facts.dialOptions = await options();
    facts.dial = [];
    for (let i = 0; i < Math.min(5, facts.dialOptions.length); i++) {
        const one = await choose(i);
        Object.assign(one, await design());
        const now = await look();
        one.watchChanged = !!(last && now && !last.equals(now));
        last = now;
        await picture(page, 'L', tag(`dial-${i}`), {screen: true});
        facts.dial.push(one);
    }
    // 2: a Finishing change moves the 3D watch too.
    await openTab(/Finishing|التشطيب|اللمسة/, 3);
    const part = page.locator('main button, main [role=tab]').filter({visible: true}).filter({hasText: /^\s*(Finishing|التشطيب)\s*$/}).last();
    facts.finishPart = await part.count();
    if (facts.finishPart) { await part.click({timeout: 4000}).catch(() => {}); await page.waitForTimeout(900); }
    facts.finishOptions = await options();
    facts.finish = [];
    for (let i = 0; i < Math.min(3, facts.finishOptions.length); i++) {
        const one = await choose(i);
        Object.assign(one, await design());
        const now = await look();
        one.watchChanged = !!(last && now && !last.equals(now));
        last = now;
        await picture(page, 'L', tag(`finish-${i}`), {screen: true});
        facts.finish.push(one);
    }
    // 3: engraving, wherever it sits.
    facts.engraving = {};
    const findField = () => page.locator('main input[type=text], main textarea, .bo-engraving input, .bo-engraving textarea').filter({visible: true});
    if (!(await findField().count())) {
        const named = tabs.filter({hasText: /Engrav|نقش|حفر/});
        if (await named.count()) { await named.first().click().catch(() => {}); await page.waitForTimeout(900); }
    }
    if (!(await findField().count())) {
        const toggle = page.locator('main button, main [role=switch], main label').filter({hasText: /Engrav|نقش|حفر/}).first();
        if (await toggle.count()) { facts.engraving.toggle = clip(await toggle.innerText(), 60); await toggle.click().catch(() => {}); await page.waitForTimeout(900); }
    }
    if (!(await findField().count())) {
        const casePart = page.locator('main button, main [role=tab]').filter({visible: true}).filter({hasText: /^\s*(Case|العلبة)\s*$/}).last();
        if (await casePart.count()) { await casePart.click().catch(() => {}); await page.waitForTimeout(900); }
    }
    const field = findField().first();
    facts.engraving.found = await field.count() > 0;
    if (facts.engraving.found) {
        await field.scrollIntoViewIfNeeded().catch(() => {});
        facts.engraving.block = await field.evaluate((n) => { const box = n.closest('.bo-engraving, fieldset, section, div'); return box ? box.innerText.replace(/\s+/g, ' ').trim().slice(0, 500) : null; });
        facts.engraving.attrs = await field.evaluate((n) => [...n.attributes].map((a) => `${a.name}=${a.value}`.slice(0, 80)));
        facts.engraving.before = await design();
        const shotBefore = await look();
        await field.fill(language === 'ar' ? 'بيروت ٢٠٢٦' : 'BEIRUT 2026').catch((e) => { facts.engraving.fillFail = clip(e.message, 80); });
        await page.waitForTimeout(2000);
        facts.engraving.after = await design();
        facts.engraving.blockAfter = await field.evaluate((n) => { const box = n.closest('.bo-engraving, fieldset, section, div'); return box ? box.innerText.replace(/\s+/g, ' ').trim().slice(0, 500) : null; });
        await picture(page, 'L', tag('engraved'), {screen: true});
        const shotAfter = await look();
        facts.engraving.watchChanged = !!(shotBefore && shotAfter && !shotBefore.equals(shotAfter));
        // Turn the watch to its back to see the engraving.
        const back = page.locator('main button').filter({hasText: /back|الخلف|الظهر/i}).first();
        if (await back.count()) { facts.engraving.backButton = clip(await back.innerText(), 60); await back.click().catch(() => {}); await page.waitForTimeout(1500); }
        await view.focus().catch(() => {});
        for (const step of [12, 24, 36, 48]) {
            for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowLeft');
            await page.waitForTimeout(1500);
            await view.screenshot({path: join(out, `shots/L-d125-turn-${step}.jpg`), type: 'jpeg', quality: 85}).then(() => rows.L.shots.push(`shots/L-d125-turn-${step}.jpg`)).catch(() => {});
        }
        facts.engraving.backView = await design();
        await picture(page, 'L', tag('caseback'), {screen: true});
    }
    // 4: Lab steps 15 and 16, the wording only (the step buttons stay off without the kit link).
    const showHow = page.locator('button').filter({visible: true}).filter({hasText: /Show how to try it|اعرض خطوات التجربة|أظهر خطوات التجربة|خطوات التجربة/}).first();
    facts.showHow = await showHow.count() ? clip(await showHow.innerText(), 60) : null;
    if (facts.showHow) { await showHow.click().catch(() => {}); await page.waitForTimeout(900); }
    const launcher = page.locator('.lab-launcher').first();
    if (!(await page.locator('.lab-panel').first().isVisible().catch(() => false)) && await launcher.isVisible().catch(() => false)) { await launcher.click().catch(() => {}); await page.waitForTimeout(900); }
    facts.labMap = await page.evaluate(() => {
        const lab = document.querySelector('.lab-panel');
        const ctl = lab ? [...lab.querySelectorAll('button, a, [role], [tabindex], input, select')].map((x) => `${x.tagName.toLowerCase()} ${x.className || ''} ${x.getAttribute('role') || ''} ${x.getAttribute('aria-label') || ''} | ${(x.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40)}`).slice(0, 60) : null;
        const store = Object.keys(localStorage).concat(Object.keys(sessionStorage).map((k) => `session:${k}`)).map((k) => { const v = k.startsWith('session:') ? sessionStorage.getItem(k.slice(8)) : localStorage.getItem(k); return `${k}=${String(v).slice(0, 160)}`; });
        return {ctl, store, html: lab ? lab.outerHTML.replace(/<li class="lab-step" data-state="later">.*?<\/li>/g, '').slice(0, 2500) : null};
    }).catch((e) => ({err: String(e).slice(0, 120)}));
    facts.labSeed = [];
    for (const n of [15, 16]) for (const form of ['number', 'string']) {
        const done = Array.from({length: n - 1}, (_, i) => form === 'number' ? i + 1 : String(i + 1));
        await page.evaluate((d) => localStorage.setItem('bt-lab-progress', JSON.stringify({done: d, hidden: false, order: null})), done);
        await page.reload({waitUntil: 'networkidle'}).catch(() => {});
        await page.waitForTimeout(1500);
        const got = await page.evaluate(() => { const lab = document.querySelector('.lab-panel'); const c = lab?.querySelector('.lab-step[aria-current=step]'); return {count: lab?.querySelector('.lab-count')?.textContent || null, current: c ? c.innerText.replace(/\s+/g, ' ').trim().slice(0, 500) : null, seat: c?.querySelector('.lab-seat')?.textContent || null, store: localStorage.getItem('bt-lab-progress')}; }).catch((e) => ({err: String(e).slice(0, 120)}));
        facts.labSeed.push({n, form, ...got});
        if (got.current && got.current.trim().startsWith(String(n))) { await picture(page, 'L', tag(`lab-seed-${n}`), {screen: true}); break; }
    }
    await page.evaluate(() => localStorage.removeItem('bt-lab-progress')).catch(() => {});
    facts.lab = [];
    for (const n of [15, 16]) {
        const step = page.locator('.lab-panel li').filter({hasText: new RegExp(`^\\s*(${n}|${'٠١٢٣٤٥٦٧٨٩'[Math.floor(n / 10)]}${'٠١٢٣٤٥٦٧٨٩'[n % 10]})`)}).last();
        const one = {n, found: await step.count() > 0};
        if (one.found) {
            const digits = '٠١٢٣٤٥٦٧٨٩';
            const bubble = page.locator('.lab-panel').locator('button, [role=button], [role=tab]').filter({visible: true}).filter({hasText: new RegExp(`^\\s*(${n}|${digits[Math.floor(n / 10)]}${digits[n % 10]})\\s*$`)}).first();
            if (await bubble.count()) await bubble.click({timeout: 4000}).catch((e) => { one.clickFail = clip(e.message, 80); });
            else await step.click({timeout: 4000}).catch((e) => { one.clickFail = clip(e.message, 80); });
            await page.waitForTimeout(1200);
            one.dom = await page.evaluate((n) => {
                const lab = document.querySelector('.lab-panel'); if (!lab) return null;
                const ar = '٠١٢٣٤٥٦٧٨٩'; const want = [String(n), ar[Math.floor(n / 10)] + ar[n % 10]];
                const li = [...lab.querySelectorAll('li')].filter((x) => want.some((w) => (x.textContent || '').trim().startsWith(w))).pop();
                const bub = [...lab.querySelectorAll('button, [role=button], [role=tab]')].find((x) => want.includes((x.textContent || '').trim()));
                const out = {li: li ? li.outerHTML.slice(0, 600) : null, bub: bub ? bub.outerHTML.slice(0, 300) : null};
                const target = bub || li?.querySelector('button, [role=button], summary, a') || li;
                if (target) { target.scrollIntoView({block: 'center'}); target.click(); out.clicked = target.tagName; }
                return out;
            }, n).catch((e) => ({err: String(e).slice(0, 120)}));
            await page.waitForTimeout(1200);
            one.current = await page.evaluate(() => { const lab = document.querySelector('.lab-panel'); const c = lab?.querySelector('.lab-step[data-state=current], [aria-current=step], [aria-current=true]'); return {head: lab?.innerText.replace(/\s+/g, ' ').slice(0, 60), current: c ? c.innerText.replace(/\s+/g, ' ').trim().slice(0, 500) : null}; });
            one.text = clip(await step.innerText().catch(() => ''), 500);
            one.panel = clip(await page.locator('.lab-panel').first().innerText().catch(() => ''), 700);
            one.buttons = await step.locator('button, a').evaluateAll((nodes) => nodes.map((x) => `${x.tagName.toLowerCase()} ${x.disabled ? 'disabled ' : ''}${x.getAttribute('aria-disabled') === 'true' ? 'aria-disabled ' : ''}| ${(x.innerText || x.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 80)}`)).catch(() => []);
            await picture(page, 'L', tag(`lab-${n}`), {screen: true});
        }
        facts.lab.push(one);
    }
    facts.overflow = await overflow(page);
    facts.errors = [...new Set(errors)].slice(0, 8);
    facts.bad = [...new Set(bad)].slice(0, 12);
});

if (LANDING === 'D410') await journey('L', 'all-bids', async (page, all) => {
    const facts = all['all-bids'] = {};
    const errors = [];
    page.on('pageerror', (error) => errors.push(clip(String(error.message || error), 160)));
    facts.status = await demoGo(page, `/${language}/watches/5c3ae5cd-b77e-47e1-bda7-0591203857aa`);
    await page.waitForTimeout(3000);
    const rows = () => page.evaluate(() => {
        const head = [...document.querySelectorAll('main h2, main h3')].find((n) => /Bid history|سجل المزايدات/.test(n.innerText));
        const box = head?.closest('section, article, div');
        const text = (box?.innerText || '').replace(/\s+/g, ' ');
        return {head: head?.innerText || null, bidders: (text.match(/Bidder [0-9a-f]{8}|مزايد [0-9a-f]{8}/g) || []).length, text: text.slice(0, 400)};
    });
    facts.before = await rows();
    const button = page.locator('main button, main a').filter({hasText: /Show all bids|عرض كل المزايدات|عرض جميع المزايدات|اعرض كل المزايدات|اعرض جميع المزايدات/}).first();
    facts.found = await button.count();
    if (facts.found) {
        facts.label = clip((await button.innerText()).trim(), 60);
        facts.box = await button.evaluate((n) => { const r = n.getBoundingClientRect(); return `${Math.round(r.width)}x${Math.round(r.height)}`; });
        await button.scrollIntoViewIfNeeded().catch(() => {});
        await picture(page, 'L', `d410-before`);
        await button.click({timeout: 6000}).catch((e) => { facts.click = clip(e.message, 120); });
        await page.waitForTimeout(1500);
        facts.dialog = await page.evaluate(() => { const d = [...document.querySelectorAll('dialog[open], [role=dialog]')].find((n) => n.getBoundingClientRect().width > 0); if (!d) return null; const r = d.getBoundingClientRect(); const t = d.innerText.replace(/\s+/g, ' '); return {box: `${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}`, title: (d.querySelector('h1, h2, h3')?.innerText || '').trim(), bidders: (t.match(/Bidder [0-9a-f]{8}|مزايد [0-9a-f]{8}/g) || []).length, text: t.slice(0, 500), scrolls: d.scrollHeight > d.clientHeight || [...d.querySelectorAll('*')].some((n) => n.scrollHeight > n.clientHeight + 2 && /(auto|scroll)/.test(getComputedStyle(n).overflowY))}; });
        facts.after = await rows();
        facts.url = page.url().replace(DEMO, '');
        facts.overflow = await overflow(page);
        await picture(page, 'L', `d410-open`);
        if (facts.dialog) { await page.keyboard.press('Escape'); await page.waitForTimeout(600); facts.closed = await page.evaluate(() => [...document.querySelectorAll('dialog[open], [role=dialog]')].filter((n) => n.getBoundingClientRect().width > 0).length === 0); }
    } else await picture(page, 'L', `d410-none`);
    facts.errors = [...new Set(errors)].slice(0, 8);
});
if (['D098'].includes(LANDING) || RELOOK) await journey('L', 'demo-personalize', async (page, all) => {
    const facts = all['demo-personalize'] = {};
    const errors = [], bad = [];
    page.on('pageerror', (error) => errors.push(clip(String(error.message || error), 200)));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(clip(message.text(), 200)); });
    page.on('response', (response) => { if (response.status() >= 400) bad.push(`${response.status()} ${response.url().replace(DEMO, '').split('?')[0].slice(0, 90)}`); });
    facts.status = await demoGo(page, `/${language}/customize`);
    await page.waitForTimeout(2500);
    facts.final = page.url().replace(DEMO, '');
    const state = () => page.evaluate(() => {
        const seen = (n) => n && n.getClientRects().length > 0;
        const main = document.querySelector('main') || document.body;
        const body = main.innerText;
        const tabs = [...document.querySelectorAll('.bo-categories [role=tab], .bo-categories button, .bo-categories [role=radio]')].filter(seen);
        const binding = document.querySelector('.bo-binding');
        const choices = binding ? [...binding.querySelectorAll('button,[role=radio],input[type=radio],label')].filter(seen).map((n) => ({label: (n.innerText || n.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim(), on: n.getAttribute('aria-checked') === 'true' || n.getAttribute('aria-pressed') === 'true' || n.checked === true})).filter((c) => c.label) : [];
        const engrave = [...document.querySelectorAll('input,textarea')].filter(seen).filter((n) => /engrav|نقش|حفر/i.test(`${n.getAttribute('aria-label') || ''} ${n.placeholder || ''} ${n.name || ''} ${n.id ? (document.querySelector(`label[for="${n.id}"]`)?.innerText || '') : ''}`));
        const w3 = document.querySelector('.bt-watch3d');
        const lab = document.querySelector('.lab-panel');
        return {h1: document.querySelector('h1')?.innerText || null, tabs: tabs.map((n) => n.innerText.replace(/\s+/g, ' ').trim()), choices: choices.slice(0, 16), choiceCount: choices.length,
            engraveFields: engrave.length, engraveValue: engrave[0]?.value ?? null, engraveWord: /engrav|نقش|حفر/i.test(body),
            prices: (body.match(/(USD|\$)\s?[0-9\u0660-\u0669][0-9\u0660-\u0669.,\u066B\u066C]*|[0-9\u0660-\u0669][0-9\u0660-\u0669.,\u066B\u066C]*\s?(USD|\$|دولار)/g) || []).slice(0, 10),
            watch3d: w3 ? {ready: w3.getAttribute('data-ready'), attrs: [...w3.attributes].map((a) => `${a.name}=${a.value}`.slice(0, 60)).filter((a) => a.startsWith('data-')), label: w3.querySelector('.bt-watch3d-view')?.getAttribute('aria-label') || null, canvas: !!w3.querySelector('canvas')} : null,
            notices: [...main.querySelectorAll('[role=status], [role=alert], .bo-note')].filter(seen).map((n) => n.innerText.replace(/\s+/g, ' ').trim().slice(0, 160)).filter(Boolean).slice(0, 5),
            lab: {launcher: !!document.querySelector('.lab-launcher'), panel: seen(lab), panelText: lab ? lab.innerText.replace(/\s+/g, ' ').slice(0, 600) : null},
            start: body.replace(/\s+/g, ' ').slice(0, 500), overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth};
    });
    facts.first = await state();
    await picture(page, 'L', 'd098-customize-first');
    // Open the 3D watch first, then tick one option in each tab and see the design, the price and the 3D watch follow.
    const ask0 = page.locator('.bt-watch3d-turn button').first();
    if (await ask0.isVisible().catch(() => false)) { await ask0.click().catch(() => {}); }
    await page.locator('.bt-watch3d[data-ready=true]').first().waitFor({timeout: 30000}).catch(() => {});
    const view0 = page.locator('.bt-watch3d-view').first();
    const look3d = async () => { await view0.scrollIntoViewIfNeeded().catch(() => {}); await page.waitForTimeout(800); return view0.screenshot({timeout: 8000}).catch(() => null); };
    const designText = () => page.evaluate(() => { const h = [...document.querySelectorAll('h2,h3')].find((n) => /Your design|تصميمك/.test(n.innerText)); const card = h?.parentElement; return card ? card.innerText.replace(/\s+/g, ' ').trim().slice(0, 400) : null; });
    const picked = [];
    let last = await look3d();
    const tabs = page.locator('.bo-categories [role=tab], .bo-categories button, .bo-categories [role=radio]');
    for (let i = 0; i < Math.min(6, await tabs.count()); i++) {
        const tab = clip(await tabs.nth(i).innerText().catch(() => ''), 30);
        await tabs.nth(i).click({timeout: 4000}).catch(() => {});
        await page.waitForTimeout(700);
        const input = page.locator('.bo-option:not([data-selected=true])').filter({visible: true}).first();
        const one = {tab};
        if (await input.count()) {
            const card = await input.elementHandle();
            one.option = clip(await card.evaluate((n) => n.innerText), 80);
            await input.locator('.bo-option-title').first().click({timeout: 4000}).catch((e) => { one.fail = clip(e.message, 80); });
            await page.waitForTimeout(1500);
            one.ticked = await card.evaluate((n) => n.getAttribute('data-selected')).catch(() => null);
            one.prices = await page.evaluate(() => { const h = [...document.querySelectorAll('h2,h3')].find((n) => /Your design|تصميمك/.test(n.innerText)); return h ? (h.parentElement.innerText.match(/[0-9\u0660-\u0669][0-9\u0660-\u0669.,\u066B\u066C]*\s?USD/g) || []) : []; });
            one.design = await designText();
            const now = await look3d();
            one.watchChanged = !!(last && now && !last.equals(now));
            last = now;
        } else one.option = null;
        picked.push(one);
    }
    facts.picked = picked;
    await picture(page, 'L', 'd098-customize-chosen');
    facts.textFields = await page.locator('main input[type=text], main textarea').count();
    facts.engravingBlock = await page.locator('.bo-engraving').count();
    facts.engraveWordAnywhere = await page.evaluate(() => /engrav|نقش|حفر/i.test(document.body.innerText));
    facts.chosen = await state();
    // The 3D watch: ask for it if it waits behind a button, then turn it by drag and keys.
    const ask = page.locator('.bt-watch3d-turn button').first();
    facts.askShown = await ask.isVisible().catch(() => false);
    if (facts.askShown) { await ask.scrollIntoViewIfNeeded().catch(() => {}); await ask.click().catch(() => {}); }
    const view = page.locator('.bt-watch3d-view').first();
    facts.ready = await page.locator('.bt-watch3d[data-ready=true]').first().waitFor({timeout: 30000}).then(() => true, () => false);
    await view.scrollIntoViewIfNeeded().catch(() => {});
    await page.waitForTimeout(1500);
    const shot = () => view.screenshot({timeout: 8000}).catch(() => null);
    const before = await shot();
    await picture(page, 'L', 'd098-customize-before', {screen: true});
    const box = await view.boundingBox().catch(() => null);
    if (box) {
        const x = box.x + box.width / 2, y = box.y + box.height / 2;
        await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + Math.min(160, box.width / 3), y, {steps: 12}); await page.mouse.up();
        await page.waitForTimeout(1500);
        const after = await shot();
        facts.turnedByDrag = !!(before && after && !before.equals(after));
        await picture(page, 'L', 'd098-customize-turned', {screen: true});
        await view.focus().catch(() => {});
        for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowLeft');
        await page.waitForTimeout(1200);
        const keyed = await shot();
        facts.turnedByKeys = !!(after && keyed && !after.equals(keyed));
    }
    facts.after3d = await state();
    // The Lab's Personalize step.
    if (!facts.after3d.lab.panel && facts.after3d.lab.launcher) { await page.locator('.lab-launcher').first().click().catch(() => {}); await page.waitForTimeout(900); }
    facts.labCandidates = await page.evaluate(() => [...document.querySelectorAll('.lab-panel button, .lab-panel a, .lab-panel [role=button], .lab-panel [role=tab], .lab-panel li')].filter((n) => /(^|\s)15(\s|$)|Personalize a watch|خصّص ساعة/.test(n.innerText.replace(/\s+/g, ' ')))
        .map((n) => `${n.tagName.toLowerCase()} ${[...n.attributes].map((a) => `${a.name}=${a.value}`.slice(0, 40)).join(' ')} | ${n.innerText.replace(/\s+/g, ' ').trim().slice(0, 40)}`).slice(0, 6));
    const step = page.locator('.lab-panel').locator('button, [role=button], [role=tab], a').filter({hasText: /^\s*15\b|Personalize a watch|خصّص ساعة/}).last();
    facts.labStepFound = await step.count() > 0;
    if (facts.labStepFound) { await step.click({timeout: 4000}).catch((e) => { facts.labClickFail = clip(e.message, 100); }); await page.waitForTimeout(1200); }
    facts.labStep = await page.evaluate(() => { const lab = document.querySelector('.lab-panel'); const current = lab?.querySelector('[aria-current], [aria-expanded=true], .is-current, [data-current]'); return {current: current ? current.innerText.replace(/\s+/g, ' ').trim().slice(0, 500) : null, panel: lab ? lab.innerText.replace(/\s+/g, ' ').slice(0, 1200) : null}; });
    facts.labUrl = page.url().replace(DEMO, '');
    await picture(page, 'L', 'd098-customize-lab', {screen: true});
    await picture(page, 'L', 'd098-customize-full');
    facts.errors = [...new Set(errors)].slice(0, 8);
    facts.bad = [...new Set(bad)].slice(0, 12);
});

// Pull 426: dropping and restoring the connection on watches and help.
if (['L426', 'L442', 'D473', 'L484'].some(is)) for (const [name, path] of [['watches', '/watches'], ['help', '/help']]) await journey('L', `reconnect-${name}`, async (page, all, context) => {
    const origin = BASE;
    const facts = all[`reconnect-${name}`] = {};
    const errors = [], fails = [];
    page.on('pageerror', (error) => errors.push(clip(String(error.message || error), 200)));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(clip(message.text(), 200)); });
    page.on('requestfailed', (request) => fails.push(`${request.url().replace(origin, '').split('?')[0].slice(0, 80)} ${request.failure()?.errorText || ''}`));
    facts.status = (await page.goto(`${origin}/${language}${path}`, {waitUntil: 'load', timeout: 30000}).catch(() => null))?.status();
    await page.waitForTimeout(2500);
    const look = () => page.evaluate(() => {
        const seen = (node) => { const box = node.getBoundingClientRect(); return box.width > 0 && box.height > 0; };
        const notes = [...document.querySelectorAll('[role=status], [role=alert], [aria-live], [data-sonner-toast], .bt-offline, [data-offline]')].filter(seen)
            .map((node) => { const box = node.getBoundingClientRect(); return `${(node.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 120)} @${Math.round(box.x)},${Math.round(box.y)} ${Math.round(box.width)}x${Math.round(box.height)}`; })
            .filter((line) => !line.startsWith(' @'));
        return {len: document.body.innerText.length, h1: document.querySelector('h1')?.innerText || null, cards: document.querySelectorAll('.discovery-listing').length,
            crash: /application error|something went wrong|client-side exception|حدث خطأ/i.test(document.body.innerText), notes: notes.slice(0, 6),
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, online: navigator.onLine,
            waitLines: (document.querySelector('main')?.innerText.match(/[^\n]*(connection|offline|reconnect|back online|loading|الاتصال|غير متصل|تحميل|جارٍ)[^\n]*/gi) || []).map((x) => x.trim().slice(0, 120)).slice(0, 8),
            busy: [...document.querySelectorAll('[aria-busy=true], .skeleton, [class*=skeleton], [class*=spinner]')].filter(seen).length};
    });
    facts.before = await look();
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('offline'))).catch(() => {});
    await page.waitForTimeout(5000);
    facts.offline = await look();
    await picture(page, 'L', `${LANDING.toLowerCase()}-${name}-offline`);
    const more = page.getByRole('link', {name: /^(Help|المساعدة|Watches|الساعات)$/}).first();
    if (await more.count()) { await more.click({timeout: 3000}).catch((error) => { facts.offlineClick = clip(error.message, 120); }); await page.waitForTimeout(3000); facts.offlineNav = {url: page.url().replace(origin, ''), ...(await look())}; }
    await picture(page, 'L', `${LANDING.toLowerCase()}-${name}-offline-nav`);
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online'))).catch(() => {});
    facts.after = [];
    for (const wait of [2000, 3000, 5000, 8000]) { await page.waitForTimeout(wait); const seen = await look(); facts.after.push({url: page.url().replace(origin, ''), h1: seen.h1, len: seen.len, cards: seen.cards, notes: seen.notes, crash: seen.crash}); }
    facts.restored = {url: page.url().replace(origin, ''), ...(await look())};
    await picture(page, 'L', `${LANDING.toLowerCase()}-${name}-restored`);
    facts.reload = (await page.reload({waitUntil: 'load'}).catch(() => null))?.status();
    await page.waitForTimeout(2000);
    facts.afterReload = await look();
    facts.errors = [...new Set(errors)].slice(0, 8);
    facts.fails = [...new Set(fails)].slice(0, 8);
});

// The Lab (pull 399) must answer nowhere on live: no route of its own and nothing that names it.
if (LANDING === 'L399' || RELOOK) await journey('L', 'lab-routes', async (page, all) => {
    const facts = all['lab-routes'] = {};
    for (const path of ['/lab', `/${language}/lab`, `/${language}/demo-lab`, '/api/lab', '/api/web/v1/lab', `/${language}/sample-tabs`]) {
        const response = await page.request.get(origin + path, {maxRedirects: 0, failOnStatusCode: false}).catch(() => null);
        const body = response ? await response.text().catch(() => '') : '';
        facts[path] = response ? `${response.status()}${body.includes('lab-launcher') ? ' names-lab' : ''}` : 'no answer';
    }
});

// The Lab on the demo as a guest without the professor link (the kit key is never used here).
if (LANDING === 'L399' || RELOOK) await journey('L', 'demo-lab', async (page, all) => {
    const facts = all['demo-lab'] = {};
    const errors = [];
    page.on('pageerror', (error) => errors.push(clip(String(error.message || error), 160)));
    for (const [name, path] of [['kit', `/${language}/sample-tabs`], ['watches', `/${language}/watches`]]) {
        const one = facts[name] = {};
        one.status = await demoGo(page, path);
        await page.waitForTimeout(3000);
        one.hashEmpty = new URL(page.url()).hash === '';
        const look = () => page.evaluate(() => {
            const seen = (node) => { const box = node.getBoundingClientRect(); return box.width > 0 && box.height > 0; };
            const all = (selector) => [...document.querySelectorAll(selector)].filter(seen);
            const launcher = all('.lab-launcher')[0];
            const box = launcher?.getBoundingClientRect();
            return {launcher: all('.lab-launcher').length, launcherAt: box ? `${Math.round(box.x + box.width / 2)}/${innerWidth} y${Math.round(box.y)}/${innerHeight}` : null,
                launcherLabel: launcher?.getAttribute('aria-label') || null, bar: all('.lab-bar').length, panel: all('.lab-panel').length,
                notes: all('.lab-note').map((node) => node.innerText.trim()).slice(0, 4),
                panelText: (all('.lab-panel')[0]?.innerText || '').replace(/\s+/g, ' ').slice(0, 300),
                barText: (all('.lab-bar')[0]?.innerText || '').replace(/\s+/g, ' ').slice(0, 300),
                openButtons: all('.lab-panel button, .lab-bar button').map((node) => node.innerText.trim()).filter((label) => /open this page/i.test(label)).length,
                overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                content: ['main', '.bt-shell-content'].map((q) => { const n = document.querySelector(q); if (!n) return `${q} none`; const r = n.getBoundingClientRect(); return `${q} ${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}`; }),
                labButtons: all('.lab-panel button, .lab-panel a, .lab-bar button, .lab-bar a').map((n) => {
                    const r = n.getBoundingClientRect();
                    let left = r.left, top = r.top, right = r.right, bottom = r.bottom;
                    for (let up = n.parentElement; up && up !== document.documentElement; up = up.parentElement) { const st = getComputedStyle(up); if (/(auto|scroll|hidden|clip)/.test(st.overflowY + st.overflowX)) { const f = up.getBoundingClientRect(); left = Math.max(left, f.left); top = Math.max(top, f.top); right = Math.min(right, f.right); bottom = Math.min(bottom, f.bottom); } }
                    const inView = r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
                    const whole = Math.abs(left - r.left) < 1 && Math.abs(top - r.top) < 1 && Math.abs(right - r.right) < 1 && Math.abs(bottom - r.bottom) < 1;
                    const cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2;
                    const topNode = inView ? document.elementFromPoint(cx, cy) : null;
                    return {label: (n.getAttribute('aria-label') || n.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 30), inView, whole, onTop: !!topNode && (topNode === n || n.contains(topNode))};
                }).slice(0, 12),
                covers: (() => {
                    const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
                    // Only the part of a target its scroll frames let show can be covered.
                    const shown = (node) => {
                        const r = node.getBoundingClientRect();
                        let left = Math.max(r.left, 0), top = Math.max(r.top, 0), right = Math.min(r.right, innerWidth), bottom = Math.min(r.bottom, innerHeight);
                        for (let up = node.parentElement; up && up !== document.documentElement; up = up.parentElement) {
                            const style = getComputedStyle(up);
                            if (/(auto|scroll|hidden|clip)/.test(style.overflowY + style.overflowX)) {
                                const f = up.getBoundingClientRect();
                                left = Math.max(left, f.left); top = Math.max(top, f.top); right = Math.min(right, f.right); bottom = Math.min(bottom, f.bottom);
                            }
                        }
                        return right > left && bottom > top ? {left, top, right, bottom} : null;
                    };
                    const lab = all('.lab-panel, .lab-bar, .lab-launcher').map((node) => [node.className.split(' ').find((name) => name.startsWith('lab-')), node.getBoundingClientRect()]);
                    const marks = [];
                    const targets = 'nav a, aside a, [role=menuitem], header a, header button, .discovery-listing, article, main a, main button, footer, footer a, footer p, footer small, main h1, main h2';
                    for (const [name, box] of lab) {
                        for (const node of all(targets)) {
                            if (node.closest('.lab-panel, .lab-bar, .lab-launcher') || node.querySelector('.lab-panel, .lab-bar, .lab-launcher')) continue;
                            const part = shown(node);
                            if (part && hit(box, part)) marks.push(`${name}>${node.tagName.toLowerCase()}:${(node.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 30)}`);
                        }
                    }
                    return [...new Set(marks)].slice(0, 14);
                })()};
        });
        const tag = RELOOK ? 'l5103' : 'l399';
        const toEnd = async () => { await page.evaluate(() => { window.scrollTo(0, document.documentElement.scrollHeight); for (const box of document.querySelectorAll('main, .bt-shell-content')) box.scrollTop = box.scrollHeight; }); await page.waitForTimeout(900); };
        const toTop = async () => { await page.evaluate(() => { window.scrollTo(0, 0); for (const box of document.querySelectorAll('main, .bt-shell-content')) box.scrollTop = 0; }); await page.waitForTimeout(600); };
        one.first = await look();
        await picture(page, 'L', `${tag}-demo-${name}`);
        if (RELOOK) { await toEnd(); one.firstEnd = await look(); await picture(page, 'L', `${tag}-demo-${name}-end`); await toTop(); }
        if (one.first.launcher && !one.first.bar) {
            await page.locator('.lab-launcher').first().click();
            await page.waitForTimeout(800);
            one.opened = await look();
            await picture(page, 'L', `${tag}-demo-${name}-open`);
            if (RELOOK) { await toEnd(); one.openedEnd = await look(); await picture(page, 'L', `${tag}-demo-${name}-open-end`); }
            if (LANDING === 'L450') {
                await toTop();
                const hide = page.locator('.lab-panel button, .lab-bar button').filter({hasText: /^\s*(Hide|إخفاء|أخفِ|اخف)/}).first();
                one.hideFound = await hide.count() > 0;
                one.hideLabels = await page.locator('.lab-panel button, .lab-bar button').evaluateAll((ns) => ns.map((n) => (n.getAttribute('aria-label') || n.innerText).replace(/\s+/g, ' ').trim().slice(0, 30)).slice(0, 12));
                if (one.hideFound) { await hide.click({timeout: 4000}).catch((e) => { one.hideFail = clip(e.message, 100); }); await page.waitForTimeout(900); }
                one.hidden = await look();
                await picture(page, 'L', `${tag}-demo-${name}-hidden`);
                await toEnd(); one.hiddenEnd = await look(); await picture(page, 'L', `${tag}-demo-${name}-hidden-end`); await toTop();
            }
        }
    }
    facts.errors = [...new Set(errors)].slice(0, 6);
});

// The 4th filter box on /watches at 1440: what sits on top of it, demo with the step guide open and hidden, and live.
if (LANDING === 'D139' && size === 'desktop') await journey('L', 'cb-diag', async (page, all) => {
    const facts = all['cb-diag'] = {};
    const lab = () => page.evaluate(() => {
        const seen = (n) => { const b = n.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
        const c = (q) => [...document.querySelectorAll(q)].filter(seen).length;
        const p = document.querySelector('.lab-panel, .lab-bar'), b = p && seen(p) ? p.getBoundingClientRect() : null;
        return {launcher: c('.lab-launcher'), bar: c('.lab-bar'), panel: c('.lab-panel'), labBox: b ? `${Math.round(b.left)},${Math.round(b.top)} ${Math.round(b.width)}x${Math.round(b.height)}` : null,
            buttons: [...document.querySelectorAll('.lab-panel button, .lab-bar button, .lab-launcher')].filter(seen).map((n) => (n.getAttribute('aria-label') || n.innerText).replace(/\s+/g, ' ').trim().slice(0, 30)).slice(0, 10)};
    });
    const probe = async (key) => {
        const one = facts[key] = {url: page.url().replace(/^https?:\/\/[^/]+/, ''), lab: await lab(), boxes: []};
        const boxes = page.locator('[role=switch]:visible, input[type=checkbox]:visible');
        const n = Math.min(await boxes.count(), 4);
        one.count = await boxes.count();
        for (let i = 0; i < n; i += 1) {
            const sw = boxes.nth(i);
            await sw.scrollIntoViewIfNeeded({timeout: 3000}).catch(() => {});
            await page.waitForTimeout(300);
            const read = () => sw.evaluate((node) => {
                const r = node.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
                const top = document.elementFromPoint(x, y);
                const name = (el) => el ? `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.') : ''}` : null;
                const chain = []; for (let up = top; up && chain.length < 6; up = up.parentElement) chain.push(name(up));
                const st = getComputedStyle(node), label = node.closest('label') || node.labels?.[0];
                return {label: (node.getAttribute('aria-label') || label?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 40), on: node.getAttribute('aria-checked') ?? String(node.checked),
                    box: `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`, centre: `${Math.round(x)},${Math.round(y)}`, view: `${innerWidth}x${innerHeight}`, opacity: st.opacity, pointer: st.pointerEvents,
                    top: name(top), topChain: chain, topIsSelf: top === node, topInLabel: !!top && !!label && label.contains(top), topInLab: !!top?.closest('.lab-panel, .lab-bar, .lab-launcher'),
                    topText: (top?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60)};
            });
            const row = {before: await read()};
            await sw.click({timeout: 4000}).catch((e) => { row.fail = clip(e.message, 600); });
            await page.waitForTimeout(700);
            row.after = (await read().catch(() => ({on: 'gone'}))).on;
            if (row.after !== row.before.on) { await sw.click({timeout: 4000}).catch(() => {}); await page.waitForTimeout(500); row.back = (await read().catch(() => ({on: 'gone'}))).on; }
            one.boxes.push(row);
        }
        await page.evaluate(() => window.scrollTo(0, 0));
        await picture(page, 'L', `d139-${key}`);
    };
    facts.demoStatus = await demoGo(page, `/${language}/watches`);
    await page.waitForTimeout(3000);
    facts.demoLoaded = await lab();
    if (facts.demoLoaded.launcher && !facts.demoLoaded.panel && !facts.demoLoaded.bar) {
        await page.locator('.lab-launcher').first().click({timeout: 4000}).catch((e) => { facts.openFail = clip(e.message, 200); });
        await page.waitForTimeout(900);
    }
    await probe('demo-guide-open');
    const words = /^\s*(Hide|Close|إخفاء|أخفِ|اخف|إغلاق|أغلق)/i;
    const hide = page.locator('.lab-panel button, .lab-bar button').filter({hasText: words});
    const shut = page.locator(['.lab-panel', '.lab-bar'].flatMap((w) => ['Hide how', 'أخفِ خطوات', 'إخفاء'].map((t) => `${w} button[aria-label*="${t}" i]`)).join(', '));
    if (await hide.count()) { facts.hideBy = 'text: ' + (await hide.first().innerText()).trim().slice(0, 30); await hide.first().click({timeout: 4000}).catch((e) => { facts.hideFail = clip(e.message, 200); }); }
    else if (await shut.count()) { facts.hideBy = 'label: ' + await shut.first().getAttribute('aria-label'); await shut.first().click({timeout: 4000}).catch((e) => { facts.hideFail = clip(e.message, 200); }); }
    else if (await page.locator('.lab-launcher').count()) { facts.hideBy = 'launcher'; await page.locator('.lab-launcher').first().click({timeout: 4000}).catch((e) => { facts.hideFail = clip(e.message, 200); }); }
    else facts.hideBy = 'none found';
    await page.waitForTimeout(900);
    await probe('demo-guide-hidden');
    facts.liveStatus = await liveGo(page, `/${language}/watches`);
    await page.waitForTimeout(3000);
    await probe('live');
});

// Catalogue follow-up: every watch page's own photo credit matched to the credits page, the unpriced
// cards' own words, and every credits photo brought into view before it is counted.
await journey('C1', 'every', async (page, facts) => {
    await demoGo(page, `/${language}/image-credits`);
    const entries = await page.locator('main img').evaluateAll((images) => images.map((image) => {
        let box = image.parentElement;
        while (box && box.innerText.replace(/\s+/g, ' ').length < 40) box = box.parentElement;
        return {src: image.currentSrc || image.src, text: (box?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 260)};
    }));
    const images = page.locator('main img');
    for (let index = 0; index < await images.count(); index += 1) await images.nth(index).scrollIntoViewIfNeeded().catch(() => {});
    await page.waitForTimeout(2500);
    const after = await photos(page, 'main');
    facts.creditPhotos = after.length;
    facts.creditNotLoaded = after.filter((image) => !image.loaded).length;
    facts.noPriceCards = listed.filter((card) => !/(USD|\$|دولار)/.test(card.text)).map((card) => card.text);
    const pages = [];
    for (const card of listed.filter((one) => one.href)) {
        const path = card.href.startsWith('http') ? new URL(card.href).pathname : card.href;
        const response = await page.goto(DEMO + path, {waitUntil: 'load', timeout: 30000}).catch(() => null);
        const status = response?.status();
        await page.waitForFunction(() => [...document.querySelectorAll('main img')].every((image) => image.complete), null, {timeout: 5000}).catch(() => {});
        await page.waitForTimeout(300);
        const all = await photos(page, 'main');
        const body = await text(page);
        const credit = (body.split('\n').find((line) => /(CC BY|CC0|Public domain|Wikimedia|ملك عام|المشاع)/i.test(line)) || '').trim();
        const matches = entries.filter((entry) => {
            const author = (entry.text.match(/([^·]+?)\s*·\s*(CC|Public domain|ملك)/i) || [])[1];
            const name = author ? author.split(/\s+/).slice(-1)[0].replace(/[()]/g, '') : '';
            return name.length > 2 && credit.includes(name);
        }).map((entry) => entry.text.slice(0, 80));
        pages.push({path, status, title: card.title, photos: all.length, loaded: all.filter((image) => image.loaded).length,
            credit: clip(credit, 200), matched: matches.length, match: matches.slice(0, 2), overflow: await overflow(page)});
    }
    facts.pages = pages.length;
    facts.noPhotoPage = pages.filter((one) => !one.loaded).map((one) => `${one.title} ${one.path}`);
    facts.noCreditLine = pages.filter((one) => one.loaded && !one.credit).map((one) => `${one.title} ${one.path}`);
    facts.unmatched = pages.filter((one) => one.credit && !one.matched).map((one) => `${one.title} | ${one.credit}`);
    facts.bad = pages.filter((one) => one.status !== 200 || one.overflow > 0).map((one) => `${one.path} ${one.status} ${one.overflow}`);
    facts.detail = pages;
    facts.creditEntries = entries.map((entry) => entry.text.slice(0, 120));
}, {serviceWorkers: 'block'});

// Pull 377: the shared toggle and tab row on the pages a visitor reaches.
for (const name of ['customize', 'business', 'prices', 'help', 'care/reduction', 'settings']) {
    await journey('P377', name.replace('/', '-'), async (page, facts) => {
        const status = await go(page, `/${language}/${name}`);
        await page.waitForTimeout(1500);
        const rowsSeen = await page.evaluate(() => [...document.querySelectorAll('[role=tablist], [role=radiogroup], .bt-segmented, [data-segmented]')]
            .map((node) => {
                const box = node.getBoundingClientRect();
                const items = [...node.querySelectorAll('[role=tab], [role=radio], button')].map((item) => item.getBoundingClientRect());
                return {role: node.getAttribute('role') || node.className.slice(0, 40), x: Math.round(box.x), y: Math.round(box.y),
                    width: Math.round(box.width), height: Math.round(box.height), items: items.length,
                    tallest: Math.round(Math.max(0, ...items.map((item) => item.height))),
                    lines: new Set(items.map((item) => Math.round(item.top))).size,
                    outside: items.filter((item) => item.right > innerWidth + 1 || item.left < -1).length};
            }));
        facts[name] = {status, final: page.url().replace(origin, ''), rows: rowsSeen, start: clip(await text(page), 300),
            overflow: await overflow(page)};
        await picture(page, 'P377', name.replace('/', '-'));
    });
}

// Pull 396: the four part tabs on /customize stay fully in view, and no long dash in the copy.
await journey('P396', 'customize', async (page, facts) => {
    facts.status = await go(page, `/${language}/customize`);
    await page.waitForTimeout(2000);
    facts.final = page.url().replace(origin, '');
    facts.tabs = await page.evaluate(() => [...document.querySelectorAll('[role=tablist]')].map((node) => {
        const items = [...node.querySelectorAll('[role=tab]')].map((item) => {
            const box = item.getBoundingClientRect();
            return {label: item.textContent.trim().slice(0, 40), left: Math.round(box.left), right: Math.round(box.right),
                top: Math.round(box.top), clipped: box.right > innerWidth + 1 || box.left < -1};
        });
        return {items: items.length, clipped: items.filter((item) => item.clipped).length, scrolls: node.scrollWidth > node.clientWidth + 1,
            width: node.clientWidth, scrollWidth: node.scrollWidth, list: items};
    }));
    facts.overflow = await overflow(page);
    const body = await text(page);
    facts.emDash = (body.match(/\u2014/g) || []).length;
    facts.enDash = (body.match(/\u2013/g) || []).length;
    facts.dashLines = body.split('\n').filter((line) => /[\u2014\u2013]/.test(line)).map((line) => clip(line, 160)).slice(0, 8);
    facts.start = clip(body, 400);
    await picture(page, 'P396', 'customize');
});

// The personalise page loaded ten times per site in a fresh browser each time: how often the brand
// catalog notice shows, and which reads behind it answered badly.
const NOTICE = {en: 'The brand catalog is temporarily unavailable', ar: 'كتالوج العلامة غير متاح مؤقتاً'}[language];
const OUTAGE = {en: 'Brand personalization is not available right now', ar: 'التخصيص لدى العلامات غير متاح حالياً'}[language];
for (const [where, site] of [['live', origin], ['demo', DEMO]]) {
    await journey('BC', `customize-${where}`, async (page, facts, context) => {
        await context.close();
        const loads = [];
        for (let number = 1; number <= 10; number += 1) {
            const fresh = await open();
            const bad = [];
            fresh.page.on('response', (response) => {
                const target = new URL(response.url());
                if (target.pathname.startsWith('/api/') && response.status() >= 400)
                    bad.push(`${response.request().method()} ${target.pathname} ${response.status()}`);
            });
            fresh.page.on('requestfailed', (request) => {
                const target = new URL(request.url());
                if (target.pathname.startsWith('/api/') && request.method() === 'GET')
                    bad.push(`GET ${target.pathname} failed ${clip(request.failure()?.errorText, 60)}`);
            });
            const started = Date.now();
            const response = await fresh.page.goto(`${site}/${language}/customize`, {waitUntil: 'domcontentloaded', timeout: 30000});
            await fresh.page.waitForLoadState('networkidle', {timeout: 15000}).catch(() => {});
            await fresh.page.waitForTimeout(2500);
            const seen = await fresh.page.evaluate(([notice, outage]) => {
                const inMain = (document.querySelector('main') || document.body);
                const all = [...inMain.querySelectorAll('*')].filter((node) => node.children.length === 0
                    && (node.textContent || '').includes(notice));
                return {notice: all.length, inAlert: all.filter((node) => node.closest('[role=alert]')).length,
                    inOption: all.filter((node) => node.closest('.bo-package')).length,
                    outage: (inMain.innerText || '').includes(outage),
                    options: inMain.querySelectorAll('.bo-package, [role=radio], [role=option]').length};
            }, [NOTICE, OUTAGE]);
            const load = {number, status: response?.status(), seconds: Math.round((Date.now() - started) / 100) / 10,
                ...seen, bad: [...new Set(bad)]};
            loads.push(load);
            if ((seen.notice || seen.outage) && !loads.some((other) => other !== load && (other.notice || other.outage)))
                await fresh.page.screenshot({path: join(out, `shots/BC-${where}-notice-${number}.jpg`), type: 'jpeg', quality: 70})
                    .then(() => rows.BC.shots.push(`shots/BC-${where}-notice-${number}.jpg`)).catch(() => {});
            if (number === 1)
                await fresh.page.screenshot({path: join(out, `shots/BC-${where}-first.jpg`), type: 'jpeg', quality: 70})
                    .then(() => rows.BC.shots.push(`shots/BC-${where}-first.jpg`)).catch(() => {});
            await fresh.context.close().catch(() => {});
        }
        facts[where] = {site, notices: loads.filter((load) => load.notice).length,
            outages: loads.filter((load) => load.outage).length, loads};
    });
}

// The public pages where businesses appear to a visitor.
await journey('F4', 'public-businesses', async (page, facts) => {
    await go(page, `/${language}/watches`);
    facts.watches = (await cards(page)).map((card) => card.text.slice(0, 70));
    await picture(page, 'F4', 'watches');
    const directory = `/${language}/business`;
    for (const [name, path] of [['directory', directory], ['services', `/${language}/services`], ['customize', `/${language}/customize`]]) {
        const status = await go(page, path);
        const body = await text(page);
        facts[name] = {status, final: page.url().replace(origin, ''), characters: body.length,
            start: clip(body, 900), notes: (body.match(/(not affiliated|غير تابع|لا ينتسب|لا صلة)/gi) || []).length,
            links: await page.locator('main a[href]').evaluateAll((all) => [...new Set(all.map((a) => a.getAttribute('href')))].slice(0, 30)),
            overflow: await overflow(page)};
        await picture(page, 'F4', name);
    }
});

await browser.close();
await writeFile(join(out, 'rows.json'), JSON.stringify({origin, size, language, taken: new Date().toISOString(),
    blocked: [...new Set(blocked)], rows}, null, 1));
console.log('stopped requests:', [...new Set(blocked)].join(', ') || 'none');
setTimeout(() => process.exit(0), 3000).unref();
