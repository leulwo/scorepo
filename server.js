import http from 'http';
import https from 'https';
import os from 'os';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 5175;
const HTTPS_PORT = Number(process.env.HTTPS_PORT) || (PORT + 1);

function getLanIPv4Addresses() {
  const ifaces = os.networkInterfaces();
  const candidates = [];
  for (const [name, list] of Object.entries(ifaces)) {
    if (!Array.isArray(list)) continue;
    for (const info of list) {
      if (info && info.family === 'IPv4' && !info.internal && info.address) {
        const lowerName = name.toLowerCase();
        const isVirtual = /virtual|vmware|vbox|hyper-v|wsl|loopback|vethernet|tailscale|zerotier/.test(lowerName);
        const isWifiOrEth = /wi-?fi|wlan|ethernet/.test(lowerName);
        const score = (isVirtual ? -10 : 0) + (isWifiOrEth ? 5 : 0) + (info.address.startsWith('192.168.') ? 3 : info.address.startsWith('10.') ? 2 : 1);
        candidates.push({ address: info.address, score });
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return [...new Set(candidates.map(c => c.address))];
}

function encodeDerLength(len) {
  if (len < 0x80) return Buffer.from([len]);
  const bytes = [];
  let n = len;
  while (n > 0) { bytes.unshift(n & 0xff); n >>= 8; }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
const derNode = (tag, buf) => Buffer.concat([Buffer.from([tag]), encodeDerLength(buf.length), buf]);
const derSeq = (...items) => derNode(0x30, Buffer.concat(items));
const derSet = (...items) => derNode(0x31, Buffer.concat(items));
const derOid = (nums) => {
  const out = [nums[0] * 40 + nums[1]];
  for (let i = 2; i < nums.length; i++) {
    let v = nums[i];
    const b = [];
    do { b.unshift(v & 0x7f); v >>= 7; } while (v > 0);
    for (let j = 0; j < b.length - 1; j++) b[j] |= 0x80;
    out.push(...b);
  }
  return derNode(0x06, Buffer.from(out));
};
const derInt = (buf) => {
  let b = Buffer.from(buf);
  while (b.length > 1 && b[0] === 0 && (b[1] & 0x80) === 0) b = b.slice(1);
  if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return derNode(0x02, b);
};
const derBitStr = (buf) => derNode(0x03, Buffer.concat([Buffer.from([0]), buf]));
const derUtf8 = (s) => derNode(0x0c, Buffer.from(s, 'utf8'));
const derUtcTime = (d) => {
  const yy = String(d.getUTCFullYear() % 100).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  return derNode(0x17, Buffer.from(yy + mm + dd + hh + mi + ss + 'Z', 'ascii'));
};

function createLocalTlsCredentials(lanIps = []) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const serial = crypto.randomBytes(16);
  serial[0] &= 0x7f;
  const now = new Date(Date.now() - 60000);
  const exp = new Date(Date.now() + 365 * 86400 * 1000);
  const name = derSeq(derSet(derSeq(derOid([2, 5, 4, 3]), derUtf8('ScorePo Local Broadcast'))));
  const sanItems = [
    derNode(0x82, Buffer.from('localhost', 'ascii')),
    derNode(0x87, Buffer.from([127, 0, 0, 1]))
  ];
  for (const ip of lanIps) {
    const parts = ip.split('.').map(Number);
    if (parts.length === 4 && parts.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) {
      sanItems.push(derNode(0x87, Buffer.from(parts)));
    }
  }
  const sanExt = derSeq(derOid([2, 5, 29, 17]), derNode(0x04, derSeq(...sanItems)));
  const bcExt = derSeq(derOid([2, 5, 29, 19]), derNode(0x01, Buffer.from([0xff])), derNode(0x04, derSeq()));
  const sigAlg = derSeq(derOid([1, 2, 840, 113549, 1, 1, 11]), derNode(0x05, Buffer.alloc(0)));
  const tbs = derSeq(
    derNode(0xa0, derInt([2])),
    derInt(serial),
    sigAlg,
    name,
    derSeq(derUtcTime(now), derUtcTime(exp)),
    name,
    Buffer.from(spki),
    derNode(0xa3, derSeq(bcExt, sanExt))
  );
  const sig = crypto.sign('sha256', tbs, privateKey);
  const certDer = derSeq(tbs, sigAlg, derBitStr(sig));
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    cert: '-----BEGIN CERTIFICATE-----\n' + certDer.toString('base64').match(/.{1,64}/g).join('\n') + '\n-----END CERTIFICATE-----\n'
  };
}

let httpsEnabled = false;

const MIME_TYPES = {
  '.html': 'text/html; charset=UTF-8',
  '.css': 'text/css; charset=UTF-8',
  '.js': 'text/javascript; charset=UTF-8',
  '.mjs': 'text/javascript; charset=UTF-8',
  '.json': 'application/json; charset=UTF-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json; charset=UTF-8',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4'
};

function handleRequest(req, res) {
  // Enable CORS
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  let reqPath;
  try {
    reqPath = decodeURI(req.url.split('?')[0]);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    res.end('400 Bad Request');
    return;
  }
  if (reqPath === '/api/network-info') {
    const ips = getLanIPv4Addresses();
    const payload = JSON.stringify({
      ip: ips[0] || null,
      ips,
      httpPort: PORT,
      httpsPort: httpsEnabled ? HTTPS_PORT : null,
      httpsEnabled
    });
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=UTF-8',
      'Content-Length': Buffer.byteLength(payload),
      'Cache-Control': 'no-store'
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    res.end(payload);
    return;
  }

  if (reqPath === '/') reqPath = '/index.html';

  const safePath = path.normalize(path.join(__dirname, reqPath));
  if (safePath !== __dirname && !safePath.startsWith(__dirname + path.sep)) {
    res.writeHead(403);
    res.end('403 Forbidden');
    return;
  }

  fs.stat(safePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('404 Not Found');
      return;
    }

    const ext = path.extname(safePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stats.size,
      'Cache-Control': 'no-store, no-cache, must-revalidate'
    });

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    const stream = fs.createReadStream(safePath);
    stream.on('error', (streamErr) => {
      console.error('File stream error:', safePath, streamErr.message);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('500 Internal Server Error');
      } else {
        res.destroy(streamErr);
      }
    });
    res.on('close', () => {
      if (!stream.destroyed) stream.destroy();
    });
    stream.pipe(res);
  });
}

let ipv6Server = null;
let httpsIpv4 = null;
let httpsIpv6 = null;
let isShuttingDown = false;

function shutdownOnFatalHttpError(err) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.error('HTTP IPv4 listener error:', err.message);
  process.exitCode = 1;

  const fallbackTimer = setTimeout(() => {
    process.exit(1);
  }, 500);
  fallbackTimer.unref();

  const servers = [ipv4Server, ipv6Server, httpsIpv4, httpsIpv6].filter(Boolean);
  let pending = servers.length;
  if (pending === 0) {
    clearTimeout(fallbackTimer);
    process.exit(1);
    return;
  }

  const onClosed = () => {
    pending -= 1;
    if (pending <= 0) {
      clearTimeout(fallbackTimer);
      process.exit(1);
    }
  };

  for (const srv of servers) {
    try {
      srv.closeAllConnections?.();
      srv.close(onClosed);
    } catch {
      onClosed();
    }
  }
}

const ipv4Server = http.createServer(handleRequest);
ipv4Server.on('error', shutdownOnFatalHttpError);
ipv4Server.listen({ port: PORT, host: '0.0.0.0' }, () => {
  if (isShuttingDown) return;
  console.log(`ScorePo server running at http://localhost:${PORT}/ (IPv4 + IPv6)`);
});

ipv6Server = http.createServer(handleRequest);
ipv6Server.on('error', (err) => {
  if (isShuttingDown) return;
  if (err && (err.code === 'EAFNOSUPPORT' || err.code === 'EADDRNOTAVAIL')) return;
  console.error('IPv6 listener error:', err);
});
ipv6Server.listen({ port: PORT, host: '::', ipv6Only: true });

if (!isShuttingDown) {
  try {
    const lanIps = getLanIPv4Addresses();
    const tlsCreds = createLocalTlsCredentials(lanIps);
    httpsIpv4 = https.createServer(tlsCreds, handleRequest);
    httpsIpv4.on('error', (err) => {
      if (isShuttingDown) return;
      console.warn('HTTPS listener unavailable:', err.message);
    });
    httpsIpv4.listen({ port: HTTPS_PORT, host: '0.0.0.0' }, () => {
      if (isShuttingDown) return;
      httpsEnabled = true;
      const lanHost = lanIps[0] ? `https://${lanIps[0]}:${HTTPS_PORT}/` : `https://localhost:${HTTPS_PORT}/`;
      console.log(`ScorePo HTTPS mobile camera server running at ${lanHost}`);
    });
    httpsIpv6 = https.createServer(tlsCreds, handleRequest);
    httpsIpv6.on('error', () => {});
    httpsIpv6.listen({ port: HTTPS_PORT, host: '::', ipv6Only: true });
  } catch (err) {
    console.warn('Could not initialize HTTPS server:', err.message);
  }
}
