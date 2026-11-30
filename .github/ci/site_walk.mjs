// Open the public pages of the live site as a signed-out visitor. For each address, record the
// answer and a picture. Only addresses are opened: nothing is typed, clicked or sent.
//
// Usage: node .github/ci/site_walk.mjs <desktop|phone> <en|ar> <out-dir>   (SITE_ORIGIN is the site)
import {createRequire} from 'node:module';
import {appendFile, mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const require = createRequire(new URL('../../web/package.json', import.meta.url));
const {chromium} = require('@playwright/test');

const [size, language, out] = process.argv.slice(2);
const origin = new URL(process.env.SITE_ORIGIN || '').origin;
const SIZES = {
    desktop: {viewport: {width: 1440, height: 900}},
    phone: {viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true},
};
if (!SIZES[size] || !['en', 'ar'].includes(language) || !out) {
    throw new Error('usage: site_walk.mjs <desktop|phone> <en|ar> <out-dir>');
}

// guest: the pages a visitor is meant to use. account: pages that need an account, seen signed out.
// journey: further pages the user journeys name.
const PAGES = {
    guest: ['', '/watches', '/watches?q=Omega', '/search?q=Omega', '/image-credits', '/business', '/services',
        '/prices', '/customize', '/sell', '/auction-policy', '/help', '/questions', '/about', '/settings', '/account'],
    account: ['/buyer', '/inbox', '/buying', '/checkout', '/offers', '/custom-requests', '/brand-quotes',
        '/repair-quotes', '/consent', '/account/security', '/seller/verification', '/seller/dashboard',
        '/seller/listings', '/seller/auctions', '/seller/withdrawals', '/seller/payout-recipient',
        '/seller/lifecycle', '/business/contacts', '/business/appointments', '/business/cleaning', '/business/membership', '/business/review-history',
        '/business-intake', '/business/customizations', '/business/work', '/operations/dashboard',
        '/operations/verification', '/operations/moderation', '/operations/audit',
        '/operations/auction-exceptions', '/operations/inspections'],
    journey: ['/account/data', '/account/external', '/seller/import', '/seller/records', '/seller/payouts',
        '/reviews', '/orders', '/returns', '/receipts', '/deliveries', '/disputes', '/refunds', '/saved',
        '/saved-searches', '/following', '/messages', '/messages/photos', '/inbox/email',
        '/notification-devices', '/appointments', '/cancellations', '/care/cleaning', '/care/fit',
        '/care/reduction', '/care/enlargement', '/care/progress', '/care/history', '/business/quality',
        '/business/job-changes', '/sellers/3f9e86ec-faab-4c1f-bd2b-d6e275749799'],
};
// Addresses without a language, opened once to record where they lead.
const ENTRIES = ['/', '/en/', '/watches', '/api/health'];
const TROUBLE = /(information unavailable|temporarily unavailable|something went wrong|application error|page (was )?not found|is unavailable|are unavailable|could not (be )?load)/i;
const ID = /^([0-9a-f]{8}-[0-9a-f-]{27}|[0-9a-f]{16,}|\d+|(?=[^/]*\d)[A-Za-z0-9_-]{12,})$/;
const MAX_FOUND = 25;
const PAGE_LIMIT = 90000;
const SAMPLE = /(sample listing|إعلان تجريبي)/i;

const clip = (text, length = 200) => (text || '').replace(/\s+/g, ' ').trim().slice(0, length);
const bare = (pathname) => pathname.replace(/^\/(en|ar)(?=\/|$)/, '');
const shape = (pathname) => bare(pathname).split('/').map((part) => (ID.test(part) ? ':id' : part)).join('/');

// A page can freeze the browser's own script thread, which no Playwright call times out.
const within = (milliseconds, work) => {
    let timer;
    return Promise.race([work, new Promise((_, fail) => {
        timer = setTimeout(() => fail(new Error(`no answer from the page within ${milliseconds / 1000} seconds`)),
            milliseconds);
    })]).finally(() => clearTimeout(timer));
};

// The app scrolls inside its own panel, so the window is made tall enough to show the whole of it.
async function grow(page) {
    const extra = await page.evaluate(() => Math.max(0, ...[...document.querySelectorAll('body *')]
        .filter((node) => node.scrollHeight > node.clientHeight + 1 && node.clientHeight > innerHeight / 2
            && /auto|scroll/.test(getComputedStyle(node).overflowY))
        .map((node) => node.scrollHeight - node.clientHeight)));
    if (!extra) return;
    const {width, height} = page.viewportSize();
    await page.setViewportSize({width, height: Math.min(height + extra, 5000)});
    await page.waitForTimeout(600);
}

async function visit(context, entry, number) {
    const page = await context.newPage();
    const errors = [];
    const failed = [];
    page.on('pageerror', (error) => errors.push(clip(error.message)));
    page.on('response', (response) => {
        const url = new URL(response.url());
        if (url.origin === origin && response.status() >= 400) failed.push(`${response.status()} ${url.pathname}`);
    });
    const result = {number, group: entry.group, asked: entry.path, size, language};
    const look = async () => {
        let response;
        for (let attempt = 1; ; attempt += 1) {
            try {
                response = await page.goto(origin + entry.path, {waitUntil: 'domcontentloaded', timeout: 30000});
                break;
            } catch (error) {
                if (attempt === 2) throw error;
                await page.waitForTimeout(3000);
            }
        }
        await page.waitForLoadState('networkidle', {timeout: 10000}).catch(() => { result.stillLoading = true; });
        await page.waitForTimeout(1200);
        const chain = [];
        for (let request = response.request().redirectedFrom(); request; request = request.redirectedFrom()) {
            chain.unshift((await request.response())?.status());
        }
        const end = new URL(page.url());
        Object.assign(result, {status: response.status(), redirects: chain, final: end.pathname + end.search});
        const seen = await page.evaluate(() => {
            const main = document.querySelector('main') || document.body;
            const shown = (node) => node.getClientRects().length > 0;
            return {
                lang: document.documentElement.lang,
                dir: document.documentElement.dir,
                title: document.title,
                heading: [...document.querySelectorAll('h1')].filter(shown).map((node) => node.innerText).join(' | '),
                alerts: [...document.querySelectorAll('[role=alert]')].filter(shown)
                    .map((node) => node.innerText).filter((text) => text.trim()),
                text: main.innerText,
                overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                brokenImages: [...document.images].filter((image) => shown(image) && image.complete
                    && image.naturalWidth === 0).length,
                links: [...document.querySelectorAll('a[href]')].map((link) => ({
                    href: link.href,
                    near: (link.closest('article, li') || link).innerText.slice(0, 400),
                })),
            };
        });
        const lines = seen.text.split('\n').map((line) => line.trim()).filter(Boolean);
        Object.assign(result, {
            lang: seen.lang,
            dir: seen.dir,
            title: clip(seen.title),
            heading: clip(seen.heading),
            alerts: seen.alerts.map((text) => clip(text)).slice(0, 5),
            trouble: lines.filter((line) => TROUBLE.test(line)).map((line) => clip(line)).slice(0, 5),
            asksSignIn: /(sign in|سج[ّ]?ل الدخول|تسجيل الدخول)/i.test(seen.text),
            latinLines: language === 'ar'
                ? lines.filter((line) => /([A-Za-z]{2,}[ ,]+){3,}[A-Za-z]{2,}/.test(line)).map((line) => clip(line, 120)).slice(0, 6)
                : [],
            characters: seen.text.length,
            start: clip(seen.text, 600),
            overflow: seen.overflow,
            brokenImages: seen.brokenImages,
        });
        result.links = seen.links;
        const name = `${String(number).padStart(3, '0')}-${bare(end.pathname).replace(/[^A-Za-z0-9]+/g, '-')
            .replace(/^-|-$/g, '').slice(0, 60) || 'home'}.jpg`;
        await grow(page);
        await page.screenshot({path: join(out, 'shots', name), fullPage: true, type: 'jpeg', quality: 70});
        result.shot = `shots/${name}`;
    };
    try {
        await within(PAGE_LIMIT, look());
    } catch (error) {
        result.error = clip(error.message, 400);
        result.frozen = /no answer from the page within/.test(error.message);
    }
    result.pageErrors = [...new Set(errors)].slice(0, 5);
    result.failedRequests = [...new Set(failed)].slice(0, 10);
    await within(10000, page.close()).catch(() => {});
    return result;
}

// Twelve pictures to a sheet, each showing the top of its page, for looking through quickly.
async function sheets(browser, results) {
    const columns = size === 'desktop' ? 3 : 6;
    const width = size === 'desktop' ? 480 : 260;
    const height = size === 'desktop' ? 520 : 760;
    const shot = results.filter((result) => result.shot);
    const page = await browser.newPage({viewport: {width: columns * (width + 12) + 12, height: 800}});
    for (let first = 0; first < shot.length; first += 12) {
        const tiles = shot.slice(first, first + 12).map((result) => {
            const caption = `${result.number} ${result.status} ${result.asked}`.replace(/[&<>]/g, ' ');
            return `<figure><figcaption>${caption}</figcaption><div><img src="${result.shot}"></div></figure>`;
        }).join('');
        const file = join(out, `sheet-${first / 12 + 1}.html`);
        await writeFile(file, `<!doctype html><meta charset="utf-8"><style>body{margin:6px;background:#777;display:grid;
grid-template-columns:repeat(${columns},${width}px);gap:12px;font:13px sans-serif}figure{margin:0;background:#fff}
figcaption{padding:4px;height:32px;overflow:hidden;overflow-wrap:anywhere;background:#000;color:#fff}
div{height:${height}px;overflow:hidden}img{width:100%;display:block}</style>${tiles}`);
        await page.goto(pathToFileURL(file).href, {waitUntil: 'load'});
        await page.screenshot({path: join(out, 'sheets', `sheet-${String(first / 12 + 1).padStart(2, '0')}.jpg`),
            fullPage: true, type: 'jpeg', quality: 75});
    }
    await page.close();
}

await mkdir(join(out, 'shots'), {recursive: true});
await mkdir(join(out, 'sheets'), {recursive: true});
const visitor = {...SIZES[size], locale: language === 'ar' ? 'ar-LB' : 'en-US', timezoneId: 'Asia/Beirut',
    colorScheme: 'light', reducedMotion: 'reduce'};
let browser = await chromium.launch();
let context = await browser.newContext(visitor);

const queue = Object.entries(PAGES).flatMap(([group, paths]) => paths.map((path) => ({group,
    path: `/${language}${path}`})));
if (language === 'en' && size === 'desktop') queue.push(...ENTRIES.map((path) => ({group: 'entry', path})));
const known = new Set(queue.map((entry) => shape(new URL(entry.path, origin).pathname)));
const found = [];
const results = [];
let watches = 0;
let sample = false;
// Written after every page, so a stopped run still leaves its answers.
const save = () => writeFile(join(out, 'results.json'), JSON.stringify({origin, size, language,
    taken: new Date().toISOString(), labelledSampleWatchFound: sample, results}, null, 1));
for (let index = 0; index < queue.length; index += 1) {
    const entry = queue[index];
    const result = await visit(context, entry, index + 1);
    // Follow addresses the pages themselves link to: one of each new kind, and up to three watches,
    // a labelled sample first.
    const links = (result.links || []).map((link) => ({...link, url: new URL(link.href)}))
        .filter((link) => link.url.origin === origin && link.url.pathname.startsWith(`/${language}/`)
            && !/\/api\/|sign-?out|log-?out/i.test(link.url.pathname));
    links.sort((a, b) => Number(SAMPLE.test(b.near)) - Number(SAMPLE.test(a.near)));
    for (const link of links) {
        const kind = shape(link.url.pathname);
        const watch = kind === '/watches/:id';
        const path = link.url.pathname;
        if (found.length >= MAX_FOUND || queue.some((queued) => queued.path === path)) continue;
        if (watch ? watches >= 3 : known.has(kind)) continue;
        known.add(kind);
        const labelled = watch && SAMPLE.test(link.near);
        if (watch) watches += 1;
        const group = labelled && !sample ? 'guest' : 'found';
        sample ||= labelled;
        found.push(path);
        queue.push({group, path});
    }
    delete result.links;
    results.push(result);
    await save();
    if (result.frozen) {
        await within(15000, browser.close()).catch(() => {});
        browser = await chromium.launch();
        context = await browser.newContext(visitor);
    }
    console.log([result.number, result.status ?? 'no answer', result.asked, result.final ?? '', result.heading ?? result.error]
        .join('  '));
}
await within(120000, sheets(browser, results));
await within(15000, browser.close()).catch(() => {});
await save();

if (process.env.GITHUB_STEP_SUMMARY) {
    const cell = (text) => String(text ?? '').replace(/\|/g, '/').replace(/[<>]/g, ' ');
    const rows = results.map((r) => `| ${r.number} | ${r.group} | ${cell(r.asked)} | ${r.status ?? 'no answer'} | `
        + `${cell(r.final)} | ${cell(r.heading || r.error)} | ${cell((r.trouble || []).join('; '))} | ${r.overflow ?? ''} |`);
    await appendFile(process.env.GITHUB_STEP_SUMMARY, [`### ${size}, ${language}`, '',
        '| # | group | asked | answer | final | heading | trouble | overflow |',
        '|---|---|---|---|---|---|---|---|', ...rows, ''].join('\n'));
}
// A guest page that gave no answer or an error answer fails the job; the other groups are recorded only.
const bad = results.filter((r) => r.group === 'guest' && (!r.status || r.status >= 400 || r.frozen));
if (bad.length) {
    console.error(`guest pages without a good answer: ${bad.map((r) => `${r.asked} ${r.status ?? r.error}`).join(', ')}`);
    process.exitCode = 1;
}

// A page that froze can leave its browser behind; do not wait on it.
setTimeout(() => process.exit(process.exitCode ?? 0), 5000).unref();
