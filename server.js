#!/usr/bin/env node
'use strict';

/**
 * Web UI cho fb-check-bot
 * Dung lai toan bo logic check trong index.js (parseInput / checkTarget / STATUS_META)
 * Khong phu thuoc them package nao ngoai axios + node-telegram-bot-api da co san.
 *
 * Chay:  npm run web    (hoac: node server.js)
 * Mo:    http://localhost:3100
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { checkTarget, splitTargets, STATUS_META, CONFIG } = require('./index.js');

const PORT = Number(process.env.PORT || 3100);
const HOST = process.env.HOST || '0.0.0.0';
const ACCESS_PASSWORD = String(process.env.ACCESS_PASSWORD || '').trim();
const WEB_CONCURRENCY = Math.min(5, Math.max(1, Number(process.env.WEB_CONCURRENCY || CONFIG.concurrency || 3)));
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

/* ------------------------------- helpers ------------------------------- */

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error('JSON khong hop le'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function authed(req, url) {
  if (!ACCESS_PASSWORD) return true;
  const key = req.headers['x-access-key'] || url.searchParams.get('key') || '';
  return String(key) === ACCESS_PASSWORD;
}

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  // chong path traversal
  const full = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!full.startsWith(PUBLIC_DIR)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  fs.readFile(full, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}

/* --------------------------- stream check ----------------------------- */

function publicResult(input, r) {
  const meta = STATUS_META[r.status] || STATUS_META.UNKNOWN;
  return {
    input,
    status: r.status,
    icon: meta.icon,
    label: meta.label,
    verdict: meta.verdict,
    name: r.name || '',
    uid: r.uid || (r.target && r.target.type === 'uid' ? r.target.value : ''),
    url: r.url || '',
    evidence: Array.isArray(r.evidence) ? r.evidence : [],
  };
}

async function handleCheck(req, res, url) {
  if (!authed(req, url)) return sendJson(res, 401, { error: 'Sai mat khau truy cap' });

  let body;
  try {
    body = await readBody(req);
  } catch (e) {
    return sendJson(res, 400, { error: e.message });
  }

  const rawInput = String(body.input || '');
  const cookie = typeof body.cookie === 'string' ? body.cookie.trim() : '';
  const useCookie = cookie || CONFIG.cookie;

  const list = splitTargets(rawInput).slice(0, CONFIG.maxBatch || 30);
  if (!list.length) return sendJson(res, 400, { error: 'Chua nhap acc nao' });

  res.writeHead(200, {
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
    Connection: 'keep-alive',
  });
  const write = (o) => {
    if (!res.writableEnded) res.write(JSON.stringify(o) + '\n');
  };

  write({ type: 'start', total: list.length, concurrency: WEB_CONCURRENCY });

  let cursor = 0;
  let done = 0;

  async function worker() {
    for (;;) {
      const i = cursor++;
      if (i >= list.length) return;
      const input = list[i];
      let result;
      try {
        result = await checkTarget(input, { cookie: useCookie });
      } catch (e) {
        result = {
          status: 'NET_ERROR',
          evidence: ['Loi khi check: ' + String((e && e.message) || e)],
          probes: [],
        };
      }
      done += 1;
      write({ type: 'result', index: i, done, total: list.length, data: publicResult(input, result) });
    }
  }

  try {
    const n = Math.min(WEB_CONCURRENCY, list.length);
    await Promise.all(Array.from({ length: n }, () => worker()));
  } catch (e) {
    write({ type: 'error', message: String((e && e.message) || e) });
  }
  write({ type: 'done', total: list.length });
  res.end();
}

/* ------------------------------- server ------------------------------- */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  if (url.pathname === '/api/config' && req.method === 'GET') {
    return sendJson(res, 200, {
      name: 'fb-check-bot',
      version: require('./package.json').version,
      hasCookie: Boolean(CONFIG.cookie),
      maxBatch: CONFIG.maxBatch,
      concurrency: WEB_CONCURRENCY,
      needKey: Boolean(ACCESS_PASSWORD),
      statuses: STATUS_META,
    });
  }

  if (url.pathname === '/api/check' && req.method === 'POST') {
    return handleCheck(req, res, url);
  }

  if (url.pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, uptime: Math.round(process.uptime()) });
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    return serveStatic(req, res, url);
  }

  sendJson(res, 405, { error: 'Method not allowed' });
});

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  ╔══════════════════════════════════════════════╗');
  console.log('  ║        FB CHECK — WEB UI dang chay           ║');
  console.log('  ╚══════════════════════════════════════════════╝');
  console.log(`  ➜  http://localhost:${PORT}`);
  console.log(`  ➜  Concurrency: ${WEB_CONCURRENCY}   Max batch: ${CONFIG.maxBatch}`);
  if (CONFIG.cookie) console.log('  ➜  Da nap FB_COOKIE tu .env');
  else console.log('  ➜  Chua co FB_COOKIE — nhap cookie tren web de check chinh xac hon');
  if (ACCESS_PASSWORD) console.log('  ➜  Da bat mat khau truy cap (ACCESS_PASSWORD)');
  console.log('');
});

process.on('SIGINT', () => {
  console.log('\nDa tat server.');
  process.exit(0);
});
