import crypto from 'node:crypto';

const DELETE_SENTINEL = Symbol('DELETE_FIELD');

function isPlainObject(val) {
    if (val === null || typeof val !== 'object' || Array.isArray(val)) return false;
    if (val.__fsType) return false;
    const proto = Object.getPrototypeOf(val);
    return proto === Object.prototype || proto === null;
}

function deepClone(val) {
    if (val === null || typeof val !== 'object') return val;
    if (Array.isArray(val)) return val.map((item) => deepClone(item));
    if (val instanceof Date) return { __fsType: 'timestamp', ms: val.getTime() };
    const out = {};
    for (const [k, v] of Object.entries(val)) {
        if (v !== undefined) out[k] = deepClone(v);
    }
    return out;
}

function deepEqual(a, b) {
    if (Object.is(a, b)) return true;
    if (a === null || b === null || typeof a !== typeof b) return false;
    if (typeof a !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) {
        if (a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) {
            if (!deepEqual(a[i], b[i])) return false;
        }
        return true;
    }
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (const k of keysA) {
        if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
        if (!deepEqual(a[k], b[k])) return false;
    }
    return true;
}

function normalizePath(p) {
    return String(p || '')
        .split('/')
        .map((s) => s.trim())
        .filter(Boolean)
        .join('/');
}

function randomId(len = 20) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    const bytes = crypto.randomBytes(len);
    let id = '';
    for (let i = 0; i < len; i++) {
        id += chars[bytes[i] % chars.length];
    }
    return id;
}

function resolveFieldValue(currentVal, nextVal) {
    if (nextVal && typeof nextVal === 'object' && nextVal.__fsType) {
        switch (nextVal.__fsType) {
            case 'serverTimestamp':
                return { __fsType: 'timestamp', ms: Date.now() };
            case 'timestamp':
                return { __fsType: 'timestamp', ms: Number(nextVal.ms) || 0 };
            case 'increment':
                return (typeof currentVal === 'number' ? currentVal : 0) + (Number(nextVal.delta) || 0);
            case 'arrayUnion': {
                const base = Array.isArray(currentVal) ? deepClone(currentVal) : [];
                for (const rawItem of nextVal.items || []) {
                    const resolvedItem = resolveFieldValue(undefined, rawItem);
                    if (resolvedItem !== DELETE_SENTINEL && !base.some((x) => deepEqual(x, resolvedItem))) {
                        base.push(resolvedItem);
                    }
                }
                return base;
            }
            case 'arrayRemove': {
                const base = Array.isArray(currentVal) ? deepClone(currentVal) : [];
                const toRemove = (nextVal.items || []).map((x) => resolveFieldValue(undefined, x));
                return base.filter((x) => !toRemove.some((r) => deepEqual(x, r)));
            }
            case 'deleteField':
                return DELETE_SENTINEL;
            default:
                return deepClone(nextVal);
        }
    }
    if (nextVal instanceof Date) {
        return { __fsType: 'timestamp', ms: nextVal.getTime() };
    }
    if (Array.isArray(nextVal)) {
        const arr = [];
        for (const item of nextVal) {
            const resolved = resolveFieldValue(undefined, item);
            if (resolved !== DELETE_SENTINEL) arr.push(resolved);
        }
        return arr;
    }
    if (isPlainObject(nextVal)) {
        const out = {};
        for (const [k, v] of Object.entries(nextVal)) {
            if (v === undefined) continue;
            const resolved = resolveFieldValue(isPlainObject(currentVal) ? currentVal[k] : undefined, v);
            if (resolved !== DELETE_SENTINEL) out[k] = resolved;
        }
        return out;
    }
    return nextVal;
}

function mergeObjects(base, patch) {
    const out = isPlainObject(base) ? deepClone(base) : {};
    if (!isPlainObject(patch)) return resolveFieldValue(base, patch);

    for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) continue;
        if (v && typeof v === 'object' && v.__fsType === 'deleteField') {
            delete out[k];
        } else if (isPlainObject(v)) {
            out[k] = mergeObjects(out[k], v);
        } else {
            const resolved = resolveFieldValue(out[k], v);
            if (resolved === DELETE_SENTINEL) {
                delete out[k];
            } else {
                out[k] = resolved;
            }
        }
    }
    return out;
}

function getByFieldPath(docId, docData, fieldPath) {
    if (fieldPath === '__name__') return docId;
    const segments = Array.isArray(fieldPath) ? fieldPath : String(fieldPath).split('.');
    let cur = docData;
    for (const seg of segments) {
        if (cur === null || typeof cur !== 'object') return undefined;
        cur = cur[seg];
    }
    return cur;
}

function comparableValue(val) {
    if (val && typeof val === 'object' && val.__fsType === 'timestamp') {
        return Number(val.ms) || 0;
    }
    return val;
}

function compareValues(a, b) {
    const ca = comparableValue(a);
    const cb = comparableValue(b);
    if (ca === cb || deepEqual(ca, cb)) return 0;
    if (ca === undefined) return -1;
    if (cb === undefined) return 1;
    if (ca === null) return -1;
    if (cb === null) return 1;
    if (typeof ca === 'number' && typeof cb === 'number') return ca - cb;
    if (typeof ca === 'boolean' && typeof cb === 'boolean') return Number(ca) - Number(cb);
    return String(ca).localeCompare(String(cb));
}

function valueDomain(val) {
    if (val === undefined) return 'undefined';
    if (val === null) return 'null';
    if (typeof val === 'boolean') return 'boolean';
    if (typeof val === 'number') return Number.isNaN(val) ? 'nan' : 'number';
    if (typeof val === 'string') return 'string';
    if (val instanceof Date || (val && typeof val === 'object' && val.__fsType === 'timestamp')) {
        return 'timestamp';
    }
    if (Array.isArray(val)) return 'array';
    if (typeof val === 'object') return 'map';
    return typeof val;
}

function valuesEqual(a, b) {
    const da = valueDomain(a);
    const db = valueDomain(b);
    if (da !== db) return false;
    if (da === 'timestamp') {
        const ma = a instanceof Date ? a.getTime() : (Number(a.ms) || 0);
        const mb = b instanceof Date ? b.getTime() : (Number(b.ms) || 0);
        return ma === mb;
    }
    if (da === 'array') {
        if (a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) {
            if (!valuesEqual(a[i], b[i])) return false;
        }
        return true;
    }
    if (da === 'map') {
        const ka = Object.keys(a);
        const kb = Object.keys(b);
        if (ka.length !== kb.length) return false;
        for (const k of ka) {
            if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
            if (!valuesEqual(a[k], b[k])) return false;
        }
        return true;
    }
    return Object.is(a, b) || (a === 0 && b === 0);
}

function compareSameDomain(a, b) {
    const da = valueDomain(a);
    const db = valueDomain(b);
    if (da !== db) return null;
    if (da === 'undefined' || da === 'null' || da === 'nan') return null;
    if (da === 'number') return a - b;
    if (da === 'timestamp') {
        const ma = a instanceof Date ? a.getTime() : (Number(a.ms) || 0);
        const mb = b instanceof Date ? b.getTime() : (Number(b.ms) || 0);
        return ma - mb;
    }
    if (da === 'boolean') return Number(a) - Number(b);
    if (da === 'string') return a < b ? -1 : (a > b ? 1 : 0);
    return null;
}

function matchesWhere(docId, docData, constraint) {
    const fieldVal = getByFieldPath(docId, docData, constraint.field);
    const targetVal = constraint.value;
    if (fieldVal === undefined || targetVal === undefined) {
        return false;
    }
    switch (constraint.op) {
        case '==':
            return valuesEqual(fieldVal, targetVal);
        case '!=':
            return !valuesEqual(fieldVal, targetVal);
        case '<': {
            const cmp = compareSameDomain(fieldVal, targetVal);
            return cmp !== null && cmp < 0;
        }
        case '<=': {
            const cmp = compareSameDomain(fieldVal, targetVal);
            return cmp !== null && cmp <= 0;
        }
        case '>': {
            const cmp = compareSameDomain(fieldVal, targetVal);
            return cmp !== null && cmp > 0;
        }
        case '>=': {
            const cmp = compareSameDomain(fieldVal, targetVal);
            return cmp !== null && cmp >= 0;
        }
        case 'in':
            return Array.isArray(targetVal) && targetVal.some((v) => v !== undefined && valuesEqual(fieldVal, v));
        case 'not-in':
            return Array.isArray(targetVal) && !targetVal.some((v) => v !== undefined && valuesEqual(fieldVal, v));
        case 'array-contains':
            return Array.isArray(fieldVal) && fieldVal.some((v) => v !== undefined && valuesEqual(v, targetVal));
        case 'array-contains-any':
            return Array.isArray(fieldVal) && Array.isArray(targetVal) &&
                targetVal.some((tv) => tv !== undefined && fieldVal.some((fv) => fv !== undefined && valuesEqual(fv, tv)));
        default:
            return false;
    }
}

export class InMemoryFirestoreStore {
    constructor() {
        this._docs = new Map();
        this._writeCounts = new Map();
        this._subs = new Map();
        this._nextSubId = 1;
    }

    _recordWrite(docPath) {
        this._writeCounts.set(docPath, (this._writeCounts.get(docPath) || 0) + 1);
    }

    getWriteCount(pathPrefix = '') {
        const prefix = normalizePath(pathPrefix);
        let total = 0;
        for (const [docPath, count] of this._writeCounts.entries()) {
            if (!prefix || docPath === prefix || docPath.startsWith(prefix + '/')) {
                total += count;
            }
        }
        return total;
    }

    resetWriteCounts() {
        this._writeCounts.clear();
    }

    clear() {
        this._docs.clear();
        this._writeCounts.clear();
        for (const sub of this._subs.values()) {
            sub.active = false;
        }
        this._subs.clear();
    }

    getDoc(docPath) {
        const clean = normalizePath(docPath);
        const data = this._docs.get(clean);
        const id = clean.split('/').pop() || '';
        if (!data) {
            return { exists: false, id, path: clean, data: null };
        }
        return { exists: true, id, path: clean, data: deepClone(data) };
    }

    setDoc(docPath, data, { merge = false } = {}) {
        const clean = normalizePath(docPath);
        const parts = clean.split('/');
        if (parts.length < 2 || parts.length % 2 !== 0) {
            throw new Error(`Invalid document path for setDoc: "${docPath}"`);
        }
        const existing = this._docs.get(clean);
        const next = merge && existing ? mergeObjects(existing, data) : mergeObjects({}, data);
        this._docs.set(clean, next);
        this._recordWrite(clean);
        this._notifySubscribers(clean);
        return { id: parts[parts.length - 1], path: clean };
    }

    _applyUpdates(existing, updates) {
        const next = deepClone(existing);
        const entries = Array.isArray(updates) ? updates : Object.entries(updates || {});

        for (const [keyOrPath, rawVal] of entries) {
            const segments = Array.isArray(keyOrPath) ? keyOrPath : String(keyOrPath).split('.');
            if (segments.length === 0) continue;
            let cursor = next;
            for (let i = 0; i < segments.length - 1; i++) {
                const seg = segments[i];
                if (!isPlainObject(cursor[seg])) {
                    cursor[seg] = {};
                }
                cursor = cursor[seg];
            }
            const leaf = segments[segments.length - 1];
            if (rawVal && typeof rawVal === 'object' && rawVal.__fsType === 'deleteField') {
                delete cursor[leaf];
            } else {
                const resolved = resolveFieldValue(cursor[leaf], rawVal);
                if (resolved === DELETE_SENTINEL) {
                    delete cursor[leaf];
                } else {
                    cursor[leaf] = resolved;
                }
            }
        }
        return next;
    }

    updateDoc(docPath, updates) {
        const clean = normalizePath(docPath);
        const existing = this._docs.get(clean);
        if (!existing) {
            throw new Error(`No document to update at "${clean}"`);
        }
        const next = this._applyUpdates(existing, updates);
        this._docs.set(clean, next);
        this._recordWrite(clean);
        this._notifySubscribers(clean);
        return { id: clean.split('/').pop(), path: clean };
    }

    deleteDoc(docPath) {
        const clean = normalizePath(docPath);
        this._docs.delete(clean);
        this._recordWrite(clean);
        this._notifySubscribers(clean);
    }

    commitBatch(ops = []) {
        const workingDocs = new Map();
        const stagedWrites = [];

        const getWorkingDoc = (cleanPath) => {
            if (workingDocs.has(cleanPath)) return workingDocs.get(cleanPath);
            const existing = this._docs.get(cleanPath);
            const cloned = existing ? deepClone(existing) : null;
            workingDocs.set(cleanPath, cloned);
            return cloned;
        };

        for (const step of ops) {
            if (!step || typeof step !== 'object') {
                throw new Error('Invalid batch operation');
            }
            const clean = normalizePath(step.path);
            const parts = clean.split('/');
            if (parts.length < 2 || parts.length % 2 !== 0) {
                throw new Error(`Invalid document path for ${step.op}: "${step.path}"`);
            }

            if (step.op === 'setDoc') {
                const existing = getWorkingDoc(clean);
                const next = step.merge && existing ? mergeObjects(existing, step.data) : mergeObjects({}, step.data);
                workingDocs.set(clean, next);
                stagedWrites.push(clean);
            } else if (step.op === 'updateDoc') {
                const existing = getWorkingDoc(clean);
                if (!existing) {
                    throw new Error(`No document to update at "${clean}"`);
                }
                const next = this._applyUpdates(existing, step.updates);
                workingDocs.set(clean, next);
                stagedWrites.push(clean);
            } else if (step.op === 'deleteDoc') {
                workingDocs.set(clean, null);
                stagedWrites.push(clean);
            } else {
                throw new Error(`Unknown batch operation: "${step.op}"`);
            }
        }

        for (const [clean, data] of workingDocs.entries()) {
            if (data === null) {
                this._docs.delete(clean);
            } else {
                this._docs.set(clean, data);
            }
        }
        for (const clean of stagedWrites) {
            this._recordWrite(clean);
        }
        for (const clean of new Set(stagedWrites)) {
            this._notifySubscribers(clean);
        }
        return { ok: true };
    }

    addDoc(colPath, data) {
        const cleanCol = normalizePath(colPath);
        const parts = cleanCol.split('/');
        if (parts.length < 1 || parts.length % 2 !== 1) {
            throw new Error(`Invalid collection path for addDoc: "${colPath}"`);
        }
        const id = randomId(20);
        const docPath = `${cleanCol}/${id}`;
        this.setDoc(docPath, data, { merge: false });
        return { id, path: docPath };
    }

    listDocs(colPath) {
        return this.queryDocs(colPath, []);
    }

    queryDocs(colPath, constraints = []) {
        const cleanCol = normalizePath(colPath);
        const colDepth = cleanCol ? cleanCol.split('/').length : 0;
        const prefix = cleanCol ? cleanCol + '/' : '';
        const matches = [];

        for (const [docPath, data] of this._docs.entries()) {
            if (!docPath.startsWith(prefix)) continue;
            const segs = docPath.split('/');
            if (segs.length !== colDepth + 1) continue;
            const id = segs[segs.length - 1];
            let ok = true;
            for (const c of constraints) {
                if (c.type === 'where' && !matchesWhere(id, data, c)) {
                    ok = false;
                    break;
                }
            }
            if (ok) {
                matches.push({ id, path: docPath, data: deepClone(data) });
            }
        }

        const orderBys = constraints.filter((c) => c.type === 'orderBy');
        if (orderBys.length > 0) {
            matches.sort((a, b) => {
                for (const ob of orderBys) {
                    const va = getByFieldPath(a.id, a.data, ob.field);
                    const vb = getByFieldPath(b.id, b.data, ob.field);
                    const cmp = compareValues(va, vb);
                    if (cmp !== 0) return ob.dir === 'desc' ? -cmp : cmp;
                }
                return a.id.localeCompare(b.id);
            });
        } else {
            matches.sort((a, b) => a.id.localeCompare(b.id));
        }

        const limitConstraint = constraints.find((c) => c.type === 'limit');
        if (limitConstraint && typeof limitConstraint.count === 'number' && limitConstraint.count >= 0) {
            return matches.slice(0, limitConstraint.count);
        }
        return matches;
    }

    subscribe({ subId, kind, path, constraints = [], onEvent }) {
        const id = subId || `sub_${this._nextSubId++}`;
        const cleanPath = normalizePath(path);
        const sub = {
            id,
            kind,
            path: cleanPath,
            constraints,
            onEvent,
            active: true,
            prevDocJson: undefined,
            prevDocs: new Map()
        };
        this._subs.set(id, sub);

        queueMicrotask(() => {
            if (!sub.active || !this._subs.has(id)) return;
            this._emitInitial(sub);
        });

        return () => this.unsubscribe(id);
    }

    unsubscribe(subId) {
        const sub = this._subs.get(subId);
        if (sub) {
            sub.active = false;
            this._subs.delete(subId);
        }
    }

    _emitInitial(sub) {
        if (!sub.active) return;
        if (sub.kind === 'doc') {
            const snap = this.getDoc(sub.path);
            sub.prevDocJson = snap.exists ? JSON.stringify(snap.data) : null;
            sub.onEvent({
                subId: sub.id,
                kind: 'doc',
                doc: snap
            });
        } else {
            const docs = this.queryDocs(sub.path, sub.constraints);
            const changes = [];
            sub.prevDocs.clear();
            docs.forEach((docEntry, idx) => {
                const json = JSON.stringify(docEntry.data);
                sub.prevDocs.set(docEntry.id, { index: idx, doc: deepClone(docEntry), json });
                changes.push({
                    type: 'added',
                    doc: docEntry,
                    oldIndex: -1,
                    newIndex: idx
                });
            });
            sub.onEvent({
                subId: sub.id,
                kind: 'query',
                path: sub.path,
                docs,
                changes
            });
        }
    }

    _notifySubscribers(mutatedDocPath) {
        const parentCol = mutatedDocPath.split('/').slice(0, -1).join('/');
        for (const sub of [...this._subs.values()]) {
            if (!sub.active) continue;
            if (sub.kind === 'doc') {
                if (sub.path !== mutatedDocPath) continue;
                const snap = this.getDoc(sub.path);
                const nextJson = snap.exists ? JSON.stringify(snap.data) : null;
                if (nextJson === sub.prevDocJson) continue;
                sub.prevDocJson = nextJson;
                sub.onEvent({
                    subId: sub.id,
                    kind: 'doc',
                    doc: snap
                });
            } else {
                if (sub.path !== parentCol) continue;
                const nextDocs = this.queryDocs(sub.path, sub.constraints);
                const nextMap = new Map();
                const changes = [];

                nextDocs.forEach((docEntry, idx) => {
                    const json = JSON.stringify(docEntry.data);
                    nextMap.set(docEntry.id, { index: idx, doc: deepClone(docEntry), json });
                    const prev = sub.prevDocs.get(docEntry.id);
                    if (!prev) {
                        changes.push({ type: 'added', doc: docEntry, oldIndex: -1, newIndex: idx });
                    } else if (prev.json !== json) {
                        changes.push({ type: 'modified', doc: docEntry, oldIndex: prev.index, newIndex: idx });
                    }
                });

                for (const [prevId, prevEntry] of sub.prevDocs.entries()) {
                    if (!nextMap.has(prevId)) {
                        changes.push({
                            type: 'removed',
                            doc: prevEntry.doc,
                            oldIndex: prevEntry.index,
                            newIndex: -1
                        });
                    }
                }

                if (changes.length > 0) {
                    sub.prevDocs = nextMap;
                    sub.onEvent({
                        subId: sub.id,
                        kind: 'query',
                        path: sub.path,
                        docs: nextDocs,
                        changes
                    });
                }
            }
        }
    }

    seedMatch(matchId = 'm-e2e-1', overrides = {}) {
        const organizerUid = overrides.ownerId || 'org-test-1';
        const organizerEmail = overrides.organizerEmail || 'organizer@scorepo.test';
        const tournamentId = overrides.tournamentId || 'tourney-test-1';

        if (!this._docs.has('settings/admin')) {
            this.setDoc('settings/admin', {
                ADMIN_EMAIL: 'superadmin@scorepo.test',
                adminEmail: 'superadmin@scorepo.test',
                adminEmails: ['superadmin@scorepo.test']
            });
        }

        if (!this._docs.has(`users/${organizerUid}`)) {
            this.setDoc(`users/${organizerUid}`, {
                uid: organizerUid,
                email: organizerEmail,
                name: 'Test Organizer',
                role: 'organizer',
                tournamentId
            });
        }

        if (!this._docs.has(`tournaments/${tournamentId}`)) {
            this.setDoc(`tournaments/${tournamentId}`, {
                id: tournamentId,
                name: overrides.tournamentName || 'ScorePo Premier Cup',
                ownerId: organizerUid,
                organizerEmail,
                organizerEmails: [organizerEmail],
                status: 'active',
                revoked: false
            });
        }

        const defaultSquadA = [
            { name: 'A. Alisson', number: 1, pos: 'GK' },
            { name: 'T. Trent', number: 66, pos: 'DEF' },
            { name: 'V. Virgil', number: 4, pos: 'DEF' },
            { name: 'M. Salah', number: 11, pos: 'FWD' },
            { name: 'D. Nunez', number: 9, pos: 'FWD' }
        ];
        const defaultSquadB = [
            { name: 'D. Raya', number: 1, pos: 'GK' },
            { name: 'W. Saliba', number: 2, pos: 'DEF' },
            { name: 'M. Odegaard', number: 8, pos: 'MID' },
            { name: 'B. Saka', number: 7, pos: 'FWD' },
            { name: 'K. Havertz', number: 29, pos: 'FWD' }
        ];

        const baseMatch = {
            id: matchId,
            tournamentId,
            tournamentName: 'ScorePo Premier Cup',
            tournamentPhase: 'Matchday 1',
            tournamentTypeKey: 'league',
            status: '1H',
            playersPerTeam: 11,
            scoreA: 0,
            scoreB: 0,
            rawSeconds: 0,
            clockStartedAt: null,
            penalties: { A: 0, B: 0 },
            penaltyEvents: { A: [], B: [] },
            penaltyOrder: { A: [], B: [] },
            addedTime: { firstHalf: 0, secondHalf: 0, etFirstHalf: 0, etSecondHalf: 0 },
            subsEvents: { A: [], B: [] },
            commentary: [],
            ratings: {},
            settingsSnapshot: { halfDuration: 45, extraTime: true, penalties: true },
            organizerEmail,
            ownerId: organizerUid,
            teamA: { id: 'team-a-1', name: 'Red United', shortName: 'RED', logo: '' },
            teamB: { id: 'team-b-1', name: 'Blue City', shortName: 'BLU', logo: '' },
            squadA: defaultSquadA,
            squadB: defaultSquadB,
            lineupA: { starters: defaultSquadA.map((p) => p.name), subs: [], formation: '4-3-3', confirmed: true },
            lineupB: { starters: defaultSquadB.map((p) => p.name), subs: [], formation: '4-3-3', confirmed: true },
            stats: {
                A: { scorers: [], goals: 0, yellows: 0, reds: 0, shots: 0, shotsOnTarget: 0, possession: 50, fouls: 0, corners: 0 },
                B: { scorers: [], goals: 0, yellows: 0, reds: 0, shots: 0, shotsOnTarget: 0, possession: 50, fouls: 0, corners: 0 }
            }
        };

        const merged = mergeObjects(baseMatch, overrides);
        this.setDoc(`matches/${matchId}`, merged, { merge: false });
        return this.getDoc(`matches/${matchId}`).data;
    }
}

const FIREBASE_APP_SHIM = `
const _apps = new Map();

export function initializeApp(config = {}, name = '[DEFAULT]') {
    const app = { name, options: { ...config } };
    _apps.set(name, app);
    return app;
}

export function getApps() {
    return Array.from(_apps.values());
}

export function getApp(name = '[DEFAULT]') {
    const app = _apps.get(name);
    if (!app) throw new Error('No Firebase App "' + name + '" has been created');
    return app;
}
`;

const FIREBASE_AUTH_SHIM = `
const _authInstances = new WeakMap();

function readInitialUser() {
    if (typeof window !== 'undefined' && window.__SCOREPO_E2E_AUTH__ !== undefined) {
        return window.__SCOREPO_E2E_AUTH__;
    }
    return null;
}

export const EmailAuthProvider = {
    PROVIDER_ID: 'password',
    credential(email, password) {
        return { providerId: 'password', email, password };
    }
};

export function getAuth(app) {
    const key = app || globalThis;
    if (_authInstances.has(key)) return _authInstances.get(key);
    const listeners = new Set();
    const auth = {
        app,
        currentUser: readInitialUser(),
        _listeners: listeners
    };
    _authInstances.set(key, auth);
    return auth;
}

function notifyAuth(auth) {
    for (const cb of [...auth._listeners]) {
        try { cb(auth.currentUser); } catch (_) {}
    }
}

export function onAuthStateChanged(auth, nextOrObserver, errorCb) {
    const cb = typeof nextOrObserver === 'function'
        ? nextOrObserver
        : (nextOrObserver && typeof nextOrObserver.next === 'function' ? nextOrObserver.next.bind(nextOrObserver) : () => {});
    auth._listeners.add(cb);
    queueMicrotask(() => {
        if (auth._listeners.has(cb)) {
            try { cb(auth.currentUser); } catch (err) { if (errorCb) errorCb(err); }
        }
    });
    return () => auth._listeners.delete(cb);
}

export async function signInAnonymously(auth) {
    auth.currentUser = {
        uid: 'anon-' + Math.random().toString(36).slice(2, 10),
        isAnonymous: true,
        email: null,
        displayName: null
    };
    notifyAuth(auth);
    return { user: auth.currentUser };
}

export async function signInWithEmailAndPassword(auth, email, _password) {
    auth.currentUser = {
        uid: 'user-' + btoa(String(email)).replace(/[^a-zA-Z0-9]/g, '').slice(0, 12),
        email,
        displayName: String(email).split('@')[0],
        emailVerified: true,
        isAnonymous: false
    };
    notifyAuth(auth);
    return { user: auth.currentUser };
}

export async function createUserWithEmailAndPassword(auth, email, password) {
    return signInWithEmailAndPassword(auth, email, password);
}

export async function signOut(auth) {
    auth.currentUser = null;
    notifyAuth(auth);
}

export async function reauthenticateWithCredential(user) {
    return { user };
}

export async function sendPasswordResetEmail() {}
export async function sendEmailVerification() {}
`;

const FIREBASE_FIRESTORE_SHIM = `
function ensureClient() {
    if (window.__scorepoFsClient) return window.__scorepoFsClient;
    let nextReqId = 1;
    let nextSubId = 1;
    const pending = new Map();
    const listeners = new Map();

    const client = {
        rpc(op, payload) {
            const reqId = 'req_' + (nextReqId++);
            return new Promise((resolve, reject) => {
                pending.set(reqId, { resolve, reject });
                if (typeof window.__scorepoFsRpc !== 'function') {
                    pending.delete(reqId);
                    reject(new Error('__scorepoFsRpc CDP binding not attached'));
                    return;
                }
                window.__scorepoFsRpc(JSON.stringify({ reqId, op, payload }));
            });
        },
        subscribe(kind, path, constraints, onNext, onError) {
            const subId = 'sub_' + (nextSubId++);
            listeners.set(subId, { kind, path, onNext, onError, active: true });
            client.rpc('subscribe', { subId, kind, path, constraints }).catch((err) => {
                if (onError) onError(err);
            });
            return () => {
                const entry = listeners.get(subId);
                if (!entry || !entry.active) return;
                entry.active = false;
                listeners.delete(subId);
                client.rpc('unsubscribe', { subId }).catch(() => {});
            };
        },
        _onResponse(res) {
            const p = pending.get(res.reqId);
            if (!p) return;
            pending.delete(res.reqId);
            if (res.error) p.reject(new Error(res.error));
            else p.resolve(res.result);
        },
        _onSnapshot(ev) {
            const entry = listeners.get(ev.subId);
            if (!entry || !entry.active) return;
            try {
                if (ev.kind === 'doc') {
                    entry.onNext(makeDocSnapshot(ev.doc));
                } else {
                    entry.onNext(makeQuerySnapshot(ev));
                }
            } catch (err) {
                if (entry.onError) entry.onError(err);
                else console.error('[E2E Firestore onSnapshot callback error]', err);
            }
        }
    };

    window.__scorepoFsClient = client;
    return client;
}

export class Timestamp {
    constructor(seconds, nanoseconds = 0) {
        this.seconds = Number(seconds) || 0;
        this.nanoseconds = Number(nanoseconds) || 0;
    }
    static now() {
        return Timestamp.fromMillis(Date.now());
    }
    static fromDate(date) {
        return Timestamp.fromMillis(date.getTime());
    }
    static fromMillis(ms) {
        const seconds = Math.floor(ms / 1000);
        const nanoseconds = Math.floor((ms - seconds * 1000) * 1e6);
        return new Timestamp(seconds, nanoseconds);
    }
    toDate() {
        return new Date(this.toMillis());
    }
    toMillis() {
        return this.seconds * 1000 + Math.floor(this.nanoseconds / 1e6);
    }
    isEqual(other) {
        return other instanceof Timestamp && this.seconds === other.seconds && this.nanoseconds === other.nanoseconds;
    }
}

export class FieldPath {
    constructor(...segments) {
        this._segments = segments.map(String);
    }
}

export function documentId() {
    return '__name__';
}

function serializeValue(val) {
    if (val === null || val === undefined || typeof val !== 'object') return val;
    if (val instanceof Timestamp) {
        return { __fsType: 'timestamp', ms: val.toMillis() };
    }
    if (val instanceof Date) {
        return { __fsType: 'timestamp', ms: val.getTime() };
    }
    if (val.__fsType) {
        if (val.__fsType === 'arrayUnion' || val.__fsType === 'arrayRemove') {
            return { __fsType: val.__fsType, items: (val.items || []).map(serializeValue) };
        }
        return val;
    }
    if (Array.isArray(val)) return val.map(serializeValue);
    const out = {};
    for (const [k, v] of Object.entries(val)) {
        if (v !== undefined) out[k] = serializeValue(v);
    }
    return out;
}

function hydrateValue(val) {
    if (val === null || val === undefined || typeof val !== 'object') return val;
    if (val.__fsType === 'timestamp') {
        return Timestamp.fromMillis(Number(val.ms) || 0);
    }
    if (Array.isArray(val)) return val.map(hydrateValue);
    const out = {};
    for (const [k, v] of Object.entries(val)) {
        out[k] = hydrateValue(v);
    }
    return out;
}

function makeDocRef(db, pathStr) {
    const clean = pathStr.split('/').filter(Boolean).join('/');
    const segs = clean.split('/');
    return {
        type: 'document',
        firestore: db,
        path: clean,
        id: segs[segs.length - 1] || '',
        parent: segs.length > 1 ? makeColRef(db, segs.slice(0, -1).join('/')) : null
    };
}

function makeColRef(db, pathStr) {
    const clean = pathStr.split('/').filter(Boolean).join('/');
    const segs = clean.split('/');
    return {
        type: 'collection',
        firestore: db,
        path: clean,
        id: segs[segs.length - 1] || ''
    };
}

function makeDocSnapshot(raw) {
    const rawData = raw && raw.exists ? raw.data : undefined;
    const ref = makeDocRef(null, raw.path);
    return {
        id: raw.id,
        ref,
        metadata: { hasPendingWrites: false, fromCache: false },
        exists() { return Boolean(raw && raw.exists); },
        data() { return rawData === undefined ? undefined : hydrateValue(rawData); },
        get(field) {
            if (rawData === undefined) return undefined;
            const segs = field instanceof FieldPath ? field._segments : String(field).split('.');
            let cur = rawData;
            for (const s of segs) {
                if (cur === null || typeof cur !== 'object') return undefined;
                cur = cur[s];
            }
            return hydrateValue(cur);
        }
    };
}

function makeQuerySnapshot(ev) {
    const docs = (ev.docs || []).map((d) => makeDocSnapshot({ ...d, exists: true }));
    const docById = new Map(docs.map((d) => [d.id, d]));
    const changes = (ev.changes || []).map((c) => ({
        type: c.type,
        oldIndex: c.oldIndex,
        newIndex: c.newIndex,
        doc: c.type === 'removed'
            ? makeDocSnapshot({ ...c.doc, exists: true })
            : (docById.get(c.doc.id) || makeDocSnapshot({ ...c.doc, exists: true }))
    }));
    return {
        empty: docs.length === 0,
        size: docs.length,
        docs,
        metadata: { hasPendingWrites: false, fromCache: false },
        forEach(cb, thisArg) {
            for (const d of docs) cb.call(thisArg, d);
        },
        docChanges() {
            return changes;
        }
    };
}

const _dbInstances = new WeakMap();

export function initializeFirestore(app, _settings) {
    const key = app || globalThis;
    if (_dbInstances.has(key)) return _dbInstances.get(key);
    const db = { type: 'firestore', app };
    _dbInstances.set(key, db);
    ensureClient();
    return db;
}

export function getFirestore(app) {
    const key = app || globalThis;
    if (_dbInstances.has(key)) return _dbInstances.get(key);
    return initializeFirestore(app);
}

export function doc(parent, ...segments) {
    const joined = segments.map((s) => String(s)).join('/');
    if (parent && parent.type === 'firestore') {
        return makeDocRef(parent, joined);
    }
    if (parent && (parent.type === 'collection' || parent.type === 'document')) {
        return makeDocRef(parent.firestore, parent.path + '/' + joined);
    }
    return makeDocRef(null, joined);
}

export function collection(parent, ...segments) {
    const joined = segments.map((s) => String(s)).join('/');
    if (parent && parent.type === 'firestore') {
        return makeColRef(parent, joined);
    }
    if (parent && (parent.type === 'document' || parent.type === 'collection')) {
        return makeColRef(parent.firestore, parent.path + '/' + joined);
    }
    return makeColRef(null, joined);
}

export function where(fieldPath, opStr, value) {
    const field = fieldPath instanceof FieldPath ? fieldPath._segments : String(fieldPath);
    return { type: 'where', field, op: opStr, value: serializeValue(value) };
}

export function orderBy(fieldPath, directionStr = 'asc') {
    const field = fieldPath instanceof FieldPath ? fieldPath._segments : String(fieldPath);
    return { type: 'orderBy', field, dir: directionStr };
}

export function limit(count) {
    return { type: 'limit', count: Number(count) };
}

export function query(target, ...constraints) {
    const baseConstraints = target && target.constraints ? target.constraints : [];
    return {
        type: 'query',
        firestore: target?.firestore || null,
        path: target.path,
        constraints: [...baseConstraints, ...constraints]
    };
}

export function serverTimestamp() {
    return { __fsType: 'serverTimestamp' };
}

export function increment(delta) {
    return { __fsType: 'increment', delta: Number(delta) || 0 };
}

export function arrayUnion(...items) {
    return { __fsType: 'arrayUnion', items: items.map(serializeValue) };
}

export function arrayRemove(...items) {
    return { __fsType: 'arrayRemove', items: items.map(serializeValue) };
}

export function deleteField() {
    return { __fsType: 'deleteField' };
}

export async function getDoc(docRef) {
    const raw = await ensureClient().rpc('getDoc', { path: docRef.path });
    return makeDocSnapshot(raw);
}

export async function getDocs(queryOrCol) {
    const raw = await ensureClient().rpc('getDocs', {
        path: queryOrCol.path,
        constraints: queryOrCol.constraints || []
    });
    return makeQuerySnapshot({ docs: raw.docs || [], changes: [] });
}

export async function setDoc(docRef, data, options = {}) {
    await ensureClient().rpc('setDoc', {
        path: docRef.path,
        data: serializeValue(data),
        merge: Boolean(options && options.merge)
    });
}

function normalizeUpdateArgs(args) {
    if (args.length === 1 && args[0] && typeof args[0] === 'object' && !(args[0] instanceof FieldPath)) {
        const entries = [];
        for (const [k, v] of Object.entries(args[0])) {
            if (v !== undefined) entries.push([k, serializeValue(v)]);
        }
        return entries;
    }
    const entries = [];
    for (let i = 0; i < args.length; i += 2) {
        const key = args[i] instanceof FieldPath ? args[i]._segments : String(args[i]);
        const val = serializeValue(args[i + 1]);
        entries.push([key, val]);
    }
    return entries;
}

export async function updateDoc(docRef, ...args) {
    const updates = normalizeUpdateArgs(args);
    await ensureClient().rpc('updateDoc', {
        path: docRef.path,
        updates
    });
}

export async function deleteDoc(docRef) {
    await ensureClient().rpc('deleteDoc', { path: docRef.path });
}

export async function addDoc(colRef, data) {
    const res = await ensureClient().rpc('addDoc', {
        path: colRef.path,
        data: serializeValue(data)
    });
    return makeDocRef(colRef.firestore, res.path);
}

export function onSnapshot(target, ...rest) {
    let onNext = null;
    let onError = null;
    for (const arg of rest) {
        if (typeof arg === 'function') {
            if (!onNext) onNext = arg;
            else if (!onError) onError = arg;
        } else if (arg && typeof arg === 'object' && typeof arg.next === 'function') {
            onNext = arg.next.bind(arg);
            if (typeof arg.error === 'function') onError = arg.error.bind(arg);
        }
    }
    const kind = target.type === 'document' ? 'doc' : 'query';
    return ensureClient().subscribe(
        kind,
        target.path,
        target.constraints || [],
        onNext || (() => {}),
        onError
    );
}

export function writeBatch() {
    const ops = [];
    return {
        set(docRef, data, options = {}) {
            ops.push({ op: 'setDoc', path: docRef.path, data: serializeValue(data), merge: Boolean(options?.merge) });
            return this;
        },
        update(docRef, ...args) {
            ops.push({ op: 'updateDoc', path: docRef.path, updates: normalizeUpdateArgs(args) });
            return this;
        },
        delete(docRef) {
            ops.push({ op: 'deleteDoc', path: docRef.path });
            return this;
        },
        async commit() {
            await ensureClient().rpc('commitBatch', { ops });
        }
    };
}
`;

export function createFirebaseHarness() {
    const store = new InMemoryFirestoreStore();
    const attachedSessions = new Map(); // sessionId -> { session, subIds: Set<string>, unsubs: Array<fn> }

    async function handleRpc(session, rawMessage) {
        let msg;
        try {
            msg = JSON.parse(rawMessage);
        } catch (_) {
            return;
        }
        const { reqId, op, payload } = msg;
        const entry = attachedSessions.get(session.sessionId);

        const respond = async (result, error = null) => {
            const resp = error ? { reqId, error: String(error) } : { reqId, result };
            await session.send('Runtime.evaluate', {
                expression: `window.__scorepoFsClient && window.__scorepoFsClient._onResponse(${JSON.stringify(resp)})`
            }).catch(() => {});
        };

        try {
            switch (op) {
                case 'getDoc':
                    return await respond(store.getDoc(payload.path));
                case 'getDocs':
                    return await respond({ docs: store.queryDocs(payload.path, payload.constraints || []) });
                case 'setDoc':
                    store.setDoc(payload.path, payload.data, { merge: payload.merge });
                    return await respond({ ok: true });
                case 'updateDoc':
                    store.updateDoc(payload.path, payload.updates);
                    return await respond({ ok: true });
                case 'deleteDoc':
                    store.deleteDoc(payload.path);
                    return await respond({ ok: true });
                case 'addDoc':
                    return await respond(store.addDoc(payload.path, payload.data));
                case 'commitBatch':
                    store.commitBatch(payload.ops || []);
                    return await respond({ ok: true });
                case 'subscribe': {
                    const globalSubId = `${session.sessionId}::${payload.subId}`;
                    if (entry) entry.subIds.add(globalSubId);
                    store.subscribe({
                        subId: globalSubId,
                        kind: payload.kind,
                        path: payload.path,
                        constraints: payload.constraints || [],
                        onEvent: (ev) => {
                            const clientEv = { ...ev, subId: payload.subId };
                            session.send('Runtime.evaluate', {
                                expression: `window.__scorepoFsClient && window.__scorepoFsClient._onSnapshot(${JSON.stringify(clientEv)})`
                            }).catch(() => {});
                        }
                    });
                    return await respond({ ok: true });
                }
                case 'unsubscribe': {
                    const globalSubId = `${session.sessionId}::${payload.subId}`;
                    store.unsubscribe(globalSubId);
                    if (entry) entry.subIds.delete(globalSubId);
                    return await respond({ ok: true });
                }
                default:
                    return await respond(null, `Unknown Firestore RPC op: ${op}`);
            }
        } catch (err) {
            return await respond(null, err?.message || String(err));
        }
    }

    function cleanupSessionSubs(sessionId) {
        const entry = attachedSessions.get(sessionId);
        if (!entry) return;
        for (const subId of entry.subIds) {
            store.unsubscribe(subId);
        }
        entry.subIds.clear();
    }

    async function attachToSession(session) {
        if (attachedSessions.has(session.sessionId)) return;

        const sessionEntry = {
            session,
            subIds: new Set(),
            unsubs: []
        };
        attachedSessions.set(session.sessionId, sessionEntry);

        await session.send('Runtime.addBinding', { name: '__scorepoFsRpc' });

        await session.send('Fetch.enable', {
            patterns: [
                { urlPattern: 'https://www.gstatic.com/firebasejs/*', requestStage: 'Request' }
            ]
        });

        const unsubFetch = session.on('Fetch.requestPaused', async (params) => {
            const url = params.request?.url || '';
            const method = (params.request?.method || 'GET').toUpperCase();

            if (method === 'OPTIONS') {
                await session.send('Fetch.fulfillRequest', {
                    requestId: params.requestId,
                    responseCode: 204,
                    responseHeaders: [
                        { name: 'Access-Control-Allow-Origin', value: '*' },
                        { name: 'Access-Control-Allow-Methods', value: 'GET, HEAD, OPTIONS' },
                        { name: 'Access-Control-Allow-Headers', value: '*' }
                    ]
                }).catch(() => {});
                return;
            }

            let body = null;
            if (url.includes('firebase-app.js')) body = FIREBASE_APP_SHIM;
            else if (url.includes('firebase-auth.js')) body = FIREBASE_AUTH_SHIM;
            else if (url.includes('firebase-firestore.js')) body = FIREBASE_FIRESTORE_SHIM;

            if (body !== null) {
                await session.send('Fetch.fulfillRequest', {
                    requestId: params.requestId,
                    responseCode: 200,
                    responseHeaders: [
                        { name: 'Content-Type', value: 'application/javascript; charset=utf-8' },
                        { name: 'Access-Control-Allow-Origin', value: '*' },
                        { name: 'Cache-Control', value: 'no-store' }
                    ],
                    body: Buffer.from(body, 'utf8').toString('base64')
                }).catch(() => {});
            } else {
                await session.send('Fetch.continueRequest', {
                    requestId: params.requestId
                }).catch(() => {});
            }
        });

        const unsubBinding = session.on('Runtime.bindingCalled', (params) => {
            if (params.name === '__scorepoFsRpc') {
                handleRpc(session, params.payload);
            }
        });

        const unsubNav = session.on('Page.frameNavigated', (params) => {
            if (params.frame && !params.frame.parentId) {
                cleanupSessionSubs(session.sessionId);
            }
        });

        const unsubDetach = session.on('Session.detached', () => {
            cleanupSessionSubs(session.sessionId);
            for (const u of sessionEntry.unsubs) u();
            attachedSessions.delete(session.sessionId);
        });

        sessionEntry.unsubs.push(unsubFetch, unsubBinding, unsubNav, unsubDetach);
    }

    function attachToBrowser(browser) {
        browser.addSessionInitializer(async (session) => {
            await attachToSession(session);
        });
    }

    function close() {
        for (const [sessionId, entry] of attachedSessions.entries()) {
            cleanupSessionSubs(sessionId);
            for (const u of entry.unsubs) u();
        }
        attachedSessions.clear();
        store.clear();
    }

    return {
        store,
        attachToSession,
        attachToBrowser,
        close
    };
}
