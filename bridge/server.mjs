import http from 'node:http';
import https from 'node:https';
import { isIPv4 } from 'node:net';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { nativeAvailable, handleNativeSlice } from './native-slice.mjs';
import { printerClient, RequestError } from './printer.mjs';

const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.wasm': 'application/wasm', '.json': 'application/json', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain'
};
const projectRoot = fileURLToPath(new URL('../', import.meta.url));

export function privateIP(value) {
  return isIPv4(value ?? '') && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(value);
}

function json(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function commandBody(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new RequestError(415, 'A JSON command is required.');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024) throw new RequestError(413, 'Command is too large.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()); }
  catch { throw new RequestError(400, 'Invalid command.'); }
}

async function serveFile(req, res, pathname, dist) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new RequestError(405, 'Method unavailable.');
  const requested = pathname === '/' ? '/index.html' : pathname;
  let file;
  try { file = await realpath(path.resolve(dist, '.' + decodeURIComponent(requested))); }
  catch { throw new RequestError(404, 'File unavailable.'); }
  if (!file.startsWith(dist + path.sep) || !(await stat(file)).isFile()) throw new RequestError(404, 'File unavailable.');
  res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
  if (file === path.join(dist, 'index.html')) {
    const html = (await readFile(file, 'utf8')).replace('</head>', '<meta name="ad5m-bridge" content="1"></head>');
    res.setHeader('Cache-Control', 'no-store');
    res.end(req.method === 'HEAD' ? undefined : html);
  } else {
    if (req.method === 'HEAD') return res.end();
    await pipeline(createReadStream(file), res);
  }
}

export function makeHandler({ printer, token, dist, allowedHosts, scheme }) {
  const expectedAuth = Buffer.from('Bearer ' + token);
  return async (req, res) => {
    try {
      const host = req.headers.host;
      if (!allowedHosts.includes(host)) throw new RequestError(403, 'Open the address printed by the bridge.');
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
      res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'DENY');
      const { pathname } = new URL(req.url, scheme + '://' + host);
      if (!pathname.startsWith('/api/5m/') && pathname !== '/api/native-slice') return await serveFile(req, res, pathname, dist);
      if (req.method !== 'POST') throw new RequestError(405, 'POST required.');
      if (req.headers.origin !== scheme + '://' + host) throw new RequestError(403, 'Open the suite on the bridge address.');
      const auth = Buffer.from(req.headers.authorization || '');
      if (auth.length !== expectedAuth.length || !timingSafeEqual(auth, expectedAuth)) throw new RequestError(401, 'Enter the pairing key printed by the running bridge.');
      if (pathname === '/api/5m/session') return json(res, 200, { printerConfigured: !!printer, nativeReady: await nativeAvailable() });
      if (pathname === '/api/native-slice') {
        return await handleNativeSlice(req, res);
      }
      if (pathname === '/api/5m/connect') {
        const details = await commandBody(req);
        if (!privateIP(details?.address) || typeof details.serial !== 'string' || !details.serial.trim() ||
            typeof details.code !== 'string' || !details.code.trim()) throw new RequestError(400, 'Enter the 5M’s private IPv4 address, serial number and LAN access code.');
        const next = printerClient({ address: details.address, serial: details.serial.trim(), code: details.code.trim() });
        const current = await next.status();
        printer = next;
        return json(res, 200, current);
      }
      if (!printer) throw new RequestError(503, 'Configure a printer in .env.printer and restart the bridge.');
      if (pathname === '/api/5m/upload') {
        if (req.headers['content-type'] !== 'application/octet-stream') throw new RequestError(415, 'G-code bytes required.');
        const chunks = [];
        let length = 0;
        for await (const chunk of req) {
          length += chunk.length;
          if (length > 96 * 1024 * 1024) throw new RequestError(413, 'File exceeds the 96 MiB transfer limit.');
          chunks.push(chunk);
        }
        if (!length) throw new RequestError(400, 'File is empty.');
        const stem = String(req.headers['x-model-name'] || 'plate').replace(/\.gcode$/i, '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 38);
        const name = stem + '-' + randomBytes(3).toString('hex') + '.gcode';
        return json(res, 200, await printer.upload(name, Buffer.concat(chunks)));
      }
      if (pathname === '/api/5m/status') return json(res, 200, await printer.status());
      if (pathname === '/api/5m/command') return json(res, 200, await printer.command(await commandBody(req)));
      throw new RequestError(404, 'Unknown action.');
    } catch (error) {
      if (res.headersSent || res.destroyed) return res.destroy();
      json(res, error instanceof RequestError ? error.status : 500, { error: error instanceof RequestError ? error.message : 'Bridge error.' });
    }
  };
}

async function start() {
  if (process.loadEnvFile) {
    try { process.loadEnvFile(path.join(projectRoot, '.env.printer')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const env = process.env;
  const configured = !!(env.AD5M_IP || env.AD5M_SERIAL || env.AD5M_CODE);
  if (configured && (!privateIP(env.AD5M_IP) || !env.AD5M_SERIAL || !env.AD5M_CODE)) throw new Error('Set AD5M_IP (private IPv4), AD5M_SERIAL and AD5M_CODE in .env.printer. See bridge/README.md.');
  const bind = env.SUITE_BIND || '127.0.0.1';
  if (bind !== '127.0.0.1' && !privateIP(bind)) throw new Error('SUITE_BIND must be 127.0.0.1 or the bridge computer’s private IPv4 address.');
  const port = Number(env.SUITE_PORT || 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid SUITE_PORT.');
  const tls = !!(env.SUITE_CERT || env.SUITE_KEY);
  if ((bind !== '127.0.0.1' || tls) && !(env.SUITE_CERT && env.SUITE_KEY)) throw new Error('Set SUITE_CERT and SUITE_KEY to trusted HTTPS certificate and key paths for LAN access.');
  const scheme = tls ? 'https' : 'http';
  const token = randomBytes(12).toString('hex');
  const dist = await realpath(path.join(projectRoot, 'dist')).catch(() => { throw new Error('Build the suite first with npm run build.'); });
  const allowedHosts = [bind, ...(bind === '127.0.0.1' ? ['localhost'] : [])].map(h => h + ((tls && port === 443) || (!tls && port === 80) ? '' : ':' + port));
  const printer = configured ? printerClient({ address: env.AD5M_IP, serial: env.AD5M_SERIAL, code: env.AD5M_CODE }) : null;
  const handler = makeHandler({ printer, dist, token, allowedHosts, scheme });
  const server = tls ? https.createServer({ cert: await readFile(env.SUITE_CERT), key: await readFile(env.SUITE_KEY) }, handler) : http.createServer(handler);
  server.on('error', error => { console.error(error.message); process.exitCode = 1; });
  server.listen(port, bind, () => {
    console.log(`Open ${scheme}://${allowedHosts[0]}/ and choose Printer.\nPairing key: ${token}\nPress Ctrl+C to stop the bridge and expire this key.`);
  });
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  start().catch(error => { console.error(error.message); process.exitCode = 1; });
}
