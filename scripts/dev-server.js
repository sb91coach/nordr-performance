'use strict';

/**
 * Minimal local server for the static site + /api functions, mimicking
 * Vercel's cleanUrls. For local testing only; production runs on Vercel.
 *
 *   node scripts/dev-server.js            # http://localhost:3000
 *   PORT=4000 node scripts/dev-server.js
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT || 3000);
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.json': 'application/json', '.mp4': 'video/mp4', '.webm': 'video/webm'
};

function sendFile(res, file) {
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}

function resolveStatic(urlPath) {
  const clean = path.normalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, '');
  const base = path.join(ROOT, clean);
  if (!base.startsWith(ROOT)) return null;
  const candidates = [base, base + '.html', path.join(base, 'index.html')];
  for (const c of candidates) {
    try { if (fs.statSync(c).isFile()) return c; } catch (e) { /* next */ }
  }
  return null;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/')) {
    const file = path.join(ROOT, url.pathname + '.js');
    if (!file.startsWith(path.join(ROOT, 'api')) || !fs.existsSync(file)) {
      res.writeHead(404); res.end('Not found'); return;
    }
    try {
      const handler = require(file);
      Promise.resolve(handler(req, res)).catch((e) => { console.error(e); res.statusCode = 500; res.end(); });
    } catch (e) {
      console.error(e); res.statusCode = 500; res.end();
    }
    return;
  }
  const file = resolveStatic(url.pathname === '/' ? '/index.html' : url.pathname);
  if (file) { sendFile(res, file); return; }
  res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
  fs.createReadStream(path.join(ROOT, '404.html')).pipe(res);
});

if (require.main === module) {
  server.listen(PORT, () => console.log('NORDR site running at http://localhost:' + PORT));
}

module.exports = server;
