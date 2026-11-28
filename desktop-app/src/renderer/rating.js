// The play rating's own window (src/main/rating-window.js): how likely to recommend Aro (0-10, the NPS question; owner
// 2026-11-27), then Discord, then (once per account) the invite link.
// One idea per step. The main process holds the link and sends the events; this page only asks.
(() => {
    const api = window.aroRating;
    const card = document.querySelector('.card');
    const face = document.querySelector('.face');
    const question = document.querySelector('.question');
    const scale = document.querySelector('.scale');
    const scores = document.querySelector('.scores');
    const next = document.querySelector('[data-action="next"]');
    const later = document.querySelector('[data-action="later"]');
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let offer = { name: 'Aro', face: '', invite: false };
    // score: null until the player picks; 0 is an answer.
    let step = 'ask', score = null, busy = false, closing = false;
    // Closing the first step without a score counts once (rating-window.js: three end the window for the account).
    const dismiss = () => { if (step === 'ask' && score === null) void send('dismiss'); };
    // Focus moves with the steps only for a player on the keyboard: a mouse click gets no ring on the next button.
    let keyboard = false;
    document.addEventListener('pointerdown', () => { keyboard = false; }, true);

    const send = (action, value) => api?.action(action, value)?.catch(() => null) ?? Promise.resolve(null);
    // toAro: the player closed it here (Not now, ×, Escape, the copied link), so Aro's window takes the focus, not the
    // game. After Discord the browser keeps it.
    function close(toAro = true) {
        if (closing) return;
        closing = true;
        document.body.dataset.leaving = 'true';
        setTimeout(() => { void send('close', { toAro }); }, reducedMotion.matches ? 0 : 140);
    }

    // Each step swaps the words and the buttons; the window keeps its size.
    function show(name, { text, action = '', focus } = {}) {
        step = name;
        card.dataset.step = name;
        question.textContent = text;
        document.title = text;
        scale.hidden = name !== 'ask';
        next.hidden = !action;
        next.textContent = action;
        later.hidden = name === 'copied';
        if (!reducedMotion.matches) {
            card.classList.remove('swap');
            void card.offsetWidth;
            card.classList.add('swap');
        }
        if (keyboard) (focus ?? (action ? next : scores.querySelector('button')))?.focus({ preventScroll: true });
    }

    function ask() {
        show('ask', { text: 'How likely are you to recommend Aro to a friend?' });
    }

    function afterRating(toAro = true) {
        if (offer.invite) {
            show('invite', { text: 'Had fun? Refer a friend. They skip the line.', action: 'Copy link' });
            void send('invite-seen');
        } else close(toAro);
    }

    function rate(value) {
        if (closing || busy || step !== 'ask' || score !== null) return;
        score = value;
        paint(value);
        scale.dataset.rated = 'true';
        void send('score', value);
        // 0-6 are the NPS detractors: ask what could be better.
        const low = value <= 6;
        // The chosen number stays lit for a moment before the next question.
        setTimeout(() => {
            if (!closing && step === 'ask') show('discord', { text: low ? 'What could be better?' : 'Glad you had fun!',
                action: low ? 'Tell us on Discord' : 'Share it on Discord' });
        }, reducedMotion.matches ? 0 : 320);
    }

    // One number lit at a time: the one pointed at, then the one picked.
    function paint(value) {
        for (const button of scores.children) {
            const on = Number(button.dataset.score) === value;
            button.classList.toggle('on', on);
            button.setAttribute('aria-pressed', String(on && score !== null));
        }
    }

    for (let value = 0; value <= 10; value++) {
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'score'; button.dataset.score = String(value);
        button.setAttribute('aria-label', `${value} of 10`); button.setAttribute('aria-pressed', 'false');
        button.textContent = String(value);
        button.addEventListener('click', () => rate(value));
        button.addEventListener('pointerenter', () => { if (score === null) paint(value); });
        button.addEventListener('focus', () => { if (score === null && keyboard) paint(value); });
        scores.append(button);
    }
    scores.addEventListener('pointerleave', () => { if (score === null) paint(null); });
    scores.addEventListener('focusout', (event) => { if (score === null && !scores.contains(event.relatedTarget)) paint(null); });

    next.addEventListener('click', async () => {
        if (busy || closing) return;
        if (step === 'discord') {
            busy = true;
            await send('discord');
            busy = false;
            if (!closing && step === 'discord') afterRating(false);
        } else if (step === 'invite') {
            busy = true;
            const copied = await send('copy');
            busy = false;
            if (closing || step !== 'invite') return;
            if (!copied) { close(); return; }
            show('copied', { text: 'Link copied.' });
            setTimeout(() => close(), 1600);
        }
    });
    later.addEventListener('click', () => {
        if (busy || closing) return;
        dismiss();
        if (step === 'ask' || step === 'discord') afterRating();
        else close();
    });
    document.querySelector('[data-action="close"]').addEventListener('click', () => { dismiss(); close(); });

    document.addEventListener('keydown', (event) => {
        keyboard = true;
        if (event.key === 'Escape') { event.preventDefault(); dismiss(); close(); return; }
        if (step === 'ask' && /^[0-9]$/.test(event.key) && !event.ctrlKey && !event.altKey && !event.metaKey) {
            event.preventDefault();
            rate(Number(event.key));
            return;
        }
        if (step === 'ask' && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
            event.preventDefault();
            const buttons = [...scores.children];
            const at = buttons.indexOf(document.activeElement);
            const index = at < 0 ? 0 : at + (event.key === 'ArrowRight' ? 1 : -1);
            buttons[Math.max(0, Math.min(buttons.length - 1, index))].focus();
        }
    });

    api?.onState((value) => {
        if (!value || typeof value !== 'object') return;
        offer = { name: typeof value.name === 'string' && value.name ? value.name : 'Aro',
            face: typeof value.face === 'string' ? value.face : '', invite: value.invite === true };
        face.hidden = !offer.face;
        if (offer.face) face.src = offer.face;
        if (step === 'ask') ask();
    });
    ask();
    void send('ready');
})();
