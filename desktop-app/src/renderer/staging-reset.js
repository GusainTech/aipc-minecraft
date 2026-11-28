// Staging's account reset (owner request 2026-11-18): Reset to a new player, the last row of the account window, asks once
// and then puts the signed-in account back to a new one (Aro's memory, the app chat and what the player chose about Aro go;
// the sign-in stays), and the app starts its first run again (renderer.js, companion-account-reset). Only the Aro Staging
// install's preload offers resetAccount; without it this file adds nothing and the templates in index.html stay inert.
(() => {
    'use strict';
    const el = id => document.getElementById(id), api = window.companion;
    if (typeof api?.resetAccount !== 'function') return;
    el('account-panel').append(el('account-reset-template').content.firstElementChild.cloneNode(true));
    document.body.append(el('reset-confirm-template').content.firstElementChild.cloneNode(true));
    const ask = el('reset-confirm'), go = el('reset-confirm-go'), cancel = el('reset-confirm-cancel'), problem = el('reset-confirm-error');
    let busy = false;
    function setBusy(value) { busy = value; go.disabled = cancel.disabled = value; }
    function say(message) { problem.textContent = message; problem.hidden = !message; }
    el('account-reset').addEventListener('click', () => {
        say(''); setBusy(false);
        ask.showModal(); cancel.focus();
    });
    cancel.addEventListener('click', () => { if (!busy) ask.close(); });
    ask.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
    go.addEventListener('click', async () => {
        if (busy) return;
        setBusy(true); say('');
        let result = null;
        try { result = await api.resetAccount(); } catch { result = null; }
        setBusy(false);
        if (!result?.ok) { say(result?.error || 'Couldn’t reset the account. Try again.'); return; }
        ask.close();
        window.dispatchEvent(new CustomEvent('companion-account-reset'));
    });
    // account-ui.js shows it for a signed-in account (or, without account services, always) and disables it while Aro plays.
    window.CompanionAccount?.redraw?.();
})();
