
        import { initializeApp } from "https://www.gstatic.com/firebasejs/10.11.0/firebase-app.js";
        import { getAuth, signInWithEmailAndPassword, createUserWithEmailAndPassword, onAuthStateChanged, signOut, EmailAuthProvider, reauthenticateWithCredential } from "https://www.gstatic.com/firebasejs/10.11.0/firebase-auth.js";
        import { initializeFirestore, getFirestore, collection, addDoc, onSnapshot, query, orderBy, doc, updateDoc, getDoc, setDoc, deleteDoc, increment, getDocs, where } from "https://www.gstatic.com/firebasejs/10.11.0/firebase-firestore.js";

        const app = initializeApp({ apiKey: "AIzaSyDLkd78YO50EuQVLWa2xNhwmyalut5j620", authDomain: "scorepo-app-8492.firebaseapp.com", projectId: "scorepo-app-8492", storageBucket: "scorepo-app-8492.firebasestorage.app", messagingSenderId: "133183206450", appId: "1:133183206450:web:9649b71be02dc06086382b" });
        const auth = getAuth(app); const db = initializeFirestore(app, { experimentalForceLongPolling: true });

        let isAdmin = false; let allTeams = []; let allTournaments = []; let allMatches = []; window.currentMatch = null; let selectedStarScore = 5; let editingTeamId = null; let globalStats = {};
        let activeBracketNode = null; let activeBracketTourney = null;
        let userRole = 'fan'; let userTourneyId = null;
        let allAnnouncements = [];
        let tournamentSearchQuery = '';
        let activeMainTab = 'home';
        let openingContext = 'main';
        let pendingNotificationMatchId = new URLSearchParams(window.location.search).get('match');
        const mainTabs = ['home', 'matches', 'tournaments'];
        const followedMatchesStorageKey = 'scorepo-followed-matches';
        const notifiedEventsStorageKey = 'scorepo-notified-events';
        let reminderTimers = new Map();
        let previousAnnouncementIds = new Set();
        let previousMatchState = new Map();
        let seenNotificationKeys = new Set(JSON.parse(localStorage.getItem(notifiedEventsStorageKey) || '[]'));
        const svgIcons = {
            ball: '<svg viewBox="0 0 24 24" fill="#fff" stroke="#333" stroke-width="1"><circle cx="12" cy="12" r="9" fill="#fff"/><path fill="#333" d="M12 7l2 3.5 3.5.5-2.5 3 1 4-4-2-4 2 1-4-2.5-3 3.5-.5z"/><circle cx="12" cy="12" r="9" fill="none" stroke="#666" stroke-width="1.5"/></svg>',
            boot: '<svg viewBox="0 0 24 24" fill="#a8a29e" stroke="#57534e" stroke-width="1.5"><path fill="#facc15" stroke="none" d="M6 18h7l2-4h5v-3l-2-2-4-1V5H9v6L6 14z"/><path d="M6 14v4h7l2-4h5v-3L18 9l-4-1V5H9v6L6 14z"/></svg>',
            yellow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="7" y="4" width="10" height="16" rx="1.5" fill="#f1c40f" stroke="#eab308"></rect></svg>',
            red: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="7" y="4" width="10" height="16" rx="1.5" fill="#ef4444" stroke="#dc2626"></rect></svg>',
            bell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 17h5l-1.4-1.4A2 2 0 0 1 18 14.2V11a6 6 0 0 0-4-5.7V4a2 2 0 1 0-4 0v1.3A6 6 0 0 0 6 11v3.2c0 .5-.2 1-.6 1.4L4 17h5"></path><path d="M10 21a2 2 0 0 0 4 0"></path></svg>',

            bellOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9.3 5.2A6 6 0 0 1 18 11v3.2c0 .5.2 1 .6 1.4L20 17h-5"></path><path d="M4 4l16 16"></path><path d="M6 11v3.2c0 .5-.2 1-.6 1.4L4 17h10"></path><path d="M10 21a2 2 0 0 0 4 0"></path></svg>'
        };
        const weatherMeta = {
            clear: { label: 'Clear', severe: false },
            cloudy: { label: 'Cloudy', severe: false },
            fog: { label: 'Fog', severe: false },
            rain: { label: 'Rain', severe: true },
            snow: { label: 'Snow', severe: true },
            storm: { label: 'Storm', severe: true }
        };
        const weatherBucket = (code = 0) => {
            if (code >= 95) return 'storm';
            if (code >= 71 && code <= 77) return 'snow';
            if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return 'rain';
            if (code >= 45 && code <= 48) return 'fog';
            if (code >= 1 && code <= 3) return 'cloudy';
            return 'clear';
        };
        const iconHtml = (name, className = 'inline-icon') => `<span class="${className}" aria-hidden="true">${svgIcons[name] || ''}</span>`;
        const persistNotifiedKeys = () => localStorage.setItem(notifiedEventsStorageKey, JSON.stringify([...seenNotificationKeys]));
        const markNotified = (key) => { seenNotificationKeys.add(key); persistNotifiedKeys(); };
        const getFollowedMatches = () => JSON.parse(localStorage.getItem(followedMatchesStorageKey) || '[]');
        const setFollowedMatches = (ids) => localStorage.setItem(followedMatchesStorageKey, JSON.stringify(ids));
        const isMatchFollowed = (matchId) => getFollowedMatches().includes(matchId);
        let currentUserEmail = null;
        const canManageTournament = (tournamentId) => {
            if (userRole === 'super_admin') {
                const tourney = allTournaments.find(t => t.id === tournamentId);
                return !tourney || !tourney.ownerId || tourney.ownerId === (auth.currentUser ? auth.currentUser.uid : null);
            }
            return userRole === 'organizer' && tournamentId === userTourneyId;
        };
        const canManageMatch = (match) => !!match && (canManageTournament(match.tournamentId) || (userRole === 'broadcaster' && match.broadcasterEmail === currentUserEmail));
        const toastTimers = new WeakMap();
        const showToast = (message, type = 'success', timeout = 2600) => {
            const stack = document.getElementById('app-toast-stack');
            if (!stack || !message) return;
            const toast = document.createElement('div');
            toast.className = `app-toast ${type}`;
            toast.innerHTML = `<span class="toast-accent" aria-hidden="true"></span><div class="toast-text">${message}</div>`;
            stack.appendChild(toast);
            const timer = window.setTimeout(() => {
                toast.remove();
                toastTimers.delete(toast);
            }, timeout);
            toastTimers.set(toast, timer);
        };
        const showSuccess = (message) => showToast(message, 'success');
        const showWarning = (message) => showToast(message, 'warning', 3200);
        const showError = (message) => showToast(message, 'error', 3600);
        const tournamentTypeMeta = {
            group_stage: {
                key: 'group_stage',
                label: 'Group Stage',
                usesGroups: true,
                usesStandings: true,
                usesBracket: false,
                supportsPoints: true,
                supportsExtraTime: false,
                supportsPenalties: false,
                supportsThirdPlace: false,
                supportsAwayGoals: false
            },
            knockout: {
                key: 'knockout',
                label: 'Knockout Phase',
                usesGroups: false,
                usesStandings: false,
                usesBracket: true,
                supportsPoints: false,
                supportsExtraTime: true,
                supportsPenalties: true,
                supportsThirdPlace: true,
                supportsAwayGoals: true
            },
            playoffs: {
                key: 'playoffs',
                label: 'Playoffs',
                usesGroups: false,
                usesStandings: false,
                usesBracket: true,
                supportsPoints: false,
                supportsExtraTime: true,
                supportsPenalties: true,
                supportsThirdPlace: false,
                supportsAwayGoals: false
            },
            league: {
                key: 'league',
                label: 'League',
                usesGroups: false,
                usesStandings: true,
                usesBracket: false,
                supportsPoints: true,
                supportsExtraTime: false,
                supportsPenalties: false,
                supportsThirdPlace: false,
                supportsAwayGoals: false
            }
        };
        const normalizeTournamentType = (value = '') => {
            const normalized = String(value).trim().toLowerCase();
            if (['group', 'group stage', 'group_stage'].includes(normalized)) return 'group_stage';
            if (['knockout', 'knockout phase', 'knockout_phase'].includes(normalized)) return 'knockout';
            if (['playoffs', 'playoff'].includes(normalized)) return 'playoffs';
            if (['league', 'round robin', 'round_robin'].includes(normalized)) return 'league';
            return 'group_stage';
        };
        const buildTournamentSettings = (typeKey, existing = {}) => {
            const defaults = {
                halfDuration: 45,
                extraTime: ['knockout', 'playoffs'].includes(typeKey),
                penalties: ['knockout', 'playoffs'].includes(typeKey),
                thirdPlace: typeKey === 'knockout',
                awayGoals: typeKey === 'knockout',
                yellowAccum: ['group_stage', 'league'].includes(typeKey) ? 0 : 0,
                ptsWin: ['group_stage', 'league'].includes(typeKey) ? 3 : 0,
                ptsDraw: ['group_stage', 'league'].includes(typeKey) ? 1 : 0,
                maxSquad: 20
            };
            return { ...defaults, ...(existing || {}) };
        };
        const normalizeTournamentRecord = (tournament) => {
            const typeKey = normalizeTournamentType(tournament?.typeKey || tournament?.type || tournament?.typeLabel);
            const meta = tournamentTypeMeta[typeKey];
            return {
                ...tournament,
                typeKey,
                typeLabel: tournament?.typeLabel || meta.label,
                settings: buildTournamentSettings(typeKey, tournament?.settings)
            };
        };
        const getTournamentMeta = (tournament) => tournamentTypeMeta[normalizeTournamentType(tournament?.typeKey || tournament?.type || tournament?.typeLabel)];
        const getMatchTournamentType = (match) => normalizeTournamentType(match?.tournamentTypeKey || match?.tournamentPhase);
        const getMatchSettings = (match) => buildTournamentSettings(getMatchTournamentType(match), match?.settingsSnapshot || {});
        const isKnockoutTournamentType = (typeKey) => ['knockout', 'playoffs'].includes(typeKey);
        async function deleteMatchArtifacts(matchId) {
            const chatSnap = await getDocs(collection(db, `matches/${matchId}/chat`));
            await Promise.all(chatSnap.docs.map((chatDoc) => deleteDoc(chatDoc.ref)));
        }
        async function deleteAnnouncementArtifacts(announcementId) {
            const commentSnap = await getDocs(collection(db, `announcements/${announcementId}/comments`));
            await Promise.all(commentSnap.docs.map((commentDoc) => deleteDoc(commentDoc.ref)));
        }
        const ensureTournamentAccess = (tournamentId) => {
            if (canManageTournament(tournamentId)) return true;
            showWarning("You can only manage your own tournament.");
            return false;
        };
        const ensureMatchAccess = (match) => {
            if (canManageMatch(match)) return true;
            showWarning("You can only manage matches from your own tournament.");
            return false;
        };
        const normalizeLineup = (lineup) => {
            const starters = Array.isArray(lineup?.starters) ? lineup.starters : [];
            const subs = Array.isArray(lineup?.subs) ? lineup.subs : [];
            return {
                starters,
                subs,
                formation: lineup?.formation || '',
                confirmed: !!lineup?.confirmed
            };
        };
        const parseTimeValue = (raw = '') => {
            let timeToken = raw.trim().split(' ').pop() || '';
            if (!/^\d{1,2}:\d{2}$/.test(timeToken)) return null;
            const [hours, minutes] = timeToken.split(':').map(Number);
            if (Number.isNaN(hours) || Number.isNaN(minutes)) return null;
            return { hours, minutes };
        };
        const parseKickoffDate = (match) => {
            if (!match?.matchDate) return null;
            const parsedTime = parseTimeValue(match.timeInfo || '');
            if (!parsedTime) return null;
            return new Date(`${match.matchDate}T${String(parsedTime.hours).padStart(2, '0')}:${String(parsedTime.minutes).padStart(2, '0')}:00`);
        };
        async function ensureNotificationPermission(actionText = 'enable notifications') {
            if (!('Notification' in window)) {
                showWarning("This browser does not support notifications.");
                return false;
            }
            if (Notification.permission === 'granted') return true;
            if (Notification.permission === 'denied') {
                showWarning("Notifications are blocked for this site in your browser.");
                return false;
            }
            const result = await Notification.requestPermission();
            if (result !== 'granted') {
                showWarning(`Notification permission was not granted, so ScorePo cannot ${actionText}.`);
                return false;
            }
            return true;
        }
        function showBrowserNotification(title, body, tag, path = window.location.href) {
            if (!('Notification' in window) || Notification.permission !== 'granted') return;
            const payload = { body, tag, icon: 'logo.png', badge: 'logo.png', data: { path } };
            if ('serviceWorker' in navigator) {
                navigator.serviceWorker.ready
                    .then((registration) => registration.showNotification(title, payload))
                    .catch(() => new Notification(title, payload));
                return;
            }
            new Notification(title, payload);
        }
        function updateMatchFollowButton() {
            const button = document.getElementById('mc-notify-toggle');
            const label = document.getElementById('mc-notify-label');
            if (!button || !label || !window.currentMatch) return;
            const following = isMatchFollowed(window.currentMatch.id);
            button.classList.toggle('active', following);
            label.innerText = following ? 'Alerts Enabled' : 'Follow Match Alerts';
            button.querySelector('.inline-icon').innerHTML = following ? svgIcons.bell : svgIcons.bellOff;
        }
        function scheduleMatchReminders() {
            reminderTimers.forEach((timerId) => clearTimeout(timerId));
            reminderTimers = new Map();
            if (localStorage.getItem('notif_matches') === 'false') return;
            allMatches.forEach((match) => {
                if (!isMatchFollowed(match.id) || match.status !== 'Pending') return;
                const kickoffDate = parseKickoffDate(match);
                if (!kickoffDate) return;
                const reminderAt = new Date(kickoffDate.getTime() - (15 * 60 * 1000));
                const reminderKey = `reminder:${match.id}:${kickoffDate.toISOString()}`;
                if (seenNotificationKeys.has(reminderKey)) return;
                const delay = reminderAt.getTime() - Date.now();
                const notifyReminder = () => {
                    if (localStorage.getItem('notif_matches') === 'false') return;
                    showBrowserNotification(`${match.teamA?.name} vs ${match.teamB?.name}`, `Kickoff in 15 minutes. ${match.timeInfo || ''}`.trim(), `reminder-${match.id}`, `${window.location.origin}${window.location.pathname}?match=${match.id}`);
                    markNotified(reminderKey);
                };
                if (delay <= 0) {
                    if (kickoffDate.getTime() > Date.now() && kickoffDate.getTime() - Date.now() <= 15 * 60 * 1000) notifyReminder();
                    return;
                }
                reminderTimers.set(match.id, window.setTimeout(() => {
                    notifyReminder();
                    reminderTimers.delete(match.id);
                }, delay));
            });
        }
        async function requestAdminPassword(actionText) {
            if (!auth.currentUser?.email) throw new Error("Admin session expired.");
            const password = window.prompt(`Confirm your admin password to ${actionText}.`);
            if (password === null) throw new Error("Action cancelled.");
            if (!password.trim()) throw new Error("Password is required.");
            const credential = EmailAuthProvider.credential(auth.currentUser.email, password.trim());
            await reauthenticateWithCredential(auth.currentUser, credential);
        }

        // --- NEW THEME & NAV SYSTEM ---
        window.setTheme = (theme) => {
            if (theme === 'system') {
                theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
            }
            document.documentElement.setAttribute('data-theme', theme);
            document.body.setAttribute('data-theme', theme);
            localStorage.setItem('scoreapp-theme', theme);
            document.querySelectorAll('.theme-option').forEach(el => el.classList.remove('selected'));
            let opt = document.getElementById(`theme-${theme}`);
            if (opt) opt.classList.add('selected');
        }

        let savedTheme = localStorage.getItem('scoreapp-theme') || 'system';
        setTheme(savedTheme);

        window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', e => {
            if (localStorage.getItem('scoreapp-theme') === 'system' || !localStorage.getItem('scoreapp-theme')) {
                setTheme('system');
            }
        });

        window.openSideMenu = () => {
            document.getElementById('side-menu-overlay').classList.add('show');
            document.getElementById('side-menu').classList.add('open');
        };
        window.closeSideMenu = () => {
            document.getElementById('side-menu-overlay').classList.remove('show');
            document.getElementById('side-menu').classList.remove('open');
        };
        window.toggleNotif = async (type, state) => {
            if (state) {
                const allowed = await ensureNotificationPermission('send notifications');
                if (!allowed) {
                    const toggle = document.getElementById(`notif-${type}`);
                    if (toggle) toggle.checked = false;
                    localStorage.setItem(`notif_${type}`, false);
                    return;
                }
            }
            localStorage.setItem(`notif_${type}`, state);
            if (type === 'matches') scheduleMatchReminders();
        };
        window.toggleMatchSubscription = async () => {
            if (!window.currentMatch) return;
            const currentlyFollowing = isMatchFollowed(window.currentMatch.id);
            if (!currentlyFollowing) {
                const allowed = await ensureNotificationPermission('follow this match');
                if (!allowed) return;
            }
            let followed = getFollowedMatches();
            if (currentlyFollowing) followed = followed.filter((id) => id !== window.currentMatch.id);
            else followed = [...new Set([...followed, window.currentMatch.id])];
            setFollowedMatches(followed);
            updateMatchFollowButton();
            scheduleMatchReminders();
        };
        window.toggleMatchSubscriptionFromCard = async (matchId) => {
            const match = allMatches.find((item) => item.id === matchId);
            if (!match) return;
            const currentlyFollowing = isMatchFollowed(matchId);
            if (!currentlyFollowing) {
                const allowed = await ensureNotificationPermission('follow this match');
                if (!allowed) return;
            }
            let followed = getFollowedMatches();
            if (currentlyFollowing) followed = followed.filter((id) => id !== matchId);
            else followed = [...new Set([...followed, matchId])];
            setFollowedMatches(followed);
            if (window.currentMatch?.id === matchId) updateMatchFollowButton();
            scheduleMatchReminders();
            renderMatchLists();
        };
        const wireImplicitSubmit = (containerId, action, options = {}) => {
            const root = document.getElementById(containerId);
            if (!root) return;
            root.addEventListener('keydown', (event) => {
                if (event.key !== 'Enter') return;
                const target = event.target;
                if (target.tagName === 'TEXTAREA' && !options.allowTextareaShortcut) return;
                if (target.tagName === 'TEXTAREA' && options.allowTextareaShortcut && !(event.ctrlKey || event.metaKey)) return;
                if (target.type === 'file' || target.type === 'checkbox') return;
                event.preventDefault();
                action();
            });
        };
        // Notification prompt functions
        window.acceptNotifPrompt = async () => {
            const allowed = await ensureNotificationPermission('enable notifications');
            if (allowed) {
                localStorage.setItem('notif_goals', true);
                localStorage.setItem('notif_matches', true);
                localStorage.setItem('notif_news', true);
                let gBox = document.getElementById('notif-goals'); if (gBox) gBox.checked = true;
                let mBox = document.getElementById('notif-matches'); if (mBox) mBox.checked = true;
                let nBox = document.getElementById('notif-news'); if (nBox) nBox.checked = true;
            }
            localStorage.setItem('notif_prompted', true);
            document.getElementById('notif-prompt-banner').style.display = 'none';
        };
        window.dismissNotifPrompt = () => {
            localStorage.setItem('notif_prompted', true);
            document.getElementById('notif-prompt-banner').style.display = 'none';
        };
        document.addEventListener('DOMContentLoaded', () => {
            // Notifications default OFF, prompt on first visit
            if (localStorage.getItem('notif_goals') === null) {
                localStorage.setItem('notif_goals', false);
                localStorage.setItem('notif_matches', false);
                localStorage.setItem('notif_news', false);
            }
            const notifGoals = localStorage.getItem('notif_goals') !== 'false';
            const notifMatches = localStorage.getItem('notif_matches') !== 'false';
            const notifNews = localStorage.getItem('notif_news') !== 'false';
            let gBox = document.getElementById('notif-goals'); if (gBox) gBox.checked = notifGoals;
            let mBox = document.getElementById('notif-matches'); if (mBox) mBox.checked = notifMatches;
            let nBox = document.getElementById('notif-news'); if (nBox) nBox.checked = notifNews;
            // Show prompt banner on first visit
            if (!localStorage.getItem('notif_prompted')) {
                document.getElementById('notif-prompt-banner').style.display = 'block';
            }
            let savedAppTheme = localStorage.getItem('scoreapp-theme') || 'system';
            setTheme(savedAppTheme);
            // Restore last active tab
            const savedTab = localStorage.getItem('scorepo-active-tab');
            if (savedTab && mainTabs.includes(savedTab)) {
                switchMainTab(savedTab);
            }
            if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => { });
            if ('serviceWorker' in navigator) {
                navigator.serviceWorker.addEventListener('message', (event) => {
                    const targetPath = event.data?.path;
                    if (!targetPath) return;
                    const url = new URL(targetPath, window.location.origin);
                    pendingNotificationMatchId = url.searchParams.get('match');
                    if (pendingNotificationMatchId) maybeOpenRequestedMatch();
                });
            }
            wireImplicitSubmit('login-modal', () => login());
            wireImplicitSubmit('modal-request-host', () => submitHostRequest());
            wireImplicitSubmit('modal-schedule', () => saveSchedule());
            wireImplicitSubmit('modal-tourney', () => createTournament());
            wireImplicitSubmit('modal-match', () => createMatch(false));
            wireImplicitSubmit('modal-bracket-match', () => createBracketMatch());
            wireImplicitSubmit('modal-news', () => postNews(), { allowTextareaShortcut: true });
            wireImplicitSubmit('modal-comments', () => postNewsComment());
            const chatMsg = document.getElementById('chat-msg');
            if (chatMsg) chatMsg.addEventListener('keydown', (event) => {
                if (event.key === 'Enter') { event.preventDefault(); sendSuperchat(); }
            });
        });
        // Swipe gesture helper
        const addSwipeNavigation = (containerId, tabsArray, getCurrentTab, switchFn) => {
            let touchStart = null;
            const el = document.getElementById(containerId);
            if (!el) return;
            el.addEventListener('touchstart', (event) => {
                const touch = event.changedTouches[0];
                touchStart = { x: touch.screenX, y: touch.screenY };
            }, { passive: true });
            el.addEventListener('touchend', (event) => {
                if (!touchStart) return;
                const touch = event.changedTouches[0];
                const deltaX = touch.screenX - touchStart.x;
                const deltaY = touch.screenY - touchStart.y;
                if (Math.abs(deltaX) < 60 || Math.abs(deltaX) < Math.abs(deltaY)) return;
                const currentIndex = tabsArray.indexOf(getCurrentTab());
                const nextIndex = deltaX < 0 ? Math.min(tabsArray.length - 1, currentIndex + 1) : Math.max(0, currentIndex - 1);
                if (nextIndex !== currentIndex) switchFn(tabsArray[nextIndex]);
                touchStart = null;
            }, { passive: true });
        };
        // Main content swipe
        let mainTouchStart = null;
        document.getElementById('main-content').addEventListener('touchstart', (event) => {
            const touch = event.changedTouches[0];
            mainTouchStart = { x: touch.screenX, y: touch.screenY };
        }, { passive: true });
        document.getElementById('main-content').addEventListener('touchend', (event) => {
            if (document.getElementById('tournament-center').style.display === 'block' || document.getElementById('match-center').style.display === 'block' || !mainTouchStart) return;
            const touch = event.changedTouches[0];
            const deltaX = touch.screenX - mainTouchStart.x;
            const deltaY = touch.screenY - mainTouchStart.y;
            if (Math.abs(deltaX) < 60 || Math.abs(deltaX) < Math.abs(deltaY)) return;
            const currentIndex = mainTabs.indexOf(activeMainTab);
            const nextIndex = deltaX < 0 ? Math.min(mainTabs.length - 1, currentIndex + 1) : Math.max(0, currentIndex - 1);
            if (nextIndex !== currentIndex) switchMainTab(mainTabs[nextIndex]);
            mainTouchStart = null;
        }, { passive: true });
        // Match center swipe between tabs
        const mcTabs = ['overview', 'stats', 'lineups', 'live', 'chat'];
        let activeMcTab = 'overview';
        addSwipeNavigation('match-center', mcTabs, () => activeMcTab, (tab) => {
            const tabEl = document.querySelector(`#mc-nav .mc-tab[onclick*="'${tab}'"]`);
            if (tabEl) switchMcTab(tab, tabEl);
        });
        // Tournament center swipe between tabs
        const tcTabs = ['home', 'matches', 'stats', 'teams'];
        let activeTcTab = 'home';
        addSwipeNavigation('tournament-center', tcTabs, () => activeTcTab, (tab) => {
            const tabEl = document.querySelector(`#tournament-center .mc-tab[onclick*="'${tab}'"]`);
            if (tabEl) switchTcTab(tab, tabEl);
        });
        // Swipe back from deep views (swipe from left edge)
        document.addEventListener('touchstart', (event) => {
            const touch = event.changedTouches[0];
            if (touch.clientX < 30) { window._edgeSwipeStart = { x: touch.screenX, y: touch.screenY }; }
        }, { passive: true });
        document.addEventListener('touchend', (event) => {
            if (!window._edgeSwipeStart) return;
            const touch = event.changedTouches[0];
            const deltaX = touch.screenX - window._edgeSwipeStart.x;
            const deltaY = touch.screenY - window._edgeSwipeStart.y;
            window._edgeSwipeStart = null;
            if (deltaX > 80 && Math.abs(deltaX) > Math.abs(deltaY) * 2) {
                if (document.getElementById('match-center').style.display === 'block') { closeMatchCenter(); return; }
                if (document.getElementById('tournament-center').style.display === 'block') { closeTournamentHub(); return; }
                if (document.getElementById('team-profile').style.display === 'block') { document.getElementById('team-profile').style.display = 'none'; return; }
            }
        }, { passive: true });
        window.openScheduleModal = () => {
            if (!window.currentMatch || !ensureMatchAccess(window.currentMatch)) return;
            document.getElementById('modal-schedule').style.display = 'flex';
        };
        async function getAutoWeather(dateStr, timeStr, lat = 9.02497, lon = 38.74689) {
            try {
                const now = new Date();
                let targetDate = new Date();
                if (dateStr && timeStr) {
                    const [yyyy, mm, dd] = dateStr.split('-');
                    const [hh, min] = timeStr.split(':');
                    targetDate = new Date(yyyy, mm - 1, dd, hh, min);
                }
                
                let res = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current_weather=true&hourly=temperature_2m,weathercode&timezone=auto&forecast_days=7`);
                let data = await res.json();
                
                let temp = data.current_weather.temperature;
                let wcode = data.current_weather.weathercode;
                
                if (data.hourly && data.hourly.time) {
                    const targetISO = targetDate.getFullYear() + "-" + 
                                      String(targetDate.getMonth() + 1).padStart(2, '0') + "-" + 
                                      String(targetDate.getDate()).padStart(2, '0') + "T" + 
                                      String(targetDate.getHours()).padStart(2, '0') + ":00";
                    
                    const idx = data.hourly.time.indexOf(targetISO);
                    if (idx >= 0 && data.hourly.temperature_2m[idx] != null) {
                        temp = data.hourly.temperature_2m[idx];
                        wcode = data.hourly.weathercode[idx];
                    }
                }
                const bucket = weatherBucket(wcode);
                const meta = weatherMeta[bucket] || weatherMeta.clear;
                return { summary: `${meta.label} ${temp}°C`, severe: meta.severe };
            } catch (e) {
                return { summary: 'Weather pending', severe: false };
            }
        }
        window.saveSchedule = async () => {
            if (!window.currentMatch || !ensureMatchAccess(window.currentMatch)) return;
            let date = document.getElementById('sched-date').value;
            let time = document.getElementById('sched-time').value.trim();
            
            let lat = 9.02497, lon = 38.74689;
            if(window.currentMatch.tournamentId) {
                const t = allTournaments.find(x => x.id === window.currentMatch.tournamentId);
                if(t && t.locationLat && t.locationLon) {
                    lat = t.locationLat;
                    lon = t.locationLon;
                }
            }
            
            let autoWeather = await getAutoWeather(date, time, lat, lon);
            if (autoWeather.severe) {
                if (!confirm(`Weather warning (${autoWeather.summary}). Schedule this match anyway?`)) return;
            }
            document.getElementById('modal-schedule').style.display = 'none';
            let timeStr = time ? `${autoWeather.summary} ${time}` : 'TBD';
            await updateDoc(doc(db, "matches", window.currentMatch.id), {
                matchDate: date,
                timeInfo: timeStr
            });
        };
        // ------------------------------

        document.getElementById('t-type').addEventListener('change', (e) => {
            document.getElementById('t-size-box').style.display = ['knockout', 'playoffs'].includes(e.target.value) ? 'block' : 'none';
        });

        let activeTournamentId = null;

        function recalculateTournamentStats(tId) {
            if (!tId) return;
            globalStats = {};
            const initP = (n, t) => { if (n && !globalStats[n]) globalStats[n] = { goals: 0, assists: 0, ga: 0, yellows: 0, reds: 0, motms: 0, ratingSum: 0, ratingVotes: 0, ratingModifier: 0, team: t }; };

            let tMatches = allMatches.filter(m => m.tournamentId === tId && m.isOfficial !== false);
            tMatches.forEach(m => {
                if (m.status !== 'Pending') {
                    if (m.motm) { initP(m.motm, "Tournament"); globalStats[m.motm].motms++; } ['A', 'B'].forEach(side => {
                        let tName = m[`team${side}`]?.name || "Unknown";
                        m.stats?.[side]?.scorers?.forEach(s => {
                            if (s.name) { initP(s.name, tName); globalStats[s.name].goals++; globalStats[s.name].ga++; }
                            if (s.assist && s.assist !== "None") { initP(s.assist, tName); globalStats[s.assist].assists++; globalStats[s.assist].ga++; }
                        });
                        m.stats?.[side]?.yellows?.forEach(s => { let n = typeof s === 'string' ? s : s.name; if (n) { initP(n, tName); globalStats[n].yellows++; } });
                        m.stats?.[side]?.reds?.forEach(s => { let n = typeof s === 'string' ? s : s.name; if (n) { initP(n, tName); globalStats[n].reds++; } });

                        if (m.ratings) {
                            for (let rPlayer in m.ratings) {
                                initP(rPlayer, tName);
                                globalStats[rPlayer].ratingSum += m.ratings[rPlayer].sum || 0;
                                globalStats[rPlayer].ratingVotes += m.ratings[rPlayer].votes || 0;
                                globalStats[rPlayer].ratingModifier += m.ratings[rPlayer].modifier || 0;
                            }
                        }
                    });
                }
            });

            const buildTable = (statKey) => {
                let arr = Object.keys(globalStats).map(k => ({ name: k, ...globalStats[k] })).filter(p => p[statKey] > 0).sort((a, b) => b[statKey] - a[statKey]).slice(0, 10);
                let html = '';
                arr.forEach((p, i) => html += `<tr onclick="openPlayerProfile('${p.name}', '${p.team}')"><td><b>${i + 1}</b></td><td>${p.name} <div style="font-size:11px; color:#888;">${p.team}</div></td><td style="text-align:right; font-weight:bold; color:var(--primary);">${p[statKey]}</td></tr>`);
                return html || `<tr><td colspan="3" style="text-align:center; color:#888;">No data yet</td></tr>`;
            };

            const buildRatingTable = () => {
                let arr = Object.keys(globalStats).filter(k => globalStats[k].ratingVotes > 0 || globalStats[k].ratingModifier !== 0).map(k => {
                    let v = globalStats[k];
                    let baseAvg = v.ratingVotes > 0 ? (v.ratingSum / v.ratingVotes) : 6.0;
                    let finalAvg = Math.max(1.0, Math.min(10.0, baseAvg + v.ratingModifier));
                    return { name: k, avg: finalAvg, team: v.team };
                }).sort((a, b) => b.avg - a.avg).slice(0, 10);
                let html = '';
                arr.forEach((p, i) => html += `<tr onclick="openPlayerProfile('${p.name}', '${p.team}')"><td><b>${i + 1}</b></td><td>${p.name} <div style="font-size:11px; color:#888;">${p.team}</div></td><td style="text-align:right; font-weight:bold; color:var(--primary);">★ ${p.avg.toFixed(1)}</td></tr>`);
                return html || `<tr><td colspan="3" style="text-align:center; color:#888;">No ratings yet</td></tr>`;
            };

            document.getElementById('tc-lb-ratings').innerHTML = buildRatingTable();
            document.getElementById('tc-lb-ga').innerHTML = buildTable('ga');
            document.getElementById('tc-lb-goals').innerHTML = buildTable('goals');
            document.getElementById('tc-lb-assists').innerHTML = buildTable('assists');
            document.getElementById('tc-lb-yellows').innerHTML = buildTable('yellows');
            document.getElementById('tc-lb-reds').innerHTML = buildTable('reds');
        }

        // Auto-Generate Brackets / Standings for specific tournament
        function buildTournamentBrackets(tourney) {
            if (!tourney) return;
            let html = '';
            const meta = getTournamentMeta(tourney);
            const tournamentMatches = allMatches.filter((m) => m.tournamentId === tourney.id);
            const officialMatches = tournamentMatches.filter((m) => m.isOfficial);

            if (meta.usesStandings) {
                let groups = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
                const ptsWin = tourney.settings?.ptsWin ?? 3;
                const ptsDraw = tourney.settings?.ptsDraw ?? 1;
                const buildTableForTeams = (tableTeams, matchFilter, label = null) => {
                    if (tableTeams.length === 0) return '';
                    let table = {};
                    tableTeams.forEach((team) => table[team.id] = { name: team.name, logo: team.logo, id: team.id, p: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, gd: 0, pts: 0 });
                    const relevantMatches = tournamentMatches.filter(matchFilter);
                    relevantMatches.forEach((m) => {
                        let tA = m.teamA?.id; let tB = m.teamB?.id;
                        if (table[tA] && table[tB] && (m.status === 'FINISHED' || m.status === 'FT')) {
                            table[tA].p++; table[tB].p++;
                            table[tA].gf += m.scoreA; table[tA].ga += m.scoreB; table[tA].gd = table[tA].gf - table[tA].ga;
                            table[tB].gf += m.scoreB; table[tB].ga += m.scoreA; table[tB].gd = table[tB].gf - table[tB].ga;

                            if (m.scoreA > m.scoreB) { table[tA].w++; table[tA].pts += ptsWin; table[tB].l++; }
                            else if (m.scoreB > m.scoreA) { table[tB].w++; table[tB].pts += ptsWin; table[tA].l++; }
                            else { table[tA].d++; table[tB].d++; table[tA].pts += ptsDraw; table[tB].pts += ptsDraw; }
                        }
                    });
                    const sorted = Object.values(table).sort((a, b) => b.pts - a.pts || b.gd - a.gd || b.gf - a.gf);
                    let section = '';
                    if (label) {
                        section += `<h5 style="color:var(--gold); margin-bottom:5px; display:flex; justify-content:space-between; align-items:center;">${label} ${meta.usesGroups && canManageTournament(tourney.id) ? `<button onclick="openGroupMatchModal('${tourney.id}', '${label.split(' ').pop()}')" style="background:var(--primary); color:#000; border:none; padding:4px 8px; border-radius:4px; cursor:pointer; font-weight:bold; font-size:11px;">Schedule Match</button>` : ''}</h5>`;
                    }
                    section += `<table class="lb-table group-table"><tr><th>#</th><th>Team</th><th>PL</th><th>W</th><th>D</th><th>L</th><th>+/-</th><th>GD</th><th>PTS</th></tr>`;
                    sorted.forEach((team, index) => {
                        let border = meta.usesGroups && index < 2 ? 'border-left: 3px solid var(--primary);' : '';
                        section += `<tr><td style="${border}">${index + 1}</td><td><div style="display:flex; align-items:center; gap:5px;"><img src="${team.logo}" style="width:20px; height:20px; border-radius:50%; object-fit:contain; background:#fff;"> ${team.name}</div></td><td>${team.p}</td><td>${team.w}</td><td>${team.d}</td><td>${team.l}</td><td>${team.gf}-${team.ga}</td><td>${team.gd > 0 ? '+' : ''}${team.gd}</td><td style="color:var(--primary); font-weight:bold;">${team.pts}</td></tr>`;
                    });
                    section += `</table>`;
                    relevantMatches
                        .filter((m) => !meta.usesGroups || m.bracketNode === `Group-${label.split(' ').pop()}`)
                        .forEach((m) => {
                            let s = m.status === 'Pending' ? m.timeInfo.split(' ').pop() || 'TBD' : `${m.scoreA} - ${m.scoreB}`;
                            section += `<div style="background:#111; padding:10px; margin-top:5px; border-radius:4px; font-size:13px; display:flex; justify-content:space-between; border-left:3px solid var(--primary); cursor:pointer;" onclick="openMatchCenter('${m.id}')"><span>${m.teamA.name}</span> <span style="color:var(--gold); font-weight:bold;">${s}</span> <span>${m.teamB.name}</span></div>`;
                        });
                    return section;
                };

                if (meta.usesGroups) {
                    let foundGroup = false;
                    groups.forEach((g) => {
                        let gTeams = allTeams.filter((t) => t.tournamentId === tourney.id && t.group === g);
                        if (gTeams.length === 0) return;
                        foundGroup = true;
                        html += buildTableForTeams(gTeams, (m) => gTeams.some((team) => team.id === m.teamA?.id) && gTeams.some((team) => team.id === m.teamB?.id), `Group ${g}`);
                    });
                    if (!foundGroup) html += `<p style="font-size:13px; color:#888;">No teams registered for groups yet.</p>`;
                } else {
                    const leagueTeams = allTeams.filter((t) => t.tournamentId === tourney.id);
                    html += buildTableForTeams(leagueTeams, (m) => leagueTeams.some((team) => team.id === m.teamA?.id) && leagueTeams.some((team) => team.id === m.teamB?.id));
                    if (!html) html = `<p style="font-size:13px; color:#888;">No teams registered yet.</p>`;
                }
            } else if (meta.usesBracket) {
                // Knockout Tree Rendering
                let size = tourney.bracketSize || 4;
                let rounds = Math.log2(size);
                html += `<div class="bracket-container">`;

                for (let r = 0; r < rounds; r++) {
                    let matchesInRound = size / Math.pow(2, r + 1);
                    let rName = matchesInRound === 1 ? 'Final' : (matchesInRound === 2 ? 'Semi-Finals' : (matchesInRound === 4 ? 'Quarter-Finals' : 'Round of ' + (matchesInRound * 2)));

                    html += `<div class="bracket-round">`;
                    for (let m = 0; m < matchesInRound; m++) {
                        let nodeId = `R${r}-M${m}`;
                        let match = officialMatches.find(x => x.bracketNode === nodeId);

                        if (match) {
                            let s = match.status === 'Pending' ? match.timeInfo.split(' ').pop() || 'TBD' : `${match.scoreA} - ${match.scoreB}`;
                            let pen = (match.status === 'FINISHED' && (match.penalties?.A > 0 || match.penalties?.B > 0)) ? ` (P: ${match.penalties.A}-${match.penalties.B})` : '';
                            html += `<div class="bracket-node" onclick="openMatchCenter('${match.id}')">
                                <div class="b-team"><span class="b-name">${match.teamA.name}</span><span class="b-score">${match.status === 'Pending' ? '-' : match.scoreA}</span></div>
                                <div class="b-team"><span class="b-name">${match.teamB.name}</span><span class="b-score">${match.status === 'Pending' ? '-' : match.scoreB}</span></div>
                                <div style="font-size:10px; color:var(--text-secondary); text-align:center; margin-top:4px;">${match.status === 'FINISHED' ? 'FT' + pen : (match.status === 'Pending' ? s : match.clock)}</div>
                            </div>`;
                        } else {
                            html += `<div class="bracket-node" style="border-style:dashed;" ${canManageTournament(tourney.id) ? `onclick="openBracketMatchModal('${tourney.id}', '${nodeId}')"` : ''}>
                                <div class="b-team"><span class="b-tbd">TBD</span><span class="b-score">-</span></div>
                                <div class="b-team"><span class="b-tbd">TBD</span><span class="b-score">-</span></div>
                                ${canManageTournament(tourney.id) ? `<div style="font-size:10px; color:var(--accent); text-align:center; margin-top:4px;">Set Matchup</div>` : ''}
                            </div>`;
                        }
                    }
                    html += `</div>`;
                }
                html += `</div>`;
            } else {
                html = `<p style='color:#888; font-size:13px;'>No standings or bracket view available for this tournament type.</p>`;
            }

            document.getElementById('tc-brackets-container').innerHTML = html || "<p style='color:#888; font-size:13px;'>No matches scheduled.</p>";
        }

        onAuthStateChanged(auth, async (user) => {
            if (user) {
                let userDoc = await getDoc(doc(db, "users", user.uid));
                if (userDoc.exists()) {
                    let ud = userDoc.data();
                    userRole = ud.role;
                    userTourneyId = ud.tournamentId || null;
                    currentUserEmail = ud.email || user.email;
                } else {
                    userRole = 'fan';
                    userTourneyId = null;
                    currentUserEmail = null;
                    showWarning("This account has no role profile. Add a users/" + user.uid + " document with role super_admin or organizer to grant admin access.");
                }
            } else {
                userRole = 'fan';
                userTourneyId = null;
            }

            isAdmin = (userRole === 'super_admin' || userRole === 'organizer');

            if (userRole === 'pending') {
                isAdmin = false;
                showWarning("Your organizer account is pending approval.");
                await signOut(auth);
                return;
            }

            if (userRole === 'broadcaster') {
                document.getElementById('admin-panel').style.display = 'flex';
                let btnT = document.getElementById('btn-create-tourney'); if (btnT) btnT.style.display = 'none';
                let btnH = document.getElementById('btn-pending-hosts'); if (btnH) btnH.style.display = 'none';
                let btnB = document.getElementById('btn-create-broadcaster'); if (btnB) btnB.style.display = 'none';
                let btnTeam = document.querySelector('button[onclick="openTeamModal()"]'); if (btnTeam) btnTeam.style.display = 'none';
                let btnMatch = document.querySelector('button[onclick="openMatchModal()"]'); if (btnMatch) btnMatch.style.display = 'none';
            } else {
                document.getElementById('admin-panel').style.display = isAdmin ? 'flex' : 'none';
            }

            if (isAdmin) {
                if (userRole === 'organizer') {
                    let btnT = document.getElementById('btn-create-tourney'); if (btnT) btnT.style.display = 'none';
                    let btnH = document.getElementById('btn-pending-hosts'); if (btnH) btnH.style.display = 'none';
                } else {
                    let btnT = document.getElementById('btn-create-tourney'); if (btnT) btnT.style.display = 'inline-block';
                    let btnH = document.getElementById('btn-pending-hosts'); if (btnH) btnH.style.display = 'inline-block';
                }
            }

            if (window.currentMatch) {
                document.getElementById('mc-admin-buttons').style.display = canManageMatch(window.currentMatch) ? 'flex' : 'none';
                updateMatchFollowButton();
            }
            renderAnnouncements();
            renderTeamsTab();
            if (activeTournamentId) {
                let t = allTournaments.find(x => x.id === activeTournamentId);
                if (t) buildTournamentBrackets(t);
            } // Re-draw so admin buttons appear
        });

        window.login = () => signInWithEmailAndPassword(auth, document.getElementById('adm-email').value, document.getElementById('adm-pass').value).then(() => { document.getElementById('login-modal').style.display = 'none'; showSuccess('Logged in.'); }).catch(e => showError(e.message));
        window.logoutAdmin = () => signOut(auth);

        window.submitHostRequest = async () => {
            let btn = document.getElementById('req-submit-btn');
            btn.innerText = 'Submitting...'; btn.disabled = true;
            let cred = null;
            try {
                let name = document.getElementById('req-name').value;
                let email = document.getElementById('req-email').value;
                let pass = document.getElementById('req-pass').value;
                let tname = document.getElementById('req-tourney').value;
                if (!name || !email || !pass || !tname) throw new Error('Fill all fields');

                cred = await createUserWithEmailAndPassword(auth, email, pass);
                await setDoc(doc(db, "users", cred.user.uid), {
                    uid: cred.user.uid, email, name, requestedTournament: tname, role: 'pending', timestamp: new Date()
                });
                await signOut(auth);
                document.getElementById('modal-request-host').style.display = 'none';
                showSuccess('Request submitted. Wait for main admin approval.');
            } catch (e) {
                if (cred?.user) {
                    try { await cred.user.delete(); } catch (_) { }
                }
                showError(e.message);
            }
            btn.innerText = 'Submit Request'; btn.disabled = false;
        }

        window.createBroadcaster = async () => {
            let btn = document.getElementById('bc-submit-btn');
            btn.innerText = 'Creating...'; btn.disabled = true;
            let cred = null;
            try {
                let name = document.getElementById('bc-name').value;
                let email = document.getElementById('bc-email').value;
                let pass = document.getElementById('bc-pass').value;
                if (!name || !email || !pass) throw new Error('Fill all fields');

                const { initializeApp } = await import("https://www.gstatic.com/firebasejs/10.11.0/firebase-app.js");
                const { getAuth, createUserWithEmailAndPassword, signOut } = await import("https://www.gstatic.com/firebasejs/10.11.0/firebase-auth.js");
                
                const secondaryApp = initializeApp({ apiKey: "AIzaSyDLkd78YO50EuQVLWa2xNhwmyalut5j620", authDomain: "scorepo-app-8492.firebaseapp.com", projectId: "scorepo-app-8492", storageBucket: "scorepo-app-8492.firebasestorage.app", messagingSenderId: "133183206450", appId: "1:133183206450:web:9649b71be02dc06086382b" }, "Secondary");
                const secondaryAuth = getAuth(secondaryApp);
                cred = await createUserWithEmailAndPassword(secondaryAuth, email, pass);
                await setDoc(doc(db, "users", cred.user.uid), {
                    uid: cred.user.uid, email, name, role: 'broadcaster', timestamp: new Date()
                });
                await signOut(secondaryAuth);
                
                document.getElementById('modal-broadcaster').style.display = 'none';
                showSuccess('Temp Broadcaster created successfully.');
            } catch (e) {
                showError(e.message);
            }
            btn.innerText = 'Create Temp User'; btn.disabled = false;
        }

        window.openAssignBroadcasterModal = () => {
            if (!window.currentMatch) return;
            document.getElementById('assign-bc-email').value = window.currentMatch.broadcasterEmail || '';
            document.getElementById('modal-assign-broadcaster').style.display = 'flex';
        };

        window.saveBroadcasterAssignment = async () => {
            if (!window.currentMatch || !canManageMatch(window.currentMatch)) return;
            const btn = document.getElementById('assign-bc-btn');
            btn.innerText = 'Assigning...'; btn.disabled = true;
            try {
                const email = document.getElementById('assign-bc-email').value.trim();
                await updateDoc(doc(db, "matches", window.currentMatch.id), {
                    broadcasterEmail: email
                });
                document.getElementById('modal-assign-broadcaster').style.display = 'none';
                showSuccess("Broadcaster assigned successfully.");
            } catch (e) {
                showError("Failed to assign: " + e.message);
            }
            btn.innerText = 'Assign'; btn.disabled = false;
        };

        window.openPendingHostsModal = async () => {
            if (userRole !== 'super_admin') return showWarning("Only the main admin can review organizer requests.");
            document.getElementById('modal-admin-requests').style.display = 'flex';
            document.getElementById('pending-hosts-list').innerHTML = "<p style='color:#888;'>Loading...</p>";
            let html = '';
            let q = query(collection(db, "users"), where("role", "==", "pending"));
            let snap = await getDocs(q);
            snap.forEach(d => {
                let u = d.data();
                html += `<div style="background:var(--bg-surface-2); padding:10px; border-radius:8px; margin-bottom:10px; text-align:left;">
                    <div style="font-weight:bold;">${u.name}</div>
                    <div style="font-size:12px; color:#888;">${u.email}</div>
                    <div style="font-size:13px; margin:5px 0;">Wants to host: <strong style="color:var(--primary);">${u.requestedTournament}</strong></div>
                    <button onclick="approveHost('${d.id}', '${u.requestedTournament}')" style="padding:8px; font-size:12px;">Approve & Create Tournament</button>
                    <button onclick="rejectHost('${d.id}')" class="del-btn" style="padding:8px; font-size:12px; margin-top:5px;">Reject</button>
                </div>`;
            });
            document.getElementById('pending-hosts-list').innerHTML = html || "<p style='color:#888;'>No pending requests.</p>";
        }

        window.approveHost = async (uid, tname) => {
            if (userRole !== 'super_admin') return showWarning("Only the main admin can approve organizer requests.");
            let tRef = null;
            try {
                await requestAdminPassword(`approve ${tname}`);
                const userRef = doc(db, "users", uid);
                const pendingSnap = await getDoc(userRef);
                if (!pendingSnap.exists()) throw new Error("This request no longer exists.");
                if (pendingSnap.data().role !== 'pending') throw new Error("This account is no longer pending approval.");
                const typeKey = 'group_stage';
                tRef = await addDoc(collection(db, "tournaments"), {
                    name: tname,
                    type: typeKey,
                    typeLabel: tournamentTypeMeta[typeKey].label,
                    bracketSize: 0,
                    playersPerTeam: 9,
                    createdAt: new Date(),
                    ownerId: uid,
                    settings: buildTournamentSettings(typeKey)
                });
                await updateDoc(userRef, { role: 'organizer', tournamentId: tRef.id, approvedAt: new Date() });
                showSuccess("Organizer approved and tournament created.");
                window.openPendingHostsModal();
            } catch (e) {
                if (tRef) {
                    try { await deleteDoc(doc(db, "tournaments", tRef.id)); } catch (_) { }
                }
                showError(e.message || "Approval failed.");
            }
        }
        window.rejectHost = async (uid) => {
            if (userRole !== 'super_admin') return showWarning("Only the main admin can reject organizer requests.");
            await deleteDoc(doc(db, "users", uid));
            window.openPendingHostsModal();
        }

        const getBase64 = (file) => new Promise((resolve) => { const r = new FileReader(); r.readAsDataURL(file); r.onload = () => resolve(r.result); });
        const compressImg = (file, maxW) => new Promise((res) => { const r = new FileReader(); r.readAsDataURL(file); r.onload = (e) => { const img = new Image(); img.src = e.target.result; img.onload = () => { const canvas = document.createElement('canvas'); const ctx = canvas.getContext('2d'); let w = img.width; let h = img.height; if (w > maxW) { h *= maxW / w; w = maxW; } canvas.width = w; canvas.height = h; ctx.drawImage(img, 0, 0, w, h); res(canvas.toDataURL('image/jpeg', 0.8)); } } });

        // Tourney
        window.createTournament = async () => {
            if (userRole !== 'super_admin') return showWarning("Only the main admin can create tournaments directly.");
            const name = document.getElementById('t-name').value.trim();
            if (!name) return showWarning("Tournament name is required.");
            let tType = normalizeTournamentType(document.getElementById('t-type').value);
            let size = ['knockout', 'playoffs'].includes(tType) ? parseInt(document.getElementById('t-size').value) : 0;
            const logoFile = document.getElementById('t-logo').files[0]; let tLogo = logoFile ? await compressImg(logoFile, 200) : null;
            let format = parseInt(document.getElementById('t-format').value) || 9;
            const duplicateTournament = allTournaments.find((t) => t.name.trim().toLowerCase() === name.toLowerCase());
            if (duplicateTournament) return showWarning("A tournament with that name already exists.");
            let data = {
                name,
                type: tType,
                typeLabel: tournamentTypeMeta[tType].label,
                bracketSize: size,
                playersPerTeam: format,
                createdAt: new Date(),
                ownerId: auth.currentUser ? auth.currentUser.uid : null,
                settings: buildTournamentSettings(tType)
            };
            if (tLogo) data.logo = tLogo;
            await addDoc(collection(db, "tournaments"), data);
            document.getElementById('modal-tourney').style.display = 'none';
            showSuccess("Tournament saved.");
        }
        window.deleteTournament = async () => {
            let tId = document.getElementById('t-del-sel').value; if (!tId || tId === 'Select to Delete...') return;
            if (userRole !== 'super_admin' && !ensureTournamentAccess(tId)) return;
            if (confirm("Delete this tournament and ALL its teams and matches?")) {
                const tournamentMatches = allMatches.filter((match) => match.tournamentId === tId);
                const tournamentTeams = allTeams.filter((team) => team.tournamentId === tId);
                for (const match of tournamentMatches) {
                    await deleteMatchArtifacts(match.id);
                    await deleteDoc(doc(db, "matches", match.id));
                }
                await Promise.all(tournamentTeams.map((team) => deleteDoc(doc(db, "teams", team.id))));
                await deleteDoc(doc(db, "tournaments", tId));
                document.getElementById('modal-tourney').style.display = 'none';
                showSuccess("Tournament and related data deleted.");
            }
        }

        // Roster
        const posOptions = `<option value="GK">GK</option><option value="CB">CB</option><option value="LB">LB</option><option value="RB">RB</option><option value="LWB">LWB</option><option value="RWB">RWB</option><option value="CDM">CDM</option><option value="CM">CM</option><option value="CAM">CAM</option><option value="LM">LM</option><option value="RM">RM</option><option value="LW">LW</option><option value="RW">RW</option><option value="CF">CF</option><option value="ST" selected>ST</option>`;
        window.addRosterRow = (name = '', pos = 'ST', isCap = false, imgData = null) => {
            const div = document.createElement('div'); div.className = 'roster-row'; div.dataset.img = imgData || '';
            let imgSrc = imgData || "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='%23fff'><path d='M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z'/></svg>";
            div.innerHTML = `<label style="width:40px; height:40px; cursor:pointer; flex-shrink:0;"><img class="r-img-prev" src="${imgSrc}" style="width:100%; height:100%; border-radius:50%; background:#333; object-fit:cover;"><input type="file" accept="image/*" class="r-img-input" style="display:none;" onchange="this.previousElementSibling.src=window.URL.createObjectURL(this.files[0])"></label><input type="text" placeholder="Name" class="r-name" value="${name}"><select class="r-pos" style="padding:10px;">${posOptions}</select><label style="display:flex; align-items:center; font-size:12px; color:#aaa; margin:0 5px;"><input type="checkbox" class="r-cap" ${isCap ? 'checked' : ''}> Capt</label><button type="button" onclick="this.parentElement.remove()" style="padding:10px; background:#e74c3c;">X</button>`;
            if (pos) div.querySelector('.r-pos').value = pos; document.getElementById('roster-builder').appendChild(div);
        }

        window.openTeamModal = (teamId = null) => {
            const sel = document.getElementById('team-t-id'); sel.innerHTML = '';
            allTournaments.forEach(t => {
                if (userRole === 'organizer' && t.id !== userTourneyId) return;
                sel.add(new Option(t.name, t.id));
            });
            document.getElementById('roster-builder').innerHTML = '';
            if (teamId) {
                editingTeamId = teamId; let t = allTeams.find(x => x.id === teamId);
                if (!t || !ensureTournamentAccess(t.tournamentId)) return;
                document.getElementById('team-modal-title').innerText = "Edit Squad"; document.getElementById('team-name').value = t.name; document.getElementById('team-t-id').value = t.tournamentId;
                let tourney = allTournaments.find(x => x.id === t.tournamentId); document.getElementById('team-group-container').style.display = getTournamentMeta(tourney)?.usesGroups ? 'block' : 'none'; if (t.group) document.getElementById('team-group').value = t.group;
                t.roster.forEach(p => window.addRosterRow(p.name, p.pos, p.isCap, p.image)); document.getElementById('team-save-btn').innerText = "Update Team"; document.getElementById('team-del-btn').style.display = 'block';
            } else {
                editingTeamId = null; document.getElementById('team-modal-title').innerText = "Register Squad"; document.getElementById('team-name').value = ''; document.getElementById('team-save-btn').innerText = "Register Team"; document.getElementById('team-del-btn').style.display = 'none';
                let ev = new Event('change'); sel.dispatchEvent(ev); // Trigger group check
                for (let i = 0; i < 5; i++) window.addRosterRow();
            }
            document.getElementById('modal-team').style.display = 'flex';
        }
        document.getElementById('team-t-id').addEventListener('change', (e) => { let t = allTournaments.find(x => x.id === e.target.value); document.getElementById('team-group-container').style.display = getTournamentMeta(t)?.usesGroups ? 'block' : 'none'; });
        window.closeTeamModal = () => { document.getElementById('modal-team').style.display = 'none'; editingTeamId = null; }

        window.saveTeam = async () => {
            const saveBtn = document.getElementById('team-save-btn');
            saveBtn.innerText = "Saving...";
            const file = document.getElementById('team-logo').files[0]; let logoBase64 = file ? await compressImg(file, 200) : null;
            try {
                const tournamentId = document.getElementById('team-t-id').value;
                if (!ensureTournamentAccess(tournamentId)) return;
                let promises = Array.from(document.querySelectorAll('.roster-row')).map(async row => {
                    let n = row.querySelector('.r-name').value.trim(); let p = row.querySelector('.r-pos').value; let c = row.querySelector('.r-cap').checked;
                    let fInput = row.querySelector('.r-img-input'); let imgData = row.dataset.img || null;
                    if (fInput.files.length > 0) imgData = await compressImg(fInput.files[0], 100);
                    if (n) return { name: n, pos: p, isCap: c, image: imgData }; return null;
                });
                const teamName = document.getElementById('team-name').value.trim();
                if (!teamName) return showWarning("Team name is required.");
                let roster = (await Promise.all(promises)).filter(p => p !== null);
                // Check for duplicate names within roster
                const names = roster.map(p => p.name.toLowerCase());
                const dupes = names.filter((n, i) => names.indexOf(n) !== i);
                if (dupes.length > 0) return showWarning(`Duplicate player names found: ${[...new Set(dupes)].join(', ')}. Each player must have a unique name.`);
                const duplicateTeam = allTeams.find((team) => team.tournamentId === tournamentId && team.id !== editingTeamId && team.name.trim().toLowerCase() === teamName.toLowerCase());
                if (duplicateTeam) return showWarning(`"${teamName}" already exists in this tournament.`);
                // Disallow cross-team duplicates
                const otherTeams = allTeams.filter(t => t.tournamentId === tournamentId && t.id !== editingTeamId);
                const crossDupes = [];
                roster.forEach(p => { otherTeams.forEach(t => { if (t.roster.some(r => r.name.toLowerCase() === p.name.toLowerCase())) crossDupes.push(`${p.name} (already in ${t.name})`); }); });
                if (crossDupes.length > 0) return showWarning(`Player names must be unique across the tournament.\n${[...new Set(crossDupes)].join('\n')}`);
                let data = { tournamentId: tournamentId, group: document.getElementById('team-group').value, name: teamName, roster: roster };
                if (logoBase64) data.logo = logoBase64;

                if (editingTeamId) { await updateDoc(doc(db, "teams", editingTeamId), data); showSuccess("Squad updated."); }
                else { if (!logoBase64) return showWarning("Please attach a logo for new teams."); await addDoc(collection(db, "teams"), data); showSuccess("Squad registered."); }
                closeTeamModal();
            } finally {
                saveBtn.innerText = editingTeamId ? "Update Team" : "Register Team";
            }
        }
        window.deleteTeam = async () => {
            if (!editingTeamId) return;
            const team = allTeams.find((item) => item.id === editingTeamId);
            if (!team || !ensureTournamentAccess(team.tournamentId)) return;
            if (confirm("Permanently delete this team?")) { await deleteDoc(doc(db, "teams", editingTeamId)); closeTeamModal(); }
        }

        // Matches
        window.openMatchModal = () => {
            if (!isAdmin) return showWarning("Admin access is required.");
            const sel = document.getElementById('m-tourney'); sel.innerHTML = '<option>Select Tournament...</option>';
            allTournaments.forEach(t => {
                if (userRole === 'organizer' && t.id !== userTourneyId) return;
                sel.add(new Option(t.name, t.id));
            });
            document.getElementById('modal-match').style.display = 'flex';
        }
        window.loadTeamsForMatch = (tId, selA_id, selB_id) => { const sA = document.getElementById(selA_id); const sB = document.getElementById(selB_id); sA.innerHTML = ''; sB.innerHTML = ''; allTeams.filter(t => t.tournamentId === tId).forEach(t => { sA.add(new Option(t.name, t.id)); sB.add(new Option(t.name, t.id)); }); }

        window.openBracketMatchModal = (tId, nodeId) => {
            if (!isAdmin || !ensureTournamentAccess(tId)) return;
            activeBracketNode = nodeId; activeBracketTourney = tId;
            let t = allTournaments.find(x => x.id === tId);
            document.getElementById('bm-title').innerText = `Set Matchup - ${t.name}`;
            window.loadTeamsForMatch(tId, 'bm-teamA', 'bm-teamB');
            document.getElementById('modal-bracket-match').style.display = 'flex';
        }
        window.openGroupMatchModal = (tId, group) => {
            if (!isAdmin || !ensureTournamentAccess(tId)) return; activeBracketTourney = tId; activeBracketNode = `Group-${group}`; let t = allTournaments.find(x => x.id === tId);
            document.getElementById('bm-title').innerText = `Schedule ${t.name} - Grp ${group}`;
            const sA = document.getElementById('bm-teamA'); const sB = document.getElementById('bm-teamB'); sA.innerHTML = ''; sB.innerHTML = '';
            allTeams.filter(t => t.tournamentId === tId && t.group === group).forEach(t => { sA.add(new Option(t.name, t.id)); sB.add(new Option(t.name, t.id)); });
            document.getElementById('modal-bracket-match').style.display = 'flex';
        }

        window.createMatch = async (isOfficial = false) => {
            try {
                let selA = isOfficial ? 'bm-teamA' : 'm-teamA'; let selB = isOfficial ? 'bm-teamB' : 'm-teamB';
                let valA = document.getElementById(selA).value; let valB = document.getElementById(selB).value;
                if (valA === "Home Team" || valB === "Away Team" || valA === valB) return showWarning("Please select two different, valid teams.");

                let selTourney = isOfficial ? activeBracketTourney : document.getElementById('m-tourney').value;
                if (!ensureTournamentAccess(selTourney)) return;

                let timeStr = 'TBD';
                let matchDate = '';

                if (!isOfficial) {
                    matchDate = document.getElementById('m-date').value || '';
                    let timeVal = document.getElementById('m-time').value.trim();
                    
                    let lat = 9.02497, lon = 38.74689;
                    if(selTourney) {
                        const t = allTournaments.find(x => x.id === selTourney);
                        if(t && t.locationLat && t.locationLon) {
                            lat = t.locationLat;
                            lon = t.locationLon;
                        }
                    }
                    
                    let autoWeather = await getAutoWeather(matchDate, timeVal, lat, lon);
                    if (autoWeather.severe && !confirm(`Weather warning (${autoWeather.summary}). Schedule this friendly anyway?`)) return;
                    timeStr = timeVal ? `${autoWeather.summary} ${timeVal}` : 'TBD';
                }

                let tA = allTeams.find(t => t.id === valA);
                let tB = allTeams.find(t => t.id === valB);
                let tourney = allTournaments.find(t => t.id === selTourney);

                if (!tA || !tB || !tourney) return showWarning("Select a valid tournament and teams.");

                document.getElementById('modal-match').style.display = 'none'; document.getElementById('modal-bracket-match').style.display = 'none';

                let cleanRosterA = (tA.roster || []).map(p => ({ name: p.name, pos: p.pos, isCap: p.isCap || false }));
                let cleanRosterB = (tB.roster || []).map(p => ({ name: p.name, pos: p.pos, isCap: p.isCap || false }));

                let ppt = tourney.playersPerTeam || 9;
                const tournamentMeta = getTournamentMeta(tourney);
                const settingsSnapshot = buildTournamentSettings(tourney.typeKey, tourney.settings);

                await addDoc(collection(db, "matches"), {
                    tournamentId: tourney.id, tournamentName: tourney.name, tournamentPhase: tourney.typeLabel, tournamentTypeKey: tournamentMeta.key, bracketSize: tourney.bracketSize || 4, playersPerTeam: ppt, isOfficial: isOfficial, bracketNode: isOfficial ? activeBracketNode : null,
                    matchLabel: isOfficial ? '' : (document.getElementById('m-label')?.value || ''),
                    teamA: { id: tA.id, name: tA.name, logo: tA.logo || "" }, teamB: { id: tB.id, name: tB.name, logo: tB.logo || "" },
                    timeInfo: timeStr, matchDate: matchDate, status: "Pending", rawSeconds: 0, scoreA: 0, scoreB: 0, penalties: { A: 0, B: 0 }, commentary: [], subsEvents: { A: [], B: [] },
                    stats: { A: { shots: 0, shotsOnTarget: 0, possession: 50, fouls: 0, corners: 0, yellows: [], reds: [], scorers: [] }, B: { shots: 0, shotsOnTarget: 0, possession: 50, fouls: 0, corners: 0, yellows: [], reds: [], scorers: [] } },
                    squadA: cleanRosterA, squadB: cleanRosterB,
                    lineupA: { starters: [], subs: [], formation: '', confirmed: false }, lineupB: { starters: [], subs: [], formation: '', confirmed: false },
                    ratings: {}, motm: null, liveUrl: null, settingsSnapshot, penaltyOrder: { A: [], B: [] }, timestamp: new Date()
                });
                showSuccess("Match scheduled.");
            } catch (e) {
                console.error("Match Creation Error:", e); showError("Failed to schedule match: " + e.message);
            }
        }

        window.createBracketMatch = () => window.createMatch(true);
        window.deleteCurrentMatch = async () => {
            if (!window.currentMatch || !ensureMatchAccess(window.currentMatch)) return;
            if (confirm("Permanently delete this match?")) {
                await deleteMatchArtifacts(window.currentMatch.id);
                await deleteDoc(doc(db, "matches", window.currentMatch.id));
                window.closeMatchCenter();
                showSuccess("Match deleted.");
            }
        }

        window.postNews = async () => {
            const file = document.getElementById('n-image').files[0]; let imgBase64 = file ? await compressImg(file, 600) : null;
            const vidFile = document.getElementById('n-video').files[0]; let vidBase64 = null;
            if (vidFile) { if (vidFile.size > 900000) return showWarning('Video too large. Use a clip under about 900KB or compress it.'); vidBase64 = await getBase64(vidFile); }
            await addDoc(collection(db, "announcements"), { title: document.getElementById('n-title').value, body: document.getElementById('n-body').value, image: imgBase64, video: vidBase64, date: new Date().toLocaleDateString(), dateISO: new Date().toISOString().split('T')[0], likes: 0, dislikes: 0, views: 0, commentCount: 0, createdAt: new Date() });
            document.getElementById('modal-news').style.display = 'none';
            showSuccess("Announcement posted.");
        }
        window.deleteNews = async (id) => { if (!isAdmin) return; if (confirm("Delete this post?")) { await deleteAnnouncementArtifacts(id); await deleteDoc(doc(db, "announcements", id)); showSuccess("Post deleted."); } }

        // LISTENERS
        const renderTournamentsList = () => {
            let html = '';
            allTournaments
                .filter((t) => !tournamentSearchQuery || `${t.name} ${t.typeLabel}`.toLowerCase().includes(tournamentSearchQuery))
                .forEach(t => {
                    html += `<div class="match-card" onclick="openTournamentHub('${t.id}')" style="display:flex; justify-content:space-between; align-items:center; cursor:pointer; padding:15px;">
                            <div>
                                <h4 style="margin:0; font-size:16px;">${t.name}</h4>
                                <div style="font-size:12px; color:var(--primary); margin-top:4px;">${t.typeLabel} • ${t.playersPerTeam || 9}v${t.playersPerTeam || 9}</div>
                            </div>
                            <div style="color:var(--text-secondary);"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:18px; height:18px;"><path d="M9 18l6-6-6-6"></path></svg></div>
                         </div>`;
                });
            document.getElementById('tournaments-list-container').innerHTML = html || "<p style='color:#888; font-size:13px;'>No tournaments available.</p>";
        };
        window.updateTournamentSearch = (value = '') => {
            tournamentSearchQuery = value.trim().toLowerCase();
            renderTournamentsList();
        };

        onSnapshot(query(collection(db, "tournaments")), snap => {
            allTournaments = snap.docs.map(d => normalizeTournamentRecord({ id: d.id, ...d.data() }));
            let dSel = document.getElementById('t-del-sel'); dSel.innerHTML = '<option>Select to Delete...</option>';
            allTournaments.forEach(t => {
                if (!canManageTournament(t.id) && userRole !== 'super_admin') return;
                dSel.add(new Option(t.name, t.id));
            });
            renderTournamentsList();
            if (activeTournamentId) {
                let t = allTournaments.find(x => x.id === activeTournamentId);
                if (t) buildTournamentBrackets(t);
            }
        });

        const renderTournamentTeams = (tId) => {
            if (!tId) return;
            let html = '';
            let tTeams = allTeams.filter(t => t.tournamentId === tId);
            tTeams.forEach(t => {
                html += `<div class="match-card" style="text-align:center; position:relative; padding:20px 14px;">
                            ${canManageTournament(t.tournamentId) ? `<button style="position:absolute; top:8px; right:8px; background:var(--bg-surface-2); color:var(--text-secondary); border:1px solid var(--border); border-radius:6px; padding:4px 10px; cursor:pointer; font-size:11px; font-weight:600;" onclick="openTeamModal('${t.id}')">Edit</button>` : ''}
                            <div onclick="viewTeamProfile('${t.id}')" style="cursor:pointer;">
                                <img src="${t.logo}" style="width:48px; height:48px; border-radius:50%; background:#fff; object-fit:contain; margin-bottom:8px;">
                                <div style="font-weight:600; font-size:14px;">${t.name}</div>
                            </div>
                         </div>`;
            });
            document.getElementById('tc-teams-container').innerHTML = html || "<p style='color:#888; font-size:13px; grid-column:1/-1;'>No teams registered.</p>";
        }

        onSnapshot(query(collection(db, "teams")), snap => {
            allTeams = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            if (activeTournamentId) renderTournamentTeams(activeTournamentId);
        });

        let newsCommentUnsub = null;
        let activeNewsId = null;
        let sessionViewedNews = new Set();

        window.registerNewsView = async (id) => {
            if (!id) return;
            if (sessionViewedNews.has(id) || localStorage.getItem(`viewed_news_${id}`)) return;

            // Mark as viewed synchronously BEFORE the network request
            // to prevent infinite render loops caused by Firebase snapshots
            sessionViewedNews.add(id);
            localStorage.setItem(`viewed_news_${id}`, 'true');

            try {
                await updateDoc(doc(db, "announcements", id), { views: increment(1) });
            } catch (e) {
                console.error("View tracking error:", e);
            }
        };

        const newsObserver = new IntersectionObserver((entries, observer) => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    const id = entry.target.dataset.newsId;
                    if (id) {
                        window.registerNewsView(id);
                        observer.unobserve(entry.target);
                    }
                }
            });
        }, { threshold: 0.5 });

        window.voteNews = async (id, type) => {
            if (localStorage.getItem(`voted_news_${id}`)) return showWarning("You already voted on this post.");
            try {
                const docRef = doc(db, "announcements", id);
                await updateDoc(docRef, { [type]: increment(1) });
                localStorage.setItem(`voted_news_${id}`, type);
            } catch (e) { console.error("Vote error:", e); }
        };

        window.openNewsComments = async (id) => {
            activeNewsId = id;
            document.getElementById('modal-comments').style.display = 'flex';
            if (newsCommentUnsub) newsCommentUnsub();
            newsCommentUnsub = onSnapshot(query(collection(db, `announcements/${id}/comments`), orderBy("timestamp", "asc")), snap => {
                let html = '';
                snap.forEach(d => {
                    let c = d.data();
                    let t = c.timestamp?.toDate ? c.timestamp.toDate() : new Date();
                    html += `<div style="background:var(--bg-surface-2); padding:10px; border-radius:8px;">
                                <div style="display:flex; justify-content:space-between; margin-bottom:4px;">
                                    <span style="font-weight:bold; font-size:13px;">${c.name || 'Fan'}</span>
                                    <span style="font-size:11px; color:#888;">${t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                                </div>
                                <div style="font-size:14px;">${c.text}</div>
                             </div>`;
                });
                document.getElementById('comments-list').innerHTML = html || "<p style='color:#888; text-align:center; font-size:13px;'>No comments yet. Be the first!</p>";
                let cl = document.getElementById('comments-list'); cl.scrollTop = cl.scrollHeight;
            });
        };

        window.closeNewsComments = () => {
            if (newsCommentUnsub) { newsCommentUnsub(); newsCommentUnsub = null; }
            activeNewsId = null;
            document.getElementById('modal-comments').style.display = 'none';
        };

        window.postNewsComment = async () => {
            let text = document.getElementById('comment-input').value.trim();
            if (!text || !activeNewsId) return;
            document.getElementById('comment-input').value = '';
            try {
                await addDoc(collection(db, `announcements/${activeNewsId}/comments`), { name: 'Fan', text: text, timestamp: new Date() });
                // Also update the commentCount on the announcement doc so it shows on the feed
                await updateDoc(doc(db, "announcements", activeNewsId), { commentCount: increment(1) });
                showSuccess("Comment posted.");
            } catch (e) { console.error("Comment error:", e); }
        };

        const sortAnnouncements = (items) => [...items].sort((a, b) => {
            const dateA = a.createdAt?.toDate ? a.createdAt.toDate() : new Date(`${a.dateISO || '1970-01-01'}T00:00:00`);
            const dateB = b.createdAt?.toDate ? b.createdAt.toDate() : new Date(`${b.dateISO || '1970-01-01'}T00:00:00`);
            const sameDay = (a.dateISO || '') === (b.dateISO || '');
            if ((a.pinned || false) !== (b.pinned || false)) return (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
            if (sameDay && (a.views || 0) !== (b.views || 0)) return (b.views || 0) - (a.views || 0);
            return dateB - dateA;
        });
        const renderAnnouncements = () => {
            let html = '';
            sortAnnouncements(allAnnouncements).forEach(({ id, ...n }) => {
                let likes = n.likes || 0; let dislikes = n.dislikes || 0; let cc = n.commentCount || 0; let views = n.views || 0;
                let userVote = localStorage.getItem(`voted_news_${id}`);
                let likeStyle = userVote === 'likes' ? 'color:var(--primary);' : 'color:var(--text-secondary);';
                let dislikeStyle = userVote === 'dislikes' ? 'color:var(--red);' : 'color:var(--text-secondary);';
                html += `<div class="news-item" data-news-id="${id}" style="background:var(--bg-surface); padding:16px; border-left:3px solid var(--accent); margin-bottom:12px; border-radius:10px; position:relative; border:1px solid var(--border);">
                            ${isAdmin ? `<button class="news-delete-btn" onclick="event.stopPropagation(); deleteNews('${id}')" title="Delete"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px; height:16px;"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg></button>` : ''}
                            <div style="font-size:11px; color:var(--accent); margin-bottom:4px; font-weight:600; text-transform:uppercase; letter-spacing:0.5px;">${n.date}</div>
                            <div onclick="openNewsComments('${id}')" style="cursor:pointer;">
                                <div style="font-weight:700; font-size:16px; margin-bottom:8px;">${n.title}</div>
                                ${n.image ? `<img src="${n.image}" style="width:100%; border-radius:8px; margin-bottom:10px; max-height:400px; object-fit:contain; background:#000;">` : ''}
                                ${n.video ? `<video controls playsinline onclick="event.stopPropagation()" style="width:100%; border-radius:8px; margin-bottom:10px; max-height:400px; background:#000;"><source src="${n.video}">Your browser does not support video.</video>` : ''}
                                <div style="color:var(--text-secondary); font-size:13px; line-height:1.5; white-space:pre-wrap;">${n.body}</div>
                            </div>
                            <div style="display:flex; gap:15px; margin-top:15px; border-top:1px solid #333; padding-top:10px; flex-wrap:wrap; align-items:center;">
                                <button onclick="event.stopPropagation(); voteNews('${id}', 'likes')" style="background:none; border:none; ${likeStyle} cursor:pointer; font-size:14px; display:flex; align-items:center; gap:5px;"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px; height:16px;"><path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"></path></svg> <span>${likes}</span></button>
                                <button onclick="event.stopPropagation(); voteNews('${id}', 'dislikes')" style="background:none; border:none; ${dislikeStyle} cursor:pointer; font-size:14px; display:flex; align-items:center; gap:5px;"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px; height:16px;"><path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm7-13h2a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-2"></path></svg> <span>${dislikes}</span></button>
                                <div style="font-size:12px; color:var(--text-secondary); display:flex; align-items:center; gap:5px;"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:15px; height:15px;"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"></path><circle cx="12" cy="12" r="3"></circle></svg> ${views}</div>
                                <button onclick="event.stopPropagation(); openNewsComments('${id}')" style="background:none; border:none; color:var(--text-secondary); cursor:pointer; font-size:14px; display:flex; align-items:center; gap:5px; margin-left:auto;"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px; height:16px;"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg> ${cc} Comments</button>
                            </div>
                         </div>`;
            });
            document.getElementById('home-container').innerHTML = html || "<p style='color:#888; font-size:13px;'>No announcements yet.</p>";
            document.querySelectorAll('#home-container .news-item').forEach(el => newsObserver.observe(el));
        };
        onSnapshot(query(collection(db, "announcements")), snap => {
            const nextAnnouncements = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            if (previousAnnouncementIds.size > 0 && localStorage.getItem('notif_news') !== 'false') {
                nextAnnouncements.forEach((item) => {
                    if (previousAnnouncementIds.has(item.id)) return;
                    const notifyKey = `news:${item.id}`;
                    if (seenNotificationKeys.has(notifyKey)) return;
                    showBrowserNotification(item.title || 'New announcement', item.body || 'A new update was posted on ScorePo.', `news-${item.id}`);
                    markNotified(notifyKey);
                });
            }
            allAnnouncements = nextAnnouncements;
            previousAnnouncementIds = new Set(nextAnnouncements.map((item) => item.id));
            renderAnnouncements();
        });

        const getDisplayMinute = (status, rawSeconds, match = null) => {
            const halfDuration = getMatchSettings(match).halfDuration || 45;
            const halfSeconds = halfDuration * 60;
            const secondHalfStart = halfSeconds;
            const fullTimeStart = halfSeconds * 2;
            const extraHalfSeconds = 15 * 60;
            if (status === 'Pending') return 'UPCOMING';
            if (['HT', 'FT', 'PEN', 'FINISHED'].includes(status)) return status;
            let min = Math.ceil(rawSeconds / 60) || 1;
            const firstHalfMins = Math.ceil(halfSeconds / 60);
            const fullTimeMins = Math.ceil(fullTimeStart / 60);
            const et1End = Math.ceil((fullTimeStart + extraHalfSeconds) / 60);
            const et2End = Math.ceil((fullTimeStart + (extraHalfSeconds * 2)) / 60);
            if (status === '1H' && min > firstHalfMins) return `${firstHalfMins}+${min - firstHalfMins}'`;
            if (status === '2H' && min > fullTimeMins) return `${fullTimeMins}+${min - fullTimeMins}'`;
            if (status === 'ET1' && min > et1End) return `${et1End}+${min - et1End}'`;
            if (status === 'ET2' && min > et2End) return `${et2End}+${min - et2End}'`;
            return min + "'";
        }

        const renderMatchCard = (m) => {
            let badge = m.isOfficial ? `<div style="position:absolute; top:5px; right:5px; background:var(--gold); color:#000; font-size:10px; padding:2px 5px; border-radius:3px; font-weight:bold;">OFFICIAL</div>` : `<div style="position:absolute; top:5px; right:5px; background:#3498db; color:#fff; font-size:10px; padding:2px 5px; border-radius:3px; font-weight:bold;">FRIENDLY</div>`;
            let s = m.status === 'Pending' ? m.timeInfo.split(' ').pop() || m.timeInfo : `${m.scoreA || 0} - ${m.scoreB || 0}`;
            let penTxt = m.status === 'PEN' || (m.status === 'FINISHED' && (m.penalties?.A > 0 || m.penalties?.B > 0)) ? `<span class="pen-score">(Pen: ${m.penalties.A} - ${m.penalties.B})</span>` : '';
            let rA = m.stats?.A?.reds?.length || 0; let rB = m.stats?.B?.reds?.length || 0;
            let rAHtml = Array(rA).fill(`<div class="red-card-icon"></div>`).join(''); let rBHtml = Array(rB).fill(`<div class="red-card-icon"></div>`).join('');
            let dateLabel = m.matchDate ? `<div style="font-size:11px; color:#888; text-align:center; margin-top:4px;">${m.matchDate}</div>` : '';
            let matchLabel = m.matchLabel ? `<div style="font-size:11px; color:var(--accent); text-align:center; margin-top:2px; font-weight:600;">${m.matchLabel}</div>` : '';
            let followButton = `<button class="match-card-subscribe ${isMatchFollowed(m.id) ? 'active' : ''}" onclick="event.stopPropagation(); toggleMatchSubscriptionFromCard('${m.id}')" title="${isMatchFollowed(m.id) ? 'Stop alerts' : 'Follow match alerts'}">${iconHtml(isMatchFollowed(m.id) ? 'bell' : 'bellOff')}</button>`;
            let liveIndicator = !['Pending', 'FINISHED'].includes(m.status) && m.status ? `<div style="display:inline-flex; align-items:center; gap:4px; background:#ef4444; color:#fff; font-size:10px; padding:2px 8px; border-radius:10px; font-weight:bold; animation:pulse 1.5s infinite;"><span style="width:6px; height:6px; border-radius:50%; background:#fff;"></span>LIVE</div>` : '';
            return `<div class="match-card" onclick="openMatchCenter('${m.id}')">
                        ${followButton}
                        ${badge}
                        <div class="match-card-header">${m.tournamentName} • ${m.tournamentPhase}</div>
                        ${matchLabel}
                        <div class="match-row">
                            <div class="team-info"><img src="${m.teamA?.logo}" class="team-logo">${m.teamA?.name} ${rAHtml}</div>
                            <div style="text-align:center;"><div class="score-box">${s}</div>${penTxt}${liveIndicator}</div>
                            <div class="team-info" style="flex-direction:row-reverse; text-align:right;"><img src="${m.teamB?.logo}" class="team-logo">${m.teamB?.name} ${rBHtml}</div>
                        </div>
                        <div style="text-align:center; margin-top:10px; font-size:14px; font-weight:bold; color:var(--primary);">${getDisplayMinute(m.status, m.rawSeconds, m)}</div>
                        ${dateLabel}
                     </div>`;
        };

        const getDateGroup = (dateStr) => {
            if (!dateStr) return 'No Date Set';
            const today = new Date(); today.setHours(0, 0, 0, 0);
            const tmrw = new Date(today); tmrw.setDate(tmrw.getDate() + 1);
            const yday = new Date(today); yday.setDate(yday.getDate() - 1);
            const d = new Date(dateStr + 'T00:00:00'); d.setHours(0, 0, 0, 0);
            
            if (d.getTime() === today.getTime()) return 'Today';
            if (d.getTime() === tmrw.getTime()) return 'Tomorrow';
            if (d.getTime() === yday.getTime()) return 'Yesterday';
            if (d < yday) return 'Past';
            return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
        };
        const sortMatches = (matches) => {
            const today = new Date(); today.setHours(0, 0, 0, 0);
            return [...matches].sort((a, b) => {
                let dA = a.matchDate ? new Date(a.matchDate + 'T00:00:00') : new Date(0);
                let dB = b.matchDate ? new Date(b.matchDate + 'T00:00:00') : new Date(0);
                let diffA = Math.abs(dA - today); let diffB = Math.abs(dB - today);
                let liveA = !['Pending', 'FINISHED'].includes(a.status) ? 0 : 1;
                let liveB = !['Pending', 'FINISHED'].includes(b.status) ? 0 : 1;
                if (liveA !== liveB) return liveA - liveB;
                if (diffA !== diffB) return diffA - diffB;
                let parsedA = parseTimeValue(a.timeInfo || '');
                let parsedB = parseTimeValue(b.timeInfo || '');
                let minA = parsedA ? parsedA.hours * 60 + parsedA.minutes : 9999;
                let minB = parsedB ? parsedB.hours * 60 + parsedB.minutes : 9999;
                return minA - minB;
            });
        };
        const renderMatchLists = () => {
            const today = new Date(); today.setHours(0, 0, 0, 0);
            const sortedMatches = sortMatches(allMatches);
            let groups = {};
            sortedMatches.forEach((match) => {
                let grp = getDateGroup(match.matchDate);
                if (!groups[grp]) groups[grp] = [];
                groups[grp].push(match);
            });
            const svgCal = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px; height:14px; vertical-align:-2px; margin-right:4px;"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>`;
            const svgPast = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px; height:14px; vertical-align:-2px; margin-right:4px;"><polyline points="11 17 6 12 11 7"></polyline><polyline points="18 17 13 12 18 7"></polyline></svg>`;
            const groupOrder = [svgCal + ' Today', svgCal + ' Tomorrow'];
            const allKeys = Object.keys(groups);
            const orderedKeys = [];
            groupOrder.forEach((key) => { if (allKeys.includes(key)) orderedKeys.push(key); });
            allKeys.filter((key) => !groupOrder.includes(key) && key !== svgPast + ' Past' && key !== 'No Date Set').sort().forEach((key) => orderedKeys.push(key));
            if (allKeys.includes('No Date Set')) orderedKeys.push('No Date Set');
            if (allKeys.includes(svgPast + ' Past')) orderedKeys.push(svgPast + ' Past');
            let html = '';
            orderedKeys.forEach((group) => {
                html += `<div class="date-group-header">${group}</div>`;
                groups[group].forEach((match) => html += renderMatchCard(match));
            });
            document.getElementById('matches-container').innerHTML = html || "<p style='color:#888; font-size:13px;'>No matches scheduled.</p>";
            const todayStr = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
            const todayMatches = allMatches.filter((match) => match.matchDate === todayStr || (!['Pending', 'FINISHED'].includes(match.status) && match.status));
            let todayHtml = '';
            // LIVE NOW section
            const liveStatuses = ['1H', 'HT', '2H', 'FT', 'ET1', 'ET HT', 'ET2', 'PEN'];
            const liveMatches = allMatches.filter(m => liveStatuses.includes(m.status));
            if (liveMatches.length > 0) {
                todayHtml += `<h3 style="border-bottom:1px solid #333; padding-bottom:10px; display:flex; align-items:center;"><span style="width:8px; height:8px; border-radius:50%; background:#ef4444; margin-right:8px; animation:pulse 1.5s infinite;"></span>Live Now</h3>`;
                sortMatches(liveMatches).forEach((match) => todayHtml += renderMatchCard(match));
            }
            if (todayMatches.length > 0) {
                todayHtml += `<h3 style="border-bottom:1px solid #333; padding-bottom:10px; display:flex; align-items:center;"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:18px; height:18px; margin-right:8px;"><circle cx="12" cy="12" r="10"></circle><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"></path><path d="M2 12h20"></path></svg> Today's Matches</h3>`;
                sortMatches(todayMatches).forEach((match) => todayHtml += renderMatchCard(match));
            }
            document.getElementById('today-matches-home').innerHTML = todayHtml;
            maybeOpenRequestedMatch();
        };
        const maybeOpenRequestedMatch = () => {
            if (!pendingNotificationMatchId) return;
            if (!allMatches.some((match) => match.id === pendingNotificationMatchId)) return;
            const targetMatchId = pendingNotificationMatchId;
            pendingNotificationMatchId = null;
            if (window.location.search) history.replaceState({}, '', window.location.pathname);
            window.openMatchCenter(targetMatchId);
        };
        onSnapshot(query(collection(db, "matches"), orderBy("timestamp", "desc")), snap => {
            const nextMatches = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            const nextState = new Map();
            nextMatches.forEach((match) => {
                const prev = previousMatchState.get(match.id);
                const currentState = {
                    goalsA: match.stats?.A?.scorers?.length || 0,
                    goalsB: match.stats?.B?.scorers?.length || 0,
                    redsA: match.stats?.A?.reds?.length || 0,
                    redsB: match.stats?.B?.reds?.length || 0
                };
                if (prev && isMatchFollowed(match.id) && localStorage.getItem('notif_goals') !== 'false') {
                    if (currentState.goalsA > prev.goalsA) {
                        (match.stats?.A?.scorers || []).slice(prev.goalsA).forEach((event) => {
                            const notifyKey = `goal:${match.id}:A:${event.name}:${event.minute}:${event.assist || 'none'}`;
                            if (seenNotificationKeys.has(notifyKey)) return;
                            showBrowserNotification(`${match.teamA?.name} scored`, `${event.name}${event.assist && event.assist !== 'None' ? `, assisted by ${event.assist}` : ''} against ${match.teamB?.name}.`, `goal-${match.id}`);
                            markNotified(notifyKey);
                        });
                    }
                    if (currentState.goalsB > prev.goalsB) {
                        (match.stats?.B?.scorers || []).slice(prev.goalsB).forEach((event) => {
                            const notifyKey = `goal:${match.id}:B:${event.name}:${event.minute}:${event.assist || 'none'}`;
                            if (seenNotificationKeys.has(notifyKey)) return;
                            showBrowserNotification(`${match.teamB?.name} scored`, `${event.name}${event.assist && event.assist !== 'None' ? `, assisted by ${event.assist}` : ''} against ${match.teamA?.name}.`, `goal-${match.id}`);
                            markNotified(notifyKey);
                        });
                    }
                    if (currentState.redsA > prev.redsA) {
                        (match.stats?.A?.reds || []).slice(prev.redsA).forEach((event) => {
                            const player = typeof event === 'string' ? event : event.name;
                            const minute = typeof event === 'string' ? '' : event.minute || '';
                            const notifyKey = `red:${match.id}:A:${player}:${minute}`;
                            if (seenNotificationKeys.has(notifyKey)) return;
                            showBrowserNotification(`Red card for ${match.teamA?.name}`, `${player} was sent off${minute ? ` at ${minute}'` : ''}.`, `red-${match.id}`);
                            markNotified(notifyKey);
                        });
                    }
                    if (currentState.redsB > prev.redsB) {
                        (match.stats?.B?.reds || []).slice(prev.redsB).forEach((event) => {
                            const player = typeof event === 'string' ? event : event.name;
                            const minute = typeof event === 'string' ? '' : event.minute || '';
                            const notifyKey = `red:${match.id}:B:${player}:${minute}`;
                            if (seenNotificationKeys.has(notifyKey)) return;
                            showBrowserNotification(`Red card for ${match.teamB?.name}`, `${player} was sent off${minute ? ` at ${minute}'` : ''}.`, `red-${match.id}`);
                            markNotified(notifyKey);
                        });
                    }
                }
                nextState.set(match.id, currentState);
            });
            previousMatchState = nextState;
            allMatches = nextMatches;
            if (activeTournamentId) {
                recalculateTournamentStats(activeTournamentId);
                let t = allTournaments.find(x => x.id === activeTournamentId);
                if (t) buildTournamentBrackets(t);
                renderTournamentMatches(activeTournamentId);
            }
            scheduleMatchReminders();
            renderMatchLists();
        });

        // TABS & PROFILES
        window.switchMainTab = (id) => {
            activeMainTab = id;
            localStorage.setItem('scorepo-active-tab', id);
            document.querySelectorAll('#main-content .view-section').forEach((section) => section.classList.remove('active'));
            document.querySelectorAll('.bottom-nav .nav-item').forEach((button) => button.classList.remove('active'));
            let target = document.getElementById(`tab-${id}`);
            if (target) target.classList.add('active');
            document.querySelectorAll('.bottom-nav .nav-item').forEach((button) => {
                if (button.getAttribute('onclick')?.includes(`'${id}'`)) button.classList.add('active');
            });
            window.scrollTo(0, 0);
        };

        window.switchTab = (id) => window.switchMainTab(id);

        window.switchMcTab = (id, el) => { activeMcTab = id; document.querySelectorAll('#match-center .mc-content .view-section').forEach(d => d.classList.remove('active')); document.querySelectorAll('#match-center .mc-tab').forEach(t => t.classList.remove('active')); document.getElementById(`mc-tab-${id}`).classList.add('active'); if (el) el.classList.add('active'); else { document.querySelectorAll('#mc-nav .mc-tab').forEach(t => { if (t.getAttribute('onclick')?.includes(`'${id}'`)) t.classList.add('active'); }); } }

        window.switchTcTab = (id, el) => {
            activeTcTab = id;
            document.querySelectorAll('#tournament-center .mc-content .view-section').forEach(d => d.classList.remove('active'));
            document.querySelectorAll('#tournament-center .mc-tab').forEach(t => t.classList.remove('active'));
            document.getElementById(`tc-tab-${id}`).classList.add('active');
            if (el) el.classList.add('active'); else { document.querySelectorAll('#tournament-center .mc-tab').forEach(t => { if (t.getAttribute('onclick')?.includes(`'${id}'`)) t.classList.add('active'); }); }
        }

        let currentTcMatchesTabId = null;

        window.renderTournamentMatches = (tId) => {
            if (!tId) return;
            let html = '';
            let tMatches = allMatches.filter(m => m.tournamentId === tId);

            // Group and sort
            const sortedMatches = sortMatches(tMatches);

            let groups = {};
            sortedMatches.forEach(m => {
                let grp = getDateGroup(m.matchDate);
                if (!groups[grp]) groups[grp] = [];
                groups[grp].push(m);
            });

            const allKeys = Object.keys(groups);
            if (allKeys.length === 0) {
                document.getElementById('tc-matches-container').innerHTML = "<p style='color:#888; font-size:13px;'>No matches scheduled for this tournament.</p>";
                return;
            }

            const todayGrp = getDateGroup(new Date().toISOString().split('T')[0]);
            let tmrwDate = new Date(); tmrwDate.setDate(tmrwDate.getDate() + 1);
            const tmrwGrp = getDateGroup(tmrwDate.toISOString().split('T')[0]);

            const orderedKeys = [];
            if (allKeys.includes(todayGrp)) orderedKeys.push(todayGrp);
            if (allKeys.includes(tmrwGrp)) orderedKeys.push(tmrwGrp);
            
            allKeys.filter(k => k !== todayGrp && k !== tmrwGrp && k !== 'Past' && k !== 'No Date Set').sort().forEach(k => orderedKeys.push(k));
            if (allKeys.includes('No Date Set')) orderedKeys.push('No Date Set');
            if (allKeys.includes('Past')) orderedKeys.push('Past');

            if (!currentTcMatchesTabId || !orderedKeys.includes(currentTcMatchesTabId)) {
                if (orderedKeys.includes(todayGrp)) {
                    currentTcMatchesTabId = todayGrp;
                } else if (orderedKeys.includes(tmrwGrp)) {
                    currentTcMatchesTabId = tmrwGrp;
                } else {
                    currentTcMatchesTabId = orderedKeys[0];
                }
            }

            // Create tabs header
            html += `<div class="matches-date-tabs">`;
            orderedKeys.forEach(grp => {
                const activeClass = grp === currentTcMatchesTabId ? 'active' : '';
                html += `<div class="match-date-tab ${activeClass}" onclick="window.switchTcMatchesTab('${grp.replace(/'/g, "\\'")}', '${tId}')">${grp}</div>`;
            });
            html += `</div>`;

            // Active tab matches
            html += `<div id="tc-matches-list">`;
            if (groups[currentTcMatchesTabId]) {
                groups[currentTcMatchesTabId].forEach(m => html += renderMatchCard(m));
            }
            html += `</div>`;

            document.getElementById('tc-matches-container').innerHTML = html;
        };

        window.switchTcMatchesTab = (grp, tId) => {
            currentTcMatchesTabId = grp;
            renderTournamentMatches(tId);
        };

        window.openTournamentHub = (id) => {
            activeTournamentId = id;
            let tourney = allTournaments.find(t => t.id === id);
            if (!tourney) return;
            const meta = getTournamentMeta(tourney);

            document.getElementById('tc-name').innerText = tourney.name;
            document.getElementById('tc-format').innerText = `${meta.label} • ${tourney.playersPerTeam || 9}v${tourney.playersPerTeam || 9}`;
            if (tourney.logo) {
                document.getElementById('tc-logo').src = tourney.logo;
                document.getElementById('tc-logo').style.display = 'inline-block';
            } else {
                document.getElementById('tc-logo').style.display = 'none';
            }

            // Render specific components
            buildTournamentBrackets(tourney);
            renderTournamentMatches(id);
            recalculateTournamentStats(id);
            renderTournamentTeams(id);

            // Default to first tab
            switchTcTab('home', document.querySelector('#tournament-center .mc-tab[onclick*="\'home\'"]'));

            document.getElementById('main-header').style.display = 'none';
            document.getElementById('bottom-nav').style.display = 'none';
            document.getElementById('main-content').style.display = 'none';
            document.getElementById('tournament-center').style.display = 'block';
        };

        window.closeTournamentHub = () => {
            activeTournamentId = null;
            document.getElementById('tournament-center').style.display = 'none';
            document.getElementById('main-header').style.display = 'flex';
            document.getElementById('bottom-nav').style.display = 'flex';
            document.getElementById('main-content').style.display = 'block';
        };
        window.toggleLineups = (side) => {
            document.getElementById('lineups-team-a').style.display = side === 'A' ? 'block' : 'none';
            document.getElementById('lineups-team-b').style.display = side === 'B' ? 'block' : 'none';
            document.getElementById('btn-show-a').style.background = side === 'A' ? 'var(--primary)' : '#333';
            document.getElementById('btn-show-a').style.color = side === 'A' ? '#000' : '#fff';
            document.getElementById('btn-show-b').style.background = side === 'B' ? 'var(--primary)' : '#333';
            document.getElementById('btn-show-b').style.color = side === 'B' ? '#000' : '#fff';
        }

        window.openPlayerProfile = (pName, teamName) => {
            let pStats = globalStats[pName] || { goals: 0, assists: 0, ga: 0, yellows: 0, reds: 0, motms: 0, ratingSum: 0, ratingVotes: 0 };
            if (window.currentMatch && document.getElementById('match-center').style.display === 'block') {
                const side = window.currentMatch.teamA?.name === teamName ? 'A' : (window.currentMatch.teamB?.name === teamName ? 'B' : null);
                if (side) {
                    const goals = window.currentMatch.stats?.[side]?.scorers?.filter((item) => item.name === pName).length || 0;
                    const assists = window.currentMatch.stats?.[side]?.scorers?.filter((item) => item.assist === pName).length || 0;
                    const yellows = window.currentMatch.stats?.[side]?.yellows?.filter((item) => (typeof item === 'string' ? item : item.name) === pName).length || 0;
                    const reds = window.currentMatch.stats?.[side]?.reds?.filter((item) => (typeof item === 'string' ? item : item.name) === pName).length || 0;
                    const rating = window.currentMatch.ratings?.[pName];
                    pStats = {
                        goals,
                        assists,
                        ga: goals + assists,
                        yellows,
                        reds,
                        motms: window.currentMatch.motm === pName ? 1 : 0,
                        ratingSum: rating?.sum || 0,
                        ratingVotes: rating?.votes || 0
                    };
                }
            }
            document.getElementById('pp-name').innerText = pName; document.getElementById('pp-team').innerText = teamName;
            document.getElementById('pp-ga').innerText = pStats.ga; document.getElementById('pp-goals').innerText = pStats.goals; document.getElementById('pp-assists').innerText = pStats.assists; document.getElementById('pp-yellows').innerText = pStats.yellows; document.getElementById('pp-reds').innerText = pStats.reds; document.getElementById('pp-motms').innerText = pStats.motms;
            let avg = pStats.ratingVotes > 0 ? (pStats.ratingSum / pStats.ratingVotes).toFixed(1) : '-';
            document.getElementById('pp-avg-rating').innerText = avg;
            document.getElementById('pp-rating-votes').innerText = `(${pStats.ratingVotes} votes)`;

            if (window.currentMatch && ['1H', 'HT', '2H', 'FT', 'ET1', 'ET HT', 'ET2', 'PEN', 'FINISHED'].includes(window.currentMatch.status)) {
                document.getElementById('pp-rating-block').style.display = 'block'; window.setStar(5);
            } else { document.getElementById('pp-rating-block').style.display = 'none'; }

            document.getElementById('player-profile-modal').style.display = 'flex';
        }

        window.setStar = (num) => { selectedStarScore = num; let spans = document.getElementById('star-box').getElementsByTagName('span'); for (let i = 0; i < 5; i++) { spans[i].className = i < num ? 'active' : ''; } }

        window.submitRating = async () => {
            let btn = document.getElementById('submit-rating-btn'); btn.innerText = "Submitting..."; btn.disabled = true;
            try {
                let scoreOutOf10 = selectedStarScore * 1.8; let pName = document.getElementById('pp-name').innerText;
                const docRef = doc(db, "matches", window.currentMatch.id);
                // Safe incrementation for ratings map
                await updateDoc(docRef, { [`ratings.${pName}.sum`]: increment(scoreOutOf10), [`ratings.${pName}.votes`]: increment(1) });
                document.getElementById('player-profile-modal').style.display = 'none'; showSuccess("Rating saved.");
            } catch (e) { console.error(e); showError("Error saving rating."); }
            btn.innerText = "Submit Fan Rating"; btn.disabled = false;
        }

        window.viewTeamProfile = (teamId) => {
            const t = allTeams.find(x => x.id === teamId); if (!t) return;
            document.getElementById('tp-logo').src = t.logo; document.getElementById('tp-name').innerText = t.name;
            // Compute top scorer, assister, rated for this team
            const teamPlayerNames = t.roster.map(p => p.name);
            let topScorer = { name: '-', val: 0 }, topAssister = { name: '-', val: 0 }, topRated = { name: '-', val: '-' };
            teamPlayerNames.forEach(n => {
                const s = globalStats[n];
                if (!s) return;
                if (s.goals > topScorer.val) { topScorer = { name: n, val: s.goals }; }
                if (s.assists > topAssister.val) { topAssister = { name: n, val: s.assists }; }
                const avg = s.ratingVotes > 0 ? (s.ratingSum / s.ratingVotes) : 0;
                if (avg > 0 && (topRated.val === '-' || avg > topRated.val)) { topRated = { name: n, val: avg }; }
            });
            const statCard = (icon, label, name, val) => `<div style="background:var(--bg-surface); border-radius:10px; padding:12px; text-align:center;"><div style="font-size:20px;">${icon}</div><div style="font-size:11px; color:var(--text-secondary); margin:4px 0;">${label}</div><div style="font-weight:700; font-size:14px; color:var(--primary);">${name}</div><div style="font-size:18px; font-weight:900;">${val}</div></div>`;
            document.getElementById('tp-top-stats').innerHTML =
                statCard('⚽', 'Top Scorer', topScorer.name, topScorer.val) +
                statCard('👟', 'Top Assister', topAssister.name, topAssister.val) +
                statCard('⭐', 'Top Rated', topRated.name, typeof topRated.val === 'number' ? topRated.val.toFixed(1) : '-');
            let html = '<ul style="list-style:none; padding:0; margin:0;">';
            t.roster.forEach(p => html += `<li style="padding:12px; border-bottom:1px solid var(--border); display:flex; align-items:center; cursor:pointer;" onclick="openPlayerProfile('${p.name}', '${t.name}')"><span style="color:var(--primary); font-weight:bold; width:40px;">${p.pos}</span><img src="${p.image || t.logo}" style="width:25px; height:25px; border-radius:50%; object-fit:cover; margin-right:10px; background:#fff;"><span style="font-weight:bold; font-size:16px;">${p.name}${p.isCap ? ' <span class="cap-icon">C</span>' : ''}</span></li>`);
            html += '</ul>'; document.getElementById('tp-roster').innerHTML = html; document.getElementById('team-profile').style.display = 'block';
        }

        const getPlayerIcons = (name, side, m) => {
            let icons = [];
            let goals = m.stats?.[side]?.scorers?.filter(s => s.name === name).length || 0;
            let assists = m.stats?.[side]?.scorers?.filter(s => s.assist === name).length || 0;
            let yellows = m.stats?.[side]?.yellows?.filter(s => (typeof s === 'string' ? s : s.name) === name).length || 0;
            let reds = m.stats?.[side]?.reds?.filter(s => (typeof s === 'string' ? s : s.name) === name).length || 0;
            let subIn = m.subsEvents?.[side]?.find(s => s.in === name);
            let subOut = m.subsEvents?.[side]?.find(s => s.out === name);

            for (let i = 0; i < goals; i++) icons.push(iconHtml('ball'));
            for (let i = 0; i < assists; i++) icons.push(iconHtml('boot'));
            for (let i = 0; i < yellows; i++) icons.push(iconHtml('yellow'));
            for (let i = 0; i < reds; i++) icons.push(iconHtml('red'));
            if (subIn) icons.push(`<span title="Subbed IN ${subIn.minute}'" style="display:inline-block; width:16px; height:16px;"><svg viewBox="0 0 24 24" fill="#22c55e"><circle cx="12" cy="12" r="10"/><path d="M12 7v10m-3-3l3 3 3-3" stroke="#fff" stroke-width="2" stroke-linecap="round"/></svg></span>`);
            if (subOut) icons.push(`<span title="Subbed OUT ${subOut.minute}'" style="display:inline-block; width:16px; height:16px;"><svg viewBox="0 0 24 24" fill="#ef4444"><circle cx="12" cy="12" r="10"/><path d="M12 17V7m-3 3l3-3 3 3" stroke="#fff" stroke-width="2" stroke-linecap="round"/></svg></span>`);
            return icons.length ? `<div class="pitch-icons">${icons.join('')}</div>` : '';
        }

        let mcListener = null; let chatListener = null;
        window.openMatchCenter = (matchId) => {
            openingContext = document.getElementById('tournament-center').style.display === 'block' ? 'tournament' : 'main';
            document.getElementById('main-header').style.display = 'none';
            document.getElementById('main-content').style.display = 'none';
            document.getElementById('bottom-nav').style.display = 'none';
            document.getElementById('tournament-center').style.display = 'none';
            document.getElementById('match-center').style.display = 'block';
            if (mcListener) mcListener();
            if (chatListener) chatListener();

            chatListener = onSnapshot(query(collection(db, `matches/${matchId}/chat`), orderBy('timestamp', 'asc')), snap => {
                let html = '';
                snap.docs.forEach(doc => {
                    let c = doc.data();
                    let timeStr = c.timestamp ? c.timestamp.toDate().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
                    html += `<div style="margin-bottom:8px; font-size:14px; line-height:1.4;"><span style="color:#aaa; font-size:11px;">${timeStr}</span> <strong style="color:var(--primary);">${c.name}:</strong> <span style="color:var(--text-primary);">${c.text}</span></div>`;
                });
                let box = document.getElementById('superchat-messages');
                if (html) { box.innerHTML = html; box.scrollTop = box.scrollHeight; }
            });

            mcListener = onSnapshot(doc(db, "matches", matchId), (docSnap) => {
                if (!docSnap.exists()) return;
                const m = docSnap.data(); m.id = docSnap.id; window.currentMatch = m;
                m.lineupA = normalizeLineup(m.lineupA);
                m.lineupB = normalizeLineup(m.lineupB);

                let rA = m.stats?.A?.reds?.length || 0; let rB = m.stats?.B?.reds?.length || 0;
                let rAHtml = Array(rA).fill(`<div class="red-card-icon"></div>`).join('');
                let rBHtml = Array(rB).fill(`<div class="red-card-icon"></div>`).join('');

                document.getElementById('mc-tourney-name').innerText = m.tournamentName + " • " + m.tournamentPhase;
                document.getElementById('mc-logo-a').src = m.teamA.logo; document.getElementById('mc-name-a').innerHTML = `${m.teamA.name} ${rAHtml}`;
                document.getElementById('mc-logo-b').src = m.teamB.logo; document.getElementById('mc-name-b').innerHTML = `${rBHtml} ${m.teamB.name}`;

                if (m.status === 'Pending') {
                    document.getElementById('mc-score-a').innerText = '-'; document.getElementById('mc-score-b').innerText = '-';
                    document.getElementById('mc-clock').innerText = "Fixture: " + m.timeInfo;
                    document.getElementById('mc-pens').style.display = 'none';
                    document.getElementById('mc-export-fixture').style.display = 'inline-block';
                } else {
                    document.getElementById('mc-score-a').innerText = m.scoreA || 0; document.getElementById('mc-score-b').innerText = m.scoreB || 0;
                    document.getElementById('mc-clock').innerText = getDisplayMinute(m.status, m.rawSeconds, m);
                    document.getElementById('mc-export-fixture').style.display = 'none';
                    if (m.status === 'PEN' || (m.status === 'FINISHED' && (m.penalties?.A > 0 || m.penalties?.B > 0))) { document.getElementById('mc-pens').innerText = `(Pen: ${m.penalties?.A || 0} - ${m.penalties?.B || 0})`; document.getElementById('mc-pens').style.display = 'block'; } else { document.getElementById('mc-pens').style.display = 'none'; }
                }
                document.getElementById('mc-admin-buttons').style.display = canManageMatch(m) ? 'flex' : 'none';
                updateMatchFollowButton();

                const buildStat = (lbl, vA, vB, pct) => { let tot = vA + vB || 1; return `<div class="stat-bar-container"><div class="stat-labels"><span>${vA}${pct ? '%' : ''}</span><span style="color:#aaa;">${lbl}</span><span>${vB}${pct ? '%' : ''}</span></div><div class="bar-bg"><div class="bar-fill-a" style="width:${(vA / tot) * 100}%"></div><div class="bar-fill-b" style="width:${(vB / tot) * 100}%"></div></div></div>`; }
                document.getElementById('mc-stats-container').innerHTML = buildStat("Possession", m.stats?.A?.possession || 50, m.stats?.B?.possession || 50, true) + buildStat("Shots", m.stats?.A?.shots || 0, m.stats?.B?.shots || 0, false) + buildStat("Shots on Target", m.stats?.A?.shotsOnTarget || 0, m.stats?.B?.shotsOnTarget || 0, false) + buildStat("Fouls", m.stats?.A?.fouls || 0, m.stats?.B?.fouls || 0, false) + buildStat("Yellow Cards", m.stats?.A?.yellows?.length || 0, m.stats?.B?.yellows?.length || 0, false) + buildStat("Red Cards", m.stats?.A?.reds?.length || 0, m.stats?.B?.reds?.length || 0, false) + buildStat("Corners", m.stats?.A?.corners || 0, m.stats?.B?.corners || 0, false);

                // PITCH LINEUPS
                const categorize = (roster) => {
                    let layout = { GK: [], DEF: [], MID: [], FWD: [] };
                    roster.forEach(p => {
                        let pos = (p.pos || '').toUpperCase();
                        if (['GK'].includes(pos)) layout.GK.push(p);
                        else if (['CB', 'LB', 'RB', 'DEF', 'LWB', 'RWB'].includes(pos)) layout.DEF.push(p);
                        else if (['ST', 'CF', 'LW', 'RW', 'FWD'].includes(pos)) layout.FWD.push(p);
                        else layout.MID.push(p);
                    });
                    return layout;
                }

                const buildPitch = (lObj, tName, logo, side, teamId) => {
                    if (!lObj?.confirmed || !Array.isArray(lObj.starters) || lObj.starters.length === 0) {
                        return `<div class="empty-lineup">Lineup not confirmed yet.</div>`;
                    }
                    let teamData = allTeams.find(t => t.id === teamId);
                    let layout = categorize(lObj.starters || []);
                    const getRow = (arr) => {
                        let rowHtml = `<div class="pitch-row">`;
                        arr.forEach(p => {
                            if (!p.name) return;
                            let r = m.ratings?.[p.name];
                            let baseAvg = r && r.votes > 0 ? (r.sum / r.votes) : 6.0;
                            let modifier = r?.modifier || 0;
                            let avgNum = Math.max(1.0, Math.min(10.0, baseAvg + modifier));
                            let avg = (r && (r.votes > 0 || modifier !== 0)) ? avgNum.toFixed(1) : '-';
                            let ratingBg = avg === '-' ? '#94a3b8' : (avgNum >= 7.0 ? '#10b981' : (avgNum >= 6.0 ? '#f59e0b' : '#ef4444'));
                            let pImg = teamData?.roster?.find(x => x.name === p.name)?.image || logo;
                            rowHtml += `<div class="pitch-player" onclick="openPlayerProfile('${p.name}', '${tName}')"><div class="pitch-rating" style="background:${ratingBg};">${avg}</div><img src="${pImg}" class="pitch-logo" style="${pImg !== logo ? 'object-fit:cover; padding:0; border:2px solid #fff;' : ''}"><div class="pitch-name">${p.name}${p.isCap ? ' <span class="cap-icon">C</span>' : ''}</div>${getPlayerIcons(p.name, side, m)}</div>`;
                        });
                        return rowHtml + `</div>`;
                    }
                    let formText = lObj.formation ? `<div style="text-align:center; color:var(--primary); font-weight:bold; margin-bottom:10px;">Formation: ${lObj.formation}</div>` : '';
                    let html = `${formText}<div class="pitch-container" id="pitch-export-${side}">${getRow(layout.FWD)}${getRow(layout.MID)}${getRow(layout.DEF)}${getRow(layout.GK)}</div>`;

                    html += `<h4 style="border-bottom:1px solid #333; padding-bottom:5px;">Bench</h4>`;
                    (lObj.subs || []).forEach(p => {
                        if (!p.name) return;
                        let r = m.ratings?.[p.name];
                        let baseAvg = r && r.votes > 0 ? (r.sum / r.votes) : 6.0;
                        let modifier = r?.modifier || 0;
                        let avg = (r && (r.votes > 0 || modifier !== 0)) ? Math.max(1.0, Math.min(10.0, baseAvg + modifier)).toFixed(1) : '-';
                        html += `<div class="player-row" onclick="openPlayerProfile('${p.name}', '${tName}')"><span style="font-weight:bold; font-size:14px;">${p.pos} <span style="color:#fff; margin-left:10px;">${p.name}${p.isCap ? ' <span class="cap-icon">C</span>' : ''}</span>${getPlayerIcons(p.name, side, m)}</span><span class="rating-badge">★ ${avg}</span></div>`;
                    });
                    return html;
                }

                document.getElementById('lineups-team-a').innerHTML = buildPitch(m.lineupA, m.teamA.name, m.teamA.logo, 'A', m.teamA.id);
                document.getElementById('lineups-team-b').innerHTML = buildPitch(m.lineupB, m.teamB.name, m.teamB.logo, 'B', m.teamB.id);

                // Match Timeline
                let timeline = [];
                const addEv = (arr, side, icon, fTxt) => { if (arr) arr.forEach(e => { let n = typeof e === 'string' ? e : e.name; let min = typeof e === 'string' ? '?' : (e.minute || '?'); timeline.push({ min: parseInt(min) || 999, rMin: min, text: fTxt(n, e.assist), icon, side }); }); };
                addEv(m.stats?.A?.scorers, 'A', iconHtml('ball'), (n, a) => `<strong>${n}</strong> (Goal)${a && a !== 'None' ? `<br><span style="font-size:12px; color:#aaa;">Assist: ${a}</span>` : ''}`);
                addEv(m.stats?.B?.scorers, 'B', iconHtml('ball'), (n, a) => `<strong>${n}</strong> (Goal)${a && a !== 'None' ? `<br><span style="font-size:12px; color:#aaa;">Assist: ${a}</span>` : ''}`);
                addEv(m.stats?.A?.yellows, 'A', iconHtml('yellow'), n => `<strong>${n}</strong> (Yellow)`); addEv(m.stats?.B?.yellows, 'B', iconHtml('yellow'), n => `<strong>${n}</strong> (Yellow)`);
                addEv(m.stats?.A?.reds, 'A', iconHtml('red'), n => `<strong>${n}</strong> (Red)`); addEv(m.stats?.B?.reds, 'B', iconHtml('red'), n => `<strong>${n}</strong> (Red)`);
                if (m.subsEvents?.A) m.subsEvents.A.forEach(e => timeline.push({ min: parseInt(e.minute) || 999, rMin: e.minute || '?', text: `<strong style="color:var(--green)">IN ${e.in}</strong> <br><strong style="color:var(--red)">OUT ${e.out}</strong>`, icon: `<span class="event-arrow" style="color:var(--primary);">IN</span>`, side: 'A' }));
                if (m.subsEvents?.B) m.subsEvents.B.forEach(e => timeline.push({ min: parseInt(e.minute) || 999, rMin: e.minute || '?', text: `<strong style="color:var(--green)">IN ${e.in}</strong> <br><strong style="color:var(--red)">OUT ${e.out}</strong>`, icon: `<span class="event-arrow" style="color:var(--primary);">IN</span>`, side: 'B' }));
                timeline.sort((a, b) => a.min - b.min);
                let tHTML = ''; timeline.forEach(t => { let align = t.side === 'B' ? 'text-align:right; flex-direction:row-reverse;' : ''; tHTML += `<div style="padding:10px; border-bottom:1px solid #333; display:flex; gap:10px; align-items:center; ${align}"><span>${t.icon}</span><span style="color:var(--primary); font-weight:bold; width:30px;">${t.rMin}'</span><span style="flex:1; font-size:14px;">${t.text}</span></div>`; });
                document.getElementById('mc-events-list').innerHTML = tHTML || "<p style='color:#888; font-style:italic;'>No events yet.</p>";

                if (m.commentary && m.commentary.length > 0) { let cHTML = '';[...m.commentary].reverse().forEach(c => cHTML += `<div class="comm-item"><strong style="color:var(--primary);">${c.minute}'</strong> - ${c.text}</div>`); document.getElementById('mc-commentary-list').innerHTML = cHTML; }
                else { document.getElementById('mc-commentary-list').innerHTML = "<p style='color:#666; font-style:italic;'>No updates yet.</p>"; }

                if (m.motm) { document.getElementById('mc-motm-banner').innerText = "Man of the Match: " + m.motm; document.getElementById('mc-motm-banner').style.display = 'block'; } else { document.getElementById('mc-motm-banner').style.display = 'none'; }

                // LIVE TAB - YouTube embed
                if (m.liveUrl) {
                    const videoId = extractYouTubeId(m.liveUrl);
                    if (videoId) {
                        document.getElementById('mc-live-empty').style.display = 'none';
                        document.getElementById('mc-live-player').style.display = 'block';
                        const iframe = document.getElementById('mc-live-iframe');
                        const newSrc = `https://www.youtube.com/embed/${videoId}?autoplay=1`;
                        if (iframe.src !== newSrc) iframe.src = newSrc;
                    } else {
                        document.getElementById('mc-live-empty').style.display = 'block';
                        document.getElementById('mc-live-player').style.display = 'none';
                    }
                } else {
                    document.getElementById('mc-live-empty').style.display = 'block';
                    document.getElementById('mc-live-player').style.display = 'none';
                }
                // Show live admin controls if admin
                document.getElementById('mc-live-admin').style.display = canManageMatch(m) ? 'block' : 'none';
                if (m.liveUrl) document.getElementById('mc-live-url').value = m.liveUrl;
                
                if (userRole === 'broadcaster') {
                    let btnAssign = document.getElementById('btn-assign-broadcaster'); if (btnAssign) btnAssign.style.display = 'none';
                    let btnDel = document.getElementById('btn-del-match'); if (btnDel) btnDel.style.display = 'none';
                }

                // Update team logos from latest allTeams data (fix stale logo bug)
                const freshA = allTeams.find(t => t.id === m.teamA?.id);
                const freshB = allTeams.find(t => t.id === m.teamB?.id);
                if (freshA && freshA.logo) { document.getElementById('mc-logo-a').src = freshA.logo; }
                if (freshB && freshB.logo) { document.getElementById('mc-logo-b').src = freshB.logo; }
            });
        }
        window.closeMatchCenter = () => {
            if (mcListener) mcListener();
            if (chatListener) chatListener();
            window.currentMatch = null;
            document.getElementById('match-center').style.display = 'none';
            if (openingContext === 'tournament' && activeTournamentId) {
                document.getElementById('tournament-center').style.display = 'block';
                return;
            }
            document.getElementById('main-header').style.display = 'flex';
            document.getElementById('bottom-nav').style.display = 'flex';
            document.getElementById('main-content').style.display = 'block';
        }

        window.sendSuperchat = async () => {
            let name = document.getElementById('chat-name').value || 'Fan';
            let msg = document.getElementById('chat-msg').value;
            if (!msg || !window.currentMatch) return;
            await addDoc(collection(db, `matches/${window.currentMatch.id}/chat`), { name: name, text: msg, timestamp: new Date() });
            document.getElementById('chat-msg').value = '';
        }

        window.launchBroadcast = () => {
            if (!window.currentMatch || !ensureMatchAccess(window.currentMatch)) return;
            window.location.href = `admin_tracker.html?id=${window.currentMatch.id}`;
        }

        window.exportFixtureImage = () => {
            let m = window.currentMatch;
            if (m) {
                window.location.href = `graphics.html?matchId=${m.id}&tournamentId=${m.tournamentId || ''}`;
            }
        }

        window.downloadLineupImage = () => {
            let side = document.getElementById('lineups-team-a').style.display !== 'none' ? 'A' : 'B';
            let tName = side === 'A' ? window.currentMatch.teamA.name : window.currentMatch.teamB.name;
            const pitch = document.getElementById(`pitch-export-${side}`);
            if (!pitch) return showWarning("Confirm this lineup before exporting the pitch image.");
            html2canvas(pitch, { scale: 2, useCORS: true, backgroundColor: '#0b6623' }).then(c => {
                const l = document.createElement('a');
                l.download = `${tName}_Lineup.png`;
                l.href = c.toDataURL();
                l.click();
            });
        }

        window.printBracket = () => {
            const tournamentCenter = document.getElementById('tournament-center');
            tournamentCenter.classList.add('print-active');
            setTimeout(() => {
                window.print();
                tournamentCenter.classList.remove('print-active');
            }, 200);
        }

        // --- YOUTUBE LIVE URL HELPER ---
        function extractYouTubeId(url) {
            if (!url) return null;
            const patterns = [
                /(?:youtube\.com\/watch\?v=)([\w-]{11})/,
                /(?:youtu\.be\/)([\w-]{11})/,
                /(?:youtube\.com\/embed\/)([\w-]{11})/,
                /(?:youtube\.com\/live\/)([\w-]{11})/
            ];
            for (const p of patterns) { const m = url.match(p); if (m) return m[1]; }
            return null;
        }
        window.saveLiveUrl = async () => {
            if (!window.currentMatch || !ensureMatchAccess(window.currentMatch)) return;
            const url = document.getElementById('mc-live-url').value.trim();
            await updateDoc(doc(db, "matches", window.currentMatch.id), { liveUrl: url || null });
            showSuccess(url ? 'Live stream URL saved.' : 'Live stream removed.');
        };

        // --- TOURNAMENT SETTINGS ---
        window.openTournamentSettings = () => {
            if (!activeTournamentId) return;
            const t = allTournaments.find(x => x.id === activeTournamentId);
            if (!t || !canManageTournament(activeTournamentId)) return showWarning('Admin access required.');
            const meta = getTournamentMeta(t);
            const s = buildTournamentSettings(t.typeKey, t.settings);
            document.getElementById('ts-tourney-name').innerText = t.name;
            document.getElementById('ts-type-hint').innerText = `${meta.label} settings`;
            document.getElementById('ts-halfDuration').value = s.halfDuration || 45;
            document.getElementById('ts-extraTime').value = String(s.extraTime !== false);
            document.getElementById('ts-penalties').value = String(s.penalties !== false);
            document.getElementById('ts-thirdPlace').value = String(s.thirdPlace === true);
            document.getElementById('ts-awayGoals').value = String(s.awayGoals === true);
            document.getElementById('ts-yellowAccum').value = s.yellowAccum || 0;
            document.getElementById('ts-ptsWin').value = s.ptsWin ?? 3;
            document.getElementById('ts-ptsDraw').value = s.ptsDraw ?? 1;
            document.getElementById('ts-maxSquad').value = s.maxSquad || 20;
            if(document.getElementById('ts-location')) document.getElementById('ts-location').value = s.location || '';
            document.getElementById('ts-extraTime-wrap').style.display = meta.supportsExtraTime ? 'block' : 'none';
            document.getElementById('ts-penalties-wrap').style.display = meta.supportsPenalties ? 'block' : 'none';
            document.getElementById('ts-thirdPlace-wrap').style.display = meta.supportsThirdPlace ? 'block' : 'none';
            document.getElementById('ts-awayGoals-wrap').style.display = meta.supportsAwayGoals ? 'block' : 'none';
            document.getElementById('ts-yellowAccum-wrap').style.display = meta.usesStandings ? 'block' : 'none';
            document.getElementById('ts-ptsWin-wrap').style.display = meta.supportsPoints ? 'block' : 'none';
            document.getElementById('ts-ptsDraw-wrap').style.display = meta.supportsPoints ? 'block' : 'none';
            document.getElementById('modal-tourney-settings').style.display = 'flex';
        };
        window.saveTournamentSettings = async () => {
            if (!activeTournamentId || !canManageTournament(activeTournamentId)) return;
            const tournament = allTournaments.find((item) => item.id === activeTournamentId);
            if (!tournament) return;
            const meta = getTournamentMeta(tournament);
            const settings = {
                halfDuration: parseInt(document.getElementById('ts-halfDuration').value) || 45,
                extraTime: meta.supportsExtraTime ? document.getElementById('ts-extraTime').value === 'true' : false,
                penalties: meta.supportsPenalties ? document.getElementById('ts-penalties').value === 'true' : false,
                thirdPlace: meta.supportsThirdPlace ? document.getElementById('ts-thirdPlace').value === 'true' : false,
                awayGoals: meta.supportsAwayGoals ? document.getElementById('ts-awayGoals').value === 'true' : false,
                yellowAccum: meta.usesStandings ? (parseInt(document.getElementById('ts-yellowAccum').value) || 0) : 0,
                ptsWin: meta.supportsPoints ? (parseInt(document.getElementById('ts-ptsWin').value) || 3) : 0,
                ptsDraw: meta.supportsPoints ? (parseInt(document.getElementById('ts-ptsDraw').value) || 1) : 0,
                maxSquad: parseInt(document.getElementById('ts-maxSquad').value) || 20,
                location: document.getElementById('ts-location') ? document.getElementById('ts-location').value.trim() : ''
            };
            await updateDoc(doc(db, "tournaments", activeTournamentId), { settings });
            document.getElementById('modal-tourney-settings').style.display = 'none';
            showSuccess('Tournament settings saved.');
        };

        // --- PHOTO CROPPER INTEGRATION ---
        let croppedFaces = [];
        let selectedCropFace = null;
        window.togglePhotoCropSection = () => {
            const section = document.getElementById('photo-crop-section');
            section.style.display = section.style.display === 'none' ? 'block' : 'none';
        };
        window.processTeamPhoto = async () => {
            const fileInput = document.getElementById('team-photo-upload');
            const statusEl = document.getElementById('photo-crop-status');
            if (!fileInput.files.length) return showWarning('Select a team photo first.');
            statusEl.innerText = 'Loading face detection model...';
            try {
                if (!faceapi.nets.tinyFaceDetector.isLoaded) {
                    await faceapi.nets.tinyFaceDetector.loadFromUri('https://cdn.jsdelivr.net/npm/@peterabyte/face-api.js-models@1.0.0/tiny_face_detector');
                }
                const img = document.getElementById('photo-crop-img');
                img.src = URL.createObjectURL(fileInput.files[0]);
                await new Promise(r => img.onload = r);
                document.getElementById('photo-crop-preview').style.display = 'block';
                statusEl.innerText = 'Detecting faces...';
                const detections = await faceapi.detectAllFaces(img, new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.3 }));
                statusEl.innerText = `Found ${detections.length} face(s). Click a face or draw a box to crop manually.`;
                croppedFaces = [];
                const gallery = document.getElementById('photo-crop-gallery');
                gallery.innerHTML = '';
                // Scale factor between displayed and natural size
                const sx = img.naturalWidth / img.clientWidth;
                const sy = img.naturalHeight / img.clientHeight;
                detections.forEach((det, i) => {
                    const box = det.box;
                    const pad = Math.round(Math.max(box.width, box.height) * 0.25);
                    const x = Math.max(0, Math.round(box.x / sx) - pad);
                    const y = Math.max(0, Math.round(box.y / sy) - pad);
                    const w = Math.min(img.clientWidth - x, Math.round(box.width / sx) + pad * 2);
                    const h = Math.min(img.clientHeight - y, Math.round(box.height / sy) + pad * 2);
                    cropAndAddToGallery(img, x, y, w, h, sx, sy, i);
                });
                // Allow manual crop via drag
                setupManualCrop(img, sx, sy);
            } catch (e) {
                console.error(e);
                statusEl.innerText = 'Face detection failed. You can manually draw crop boxes on the photo.';
                const img = document.getElementById('photo-crop-img');
                if (img.src) {
                    document.getElementById('photo-crop-preview').style.display = 'block';
                    const sx = img.naturalWidth / img.clientWidth;
                    const sy = img.naturalHeight / img.clientHeight;
                    setupManualCrop(img, sx, sy);
                }
            }
        };
        function cropAndAddToGallery(img, x, y, w, h, sx, sy, idx) {
            const canvas = document.createElement('canvas');
            const size = 120;
            canvas.width = size; canvas.height = size;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, x * sx, y * sy, w * sx, h * sy, 0, 0, size, size);
            const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
            croppedFaces.push(dataUrl);
            const gallery = document.getElementById('photo-crop-gallery');
            const wrapper = document.createElement('div');
            wrapper.style.cssText = 'cursor:pointer; border:2px solid transparent; border-radius:8px; overflow:hidden; transition:border-color 0.2s;';
            wrapper.innerHTML = `<img src="${dataUrl}" style="width:60px; height:60px; object-fit:cover; display:block;">`;
            wrapper.onclick = () => {
                selectedCropFace = dataUrl;
                gallery.querySelectorAll('div').forEach(d => d.style.borderColor = 'transparent');
                wrapper.style.borderColor = 'var(--accent)';
                // Show assign dropdown
                const assignDiv = document.getElementById('photo-crop-assign');
                assignDiv.style.display = 'block';
                const sel = document.getElementById('photo-assign-player');
                sel.innerHTML = '';
                document.querySelectorAll('.roster-row .r-name').forEach(input => {
                    if (input.value.trim()) sel.add(new Option(input.value.trim(), input.value.trim()));
                });
            };
            gallery.appendChild(wrapper);
        }
        function setupManualCrop(img, sx, sy) {
            const preview = document.getElementById('photo-crop-preview');
            const sel = document.getElementById('photo-crop-sel');
            let startX, startY, dragging = false;
            const getPos = (e) => {
                const rect = preview.getBoundingClientRect();
                const touch = e.touches ? e.touches[0] : e;
                return { x: touch.clientX - rect.left, y: touch.clientY - rect.top };
            };
            const onStart = (e) => {
                e.preventDefault();
                const pos = getPos(e);
                startX = pos.x; startY = pos.y;
                dragging = true;
                sel.style.display = 'block';
                sel.style.left = startX + 'px'; sel.style.top = startY + 'px';
                sel.style.width = '0'; sel.style.height = '0';
            };
            const onMove = (e) => {
                if (!dragging) return;
                const pos = getPos(e);
                const x = Math.min(startX, pos.x), y = Math.min(startY, pos.y);
                const w = Math.abs(pos.x - startX), h = Math.abs(pos.y - startY);
                sel.style.left = x + 'px'; sel.style.top = y + 'px';
                sel.style.width = w + 'px'; sel.style.height = h + 'px';
            };
            const onEnd = (e) => {
                if (!dragging) return;
                dragging = false;
                const x = parseInt(sel.style.left);
                const y = parseInt(sel.style.top);
                const w = parseInt(sel.style.width);
                const h = parseInt(sel.style.height);
                sel.style.display = 'none';
                if (w > 15 && h > 15) {
                    cropAndAddToGallery(img, x, y, w, h, sx, sy, croppedFaces.length);
                }
            };
            preview.onmousedown = onStart; preview.onmousemove = onMove; preview.onmouseup = onEnd;
            preview.ontouchstart = onStart; preview.ontouchmove = onMove; preview.ontouchend = onEnd;
        }
        window.assignCroppedFace = () => {
            if (!selectedCropFace) return showWarning('Select a cropped face first.');
            const playerName = document.getElementById('photo-assign-player').value;
            if (!playerName) return;
            // Find the roster row with this player name and set the image
            document.querySelectorAll('.roster-row').forEach(row => {
                if (row.querySelector('.r-name').value.trim() === playerName) {
                    row.dataset.img = selectedCropFace;
                    row.querySelector('.r-img-prev').src = selectedCropFace;
                }
            });
            document.getElementById('photo-crop-assign').style.display = 'none';
            selectedCropFace = null;
            showSuccess(`Face assigned to ${playerName}.`);
        };

        // --- PIN / UNPIN POSTS ---
        window.togglePinPost = async (postId) => {
            if (!isAdmin) return;
            const post = allAnnouncements?.find(a => a.id === postId);
            if (!post) return;
            await updateDoc(doc(db, "announcements", postId), { pinned: !post.pinned });
        };

        // --- PENALTY ORDER ---
        window.confirmPenOrder = () => {
            document.getElementById('modal-pen-order').style.display = 'none';
        };

        // --- PREDICTIVE BACK GESTURE ---
        let swipeStartX = 0;
        let swipeStartY = 0;
        let isSwipingBack = false;
        let activeSwipeElement = null;
        let previousViews = [];

        document.addEventListener('touchstart', (e) => {
            if (e.touches[0].clientX > 30) return; // Only trigger from left edge
            
            let mc = document.getElementById('match-center');
            let tc = document.getElementById('tournament-center');
            let tp = document.getElementById('team-profile');
            
            if (tp && tp.style.display === 'block') {
                activeSwipeElement = tp;
                previousViews = []; // No need to manually show underlying views for tp as it's an overlay
            } else if (mc && mc.style.display === 'block') {
                activeSwipeElement = mc;
                if (openingContext === 'tournament') {
                    previousViews = [document.getElementById('tournament-center')];
                } else {
                    previousViews = [document.getElementById('main-header'), document.getElementById('main-content'), document.getElementById('bottom-nav')];
                }
            } else if (tc && tc.style.display === 'block') {
                activeSwipeElement = tc;
                previousViews = [document.getElementById('main-header'), document.getElementById('main-content'), document.getElementById('bottom-nav')];
            } else {
                return;
            }
            
            swipeStartX = e.touches[0].clientX;
            swipeStartY = e.touches[0].clientY;
            isSwipingBack = true;
            
            activeSwipeElement.style.transition = 'none';
            activeSwipeElement.style.position = 'fixed';
            activeSwipeElement.style.top = '0';
            activeSwipeElement.style.left = '0';
            activeSwipeElement.style.width = '100%';
            activeSwipeElement.style.height = '100vh';
            activeSwipeElement.style.zIndex = '900';
            activeSwipeElement.style.boxShadow = '-5px 0 15px rgba(0,0,0,0.5)';
            
            previousViews.forEach(el => {
                if (el) {
                    el.style.display = (el.id === 'main-header' || el.id === 'bottom-nav') ? 'flex' : 'block';
                    el.style.transform = 'scale(0.9)'; // Initial preview scale
                    el.style.transition = 'none';
                }
            });
        }, {passive: true});

        document.addEventListener('touchmove', (e) => {
            if (!isSwipingBack || !activeSwipeElement) return;
            let currentX = e.touches[0].clientX;
            let currentY = e.touches[0].clientY;
            let deltaX = currentX - swipeStartX;
            let deltaY = Math.abs(currentY - swipeStartY);
            
            if (deltaY > 50 && deltaX < 50) {
                cancelSwipe();
                return;
            }
            
            if (deltaX > 0) {
                if (e.cancelable) e.preventDefault();
                let progress = deltaX / window.innerWidth;
                activeSwipeElement.style.transform = `translateX(${deltaX}px)`;
                
                previousViews.forEach(el => {
                    if (el && el.id !== 'main-header' && el.id !== 'bottom-nav') {
                        let scale = 0.9 + (progress * 0.1);
                        el.style.transform = `scale(${scale})`;
                    }
                });
            }
        }, {passive: false});

        document.addEventListener('touchend', (e) => {
            if (!isSwipingBack || !activeSwipeElement) return;
            let currentX = e.changedTouches[0].clientX;
            let deltaX = currentX - swipeStartX;
            let progress = deltaX / window.innerWidth;
            
            if (progress > 0.3) {
                activeSwipeElement.style.transition = 'transform 0.3s cubic-bezier(0.4, 0.0, 0.2, 1)';
                activeSwipeElement.style.transform = `translateX(100%)`;
                previousViews.forEach(el => {
                    if (el && el.id !== 'main-header' && el.id !== 'bottom-nav') {
                        el.style.transition = 'transform 0.3s cubic-bezier(0.4, 0.0, 0.2, 1)';
                        el.style.transform = `scale(1)`;
                    }
                });
                
                setTimeout(() => {
                    if (activeSwipeElement.id === 'team-profile') {
                        activeSwipeElement.style.display = 'none';
                    } else if (activeSwipeElement.id === 'match-center') {
                        window.closeMatchCenter();
                    } else if (activeSwipeElement.id === 'tournament-center') {
                        window.closeTournamentHub();
                    }
                    cleanupSwipe();
                }, 300);
            } else {
                cancelSwipe();
            }
        });
        
        function cancelSwipe() {
            if (!activeSwipeElement) return;
            activeSwipeElement.style.transition = 'transform 0.3s cubic-bezier(0.4, 0.0, 0.2, 1)';
            activeSwipeElement.style.transform = `translateX(0)`;
            previousViews.forEach(el => {
                if (el && el.id !== 'main-header' && el.id !== 'bottom-nav') {
                    el.style.transition = 'transform 0.3s cubic-bezier(0.4, 0.0, 0.2, 1)';
                    el.style.transform = `scale(0.9)`;
                }
            });
            setTimeout(() => {
                previousViews.forEach(el => {
                    if (el) {
                        el.style.transform = '';
                        el.style.transition = '';
                        if (activeSwipeElement && (activeSwipeElement.id === 'match-center' || activeSwipeElement.id === 'tournament-center')) {
                            el.style.display = 'none';
                        }
                    }
                });
                if (activeSwipeElement) {
                    activeSwipeElement.style.transform = '';
                    activeSwipeElement.style.transition = '';
                    activeSwipeElement.style.position = (activeSwipeElement.id === 'team-profile' || activeSwipeElement.id === 'tournament-center') ? 'absolute' : '';
                    activeSwipeElement.style.zIndex = (activeSwipeElement.id === 'team-profile') ? '300' : ((activeSwipeElement.id === 'tournament-center') ? '200' : '');
                    activeSwipeElement.style.boxShadow = '';
                }
                isSwipingBack = false;
                activeSwipeElement = null;
                previousViews = [];
            }, 300);
        }
        
        function cleanupSwipe() {
            if (!activeSwipeElement) return;
            activeSwipeElement.style.transform = '';
            activeSwipeElement.style.transition = '';
            activeSwipeElement.style.position = (activeSwipeElement.id === 'team-profile' || activeSwipeElement.id === 'tournament-center') ? 'absolute' : '';
            activeSwipeElement.style.zIndex = (activeSwipeElement.id === 'team-profile') ? '300' : ((activeSwipeElement.id === 'tournament-center') ? '200' : '');
            activeSwipeElement.style.boxShadow = '';
            
            previousViews.forEach(el => {
                if (el) {
                    el.style.transform = '';
                    el.style.transition = '';
                }
            });
            
            isSwipingBack = false;
            activeSwipeElement = null;
            previousViews = [];
        }
    