// Presentation of a completed response, not a model/network streaming transport.
// One bounded timer, Unicode-safe chunks, and immediate completion on interruption.
(() => {
    'use strict';
    window.createReplyReveal = ({ onUpdate, onFinish, schedule = setTimeout, cancel = clearTimeout, now = Date.now }) => {
        let active = null, timer = null, revision = 0;
        const segments = text => typeof Intl.Segmenter === 'function'
            ? [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].map(part => part.segment) : Array.from(text);
        function finish() {
            ++revision; cancel(timer); timer = null;
            const previous = active; active = null;
            if (previous) { onUpdate(previous.id, previous.text, true); onFinish(previous.id, previous.text); }
        }
        function start(id, text, animate = true) {
            finish();
            if (!animate || !text) { onUpdate(id, text, true); onFinish(id, text); return; }
            const units = segments(text), duration = Math.min(2400, Math.max(450, units.length * 14));
            active = { id, text }; const token = revision, began = now();
            function tick() {
                if (token !== revision || !active) return;
                const count = Math.min(units.length, Math.max(1, Math.floor(units.length * (now() - began) / duration)));
                onUpdate(id, units.slice(0, count).join(''), false);
                if (count >= units.length) finish();
                else timer = schedule(tick, 32);
            }
            tick();
        }
        function dispose() { ++revision; cancel(timer); timer = null; active = null; }
        return { start, finish, dispose, isActive: id => active?.id === id };
    };
})();
