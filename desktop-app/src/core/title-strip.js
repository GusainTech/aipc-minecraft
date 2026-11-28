// Where Windows takes a click before the page does (#208). The window has no frame: Windows drags it
// from the boxes the page marks `app-region: drag` (the 56px `.window-titlebar` strip) and keeps the
// right end of the strip for its own caption buttons. A click there never reaches the page, so a fake
// click (CDP, sendInputEvent) cannot show the problem; the smoke run (src/main/smoke-titlebar.js)
// reads the page's boxes and judges them here. Pure module.
//
// Chromium's rule for the drag area: every element with an app-region adds its border box (`drag`) or
// cuts it out (`no-drag`), in document order with each open modal dialog's ::backdrop and contents
// after the page, boxes not clipped by their scrollers, and the value inherited by children and by a
// dialog's ::backdrop. Replayed here, it gave Windows' own answer (WM_NCHITTEST) at all of about 18,000
// points measured over the app's screens at five window sizes, a no-drag dialog included (Electron 44.7,
// 2026-10-26).

// boxes: [{ drag, left, top, right, bottom }] in that order. The last box holding the point decides.
export function isDragPoint(boxes, x, y) {
    let drag = false;
    for (const box of boxes) {
        if (x >= box.left && x < box.right && y >= box.top && y < box.bottom) drag = box.drag;
    }
    return drag;
}

// strip: the title bar's box. captions: where the caption buttons start (left) and end (bottom).
// targets: [{ name, points: [{ x, y, covered }] }], the points of each click target the player sees
// in the strip; `covered` when the strip's own element lies over the target there. dialogs: the open
// modal dialogs' boxes [{ name, top, fullWindow }]; one that rises into the strip would scroll its
// content under it, unless it covers the whole window with its own title area (the first-run screen).
export function titleStripProblems({ boxes, strip, captions, targets, dialogs = [] }) {
    const problems = [];
    for (const dialog of dialogs) {
        if (!dialog.fullWindow && dialog.top < strip.bottom) problems.push(`${dialog.name} rises into the title strip to ${Math.round(dialog.top)}px`);
    }
    for (const target of targets) {
        for (const { x, y, covered } of target.points) {
            const why = covered ? 'under the title strip'
                : x >= captions.left && y < captions.bottom ? 'under the caption buttons'
                    : isDragPoint(boxes, x, y) ? 'in the drag area' : null;
            if (why) {
                problems.push(`${target.name} is ${why} at ${Math.round(x)},${Math.round(y)}`);
                break;
            }
        }
    }
    return problems;
}

// Whether some of the strip, left of the caption buttons, still drags the window.
export function stripDrags({ boxes, strip, captions }) {
    const y = (strip.top + strip.bottom) / 2;
    for (let x = strip.left + 1; x < Math.min(strip.right, captions.left); x += 8) {
        if (isDragPoint(boxes, x, y)) return true;
    }
    return false;
}
