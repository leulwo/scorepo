import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_CHROME_PATH = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function removeDirWithRetrySync(dirPath) {
    if (!dirPath || !fs.existsSync(dirPath)) return;
    try {
        fs.rmSync(dirPath, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    } catch (_) {
        // Ignore best-effort sync exit cleanup errors
    }
}

async function removeDirWithRetry(dirPath, attempts = 15, waitMs = 200) {
    if (!dirPath) return;
    for (let i = 0; i < attempts; i++) {
        try {
            if (!fs.existsSync(dirPath)) return;
            fs.rmSync(dirPath, { recursive: true, force: true });
            return;
        } catch (err) {
            if (i === attempts - 1) {
                console.warn(`[CDP] Failed to remove temp userDataDir "${dirPath}" after ${attempts} attempts: ${err?.message || err}`);
                return;
            }
            await delay(waitMs);
        }
    }
}

const SPECIAL_KEYS = {
    Escape: { code: 'Escape', keyCode: 27 },
    Enter: { code: 'Enter', keyCode: 13, text: '\r' },
    Tab: { code: 'Tab', keyCode: 9 },
    Backspace: { code: 'Backspace', keyCode: 8 },
    Delete: { code: 'Delete', keyCode: 46 },
    Space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
    ' ': { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
    ArrowLeft: { code: 'ArrowLeft', keyCode: 37 },
    ArrowUp: { code: 'ArrowUp', keyCode: 38 },
    ArrowRight: { code: 'ArrowRight', keyCode: 39 },
    ArrowDown: { code: 'ArrowDown', keyCode: 40 },
    Home: { code: 'Home', keyCode: 36 },
    End: { code: 'End', keyCode: 35 }
};

function resolveKeyDescriptor(key, opts = {}) {
    const rawKey = String(key);
    const special = SPECIAL_KEYS[rawKey];
    let resolvedKey = special?.key || rawKey;
    let resolvedCode = opts.code !== undefined ? opts.code : special?.code;
    let resolvedKeyCode = opts.keyCode !== undefined ? opts.keyCode : special?.keyCode;
    let defaultText = special?.text;

    if (!special) {
        const fMatch = /^F(\d{1,2})$/.exec(rawKey);
        if (fMatch) {
            const num = Number(fMatch[1]);
            if (num >= 1 && num <= 12) {
                if (resolvedCode === undefined) resolvedCode = rawKey;
                if (resolvedKeyCode === undefined) resolvedKeyCode = 111 + num;
            }
        } else if (rawKey.length === 1) {
            const ch = rawKey;
            const upper = ch.toUpperCase();
            if (ch >= 'a' && ch <= 'z' || ch >= 'A' && ch <= 'Z') {
                if (resolvedCode === undefined) resolvedCode = `Key${upper}`;
                if (resolvedKeyCode === undefined) resolvedKeyCode = upper.charCodeAt(0);
            } else if (ch >= '0' && ch <= '9') {
                if (resolvedCode === undefined) resolvedCode = `Digit${ch}`;
                if (resolvedKeyCode === undefined) resolvedKeyCode = ch.charCodeAt(0);
            } else if (resolvedKeyCode === undefined) {
                resolvedKeyCode = upper.charCodeAt(0);
            }
            defaultText = ch;
        }
    }

    let modMask = 0;
    if (typeof opts.modifiers === 'number') {
        modMask = opts.modifiers;
    } else if (opts.modifiers && typeof opts.modifiers === 'object') {
        if (opts.modifiers.alt || opts.modifiers.altKey) modMask |= 1;
        if (opts.modifiers.ctrl || opts.modifiers.ctrlKey) modMask |= 2;
        if (opts.modifiers.meta || opts.modifiers.metaKey) modMask |= 4;
        if (opts.modifiers.shift || opts.modifiers.shiftKey) modMask |= 8;
    }

    const hasNonShiftMod = (modMask & (1 | 2 | 4)) !== 0;
    const resolvedText = opts.text !== undefined
        ? opts.text
        : (hasNonShiftMod ? undefined : defaultText);

    return {
        key: resolvedKey,
        code: resolvedCode,
        keyCode: resolvedKeyCode,
        text: resolvedText,
        modifiers: modMask
    };
}

class CdpSession {
    constructor(client, sessionId = null) {
        this._client = client;
        this.sessionId = sessionId;
        this._listeners = new Map();
    }

    send(method, params = {}) {
        return this._client._send(method, params, this.sessionId);
    }

    on(event, handler) {
        let set = this._listeners.get(event);
        if (!set) {
            set = new Set();
            this._listeners.set(event, set);
        }
        set.add(handler);
        return () => this.off(event, handler);
    }

    off(event, handler) {
        const set = this._listeners.get(event);
        if (set) set.delete(handler);
    }

    once(event, timeoutMs = 30000) {
        return new Promise((resolve, reject) => {
            let timer = null;
            const unsub = this.on(event, (params) => {
                if (timer) clearTimeout(timer);
                unsub();
                resolve(params);
            });
            if (timeoutMs > 0) {
                timer = setTimeout(() => {
                    unsub();
                    reject(new Error(`Timed out waiting for CDP event ${event} after ${timeoutMs}ms`));
                }, timeoutMs);
            }
        });
    }

    _emit(event, params) {
        const set = this._listeners.get(event);
        if (!set) return;
        for (const handler of [...set]) {
            try {
                handler(params);
            } catch (err) {
                // Keep event loop resilient
                console.error(`[CDP] Event listener error for ${event}:`, err);
            }
        }
    }

    dispose() {
        this._listeners.clear();
    }
}

export class PageWrapper {
    constructor(browser, session, targetId, browserContextId) {
        this._browser = browser;
        this.session = session;
        this.sessionId = session.sessionId;
        this.targetId = targetId;
        this.browserContextId = browserContextId;
        this._consoleMessages = [];
        this._consoleErrors = [];
        this._pageErrors = [];
        this._closed = false;

        this._unsubConsole = session.on('Runtime.consoleAPICalled', (params) => {
            const text = (params.args || [])
                .map((a) => {
                    if (Object.prototype.hasOwnProperty.call(a, 'value')) return String(a.value);
                    if (a.description) return a.description;
                    return a.type || '';
                })
                .join(' ');
            const entry = {
                type: params.type,
                text,
                timestamp: params.timestamp || Date.now()
            };
            this._consoleMessages.push(entry);
            if (params.type === 'error') {
                this._consoleErrors.push(entry);
            }
        });

        this._unsubLog = session.on('Log.entryAdded', (params) => {
            const e = params.entry;
            if (!e) return;
            const entry = {
                type: e.level || 'log',
                source: e.source || 'browser',
                text: e.text || '',
                url: e.url || '',
                timestamp: e.timestamp || Date.now()
            };
            this._consoleMessages.push(entry);
            if (e.level === 'error') {
                this._consoleErrors.push(entry);
            }
        });

        this._unsubException = session.on('Runtime.exceptionThrown', (params) => {
            const details = params.exceptionDetails || {};
            const desc = details.exception?.description || details.text || 'Uncaught exception';
            this._pageErrors.push({
                text: desc,
                url: details.url || '',
                lineNumber: details.lineNumber,
                columnNumber: details.columnNumber,
                timestamp: params.timestamp || Date.now()
            });
        });
    }

    async goto(url, { waitUntil = 'load', timeout = 30000 } = {}) {
        const eventName = waitUntil === 'domcontentloaded' ? 'Page.domContentEventFired' : 'Page.loadEventFired';
        let timer = null;
        let resolved = false;

        const waitPromise = new Promise((resolve, reject) => {
            const unsub = this.session.on(eventName, () => {
                if (resolved) return;
                resolved = true;
                if (timer) clearTimeout(timer);
                unsub();
                resolve();
            });
            timer = setTimeout(() => {
                if (resolved) return;
                resolved = true;
                unsub();
                reject(new Error(`Page.goto(${url}) timed out waiting for ${eventName} after ${timeout}ms`));
            }, timeout);
        });

        const navResult = await this.session.send('Page.navigate', { url });
        if (navResult?.errorText) {
            if (timer) clearTimeout(timer);
            resolved = true;
            throw new Error(`Navigation to ${url} failed: ${navResult.errorText}`);
        }

        await waitPromise;
    }

    async eval(fnOrStr, ...args) {
        let expression;
        if (typeof fnOrStr === 'function') {
            const serializedArgs = args
                .map((arg) => (arg === undefined ? 'undefined' : JSON.stringify(arg)))
                .join(', ');
            expression = `(${fnOrStr.toString()})(${serializedArgs})`;
        } else {
            expression = String(fnOrStr);
        }

        const res = await this.session.send('Runtime.evaluate', {
            expression,
            awaitPromise: true,
            returnByValue: true
        });

        if (res?.exceptionDetails) {
            const msg =
                res.exceptionDetails.exception?.description ||
                res.exceptionDetails.text ||
                'Runtime.evaluate exception';
            throw new Error(`Page.eval failed: ${msg}`);
        }
        return res?.result?.value;
    }

    async waitForSelector(selector, { timeout = 15000, visible = false, interval = 75 } = {}) {
        const deadline = Date.now() + timeout;
        let lastState = 'not found';
        while (Date.now() <= deadline) {
            try {
                const status = await this.eval((sel, needVisible) => {
                    const el = document.querySelector(sel);
                    if (!el) return { ok: false, reason: 'not found' };
                    if (!needVisible) return { ok: true };
                    const style = window.getComputedStyle(el);
                    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) {
                        return { ok: false, reason: `hidden (display=${style.display}, visibility=${style.visibility})` };
                    }
                    const rect = el.getBoundingClientRect();
                    if (rect.width <= 0 && rect.height <= 0 && el.getClientRects().length === 0) {
                        return { ok: false, reason: 'zero-size rect' };
                    }
                    return { ok: true };
                }, selector, visible);

                if (status?.ok) return true;
                lastState = status?.reason || 'not ready';
            } catch (err) {
                lastState = err.message;
            }
            await delay(interval);
        }
        const curUrl = await this.eval(() => location.href).catch(() => '<unknown>');
        throw new Error(`waitForSelector("${selector}", visible=${visible}) timed out after ${timeout}ms on ${curUrl} (${lastState})`);
    }

    async waitForFunction(fn, optionsOrArg, ...restArgs) {
        let options = {};
        let args = [];
        if (optionsOrArg && typeof optionsOrArg === 'object' && !Array.isArray(optionsOrArg) &&
            (Object.prototype.hasOwnProperty.call(optionsOrArg, 'timeout') ||
             Object.prototype.hasOwnProperty.call(optionsOrArg, 'interval'))) {
            options = optionsOrArg;
            args = restArgs;
        } else if (optionsOrArg !== undefined) {
            args = [optionsOrArg, ...restArgs];
        }

        const timeout = options.timeout ?? 15000;
        const interval = options.interval ?? 100;
        const deadline = Date.now() + timeout;
        let lastErr = null;

        while (Date.now() <= deadline) {
            try {
                const value = await this.eval(fn, ...args);
                if (value) return value;
            } catch (err) {
                lastErr = err;
            }
            await delay(interval);
        }
        const curUrl = await this.eval(() => location.href).catch(() => '<unknown>');
        throw new Error(
            `waitForFunction timed out after ${timeout}ms on ${curUrl}` +
            (lastErr ? ` (last error: ${lastErr.message})` : '')
        );
    }

    async click(selector, { timeout = 15000 } = {}) {
        await this.waitForSelector(selector, { timeout, visible: false });
        const targetInfo = await this.eval((sel) => {
            const el = document.querySelector(sel);
            if (!el) return { ok: false, reason: 'missing' };
            if (el.disabled) return { ok: false, reason: 'disabled' };
            try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (_) {}
            const rect = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);
            const canMouseClick = style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
            if (canMouseClick) {
                return {
                    ok: true,
                    useCdpMouse: true,
                    x: rect.left + rect.width / 2,
                    y: rect.top + rect.height / 2
                };
            }
            el.click();
            return { ok: true, useCdpMouse: false };
        }, selector);
        if (!targetInfo?.ok) {
            throw new Error(`click("${selector}") failed: ${targetInfo?.reason || 'unknown'}`);
        }
        if (targetInfo.useCdpMouse) {
            await this.session.send('Input.dispatchMouseEvent', {
                type: 'mouseMoved',
                x: targetInfo.x,
                y: targetInfo.y
            });
            await this.session.send('Input.dispatchMouseEvent', {
                type: 'mousePressed',
                x: targetInfo.x,
                y: targetInfo.y,
                button: 'left',
                clickCount: 1
            });
            await this.session.send('Input.dispatchMouseEvent', {
                type: 'mouseReleased',
                x: targetInfo.x,
                y: targetInfo.y,
                button: 'left',
                clickCount: 1
            });
        }
    }

    async bringToFront() {
        await this.session.send('Page.bringToFront');
    }

    async type(selector, text, { clear = true, timeout = 15000 } = {}) {
        await this.waitForSelector(selector, { timeout, visible: false });
        const result = await this.eval((sel, val, shouldClear) => {
            const el = document.querySelector(sel);
            if (!el) return { ok: false, reason: 'missing' };
            try { el.focus(); } catch (_) {}
            if (el.tagName === 'SELECT') {
                el.value = String(val);
            } else {
                const next = shouldClear ? String(val) : String(el.value || '') + String(val);
                el.value = next;
            }
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return { ok: true };
        }, selector, text, clear);
        if (!result?.ok) {
            throw new Error(`type("${selector}") failed: ${result?.reason || 'unknown'}`);
        }
    }

    async pressKey(key, { code, keyCode, text, modifiers } = {}) {
        const desc = resolveKeyDescriptor(key, { code, keyCode, text, modifiers });
        const downParams = {
            type: 'keyDown',
            key: desc.key,
            modifiers: desc.modifiers
        };
        if (desc.code) downParams.code = desc.code;
        if (desc.keyCode) {
            downParams.windowsVirtualKeyCode = desc.keyCode;
            downParams.nativeVirtualKeyCode = desc.keyCode;
        }
        if (desc.text !== undefined && desc.text !== '') {
            downParams.text = desc.text;
            downParams.unmodifiedText = desc.text;
        }
        await this.session.send('Input.dispatchKeyEvent', downParams);

        const upParams = {
            type: 'keyUp',
            key: desc.key,
            modifiers: desc.modifiers
        };
        if (desc.code) upParams.code = desc.code;
        if (desc.keyCode) {
            upParams.windowsVirtualKeyCode = desc.keyCode;
            upParams.nativeVirtualKeyCode = desc.keyCode;
        }
        await this.session.send('Input.dispatchKeyEvent', upParams);
    }

    getConsoleMessages() {
        return [...this._consoleMessages];
    }

    getConsoleErrors() {
        return [...this._consoleErrors];
    }

    getPageErrors() {
        return [...this._pageErrors];
    }

    clearErrors() {
        this._consoleErrors.length = 0;
        this._pageErrors.length = 0;
    }

    async getHeapUsage() {
        const perfMem = await this.eval(() => {
            if (typeof performance !== 'undefined' && performance.memory) {
                return {
                    usedJSHeapSize: performance.memory.usedJSHeapSize,
                    totalJSHeapSize: performance.memory.totalJSHeapSize,
                    jsHeapSizeLimit: performance.memory.jsHeapSizeLimit,
                    source: 'performance.memory'
                };
            }
            return null;
        }).catch(() => null);

        if (perfMem) return perfMem;

        const cdpMem = await this.session.send('Runtime.getHeapUsage');
        return {
            usedJSHeapSize: cdpMem.usedSize,
            totalJSHeapSize: cdpMem.totalSize,
            jsHeapSizeLimit: null,
            source: 'Runtime.getHeapUsage'
        };
    }

    async getCanvasMetrics(canvasSelector, { sampleMs = 600 } = {}) {
        return this.eval(async (sel, ms) => {
            const canvas = document.querySelector(sel);
            if (!canvas) return { exists: false };
            const width = canvas.width || 0;
            const height = canvas.height || 0;
            const rect = canvas.getBoundingClientRect();
            const ctx = canvas.getContext('2d', { willReadFrequently: true }) || canvas.getContext('2d');

            const sampleFrame = () => {
                if (!ctx || width === 0 || height === 0) {
                    return { nonBlank: false, nonUniform: false, distinctColors: 0, sig: '' };
                }
                const img = ctx.getImageData(0, 0, width, height).data;
                const cols = 16;
                const rows = 9;
                const colors = new Set();
                let nonBlankCount = 0;
                const sigParts = [];

                for (let r = 0; r < rows; r++) {
                    const py = Math.min(height - 1, Math.floor(((r + 0.5) / rows) * height));
                    for (let c = 0; c < cols; c++) {
                        const px = Math.min(width - 1, Math.floor(((c + 0.5) / cols) * width));
                        const idx = (py * width + px) * 4;
                        const red = img[idx];
                        const green = img[idx + 1];
                        const blue = img[idx + 2];
                        const alpha = img[idx + 3];
                        if (alpha > 0 && (red > 8 || green > 8 || blue > 8)) {
                            nonBlankCount++;
                        }
                        const key = `${red >> 2},${green >> 2},${blue >> 2},${alpha >> 2}`;
                        colors.add(key);
                        if ((r + c) % 4 === 0) sigParts.push(`${red},${green},${blue}`);
                    }
                }
                return {
                    nonBlank: nonBlankCount > 0,
                    nonUniform: colors.size > 1,
                    distinctColors: colors.size,
                    sig: sigParts.join('|')
                };
            };

            const first = sampleFrame();
            let rafCount = 0;
            let maxFrameGapMs = 0;
            let lastTs = performance.now();
            const startTs = lastTs;

            await new Promise((resolve) => {
                let done = false;
                let rafId = 0;
                const finish = () => {
                    if (done) return;
                    done = true;
                    if (rafId) cancelAnimationFrame(rafId);
                    resolve();
                };
                const fallbackTimer = setTimeout(finish, ms + 250);
                function tick(now) {
                    if (done) return;
                    const gap = now - lastTs;
                    if (rafCount > 0 && gap > maxFrameGapMs) maxFrameGapMs = gap;
                    lastTs = now;
                    rafCount++;
                    if (now - startTs >= ms) {
                        clearTimeout(fallbackTimer);
                        finish();
                    } else {
                        rafId = requestAnimationFrame(tick);
                    }
                }
                rafId = requestAnimationFrame(tick);
            });

            const elapsedMs = Math.max(1, performance.now() - startTs);
            const second = sampleFrame();
            const rafFps = Number(((rafCount * 1000) / elapsedMs).toFixed(2));

            return {
                exists: true,
                width,
                height,
                clientWidth: rect.width,
                clientHeight: rect.height,
                nonBlank: first.nonBlank || second.nonBlank,
                nonUniform: first.nonUniform || second.nonUniform,
                distinctColors: Math.max(first.distinctColors, second.distinctColors),
                pixelsChanged: first.sig !== second.sig,
                rafCount,
                rafFps,
                maxFrameGapMs: Number(maxFrameGapMs.toFixed(2)),
                elapsedMs: Number(elapsedMs.toFixed(2))
            };
        }, canvasSelector, sampleMs);
    }

    async getWebRtcStats() {
        return this.eval(async () => {
            const list = Array.isArray(window.__e2ePeerConnections) ? window.__e2ePeerConnections : [];
            const results = [];
            for (let i = 0; i < list.length; i++) {
                const pc = list[i];
                if (!pc || typeof pc.getStats !== 'function') continue;
                const entry = {
                    index: i,
                    connectionState: pc.connectionState,
                    iceConnectionState: pc.iceConnectionState,
                    signalingState: pc.signalingState,
                    outboundVideo: [],
                    inboundVideo: [],
                    outboundAudio: [],
                    inboundAudio: []
                };
                try {
                    const report = await pc.getStats();
                    report.forEach((stat) => {
                        if (stat.type === 'outbound-rtp' && (stat.kind === 'video' || stat.mediaType === 'video')) {
                            entry.outboundVideo.push({
                                id: stat.id,
                                framesSent: stat.framesSent || 0,
                                framesEncoded: stat.framesEncoded || 0,
                                bytesSent: stat.bytesSent || 0,
                                frameWidth: stat.frameWidth || 0,
                                frameHeight: stat.frameHeight || 0,
                                framesPerSecond: stat.framesPerSecond || 0
                            });
                        } else if (stat.type === 'inbound-rtp' && (stat.kind === 'video' || stat.mediaType === 'video')) {
                            entry.inboundVideo.push({
                                id: stat.id,
                                framesReceived: stat.framesReceived || 0,
                                framesDecoded: stat.framesDecoded || 0,
                                framesDropped: stat.framesDropped || 0,
                                bytesReceived: stat.bytesReceived || 0,
                                frameWidth: stat.frameWidth || 0,
                                frameHeight: stat.frameHeight || 0,
                                framesPerSecond: stat.framesPerSecond || 0
                            });
                        } else if (stat.type === 'outbound-rtp' && (stat.kind === 'audio' || stat.mediaType === 'audio')) {
                            entry.outboundAudio.push({
                                id: stat.id,
                                bytesSent: stat.bytesSent || 0,
                                packetsSent: stat.packetsSent || 0
                            });
                        } else if (stat.type === 'inbound-rtp' && (stat.kind === 'audio' || stat.mediaType === 'audio')) {
                            entry.inboundAudio.push({
                                id: stat.id,
                                bytesReceived: stat.bytesReceived || 0,
                                packetsReceived: stat.packetsReceived || 0
                            });
                        }
                    });
                } catch (err) {
                    entry.error = err.message;
                }
                results.push(entry);
            }
            return results;
        });
    }

    _cleanupListeners() {
        this._unsubConsole();
        this._unsubLog();
        this._unsubException();
    }

    async close() {
        if (this._closed) return;
        this._closed = true;
        this._cleanupListeners();
        await this._browser._closePage(this);
    }
}

export class CdpBrowser {
    constructor(proc, ws, userDataDir) {
        this._proc = proc;
        this._ws = ws;
        this._userDataDir = userDataDir;
        this._nextId = 1;
        this._pending = new Map();
        this._rootSession = new CdpSession(this, null);
        this._sessions = new Map();
        this._pages = new Map(); // targetId -> PageWrapper
        this._pendingPageSetups = new Map(); // targetId -> { resolve, reject, authUser, initScripts, browserContextId }
        this._inFlightCreate = null; // Promise resolved once Target.createTarget registers _pendingPageSetups
        this._createQueue = Promise.resolve();
        this._sessionInitializers = [];
        this._popupInitializers = [];
        this._closed = false;

        this._ws.addEventListener('message', (event) => {
            this._onMessage(event.data);
        });
        this._ws.addEventListener('close', () => {
            for (const [, p] of this._pending) {
                p.reject(new Error('CDP WebSocket closed'));
            }
            this._pending.clear();
        });

        this._rootSession.on('Target.attachedToTarget', (params) => {
            this._handleAttachedToTarget(params);
        });
        this._rootSession.on('Target.detachedFromTarget', (params) => {
            const session = this._sessions.get(params.sessionId);
            if (session) {
                const targetId = params.targetId || session._targetId;
                if (targetId) {
                    const page = this._pages.get(targetId);
                    if (page) {
                        page._closed = true;
                        page._cleanupListeners();
                        this._pages.delete(targetId);
                    }
                }
                session._emit('Session.detached', params);
                session.dispose();
                this._sessions.delete(params.sessionId);
            }
        });

        this._exitCleanup = () => {
            try {
                if (this._proc && this._proc.exitCode === null) {
                    this._proc.kill('SIGKILL');
                }
            } catch (_) {}
            removeDirWithRetrySync(this._userDataDir);
        };
        process.on('exit', this._exitCleanup);
    }

    addSessionInitializer(fn) {
        this._sessionInitializers.push(fn);
    }

    addPopupInitializer(fn) {
        this._popupInitializers.push(fn);
    }

    _onMessage(rawData) {
        let msg;
        try {
            msg = JSON.parse(typeof rawData === 'string' ? rawData : rawData.toString());
        } catch (_) {
            return;
        }
        if (msg.id !== undefined) {
            const p = this._pending.get(msg.id);
            if (!p) return;
            this._pending.delete(msg.id);
            if (msg.error) {
                p.reject(new Error(`CDP ${p.method} error (${msg.error.code}): ${msg.error.message}`));
            } else {
                p.resolve(msg.result || {});
            }
            return;
        }
        if (msg.method) {
            if (msg.sessionId) {
                const session = this._sessions.get(msg.sessionId);
                if (session) session._emit(msg.method, msg.params || {});
            } else {
                this._rootSession._emit(msg.method, msg.params || {});
            }
        }
    }

    _send(method, params = {}, sessionId = null) {
        if (this._ws.readyState !== WebSocket.OPEN) {
            return Promise.reject(new Error(`CDP WebSocket not open when sending ${method}`));
        }
        const id = this._nextId++;
        const payload = { id, method, params };
        if (sessionId) payload.sessionId = sessionId;
        return new Promise((resolve, reject) => {
            this._pending.set(id, { resolve, reject, method });
            this._ws.send(JSON.stringify(payload));
        });
    }

    send(method, params = {}) {
        return this._rootSession.send(method, params);
    }

    async _initAutoAttach() {
        await this.send('Target.setAutoAttach', {
            autoAttach: true,
            waitForDebuggerOnStart: true,
            flatten: true
        });
    }

    async _handleAttachedToTarget(params) {
        const { sessionId, targetInfo, waitingForDebugger } = params;
        const session = new CdpSession(this, sessionId);
        this._sessions.set(sessionId, session);

        const targetId = targetInfo?.targetId;
        const targetType = targetInfo?.type;
        session._targetId = targetId || null;
        session._browserContextId = targetInfo?.browserContextId || null;

        if (targetType !== 'page') {
            if (waitingForDebugger) {
                await session.send('Runtime.runIfWaitingForDebugger').catch(() => {});
            }
            return;
        }

        if (this._inFlightCreate) {
            await this._inFlightCreate.catch(() => {});
        }

        const pendingSetup = targetId ? this._pendingPageSetups.get(targetId) : null;

        try {
            await session.send('Page.enable');
            await session.send('Runtime.enable');
            await session.send('Log.enable');
            await session.send('DOM.enable');

            if (pendingSetup) {
                this._pendingPageSetups.delete(targetId);
                session._browserContextId = pendingSetup.browserContextId || session._browserContextId;
                if (pendingSetup.authUser !== undefined) {
                    const serializedUser = JSON.stringify(pendingSetup.authUser);
                    await session.send('Page.addScriptToEvaluateOnNewDocument', {
                        source: `window.__SCOREPO_E2E_AUTH__ = ${serializedUser};`
                    });
                }
                for (const scriptSource of pendingSetup.initScripts || []) {
                    await session.send('Page.addScriptToEvaluateOnNewDocument', {
                        source: scriptSource
                    });
                }
                for (const initFn of this._sessionInitializers) {
                    await initFn(session, { isPopup: false, targetInfo, browserContextId: pendingSetup.browserContextId });
                }
                const page = new PageWrapper(this, session, targetId, pendingSetup.browserContextId);
                this._pages.set(targetId, page);
                if (waitingForDebugger) {
                    await session.send('Runtime.runIfWaitingForDebugger');
                }
                pendingSetup.resolve(page);
            } else {
                // Popup or external page target (e.g., window.open)
                for (const initFn of this._popupInitializers) {
                    await initFn(session, { isPopup: true, targetInfo });
                }
                for (const initFn of this._sessionInitializers) {
                    await initFn(session, { isPopup: true, targetInfo });
                }
                const page = new PageWrapper(this, session, targetId, targetInfo?.browserContextId || null);
                this._pages.set(targetId, page);
                if (waitingForDebugger) {
                    await session.send('Runtime.runIfWaitingForDebugger');
                }
            }
        } catch (err) {
            if (pendingSetup) {
                pendingSetup.reject(err);
            }
            if (waitingForDebugger) {
                await session.send('Runtime.runIfWaitingForDebugger').catch(() => {});
            }
        }
    }

    async createBrowserContext() {
        const res = await this.send('Target.createBrowserContext', { disposeOnDetach: true });
        return res.browserContextId;
    }

    async disposeBrowserContext(browserContextId) {
        if (!browserContextId) return;
        await this.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
        for (const [targetId, page] of [...this._pages.entries()]) {
            if (page.browserContextId === browserContextId) {
                page._closed = true;
                page._cleanupListeners();
                this._pages.delete(targetId);
            }
        }
        for (const [sessionId, s] of [...this._sessions.entries()]) {
            if (s._browserContextId === browserContextId) {
                s._emit('Session.detached', { sessionId, targetId: s._targetId });
                s.dispose();
                this._sessions.delete(sessionId);
            }
        }
    }

    async newPage({ browserContextId, authUser, initScripts = [] } = {}) {
        const runCreate = async () => {
            let resolvePage;
            let rejectPage;
            const pagePromise = new Promise((resolve, reject) => {
                resolvePage = resolve;
                rejectPage = reject;
            });

            let releaseFlight;
            this._inFlightCreate = new Promise((r) => { releaseFlight = r; });

            try {
                const createParams = { url: 'about:blank' };
                if (browserContextId) createParams.browserContextId = browserContextId;

                const { targetId } = await this.send('Target.createTarget', createParams);
                this._pendingPageSetups.set(targetId, {
                    resolve: resolvePage,
                    reject: rejectPage,
                    authUser,
                    initScripts,
                    browserContextId: browserContextId || null
                });
            } catch (err) {
                rejectPage(err);
            } finally {
                releaseFlight();
                this._inFlightCreate = null;
            }

            return pagePromise;
        };

        const chained = this._createQueue.then(runCreate, runCreate);
        this._createQueue = chained.catch(() => {});
        return chained;
    }

    async _closePage(page) {
        this._pages.delete(page.targetId);
        await this.send('Target.closeTarget', { targetId: page.targetId }).catch(() => {});
        const s = this._sessions.get(page.sessionId);
        if (s) {
            s._emit('Session.detached', { sessionId: page.sessionId, targetId: page.targetId });
            s.dispose();
            this._sessions.delete(page.sessionId);
        }
    }

    async close() {
        if (this._closed) return;
        this._closed = true;
        process.off('exit', this._exitCleanup);

        for (const page of [...this._pages.values()]) {
            await page.close().catch(() => {});
        }
        this._pages.clear();

        for (const [sessionId, s] of [...this._sessions.entries()]) {
            s._emit('Session.detached', { sessionId, targetId: s._targetId });
            s.dispose();
            this._sessions.delete(sessionId);
        }

        if (this._ws.readyState === WebSocket.OPEN) {
            await Promise.race([
                this.send('Browser.close').catch(() => {}),
                delay(1500)
            ]);
            try { this._ws.close(); } catch (_) {}
        }

        if (this._proc && this._proc.exitCode === null) {
            const exitWait = new Promise((resolve) => {
                this._proc.once('exit', resolve);
            });
            try { this._proc.kill(); } catch (_) {}
            await Promise.race([exitWait, delay(2000)]);
            if (this._proc.exitCode === null) {
                try { this._proc.kill('SIGKILL'); } catch (_) {}
                await Promise.race([exitWait, delay(1500)]);
            }
            if (this._proc.exitCode === null && process.platform === 'win32' && this._proc.pid) {
                await new Promise((resolve) => {
                    const tk = spawn('taskkill', ['/PID', String(this._proc.pid), '/T', '/F'], {
                        stdio: 'ignore',
                        windowsHide: true
                    });
                    tk.once('error', resolve);
                    tk.once('exit', resolve);
                });
                await Promise.race([exitWait, delay(1500)]);
            }
        }

        await removeDirWithRetry(this._userDataDir);
    }
}

export async function launchChrome({
    headless = true,
    throttleBackgroundTabs = false,
    windowSize = '1440,900',
    extraArgs = [],
    chromePath = DEFAULT_CHROME_PATH,
    timeoutMs = 20000
} = {}) {
    if (!fs.existsSync(chromePath)) {
        throw new Error(`Chrome executable not found at "${chromePath}". Set CHROME_PATH env var if installed elsewhere.`);
    }

    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scorepo-e2e-chrome-'));
    const args = [
        '--remote-debugging-port=0',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-gpu-sandbox',
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--autoplay-policy=no-user-gesture-required',
        '--enable-precise-memory-info',
        '--mute-audio',
        `--window-size=${windowSize}`,
        `--user-data-dir=${userDataDir}`
    ];

    if (headless) {
        args.push('--headless=new');
    }
    if (!throttleBackgroundTabs) {
        args.push(
            '--disable-background-timer-throttling',
            '--disable-backgrounding-occluded-windows',
            '--disable-renderer-backgrounding'
        );
    }
    if (Array.isArray(extraArgs) && extraArgs.length > 0) {
        args.push(...extraArgs);
    }

    const proc = spawn(chromePath, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
    });

    const wsUrl = await new Promise((resolve, reject) => {
        let stderrBuf = '';
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            cleanupListeners();
            try { proc.kill('SIGKILL'); } catch (_) {}
            removeDirWithRetrySync(userDataDir);
            reject(new Error(`Timed out waiting for Chrome DevTools WebSocket URL. stderr:\n${stderrBuf}`));
        }, timeoutMs);

        const onStderr = (chunk) => {
            stderrBuf += chunk.toString();
            const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s\r\n]+)/);
            if (match && !settled) {
                settled = true;
                cleanupListeners();
                clearTimeout(timer);
                resolve(match[1]);
            }
        };

        const onError = (err) => {
            if (settled) return;
            settled = true;
            cleanupListeners();
            clearTimeout(timer);
            removeDirWithRetrySync(userDataDir);
            reject(new Error(`Failed to spawn Chrome: ${err.message}`));
        };

        const onExit = (code, signal) => {
            if (settled) return;
            settled = true;
            cleanupListeners();
            clearTimeout(timer);
            removeDirWithRetrySync(userDataDir);
            reject(new Error(`Chrome exited prematurely (code=${code}, signal=${signal}). stderr:\n${stderrBuf}`));
        };

        function cleanupListeners() {
            proc.stderr.off('data', onStderr);
            proc.off('error', onError);
            proc.off('exit', onExit);
        }

        proc.stderr.on('data', onStderr);
        proc.on('error', onError);
        proc.on('exit', onExit);
    });

    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out connecting to CDP WebSocket: ${wsUrl}`)), 10000);
        ws.addEventListener('open', () => {
            clearTimeout(timer);
            resolve();
        }, { once: true });
        ws.addEventListener('error', (err) => {
            clearTimeout(timer);
            reject(new Error(`CDP WebSocket error: ${err?.message || 'connection failed'}`));
        }, { once: true });
    });

    const browser = new CdpBrowser(proc, ws, userDataDir);
    await browser._initAutoAttach();
    return browser;
}
