'use strict';

/**
 * Writes client testimonials from data/testimonials.json into the pages, between
 * <!-- testimonials:start --> and <!-- testimonials:end --> markers.
 *
 *   node scripts/build-testimonials.js          write the pages
 *   node scripts/build-testimonials.js --check  exit 1 if a page is out of date
 *
 * The site has no build step on Vercel, so the generated HTML is committed.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PAGES = { home: 'index.html', coaching: 'coaching/index.html' };
const START = '<!-- testimonials:start -->';
const END = '<!-- testimonials:end -->';

function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function load() {
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/testimonials.json'), 'utf8'));
  (data.testimonials || []).forEach((t, i) => {
    if (!t.quote || !t.name) throw new Error('Testimonial ' + (i + 1) + ' needs a quote and a name.');
    (t.pages || []).forEach((p) => { if (!PAGES[p]) throw new Error('Unknown page "' + p + '" in testimonial ' + (i + 1)); });
  });
  return data.testimonials || [];
}

function card(t) {
  const paras = String(t.quote).split(/\n\s*\n/).map((p) => '<p>' + esc(p.trim()) + '</p>').join('');
  return '      <figure class="testimonial">\n' +
    '        <blockquote>' + paras + '</blockquote>\n' +
    '        <figcaption><span class="testimonial-name">' + esc(t.name) + '</span>' +
    (t.role ? '<span class="testimonial-role">' + esc(t.role) + '</span>' : '') + '</figcaption>\n' +
    '      </figure>';
}

function block(list, page) {
  if (!list.length) return START + '\n' + END;
  const inner = '<div class="testimonial-grid' + (list.length === 1 ? ' is-single' : (list.length % 2 === 0 ? ' is-even' : '')) + '">\n' + list.map(card).join('\n') + '\n    </div>';
  if (page === 'home') {
    return START + '\n    <p class="eyebrow testimonial-eyebrow">' + (list.length > 1 ? 'From coaching clients' : 'From a coaching client') + '</p>\n    ' + inner + '\n    ' + END;
  }
  return START + '\n<section class="section" id="testimonials">\n  <div class="wrap">\n    <p class="eyebrow">Client words</p>\n    <h2>What coaching clients say.</h2>\n    ' +
    inner + '\n  </div>\n</section>\n' + END;
}

function build(check) {
  const all = load();
  let stale = [];
  Object.keys(PAGES).forEach((page) => {
    const file = path.join(ROOT, PAGES[page]);
    const html = fs.readFileSync(file, 'utf8');
    const a = html.indexOf(START), b = html.indexOf(END);
    if (a < 0 || b < a) throw new Error(PAGES[page] + ' is missing the testimonials markers.');
    const next = html.slice(0, a) + block(all.filter((t) => (t.pages || []).includes(page)), page) + html.slice(b + END.length);
    if (next !== html) {
      if (check) stale.push(PAGES[page]); else fs.writeFileSync(file, next);
    }
  });
  if (check && stale.length) {
    console.error('Testimonials out of date in: ' + stale.join(', ') + '. Run `npm run build:testimonials` and commit the result.');
    process.exit(1);
  }
  if (check) console.log('Testimonials are up to date.');
}

if (require.main === module) build(process.argv.includes('--check'));
module.exports = { load, block };
