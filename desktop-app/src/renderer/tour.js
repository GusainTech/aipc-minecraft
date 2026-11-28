// A spotlight tour (F-builds-tour): the window dims, one part of it stays lit, and Aro (the player's look, drawn by
// companion-avatar.js in #tour-face) explains it in a speech bubble beside it; Next moves the light to the next part.
// Steps are { target: () => Element | null, text, pose, enter? }; enter runs first (to switch the view the step
// shows), and a step whose target is missing or hidden is explained with no light. Esc or Skip ends it. Plain DOM, no storage: the
// caller decides when a tour was seen.
(() => {
    'use strict';
    const el = (id) => document.getElementById(id);
    const PAD = 8, GAP = 16;
    let tour = null;

    function visibleRect(node) {
        if (!node || !node.isConnected) return null;
        const rect = node.getBoundingClientRect();
        return rect.width && rect.height ? rect : null;
    }

    // Places the light around the target (or shrinks it to nothing in the middle) and the bubble beside it.
    function place() {
        if (!tour) return;
        const step = tour.steps[tour.index];
        const target = visibleRect(step.target?.());
        const hole = el('tour-hole'), bubble = el('tour-bubble');
        const vw = innerWidth, vh = innerHeight;
        if (target) {
            Object.assign(hole.style, { left: `${target.left - PAD}px`, top: `${target.top - PAD}px`, width: `${target.width + PAD * 2}px`, height: `${target.height + PAD * 2}px` });
            hole.dataset.empty = 'false';
        } else {
            Object.assign(hole.style, { left: `${vw / 2}px`, top: `${vh / 2}px`, width: '0px', height: '0px' });
            hole.dataset.empty = 'true';
        }
        const box = bubble.getBoundingClientRect();
        let left, top;
        if (!target) { left = (vw - box.width) / 2; top = (vh - box.height) / 2; }
        else if (target.right + PAD + GAP + box.width <= vw - 12) { left = target.right + PAD + GAP; top = target.top + target.height / 2 - box.height / 2; }
        else if (target.bottom + PAD + GAP + box.height <= vh - 12) { left = target.left + target.width / 2 - box.width / 2; top = target.bottom + PAD + GAP; }
        else { left = target.left + target.width / 2 - box.width / 2; top = target.top - PAD - GAP - box.height; }
        bubble.style.left = `${Math.max(12, Math.min(left, vw - box.width - 12))}px`;
        bubble.style.top = `${Math.max(12, Math.min(top, vh - box.height - 12))}px`;
    }

    function show() {
        const { steps, index } = tour;
        steps[index].enter?.();
        el('tour-text').textContent = steps[index].text;
        el('tour-count').textContent = `${index + 1}/${steps.length}`;
        el('tour-next').textContent = index === steps.length - 1 ? 'Got it' : 'Next';
        el('tour-skip').hidden = index === steps.length - 1;
        el('tour-bubble').dataset.step = String(index);
        el('tour-face').dataset.pose = steps[index].pose || 'happy';
        place();
        el('tour-next').focus({ preventScroll: true });
    }

    function end() {
        if (!tour) return;
        const done = tour.onEnd;
        tour = null;
        el('tour').hidden = true;
        removeEventListener('resize', place);
        done?.();
    }

    el('tour-next').addEventListener('click', () => {
        if (!tour) return;
        if (tour.index >= tour.steps.length - 1) end();
        else { tour.index++; show(); }
    });
    el('tour-skip').addEventListener('click', end);
    el('tour').addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); end(); } });

    window.AroTour = {
        // steps: [{ target, text, pose, enter }]; onEnd: called once when it closes (Skip, Esc or the end).
        start({ steps, onEnd } = {}) {
            if (tour || !steps?.length) return false;
            tour = { steps, index: 0, onEnd };
            el('tour').hidden = false;
            addEventListener('resize', place);
            show();
            return true;
        },
        end,
        running: () => Boolean(tour)
    };
})();
