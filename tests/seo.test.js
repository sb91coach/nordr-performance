// SEO checks: every page in the sitemap has a matching canonical URL (no
// trailing slash, because vercel.json redirects those), a unique title and
// description, valid JSON-LD, and internal links that do not redirect.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
let passed = 0;
let failed = 0;
function check(name, fn) {
  try { fn(); passed++; } catch (e) { failed++; console.log(`FAIL: ${name}\n  ${e.message}`); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

const ORIGIN = 'https://nordrperformance.com';
const urls = [...read('sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
const titles = new Map();
const descriptions = new Map();

urls.forEach((url) => {
  const rel = url === ORIGIN + '/' ? 'index.html' : url.slice(ORIGIN.length + 1) + '/index.html';
  const html = read(rel);
  check(`${rel}: canonical and og:url match the sitemap`, () => {
    assert(html.includes(`<link rel="canonical" href="${url}">`), `canonical should be ${url}`);
    assert(html.includes(`<meta property="og:url" content="${url}">`), `og:url should be ${url}`);
  });
  check(`${rel}: title and description present and unique`, () => {
    const title = (html.match(/<title>([^<]+)<\/title>/) || [])[1];
    const desc = (html.match(/<meta name="description" content="([^"]+)"/) || [])[1];
    assert(title && desc, 'missing title or description');
    assert(desc.length <= 230, `description is ${desc.length} characters`);
    assert(!titles.has(title), `title also used by ${titles.get(title)}`);
    assert(!descriptions.has(desc), `description also used by ${descriptions.get(desc)}`);
    titles.set(title, rel);
    descriptions.set(desc, rel);
  });
  check(`${rel}: JSON-LD parses`, () => {
    [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].forEach((m) => JSON.parse(m[1]));
  });
  check(`${rel}: internal links have no trailing slash`, () => {
    const bad = [...html.matchAll(/href="(\/[a-z0-9-/]+\/)(?=["?#])/g)].map((m) => m[1]);
    assert(bad.length === 0, `links that redirect: ${[...new Set(bad)].join(', ')}`);
  });
});

check('organisation pages are in the sitemap', () => {
  ['/consultancy', '/consultancy/workforce-wellbeing', '/consultancy/human-performance-consultant'].forEach((p) => assert(urls.includes(ORIGIN + p), p));
});
check('homepage describes the organisation in JSON-LD', () => {
  assert(/"@type": "ProfessionalService"/.test(read('index.html')), 'ProfessionalService missing');
});

console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
