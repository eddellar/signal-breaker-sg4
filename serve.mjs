import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 4175);
const DIST_DIR = path.resolve(__dirname, 'dist');
const USERDATA_DIR = process.env.SAVE_DIR
  ? path.resolve(process.env.SAVE_DIR)
  : path.resolve(__dirname, 'userdata');
const SAVE_FILE = path.join(USERDATA_DIR, 'save.json');
const SAVE_BAK_FILE = path.join(USERDATA_DIR, 'save.bak.json');
const SAVE_TMP_FILE = path.join(USERDATA_DIR, 'save.json.tmp');
const MAX_SAVE_BYTES = 10 * 1024 * 1024;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

const COMPRESSIBLE_EXTS = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt', '.md']);

if (!fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
  console.error('[serve] dist/index.html not found. Run `npm.cmd run build` first.');
  process.exit(1);
}

function sendJson(res, statusCode, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS, HEAD',
    'Access-Control-Allow-Headers': 'Content-Type',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    'Content-Length': String(body.length),
  });
  res.end(body);
}

function readRequestBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function handleApi(req, res, method, pathname) {
  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS, HEAD',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Cache-Control': 'no-store',
    });
    res.end();
    return true;
  }

  if (pathname === '/api/health' && (method === 'GET' || method === 'HEAD')) {
    const payload = {
      ok: true,
      app: 'signal-breaker-sg4',
      storage: 'portable-file',
      savePath: 'userdata/save.json',
    };
    if (method === 'HEAD') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
      });
      res.end();
      return true;
    }
    sendJson(res, 200, payload);
    return true;
  }

  if (pathname === '/api/save' && method === 'GET') {
    try {
      if (!fs.existsSync(SAVE_FILE)) {
        sendJson(res, 200, { exists: false, state: null });
        return true;
      }
      const raw = fs.readFileSync(SAVE_FILE);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
        'Content-Length': String(raw.length),
      });
      res.end(raw);
      return true;
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : 'Read error' });
      return true;
    }
  }

  if (pathname === '/api/save' && method === 'POST') {
    try {
      const buf = await readRequestBody(req, MAX_SAVE_BYTES);
      const text = buf.toString('utf8');
      JSON.parse(text); // Validate strict JSON before touching disk

      fs.mkdirSync(USERDATA_DIR, { recursive: true });
      fs.writeFileSync(SAVE_TMP_FILE, text, { encoding: 'utf8' });
      if (fs.existsSync(SAVE_FILE)) {
        fs.copyFileSync(SAVE_FILE, SAVE_BAK_FILE);
      }
      fs.renameSync(SAVE_TMP_FILE, SAVE_FILE);

      sendJson(res, 200, {
        ok: true,
        bytes: Buffer.byteLength(text, 'utf8'),
        savedAt: new Date().toISOString(),
      });
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'PAYLOAD_TOO_LARGE') {
        sendJson(res, 413, { ok: false, error: 'Save payload exceeds 10 MiB limit' });
      } else {
        sendJson(res, 400, { ok: false, error: `Invalid JSON save payload: ${msg}` });
      }
      return true;
    }
  }

  return false;
}

function resolveSafePath(urlPathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPathname);
  } catch {
    return null;
  }
  const cleanRel = decoded === '/' ? '/index.html' : decoded;
  const fullPath = path.resolve(DIST_DIR, '.' + cleanRel);
  if (!fullPath.startsWith(DIST_DIR)) {
    return null;
  }
  if (fs.existsSync(fullPath) && fs.statSync(fullPath).isDirectory()) {
    const idx = path.join(fullPath, 'index.html');
    return fs.existsSync(idx) ? idx : null;
  }
  return fs.existsSync(fullPath) ? fullPath : null;
}

const server = http.createServer(async (req, res) => {
  const method = req.method || 'GET';
  const rawUrl = req.url || '/';
  const pathname = rawUrl.split('?')[0] || '/';

  if (pathname.startsWith('/api/')) {
    const handled = await handleApi(req, res, method, pathname);
    if (handled) return;
    sendJson(res, 404, { ok: false, error: 'API endpoint not found' });
    return;
  }

  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  const filePath = resolveSafePath(pathname);

  if (!filePath) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const stat = fs.statSync(filePath);
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  const useGzip = COMPRESSIBLE_EXTS.has(ext) && /\bgzip\b/i.test(acceptEncoding) && stat.size > 512;

  const headers = {
    'Content-Type': contentType,
    'Access-Control-Allow-Origin': '*',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=300',
  };

  if (method === 'HEAD') {
    if (useGzip) {
      headers['Content-Encoding'] = 'gzip';
      headers['Vary'] = 'Accept-Encoding';
    } else {
      headers['Content-Length'] = String(stat.size);
    }
    res.writeHead(200, headers);
    res.end();
    return;
  }

  if (useGzip) {
    headers['Content-Encoding'] = 'gzip';
    headers['Vary'] = 'Accept-Encoding';
    res.writeHead(200, headers);
    fs.createReadStream(filePath).pipe(zlib.createGzip({ level: 6 })).pipe(res);
    return;
  }

  headers['Content-Length'] = String(stat.size);
  res.writeHead(200, headers);
  fs.createReadStream(filePath).pipe(res);
});

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(`[serve] Port ${PORT} is already in use on ${HOST}. Close the existing server or set PORT.`);
  } else {
    console.error('[serve] Server error:', err);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`Signal-Breaker SG4 ready at http://${HOST}:${PORT}`);
  console.log(`Portable save active -> ${SAVE_FILE}`);
});
