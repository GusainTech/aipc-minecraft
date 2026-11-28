// Smoke layouts are specified in CSS pixels, not in native outer-window pixels. Windows can
// leave a one-DIP client inset at scaled display edges even after setContentSize. Calibrate
// that native rounding. A native minimum can still leave one CSS pixel of drift; layout
// assertions use the actual renderer bounds and never inherit this sizing tolerance.
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
export async function setSmokeViewport(win, width, height, { wait = pause } = {}) {
    let requestedWidth = width, requestedHeight = height;
    let actual, content;
    for (let attempt = 0; attempt < 3; attempt++) {
        if (win.isMinimized?.()) win.restore();
        if (win.isMaximized?.()) win.unmaximize();
        win.setContentSize(requestedWidth, requestedHeight);
        // Native bounds can settle before Chromium's resize acknowledgement on a busy/hidden window.
        // Wait for that acknowledgement without changing the requested CSS layout or its assertions.
        for (let poll = 0; poll < 150; poll++) {
            await wait(20);
            if (win.isMinimized?.()) { win.restore(); win.setContentSize(requestedWidth, requestedHeight); continue; }
            actual = await win.webContents.executeJavaScript('[innerWidth, innerHeight]');
            if (actual[0] === width && actual[1] === height) return;
            content = win.getContentSize();
            if (poll >= 2 && actual[0] === content[0] && actual[1] === content[1]
                && Math.abs(actual[0] - width) <= 2 && Math.abs(actual[1] - height) <= 2) break;
        }
        if (Math.abs(actual[0] - width) > 2 || Math.abs(actual[1] - height) > 2) break;
        requestedWidth += width - actual[0];
        requestedHeight += height - actual[1];
    }
    if (Math.abs(actual[0] - width) <= 1 && Math.abs(actual[1] - height) <= 1) return;
    throw new Error(`Smoke viewport did not reach ${width}x${height}: renderer ${JSON.stringify(actual)}, native content ${JSON.stringify(content)}, window ${JSON.stringify(win.getBounds())}, minimized ${win.isMinimized?.()}, maximized ${win.isMaximized?.()}`);
}
