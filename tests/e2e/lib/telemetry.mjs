import assert from 'node:assert/strict';

function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export function assertNoRuntimeErrors(pagesByLabel) {
    const entries = Array.isArray(pagesByLabel)
        ? pagesByLabel
        : Object.entries(pagesByLabel || {});

    for (const [label, page] of entries) {
        if (!page) continue;
        const pageErrs = page.getPageErrors();
        const consoleErrs = page.getConsoleErrors();
        assert.deepEqual(pageErrs, [], `Unexpected pageerror on ${label}: ${JSON.stringify(pageErrs)}`);
        assert.deepEqual(consoleErrs, [], `Unexpected console.error on ${label}: ${JSON.stringify(consoleErrs)}`);
    }
}

export async function waitForWebRtcFlow(page, {
    direction = 'inbound',
    minPeers = 1,
    minFrames = 5,
    timeout = 20000
} = {}) {
    const deadline = Date.now() + timeout;
    let lastStats = [];
    while (Date.now() <= deadline) {
        lastStats = await page.getWebRtcStats();
        const connected = lastStats.filter((entry) => {
            const isConn = entry.connectionState === 'connected' ||
                entry.iceConnectionState === 'connected' ||
                entry.iceConnectionState === 'completed';
            if (!isConn) return false;
            const streams = direction === 'outbound' ? entry.outboundVideo : entry.inboundVideo;
            return streams.some((s) => {
                const frames = direction === 'outbound'
                    ? (s.framesEncoded || s.framesSent || 0)
                    : (s.framesDecoded || s.framesReceived || 0);
                const bytes = direction === 'outbound' ? (s.bytesSent || 0) : (s.bytesReceived || 0);
                return frames >= minFrames && bytes > 0;
            });
        });
        if (connected.length >= minPeers) {
            return connected;
        }
        await delay(120);
    }
    throw new Error(
        `Timed out waiting for >= ${minPeers} ${direction} WebRTC peer(s) with >= ${minFrames} frames after ${timeout}ms. ` +
        `Last stats: ${JSON.stringify(lastStats)}`
    );
}

export async function measureWebRtcDelta(page, {
    direction = 'inbound',
    sampleMs = 2000
} = {}) {
    const t0 = performance.now();
    const snap0 = await page.getWebRtcStats();
    await delay(sampleMs);
    const t1 = performance.now();
    const snap1 = await page.getWebRtcStats();

    const dtSec = Math.max(0.1, (t1 - t0) / 1000);
    const closedPeerCount = snap1.filter((e) => e.connectionState === 'closed').length;

    const indexSnap = (snap) => {
        const map = new Map();
        const connected = [];
        for (const entry of snap) {
            if (entry.connectionState !== 'connected') continue;
            connected.push(entry);
            const list = direction === 'outbound' ? entry.outboundVideo : entry.inboundVideo;
            for (const st of list) {
                map.set(`${entry.index}:${st.id}`, st);
            }
        }
        return { map, connectedCount: connected.length };
    };

    const s0 = indexSnap(snap0);
    const s1 = indexSnap(snap1);

    const streams = [];
    for (const [key, cur] of s1.map.entries()) {
        const prev = s0.map.get(key);
        if (!prev) continue;
        const curFrames = direction === 'outbound'
            ? (cur.framesEncoded || cur.framesSent || 0)
            : (cur.framesDecoded || cur.framesReceived || 0);
        const prevFrames = direction === 'outbound'
            ? (prev.framesEncoded || prev.framesSent || 0)
            : (prev.framesDecoded || prev.framesReceived || 0);

        const deltaFrames = Math.max(0, curFrames - prevFrames);
        const curBytes = direction === 'outbound' ? (cur.bytesSent || 0) : (cur.bytesReceived || 0);
        const prevBytes = direction === 'outbound' ? (prev.bytesSent || 0) : (prev.bytesReceived || 0);
        const deltaBytes = Math.max(0, curBytes - prevBytes);

        let deltaDropped = 0;
        let dropRatio = 0;
        if (direction === 'inbound') {
            deltaDropped = Math.max(0, (cur.framesDropped || 0) - (prev.framesDropped || 0));
            const deltaReceived = Math.max(deltaFrames, (cur.framesReceived || 0) - (prev.framesReceived || 0));
            dropRatio = deltaDropped / Math.max(1, deltaReceived);
        }

        streams.push({
            key,
            fps: Number((deltaFrames / dtSec).toFixed(2)),
            bytesPerSec: Number((deltaBytes / dtSec).toFixed(1)),
            deltaFrames,
            deltaBytes,
            deltaDropped,
            dropRatio: Number(dropRatio.toFixed(4)),
            frameWidth: cur.frameWidth || 0,
            frameHeight: cur.frameHeight || 0
        });
    }

    const minFps = streams.length ? Math.min(...streams.map((s) => s.fps)) : 0;
    const maxFps = streams.length ? Math.max(...streams.map((s) => s.fps)) : 0;
    const minBytesPerSec = streams.length ? Math.min(...streams.map((s) => s.bytesPerSec)) : 0;
    const maxDropRatio = streams.length ? Math.max(...streams.map((s) => s.dropRatio)) : 0;

    return {
        dtSec: Number(dtSec.toFixed(3)),
        connectedPeerCount: s1.connectedCount,
        closedPeerCount,
        streams,
        minFps,
        maxFps,
        minBytesPerSec,
        maxDropRatio
    };
}

export async function assertWebRtcHealthy(page, {
    direction = 'inbound',
    minPeers = 1,
    minFrames = 5,
    sampleMs = 2000,
    minFps = 10,
    maxDropRatio = 0.08,
    minBytesPerSec = 1000,
    timeout = 20000
} = {}) {
    await waitForWebRtcFlow(page, { direction, minPeers, minFrames, timeout });
    const delta = await measureWebRtcDelta(page, { direction, sampleMs });
    assert.ok(
        delta.connectedPeerCount >= minPeers,
        `Expected >= ${minPeers} connected ${direction} peer(s), got ${delta.connectedPeerCount} (${JSON.stringify(delta)})`
    );
    assert.ok(
        delta.streams.length >= minPeers,
        `Expected >= ${minPeers} active ${direction} video stream(s), got ${delta.streams.length} (${JSON.stringify(delta)})`
    );
    assert.ok(
        delta.minFps >= minFps,
        `Expected ${direction} WebRTC FPS >= ${minFps}, got minFps=${delta.minFps} (${JSON.stringify(delta)})`
    );
    assert.ok(
        delta.minBytesPerSec >= minBytesPerSec,
        `Expected ${direction} WebRTC bytes/sec >= ${minBytesPerSec}, got ${delta.minBytesPerSec} (${JSON.stringify(delta)})`
    );
    if (direction === 'inbound') {
        assert.ok(
            delta.maxDropRatio <= maxDropRatio,
            `Expected inbound WebRTC dropRatio <= ${maxDropRatio}, got ${delta.maxDropRatio} (${JSON.stringify(delta)})`
        );
    }
    return delta;
}

export async function pollWebRtcFlow(page, {
    direction = 'inbound',
    minPeers = 1,
    minDeltaFrames = 10,
    minDeltaBytes = 5000,
    windowMs = 2000,
    timeout = 20000
} = {}) {
    await waitForWebRtcFlow(page, { direction, minPeers, minFrames: 2, timeout });
    const delta = await measureWebRtcDelta(page, { direction, sampleMs: windowMs });
    assert.ok(delta.streams.length >= minPeers, `Expected >= ${minPeers} ${direction} WebRTC streams, got ${delta.streams.length}`);
    for (const s of delta.streams) {
        assert.ok(
            s.deltaFrames >= minDeltaFrames,
            `Expected ${direction} stream ${s.key} deltaFrames >= ${minDeltaFrames} over ${windowMs}ms, got ${s.deltaFrames}`
        );
        assert.ok(
            s.deltaBytes >= minDeltaBytes,
            `Expected ${direction} stream ${s.key} deltaBytes >= ${minDeltaBytes} over ${windowMs}ms, got ${s.deltaBytes}`
        );
    }
    return delta;
}

export async function sampleCanvasSignature(page, selector) {
    return page.eval((sel) => {
        const canvas = document.querySelector(sel);
        if (!canvas) return { exists: false };
        const width = canvas.width || 0;
        const height = canvas.height || 0;
        const rect = canvas.getBoundingClientRect();
        const ctx = canvas.getContext('2d', { willReadFrequently: true }) || canvas.getContext('2d');
        if (!ctx || width === 0 || height === 0) {
            return {
                exists: true,
                width,
                height,
                clientWidth: rect.width,
                clientHeight: rect.height,
                nonBlank: false,
                nonUniform: false,
                distinctColors: 0,
                sig: ''
            };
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
                colors.add(`${red >> 2},${green >> 2},${blue >> 2},${alpha >> 2}`);
                if ((r + c) % 4 === 0) sigParts.push(`${red},${green},${blue}`);
            }
        }
        return {
            exists: true,
            width,
            height,
            clientWidth: rect.width,
            clientHeight: rect.height,
            nonBlank: nonBlankCount > 0,
            nonUniform: colors.size > 1,
            distinctColors: colors.size,
            sig: sigParts.join('|')
        };
    }, selector);
}

export async function measureCanvasPacing(page, selector, {
    sampleMs = 1500,
    bringToFront = true
} = {}) {
    if (bringToFront) {
        await page.bringToFront();
    }
    return page.eval(async (sel, ms) => {
        const canvas = document.querySelector(sel);
        if (!canvas) return { exists: false };
        const width = canvas.width || 0;
        const height = canvas.height || 0;
        const rect = canvas.getBoundingClientRect();
        const ctx = canvas.getContext('2d', { willReadFrequently: true }) || canvas.getContext('2d');

        const probeSparse = () => {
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
                    if (alpha > 0 && (red > 8 || green > 8 || blue > 8)) nonBlankCount++;
                    colors.add(`${red >> 2},${green >> 2},${blue >> 2},${alpha >> 2}`);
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

        const first = probeSparse();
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
            const fallbackTimer = setTimeout(finish, ms + 300);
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
        const second = probeSparse();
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
    }, selector, sampleMs);
}

export async function assertCanvasHealthy(page, selector, {
    sampleMs = 1500,
    minFps = 18,
    maxFrameGapMs = 180,
    requirePixelChange = false,
    bringToFront = true
} = {}) {
    const metrics = await measureCanvasPacing(page, selector, { sampleMs, bringToFront });
    assert.equal(metrics.exists, true, `Expected canvas ${selector} to exist`);
    assert.ok(metrics.width > 0 && metrics.height > 0, `Expected ${selector} dimensions > 0, got ${metrics.width}x${metrics.height}`);
    assert.equal(metrics.nonBlank, true, `Expected ${selector} to be non-blank`);
    assert.equal(metrics.nonUniform, true, `Expected ${selector} to be non-uniform`);
    assert.ok(
        metrics.rafFps >= minFps,
        `Expected ${selector} rafFps >= ${minFps}, got ${metrics.rafFps} (${JSON.stringify(metrics)})`
    );
    assert.ok(
        metrics.maxFrameGapMs <= maxFrameGapMs,
        `Expected ${selector} maxFrameGapMs <= ${maxFrameGapMs}, got ${metrics.maxFrameGapMs} (${JSON.stringify(metrics)})`
    );
    if (requirePixelChange) {
        assert.equal(metrics.pixelsChanged, true, `Expected ${selector} pixels to advance during ${sampleMs}ms`);
    }
    return metrics;
}

function computeOlsSlopeMBPerSec(samples) {
    if (samples.length < 2) return 0;
    const n = samples.length;
    let sumX = 0;
    let sumY = 0;
    let sumXY = 0;
    let sumXX = 0;
    for (const s of samples) {
        const x = s.tMs / 1000;
        const y = s.usedBytes / (1024 * 1024);
        sumX += x;
        sumY += y;
        sumXY += x * y;
        sumXX += x * x;
    }
    const denom = n * sumXX - sumX * sumX;
    if (Math.abs(denom) < 1e-9) return 0;
    return (n * sumXY - sumX * sumY) / denom;
}

export async function measureHeapStability(page, {
    durationMs = 8000,
    intervalMs = 2000,
    collectGarbage = true,
    stepFn = null
} = {}) {
    if (collectGarbage) {
        await page.session.send('HeapProfiler.enable').catch(() => {});
        await page.session.send('HeapProfiler.collectGarbage').catch(() => {});
    }

    const t0 = Date.now();
    const baseUsage = await page.getHeapUsage();
    const samples = [{
        tMs: 0,
        usedBytes: baseUsage.usedJSHeapSize,
        totalBytes: baseUsage.totalJSHeapSize
    }];

    const steps = Math.max(1, Math.round(durationMs / Math.max(250, intervalMs)));
    const sliceMs = Math.max(250, Math.round(durationMs / steps));

    for (let i = 0; i < steps; i++) {
        if (typeof stepFn === 'function') {
            await stepFn(i);
        }
        await delay(sliceMs);
        const u = await page.getHeapUsage();
        samples.push({
            tMs: Date.now() - t0,
            usedBytes: u.usedJSHeapSize,
            totalBytes: u.totalJSHeapSize
        });
    }

    if (collectGarbage) {
        await page.session.send('HeapProfiler.collectGarbage').catch(() => {});
    }
    const finalUsage = await page.getHeapUsage();
    const totalMs = Math.max(1, Date.now() - t0);
    samples.push({
        tMs: totalMs,
        usedBytes: finalUsage.usedJSHeapSize,
        totalBytes: finalUsage.totalJSHeapSize
    });

    const toMB = (bytes) => Number((bytes / (1024 * 1024)).toFixed(3));
    const baselineMB = toMB(baseUsage.usedJSHeapSize);
    const finalMB = toMB(finalUsage.usedJSHeapSize);
    const peakMB = toMB(Math.max(...samples.map((s) => s.usedBytes)));
    const netGrowthMB = Number((finalMB - baselineMB).toFixed(3));
    const ratio = Number((finalMB / Math.max(0.01, baselineMB)).toFixed(3));
    const growthRateMBPerMin = Number(((netGrowthMB / totalMs) * 60000).toFixed(3));
    const linearSlopeMBPerSec = Number(computeOlsSlopeMBPerSec(samples).toFixed(4));

    return {
        source: finalUsage.source || baseUsage.source || 'unknown',
        durationMs: totalMs,
        baselineMB,
        finalMB,
        peakMB,
        netGrowthMB,
        ratio,
        growthRateMBPerMin,
        linearSlopeMBPerSec,
        samples
    };
}

export function assertHeapBounded(metrics, {
    maxNetGrowthMB = 45,
    maxRatio = 1.65,
    maxSlopeMBPerSec = 1.5
} = {}) {
    assert.ok(
        metrics.netGrowthMB <= maxNetGrowthMB,
        `Expected net JS heap growth <= ${maxNetGrowthMB}MB, got ${metrics.netGrowthMB}MB (${JSON.stringify({
            baselineMB: metrics.baselineMB,
            finalMB: metrics.finalMB,
            peakMB: metrics.peakMB,
            ratio: metrics.ratio
        })})`
    );
    assert.ok(
        metrics.ratio <= maxRatio,
        `Expected JS heap final/baseline ratio <= ${maxRatio}, got ${metrics.ratio}`
    );
    assert.ok(
        metrics.linearSlopeMBPerSec <= maxSlopeMBPerSec,
        `Expected JS heap OLS slope <= ${maxSlopeMBPerSec}MB/s, got ${metrics.linearSlopeMBPerSec}MB/s`
    );
}

export async function createBroadcastObserver(harness, matchId) {
    const page = await harness.openRawPage({ pathWithQuery: '/index.html', authUser: null });
    await page.eval((mid) => {
        window.__e2eBcLog = [];
        window.__e2eBcChannel = new BroadcastChannel('scorepo_broadcast_' + mid);
        window.__e2eBcChannel.onmessage = (ev) => {
            window.__e2eBcLog.push({
                ts: Date.now(),
                data: ev.data
            });
        };
    }, matchId);

    return {
        page,
        async getMessages() {
            return page.eval(() => window.__e2eBcLog || []);
        },
        async waitForMessage(predicateFn, { timeout = 8000, interval = 75 } = {}) {
            const deadline = Date.now() + timeout;
            while (Date.now() <= deadline) {
                const msgs = await page.eval(() => window.__e2eBcLog || []);
                const match = msgs.find(predicateFn);
                if (match) return match;
                await delay(interval);
            }
            const msgs = await page.eval(() => window.__e2eBcLog || []);
            throw new Error(`Timed out waiting for BroadcastChannel message after ${timeout}ms; captured=${JSON.stringify(msgs)}`);
        },
        async clear() {
            await page.eval(() => {
                if (Array.isArray(window.__e2eBcLog)) window.__e2eBcLog.length = 0;
            });
        },
        async close() {
            await page.eval(() => {
                try { window.__e2eBcChannel?.close(); } catch (_) {}
            }).catch(() => {});
            await page.close().catch(() => {});
        }
    };
}

export async function measureFirestoreWrites(store, optionsOrAction, maybeAction) {
    const opts = typeof optionsOrAction === 'function' ? {} : (optionsOrAction || {});
    const asyncAction = typeof optionsOrAction === 'function' ? optionsOrAction : maybeAction;
    if (typeof asyncAction !== 'function') {
        throw new Error('measureFirestoreWrites requires an async action function');
    }

    const docPrefix = opts.docPrefix || '';
    const resetBefore = opts.resetBefore !== undefined ? opts.resetBefore : true;

    if (resetBefore) {
        store.resetWriteCounts();
    }
    const beforeTotal = store.getWriteCount('');
    const beforePrefix = docPrefix ? store.getWriteCount(docPrefix) : beforeTotal;

    const t0 = Date.now();
    const result = await asyncAction();
    const durationMs = Math.max(1, Date.now() - t0);

    const afterTotal = store.getWriteCount('');
    const afterPrefix = docPrefix ? store.getWriteCount(docPrefix) : afterTotal;

    const totalWrites = afterTotal - beforeTotal;
    const prefixWrites = afterPrefix - beforePrefix;

    return {
        result,
        totalWrites,
        prefixWrites,
        durationMs,
        writesPerSec: Number(((prefixWrites * 1000) / durationMs).toFixed(2))
    };
}
