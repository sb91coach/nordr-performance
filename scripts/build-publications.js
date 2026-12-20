#!/usr/bin/env node
'use strict';

/**
 * Builds the NORDR publications pages from the central catalogue in
 * data/publications.json.
 *
 *   node scripts/build-publications.js          write pages, homepage feature and sitemap
 *   node scripts/build-publications.js --check  exit 1 if any generated file is out of date
 *
 * Generated:
 *   publications/index.html
 *   publications/<slug>/index.html
 *   index.html, approach/index.html, contact/index.html  (between publications:* markers only)
 *   sitemap.xml
 *
 * The site is static HTML on Vercel with no build step, so generated files are committed.
 * Header and footer are copied from index.html so navigation stays in one place.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CHECK = process.argv.includes('--check');

const STATIC_PAGES = [
  { loc: '/', file: 'index.html' },
  { loc: '/coaching', file: 'coaching/index.html' },
  { loc: '/consultancy', file: 'consultancy/index.html' },
  { loc: '/consultancy/workforce-wellbeing', file: 'consultancy/workforce-wellbeing/index.html' },
  { loc: '/consultancy/human-performance-consultant', file: 'consultancy/human-performance-consultant/index.html' },
  { loc: '/approach', file: 'approach/index.html' },
  { loc: '/system-check', file: 'system-check/index.html' },
  { loc: '/contact', file: 'contact/index.html' },
  { loc: '/privacy', file: 'privacy/index.html' },
  { loc: '/performance-enquiry', file: 'performance-enquiry/index.html' }
];

const STATUSES = ['draft', 'published', 'archived'];

// ---------------------------------------------------------------- helpers

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function list(value) {
  return Array.isArray(value) ? value.filter(Boolean) : [];
}

function paras(items, cls) {
  return list(items).map((t) => `<p${cls ? ` class="${cls}"` : ''}>${esc(t)}</p>`).join('\n');
}

function formatPrice(pub) {
  if (typeof pub.price !== 'number') return null;
  try {
    return new Intl.NumberFormat('en-GB', { style: 'currency', currency: pub.currency || 'GBP' }).format(pub.price);
  } catch (e) {
    return pub.price.toFixed(2) + ' ' + (pub.currency || '');
  }
}

function absolute(site, url) {
  if (!url) return null;
  if (/^https?:\/\//.test(url)) return url;
  return site.origin.replace(/\/$/, '') + (url.startsWith('/') ? url : '/' + url);
}

function isSafeHttpsUrl(url) {
  try {
    return new URL(url).protocol === 'https:';
  } catch (e) {
    return false;
  }
}

function pageUrl(pub) {
  return `/publications/${pub.slug}`;
}

/** Fields a publication needs before it can be published, with a plain-English name. */
function missingForPublish(pub) {
  const missing = [];
  if (!pub.cover) missing.push('original cover image (cover)');
  if (!pub.purchaseUrl) missing.push('verified Payhip product URL (purchaseUrl)');
  if (!pub.summary && list(pub.description).length === 0) missing.push('approved product description (description / summary)');
  return missing;
}

function summaryOf(pub) {
  return pub.summary || list(pub.description)[0] || null;
}

// ---------------------------------------------------------------- catalogue

function validate(data) {
  const errors = [];
  const seen = new Set();
  data.publications.forEach((pub) => {
    if (!pub.id || !pub.slug || !pub.title) errors.push(`publication needs id, slug and title: ${JSON.stringify(pub).slice(0, 80)}`);
    if (!/^[a-z0-9-]+$/.test(pub.slug || '')) errors.push(`${pub.id}: slug must be lowercase letters, numbers and hyphens`);
    if (seen.has(pub.slug)) errors.push(`${pub.id}: duplicate slug ${pub.slug}`);
    seen.add(pub.slug);
    if (!STATUSES.includes(pub.status)) errors.push(`${pub.id}: status must be one of ${STATUSES.join(', ')}`);
    if (pub.purchaseUrl && !isSafeHttpsUrl(pub.purchaseUrl)) errors.push(`${pub.id}: purchaseUrl must be an https URL`);
    if (pub.purchaseUrl && pub.purchasePlatform === 'Payhip' && !/^https:\/\/(www\.)?payhip\.com\//.test(pub.purchaseUrl)) {
      errors.push(`${pub.id}: purchaseUrl must be a payhip.com address when purchasePlatform is Payhip`);
    }
    if (list(pub.redirectFrom).some((r) => !/^[a-z0-9-]+$/.test(r))) errors.push(`${pub.id}: redirectFrom entries must be slugs`);
    if (pub.payhipEmbed && !pub.payhipProductKey) errors.push(`${pub.id}: payhipEmbed needs payhipProductKey`);
    if (pub.status === 'published') {
      const missing = missingForPublish(pub);
      if (missing.length) errors.push(`${pub.id}: cannot be published without ${missing.join(', ')}`);
    }
  });
  return errors;
}

function loadCatalogue() {
  const data = JSON.parse(read('data/publications.json'));
  const errors = validate(data);
  if (errors.length) {
    console.error(errors.map((e) => 'catalogue error: ' + e).join('\n'));
    process.exit(1);
  }
  return data;
}

// ---------------------------------------------------------------- shared chrome

function chrome() {
  const home = read('index.html');
  const header = home.match(/<header class="topbar">[\s\S]*?<\/header>/)[0];
  const footer = home.match(/<footer class="site-footer">[\s\S]*?<\/footer>/)[0];
  return { header, footer };
}

function navFor(header, currentHref) {
  return header
    .replace(/ aria-current="page"/g, '')
    .replace(new RegExp(`(<a href="${currentHref}")(>)`, 'g'), '$1 aria-current="page"$2');
}

function head(site, opts) {
  const ogImage = absolute(site, opts.image) || absolute(site, '/assets/logo.png');
  const largeImage = Boolean(opts.image);
  return `<!DOCTYPE html>
<html lang="en-GB">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<!-- Generated by scripts/build-publications.js from data/publications.json. Do not edit by hand. -->
<title>${esc(opts.title)}</title>
<meta name="description" content="${esc(opts.description)}">
${opts.noindex ? '<meta name="robots" content="noindex, nofollow">\n' : ''}<link rel="canonical" href="${esc(absolute(site, opts.path))}">
<meta property="og:type" content="${opts.ogType || 'website'}">
<meta property="og:site_name" content="NORDR Performance">
<meta property="og:title" content="${esc(opts.title)}">
<meta property="og:description" content="${esc(opts.description)}">
<meta property="og:url" content="${esc(absolute(site, opts.path))}">
<meta property="og:image" content="${esc(ogImage)}">
${opts.image && opts.imageAlt ? `<meta property="og:image:alt" content="${esc(opts.imageAlt)}">\n` : ''}<meta name="twitter:card" content="${largeImage ? 'summary_large_image' : 'summary'}">
<meta name="twitter:title" content="${esc(opts.title)}">
<meta name="twitter:description" content="${esc(opts.description)}">
<meta name="twitter:image" content="${esc(ogImage)}">
<link rel="icon" type="image/png" href="/assets/favicon.png">
<link rel="apple-touch-icon" href="/assets/apple-touch-icon.png">
<link rel="stylesheet" href="/assets/site.css">
<link rel="stylesheet" href="/assets/publications.css">
${opts.jsonLd ? `<script type="application/ld+json">\n${JSON.stringify(opts.jsonLd, null, 2).replace(/</g, '\\u003c')}\n</script>\n` : ''}</head>`;
}

function bodyOpen(site, pub) {
  const attrs = [];
  if (pub) attrs.push(`data-publication-id="${esc(pub.id)}"`, `data-publication-slug="${esc(pub.slug)}"`);
  return `<body class="pub-page${pub && pub.theme ? ' theme-' + esc(pub.theme) : ''}"${attrs.length ? ' ' + attrs.join(' ') : ''}>
<div class="scroll-progress" id="scrollProgress"></div>
<div class="edge-rail">Nordr Performance — Direction Through Understanding</div>
`;
}

function pageEnd(footer, extraScripts) {
  return `${footer}
<script src="/assets/analytics.js"></script>
<script src="/assets/site.js"></script>
<script src="/assets/publications.js"></script>
${extraScripts || ''}</body>
</html>
`;
}

// ---------------------------------------------------------------- components

function coverImage(pub, opts) {
  if (!pub.cover) return '';
  const o = opts || {};
  const src = o.small && pub.coverSmall ? pub.coverSmall : pub.cover;
  const size = pub.coverWidth && pub.coverHeight ? ` width="${pub.coverWidth}" height="${pub.coverHeight}"` : '';
  return `<img class="pub-cover-img" src="${esc(src)}" alt="${o.decorative ? '' : esc(pub.coverAlt || `Front cover of ${pub.title}`)}"${size}${o.eager ? ' fetchpriority="high"' : ' loading="lazy"'}>`;
}

function purchaseButton(pub, label, opts) {
  if (!pub.purchaseUrl) return '';
  const o = opts || {};
  const embed = pub.payhipEmbed && pub.payhipProductKey;
  const cls = `btn ${o.variant || 'btn-primary'}${o.compact ? ' compact' : ''}${embed ? ' payhip-buy-button' : ''}`;
  const embedAttrs = embed ? ` data-product="${esc(pub.payhipProductKey)}" data-theme="none"` : '';
  return `<a class="${cls}" href="${esc(pub.purchaseUrl)}" rel="noopener" data-track="purchase_click" data-placement="${esc(o.placement || 'page')}" data-outbound="payhip"${embedAttrs}><span>${esc(label)}</span></a>`;
}

function priceLine(pub) {
  const price = formatPrice(pub);
  const bits = [];
  if (pub.pages) bits.push(`<span>${esc(pub.pages)} pages</span>`);
  if (pub.format) bits.push(`<span>${esc(pub.format)}${pub.fileFormat ? ` (${esc(pub.fileFormat)})` : ''}</span>`);
  if (price) bits.push(`<span class="pub-price">${esc(price)}</span>`);
  return bits.length ? `<p class="pub-meta">${bits.join('<span class="pub-meta-sep" aria-hidden="true">|</span>')}</p>` : '';
}

function bylineText(pub) {
  return [pub.author, pub.edition].filter(Boolean).join(' | ');
}

function featureBlock(pub, variant) {
  const url = pageUrl(pub);
  const summary = summaryOf(pub);
  if (variant === 'context') {
    return `<section class="section tight pub-context" aria-labelledby="pub-context-${esc(pub.slug)}">
  <div class="wrap">
    <div class="pub-context-inner">
      ${pub.cover ? `<a class="pub-context-cover" href="${url}" tabindex="-1" aria-hidden="true">${coverImage(pub, { small: true, decorative: true })}</a>` : ''}
      <div>
        <p class="eyebrow">${esc(pub.series || 'NORDR Publications')}</p>
        <h2 id="pub-context-${esc(pub.slug)}" class="pub-context-title">${esc(pub.title)}</h2>
        ${summary ? `<p>${esc(summary)}</p>` : ''}
        <a class="btn btn-outline compact" href="${url}" data-track="publication_feature_click"><span>Read about the book</span></a>
      </div>
    </div>
  </div>
</section>`;
  }
  return `<section class="section pub-feature" aria-labelledby="pub-feature-${esc(pub.slug)}">
  <div class="wrap">
    <div class="pub-feature-grid">
      ${pub.cover ? `<a class="pub-feature-cover" href="${url}" tabindex="-1" aria-hidden="true">${coverImage(pub, { small: true, decorative: true })}</a>` : ''}
      <div class="pub-feature-copy">
        <p class="eyebrow">${esc(pub.series || 'NORDR Publications')}</p>
        <h2 id="pub-feature-${esc(pub.slug)}">${esc(pub.title)}</h2>
        ${pub.subtitle ? `<p class="pub-feature-subtitle">${esc(pub.subtitle)}</p>` : ''}
        <p class="pub-byline">${esc(bylineText(pub))}</p>
        ${pub.lead || summary ? `<p class="lede">${esc(pub.lead || summary)}</p>` : ''}
        ${priceLine(pub)}
        <div class="btn-row">
          <a class="btn btn-primary" href="${url}" data-track="publication_feature_click"><span>Explore the book</span></a>
        </div>
      </div>
    </div>
  </div>
</section>`;
}

// ---------------------------------------------------------------- structured data

function jsonLdFor(site, pub) {
  const url = absolute(site, pageUrl(pub));
  const author = { '@type': 'Person', name: pub.author };
  const book = {
    '@type': 'Book',
    '@id': url + '#book',
    name: pub.title,
    author,
    url,
    inLanguage: pub.language || 'en-GB',
    publisher: { '@type': 'Organization', name: 'NORDR Performance', url: site.origin }
  };
  if (pub.subtitle) book.alternativeHeadline = pub.subtitle;
  const summary = summaryOf(pub);
  if (summary) book.description = summary;
  if (pub.cover) book.image = absolute(site, pub.ogImage || pub.cover);
  if (/digital/i.test(pub.format || '')) book.bookFormat = 'https://schema.org/EBook';
  if (pub.pages) book.numberOfPages = pub.pages;
  if (pub.edition) book.bookEdition = pub.edition;
  if (pub.isbn) book.isbn = pub.isbn;
  if (pub.datePublished) book.datePublished = pub.datePublished;

  const graph = [book];
  if (pub.purchaseUrl && typeof pub.price === 'number') {
    const offer = {
      '@type': 'Offer',
      price: pub.price.toFixed(2),
      priceCurrency: pub.currency || 'GBP',
      url: pub.purchaseUrl,
      availability: 'https://schema.org/InStock',
      seller: { '@type': 'Person', name: pub.author }
    };
    const product = {
      '@type': 'Product',
      '@id': url + '#product',
      name: `${pub.title} (${pub.format || 'Book'})`,
      sku: pub.id,
      brand: { '@type': 'Brand', name: 'NORDR Performance' },
      offers: offer,
      subjectOf: { '@id': book['@id'] }
    };
    if (summary) product.description = summary;
    if (pub.cover) product.image = absolute(site, pub.ogImage || pub.cover);
    book.offers = offer;
    graph.push(product);
  }
  graph.push({
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: site.origin + '/' },
      { '@type': 'ListItem', position: 2, name: 'Publications', item: absolute(site, '/publications') },
      { '@type': 'ListItem', position: 3, name: pub.title, item: url }
    ]
  });
  return { '@context': 'https://schema.org', '@graph': graph };
}

// ---------------------------------------------------------------- publication page sections

function sectionHead(eyebrow, title, id) {
  return `<p class="eyebrow">${esc(eyebrow)}</p>
    <h2 id="${id}">${esc(title)}</h2>`;
}

function aboutSection(pub) {
  const description = list(pub.description);
  if (!description.length) return '';
  const [first, ...rest] = description;
  return `<section class="section pub-about" id="about" aria-labelledby="about-title">
  <div class="wrap">
    <div class="pub-editorial">
      <div class="pub-editorial-head">
        ${sectionHead('About the book', 'About the book', 'about-title')}
      </div>
      <div class="pub-editorial-body">
        <p class="pub-lead reveal-on-scroll">${esc(first)}</p>
        ${rest.map((t) => `<p class="reveal-on-scroll">${esc(t)}</p>`).join('\n        ')}
      </div>
    </div>
  </div>
</section>`;
}

function figureFor(pub, chapterNumber) {
  return list(pub.figures).find((f) => f.chapter === chapterNumber);
}

function figureId(fig) {
  return 'figure-' + fig.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function chaptersSection(pub) {
  const chapters = list(pub.chapters);
  if (!chapters.length) return '';
  return `<section class="section pub-inside" id="inside" aria-labelledby="inside-title">
  <div class="wrap">
    <div class="pub-section-head">
      ${sectionHead('Inside the book', 'Six chapters', 'inside-title')}
      <button class="pub-text-button" type="button" data-accordion-all aria-controls="chapter-list">Expand all</button>
    </div>
    <ol class="pub-chapters" id="chapter-list" data-accordion>
      ${chapters.map((c) => {
    const fig = figureFor(pub, c.number);
    const quoteCount = list(pub.quotes).filter((q) => q.chapter === c.number).length;
    return `<li class="pub-chapter${c.framework ? ' is-framework' : ''} reveal-on-scroll">
        <h3 class="pub-chapter-heading">
          <button type="button" class="pub-chapter-toggle" aria-expanded="false" aria-controls="chapter-${esc(c.number)}-panel" id="chapter-${esc(c.number)}-button" data-chapter="${esc(c.number)}">
            <span class="pub-chapter-num">${esc(c.number)}</span>
            <span class="pub-chapter-title">${esc(c.title)}${c.framework ? '<span class="pub-chapter-tag">Central framework</span>' : ''}</span>
            <span class="pub-chapter-icon" aria-hidden="true"></span>
          </button>
        </h3>
        <div class="pub-chapter-panel" id="chapter-${esc(c.number)}-panel" role="region" aria-labelledby="chapter-${esc(c.number)}-button" hidden>
          <p>${esc(c.summary)}</p>
          <p class="pub-chapter-links">
            ${fig ? `<a href="#${figureId(fig)}" data-figure-link="${figureId(fig)}">Diagram: ${esc(fig.title)}</a>` : ''}
            ${quoteCount ? `<a href="#excerpts" data-quote-chapter="${esc(c.number)}">${quoteCount} selected excerpt${quoteCount > 1 ? 's' : ''}</a>` : ''}
          </p>
        </div>
      </li>`;
  }).join('\n      ')}
    </ol>
  </div>
</section>`;
}

function quotesSection(pub) {
  const quotes = list(pub.quotes);
  if (!quotes.length) return '';
  const total = quotes.length;
  return `<section class="section pub-quotes" id="excerpts" aria-labelledby="excerpts-title">
  <div class="wrap">
    ${sectionHead('Selected excerpts', 'In the author\u2019s words', 'excerpts-title')}
    <div class="pub-carousel" data-carousel aria-roledescription="carousel" aria-label="Selected excerpts from ${esc(pub.title)}">
      <div class="pub-carousel-viewport">
        ${quotes.map((q, i) => `<figure class="pub-slide${i === 0 ? ' is-active' : ''}" role="group" aria-roledescription="slide" aria-label="${i + 1} of ${total}" data-slide="${i}" data-chapter="${esc(q.chapter)}"${i === 0 ? '' : ' hidden'}>
          <p class="pub-slide-theme">${esc(q.theme)}</p>
          <blockquote class="pub-slide-quote">${list(q.text).map((t) => `<p>${esc(t)}</p>`).join('')}</blockquote>
          <figcaption class="pub-slide-source">Chapter ${esc(q.chapter)} | Page ${esc(q.page)}</figcaption>
        </figure>`).join('\n        ')}
      </div>
      <div class="pub-carousel-controls">
        <button type="button" class="pub-icon-button" data-carousel-prev aria-label="Previous excerpt"><span aria-hidden="true">&#8592;</span></button>
        <p class="pub-carousel-count" aria-live="polite"><span data-carousel-index>1</span> / ${total}</p>
        <button type="button" class="pub-icon-button" data-carousel-next aria-label="Next excerpt"><span aria-hidden="true">&#8594;</span></button>
      </div>
      <div class="pub-carousel-dots" role="group" aria-label="Choose an excerpt">
        ${quotes.map((q, i) => `<button type="button" class="pub-dot" data-carousel-dot="${i}" aria-label="Excerpt ${i + 1}: ${esc(q.theme)}"${i === 0 ? ' aria-current="true"' : ''}></button>`).join('')}
      </div>
    </div>
  </div>
</section>`;
}

function figuresSection(pub) {
  const figures = list(pub.figures);
  if (!figures.length) return '';
  return `<section class="section pub-figures" id="frameworks" aria-labelledby="frameworks-title">
  <div class="wrap">
    ${sectionHead('Frameworks from the book', 'Six ways of seeing the system', 'frameworks-title')}
    <div class="pub-tabs" data-tabs>
      <div class="pub-tablist" role="tablist" aria-label="Diagrams from the book">
        ${figures.map((f, i) => `<button type="button" role="tab" id="${figureId(f)}-tab" aria-controls="${figureId(f)}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}"><span class="pub-tab-num">${esc(f.chapter)}</span>${esc(f.title)}</button>`).join('\n        ')}
      </div>
      ${figures.map((f, i) => `<div class="pub-tabpanel" role="tabpanel" id="${figureId(f)}" aria-labelledby="${figureId(f)}-tab" tabindex="0"${i === 0 ? '' : ' hidden'}>
        <figure class="pub-figure">
          <button type="button" class="pub-figure-zoom" data-zoom="${esc(f.src)}" data-zoom-alt="${esc(f.alt)}" aria-label="Enlarge diagram: ${esc(f.title)}">
            <img src="${esc(f.src)}" alt="${esc(f.alt)}" width="${f.width}" height="${f.height}" loading="lazy">
          </button>
          <figcaption>
            <p class="pub-figure-chapter">Chapter ${esc(f.chapter)}</p>
            <h3 class="pub-figure-title">${esc(f.title)}</h3>
            <p>${esc(f.caption)}</p>
          </figcaption>
        </figure>
      </div>`).join('\n      ')}
    </div>
  </div>
</section>`;
}

function previewSection(pub) {
  const pages = list((pub.preview || {}).pages);
  if (!pages.length) return '';
  return `<section class="section pub-preview" id="preview" aria-labelledby="preview-title">
  <div class="wrap">
    <div class="pub-preview-grid">
      <div class="pub-preview-intro">
        ${sectionHead('Look inside', 'Preview the opening pages', 'preview-title')}
        <p>A short preview of the published edition. The full ${esc(pub.pages || '')}-page book is available as a digital edition.</p>
        <ol class="pub-preview-thumbs" aria-label="Preview pages">
          ${pages.map((p, i) => `<li><button type="button" data-preview-goto="${i}"${i === 0 ? ' aria-current="true"' : ''}>${esc(p.label || `Page ${i + 1}`)}</button></li>`).join('\n          ')}
        </ol>
      </div>
      <div class="pub-reader" data-reader aria-roledescription="page viewer" aria-label="Book preview">
        <div class="pub-reader-stage">
          ${pages.map((p, i) => `<img class="pub-reader-page${i === 0 ? ' is-active' : ''}" src="${esc(p.src)}" alt="Preview page: ${esc(p.label || `page ${i + 1}`)} from ${esc(pub.title)}" width="${p.width}" height="${p.height}" loading="lazy" data-page="${i}"${i === 0 ? '' : ' hidden'}>`).join('\n          ')}
          <div class="pub-reader-end" data-reader-end hidden>
            <p class="pub-reader-end-title">End of preview</p>
            <p>Continue reading in the digital edition.</p>
            ${purchaseButton(pub, 'Purchase digital edition', { placement: 'preview_end' })}
          </div>
        </div>
        <div class="pub-carousel-controls">
          <button type="button" class="pub-icon-button" data-reader-prev aria-label="Previous page"><span aria-hidden="true">&#8592;</span></button>
          <p class="pub-carousel-count" aria-live="polite" data-reader-status>${esc(pages[0].label || 'Page 1')} (1 of ${pages.length})</p>
          <button type="button" class="pub-icon-button" data-reader-next aria-label="Next page"><span aria-hidden="true">&#8594;</span></button>
        </div>
      </div>
    </div>
  </div>
</section>`;
}

function readershipSection(pub) {
  const r = pub.readership || {};
  const groups = list(r.groups);
  if (!groups.length) return '';
  return `<section class="section pub-readers" id="readers" aria-labelledby="readers-title">
  <div class="wrap">
    ${sectionHead('Who this book is for', 'Who this book is for', 'readers-title')}
    ${r.intro ? `<p class="lede">${esc(r.intro)}</p>` : ''}
    <ul class="pub-reader-list">
      ${groups.map((g) => `<li class="reveal-on-scroll">${esc(g)}</li>`).join('\n      ')}
    </ul>
    ${r.closing ? `<p class="pub-readers-closing">${esc(r.closing)}</p>` : ''}
  </div>
</section>`;
}

function authorSection(site) {
  const a = site.author || {};
  const links = site.links || {};
  return `<section class="section pub-author" id="author" aria-labelledby="author-title">
  <div class="wrap">
    <div class="pub-author-grid${a.photo ? '' : ' no-photo'}">
      ${a.photo ? `<figure class="pub-author-photo"><img src="${esc(a.photo)}" alt="${esc(a.photoAlt || a.name)}" loading="lazy"></figure>` : ''}
      <div>
        ${sectionHead('About the author', [a.name, a.credentials].filter(Boolean).join(' '), 'author-title')}
        <div class="pub-author-bio">${paras(a.bio)}</div>
        <ul class="pub-link-list">
          ${links.about ? `<li><a href="${esc(links.about)}">About NORDR Performance</a></li>` : ''}
          ${links.coaching ? `<li><a href="${esc(links.coaching)}" data-track="coaching_enquiry_click">Individual performance coaching</a></li>` : ''}
          ${links.consultancy ? `<li><a href="${esc(links.consultancy)}" data-track="consultancy_enquiry_click">Organisational consultancy</a></li>` : ''}
          ${a.linkedinUrl ? `<li><a href="${esc(a.linkedinUrl)}" rel="noopener me" target="_blank" data-track="linkedin_click">LinkedIn<span class="sr-only"> (opens in a new tab)</span></a></li>` : ''}
        </ul>
      </div>
    </div>
  </div>
</section>`;
}

function servicesSection(site) {
  const links = site.links || {};
  return `<section class="section tight pub-services" aria-labelledby="services-title">
  <div class="wrap">
    <p class="eyebrow">NORDR Performance</p>
    <h2 id="services-title" class="pub-services-title">Working with NORDR</h2>
    <div class="pub-services-grid">
      <div>
        <h3>Individual performance coaching</h3>
        <p>Structured coaching for individuals preparing for demanding environments.</p>
        <a class="pub-text-link" href="${esc(links.coaching || '/contact/')}" data-track="coaching_enquiry_click">Enquire about coaching</a>
      </div>
      <div>
        <h3>Organisational consultancy</h3>
        <p>Understanding how people, systems and evidence connect to the outcomes that matter.</p>
        <a class="pub-text-link" href="${esc(links.consultancy || '/contact/')}" data-track="consultancy_enquiry_click">Discuss an organisational objective</a>
      </div>
    </div>
  </div>
</section>`;
}

function closingSection(pub) {
  if (!pub.purchaseUrl) return '';
  const lines = list(pub.closingLines);
  return `<section class="section pub-closing" id="purchase" aria-labelledby="closing-title">
  <div class="wrap">
    <div class="pub-closing-inner">
      ${lines.length ? `<p class="pub-closing-lines">${lines.map(esc).join('<br>')}</p>` : ''}
      <h2 id="closing-title" class="sr-only">Purchase ${esc(pub.title)}</h2>
      ${pub.cover ? `<div class="pub-closing-cover">${coverImage(pub, { small: true, decorative: true })}</div>` : ''}
      <p class="pub-closing-title">${esc(pub.title)}</p>
      ${pub.subtitle ? `<p class="pub-feature-subtitle">${esc(pub.subtitle)}</p>` : ''}
      ${priceLine(pub)}
      <div class="btn-row">${purchaseButton(pub, 'Purchase digital edition', { placement: 'closing' })}</div>
      <p class="small pub-secure-note">Payment and download are handled by ${esc(pub.purchasePlatform || 'the publisher')}. NORDR Performance does not see or store card details.</p>
      ${pub.copyright ? `<p class="small pub-copyright">${esc(pub.copyright)}</p>` : ''}
    </div>
  </div>
</section>`;
}

function stickyBar(pub) {
  if (!pub.purchaseUrl) return '';
  return `<aside class="pub-sticky" data-sticky-cta aria-label="Purchase">
  <div class="pub-sticky-inner">
    <p class="pub-sticky-title"><span>${esc(pub.title)}</span> <span class="pub-sticky-price">${esc(formatPrice(pub) || '')}</span></p>
    ${purchaseButton(pub, 'Purchase', { compact: true, placement: 'sticky' })}
  </div>
</aside>`;
}

function lightbox() {
  return `<dialog class="pub-lightbox" data-lightbox aria-label="Enlarged diagram">
  <form method="dialog"><button class="pub-icon-button pub-lightbox-close" aria-label="Close enlarged diagram"><span aria-hidden="true">&#215;</span></button></form>
  <img alt="" data-lightbox-img>
</dialog>`;
}

function publicationPage(site, pub, shell) {
  const summary = summaryOf(pub);
  const price = formatPrice(pub);
  const description = summary
    ? summary.length > 158 ? summary.slice(0, 155).replace(/\s+\S*$/, '') + '…' : summary
    : `${pub.title} by ${pub.author}. ${pub.format || 'Publication'} from NORDR Performance${price ? `, ${price}` : ''}.`;
  const draft = pub.status !== 'published';
  const embed = pub.purchaseUrl && pub.payhipEmbed && pub.payhipProductKey;
  const exploreTarget = list(pub.description).length ? '#about' : list(pub.chapters).length ? '#inside' : '#author';

  const hero = `<section class="pub-hero${pub.cover ? '' : ' no-cover'}" aria-labelledby="pub-title" data-hero>
  <div class="wrap">
    <nav class="pub-crumbs" aria-label="Breadcrumb"><a href="/publications">Publications</a><span aria-hidden="true">/</span><span aria-current="page">${esc(pub.shortTitle || pub.title)}</span></nav>
    <div class="pub-hero-grid">
      <div class="pub-hero-copy">
        <p class="eyebrow reveal">${esc(pub.series || 'NORDR Publications')}</p>
        <h1 id="pub-title" class="pub-title reveal d1">${esc(pub.title)}</h1>
        ${pub.subtitle ? `<p class="pub-subtitle reveal d1">${esc(pub.subtitle)}</p>` : ''}
        <p class="pub-byline reveal d2">${esc(bylineText(pub))}</p>
        <hr class="rule reveal d2">
        ${pub.lead || summary ? `<p class="lede reveal d2">${esc(pub.lead || summary)}</p>` : ''}
        <div class="reveal d2">${priceLine(pub)}</div>
        <div class="btn-row reveal d3">
          ${purchaseButton(pub, 'Purchase digital edition', { placement: 'hero' })}
          <a class="btn btn-outline" href="${exploreTarget}" data-track="explore_click"><span>Explore the book</span></a>
        </div>
        ${pub.purchaseUrl ? `<p class="small pub-secure-note reveal d3">Secure checkout and download via ${esc(pub.purchasePlatform || 'the publisher')}.</p>` : `<p class="small pub-secure-note reveal d3">Purchase link to be confirmed.</p>`}
      </div>
      ${pub.cover ? `<div class="pub-hero-cover reveal d2" data-tilt><div class="pub-cover-frame">${coverImage(pub, { eager: true })}</div></div>` : ''}
    </div>
  </div>
</section>`;

  return [
    head(site, {
      title: `${pub.title} | ${pub.author} | NORDR Publications`,
      description,
      path: pageUrl(pub),
      image: pub.ogImage || pub.cover,
      imageAlt: pub.coverAlt,
      ogType: 'book',
      noindex: draft,
      jsonLd: jsonLdFor(site, pub)
    }),
    bodyOpen(site, pub),
    navFor(shell.header, '/publications'),
    '',
    `<main id="main">`,
    hero,
    aboutSection(pub),
    chaptersSection(pub),
    quotesSection(pub),
    figuresSection(pub),
    previewSection(pub),
    readershipSection(pub),
    authorSection(site),
    closingSection(pub),
    servicesSection(site),
    `</main>`,
    stickyBar(pub),
    list(pub.figures).length ? lightbox() : '',
    pageEnd(shell.footer, embed ? '<script src="https://payhip.com/payhip.js" defer></script>\n' : '')
  ].filter((part) => part !== '').join('\n');
}

// ---------------------------------------------------------------- index page

function indexPage(site, pubs, shell) {
  const visible = pubs.filter((p) => p.status !== 'archived');
  const cards = visible.map((pub) => {
    const summary = summaryOf(pub);
    return `<li class="pub-card reveal-on-scroll">
        <a class="pub-card-link" href="${pageUrl(pub)}" data-track="publication_card_click">
          ${pub.cover ? `<span class="pub-card-cover">${coverImage(pub, { small: true, decorative: true })}</span>` : ''}
          <span class="pub-card-body">
            <span class="pub-card-series">${esc(pub.series || pub.type || '')}</span>
            <span class="pub-card-title">${esc(pub.title)}</span>
            ${pub.subtitle ? `<span class="pub-card-subtitle">${esc(pub.subtitle)}</span>` : ''}
            <span class="pub-card-author">${esc(pub.author)}</span>
            ${summary ? `<span class="pub-card-summary">${esc(summary)}</span>` : ''}
            <span class="pub-card-meta">${esc([pub.type, pub.format, formatPrice(pub)].filter(Boolean).join(' / '))}</span>
          </span>
        </a>
      </li>`;
  });
  return [
    head(site, {
      title: 'Publications | NORDR Performance',
      description: 'Books, research reports and practical resources from NORDR Performance on human performance, practitioner judgement and performance systems.',
      path: '/publications',
      noindex: !visible.some((p) => p.status === 'published')
    }),
    bodyOpen(site, null),
    navFor(shell.header, '/publications'),
    '',
    `<main id="main">
<section class="page-hero">
  <div class="wrap">
    <p class="eyebrow reveal">NORDR Publications</p>
    <h1 class="reveal d1" style="font-size:clamp(34px,5.5vw,58px);">Publications</h1>
    <hr class="rule reveal d2">
    <p class="lede reveal d2">Books, research reports and practical resources from NORDR Performance.</p>
  </div>
</section>
<section class="section" style="padding-top:0; border-top:none;">
  <div class="wrap">
    <ul class="pub-card-list">
      ${cards.join('\n      ')}
    </ul>
  </div>
</section>
</main>`,
    pageEnd(shell.footer)
  ].join('\n');
}

// ---------------------------------------------------------------- markers + sitemap

function replaceMarker(html, name, inner) {
  const re = new RegExp(`(<!-- publications:${name}:start -->\\n)[\\s\\S]*?(<!-- publications:${name}:end -->)`);
  if (!re.test(html)) throw new Error(`marker publications:${name} not found`);
  return html.replace(re, `$1${inner ? inner + '\n' : ''}$2`);
}

function sitemap(site, pubs) {
  const urls = STATIC_PAGES.filter((p) => fs.existsSync(path.join(ROOT, p.file))).map((p) => p.loc.replace(/\/$/, '') || '/');
  if (pubs.some((p) => p.status === 'published')) urls.push('/publications');
  pubs.filter((p) => p.status === 'published').forEach((p) => urls.push(pageUrl(p)));
  return `<?xml version="1.0" encoding="UTF-8"?>
<!-- Generated by scripts/build-publications.js. -->
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${esc(site.origin + (u === '/' ? '/' : u))}</loc></url>`).join('\n')}
</urlset>
`;
}

// ---------------------------------------------------------------- main

function build() {
  const data = loadCatalogue();
  const site = data.site;
  const pubs = data.publications;
  const shell = chrome();
  const outputs = new Map();

  pubs.filter((p) => p.status !== 'archived').forEach((pub) => {
    outputs.set(`publications/${pub.slug}/index.html`, publicationPage(site, pub, shell));
  });
  outputs.set('publications/index.html', indexPage(site, pubs, shell));

  const featured = pubs.find((p) => p.featured && p.status === 'published');
  outputs.set('index.html', replaceMarker(read('index.html'), 'featured', featured ? featureBlock(featured, 'feature') : ''));
  ['approach/index.html', 'contact/index.html'].forEach((file) => {
    outputs.set(file, replaceMarker(read(file), 'context', featured ? featureBlock(featured, 'context') : ''));
  });
  outputs.set('sitemap.xml', sitemap(site, pubs));

  let stale = 0;
  outputs.forEach((content, rel) => {
    const abs = path.join(ROOT, rel);
    const current = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
    if (current === content) return;
    if (CHECK) {
      stale += 1;
      console.error(`out of date: ${rel}`);
      return;
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
    console.log(`wrote ${rel}`);
  });

  pubs.forEach((pub) => {
    const missing = missingForPublish(pub);
    if (missing.length) console.warn(`note: ${pub.id} ${pub.title} is "${pub.status}" and still needs: ${missing.join('; ')}`);
  });

  if (CHECK && stale) {
    console.error('Run `npm run build:publications` and commit the result.');
    process.exit(1);
  }
}

if (require.main === module) build();

module.exports = { validate, loadCatalogue, missingForPublish, jsonLdFor, formatPrice, publicationPage, indexPage, featureBlock, sitemap, chrome };
