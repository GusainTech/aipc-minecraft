// Page focus for the smoke's keyboard and focus checks, without the OS foreground. The smoke
// window sits on the real desktop, where a player, a computer-use session or another smoke can
// hold the foreground: win.focus() is then refused or taken straight back, and keys typed by the
// person land in the smoke window. DevTools focus emulation makes the page behave as focused
// (document.hasFocus(), :focus, :focus-visible) whichever window is in front, and leaves the
// person's window alone. Smoke only.

// Attaches the window's DevTools session (one at a time per window) and turns emulation on;
// the session stays available for other emulation until endFocusEmulation().
export async function emulateFocus(win) {
    win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    return win.webContents.debugger;
}

// Detaching ends the session and every emulation it set. Safe after a failed attach.
export function endFocusEmulation(win) {
    if (win.webContents.debugger.isAttached()) win.webContents.debugger.detach();
}

// For failure messages: page focus, visibility and the active element, which a covered window or
// another app in front can change while a check waits.
export function focusState(win) {
    return win.webContents.executeJavaScript('`focus ${document.hasFocus()}, ${document.visibilityState}, active #${document.activeElement?.id || document.activeElement?.localName}`')
        .catch((error) => `page state unreadable: ${error.message}`);
}
