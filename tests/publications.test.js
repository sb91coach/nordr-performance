'use strict';

/**
 * Publications: catalogue validation, generated pages in sync, draft safety,
 * full-page rendering (with clearly fake fixture data, never shipped), and the
 * analytics endpoint's privacy rules.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const build = require('../scripts/build-publications');
const eventApi = require('../api/publications/event');

const root = path.join(__dirname, '..');
let failed = 0;
function assert(cond, msg) {
  if (!cond) { failed += 1; console.error('FAIL:', msg); } else { console.log('ok:', msg); }
}
function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }

// 1. Catalogue + generated files
const data = JSON.parse(read('data/publications.json'));
assert(build.validate(data).length === 0, 'catalogue validates');
let inSync = true;
try { execFileSync(process.execPath, [path.join(root, 'scripts/build-publications.js'), '--check'], { stdio: 'pipe' }); } catch (e) { inSync = false; }
assert(inSync, 'generated publication files are up to date (npm run build:publications)');

const ct = data.publications.find((p) => p.id === 'NP-001');
assert(ct && ct.title === 'Understand the Human. Improve the System.' && ct.subtitle === 'A Practical Philosophy for Human Performance', 'book uses the published title and subtitle');
assert(ct.author === 'Sam Brindle' && ct.pages === 55 && ct.edition === 'First Edition, 2026', 'author, pages and edition recorded');
assert(ct.price === 11.99 && ct.currency === 'GBP', 'price is £11.99 GBP');
assert(ct.purchaseUrl === 'https://payhip.com/b/aw0sn', 'verified Payhip URL');
assert(ct.chapters.length === 6 && ct.chapters[3].title === 'Compounding Trust', 'six chapters, Compounding Trust is Chapter 04');
assert(ct.quotes.length === 14 && ct.figures.length === 6, 'all approved excerpts and six diagrams present');

// 2. Validation rules
function withPub(patch) { return { site: data.site, publications: [Object.assign({}, ct, patch)] }; }
assert(build.validate(withPub({ purchaseUrl: 'https://example.com/buy' })).length > 0, 'rejects a non-Payhip purchase URL');
assert(build.validate(withPub({ purchaseUrl: 'http://payhip.com/b/abc' })).length > 0, 'rejects a non-https purchase URL');
assert(build.validate(withPub({ cover: null })).length > 0, 'cannot publish without a cover');
assert(build.validate(withPub({ payhipEmbed: true, payhipProductKey: null })).length > 0, 'embed needs a product key');

// 3. Page on disk
const rel = `publications/${ct.slug}/index.html`;
const page = read(rel);
const url = `https://nordrperformance.com/publications/${ct.slug}`;
assert(page.includes('<title>Understand the Human. Improve the System. | Sam Brindle | NORDR Publications</title>'), 'unique page title');
assert(page.includes(`<link rel="canonical" href="${url}">`), 'canonical URL');
assert(!page.includes('noindex'), 'published page is indexable');
assert(page.includes('NORDR PUBLICATIONS | 001') && page.includes('Sam Brindle | First Edition, 2026'), 'series and byline');
assert(page.includes('55 pages') && page.includes('£11.99'), 'pages and price shown');
assert(/<a href="\/publications\/" aria-current="page">Publications<\/a>/.test(page), 'nav marks Publications as current');
assert((page.match(/href="https:\/\/payhip\.com\/b\/aw0sn"[^>]*data-track="purchase_click"/g) || []).length >= 3, 'purchase buttons (hero, preview end, closing, sticky) use the Payhip URL');
assert(page.includes('Purchase digital edition') && page.includes('Explore the book'), 'primary and secondary buttons present');
assert(page.includes('data-sticky-cta'), 'persistent purchase bar');
assert(page.includes('og:image" content="https://nordrperformance.com/assets/publications/understand-the-human/cover.jpg"'), 'OG image is the original cover');
assert(page.includes('twitter:card" content="summary_large_image"'), 'large social card');
assert((page.match(/class="pub-chapter-toggle" aria-expanded="false"/g) || []).length === 6, 'six expandable chapter summaries');
assert((page.match(/aria-roledescription="slide"/g) || []).length === ct.quotes.length, 'quotation carousel has every approved excerpt');
ct.quotes.forEach((q) => q.text.forEach((line) => assert(page.includes(line.replace(/&/g, '&amp;')), `excerpt verbatim: ${line.slice(0, 40)}…`)));
assert((page.match(/role="tab"/g) || []).length === 6, 'six diagrams in tabs');
assert(page.includes('data-reader') && (page.match(/data-page="/g) || []).length === ct.preview.pages.length, 'limited preview reader');
['id="about"', 'id="inside"', 'id="excerpts"', 'id="frameworks"', 'id="preview"', 'id="readers"', 'id="author"', 'id="purchase"'].forEach((id) => assert(page.includes(id), `section ${id} rendered`));
assert(page.includes('theme-forest'), 'book colour theme applied');
const ld = JSON.parse(page.match(/<script type="application\/ld\+json">\n([\s\S]*?)\n<\/script>/)[1]);
const types = ld['@graph'].map((n) => n['@type']);
assert(types.includes('Book') && types.includes('Product'), 'Book and Product structured data');
const bookLd = ld['@graph'].find((n) => n['@type'] === 'Book');
assert(bookLd.numberOfPages === 55 && bookLd.alternativeHeadline === ct.subtitle, 'Book data has pages and subtitle');
const offer = ld['@graph'].find((n) => n['@type'] === 'Product').offers;
assert(offer.price === '11.99' && offer.priceCurrency === 'GBP' && offer.url === ct.purchaseUrl, 'Offer uses catalogue price and URL');
assert(!JSON.stringify(ld).match(/aggregateRating|review/i), 'no invented ratings or reviews in structured data');
assert(read('sitemap.xml').includes(url), 'publication in sitemap');
assert(/publications:featured:start -->\n<section class="section pub-feature"/.test(read('index.html')), 'featured on homepage');
assert(read('approach/index.html').includes('pub-context') && read('contact/index.html').includes('pub-context'), 'contextual links on Approach and Contact');

// Assets exist and no manuscript PDF is public
[ct.cover, ct.coverSmall, ct.ogImage].concat(ct.figures.map((f) => f.src), ct.preview.pages.map((p) => p.src)).forEach((src) => {
  assert(fs.existsSync(path.join(root, src)), `asset exists: ${src}`);
});
function walk(dir, out) {
  fs.readdirSync(dir, { withFileTypes: true }).forEach((d) => {
    if (d.name === 'node_modules' || d.name === '.git') return;
    const p = path.join(dir, d.name);
    if (d.isDirectory()) walk(p, out); else out.push(p);
  });
  return out;
}
assert(!walk(root, []).some((f) => /\.pdf$/i.test(f)), 'no PDF files anywhere in the website');
assert(ct.preview.pages.length <= 6, 'preview limited to a few pages');

// Redirects from old slugs
const vercel = JSON.parse(read('vercel.json'));
(ct.redirectFrom || []).forEach((old) => {
  assert((vercel.redirects || []).some((r) => r.source === `/publications/${old}` && r.destination === `/publications/${ct.slug}`), `redirect /publications/${old}`);
});

// 4. Every public page links to Publications in nav and footer
['index.html', 'approach/index.html', 'contact/index.html', 'privacy/index.html', 'system-check/index.html', '404.html'].forEach((f) => {
  assert((read(f).match(/href="\/publications\/"/g) || []).length >= 3, `${f} links to Publications (desktop nav, mobile nav, footer)`);
});

// 5. Draft and embed behaviour
const shell = build.chrome();
const draft = build.publicationPage(data.site, Object.assign({}, ct, { status: 'draft', purchaseUrl: null }), shell);
assert(draft.includes('noindex') && !draft.includes('data-track="purchase_click"'), 'draft without URL is noindex with no purchase button');
const draftLd = build.jsonLdFor(data.site, Object.assign({}, ct, { purchaseUrl: null }));
assert(!draftLd['@graph'].some((n) => n['@type'] === 'Product'), 'no Product/Offer without a verified purchase URL');
const embedded = build.publicationPage(data.site, Object.assign({}, ct, { payhipEmbed: true }), shell);
assert(embedded.includes('payhip-buy-button') && embedded.includes('payhip.com/payhip.js'), 'embedded Payhip checkout when enabled');
assert(!page.includes('payhip.com/payhip.js') || ct.payhipEmbed, 'Payhip script only loaded when embed is enabled');

// 6. Analytics endpoint privacy rules
assert(eventApi.toRow({ event: 'sale_completed' }) === null, 'unknown events rejected (no sale events from the site)');
const row = eventApi.toRow({ event: 'purchase_click', publication_id: 'NP-001', referrer_host: 'linkedin.com', campaign: { utm_source: 'li' }, props: { href: 'https://payhip.com/b/abc?x=1', label: 'Purchase' }, ip: '1.2.3.4', ua: 'x' });
assert(row && row.event_name === 'purchase_click' && row.outbound_host === 'payhip.com', 'purchase click stored as intent with outbound host');
assert(!('ip' in row) && !('ua' in row) && !JSON.stringify(row).includes('1.2.3.4'), 'no IP or user agent stored');

function fakeRes() {
  return { statusCode: 0, headers: {}, body: '', setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b || ''; } };
}
delete process.env.PUBLICATION_EVENTS_ENABLED;
const res = fakeRes();
eventApi({ method: 'POST', headers: {}, body: { event: 'publication_view' } }, res).then(() => {
  assert(res.statusCode === 202 && JSON.parse(res.body).stored === false, 'endpoint stores nothing while disabled');
  if (failed) { console.error(`\n${failed} publications check(s) failed`); process.exit(1); }
  console.log('\nAll publications checks passed.');
});
