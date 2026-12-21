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

function getAlertTheme(type, teamColor) {
    const cleanTeam = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(String(teamColor || '').trim())
        ? String(teamColor).trim()
        : '';
    const isNearWhite = cleanTeam.toLowerCase() === '#ffffff' || cleanTeam.toLowerCase() === '#fff';
    const barColor = (!isNearWhite && cleanTeam) ? cleanTeam : '';
    if (type === 'goal') {
        return { title: 'GOAL', accent: '#22c55e', bar: barColor || '#15803d', tagBg: '#16a34a', tagText: '#ffffff', cardColor: null };
    }
    if (type === 'yellow') {
        return { title: 'YELLOW CARD', accent: '#facc15', bar: barColor || '#b45309', tagBg: '#facc15', tagText: '#111827', cardColor: '#facc15' };
    }
    if (type === 'red') {
        return { title: 'RED CARD', accent: '#ef4444', bar: barColor || '#991b1b', tagBg: '#dc2626', tagText: '#ffffff', cardColor: '#ef4444' };
    }
    if (type === 'sub') {
        return { title: 'SUBSTITUTION', accent: '#38bdf8', bar: barColor || '#0369a1', tagBg: '#0284c7', tagText: '#ffffff', cardColor: null };
    }
    return { title: 'MATCH ALERT', accent: '#3b82f6', bar: barColor || '#1d4ed8', tagBg: '#2563eb', tagText: '#ffffff', cardColor: null };
}

function drawSlantedRect(ctx, x, y, w, h, slant = 16) {
    ctx.beginPath();
    ctx.moveTo(x + slant, y);
    ctx.lineTo(x + w, y);
    ctx.lineTo(x + w - slant, y + h);
    ctx.lineTo(x, y + h);
    ctx.closePath();
}

export function drawProAlertBug(ctx, alert, { now = performance.now(), getImage = null } = {}) {
    if (!ctx || !alert) return false;
    const elapsed = now - alert.startTime;
    const duration = Number(alert.duration) || 7500;
    if (elapsed < 0 || elapsed > duration) return false;

    const easeOut = (t) => 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 3);
    let alpha = 1;
    let slideX = 0;
    if (elapsed < 420) {
        const p = easeOut(elapsed / 420);
        alpha = p;
        slideX = (1 - p) * -140;
    } else if (elapsed > duration - 360) {
        const p = Math.max(0, (duration - elapsed) / 360);
        alpha = p;
        slideX = (1 - p) * -90;
    }

    const theme = getAlertTheme(alert.type, alert.teamColor);
    const playerName = String(alert.playerName || alert.detail || '').trim();
    const teamName = String(alert.teamName || '').trim();
    const subLine = alert.subDetail ? `${teamName ? teamName + ' • ' : ''}${alert.subDetail}` : teamName;
    const scoreText = alert.type === 'goal' && alert.scoreText ? String(alert.scoreText).trim() : '';
    const minStr = alert.minute ? String(alert.minute).trim() : '';

    ctx.save();
    ctx.globalAlpha = alpha;

    const baseX = 58 + slideX;
    const baseY = 1080 - 152;
    const avatarR = 44;
    const avatarCx = baseX + avatarR + 6;
    const avatarCy = baseY + 54;
    const barLeft = baseX + 54;
    const topH = 30;
    const bodyH = 68;
    const slant = 14;

    ctx.font = '900 25px "Cabinet Grotesk", Inter, system-ui, sans-serif';
    const nameW = Math.min(420, Math.ceil(ctx.measureText(playerName.slice(0, 32)).width));
    ctx.font = '700 14px Inter, system-ui, sans-serif';
    const subW = Math.min(420, Math.ceil(ctx.measureText(subLine.slice(0, 44)).width));
    ctx.font = '900 22px "Cabinet Grotesk", Inter, system-ui, sans-serif';
    const scoreW = scoreText ? Math.ceil(ctx.measureText(scoreText).width) + 34 : 0;
    const contentW = Math.max(240, Math.max(nameW, subW + 26));
    const bodyW = 68 + contentW + (scoreW ? scoreW + 18 : 26);

    // Soft broadcast shadow behind main slanted bar
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.58)';
    ctx.shadowBlur = 24;
    ctx.shadowOffsetY = 10;
    ctx.fillStyle = '#09111f';
    drawSlantedRect(ctx, barLeft, baseY + topH - 2, bodyW, bodyH, slant);
    ctx.fill();
    ctx.restore();

    // Slanted body metallic sheen & border
    const bodyGrad = ctx.createLinearGradient(barLeft, baseY + topH, barLeft + bodyW, baseY + topH + bodyH);
    bodyGrad.addColorStop(0, '#0f1b2e');
    bodyGrad.addColorStop(1, '#070d18');
    ctx.fillStyle = bodyGrad;
    drawSlantedRect(ctx, barLeft, baseY + topH - 2, bodyW, bodyH, slant);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1.25;
    ctx.stroke();

    // Slanted team-colour stripe along bottom edge
    ctx.fillStyle = theme.bar;
    drawSlantedRect(ctx, barLeft + 2, baseY + topH + bodyH - 6, bodyW - 4, 5, 4);
    ctx.fill();

    // Slanted top tag bar
    const tagLabel = minStr ? `${theme.title}  •  ${minStr}` : theme.title;
    ctx.font = '900 14px Inter, system-ui, sans-serif';
    const tagTextW = Math.ceil(ctx.measureText(tagLabel).width);
    const cardIconW = theme.cardColor ? 22 : 0;
    const tagW = 54 + cardIconW + tagTextW + 24;
    ctx.fillStyle = theme.tagBg;
    drawSlantedRect(ctx, barLeft + 8, baseY, tagW, topH, 10);
    ctx.fill();

    let tagCursorX = barLeft + 54;
    if (theme.cardColor) {
        ctx.save();
        ctx.translate(tagCursorX + 6, baseY + topH / 2);
        ctx.rotate(-0.16);
        ctx.fillStyle = theme.cardColor;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.roundRect(-5, -8, 11, 16, 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
        tagCursorX += cardIconW;
    }
    ctx.fillStyle = theme.tagText;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(tagLabel, tagCursorX, baseY + topH / 2 + 1);

    // Player Name & Team Crest + Team Name
    const textX = barLeft + 58;
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 25px "Cabinet Grotesk", Inter, system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText(playerName.slice(0, 32), textX, baseY + topH + 22);

    let subCursorX = textX;
    const logoEntry = alert.teamLogo && getImage ? getImage(alert.teamLogo) : null;
    if (logoEntry && logoEntry.loaded && !logoEntry.failed) {
        drawContainedLogo(ctx, logoEntry, subCursorX + 10, baseY + topH + 48, 18, 18);
        subCursorX += 24;
    }
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '700 14px Inter, system-ui, sans-serif';
    ctx.fillText(subLine.slice(0, 44), subCursorX, baseY + topH + 49);

    // Live Score Pill on right for Goals
    if (scoreText) {
        const pillW = scoreW;
        const pillH = 40;
        const pillX = barLeft + bodyW - pillW - 18;
        const pillY = baseY + topH + (bodyH - pillH) / 2 - 2;
        ctx.fillStyle = theme.bar;
        drawSlantedRect(ctx, pillX, pillY, pillW, pillH, 9);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = '900 21px "Cabinet Grotesk", Inter, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(scoreText, pillX + pillW / 2, pillY + pillH / 2 + 1);
    }

    // Circular Player Portrait (or Team Crest / Initials fallback) overlapping left edge
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = 16;
    ctx.shadowOffsetY = 5;
    ctx.fillStyle = '#0b1220';
    ctx.beginPath();
    ctx.arc(avatarCx, avatarCy, avatarR, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    const photoEntry = alert.playerPhoto && getImage ? getImage(alert.playerPhoto) : null;
    ctx.save();
    ctx.beginPath();
    ctx.arc(avatarCx, avatarCy, avatarR - 3, 0, Math.PI * 2);
    ctx.clip();
    if (photoEntry && photoEntry.loaded && !photoEntry.failed) {
        const img = photoEntry.img;
        const nw = img.naturalWidth || img.width || 1;
        const nh = img.naturalHeight || img.height || 1;
        const diam = (avatarR - 3) * 2;
        const scale = Math.max(diam / nw, diam / nh);
        const dw = nw * scale;
        const dh = nh * scale;
        try {
            ctx.drawImage(img, avatarCx - dw / 2, avatarCy - dh / 2, dw, dh);
        } catch {}
    } else if (logoEntry && logoEntry.loaded && !logoEntry.failed) {
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(avatarCx - avatarR, avatarCy - avatarR, avatarR * 2, avatarR * 2);
        drawContainedLogo(ctx, logoEntry, avatarCx, avatarCy, avatarR * 1.35, avatarR * 1.35);
    } else {
        const g = ctx.createLinearGradient(avatarCx - avatarR, avatarCy - avatarR, avatarCx + avatarR, avatarCy + avatarR);
        g.addColorStop(0, theme.bar);
        g.addColorStop(1, '#0f172a');
        ctx.fillStyle = g;
        ctx.fillRect(avatarCx - avatarR, avatarCy - avatarR, avatarR * 2, avatarR * 2);
        const initials = playerName.split(/\s+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 2).toUpperCase() || 'TV';
        ctx.fillStyle = '#ffffff';
        ctx.font = '900 26px "Cabinet Grotesk", Inter, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(initials, avatarCx, avatarCy + 1);
    }
    ctx.restore();

    // Crisp outer team-colour ring around avatar
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(avatarCx, avatarCy, avatarR - 1, 0, Math.PI * 2);
    ctx.stroke();

    ctx.restore();
    return true;
}

// ============================================================================
// BROADCAST LINEUP GRAPHIC (1920x1080 TV OVERLAY OVER LIVE VIDEO)
// ============================================================================

function sanitizeBroadcastHex(hex, fallback) {
    const raw = String(hex || '').trim();
    if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(raw)) return fallback;
    if (raw.length === 4) {
        return `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`.toLowerCase();
    }
    return raw.toLowerCase();
}

function isNeutralBroadcastHex(hex) {
    const clean = sanitizeBroadcastHex(hex, '');
    if (!clean) return true;
    const r = parseInt(clean.slice(1, 3), 16);
    const g = parseInt(clean.slice(3, 5), 16);
    const b = parseInt(clean.slice(5, 7), 16);
    const lum = (0.299 * r + 0.587 * g + 0.114 * b);
    return lum > 228 || lum < 24;
}

const logoColorPaletteCache = new Map();

function rgbToHex(r, g, b) {
    const c = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
    return `#${c(r)}${c(g)}${c(b)}`;
}

function hexToRgb(hex) {
    const m = /^#([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mixHex(hexA, hexB, t) {
    const a = hexToRgb(hexA);
    const b = hexToRgb(hexB);
    if (!a || !b) return hexA || hexB || '#16a34a';
    return rgbToHex(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t);
}

function hexToRgba(hex, alpha) {
    const rgb = hexToRgb(hex);
    if (!rgb) return `rgba(22, 163, 74, ${alpha})`;
    return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

function extractLogoAccentColors(logoSrc, imgEntry) {
    const cacheKey = String(logoSrc || '').trim();
    if (!cacheKey || !imgEntry || !imgEntry.loaded || imgEntry.failed || !imgEntry.img) return null;
    if (logoColorPaletteCache.has(cacheKey)) return logoColorPaletteCache.get(cacheKey);
    try {
        const size = 36;
        const c = document.createElement('canvas');
        c.width = size;
        c.height = size;
        const g = c.getContext('2d', { willReadFrequently: true });
        if (!g) return null;
        g.drawImage(imgEntry.img, 0, 0, size, size);
        const data = g.getImageData(0, 0, size, size).data;
        const buckets = new Map();
        for (let i = 0; i < data.length; i += 4) {
            const a = data[i + 3];
            if (a < 140) continue;
            const r = data[i], gr = data[i + 1], b = data[i + 2];
            const max = Math.max(r, gr, b);
            const min = Math.min(r, gr, b);
            const sat = max - min;
            const lum = 0.299 * r + 0.587 * gr + 0.114 * b;
            if (sat < 26 || lum > 238 || lum < 20) continue;
            const qr = Math.round(r / 24) * 24;
            const qg = Math.round(gr / 24) * 24;
            const qb = Math.round(b / 24) * 24;
            const key = `${qr},${qg},${qb}`;
            const cur = buckets.get(key) || { score: 0, rSum: 0, gSum: 0, bSum: 0, count: 0 };
            const weight = 1 + (sat / 255) * 1.8;
            cur.score += weight;
            cur.rSum += r;
            cur.gSum += gr;
            cur.bSum += b;
            cur.count += 1;
            buckets.set(key, cur);
        }
        const ranked = [...buckets.values()]
            .sort((x, y) => y.score - x.score)
            .map((entry) => [
                Math.round(entry.rSum / entry.count),
                Math.round(entry.gSum / entry.count),
                Math.round(entry.bSum / entry.count)
            ]);
        if (ranked.length === 0) {
            logoColorPaletteCache.set(cacheKey, null);
            return null;
        }
        const dist = (u, v) => Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]);
        const pRgb = ranked[0];
        const sRgb = ranked.find((rgb) => dist(rgb, pRgb) >= 58) || null;
        const tRgb = ranked.find((rgb) => dist(rgb, pRgb) >= 58 && (!sRgb || dist(rgb, sRgb) >= 52)) || null;
        const primary = rgbToHex(pRgb[0], pRgb[1], pRgb[2]);
        const secondary = sRgb ? rgbToHex(sRgb[0], sRgb[1], sRgb[2]) : mixHex(primary, '#ffffff', 0.28);
        const tertiary = tRgb ? rgbToHex(tRgb[0], tRgb[1], tRgb[2]) : mixHex(secondary, '#ffffff', 0.22);
        const result = { primary, secondary, tertiary };
        logoColorPaletteCache.set(cacheKey, result);
        return result;
    } catch (_) {
        logoColorPaletteCache.set(cacheKey, null);
        return null;
    }
}

function getLineupAccentPalette(primaryColor, secondaryColor, logoPalette = null) {
    if (logoPalette && logoPalette.primary) {
        return {
            primary: logoPalette.primary,
            secondary: logoPalette.secondary || mixHex(logoPalette.primary, '#ffffff', 0.28),
            tertiary: logoPalette.tertiary || mixHex(logoPalette.primary, '#ffffff', 0.42),
            avatarRing: logoPalette.primary
        };
    }
    const pClean = sanitizeBroadcastHex(primaryColor, '');
    const sClean = sanitizeBroadcastHex(secondaryColor, '');
    const primary = (!isNeutralBroadcastHex(pClean) && pClean) ? pClean : '#16a34a';
    const secondary = (!isNeutralBroadcastHex(sClean) && sClean && sClean !== primary)
        ? sClean
        : mixHex(primary, '#ffffff', 0.26);
    const tertiary = mixHex(secondary, '#ffffff', 0.22);
    const avatarRing = pClean || primary;
    return { primary, secondary, avatarRing, tertiary };
}

function formatBroadcastPlayerLabel(fullName) {
    const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return 'PLAYER';
    if (parts.length === 1) return parts[0].toUpperCase();
    const first = parts[0];
    const last = parts[parts.length - 1];
    const combined = `${first[0]}. ${last}`;
    if (combined.length <= 15) return combined.toUpperCase();
    return last.slice(0, 15).toUpperCase();
}

function getPlayerInitials(fullName) {
    const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return 'XI';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function inferTacticalLineTier(player) {
    const pos = String(player?.pos || '').trim().toUpperCase();
    const y = Number(player?.y);
    if (pos === 'GK' || (Number.isFinite(y) && y >= 82)) return 0; // GK
    if (Number.isFinite(y) && y >= 60) return 1; // DEF
    if (Number.isFinite(y) && y >= 34) return 2; // MID
    return 3; // FWD
}

/**
 * Builds a self-contained, serializable broadcast lineup payload from matchData.
 * Used by both director_engine.js (canvas) and broadcast_overlay.html (canvas + DOM).
 */
export function buildBroadcastLineupPayload(matchData, side = 'A', opts = {}) {
    if (!matchData) return null;
    const teamKey = side === 'B' ? 'B' : 'A';
    const teamObj = teamKey === 'A' ? (matchData.teamA || {}) : (matchData.teamB || {});
    const lineupObj = teamKey === 'A' ? (matchData.lineupA || {}) : (matchData.lineupB || {});
    const squadPool = Array.isArray(matchData[`squad${teamKey}`]) ? matchData[`squad${teamKey}`] : [];
    const rosterMap = new Map();
    squadPool.forEach((p) => {
        if (p?.name) rosterMap.set(String(p.name).trim().toLowerCase(), p);
    });

    const rawStarters = Array.isArray(lineupObj.starters) && lineupObj.starters.length > 0
        ? lineupObj.starters
        : squadPool.filter((p) => p?.starter === true);
    const rawSubs = Array.isArray(lineupObj.subs) && lineupObj.subs.length > 0
        ? lineupObj.subs
        : squadPool.filter((p) => !rawStarters.some((s) => String(s?.name || '').trim().toLowerCase() === String(p?.name || '').trim().toLowerCase()));

    const enrich = (p, idx, isStarter) => {
        const key = String(p?.name || '').trim().toLowerCase();
        const fallback = rosterMap.get(key) || {};
        const xVal = Number(p?.x);
        const yVal = Number(p?.y);
        return {
            name: String(p?.name || fallback.name || `Player ${idx + 1}`).trim(),
            pos: String(p?.pos || fallback.pos || (isStarter ? 'CM' : 'SUB')).trim().toUpperCase(),
            isCap: Boolean(p?.isCap ?? fallback.isCap),
            image: p?.image || fallback.image || null,
            x: Number.isFinite(xVal) ? Math.max(6, Math.min(94, xVal)) : 50,
            y: Number.isFinite(yVal) ? Math.max(8, Math.min(94, yVal)) : (isStarter ? 50 : 90)
        };
    };

    const starters = rawStarters.map((p, idx) => enrich(p, idx, true));
    const subs = rawSubs.map((p, idx) => enrich(p, idx, false));

    const formation = String(lineupObj.formation || teamObj.formation || '').trim() || 'STARTING XI';
    const kitMeta = opts.kitMeta || {};
    const coach = String(lineupObj.coach || teamObj.coach || kitMeta.coach || '').trim();

    return {
        side: teamKey,
        teamName: String(teamObj.name || (teamKey === 'A' ? 'Team A' : 'Team B')).trim(),
        shortName: String(teamObj.shortName || teamObj.abbr || '').trim().toUpperCase(),
        teamLogo: teamObj.logo || 'logo.png',
        primaryColor: kitMeta.jerseyColor || teamObj.jerseyColor || '',
        secondaryColor: kitMeta.jerseyColorSecondary || teamObj.jerseyColorSecondary || '',
        formation,
        coach,
        tournamentName: String(matchData.tournamentName || opts.tournamentName || 'ScorePo TV').trim(),
        tournamentLogo: opts.tournamentLogo || matchData.tournamentLogo || 'logo.png',
        starters,
        subs
    };
}

/**
 * Draws the semi-transparent FIFA/World Cup-style broadcast lineup graphic onto a 1920x1080 canvas.
 * Returns { visible, hideScorebug } so the compositor can fade the scorebug cleanly.
 */
export function drawBroadcastLineup(ctx, state, { now = performance.now(), getImage = null } = {}) {
    if (!ctx || !state || (!state.active && !state.closingAt)) {
        return { visible: false, hideScorebug: false };
    }

    const ENTER_MS = 520;
    const EXIT_MS = 380;
    const elapsed = Math.max(0, now - (state.startedAt || now));
    let globalAlpha = 1;
    let frameScale = 1;

    if (state.closingAt) {
        const exitElapsed = Math.max(0, now - state.closingAt);
        if (exitElapsed >= EXIT_MS) {
            return { visible: false, hideScorebug: false };
        }
        const t = exitElapsed / EXIT_MS;
        globalAlpha = 1 - (t * t);
        frameScale = 1 - 0.025 * t;
    } else if (elapsed < ENTER_MS) {
        const t = elapsed / ENTER_MS;
        const ease = 1 - Math.pow(1 - t, 3);
        globalAlpha = ease;
        frameScale = 0.965 + 0.035 * ease;
    }

    const teamLogoEntry = state.teamLogo && getImage ? getImage(state.teamLogo) : null;
    const logoPalette = extractLogoAccentColors(state.teamLogo, teamLogoEntry);
    const palette = getLineupAccentPalette(state.primaryColor, state.secondaryColor, logoPalette);
    const frameW = 1260;
    const frameH = 910;
    const frameX = Math.round((1920 - frameW) / 2);
    const frameY = 122;
    const frameR = 24;

    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, globalAlpha));
    ctx.translate(1920 / 2, 1080 / 2);
    ctx.scale(frameScale, frameScale);
    ctx.translate(-1920 / 2, -1080 / 2);

    // 1. Soft broadcast drop shadow + outer multi-color accent frame
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = 36;
    ctx.shadowOffsetY = 14;
    const outerGrad = ctx.createLinearGradient(frameX, frameY, frameX + frameW, frameY + frameH);
    outerGrad.addColorStop(0, palette.primary);
    outerGrad.addColorStop(0.5, palette.secondary);
    outerGrad.addColorStop(1, palette.tertiary);
    ctx.fillStyle = outerGrad;
    ctx.beginPath();
    ctx.roundRect(frameX - 7, frameY - 7, frameW + 14, frameH + 14, frameR + 5);
    ctx.fill();
    ctx.restore();

    // Clip interior of the broadcast card
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(frameX, frameY, frameW, frameH, frameR);
    ctx.clip();

    // Glossy team-tinted dark-glass base over live stadium video (keeps camera clearly visible!)
    const glassGrad = ctx.createLinearGradient(frameX, frameY, frameX + frameW, frameY + frameH);
    glassGrad.addColorStop(0, hexToRgba(palette.primary, 0.22));
    glassGrad.addColorStop(0.5, 'rgba(8, 15, 24, 0.56)');
    glassGrad.addColorStop(1, hexToRgba(palette.secondary, 0.22));
    ctx.fillStyle = glassGrad;
    ctx.fillRect(frameX, frameY, frameW, frameH);

    // Subtle top diagonal gloss sheen for premium broadcast finish
    const glossSheen = ctx.createLinearGradient(frameX, frameY, frameX + frameW * 0.65, frameY + frameH * 0.45);
    glossSheen.addColorStop(0, 'rgba(255, 255, 255, 0.10)');
    glossSheen.addColorStop(0.45, 'rgba(255, 255, 255, 0.02)');
    glossSheen.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = glossSheen;
    ctx.fillRect(frameX, frameY, frameW, frameH);

    // 2. Top Header Bar
    const headerH = 96;
    const hdrGrad = ctx.createLinearGradient(frameX, frameY, frameX + frameW, frameY);
    hdrGrad.addColorStop(0, 'rgba(9, 13, 22, 0.94)');
    hdrGrad.addColorStop(0.5, 'rgba(13, 20, 34, 0.92)');
    hdrGrad.addColorStop(1, 'rgba(9, 13, 22, 0.94)');
    ctx.fillStyle = hdrGrad;
    ctx.fillRect(frameX, frameY, frameW, headerH);

    // Thin accent stripe under header
    const hdrLineGrad = ctx.createLinearGradient(frameX, frameY + headerH, frameX + frameW, frameY + headerH);
    hdrLineGrad.addColorStop(0, palette.primary);
    hdrLineGrad.addColorStop(0.55, palette.secondary);
    hdrLineGrad.addColorStop(1, palette.tertiary);
    ctx.fillStyle = hdrLineGrad;
    ctx.fillRect(frameX, frameY + headerH - 4, frameW, 4);

    // Left Tournament Crest Box
    const tourneyBoxW = 92;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
    ctx.fillRect(frameX, frameY, tourneyBoxW, headerH - 4);
    const tourneyLogoEntry = state.tournamentLogo && getImage ? getImage(state.tournamentLogo) : null;
    if (tourneyLogoEntry && tourneyLogoEntry.loaded && !tourneyLogoEntry.failed) {
        drawContainedLogo(ctx, tourneyLogoEntry, frameX + tourneyBoxW / 2, frameY + (headerH - 4) / 2, 62, 62);
    }

    // Center Team Crest + Bold Uppercase Team Name
    const teamTitle = String(state.teamName || 'TEAM').toUpperCase();
    ctx.font = '900 38px "Cabinet Grotesk", Inter, system-ui, sans-serif';
    const titleMetrics = ctx.measureText(teamTitle);
    const crestSize = 54;
    const titleGap = 16;
    const maxTitleW = Math.max(260, frameW - tourneyBoxW - 310 - crestSize - titleGap);
    const renderedTitleW = Math.min(titleMetrics.width, maxTitleW);
    const lockupW = crestSize + titleGap + renderedTitleW;
    const minLockupX = frameX + tourneyBoxW + 24;
    const maxLockupX = frameX + frameW - 250 - lockupW;
    const lockupStartX = Math.max(minLockupX, Math.min(maxLockupX, frameX + (frameW - lockupW) / 2));

    if (teamLogoEntry && teamLogoEntry.loaded && !teamLogoEntry.failed) {
        drawContainedLogo(ctx, teamLogoEntry, lockupStartX + crestSize / 2, frameY + headerH / 2 - 1, crestSize, crestSize);
    }
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(teamTitle, lockupStartX + crestSize + titleGap, frameY + headerH / 2 + 1, maxTitleW);

    // Right Formation Block
    const formText = String(state.formation || 'STARTING XI').toUpperCase();
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(203, 213, 225, 0.85)';
    ctx.font = '800 14px "Cabinet Grotesk", Inter, system-ui, sans-serif';
    ctx.fillText('FORMATION', frameX + frameW - 32, frameY + 29);
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 34px "Cabinet Grotesk", Inter, system-ui, sans-serif';
    ctx.fillText(formText, frameX + frameW - 32, frameY + 62);

    // 3. Bottom Footer Bar (Tournament Name)
    const footerH = 54;
    const footerY = frameY + frameH - footerH;
    const footGrad = ctx.createLinearGradient(frameX, footerY, frameX + frameW, footerY);
    footGrad.addColorStop(0, palette.primary);
    footGrad.addColorStop(0.25, '#0b1220');
    footGrad.addColorStop(0.75, '#0b1220');
    footGrad.addColorStop(1, palette.secondary);
    ctx.fillStyle = footGrad;
    ctx.fillRect(frameX, footerY, frameW, footerH);

    // Center highlighted tournament badge strip
    const tourneyText = String(state.tournamentName || 'SCOREPO TV').toUpperCase();
    ctx.font = '900 22px "Cabinet Grotesk", Inter, system-ui, sans-serif';
    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(tourneyText, frameX + frameW / 2, footerY + footerH / 2 + 1, frameW - 220);

    // Body region between Header & Footer
    const bodyY = frameY + headerH;
    const bodyH = frameH - headerH - footerH;

    // 4. Left Substitutes Panel (semi-transparent dark glass)
    const subsPanelX = frameX + 14;
    const subsPanelY = bodyY + 14;
    const subsPanelW = 380;
    const subsPanelH = bodyH - 28;

    ctx.fillStyle = 'rgba(8, 13, 22, 0.80)';
    ctx.beginPath();
    ctx.roundRect(subsPanelX, subsPanelY, subsPanelW, subsPanelH, 16);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Substitutes Heading
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 20px "Cabinet Grotesk", Inter, system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('SUBSTITUTES', subsPanelX + 22, subsPanelY + 32);

    ctx.fillStyle = palette.primary;
    ctx.fillRect(subsPanelX + 22, subsPanelY + 49, 64, 3.5);

    const hasCoach = Boolean(state.coach && String(state.coach).trim());
    const coachReserveH = hasCoach ? 82 : 16;
    const subsListTop = subsPanelY + 66;
    const subsListH = subsPanelH - 66 - coachReserveH;
    const subs = Array.isArray(state.subs) ? state.subs : [];

    if (subs.length === 0) {
        ctx.fillStyle = 'rgba(148, 163, 184, 0.75)';
        ctx.font = '700 16px Inter, system-ui, sans-serif';
        ctx.fillText('No substitutes listed', subsPanelX + 22, subsListTop + 26);
    } else {
        const maxRows = Math.min(subs.length, 15);
        const rowH = Math.min(44, Math.max(29, Math.floor(subsListH / maxRows)));
        const nameFontSize = rowH >= 38 ? 17 : rowH >= 33 ? 15 : 13.5;

        for (let i = 0; i < maxRows; i++) {
            const sub = subs[i];
            const ry = subsListTop + i * rowH;
            // Subtle zebra highlight
            if (i % 2 === 0) {
                ctx.fillStyle = 'rgba(255, 255, 255, 0.04)';
                ctx.beginPath();
                ctx.roundRect(subsPanelX + 12, ry + 2, subsPanelW - 24, rowH - 4, 7);
                ctx.fill();
            }

            // Position Pill (GK highlighted in amber)
            const posLabel = String(sub.pos || 'SUB').toUpperCase().slice(0, 4);
            const isGk = posLabel === 'GK';
            const pillW = 48;
            const pillH = Math.min(24, rowH - 10);
            const pillX = subsPanelX + 20;
            const pillY = ry + (rowH - pillH) / 2;

            ctx.fillStyle = isGk ? '#f59e0b' : 'rgba(255, 255, 255, 0.14)';
            ctx.beginPath();
            ctx.roundRect(pillX, pillY, pillW, pillH, 6);
            ctx.fill();

            ctx.fillStyle = isGk ? '#090e17' : '#e2e8f0';
            ctx.font = '900 11.5px "Cabinet Grotesk", Inter, system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(posLabel, pillX + pillW / 2, ry + rowH / 2 + 0.5);

            // Player Name
            const displaySubName = String(sub.name || '').toUpperCase();
            ctx.fillStyle = '#f8fafc';
            ctx.font = `800 ${nameFontSize}px "Cabinet Grotesk", Inter, system-ui, sans-serif`;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText(displaySubName, pillX + pillW + 12, ry + rowH / 2 + 0.5, subsPanelW - pillW - 64);

            if (sub.isCap) {
                ctx.fillStyle = '#facc15';
                ctx.beginPath();
                ctx.arc(subsPanelX + subsPanelW - 26, ry + rowH / 2, 10, 0, Math.PI * 2);
                ctx.fill();
                ctx.fillStyle = '#090e17';
                ctx.font = '900 11px Inter, system-ui, sans-serif';
                ctx.textAlign = 'center';
                ctx.fillText('C', subsPanelX + subsPanelW - 26, ry + rowH / 2 + 0.5);
            }
        }
    }

    // Optional Coach Footer (only shown if coach is set)
    if (hasCoach) {
        const coachY = subsPanelY + subsPanelH - 72;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(subsPanelX + 20, coachY);
        ctx.lineTo(subsPanelX + subsPanelW - 20, coachY);
        ctx.stroke();

        ctx.fillStyle = palette.tertiary;
        ctx.font = '900 12px "Cabinet Grotesk", Inter, system-ui, sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText('HEAD COACH', subsPanelX + 22, coachY + 22);

        ctx.fillStyle = '#ffffff';
        ctx.font = '900 21px "Cabinet Grotesk", Inter, system-ui, sans-serif';
        ctx.fillText(String(state.coach).trim().toUpperCase(), subsPanelX + 22, coachY + 48, subsPanelW - 44);
    }

    // 5. Right Tactical Pitch Area (transparent glass over live video!)
    const pitchX = subsPanelX + subsPanelW + 16;
    const pitchY = bodyY + 14;
    const pitchW = frameX + frameW - pitchX - 14;
    const pitchH = bodyH - 28;

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(pitchX, pitchY, pitchW, pitchH, 16);
    ctx.clip();

    // Subtle green-tinted broadcast scrim so white markings & names pop over bright stadium grass/stands
    const pitchScrim = ctx.createRadialGradient(
        pitchX + pitchW / 2, pitchY + pitchH * 0.55, 120,
        pitchX + pitchW / 2, pitchY + pitchH * 0.5, pitchW * 0.72
    );
    pitchScrim.addColorStop(0, 'rgba(6, 36, 20, 0.22)');
    pitchScrim.addColorStop(1, 'rgba(5, 18, 14, 0.48)');
    ctx.fillStyle = pitchScrim;
    ctx.fillRect(pitchX, pitchY, pitchW, pitchH);

    // Crisp translucent white full-pitch tactical markings (GK at bottom, attacking upwards)
    // Constrain pitch to authentic portrait proportions (~0.88:1) centered inside the panel
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.34)';
    ctx.lineWidth = 2.4;
    const mPadY = 24;
    const mPadX = 28;
    const bh = pitchH - mPadY * 2;
    const bw = Math.min(pitchW - mPadX * 2, Math.round(bh * 0.88));
    const bx = pitchX + Math.round((pitchW - bw) / 2);
    const by = pitchY + mPadY;
    const midX = bx + bw / 2;
    const midY = by + bh / 2;

    // Outer pitch boundary
    ctx.strokeRect(bx, by, bw, bh);

    // Halfway line + center circle + center spot
    ctx.beginPath();
    ctx.moveTo(bx, midY);
    ctx.lineTo(bx + bw, midY);
    ctx.stroke();

    const centerCircleR = Math.round(Math.min(bw, bh) * 0.118);
    ctx.beginPath();
    ctx.arc(midX, midY, centerCircleR, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(midX, midY, 4.5, 0, Math.PI * 2);
    ctx.fill();

    // Penalty box & 6-yard box dimensions (authentic full-pitch proportions)
    const penW = bw * 0.56;
    const penH = bh * 0.165;
    const sixW = bw * 0.26;
    const sixH = bh * 0.062;
    const penSpotOffset = penH * 0.68;
    const penArcR = Math.round(Math.min(bw, bh) * 0.095);

    // Top penalty area (attacking goal)
    ctx.strokeRect(midX - penW / 2, by, penW, penH);
    ctx.strokeRect(midX - sixW / 2, by, sixW, sixH);
    ctx.beginPath();
    ctx.arc(midX, by + penSpotOffset, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(midX, by + penSpotOffset, penArcR, Math.PI * 0.19, Math.PI * 0.81);
    ctx.stroke();

    // Bottom penalty area (defending goal)
    ctx.strokeRect(midX - penW / 2, by + bh - penH, penW, penH);
    ctx.strokeRect(midX - sixW / 2, by + bh - sixH, sixW, sixH);
    ctx.beginPath();
    ctx.arc(midX, by + bh - penSpotOffset, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(midX, by + bh - penSpotOffset, penArcR, Math.PI * 1.19, Math.PI * 1.81);
    ctx.stroke();

    // Corner arcs
    const cornerR = 16;
    ctx.beginPath(); ctx.arc(bx, by, cornerR, 0, Math.PI * 0.5); ctx.stroke();
    ctx.beginPath(); ctx.arc(bx + bw, by, cornerR, Math.PI * 0.5, Math.PI); ctx.stroke();
    ctx.beginPath(); ctx.arc(bx + bw, by + bh, cornerR, Math.PI, Math.PI * 1.5); ctx.stroke();
    ctx.beginPath(); ctx.arc(bx, by + bh, cornerR, Math.PI * 1.5, Math.PI * 2); ctx.stroke();

    // 6. Starting XI Nodes with Staggered Line-by-Line Reveal (GK -> DEF -> MID -> FWD)
    const starters = Array.isArray(state.starters) ? state.starters : [];
    const safeLeft = pitchX + 84;
    const safeRight = pitchX + pitchW - 84;
    const safeTop = by + 54;
    const safeBottom = by + bh - 44;

    const avatarR = 30;
    const avatarY = -16;
    const plateH = 26;
    const plateY = 14;
    const nameFont = '900 13.5px "Cabinet Grotesk", Inter, system-ui, sans-serif';

    ctx.font = nameFont;
    const placedNodes = starters.map((player) => {
        const label = formatBroadcastPlayerLabel(player.name);
        const textW = ctx.measureText(label).width;
        const plateW = Math.max(96, Math.min(144, textW + 20));
        const nx = safeLeft + (Math.max(4, Math.min(96, Number(player.x) || 50)) / 100) * (safeRight - safeLeft);
        const ny = safeTop + (Math.max(6, Math.min(95, Number(player.y) || 50)) / 100) * (safeBottom - safeTop);
        return { player, label, plateW, nx, ny };
    });

    // Lightweight 2D anti-overlap relaxation so nameplates & avatars never collide
    const minPitchX = pitchX + 14;
    const maxPitchX = pitchX + pitchW - 14;
    const minPitchY = by + 48;
    const maxPitchY = by + bh - 42;
    const minRowYGap = 86;
    for (let iter = 0; iter < 8; iter++) {
        for (let i = 0; i < placedNodes.length; i++) {
            for (let j = i + 1; j < placedNodes.length; j++) {
                const a = placedNodes[i];
                const b = placedNodes[j];
                const dx = b.nx - a.nx;
                const dy = b.ny - a.ny;
                const reqX = (a.plateW + b.plateW) / 2 + 12;
                const overlapX = reqX - Math.abs(dx);
                const overlapY = minRowYGap - Math.abs(dy);
                if (overlapX > 0 && overlapY > 0) {
                    if (Math.abs(dy) < 46) {
                        const dirX = dx === 0 ? (i % 2 === 0 ? 1 : -1) : Math.sign(dx);
                        const push = overlapX * 0.52;
                        a.nx -= dirX * push;
                        b.nx += dirX * push;
                    } else {
                        const dirY = dy === 0 ? 1 : Math.sign(dy);
                        const pushY = overlapY * 0.52;
                        a.ny -= dirY * pushY;
                        b.ny += dirY * pushY;
                    }
                }
            }
        }
        for (const n of placedNodes) {
            const halfW = n.plateW / 2;
            n.nx = Math.max(minPitchX + halfW, Math.min(maxPitchX - halfW, n.nx));
            n.ny = Math.max(minPitchY, Math.min(maxPitchY, n.ny));
        }
    }

    placedNodes.forEach(({ player, label, plateW, nx, ny }) => {
        const tier = inferTacticalLineTier(player);
        const revealDelay = 200 + tier * 150;
        const revealDur = 340;
        let pAlpha = 1;
        let pOffsetY = 0;
        let pScale = 1;

        if (!state.closingAt) {
            const pElapsed = elapsed - revealDelay;
            if (pElapsed <= 0) return;
            if (pElapsed < revealDur) {
                const t = pElapsed / revealDur;
                const ease = 1 - Math.pow(1 - t, 3);
                pAlpha = ease;
                pOffsetY = (1 - ease) * 26;
                pScale = 0.88 + 0.12 * ease;
            }
        }

        ctx.save();
        ctx.globalAlpha *= pAlpha;
        ctx.translate(nx, ny + pOffsetY);
        ctx.scale(pScale, pScale);

        // Soft broadcast shadow behind portrait
        ctx.save();
        ctx.shadowColor = 'rgba(0, 0, 0, 0.58)';
        ctx.shadowBlur = 14;
        ctx.shadowOffsetY = 4;
        ctx.fillStyle = '#0b1220';
        ctx.beginPath();
        ctx.arc(0, avatarY, avatarR, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        // Portrait photo or team-colored monogram fallback
        const photoEntry = player.image && getImage ? getImage(player.image) : null;
        ctx.save();
        ctx.beginPath();
        ctx.arc(0, avatarY, avatarR - 2.5, 0, Math.PI * 2);
        ctx.clip();

        if (photoEntry && photoEntry.loaded && !photoEntry.failed) {
            const img = photoEntry.img;
            const nw = img.naturalWidth || img.width || 1;
            const nh = img.naturalHeight || img.height || 1;
            const diam = (avatarR - 2.5) * 2;
            const scale = Math.max(diam / nw, diam / nh);
            const dw = nw * scale;
            const dh = nh * scale;
            // Slightly top-aligned crop so player faces stay centered
            const cropY = avatarY - dh * 0.44;
            try {
                ctx.drawImage(img, -dw / 2, cropY, dw, dh);
            } catch {}
        } else {
            const avGrad = ctx.createLinearGradient(-avatarR, avatarY - avatarR, avatarR, avatarY + avatarR);
            avGrad.addColorStop(0, palette.primary);
            avGrad.addColorStop(1, '#0f172a');
            ctx.fillStyle = avGrad;
            ctx.fillRect(-avatarR, avatarY - avatarR, avatarR * 2, avatarR * 2);

            ctx.fillStyle = '#ffffff';
            ctx.font = '900 20px "Cabinet Grotesk", Inter, system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(getPlayerInitials(player.name), 0, avatarY + 1);
        }
        ctx.restore();

        // Crisp jersey-colored portrait ring
        ctx.strokeStyle = palette.avatarRing;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(0, avatarY, avatarR - 1.5, 0, Math.PI * 2);
        ctx.stroke();

        // Position tag pill on the left edge of portrait
        const posText = String(player.pos || '').toUpperCase().slice(0, 3);
        if (posText) {
            const isGk = posText === 'GK';
            const tagW = 34;
            const tagH = 19;
            const tagX = -avatarR - 14;
            const tagY = avatarY + 5;
            ctx.fillStyle = isGk ? '#f59e0b' : 'rgba(9, 13, 22, 0.90)';
            ctx.beginPath();
            ctx.roundRect(tagX, tagY, tagW, tagH, 5);
            ctx.fill();
            ctx.strokeStyle = isGk ? '#fef08a' : palette.primary;
            ctx.lineWidth = 1.4;
            ctx.stroke();
            ctx.fillStyle = isGk ? '#090e17' : '#ffffff';
            ctx.font = '900 10px "Cabinet Grotesk", Inter, system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(posText, tagX + tagW / 2, tagY + tagH / 2 + 0.5);
        }

        // Gold Captain badge on top-right of portrait
        if (player.isCap) {
            ctx.fillStyle = '#facc15';
            ctx.beginPath();
            ctx.arc(avatarR - 3, avatarY - avatarR + 7, 10, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = '#090e17';
            ctx.lineWidth = 1.8;
            ctx.stroke();
            ctx.fillStyle = '#090e17';
            ctx.font = '900 10.5px Inter, system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('C', avatarR - 3, avatarY - avatarR + 7.5);
        }

        // Crisp White Broadcast Nameplate Pill below portrait
        const plateX = -plateW / 2;

        ctx.save();
        ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
        ctx.shadowBlur = 9;
        ctx.shadowOffsetY = 3;
        ctx.fillStyle = '#f8fafc';
        ctx.beginPath();
        ctx.roundRect(plateX, plateY, plateW, plateH, 5);
        ctx.fill();
        ctx.restore();

        // Thin team-accent bottom edge on nameplate
        ctx.fillStyle = palette.primary;
        ctx.fillRect(plateX + 5, plateY + plateH - 3, plateW - 10, 3);

        ctx.fillStyle = '#090e17';
        ctx.font = nameFont;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, 0, plateY + plateH / 2 - 0.5, plateW - 12);

        ctx.restore();
    });

    ctx.restore(); // pitch clip

    // Subtle crisp border around tactical pitch pane
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(pitchX, pitchY, pitchW, pitchH, 16);
    ctx.stroke();

    ctx.restore(); // card clip
    ctx.restore(); // global transform

    return { visible: true, hideScorebug: false };
}

function formatScorerGroupLine(scorers = []) {
    if (!Array.isArray(scorers) || scorers.length === 0) return '';
    const map = new Map();
    scorers.forEach((ev) => {
        const rawName = typeof ev === 'string' ? ev : String(ev?.name || '').trim();
        if (!rawName || rawName.toLowerCase() === 'goal') return;
        const min = typeof ev === 'object' && ev?.minute ? `${ev.minute}'` : '';
        const list = map.get(rawName) || [];
        if (min) list.push(min);
        map.set(rawName, list);
    });
    const parts = [];
    map.forEach((mins, name) => {
        const shortName = formatBroadcastPlayerLabel(name);
        parts.push(mins.length ? `${shortName} ${mins.join(', ')}` : shortName);
    });
    return parts.slice(0, 4).join('  •  ');
}

/**
 * Draws a Premier League-style full-width bottom scoreboard banner onto a 1920x1080 canvas.
 * Automatically derives team accent stripes from loaded team logos and displays goalscorers when available.
 * Returns { visible } so the compositor can hide the compact corner scorebug while this banner is on air.
 */
export function drawPremierBottomScoreboard(ctx, state, { now = performance.now(), getImage = null } = {}) {
    if (!ctx || !state || (!state.active && !state.closingAt)) {
        return { visible: false };
    }

    const ENTER_MS = 360;
    const EXIT_MS = 300;
    const elapsed = Math.max(0, now - (state.startedAt || now));
    let alpha = 1;
    let slideY = 0;

    if (state.closingAt) {
        const exitElapsed = Math.max(0, now - state.closingAt);
        if (exitElapsed >= EXIT_MS) return { visible: false };
        const t = exitElapsed / EXIT_MS;
        alpha = 1 - t * t;
        slideY = 28 * (t * t);
    } else if (elapsed < ENTER_MS) {
        const t = elapsed / ENTER_MS;
        const ease = 1 - Math.pow(1 - t, 3);
        alpha = ease;
        slideY = 28 * (1 - ease);
    }

    const logoAEntry = state.logoA && getImage ? getImage(state.logoA) : null;
    const logoBEntry = state.logoB && getImage ? getImage(state.logoB) : null;
    const palA = getLineupAccentPalette(state.colorA, '', extractLogoAccentColors(state.logoA, logoAEntry));
    const palB = getLineupAccentPalette(state.colorB, '', extractLogoAccentColors(state.logoB, logoBEntry));

    const scorersA = formatScorerGroupLine(state.scorersA);
    const scorersB = formatScorerGroupLine(state.scorersB);
    const hasScorers = Boolean(scorersA || scorersB);

    const barW = 1140;
    const barH = 74;
    const scorersH = hasScorers ? 34 : 0;
    const barX = Math.round((1920 - barW) / 2);
    const barY = hasScorers ? 892 : 924;
    const cx = 960;
    const scoreBoxW = 176;
    const wingW = (barW - scoreBoxW) / 2;

    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.translate(0, slideY);

    // Top clock / phase tab
    const tabW = 196;
    const tabH = 30;
    const tabX = cx - tabW / 2;
    const tabY = barY - tabH + 2;
    const isGoalReason = state.reason === 'goal';
    const tabBg = isGoalReason ? '#16a34a' : '#f8fafc';
    const tabTextCol = isGoalReason ? '#ffffff' : '#0f172a';
    const clockLabel = state.addedTime && state.addedTime > 0
        ? `${state.clockStr || ''} +${state.addedTime}'`
        : (state.clockStr || 'LIVE');

    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.42)';
    ctx.shadowBlur = 16;
    ctx.shadowOffsetY = 4;
    ctx.fillStyle = tabBg;
    ctx.beginPath();
    ctx.roundRect(tabX, tabY, tabW, tabH, [10, 10, 0, 0]);
    ctx.fill();
    ctx.restore();

    ctx.fillStyle = tabTextCol;
    ctx.font = '900 15px "Cabinet Grotesk", Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(clockLabel).toUpperCase(), cx, tabY + tabH / 2 - 0.5, tabW - 18);

    // Main horizontal bar shadow + clip
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.56)';
    ctx.shadowBlur = 28;
    ctx.shadowOffsetY = 10;
    ctx.fillStyle = '#0c1322';
    ctx.beginPath();
    ctx.roundRect(barX, barY, barW, barH + scorersH, 14);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(barX, barY, barW, barH + scorersH, 14);
    ctx.clip();

    // Left & right crisp broadcast wings
    const leftGrad = ctx.createLinearGradient(barX, barY, barX + wingW, barY);
    leftGrad.addColorStop(0, '#f8fafc');
    leftGrad.addColorStop(1, '#e2e8f0');
    ctx.fillStyle = leftGrad;
    ctx.fillRect(barX, barY, wingW, barH);

    const rightGrad = ctx.createLinearGradient(cx + scoreBoxW / 2, barY, barX + barW, barY);
    rightGrad.addColorStop(0, '#e2e8f0');
    rightGrad.addColorStop(1, '#f8fafc');
    ctx.fillStyle = rightGrad;
    ctx.fillRect(cx + scoreBoxW / 2, barY, wingW, barH);

    // Team logo-derived outer vertical color stripes
    ctx.fillStyle = palA.primary;
    ctx.fillRect(barX, barY, 10, barH);
    ctx.fillStyle = palB.primary;
    ctx.fillRect(barX + barW - 10, barY, 10, barH);

    // Center deep navy score block with subtle glossy top highlight
    const centerGrad = ctx.createLinearGradient(cx - scoreBoxW / 2, barY, cx - scoreBoxW / 2, barY + barH);
    centerGrad.addColorStop(0, '#122b44');
    centerGrad.addColorStop(1, '#081829');
    ctx.fillStyle = centerGrad;
    ctx.fillRect(cx - scoreBoxW / 2, barY, scoreBoxW, barH);

    // Thin top gloss sheen across entire main bar
    const gloss = ctx.createLinearGradient(barX, barY, barX, barY + barH * 0.55);
    gloss.addColorStop(0, 'rgba(255, 255, 255, 0.16)');
    gloss.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = gloss;
    ctx.fillRect(barX, barY, barW, barH * 0.55);

    // Team crests
    drawContainedLogo(ctx, logoAEntry, barX + 46, barY + barH / 2, 50, 50);
    drawContainedLogo(ctx, logoBEntry, barX + barW - 46, barY + barH / 2, 50, 50);

    // Team names
    const nameA = String(state.nameA || state.codeA || 'HOME').toUpperCase();
    const nameB = String(state.nameB || state.codeB || 'AWAY').toUpperCase();
    ctx.fillStyle = '#0b1220';
    ctx.font = '900 24px "Cabinet Grotesk", Inter, system-ui, sans-serif';
    ctx.textBaseline = 'middle';

    ctx.textAlign = 'right';
    ctx.fillText(nameA, cx - scoreBoxW / 2 - 22, barY + barH / 2 + 1, wingW - 104);
    ctx.textAlign = 'left';
    ctx.fillText(nameB, cx + scoreBoxW / 2 + 22, barY + barH / 2 + 1, wingW - 104);

    // Red card pips
    const rA = Math.min(3, Number(state.rA) || 0);
    const rB = Math.min(3, Number(state.rB) || 0);
    ctx.fillStyle = '#dc2626';
    for (let i = 0; i < rA; i++) {
        ctx.fillRect(barX + 82 + i * 11, barY + barH / 2 - 7, 8, 14);
    }
    for (let i = 0; i < rB; i++) {
        ctx.fillRect(barX + barW - 90 - i * 11, barY + barH / 2 - 7, 8, 14);
    }

    // Score digits
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 40px "Cabinet Grotesk", Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`${state.sA ?? 0}  -  ${state.sB ?? 0}`, cx, barY + barH / 2 + 2);

    // Optional Goalscorers strip underneath
    if (hasScorers) {
        const sy = barY + barH;
        ctx.fillStyle = 'rgba(9, 14, 24, 0.94)';
        ctx.fillRect(barX, sy, barW, scorersH);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
        ctx.fillRect(barX, sy, barW, 1);

        ctx.fillStyle = '#e2e8f0';
        ctx.font = '700 13.5px Inter, system-ui, sans-serif';
        ctx.textBaseline = 'middle';
        if (scorersA) {
            ctx.textAlign = 'right';
            ctx.fillText(scorersA, cx - 24, sy + scorersH / 2 + 0.5, barW / 2 - 48);
        }
        if (scorersB) {
            ctx.textAlign = 'left';
            ctx.fillText(scorersB, cx + 24, sy + scorersH / 2 + 0.5, barW / 2 - 48);
        }
    }

    ctx.restore(); // card clip

    // Subtle crisp outer highlight border
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(barX, barY, barW, barH + scorersH, 14);
    ctx.stroke();

    ctx.restore();
    return { visible: true };
}
