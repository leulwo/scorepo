import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { InMemoryFirestoreStore } from './lib/firebase_harness.mjs';
import { launchStudioHarness } from './lib/studio_harness.mjs';
import { startTestServer } from './lib/test_server.mjs';

const TARGET = process.env.E2E_TARGET || 'dev';

describe('ScorePo E2E Smoke Suite', () => {
    it('(f-store) InMemoryFirestoreStore handles dot-paths, sentinels, docChanges, and writeCounts', async () => {
        const store = new InMemoryFirestoreStore();
        store.seedMatch('m-unit-1');
        store.resetWriteCounts();

        // Dot-notation update + increment + arrayUnion deep-equality dedup
        store.updateDoc('matches/m-unit-1', {
            'stats.A.possession': 62,
            'stats.A.shots': { __fsType: 'increment', delta: 2 },
            'ratings.m_salah.modifier': { __fsType: 'increment', delta: 0.5 },
            commentary: {
                __fsType: 'arrayUnion',
                items: [
                    { id: 'c1', text: 'Kickoff' },
                    { id: 'c1', text: 'Kickoff' }
                ]
            }
        });

        const matchSnap = store.getDoc('matches/m-unit-1');
        assert.equal(matchSnap.exists, true);
        assert.equal(matchSnap.data.stats.A.possession, 62);
        assert.equal(matchSnap.data.stats.A.shots, 2);
        assert.equal(matchSnap.data.ratings.m_salah.modifier, 0.5);
        assert.equal(matchSnap.data.commentary.length, 1);

        // arrayRemove + deleteField + serverTimestamp
        store.updateDoc('matches/m-unit-1', {
            commentary: { __fsType: 'arrayRemove', items: [{ id: 'c1', text: 'Kickoff' }] },
            'ratings.m_salah.modifier': { __fsType: 'deleteField' },
            updatedAt: { __fsType: 'serverTimestamp' }
        });

        const updatedSnap = store.getDoc('matches/m-unit-1');
        assert.equal(updatedSnap.data.commentary.length, 0);
        assert.equal('modifier' in updatedSnap.data.ratings.m_salah, false);
        assert.equal(updatedSnap.data.updatedAt.__fsType, 'timestamp');
        assert.equal(store.getWriteCount('matches/m-unit-1'), 2);

        // Subscription docChanges: added -> modified -> removed
        const events = [];
        const unsub = store.subscribe({
            kind: 'collection',
            path: 'matches/m-unit-1/broadcast_sessions/key1/cams',
            onEvent: (ev) => events.push(ev)
        });

        await new Promise((r) => setTimeout(r, 15));
        store.setDoc('matches/m-unit-1/broadcast_sessions/key1/cams/cam_1', { status: 'online', name: 'A' });
        store.updateDoc('matches/m-unit-1/broadcast_sessions/key1/cams/cam_1', { onAir: true });
        store.deleteDoc('matches/m-unit-1/broadcast_sessions/key1/cams/cam_1');
        unsub();

        assert.equal(events.length, 4);
        assert.deepEqual(events[0].changes, []);
        assert.equal(events[1].changes[0].type, 'added');
        assert.equal(events[2].changes[0].type, 'modified');
        assert.equal(events[2].changes[0].doc.data.onAir, true);
        assert.equal(events[3].changes[0].type, 'removed');

        // Atomic commitBatch rollback on missing-doc update
        store.resetWriteCounts();
        const batchSnapEvents = [];
        const unsubBatch = store.subscribe({
            kind: 'collection',
            path: 'matches/m-unit-1/cams',
            onEvent: (ev) => batchSnapEvents.push(ev)
        });
        await new Promise((r) => setTimeout(r, 15));
        const initialBatchEventCount = batchSnapEvents.length;

        assert.throws(
            () => store.commitBatch([
                { op: 'setDoc', path: 'matches/m-unit-1/cams/c_atomic_victim', data: { shouldNotExist: true }, merge: false },
                { op: 'updateDoc', path: 'matches/m-unit-1/cams/does_not_exist', updates: [['x', 1]] }
            ]),
            /No document to update/
        );
        assert.equal(store.getDoc('matches/m-unit-1/cams/c_atomic_victim').exists, false);
        assert.equal(store.getWriteCount('matches/m-unit-1/cams'), 0);
        assert.equal(batchSnapEvents.length, initialBatchEventCount);
        unsubBatch();

        // Firestore query semantics: != and not-in exclude missing (undefined) fields; < excludes null
        store.setDoc('items/a', { score: 10, tag: 'x' });
        store.setDoc('items/b', { score: 20, tag: 'y' });
        store.setDoc('items/c', { score: 30, tag: 'z' });
        store.setDoc('items/d', { tag: 'no-score' });
        store.setDoc('items/e', { score: null, tag: 'null-score' });

        assert.deepEqual(
            store.queryDocs('items', [{ type: 'where', field: 'score', op: '!=', value: 20 }]).map((d) => d.id),
            ['a', 'c', 'e']
        );
        assert.deepEqual(
            store.queryDocs('items', [{ type: 'where', field: 'score', op: 'not-in', value: [20, 30] }]).map((d) => d.id),
            ['a', 'e']
        );
        assert.deepEqual(
            store.queryDocs('items', [{ type: 'where', field: 'score', op: '<', value: 20 }]).map((d) => d.id),
            ['a']
        );
    });

    it('(f-dist) test_server target="dist" validates dist/ existence and serves built assets + /api/network-info', async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'scorepo-e2e-dist-check-'));
        try {
            await assert.rejects(
                () => startTestServer({ target: 'dist', rootDir: tmpRoot }),
                /dist[\\/]+index\.html not found/i
            );

            const distDir = path.join(tmpRoot, 'dist');
            fs.mkdirSync(distDir, { recursive: true });
            fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><html><body>dist-ok</body></html>');

            const srv = await startTestServer({ target: 'dist', rootDir: tmpRoot });
            try {
                const htmlRes = await fetch(`${srv.baseUrl}/`);
                assert.equal(htmlRes.status, 200);
                assert.equal(htmlRes.headers.get('access-control-allow-origin'), '*');
                assert.match(htmlRes.headers.get('cache-control') || '', /no-store/);
                assert.match(await htmlRes.text(), /dist-ok/);

                const netRes = await fetch(`${srv.baseUrl}/api/network-info`);
                assert.equal(netRes.status, 200);
                const netJson = await netRes.json();
                assert.equal(netJson.httpPort, srv.httpPort);
                assert.equal(netJson.httpsEnabled, false);
            } finally {
                await srv.close();
            }
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it('(a-e) Full Multi-Tab Director Studio, Camera Host, Program View, Overlay & WebRTC Flow', async () => {
        const harness = await launchStudioHarness({ target: TARGET });
        const matchId = 'm-smoke-1';
        harness.seedMatch(matchId);

        let directorPage;
        let camPage;
        let programPage;
        let overlayPage;

        try {
            // (a) Verify fake WebRTC media stream works via Chrome CDP
            const mediaProbe = await harness.openRawPage({ pathWithQuery: '/index.html', authUser: null });
            const streamInfo = await mediaProbe.eval(async () => {
                const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
                const vTrack = stream.getVideoTracks()[0];
                const aTrack = stream.getAudioTracks()[0];
                const settings = vTrack ? vTrack.getSettings() : {};
                const info = {
                    isSecureContext: window.isSecureContext,
                    hasVideo: Boolean(vTrack && vTrack.readyState === 'live'),
                    hasAudio: Boolean(aTrack && aTrack.readyState === 'live'),
                    width: settings.width || 0,
                    height: settings.height || 0
                };
                stream.getTracks().forEach((t) => t.stop());
                return info;
            });
            assert.equal(streamInfo.isSecureContext, true);
            assert.equal(streamInfo.hasVideo, true);
            assert.equal(streamInfo.hasAudio, true);
            assert.ok(streamInfo.width > 0 && streamInfo.height > 0, `Expected fake video dimensions > 0, got ${JSON.stringify(streamInfo)}`);
            await mediaProbe.close();

            // (b) Director Studio loads with Organizer auth & creates broadcast sessionKey
            const director = await harness.openDirectorPage({ matchId });
            directorPage = director.page;
            const sessionKey = director.sessionKey;
            assert.ok(sessionKey && sessionKey.length >= 6, 'Expected valid sessionKey in private/broadcast');

            const hasBroadcastAccess = await directorPage.eval(() => {
                const tab = document.getElementById('ws-tab-broadcast');
                return tab && window.getComputedStyle(tab).display !== 'none';
            });
            assert.equal(hasBroadcastAccess, true);

            // (c) Camera Host joins with synthetic media, appears in pending lobby, gets approved, goes On Air
            const cam = await harness.openCameraPage({ matchId, sessionKey, camName: 'Midfield', autoJoin: true });
            camPage = cam.page;
            const camId = cam.camId;
            assert.ok(camId && camId.startsWith('cam_'), `Expected camId starting with cam_, got ${camId}`);

            const camMedia = await camPage.waitForFunction(() => {
                const v = document.getElementById('camera-video');
                if (!v || v.readyState < 2 || v.videoWidth <= 0) return null;
                return { readyState: v.readyState, videoWidth: v.videoWidth, videoHeight: v.videoHeight };
            }, { timeout: 15000 });
            assert.ok(camMedia.videoWidth > 0 && camMedia.videoHeight > 0);

            const initialCamDoc = harness.firestoreStore.getDoc(
                `matches/${matchId}/broadcast_sessions/${sessionKey}/cams/${camId}`
            );
            assert.equal(initialCamDoc.exists, true);
            assert.equal(initialCamDoc.data.approvalStatus, 'pending');

            // Director sees pending camera in #pending-cameras-lobby
            await directorPage.waitForFunction((id) => {
                const lobby = document.getElementById('pending-cameras-lobby');
                const list = document.getElementById('pending-cameras-list');
                return Boolean(lobby && lobby.classList.contains('has-pending') && list && list.innerHTML.includes(id));
            }, { timeout: 15000 }, camId);

            // Approve camera in Director Studio
            await directorPage.eval((id) => window.approvePendingCamera(id), camId);

            // Camera Host transitions to APPROVED / STANDBY
            await camPage.waitForFunction(() => {
                const el = document.getElementById('operator-tally-text');
                return el && el.textContent.includes('APPROVED');
            }, { timeout: 15000 });

            // Director receives WebRTC video from Camera Host
            const dirVid = await directorPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                if (!v || v.readyState < 2 || v.videoWidth <= 0) return null;
                return { readyState: v.readyState, videoWidth: v.videoWidth, videoHeight: v.videoHeight };
            }, { timeout: 20000 }, camId);
            assert.ok(dirVid.videoWidth > 0 && dirVid.videoHeight > 0);

            // Switch camera On Air in Director Studio
            await directorPage.eval((id) => window.setActiveCamera(id), camId);

            await camPage.waitForFunction(() => {
                const bar = document.getElementById('operator-tally-bar');
                const txt = document.getElementById('operator-tally-text');
                return Boolean(bar && bar.classList.contains('is-on-air') && txt && txt.textContent.includes('ON AIR'));
            }, { timeout: 15000 });

            const stateAfterSwitch = harness.firestoreStore.getDoc(
                `matches/${matchId}/broadcast_sessions/${sessionKey}/meta/director_state`
            );
            assert.equal(stateAfterSwitch.exists, true);
            assert.equal(stateAfterSwitch.data.activeCamId, camId);

            // (d) Program View & Overlay View connect & sync
            const prog = await harness.openProgramPage({ matchId, sessionKey });
            programPage = prog.page;
            const ov = await harness.openOverlayPage({ matchId, pos: 'top-left', hud: true });
            overlayPage = ov.page;

            // Program receives WebRTC video from Camera Host
            const progVid = await programPage.waitForFunction((id) => {
                const v = document.getElementById(`webrtc-vid-${id}`);
                if (!v || v.readyState < 2 || v.videoWidth <= 0) return null;
                return { readyState: v.readyState, videoWidth: v.videoWidth, videoHeight: v.videoHeight };
            }, { timeout: 20000 }, camId);
            assert.ok(progVid.videoWidth > 0 && progVid.videoHeight > 0);

            // Wait for WebRTC frame counters to advance on Camera Host, Director, and Program
            const camStats = await camPage.waitForFunction(async () => {
                const list = Array.isArray(window.__e2ePeerConnections) ? window.__e2ePeerConnections : [];
                for (const pc of list) {
                    if (pc.connectionState !== 'connected') continue;
                    const rep = await pc.getStats();
                    for (const s of rep.values()) {
                        if (s.type === 'outbound-rtp' && (s.kind === 'video' || s.mediaType === 'video') &&
                            (s.framesEncoded > 0 || s.framesSent > 0) && s.bytesSent > 0) {
                            return { framesEncoded: s.framesEncoded || 0, framesSent: s.framesSent || 0, bytesSent: s.bytesSent };
                        }
                    }
                }
                return null;
            }, { timeout: 15000 });
            assert.ok(camStats.bytesSent > 0);

            const dirWebRtcStats = await directorPage.getWebRtcStats();
            const dirInbound = dirWebRtcStats.flatMap((p) => p.inboundVideo).find((v) => v.bytesReceived > 0);
            assert.ok(dirInbound, `Expected Director inboundVideo bytesReceived > 0, got ${JSON.stringify(dirWebRtcStats)}`);
            assert.ok(dirInbound.framesDecoded > 0 || dirInbound.framesReceived > 0, 'Expected Director inbound frames > 0');

            const progWebRtcStats = await programPage.getWebRtcStats();
            const progInbound = progWebRtcStats.flatMap((p) => p.inboundVideo).find((v) => v.bytesReceived > 0);
            assert.ok(progInbound, `Expected Program inboundVideo bytesReceived > 0, got ${JSON.stringify(progWebRtcStats)}`);
            assert.ok(progInbound.framesDecoded > 0 || progInbound.framesReceived > 0, 'Expected Program inbound frames > 0');

            // Verify Director & Program canvases render non-blank frames
            await directorPage.bringToFront();
            const dirCanvas = await directorPage.getCanvasMetrics('#director-stream-canvas', { sampleMs: 450 });
            assert.equal(dirCanvas.exists, true);
            assert.ok(dirCanvas.width > 0 && dirCanvas.height > 0);
            assert.equal(dirCanvas.nonBlank, true, 'Expected #director-stream-canvas to render non-blank pixels');
            assert.equal(dirCanvas.nonUniform, true, 'Expected #director-stream-canvas to render non-uniform pixels');

            await programPage.bringToFront();
            const progCanvas = await programPage.getCanvasMetrics('#stream-canvas', { sampleMs: 450 });
            assert.equal(progCanvas.exists, true);
            assert.ok(progCanvas.width > 0 && progCanvas.height > 0);
            assert.equal(progCanvas.nonBlank, true, 'Expected #stream-canvas to render non-blank pixels');
            assert.equal(progCanvas.nonUniform, true, 'Expected #stream-canvas to render non-uniform pixels');

            // Sync match score update across Firestore -> Overlay & Director
            harness.firestoreStore.updateDoc(`matches/${matchId}`, { scoreA: 2 });

            await overlayPage.waitForFunction(() => {
                const el = document.getElementById('sb-score-a');
                return el && el.textContent.trim() === '2';
            }, { timeout: 10000 });

            await directorPage.waitForFunction(() => {
                const el = document.getElementById('scoreA');
                return el && el.textContent.trim() === '2';
            }, { timeout: 10000 });

            // Heap telemetry sanity check
            const heap = await directorPage.getHeapUsage();
            assert.ok(heap.usedJSHeapSize > 0, `Expected usedJSHeapSize > 0, got ${JSON.stringify(heap)}`);

            // Secondary tab: browser writeBatch atomic rollback, pressKey CDP input, and onSnapshot cleanup on page.close()
            const subsBeforePage2 = harness.firestoreStore._subs.size;
            const page2 = await harness.openRawPage({ pathWithQuery: '/index.html', authUser: null });
            const page2Probe = await page2.eval(async (mid) => {
                const { getApps, initializeApp } = await import('https://www.gstatic.com/firebasejs/10.11.0/firebase-app.js');
                const { getFirestore, doc, onSnapshot, writeBatch } = await import('https://www.gstatic.com/firebasejs/10.11.0/firebase-firestore.js');
                const app = getApps()[0] || initializeApp({ projectId: 'scorepo-e2e' });
                const db = getFirestore(app);

                let firstSnapExists = false;
                await new Promise((resolve) => {
                    onSnapshot(doc(db, 'matches', mid), (snap) => {
                        firstSnapExists = snap.exists();
                        resolve();
                    });
                });

                let batchRejectedMsg = '';
                try {
                    const batch = writeBatch(db);
                    batch.set(doc(db, 'matches', mid, 'cams', 'c_browser_victim'), { shouldNotExist: true });
                    batch.update(doc(db, 'matches', mid, 'cams', 'missing_doc'), { x: 1 });
                    await batch.commit();
                } catch (err) {
                    batchRejectedMsg = err?.message || String(err);
                }

                window.__e2eKeyEvents = [];
                const inp = document.createElement('input');
                inp.id = 'e2e-presskey-probe';
                inp.addEventListener('keydown', (e) => window.__e2eKeyEvents.push({ type: 'keydown', key: e.key, code: e.code }));
                inp.addEventListener('keyup', (e) => window.__e2eKeyEvents.push({ type: 'keyup', key: e.key, code: e.code }));
                document.body.appendChild(inp);
                inp.focus();

                return { firstSnapExists, batchRejectedMsg };
            }, matchId);

            assert.equal(page2Probe.firstSnapExists, true);
            assert.match(page2Probe.batchRejectedMsg, /No document to update/);
            assert.equal(
                harness.firestoreStore.getDoc(`matches/${matchId}/cams/c_browser_victim`).exists,
                false
            );
            assert.equal(
                harness.firestoreStore.getWriteCount(`matches/${matchId}/cams/c_browser_victim`),
                0
            );
            assert.ok(harness.firestoreStore._subs.size > subsBeforePage2);

            await page2.pressKey('h');
            const keyState = await page2.eval(() => ({
                val: document.getElementById('e2e-presskey-probe')?.value || '',
                events: window.__e2eKeyEvents || []
            }));
            assert.equal(keyState.val, 'h');
            assert.deepEqual(keyState.events, [
                { type: 'keydown', key: 'h', code: 'KeyH' },
                { type: 'keyup', key: 'h', code: 'KeyH' }
            ]);

            assert.deepEqual(page2.getPageErrors(), []);
            assert.deepEqual(page2.getConsoleErrors(), []);
            await page2.close();
            assert.equal(
                harness.firestoreStore._subs.size,
                subsBeforePage2,
                'Expected onSnapshot subscriptions from page2 to be cleaned up immediately on page2.close()'
            );

            // Verify zero uncaught pageErrors & consoleErrors across all 4 pages
            for (const [label, p] of [
                ['director', directorPage],
                ['camera', camPage],
                ['program', programPage],
                ['overlay', overlayPage]
            ]) {
                const pageErrs = p.getPageErrors();
                const consoleErrs = p.getConsoleErrors();
                assert.deepEqual(pageErrs, [], `Unexpected page errors on ${label}: ${JSON.stringify(pageErrs)}`);
                assert.deepEqual(consoleErrs, [], `Unexpected console errors on ${label}: ${JSON.stringify(consoleErrs)}`);
            }
        } finally {
            await harness.close();
        }
    });
});
