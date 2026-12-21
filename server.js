// Zero-dependency static server for the Holobox drone app.
// Usage: npm start            (http://localhost:5180)
//        PORT=9000 npm start
// localhost counts as a secure context, so the browser allows camera access.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 5180;
// Listen on both loopback addresses: browsers may resolve localhost to ::1 or 127.0.0.1.
const HOSTS = process.env.HOST ? [process.env.HOST] : ['127.0.0.1', '::1'];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary',
  '.task': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

// Only these top-level paths are served (keeps node_modules, scripts etc. private).
const ALLOWED = new Set(['', 'index.html', 'config.js', 'src', 'vendor', 'models', 'drone']);

// Diagnostics: the page can POST what the camera detected (config.diagnostics.record).
// Written to logs/ (never served). Local only: the server listens on loopback.
const LOG_DIR = path.join(ROOT, 'logs');
function handleLog(req, res) {
  let body = '', size = 0;
  req.on('data', (c) => { size += c.length; if (size > 8e6) { res.writeHead(413).end(); req.destroy(); } else body += c; });
  req.on('end', () => {
    try {
      const { session, frames = [], cams = [] } = JSON.parse(body);
      const id = String(session).replace(/[^\w-]/g, '').slice(0, 40) || 'session';
      const dir = path.join(LOG_DIR, id);
      fs.mkdirSync(path.join(dir, 'cam'), { recursive: true });
      if (frames.length) fs.appendFileSync(path.join(dir, 'frames.jsonl'), frames.map((f) => JSON.stringify(f)).join('\n') + '\n');
      for (const c of cams) {
        const m = /^data:image\/jpeg;base64,(.+)$/.exec(c.d || '');
        if (m) fs.writeFileSync(path.join(dir, 'cam', `${String(Math.round(c.t * 10)).padStart(6, '0')}.jpg`), Buffer.from(m[1], 'base64'));
      }
      res.writeHead(204).end();
    } catch (e) { res.writeHead(400).end(String(e.message)); }
  });
}

const handler = (req, res) => {
  if (req.method === 'POST' && req.url === '/__log') return handleLog(req, res);
  let urlPath;
  try {
    urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch {
    res.writeHead(400).end('Bad request');
    return;
  }
  if (urlPath === '/') urlPath = '/index.html';
  const filePath = path.normalize(path.join(ROOT, urlPath));
  const top = path.relative(ROOT, filePath).split(path.sep)[0];
  if (!filePath.startsWith(ROOT + path.sep) || !ALLOWED.has(top) || filePath.includes(`${path.sep}source${path.sep}`)) {
    res.writeHead(404).end('Not found');
    return;
  }
  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404).end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size,
      // Big assets (model, wasm, tasks) can be cached; code is always revalidated.
      'Cache-Control': /\.(glb|wasm|task)$/.test(filePath) ? 'public, max-age=86400' : 'no-cache',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(filePath).pipe(res);
  });
};

let listening = 0;
for (const host of HOSTS) {
  const server = http.createServer(handler);
  server.on('error', (err) => {
    // ::1 may be unavailable when IPv6 is disabled; that's fine as long as one address works.
    if (HOSTS.length > 1 && err.code === 'EADDRNOTAVAIL') return;
    console.error(`Cannot listen on ${host}:${PORT}: ${err.message}`);
    process.exit(1);
  });
  server.listen(PORT, host, () => {
    if (listening++ === 0) {
      console.log(`Holobox drone app running at http://localhost:${PORT}`);
      console.log('Press Ctrl+C to stop.');
    }
  });
}
