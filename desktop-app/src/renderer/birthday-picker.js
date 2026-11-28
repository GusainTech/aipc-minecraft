// The first-run birthday question (owner request 2026-10-21, in place of typing an age): Month, Day
// and Year wheels that scroll like a phone's date picker, by mouse wheel, drag, click or keyboard.
// They start on today's date, so no answer is filled in for the player, and write the chosen date
// to #birthday-value as YYYY-MM-DD. renderer.js turns it into an age; the date never leaves this window.
(() => {
    'use strict';
    const root = document.getElementById('birthday-picker'), output = document.getElementById('birthday-value');
    if (!root || !output) return;
    const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    // Row height in px (styles.css .birthday-option), years offered back from this one, and the tilt per row.
    const ROW = 40, YEARS = 120, TILT = 20;
    // A mouse notch moves one row; smaller wheel deltas (touchpads) add up to a row.
    const NOTCH = 50;
    const frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (callback) => setTimeout(() => callback(Date.now()), 16);
    const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const daysIn = (year, month) => new Date(year, month, 0).getDate();
    const range = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => from + index);
    const today = new Date(), thisYear = today.getFullYear();
    const chosen = { month: today.getMonth() + 1, day: today.getDate(), year: thisYear };

    function write() {
        output.value = `${chosen.year}-${String(chosen.month).padStart(2, '0')}-${String(chosen.day).padStart(2, '0')}`;
        // renderer.js shows the guardian notice for 16 and 17 as the date changes.
        if (typeof Event === 'function') output.dispatchEvent?.(new Event('input'));
    }

    function createWheel(name, label, values, text, page) {
        const node = document.createElement('div');
        node.id = `birthday-${name}`; node.className = 'birthday-wheel'; node.tabIndex = 0;
        node.setAttribute('role', 'listbox'); node.setAttribute('aria-label', label);
        root.append(node);
        const wheel = { name, node, text, page, values: [], options: [], index: 0, pos: 0, target: 0, running: false, typed: '', typedAt: 0 };

        wheel.fill = (next, keep) => {
            wheel.values = next;
            wheel.options = next.map((value) => {
                const option = document.createElement('div');
                option.id = `birthday-${name}-${value}`; option.className = 'birthday-option';
                option.setAttribute('role', 'option'); option.textContent = text(value);
                return option;
            });
            node.replaceChildren(...wheel.options);
            const found = next.indexOf(keep);
            wheel.index = -1;
            wheel.pos = wheel.target = found >= 0 ? found : next.length - 1;
            select(wheel, wheel.target); paint(wheel);
        };
        wheel.fill(values, chosen[name]);

        node.addEventListener('wheel', (event) => {
            event.preventDefault();
            const delta = event.deltaMode === 1 ? event.deltaY * ROW : event.deltaY;
            if (Math.abs(delta) >= NOTCH) { wheel.spare = 0; go(wheel, wheel.target + Math.sign(delta)); return; }
            wheel.spare = (wheel.spare || 0) + delta;
            if (Math.abs(wheel.spare) >= ROW) { go(wheel, wheel.target + Math.sign(wheel.spare)); wheel.spare = 0; }
        }, { passive: false });

        // Drag moves the rows with the pointer; a release flings by the last speed, a tap picks the row under it.
        let drag = null;
        node.addEventListener('pointerdown', (event) => {
            if (event.button !== 0) return;
            node.setPointerCapture?.(event.pointerId);
            wheel.running = false;
            drag = { y: event.clientY, pos: wheel.pos, moved: false, samples: [{ y: event.clientY, t: event.timeStamp }] };
        });
        node.addEventListener('pointermove', (event) => {
            if (!drag) return;
            const dy = event.clientY - drag.y;
            if (Math.abs(dy) > 3) drag.moved = true;
            const last = wheel.values.length - 1, raw = drag.pos - dy / ROW;
            // Past either end the rows follow at a third of the pointer's speed.
            wheel.pos = raw < 0 ? raw / 3 : raw > last ? last + (raw - last) / 3 : raw;
            wheel.target = wheel.pos;
            drag.samples = [...drag.samples, { y: event.clientY, t: event.timeStamp }].filter(sample => event.timeStamp - sample.t <= 100);
            select(wheel, Math.round(wheel.pos)); paint(wheel);
        });
        const release = (event) => {
            if (!drag) return;
            const { moved, samples } = drag; drag = null;
            if (!moved) {
                const box = node.getBoundingClientRect?.();
                const offset = box ? Math.round((event.clientY - box.top - box.height / 2) / ROW) : 0;
                go(wheel, Math.round(wheel.pos) + offset);
                return;
            }
            const first = samples[0], elapsed = event.timeStamp - first.t;
            const speed = elapsed > 0 ? -(event.clientY - first.y) / ROW / elapsed : 0;
            go(wheel, Math.round(wheel.pos + speed * 160));
        };
        node.addEventListener('pointerup', release);
        node.addEventListener('pointercancel', (event) => { if (drag) { drag.moved = true; release(event); } });

        node.addEventListener('keydown', (event) => {
            const steps = { ArrowUp: -1, ArrowDown: 1, PageUp: -wheel.page, PageDown: wheel.page }[event.key];
            if (steps !== undefined) go(wheel, wheel.target + steps);
            else if (event.key === 'Home') go(wheel, 0);
            else if (event.key === 'End') go(wheel, wheel.values.length - 1);
            else if (/^[0-9a-z]$/i.test(event.key) && !event.ctrlKey && !event.altKey && !event.metaKey) jump(wheel, event.key, event.timeStamp);
            else return;
            event.preventDefault();
        });
        return wheel;
    }

    // Typing picks a row: digits match the start of a day, month number or year; a letter cycles months.
    function jump(wheel, key, now) {
        wheel.typed = now - wheel.typedAt < 1000 ? wheel.typed + key : key;
        wheel.typedAt = now;
        const typed = wheel.typed.toLowerCase();
        let found = -1;
        if (/^\d+$/.test(typed)) {
            const number = Number(typed);
            found = wheel.name === 'year' ? wheel.values.findIndex(value => String(value).startsWith(typed)) : wheel.values.indexOf(number);
            if (wheel.name === 'year' && typed.length === 4) found = wheel.values.indexOf(number);
        } else if (wheel.name === 'month') {
            const matches = wheel.values.map((value, index) => (MONTHS[value - 1].toLowerCase().startsWith(typed) ? index : -1)).filter(index => index >= 0);
            const after = typed.length === 1 ? matches.find(index => index > wheel.index) : undefined;
            found = after ?? matches[0] ?? -1;
            if (typed.length === 1 && after === undefined) wheel.typed = '';
        }
        if (found >= 0) go(wheel, found);
    }

    // Each row sits on a drum: offset by its distance from the middle, tilted and faded with it.
    function paint(wheel) {
        wheel.options.forEach((option, index) => {
            const distance = index - wheel.pos, far = Math.abs(distance);
            option.style.visibility = far > 3 ? 'hidden' : 'visible';
            if (far > 3) return;
            option.style.transform = `translateY(${(distance * ROW).toFixed(2)}px) rotateX(${(-distance * TILT).toFixed(2)}deg)`;
            option.style.opacity = String(Math.max(0, 1 - far * .3).toFixed(3));
        });
    }

    function select(wheel, index) {
        const next = Math.max(0, Math.min(wheel.values.length - 1, index));
        if (next === wheel.index) return;
        wheel.options[wheel.index]?.setAttribute('aria-selected', 'false');
        wheel.index = next;
        const option = wheel.options[next];
        option.setAttribute('aria-selected', 'true');
        wheel.node.setAttribute('aria-activedescendant', option.id);
        changed(wheel.name, wheel.values[next]);
    }

    function go(wheel, index) {
        wheel.target = Math.max(0, Math.min(wheel.values.length - 1, index));
        select(wheel, wheel.target);
        if (reduced()) { wheel.pos = wheel.target; wheel.running = false; paint(wheel); return; }
        if (wheel.running) return;
        wheel.running = true;
        const step = () => {
            if (!wheel.running) return;
            const gap = wheel.target - wheel.pos;
            wheel.pos = Math.abs(gap) < .004 ? wheel.target : wheel.pos + gap * .24;
            paint(wheel);
            if (wheel.pos === wheel.target) wheel.running = false;
            else frame(step);
        };
        frame(step);
    }

    let wheels = null;
    function changed(name, value) {
        chosen[name] = value;
        // The day list follows the month and year (February 29 only in a leap year).
        if (wheels && name !== 'day') {
            const days = daysIn(chosen.year, chosen.month);
            if (days !== wheels.day.values.length) {
                chosen.day = Math.min(chosen.day, days);
                wheels.day.fill(range(1, days), chosen.day);
            }
        }
        write();
    }

    const month = createWheel('month', 'Month', range(1, 12), value => MONTHS[value - 1], 3);
    const day = createWheel('day', 'Day', range(1, daysIn(chosen.year, chosen.month)), String, 7);
    const year = createWheel('year', 'Year', range(thisYear - YEARS, thisYear), String, 10);
    wheels = { month, day, year };
    write();
})();
