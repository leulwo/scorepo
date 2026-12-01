/**
 * Shared broadcast compositor, offscreen layer caches, frame pacing,
 * and WebRTC SDP/bitrate helpers used by director_engine.js and broadcast_overlay.html.
 */

const VALID_FPS = [24, 30, 60];

export function getVideoEncodingTargets(res = '720p', viewerRole = 'program', fps = 30) {
    const isDirector = viewerRole === 'director';
    const cleanFps = VALID_FPS.includes(Number(fps)) ? Number(fps) : 30;
    const fpsMult = cleanFps === 60 ? 1.3 : (cleanFps === 24 ? 0.85 : 1.0);
    const minMult = cleanFps === 60 ? 1.15 : (cleanFps === 24 ? 0.85 : 1.0);

    let baseMax;
    let baseStart;
    let baseMin;

    if (res === '1080p') {
        baseMax = isDirector ? 5200000 : 8000000;
        baseStart = isDirector ? 3000 : 4500;
        baseMin = isDirector ? 1500 : 2000;
    } else if (res === '480p') {
        baseMax = isDirector ? 1600000 : 2500000;
        baseStart = isDirector ? 1000 : 1400;
        baseMin = isDirector ? 500 : 700;
    } else {
        baseMax = isDirector ? 3200000 : 4800000;
        baseStart = isDirector ? 1900 : 2800;
        baseMin = isDirector ? 950 : 1400;
    }

    return {
        maxBitrate: Math.round(baseMax * fpsMult),
        startBitrateKbps: Math.round(baseStart * fpsMult),
        minBitrateKbps: Math.round(baseMin * minMult),
        maxFramerate: cleanFps
    };
}

function upsertFmtpBitrateParams(line, minKbps, startKbps, maxKbps) {
    const spaceIdx = line.indexOf(' ');
    if (spaceIdx === -1) {
        return `${line} x-google-min-bitrate=${minKbps};x-google-start-bitrate=${startKbps};x-google-max-bitrate=${maxKbps}`;
    }
    const prefix = line.slice(0, spaceIdx + 1);
    const paramsStr = line.slice(spaceIdx + 1).trim();
    const parts = paramsStr ? paramsStr.split(';').map((p) => p.trim()).filter(Boolean) : [];
    const overrides = {
        'x-google-min-bitrate': String(minKbps),
        'x-google-start-bitrate': String(startKbps),
        'x-google-max-bitrate': String(maxKbps)
    };
    const seen = new Set();
    const updated = parts.map((part) => {
        const eqIdx = part.indexOf('=');
        if (eqIdx === -1) return part;
        const key = part.slice(0, eqIdx).trim();
        if (Object.prototype.hasOwnProperty.call(overrides, key)) {
            seen.add(key);
            return `${key}=${overrides[key]}`;
        }
        return part;
    });
    for (const [k, v] of Object.entries(overrides)) {
        if (!seen.has(k)) updated.push(`${k}=${v}`);
    }
    return `${prefix}${updated.join(';')}`;
}

export function applySdpBitrateHints(sdp, options = {}) {
    if (!sdp || typeof sdp !== 'string') return sdp;
    try {
        const opts = (options && typeof options === 'object') ? options : {};
        const res = opts.res || '720p';
        const viewerRole = opts.viewerRole || 'program';
        const fps = opts.fps || 30;
        const answerCeilingKbps = Number(opts.answerCeilingKbps) || 0;

        const targets = getVideoEncodingTargets(res, viewerRole, fps);
        const targetMaxKbps = Math.round(targets.maxBitrate / 1000);
        const maxBitrateKbps = answerCeilingKbps > 0 ? Math.min(targetMaxKbps, answerCeilingKbps) : targetMaxKbps;
        const startBitrateKbps = Math.min(targets.startBitrateKbps, maxBitrateKbps);
        const minBitrateKbps = Math.min(targets.minBitrateKbps, startBitrateKbps);
        const bitrateAttrs = `x-google-min-bitrate=${minBitrateKbps};x-google-start-bitrate=${startBitrateKbps};x-google-max-bitrate=${maxBitrateKbps}`;

        const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
        const lines = sdp.split(/\r?\n/);
        const out = [];

        let i = 0;
        while (i < lines.length) {
            const line = lines[i];
            if (!line.startsWith('m=video ')) {
                out.push(line);
                i++;
                continue;
            }

            // Collect entire m=video section up to next m= line or EOF
            const videoPts = line.split(/\s+/).slice(3);
            const section = [line];
            i++;
            while (i < lines.length && !lines[i].startsWith('m=')) {
                section.push(lines[i]);
                i++;
            }

            const fmtpPts = new Set();
            const codecPts = new Set();
            for (let j = 1; j < section.length; j++) {
                const sLine = section[j];
                if (sLine.startsWith('a=fmtp:')) {
                    fmtpPts.add(sLine.slice(7).split(/\s+/)[0]);
                } else if (sLine.startsWith('a=rtpmap:')) {
                    const rest = sLine.slice(9).trim();
                    const spacePos = rest.indexOf(' ');
                    const pt = spacePos === -1 ? rest : rest.slice(0, spacePos);
                    const codecPart = spacePos === -1 ? '' : rest.slice(spacePos + 1);
                    const codecName = codecPart.split('/')[0].toUpperCase();
                    if (videoPts.includes(pt) && ['H264', 'VP8', 'VP9', 'AV1'].includes(codecName)) {
                        codecPts.add(pt);
                    }
                }
            }

            // Strip any existing b=AS: or b=TIAS: lines inside m=video so RFC 4566 order is strictly enforced
            const cleaned = [section[0]];
            for (let j = 1; j < section.length; j++) {
                const sLine = section[j];
                if (sLine.startsWith('b=AS:') || sLine.startsWith('b=TIAS:')) continue;
                cleaned.push(sLine);
            }

            // RFC 4566 §5 media-line order: m=, i=, c=, b=, k=, a=
            // Insert b=AS:<kbps> immediately before the first k= or a= line (or end of m=/i=/c= lines, before trailing blank line)
            let insertIdx = cleaned.length;
            for (let j = 1; j < cleaned.length; j++) {
                if (cleaned[j] === '' || cleaned[j].startsWith('k=') || cleaned[j].startsWith('a=')) {
                    insertIdx = j;
                    break;
                }
            }
            cleaned.splice(insertIdx, 0, `b=AS:${maxBitrateKbps}`);

            for (let j = 0; j < cleaned.length; j++) {
                const sLine = cleaned[j];
                if (sLine.startsWith('a=fmtp:')) {
                    const pt = sLine.slice(7).split(/\s+/)[0];
                    if (codecPts.has(pt)) {
                        out.push(upsertFmtpBitrateParams(sLine, minBitrateKbps, startBitrateKbps, maxBitrateKbps));
                        continue;
                    }
                }
                out.push(sLine);
                if (sLine.startsWith('a=rtpmap:')) {
                    const rest = sLine.slice(9).trim();
                    const spacePos = rest.indexOf(' ');
                    const pt = spacePos === -1 ? rest : rest.slice(0, spacePos);
                    if (codecPts.has(pt) && !fmtpPts.has(pt)) {
                        out.push(`a=fmtp:${pt} ${bitrateAttrs}`);
                    }
                }
            }
        }

        return out.join(eol);
    } catch (_) {
        return sdp;
    }
}

export function createFramePacer({ fps = 30, onFrame } = {}) {
    let targetFps = Number(fps) > 0 ? Number(fps) : 30;
    let interval = 1000 / targetFps;
    let running = false;
    let rafId = null;
    let worker = null;
    let workerBlobUrl = null;
    let fallbackIntervalId = null;
    let nextFrameAt = 0;

    const isHidden = () => typeof document !== 'undefined' && document.hidden === true;

    const tick = (now) => {
        if (!running) return;
        const ts = Number.isFinite(now) ? now : performance.now();
        if (nextFrameAt === 0) {
            nextFrameAt = ts;
        }
        // ~1.5ms vsync tolerance avoids dropping 24/30fps frames on 60Hz displays
        if (ts + 1.5 < nextFrameAt) return;
        nextFrameAt += interval;
        // Clamp behind-schedule deadline so background/paused catch-up never bursts
        if (nextFrameAt <= ts - interval) {
            nextFrameAt = ts + interval;
        }
        if (typeof onFrame === 'function') {
            onFrame(ts);
        }
    };

    const stopHiddenDriver = () => {
        if (worker) {
            try { worker.terminate(); } catch (_) {}
            worker = null;
        }
        if (workerBlobUrl) {
            try { URL.revokeObjectURL(workerBlobUrl); } catch (_) {}
            workerBlobUrl = null;
        }
        if (fallbackIntervalId !== null) {
            clearInterval(fallbackIntervalId);
            fallbackIntervalId = null;
        }
    };

    const stopRafDriver = () => {
        if (rafId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(rafId);
        }
        rafId = null;
    };

    const onRaf = (now) => {
        if (!running || isHidden()) {
            rafId = null;
            return;
        }
        try {
            tick(now);
        } finally {
            if (running && !isHidden() && typeof requestAnimationFrame === 'function') {
                rafId = requestAnimationFrame(onRaf);
            } else {
                rafId = null;
            }
        }
    };

    const startHiddenDriver = () => {
        stopHiddenDriver();
        const tickMs = Math.max(8, Math.floor(interval / 2));
        if (typeof Worker !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
            try {
                const code = `let t=setInterval(()=>postMessage(0),${tickMs});onmessage=(e)=>{if(e.data==='stop'){clearInterval(t);close();}else if(typeof e.data==='number'){clearInterval(t);t=setInterval(()=>postMessage(0),e.data);}};`;
                workerBlobUrl = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
                worker = new Worker(workerBlobUrl);
                worker.onmessage = () => tick(performance.now());
                worker.onerror = () => {
                    stopHiddenDriver();
                    fallbackIntervalId = setInterval(() => tick(performance.now()), tickMs);
                };
                return;
            } catch (_) {
                stopHiddenDriver();
            }
        }
        fallbackIntervalId = setInterval(() => tick(performance.now()), tickMs);
    };

    const syncDriverMode = () => {
        if (!running) return;
        if (isHidden()) {
            stopRafDriver();
            startHiddenDriver();
        } else {
            stopHiddenDriver();
            if (rafId === null && typeof requestAnimationFrame === 'function') {
                rafId = requestAnimationFrame(onRaf);
            }
        }
    };

    const onVisibilityChange = () => {
        if (!running) return;
        nextFrameAt = 0;
        syncDriverMode();
    };

    return {
        start() {
            if (running) return;
            running = true;
            nextFrameAt = 0;
            if (typeof document !== 'undefined') {
                document.addEventListener('visibilitychange', onVisibilityChange);
            }
            syncDriverMode();
        },
        stop() {
            running = false;
            nextFrameAt = 0;
            if (typeof document !== 'undefined') {
                document.removeEventListener('visibilitychange', onVisibilityChange);
            }
            stopRafDriver();
            stopHiddenDriver();
        },
        setFps(newFps) {
            const clean = Number(newFps);
            if (!Number.isFinite(clean) || clean <= 0) return;
            targetFps = clean;
            interval = 1000 / targetFps;
            nextFrameAt = 0;
            if (running && isHidden()) {
                const tickMs = Math.max(8, Math.floor(interval / 2));
                if (worker) {
                    try { worker.postMessage(tickMs); } catch (_) { startHiddenDriver(); }
                } else {
                    startHiddenDriver();
                }
            }
        }
    };
}

export function drawContainedLogo(ctx, entry, centerX, centerY, maxW, maxH) {
    if (!entry || !entry.loaded || entry.failed) return;
    const img = entry.img;
    const nw = img.naturalWidth || maxW;
    const nh = img.naturalHeight || maxH;
    const scale = Math.min(maxW / nw, maxH / nh);
    const dw = nw * scale;
    const dh = nh * scale;
    try {
        ctx.drawImage(img, centerX - dw / 2, centerY - dh / 2, dw, dh);
    } catch (_) {}
}

export function createScorebugCache({
    showRedCardPips = true,
    clockFont = '800 13px Inter, monospace',
    teamFont = '900 18px Inter, system-ui, sans-serif',
    scoreFont = '900 24px Inter, system-ui, sans-serif'
} = {}) {
    const CACHE_W = 560;
    const CACHE_H = 140;
    const ORIGIN_CX = 280;
    const ORIGIN_Y = 48;

    const wingW = 152;
    const centerTopW = 114;
    const centerBotW = 138;
    const barH = 44;
    const totalW = wingW * 2 + centerTopW;
    const topTabW = 122;
    const topTabH = 22;

    let bodyCanvas = null;
    let bodyCtx = null;
    let fullCanvas = null;
    let fullCtx = null;
    let lastBodyKey = '';
    let lastFullKey = '';
    let fontLoadedTick = 0;

    if (typeof document !== 'undefined' && document.fonts?.ready) {
        document.fonts.ready.then(() => { fontLoadedTick++; }).catch(() => {});
    }

    const ensureCanvases = () => {
        if (!bodyCanvas && typeof document !== 'undefined') {
            bodyCanvas = document.createElement('canvas');
            bodyCanvas.width = CACHE_W;
            bodyCanvas.height = CACHE_H;
            bodyCtx = bodyCanvas.getContext('2d');
        }
        if (!fullCanvas && typeof document !== 'undefined') {
            fullCanvas = document.createElement('canvas');
            fullCanvas.width = CACHE_W;
            fullCanvas.height = CACHE_H;
            fullCtx = fullCanvas.getContext('2d');
        }
    };

    const renderBody = ({ codeA, codeB, sA, sB, rA, rB, logoA, logoB }) => {
        const ctx = bodyCtx;
        const cx = ORIGIN_CX;
        const y = ORIGIN_Y;
        ctx.clearRect(0, 0, CACHE_W, CACHE_H);
        ctx.save();

        ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
        ctx.shadowBlur = 18;
        ctx.shadowOffsetY = 6;

        // Left angled white team wing
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.moveTo(cx - centerTopW / 2 - wingW, y + 4);
        ctx.lineTo(cx - centerTopW / 2, y + 4);
        ctx.lineTo(cx - centerBotW / 2, y + barH);
        ctx.lineTo(cx - centerBotW / 2 - wingW + 10, y + barH);
        ctx.quadraticCurveTo(cx - centerBotW / 2 - wingW, y + barH, cx - centerBotW / 2 - wingW, y + barH - 10);
        ctx.closePath();
        ctx.fill();

        // Right angled white team wing
        ctx.beginPath();
        ctx.moveTo(cx + centerTopW / 2, y + 4);
        ctx.lineTo(cx + centerTopW / 2 + wingW, y + 4);
        ctx.lineTo(cx + centerBotW / 2 + wingW, y + barH - 10);
        ctx.quadraticCurveTo(cx + centerBotW / 2 + wingW, y + barH, cx + centerBotW / 2 + wingW - 10, y + barH);
        ctx.lineTo(cx + centerBotW / 2, y + barH);
        ctx.closePath();
        ctx.fill();

        // Center dark navy-teal trapezoid for score
        ctx.fillStyle = '#0b3550';
        ctx.beginPath();
        ctx.moveTo(cx - centerTopW / 2, y);
        ctx.lineTo(cx + centerTopW / 2, y);
        ctx.lineTo(cx + centerBotW / 2, y + barH);
        ctx.lineTo(cx - centerBotW / 2, y + barH);
        ctx.closePath();
        ctx.fill();

        ctx.shadowColor = 'transparent';
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;

        // Team codes
        ctx.font = teamFont;
        ctx.fillStyle = '#0f172a';
        ctx.textAlign = 'center';
        ctx.fillText(codeA, cx - centerBotW / 2 - (wingW - 36) / 2, y + 30);
        ctx.fillText(codeB, cx + centerBotW / 2 + (wingW - 36) / 2, y + 30);

        if (showRedCardPips) {
            ctx.fillStyle = '#dc2626';
            for (let i = 0; i < Math.min(3, rA); i++) {
                ctx.fillRect(cx - centerBotW / 2 - 22 - i * 10, y + 18, 7, 11);
            }
            for (let i = 0; i < Math.min(3, rB); i++) {
                ctx.fillRect(cx + centerBotW / 2 + 15 + i * 10, y + 18, 7, 11);
            }
        }

        // Score
        ctx.font = scoreFont;
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.fillText(`${sA} - ${sB}`, cx, y + 31);

        // Crests
        const leftCrestX = cx - centerTopW / 2 - wingW;
        const rightCrestX = cx + centerTopW / 2 + wingW;
        const crestY = y + barH / 2 + 2;
        drawContainedLogo(ctx, logoA, leftCrestX, crestY, 54, 54);
        drawContainedLogo(ctx, logoB, rightCrestX, crestY, 54, 54);

        ctx.restore();
    };

    const renderFull = (clockStr, addedTime) => {
        const ctx = fullCtx;
        const cx = ORIGIN_CX;
        const y = ORIGIN_Y;
        ctx.clearRect(0, 0, CACHE_W, CACHE_H);
        ctx.save();

        // Clock tab drawn behind body
        ctx.fillStyle = '#e2e8f0';
        ctx.beginPath();
        ctx.roundRect(cx - topTabW / 2, y - topTabH, topTabW, topTabH + 2, [8, 8, 0, 0]);
        ctx.fill();

        ctx.font = clockFont;
        ctx.fillStyle = '#0f172a';
        ctx.textAlign = 'center';
        ctx.fillText(addedTime && addedTime > 0 ? `${clockStr} +${addedTime}'` : clockStr, cx, y - 6);

        ctx.drawImage(bodyCanvas, 0, 0);
        ctx.restore();
    };

    return {
        draw(ctx, state) {
            if (!ctx || !state) return;
            ensureCanvases();
            if (!bodyCtx || !fullCtx) return;

            const {
                pos = 'top-left',
                codeA = 'TMA',
                codeB = 'TMB',
                sA = 0,
                sB = 0,
                rA = 0,
                rB = 0,
                clockStr = '00:00',
                addedTime = null,
                logoA = null,
                logoB = null
            } = state;

            const fontStatus = (typeof document !== 'undefined' && document.fonts) ? document.fonts.status : 'na';
            const bodyKey = [
                codeA,
                codeB,
                sA,
                sB,
                showRedCardPips ? Math.min(3, rA) : 0,
                showRedCardPips ? Math.min(3, rB) : 0,
                logoA?.img?.src || '',
                logoA?.loaded && !logoA?.failed ? 1 : 0,
                logoB?.img?.src || '',
                logoB?.loaded && !logoB?.failed ? 1 : 0,
                fontStatus,
                fontLoadedTick
            ].join('|');

            if (bodyKey !== lastBodyKey) {
                lastBodyKey = bodyKey;
                lastFullKey = '';
                renderBody({ codeA, codeB, sA, sB, rA, rB, logoA, logoB });
            }

            const fullKey = `${bodyKey}|${clockStr}|${addedTime || 0}`;
            if (fullKey !== lastFullKey) {
                lastFullKey = fullKey;
                renderFull(clockStr, addedTime);
            }

            let cx = 76 + totalW / 2;
            let y = 62;
            if (pos === 'top-center') {
                cx = 960;
                y = 62;
            } else if (pos === 'bottom') {
                cx = 960;
                y = 1080 - 94;
            }

            ctx.drawImage(fullCanvas, cx - ORIGIN_CX, y - ORIGIN_Y);
        }
    };
}

export function createCornerBugCache({
    font = '900 32px Impact, "Arial Narrow", Inter, system-ui, sans-serif'
} = {}) {
    const PAD = 20;
    const BOX_H = 44;
    const RADIUS = 10;
    const DOT_R = 10;

    let offCanvas = null;
    let offCtx = null;
    let lastKey = '';
    let cachedTotalW = 0;
    let fontLoadedTick = 0;

    if (typeof document !== 'undefined' && document.fonts?.ready) {
        document.fonts.ready.then(() => { fontLoadedTick++; }).catch(() => {});
    }

    const ensureCanvas = () => {
        if (!offCanvas && typeof document !== 'undefined') {
            offCanvas = document.createElement('canvas');
            offCtx = offCanvas.getContext('2d');
        }
    };

    const render = (statusText, isLive) => {
        offCtx.save();
        offCtx.font = font;
        const textW = offCtx.measureText(statusText).width;
        const padLeft = isLive ? 13 : 16;
        const dotSpace = isLive ? (DOT_R * 2 + 10) : 0;
        const padRight = 15;
        cachedTotalW = Math.round(padLeft + dotSpace + textW + padRight);
        offCtx.restore();

        offCanvas.width = cachedTotalW + PAD * 2;
        offCanvas.height = BOX_H + PAD * 2;

        const ctx = offCtx;
        const x = PAD;
        const y = PAD;

        ctx.clearRect(0, 0, offCanvas.width, offCanvas.height);
        ctx.save();

        ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
        ctx.shadowBlur = 14;
        ctx.shadowOffsetY = 4;
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.roundRect(x, y, cachedTotalW, BOX_H, RADIUS);
        ctx.fill();

        ctx.shadowColor = 'transparent';
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.roundRect(x, y, cachedTotalW, BOX_H, RADIUS);
        ctx.stroke();

        ctx.fillStyle = '#000000';
        if (isLive) {
            ctx.beginPath();
            ctx.arc(x + padLeft + DOT_R, y + BOX_H / 2, DOT_R, 0, Math.PI * 2);
            ctx.fill();
        }

        ctx.font = font;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(statusText, x + padLeft + dotSpace, y + BOX_H / 2 + 1);

        ctx.restore();
    };

    return {
        draw(ctx, { statusText = 'LIVE', isLive = true } = {}) {
            if (!ctx) return;
            ensureCanvas();
            if (!offCtx) return;

            const fontStatus = (typeof document !== 'undefined' && document.fonts) ? document.fonts.status : 'na';
            const key = `${statusText}|${isLive ? 1 : 0}|${fontStatus}|${fontLoadedTick}`;
            if (key !== lastKey) {
                lastKey = key;
                render(statusText, Boolean(isLive));
            }

            const destX = 1920 - 48 - cachedTotalW;
            const destY = 1080 - 40 - BOX_H;
            ctx.drawImage(offCanvas, destX - PAD, destY - PAD);
        }
    };
}
