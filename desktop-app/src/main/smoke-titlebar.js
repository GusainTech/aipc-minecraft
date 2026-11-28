// The window title strip in smoke (#208): no click target the player sees may sit where Windows
// drags the window or keeps its caption buttons (src/core/title-strip.js has the rule). Smoke and the
// opt-in app-service proof (scripts/app-service-driver.js) only.
import assert from 'node:assert/strict';
import { stripDrags, titleStripProblems } from '../core/title-strip.js';

const TARGETS = 'button, a[href], input:not([type=hidden]), select, textarea, summary, label, [role=button], [role=link], [role=switch], [role=tab], [role=radio], [role=checkbox], [contenteditable=""], [contenteditable=true]';

// Runs in the renderer after ending any running transition (a dialog still opening sits lower): the
// app-region boxes in Chromium's order, the strip, the caption buttons, the open dialogs, and for each
// click target up to nine points of its visible part inside the strip.
const COLLECT = `(() => {
    for (const animation of document.getAnimations()) if (animation instanceof CSSTransition) animation.finish();
    const box = (rect) => ({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
    const region = (node, pseudo) => getComputedStyle(node, pseudo).getPropertyValue('app-region');
    const modals = [...document.querySelectorAll('dialog')].filter((dialog) => dialog.matches(':modal'));
    const boxes = [];
    const add = (node) => {
        const value = region(node);
        if ((value === 'drag' || value === 'no-drag') && node.getClientRects().length) boxes.push({ drag: value === 'drag', ...box(node.getBoundingClientRect()) });
    };
    for (const node of document.querySelectorAll('*')) if (!modals.some((dialog) => dialog.contains(node))) add(node);
    for (const dialog of modals) {
        const backdrop = region(dialog, '::backdrop');
        if (backdrop === 'drag' || backdrop === 'no-drag') boxes.push({ drag: backdrop === 'drag', left: 0, top: 0, right: innerWidth, bottom: innerHeight });
        add(dialog);
        for (const node of dialog.querySelectorAll('*')) add(node);
    }
    const bar = document.querySelector('.window-titlebar'), strip = box(bar.getBoundingClientRect());
    const overlay = navigator.windowControlsOverlay?.getTitlebarAreaRect?.();
    const captions = { left: strip.right, bottom: overlay?.height || strip.bottom };
    const name = (node) => node.id ? '#' + node.id : node.tagName.toLowerCase() + [...node.classList].map((c) => '.' + c).join('');
    const dialogs = modals.map((dialog) => {
        const rect = dialog.getBoundingClientRect();
        return { name: name(dialog), top: rect.top, fullWindow: rect.top <= 0 && rect.left <= 0 && rect.right >= innerWidth && rect.bottom >= innerHeight };
    });
    const modal = modals.at(-1);
    const targets = [];
    for (const target of document.querySelectorAll(${JSON.stringify(TARGETS)})) {
        if (modal && !modal.contains(target)) continue;
        if (!target.checkVisibility({ visibilityProperty: true })) continue;
        let { left, top, right, bottom } = target.getBoundingClientRect();
        for (let node = target.parentElement; node; node = node.parentElement) {
            const style = getComputedStyle(node);
            if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
            const clip = node.getBoundingClientRect();
            left = Math.max(left, clip.left); top = Math.max(top, clip.top); right = Math.min(right, clip.right); bottom = Math.min(bottom, clip.bottom);
        }
        bottom = Math.min(bottom, strip.bottom);
        if (right - left < 2 || bottom - top < 2) continue;
        const inBar = bar.contains(target), points = [];
        for (const y of [top + 1, (top + bottom) / 2, bottom - 1]) for (const x of [left + 1, (left + right) / 2, right - 1]) {
            const hit = document.elementFromPoint(x, y);
            const covered = !inBar && Boolean(hit?.closest('.window-titlebar'));
            if (covered || (hit && target.contains(hit))) points.push({ x, y, covered });
        }
        if (points.length) targets.push({ name: name(target), points });
    }
    return { boxes, strip, captions, targets, dialogs };
})()`;

export async function checkTitleStrip(run, label) {
    const page = await run(COLLECT);
    assert.deepEqual(titleStripProblems(page), [], `${label}: every click target stays clear of the window title strip and the caption buttons`);
    assert.ok(stripDrags(page), `${label}: the title strip still moves the window`);
}
