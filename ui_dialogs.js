(function () {
    if (window.uiAlert && window.uiConfirm && window.uiPrompt) return;

    const STYLE_ID = 'scorepo-ui-dialog-style';
    const OVERLAY_ID = 'scorepo-ui-dialog';
    let dialogQueue = [];
    let isShowing = false;

    const ensureStyles = () => {
        if (document.getElementById(STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = `
            #${OVERLAY_ID} {
                position: fixed;
                inset: 0;
                z-index: 99999;
                background: rgba(0, 0, 0, 0.72);
                display: none;
                align-items: center;
                justify-content: center;
                padding: 16px;
                font-family: 'Inter', -apple-system, 'Segoe UI', Roboto, sans-serif;
            }
            #${OVERLAY_ID}.open {
                display: flex;
            }
            #${OVERLAY_ID} .uid-card {
                width: 100%;
                max-width: 420px;
                background: var(--bg-surface, var(--surface, #131922));
                color: var(--text-primary, var(--text-main, #f5f7f4));
                border: 1px solid var(--border, var(--border-subtle, #263242));
                border-radius: 14px;
                padding: 20px;
                box-shadow: 0 20px 50px rgba(0, 0, 0, 0.45);
                text-align: left;
            }
            #${OVERLAY_ID} .uid-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
                margin-bottom: 10px;
            }
            #${OVERLAY_ID} .uid-title {
                margin: 0;
                font-size: 16px;
                font-weight: 800;
                color: var(--text-primary, var(--text-main, #f5f7f4));
            }
            #${OVERLAY_ID} .uid-close {
                width: 30px;
                height: 30px;
                padding: 0;
                margin: 0;
                border-radius: 50%;
                background: var(--bg-surface-2, var(--surface-2, #1b2430));
                color: var(--text-primary, var(--text-main, #f5f7f4));
                border: 1px solid var(--border, var(--border-subtle, #263242));
                display: inline-flex;
                align-items: center;
                justify-content: center;
                cursor: pointer;
                flex-shrink: 0;
            }
            #${OVERLAY_ID} .uid-message {
                margin: 0 0 14px;
                font-size: 13.5px;
                line-height: 1.5;
                color: var(--text-secondary, var(--text-sub, #9aa7a1));
                white-space: pre-wrap;
                word-break: break-word;
            }
            #${OVERLAY_ID} .uid-input {
                width: 100%;
                box-sizing: border-box;
                padding: 11px 12px;
                margin-bottom: 14px;
                border-radius: 8px;
                border: 1px solid var(--border, var(--border-subtle, #263242));
                background: var(--bg-surface-2, var(--surface-2, #1b2430));
                color: var(--text-primary, var(--text-main, #f5f7f4));
                font-family: inherit;
                font-size: 14px;
            }
            #${OVERLAY_ID} .uid-input[readonly] {
                font-family: monospace;
                font-size: 12px;
            }
            #${OVERLAY_ID} .uid-actions {
                display: flex;
                justify-content: flex-end;
                gap: 8px;
                flex-wrap: wrap;
            }
            #${OVERLAY_ID} .uid-btn {
                width: auto;
                min-width: 84px;
                padding: 10px 16px;
                margin: 0;
                border-radius: 8px;
                font-family: inherit;
                font-size: 13px;
                font-weight: 700;
                cursor: pointer;
                border: 1px solid var(--border, var(--border-subtle, #263242));
            }
            #${OVERLAY_ID} .uid-btn-cancel {
                background: var(--bg-surface-2, var(--surface-2, #1b2430));
                color: var(--text-primary, var(--text-main, #f5f7f4));
            }
            #${OVERLAY_ID} .uid-btn-confirm {
                background: var(--accent, var(--primary, #5ee238));
                color: #061007;
                border-color: var(--accent, var(--primary, #5ee238));
            }
            [data-theme="light"] #${OVERLAY_ID} .uid-btn-confirm {
                color: #ffffff;
            }
            #${OVERLAY_ID} .uid-btn-confirm.danger {
                background: #dc2626;
                border-color: #dc2626;
                color: #ffffff;
            }
        `;
        document.head.appendChild(style);
    };

    const ensureOverlay = () => {
        ensureStyles();
        let overlay = document.getElementById(OVERLAY_ID);
        if (overlay) return overlay;
        overlay = document.createElement('div');
        overlay.id = OVERLAY_ID;
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.innerHTML = `
            <div class="uid-card">
                <div class="uid-header">
                    <h3 class="uid-title"></h3>
                    <button type="button" class="uid-close" aria-label="Close">
                        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                    </button>
                </div>
                <p class="uid-message"></p>
                <input class="uid-input" style="display:none;">
                <div class="uid-actions"></div>
            </div>
        `;
        document.body.appendChild(overlay);
        return overlay;
    };

    const showNextDialog = () => {
        if (isShowing || dialogQueue.length === 0) return;
        isShowing = true;
        const { kind, message, defaultValue, options, resolve } = dialogQueue.shift();

        const overlay = ensureOverlay();
        const titleEl = overlay.querySelector('.uid-title');
        const msgEl = overlay.querySelector('.uid-message');
        const inputEl = overlay.querySelector('.uid-input');
        const actionsEl = overlay.querySelector('.uid-actions');
        const closeBtn = overlay.querySelector('.uid-close');

        const opts = options || {};
        titleEl.textContent = opts.title || (kind === 'alert' ? 'Notice' : kind === 'confirm' ? 'Confirm Action' : 'Input Required');
        msgEl.textContent = String(message || '');

        if (kind === 'prompt') {
            inputEl.style.display = 'block';
            inputEl.type = opts.inputType || 'text';
            inputEl.placeholder = opts.placeholder || '';
            inputEl.readOnly = Boolean(opts.readOnly);
            inputEl.value = defaultValue !== undefined && defaultValue !== null ? String(defaultValue) : '';
        } else {
            inputEl.style.display = 'none';
            inputEl.value = '';
            inputEl.readOnly = false;
        }

        const finish = (value) => {
            overlay.classList.remove('open');
            overlay.removeEventListener('click', onBackdropClick);
            document.removeEventListener('keydown', onKeyDown);
            isShowing = false;
            resolve(value);
            if (dialogQueue.length > 0) setTimeout(showNextDialog, 10);
        };

        const cancelValue = () => (kind === 'confirm' ? false : kind === 'prompt' ? null : undefined);
        const submitValue = () => (kind === 'confirm' ? true : kind === 'prompt' ? inputEl.value : undefined);

        const onBackdropClick = (e) => {
            if (e.target === overlay) finish(cancelValue());
        };
        const onKeyDown = (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                finish(cancelValue());
            } else if (e.key === 'Enter') {
                if (kind === 'confirm' || kind === 'prompt' || kind === 'alert') {
                    e.preventDefault();
                    finish(submitValue());
                }
            }
        };

        actionsEl.innerHTML = '';

        if (kind === 'prompt' && opts.readOnly && navigator.clipboard) {
            const copyBtn = document.createElement('button');
            copyBtn.type = 'button';
            copyBtn.className = 'uid-btn uid-btn-cancel';
            copyBtn.textContent = 'Copy';
            copyBtn.onclick = () => {
                navigator.clipboard.writeText(inputEl.value).then(() => {
                    copyBtn.textContent = 'Copied';
                    setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1200);
                }).catch(() => { });
            };
            actionsEl.appendChild(copyBtn);
        }

        if (kind !== 'alert') {
            const cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.className = 'uid-btn uid-btn-cancel';
            cancelBtn.textContent = opts.cancelText || 'Cancel';
            cancelBtn.onclick = () => finish(cancelValue());
            actionsEl.appendChild(cancelBtn);
        }

        const confirmBtn = document.createElement('button');
        confirmBtn.type = 'button';
        confirmBtn.className = `uid-btn uid-btn-confirm${opts.danger ? ' danger' : ''}`;
        confirmBtn.textContent = opts.confirmText || (kind === 'alert' ? 'OK' : kind === 'confirm' ? 'Confirm' : 'Submit');
        confirmBtn.onclick = () => finish(submitValue());
        actionsEl.appendChild(confirmBtn);

        closeBtn.onclick = () => finish(cancelValue());
        overlay.addEventListener('click', onBackdropClick);
        document.addEventListener('keydown', onKeyDown);
        overlay.classList.add('open');

        requestAnimationFrame(() => {
            if (kind === 'prompt') {
                inputEl.focus();
                if (opts.readOnly) inputEl.select();
            } else {
                confirmBtn.focus();
            }
        });
    };

    const enqueue = (kind, message, defaultValue, options) => new Promise((resolve) => {
        dialogQueue.push({ kind, message, defaultValue, options, resolve });
        if (document.body) {
            showNextDialog();
        } else {
            document.addEventListener('DOMContentLoaded', showNextDialog, { once: true });
        }
    });

    window.uiAlert = (message, options = {}) => enqueue('alert', message, undefined, options);
    window.uiConfirm = (message, options = {}) => enqueue('confirm', message, undefined, options);
    window.uiPrompt = (message, defaultValue = '', options = {}) => enqueue('prompt', message, defaultValue, options);
})();
