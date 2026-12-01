import { launchChrome } from './cdp_client.mjs';
import { createFirebaseHarness } from './firebase_harness.mjs';
import { startTestServer } from './test_server.mjs';

export const DEFAULT_ORGANIZER = {
    uid: 'org-test-1',
    email: 'organizer@scorepo.test',
    displayName: 'Test Organizer'
};

const WEBRTC_SPY_SCRIPT = `
(() => {
    if (window.__e2eWebRtcSpyInstalled) return;
    window.__e2eWebRtcSpyInstalled = true;
    window.__e2ePeerConnections = [];
    const NativePC = window.RTCPeerConnection || window.webkitRTCPeerConnection;
    if (!NativePC) return;

    function WrappedRTCPeerConnection(config, constraints) {
        const pc = arguments.length > 1
            ? new NativePC(config, constraints)
            : (arguments.length === 1 ? new NativePC(config) : new NativePC());
        try {
            window.__e2ePeerConnections.push(pc);
        } catch (_) {}
        return pc;
    }
    WrappedRTCPeerConnection.prototype = NativePC.prototype;
    Object.setPrototypeOf(WrappedRTCPeerConnection, NativePC);
    if (typeof NativePC.generateCertificate === 'function') {
        WrappedRTCPeerConnection.generateCertificate = NativePC.generateCertificate.bind(NativePC);
    }
    window.RTCPeerConnection = WrappedRTCPeerConnection;
    if (window.webkitRTCPeerConnection) {
        window.webkitRTCPeerConnection = WrappedRTCPeerConnection;
    }
})();
`;

function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pollUntil(fn, { timeout = 15000, interval = 75, description = 'condition' } = {}) {
    const deadline = Date.now() + timeout;
    let lastErr = null;
    while (Date.now() <= deadline) {
        try {
            const val = await fn();
            if (val) return val;
        } catch (err) {
            lastErr = err;
        }
        await delay(interval);
    }
    throw new Error(`Timed out waiting for ${description} after ${timeout}ms${lastErr ? `: ${lastErr.message}` : ''}`);
}

export async function launchStudioHarness({
    target = process.env.E2E_TARGET || 'dev',
    headless = process.env.E2E_HEADLESS !== '0',
    throttleBackgroundTabs = false,
    windowSize = '1440,900',
    rootDir
} = {}) {
    const server = await startTestServer({ target, rootDir });
    const firebase = createFirebaseHarness();
    let browser;
    let browserContextId;
    const pages = new Set();

    try {
        browser = await launchChrome({
            headless,
            throttleBackgroundTabs,
            windowSize
        });
        firebase.attachToBrowser(browser);
        browser.addSessionInitializer(async (session) => {
            await session.send('Page.addScriptToEvaluateOnNewDocument', {
                source: WEBRTC_SPY_SCRIPT
            });
        });
        browserContextId = await browser.createBrowserContext();
    } catch (err) {
        if (browser) await browser.close().catch(() => {});
        firebase.close();
        await server.close().catch(() => {});
        throw err;
    }

    async function openRawPage({ pathWithQuery = '/', authUser = null, initScripts = [] } = {}) {
        const page = await browser.newPage({
            browserContextId,
            authUser,
            initScripts
        });
        pages.add(page);
        const url = pathWithQuery.startsWith('http')
            ? pathWithQuery
            : `${server.baseUrl}${pathWithQuery.startsWith('/') ? '' : '/'}${pathWithQuery}`;
        await page.goto(url);
        return page;
    }

    return {
        baseUrl: server.baseUrl,
        target: server.target,
        browser,
        browserContextId,
        firestoreStore: firebase.store,

        seedMatch(matchId, data = {}) {
            return firebase.store.seedMatch(matchId, data);
        },

        openRawPage,

        async openDirectorPage({ matchId = 'm-e2e-1', user = DEFAULT_ORGANIZER, view } = {}) {
            const viewParam = view ? `&view=${encodeURIComponent(view)}` : '';
            const page = await openRawPage({
                pathWithQuery: `/admin_tracker.html?id=${encodeURIComponent(matchId)}${viewParam}`,
                authUser: user
            });
            await page.waitForSelector('#main-ui', { visible: true, timeout: 20000 });
            await page.waitForSelector('#ws-tab-broadcast', { visible: true, timeout: 20000 });

            const broadcastDoc = await pollUntil(() => {
                const snap = firebase.store.getDoc(`matches/${matchId}/private/broadcast`);
                if (snap.exists && snap.data?.cameraKey) return snap.data;
                return null;
            }, { timeout: 15000, description: `matches/${matchId}/private/broadcast cameraKey` });

            return { page, sessionKey: broadcastDoc.cameraKey };
        },

        async openCameraPage({ matchId = 'm-e2e-1', sessionKey, camName = 'Midfield', autoJoin = true } = {}) {
            if (!sessionKey) {
                throw new Error('openCameraPage requires sessionKey');
            }
            const page = await openRawPage({
                pathWithQuery: `/broadcast_overlay.html?id=${encodeURIComponent(matchId)}&mode=camera&key=${encodeURIComponent(sessionKey)}`,
                authUser: null
            });

            if (!autoJoin) {
                return { page, camId: null };
            }

            await page.waitForSelector('#fan-cam-label-input', { visible: true, timeout: 15000 });
            await page.type('#fan-cam-label-input', camName);
            await page.click('#btn-start-fan-camera');

            const camId = await page.waitForFunction((mid) => {
                return sessionStorage.getItem('scorepo_cam_id_' + mid) || null;
            }, { timeout: 15000 }, matchId);

            await pollUntil(() => {
                const snap = firebase.store.getDoc(`matches/${matchId}/broadcast_sessions/${sessionKey}/cams/${camId}`);
                return snap.exists ? snap.data : null;
            }, { timeout: 15000, description: `camera doc cams/${camId}` });

            return { page, camId };
        },

        async openProgramPage({ matchId = 'm-e2e-1', sessionKey } = {}) {
            if (!sessionKey) {
                throw new Error('openProgramPage requires sessionKey');
            }
            const page = await openRawPage({
                pathWithQuery: `/broadcast_overlay.html?id=${encodeURIComponent(matchId)}&mode=program&key=${encodeURIComponent(sessionKey)}`,
                authUser: null
            });
            await page.waitForSelector('#stream-canvas', { visible: true, timeout: 15000 });
            return { page };
        },

        async openOverlayPage({ matchId = 'm-e2e-1', pos = 'top-left', hud = true } = {}) {
            const hudParam = hud ? '' : '&hud=0';
            const page = await openRawPage({
                pathWithQuery: `/broadcast_overlay.html?id=${encodeURIComponent(matchId)}&mode=overlay&pos=${encodeURIComponent(pos)}${hudParam}`,
                authUser: null
            });
            await page.waitForFunction(() => {
                const el = document.getElementById('status-label');
                return el && el.textContent.trim() === 'Live Synced';
            }, { timeout: 15000 });
            return { page };
        },

        async close() {
            const errors = [];
            for (const p of [...pages]) {
                await p.close().catch((e) => errors.push(e));
            }
            pages.clear();
            try {
                await browser.disposeBrowserContext(browserContextId);
            } catch (e) {
                errors.push(e);
            }
            try {
                await browser.close();
            } catch (e) {
                errors.push(e);
            }
            try {
                firebase.close();
            } catch (e) {
                errors.push(e);
            }
            try {
                await server.close();
            } catch (e) {
                errors.push(e);
            }
            if (errors.length > 0) {
                console.warn('[studio_harness] Warnings during close():', errors.map((e) => e.message).join('; '));
            }
        }
    };
}
