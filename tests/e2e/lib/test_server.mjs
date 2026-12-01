import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT_DIR = path.resolve(__dirname, '../../..');

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.webp': 'image/webp',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf'
};

function allocateFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.unref();
        srv.on('error', reject);
        srv.listen(0, '0.0.0.0', () => {
            const addr = srv.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            srv.close((err) => {
                if (err) reject(err);
                else resolve(port);
            });
        });
    });
}

async function allocateTwoFreePorts() {
    // Keep first server bound while allocating second to guarantee distinct ports
    return new Promise((resolve, reject) => {
        const srv1 = net.createServer();
        srv1.unref();
        srv1.on('error', reject);
        srv1.listen(0, '0.0.0.0', () => {
            const port1 = srv1.address().port;
            const srv2 = net.createServer();
            srv2.unref();
            srv2.on('error', (err) => {
                srv1.close(() => reject(err));
            });
            srv2.listen(0, '0.0.0.0', () => {
                const port2 = srv2.address().port;
                srv2.close((err2) => {
                    srv1.close((err1) => {
                        if (err1 || err2) reject(err1 || err2);
                        else resolve([port1, port2]);
                    });
                });
            });
        });
    });
}

function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function startDevServer(rootDir) {
    const serverEntry = path.join(rootDir, 'server.js');
    if (!fs.existsSync(serverEntry)) {
        throw new Error(`server.js not found at "${serverEntry}"`);
    }

    const [httpPort, httpsPort] = await allocateTwoFreePorts();
    const proc = spawn(process.execPath, [serverEntry], {
        cwd: rootDir,
        env: {
            ...process.env,
            PORT: String(httpPort),
            HTTPS_PORT: String(httpsPort)
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
    });

    let logs = '';
    proc.stdout.on('data', (d) => { logs += d.toString(); });
    proc.stderr.on('data', (d) => { logs += d.toString(); });

    const baseUrl = `http://127.0.0.1:${httpPort}`;
    const healthUrl = `${baseUrl}/api/network-info`;
    const deadline = Date.now() + 15000;
    let exitedEarly = false;
    let exitInfo = '';

    proc.once('exit', (code, signal) => {
        exitedEarly = true;
        exitInfo = `code=${code}, signal=${signal}`;
    });

    while (Date.now() < deadline) {
        if (exitedEarly) {
            throw new Error(`server.js exited prematurely (${exitInfo}). Output:\n${logs}`);
        }
        try {
            const res = await fetch(healthUrl);
            if (res.status === 200) {
                return {
                    baseUrl,
                    httpPort,
                    httpsPort,
                    target: 'dev',
                    async close() {
                        if (proc.exitCode !== null) return;
                        const waitExit = new Promise((r) => proc.once('exit', r));
                        try { proc.kill(); } catch (_) {}
                        await Promise.race([waitExit, delay(2000)]);
                        if (proc.exitCode === null) {
                            try { proc.kill('SIGKILL'); } catch (_) {}
                            await Promise.race([waitExit, delay(1500)]);
                        }
                    }
                };
            }
        } catch (_) {
            // Still starting
        }
        await delay(100);
    }

    try { proc.kill('SIGKILL'); } catch (_) {}
    throw new Error(`Timed out waiting for dev server at ${healthUrl}. Output:\n${logs}`);
}

async function startDistServer(rootDir) {
    const distDir = path.join(rootDir, 'dist');
    const indexHtml = path.join(distDir, 'index.html');
    if (!fs.existsSync(indexHtml)) {
        throw new Error(
            `Built dist/index.html not found at "${indexHtml}". ` +
            `Run "npm run build" in "${rootDir}" before starting test server with target="dist".`
        );
    }

    const resolvedDist = path.resolve(distDir);
    let httpPort = 0;

    const server = http.createServer((req, res) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

        if (req.method === 'OPTIONS') {
            res.writeHead(204);
            res.end();
            return;
        }

        const reqPath = (req.url || '/').split('?')[0];
        if (reqPath === '/api/network-info') {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({
                ip: '127.0.0.1',
                ips: ['127.0.0.1'],
                httpPort,
                httpsPort: null,
                httpsEnabled: false
            }));
            return;
        }

        let safeRel = reqPath === '/' ? '/index.html' : reqPath;
        try {
            safeRel = decodeURIComponent(safeRel);
        } catch (_) {
            res.writeHead(400);
            res.end('Bad Request');
            return;
        }

        const filePath = path.resolve(resolvedDist, '.' + safeRel);
        if (!filePath.startsWith(resolvedDist + path.sep) && filePath !== resolvedDist) {
            res.writeHead(403);
            res.end('Forbidden');
            return;
        }

        fs.stat(filePath, (err, stat) => {
            if (err || !stat.isFile()) {
                res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
                res.end('Not Found');
                return;
            }
            const ext = path.extname(filePath).toLowerCase();
            const contentType = MIME_TYPES[ext] || 'application/octet-stream';
            res.writeHead(200, { 'Content-Type': contentType });
            if (req.method === 'HEAD') {
                res.end();
                return;
            }
            fs.createReadStream(filePath).pipe(res);
        });
    });

    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            httpPort = server.address().port;
            resolve();
        });
    });

    const baseUrl = `http://127.0.0.1:${httpPort}`;
    return {
        baseUrl,
        httpPort,
        target: 'dist',
        async close() {
            if (typeof server.closeAllConnections === 'function') {
                server.closeAllConnections();
            }
            await new Promise((resolve) => server.close(() => resolve()));
        }
    };
}

export async function startTestServer({ target = 'dev', rootDir = DEFAULT_ROOT_DIR } = {}) {
    if (target === 'dev') {
        return startDevServer(rootDir);
    }
    if (target === 'dist') {
        return startDistServer(rootDir);
    }
    throw new Error(`Unsupported test server target "${target}". Expected "dev" or "dist".`);
}
