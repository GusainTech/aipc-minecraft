// Reminders that Aro is an AI (owner decision 2026-10-21: Tolan's level of safety; CA SB 243 and
// NY GBL §1702). The first time the player chats or plays in this run, the chat notes that Aro is
// an AI. After that the note comes back for every 3 hours of continued use; players aged 16 or 17
// also get a suggestion to take a break (owner 2026-11-02: every 3 hours, not every hour, the
// SB 243 minimum). Use is time in a game, or within
// 10 minutes of a chat message; 30 minutes without either counts as a break and starts over.
// renderer.js shows each reminder as a line in the chat. Nothing is stored: a new run starts over.
(() => {
    'use strict';
    const MINUTE = 60000, HOUR = 60 * MINUTE, IDLE = 10 * MINUTE, BREAK = 30 * MINUTE;
    window.createSafetyReminders = ({ onReminder, now = Date.now, every = (fn, ms) => setInterval(fn, ms), stop = (id) => clearInterval(id) }) => {
        let started = false, used = 0, last = null, lastChat = -Infinity, idleSince = null, playing = false, minor = false;
        const timer = every(tick, MINUTE);
        const inUse = (time) => playing || time - lastChat < IDLE;
        function tick() {
            const time = now();
            if (!started || last === null) return;
            if (inUse(time)) { used += Math.max(0, time - last); idleSince = null; }
            else { idleSince ??= last; if (time - idleSince >= BREAK) used = 0; }
            last = time;
            if (used >= 3 * HOUR) { used = 0; onReminder(minor ? 'break' : 'ai'); }
        }
        function begin() {
            if (started) { tick(); return; }
            started = true; used = 0; last = now(); idleSince = null;
            onReminder('start');
        }
        return {
            chat() { tick(); lastChat = now(); begin(); },
            setPlaying(value) { const was = playing; tick(); playing = Boolean(value); if (playing && !was) begin(); },
            setMinor(value) { minor = Boolean(value); },
            tick,
            dispose() { stop(timer); }
        };
    };
})();
