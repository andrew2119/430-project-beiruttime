/** The press table: what it judges (its columns), how a loading frame is recognised, and
 * its rows (every public page and tab a person presses their way to).
 * scripts/press-speed.mjs walks the rows; scripts/press-rows.test.mjs fails when a page of
 * the app has no row and no stated reason, or when a loading-frame style of the
 * stylesheets is not classified here. The engine's own table of pages is
 * web/shell/foundation/page-registry.ts (with lib/page-speed/pages.json); a row names the
 * same route, so the two tables never drift apart.
 */

/** The six judged columns. `means` is printed above the table. */
export const METHODS = [
  { id: 'code', label: 'Page ready before the press', means: 'on a first visit in a browser holding nothing of the site but the page the press is made from, the page itself (its code and its server answer) had already been fetched when the link was pressed: the press asked the server for no page, and no code arrived between the press and the content. Not judged for a row opened by its address, which has no press.' },
  { id: 'intent', label: 'Data ready on intent', means: 'on a first visit, every read the page draws from had already answered when the link was pressed (asked while the pointer rested on it, or earlier), so no data was waited for. Not judged for a row opened by its address.' },
  { id: 'kept', label: 'Kept between visits', means: 'on a revisit, nothing at all was waited for: the page and its data were still held from the first visit. Not judged for a row opened by its address, whose every load asks the server for the page itself.' },
  { id: 'refresh', label: 'Content kept while refreshing', means: 'on a revisit six minutes later, when every keep window has run out, the content stayed on screen and a successful fresh read of the page\'s data was seen from the six-minute mark on (a read started while the pointer rested counts, one from before the mark never does); a row that reads nothing only needs to stay on screen, and a row opened by its address needs its second load answered by the server, not only from the browser\'s store.' },
  { id: 'frame', label: 'A loading frame only on a first load', means: 'no loading frame was drawn on either revisit, not even for one frame. For a row opened by its address, none was drawn on its second load.' },
  { id: 'steady', label: 'No drop or jump on a revisit', means: 'on either revisit the content never dropped out, and nothing moved, after it had shown. For a row opened by its address, both loads must be steady.' },
];

/**
 * The loading frames of the site, by class: anything drawn in place of an answer that
 * has not arrived. The foundation's placeholders and page shapes, the older skeletons
 * still drawn by pages not yet moved onto the foundation, each area's own waiting
 * styles, and anything marked busy. The walk looks only inside the page region and any
 * window open over it, so the shell's own placeholders never count.
 */
export const WAIT_CLASSES = [
  'bt-placeholder', 'bt-skeleton', 'bt-row-skeleton', 'bt-row-skeleton-copy', 'bt-page-wait',
  'bt-shape-line', 'bt-shape-control', 'bt-shape-mark', 'bt-shape-hold', 'bt-shape-stack', 'discovery-shape-link', 'discovery-shape-check', 'discovery-shape-label',
  'skeleton', 'skeleton-body', 'skeleton-card', 'skeleton-page', 'skeleton-title',
  'pg-skeleton', 'ui-skeleton', 'pg-boot-shimmer', 'pg-skeleton-card', 'pg-skeleton-copy', 'pg-skeleton-line',
  'pg-skeleton-row', 'pg-skeleton-row-composed', 'pg-skeleton-media-avatar', 'pg-skeleton-media-avatar-square',
  'pg-skeleton-media-cover', 'pg-dept-card-skeleton', 'pg-loading-overlay', 'pg-loading-artifact',
  'ph-skel-search', 'proto-set-wait', 'ops-row-skeleton', 'ops-loading', 'bo-loading', 'buyer-loading', 'business-loading',
];

/** Classes whose name reads like a loading frame but that draw something else. */
export const NOT_FRAMES = {
  'bt-image-placeholder': 'the stand-in behind a photo while its pixels decode: photos arrive on their own and are not the answer a row waits for',
  'ui-image-frame-placeholder': 'the same stand-in behind a photo in the older image frame',
  'pg-dept-card-pending': 'a pressed card dimmed on the page the press was made from, while the next page opens',
};

export const WAIT_SELECTOR = [...WAIT_CLASSES.map(name => `.${name}`), '[aria-busy="true"]'].join(', ');

/** A class name that reads like a loading frame, for the classification check. */
export const FRAME_LIKE = /(^|-)(skel|skeleton|shimmer|wait|waiting|loading|placeholder|pending|shape)(-|$)/;

/** Reads the site keeps current on its own (service status, health); no page's content waits for them. */
export const BACKGROUND_READS = [
  /^\/api\/web\/v1\/status\//,
  /^\/api\/health(\/|$)/,
];

/** The real page, never its loading frame: a frame is a `.bt-page-wait` section, so content
 *  proofs look inside a page section that is not one. */
const real = css => `.bt-page:not(.bt-page-wait) ${css}`;
const nav = path => `a.pg-nav-item[href="/en${path}"]`;

/**
 * The rows. Each is one page or tab as a person opens it:
 *   id      - its own short name, for `--only`;
 *   area    - the heading it is listed under;
 *   name    - what the page or tab is called on the site;
 *   route   - the route it draws (as in page-registry.ts), for the coverage check;
 *   path    - its address; "{listing}" is the first listing card on Watches, read by the
 *             walk, and "{seller}" the seller given with `--seller`;
 *   from    - the page the person is on before the press;
 *   press   - what they press there (the link to `path` unless given);
 *   back    - what takes them back for the revisit (the link to `from` unless given);
 *   content - what proves the page's own answer is drawn: a `css` selector or `text`;
 *   open    - "address" for a page nothing on the site links to: it is loaded twice
 *             instead of pressed, and has no `from`;
 *   fixed   - why a page reads no live data and needs no refresh evidence.
 *
 * A tab is a control that swaps a page's body for another named view. Filters (the
 * Services capability switch is one: it narrows the same directory by a search value),
 * sorts and windows that open over a page are not rows.
 */
export const ROWS = [
  { id: 'watches', area: 'Browse', name: 'Watches, from Business', route: '/watches', path: '/en/watches', from: '/en/business', press: nav('/watches'), content: { css: real('a.discovery-card-link') } },
  { id: 'search', area: 'Browse', name: 'Search, from Watches', route: '/search', path: '/en/search', from: '/en/watches', press: nav('/search'), back: nav('/watches'), content: { css: real('a.discovery-card-link') } },
  { id: 'watch', area: 'Browse', name: 'A watch, from its card', route: '/watches/[id]', path: '{listing}', from: '/en/watches', back: nav('/watches'), content: { css: real('.discovery-detail-copy .discovery-sale') } },
  { id: 'seller', area: 'Browse', name: 'A seller\'s profile, by its address', route: '/sellers/[id]', path: '/en/sellers/{seller}', open: 'address', content: { css: real('.bt-card .bt-heading:not(:has(.bt-shape-line))') } },
  { id: 'business', area: 'Business', name: 'Business, from Watches', route: '/business', path: '/en/business', from: '/en/watches', press: nav('/business'), back: nav('/watches'), content: { css: real('.business-content') } },
  { id: 'services', area: 'Services', name: 'Services, from Business', route: '/services', path: '/en/services', from: '/en/business', press: nav('/services'), back: nav('/business'), content: { css: real('.directory-columns') } },
];

/** The routes 4d's acceptance holds to every cell passing. */
export const ACCEPTANCE = ['/watches', '/search', '/watches/[id]', '/sellers/[id]', '/business', '/services'];

const BATCH = 'its row comes with the page batch that moves it onto the foundation';
const SIGNED_IN = 'a signed-in page: its row comes with its page batch, once the walk signs its people in';

/** Pages of the app that have no row, each with the reason. */
export const NO_ROW = {
  '/': 'only sends the reader on to Watches in their language, which has its row',
  '/internal/components': 'an internal example page; nothing on the site leads to it',
  '/internal/page': 'an internal example page; nothing on the site leads to it',
  '/about': BATCH,
  '/auction-policy': BATCH,
  '/help': BATCH,
  '/image-credits': BATCH,
  '/prices': BATCH,
  '/customize': BATCH,
  '/passports/[passport_id]': BATCH,
  '/account': SIGNED_IN,
  '/account/security': SIGNED_IN,
  '/brand-quotes': SIGNED_IN,
  '/business-intake': SIGNED_IN,
  '/business/contacts': SIGNED_IN,
  '/business/customizations': SIGNED_IN,
  '/business/job-changes': SIGNED_IN,
  '/business/membership': SIGNED_IN,
  '/business/review-history': SIGNED_IN,
  '/business/work': SIGNED_IN,
  '/buyer': SIGNED_IN,
  '/buyer/auctions/[listingId]': SIGNED_IN,
  '/buying': SIGNED_IN,
  '/cancellations': SIGNED_IN,
  '/care/cleaning': SIGNED_IN,
  '/care/fit': SIGNED_IN,
  '/care/reduction': SIGNED_IN,
  '/checkout': SIGNED_IN,
  '/checkout/[id]': SIGNED_IN,
  '/consent': SIGNED_IN,
  '/custom-requests': SIGNED_IN,
  '/inbox': SIGNED_IN,
  '/offers': SIGNED_IN,
  '/operations/auction-exceptions': SIGNED_IN,
  '/operations/audit': SIGNED_IN,
  '/operations/dashboard': SIGNED_IN,
  '/operations/dashboard/queues/[key]': SIGNED_IN,
  '/operations/inspections': SIGNED_IN,
  '/operations/moderation': SIGNED_IN,
  '/operations/verification': SIGNED_IN,
  '/questions': SIGNED_IN,
  '/repair-quotes': SIGNED_IN,
  '/seller/auctions': SIGNED_IN,
  '/seller/dashboard': SIGNED_IN,
  '/seller/lifecycle': SIGNED_IN,
  '/seller/listings': SIGNED_IN,
  '/seller/listings/[id]': SIGNED_IN,
  '/seller/payout-recipient': SIGNED_IN,
  '/seller/verification': SIGNED_IN,
  '/seller/withdrawals': SIGNED_IN,
  '/settings': SIGNED_IN,
};
