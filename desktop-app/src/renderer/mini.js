(() => {
    const api = window.aroMini;
    const button = (action) => document.querySelector(`[data-action="${action}"]`);
    const bar = document.querySelector('.bar');
    const face = document.querySelector('.face');
    const panel = document.querySelector('.stage');
    const status = document.querySelector('.view-status');
    let canvas = document.querySelector('canvas');
    const note = document.querySelector('.view-note');
    const metricsPanel = document.querySelector('.view-metrics');
    const diagnostics = new URLSearchParams(window.location.search).get('diagnostics') === '1';
    const ratios = { wide: '16:9', classic: '4:3', square: '1:1', free: 'Free' };
    const options = Object.keys(ratios);
    // The camera button names the camera in use; a click switches to the other one.
    const cameras = { third: { label: '3rd person', other: 'first', action: 'Switch to first person' },
        first: { label: '1st person', other: 'third', action: 'Switch to third person' } };
    // The main window's play button says the same (renderer.js controls()); these cover a missing label.
    const LABELS = { idle: 'Play together', joining: 'View progress', playing: 'Leave game', stopping: 'Leaving…', error: 'Play together' };
    // The bar is narrow (owner 2026-11-20): it shows Leave and Watch, beside Aro's face, so a long name for Aro never
    // squeezes the play button; the titles and accessible names keep the whole words.
    const SHORT = { 'Leave game': 'Leave' };
    const VIEW_ERRORS = { 'native-unavailable': 'Reopen Aro’s view to try again.', 'native-restart-required': 'Restart Minecraft to use Aro’s view.' };
    let ratio = 'free', camera = 'third', view = null, viewKind = null, lastJar = null, viewEpoch = null, viewError = null, failedKind = null;
    let metricsTimer = null;
    let metricsPending = false;
    let sizeRequest = null, lastSize = null;

    function stopMetrics() {
        if (metricsTimer !== null) clearInterval(metricsTimer);
        metricsTimer = null;
        metricsPanel.hidden = true;
    }
    function startMetrics() {
        if (!diagnostics || !view || panel.hidden || metricsTimer !== null) return;
        metricsTimer = setInterval(() => {
            if (metricsTimer === null) return;
            if (panel.hidden || !view) { stopMetrics(); return; }
            const values = view.readMetrics?.();
            if (!values) return;
            if (!metricsPending && typeof api.performance === 'function') {
                metricsPending = true;
                void Promise.resolve().then(() => api.performance(values)).catch(() => {}).finally(() => { metricsPending = false; });
            }
            const number = (value, digits = 0) => Number.isFinite(value) ? value.toFixed(digits) : '—';
            metricsPanel.querySelector('.metrics-rates').textContent = `Draw ${number(values.fps, 1)} fps · Input ${number(values.updates)}/s · Camera ${number(values.motionFps)}/s`;
            metricsPanel.querySelector('.metrics-timing').textContent = `Draw p95 ${number(values.frameMs)} ms · gaps D/S/I ${number(values.maxFrameGapMs)}/${number(values.sourceGapMs)}/${number(values.packetGapMs)} ms · sample ${number(values.sampleMs)} ms · age ${number(values.packetAgeMs)} ms`;
            metricsPanel.hidden = false;
        }, 1000);
    }

    function dispatch(action, value) { void api.action(action, value).catch(() => {}); }
    function ack(frame) {
        if (Number.isSafeInteger(frame?.epoch) && Number.isSafeInteger(frame?.sequence))
            dispatch('native-ack', { epoch: frame.epoch, sequence: frame.sequence });
    }
    function cancelSize() { if (sizeRequest !== null) cancelAnimationFrame(sizeRequest); sizeRequest = null; }
    function requestSize() {
        if (panel.hidden || !Number.isSafeInteger(viewEpoch) || sizeRequest !== null) return;
        sizeRequest = requestAnimationFrame(() => {
            sizeRequest = null;
            if (panel.hidden || !Number.isSafeInteger(viewEpoch)) return;
            const box = canvas.getBoundingClientRect(), scale = window.devicePixelRatio || 1;
            const width = Math.round(box.width * scale), height = Math.round(box.height * scale);
            if (width < 1 || height < 1 || !Number.isFinite(width) || !Number.isFinite(height)) return;
            const key = `${viewEpoch}:${width}:${height}`;
            if (key === lastSize) return;
            lastSize = key; dispatch('native-size', { width, height, epoch: viewEpoch });
        });
    }
    function releaseView() {
        const old = view; view = null;
        if (old?.dispose) old.dispose();
        else old?.clear();
    }
    function failed(current) {
        if (current !== canvas || panel.hidden || !view) return;
        failedKind = viewKind;
        stopMetrics(); releaseView();
        waiting('Reopen Aro’s view to try again.', true);
        if (viewKind === 'native') dispatch('native-error');
    }
    const resizing = new ResizeObserver(() => { if (!panel.hidden) { view?.redraw(); requestSize(); } });
    function observe(current) {
        current.addEventListener('webglcontextlost', () => failed(current));
        current.addEventListener('viewerror', () => failed(current));
        current.addEventListener('viewready', () => {
            if (current !== canvas || panel.hidden || !view) return;
            status.hidden = true; note.hidden = viewKind === 'native' || lastJar !== false;
        });
        resizing.observe(current);
    }
    function selectView(kind) {
        if (failedKind === kind) return null;
        if (view && viewKind === kind) return view;
        const replace = viewKind !== null;
        releaseView();
        if (replace) {
            const old = canvas, next = document.createElement('canvas');
            next.setAttribute('aria-label', 'What Aro sees');
            resizing.unobserve(old); old.replaceWith(next); canvas = next; observe(next);
        }
        viewKind = kind; canvas.dataset.view = kind;
        try {
            view = kind === 'native' ? window.createNativeView(canvas, { metrics: diagnostics, onFrameAccepted: ack })
                : window.createVoxelView(canvas, { metrics: diagnostics });
            view.setEpoch?.(viewEpoch);
            requestSize();
        } catch {
            failedKind = kind;
            waiting('Aro’s view needs WebGL.', true);
            if (kind === 'native') dispatch('native-error');
        }
        return view;
    }
    function waiting(message = 'Waiting for Aro’s view…', stuck = false) {
        note.hidden = true;
        status.querySelector('.view-status-text').textContent = message;
        status.toggleAttribute('data-stuck', stuck);
        status.hidden = false;
    }
    for (const action of ['play', 'update', 'view', 'expand', 'size']) button(action).onclick = () => dispatch(action);
    button('ratio').onclick = () => dispatch('ratio', options[(options.indexOf(ratio) + 1) % options.length]);
    button('camera').onclick = () => dispatch('camera', cameras[camera].other);
    api.onState((state) => {
        const play = button('play');
        const label = state.label || LABELS[state.phase] || LABELS.idle;
        play.dataset.phase = ({ joining: 'connecting', playing: 'playing', stopping: 'stopping' })[state.phase] ?? 'idle';
        play.querySelector('.play-label').textContent = SHORT[label] ?? label;
        play.title = label === 'Play together' ? 'Play together · Invite Aro to Minecraft' : label;
        play.setAttribute('aria-label', play.title);
        play.disabled = state.disabled;
        face.dataset.phase = state.phase;
        face.title = state.phase === 'playing' ? 'Aro · In Minecraft' : 'Aro';
        if (state.face && face.firstElementChild.getAttribute('src') !== state.face) face.firstElementChild.src = state.face;
        const viewable = state.phase === 'playing' || state.showView;
        button('view').hidden = !viewable;
        button('view').setAttribute('aria-pressed', String(state.showView));
        const name = typeof state.name === 'string' && state.name ? state.name : 'Aro';
        button('view').querySelector('.view-label').textContent = 'Watch';
        button('view').title = state.showView ? `Hide what ${name} sees` : `See what ${name} sees`;
        button('view').setAttribute('aria-label', `Watch ${name}`);
        bar.toggleAttribute('data-view', viewable);
        // Restarting needs the game closed, so the arrow shows only when it can act.
        button('update').hidden = !state.update || !state.restart || viewable;
        ratio = state.ratio;
        button('ratio').hidden = !state.showView;
        button('ratio').textContent = ratios[ratio];
        camera = state.camera === 'first' ? 'first' : 'third';
        button('camera').hidden = !state.showView;
        button('camera').textContent = cameras[camera].label;
        button('camera').title = cameras[camera].action;
        button('camera').setAttribute('aria-label', cameras[camera].action);
        button('size').hidden = !state.showView;
        button('size').title = state.maximized ? 'Restore view' : 'Maximize view';
        button('size').setAttribute('aria-label', button('size').title);
        button('size').setAttribute('aria-pressed', String(state.maximized === true));
        viewEpoch = Number.isSafeInteger(state.viewEpoch) ? state.viewEpoch : null;
        viewError = state.viewError;
        view?.setEpoch?.(viewEpoch);
        if (state.showView && panel.hidden) {
            failedKind = null; lastSize = null;
            waiting();
        } else if (!state.showView && !panel.hidden) {
            stopMetrics();
            view?.clear();
            cancelSize(); lastSize = null;
        }
        panel.hidden = !state.showView;
        if (state.showView) {
            requestSize();
            if (Object.hasOwn(VIEW_ERRORS, state.viewError)) {
                view?.clear(); stopMetrics();
                waiting(VIEW_ERRORS[state.viewError], true);
            } else if (state.viewError === 'native-loading') waiting();
            else startMetrics();
        }
        else stopMetrics();
    });
    api.onFrame((frame) => {
        if (panel.hidden) { if (frame?.type === 'native') ack(frame); return; }
        if (!frame) {
            stopMetrics(); view?.clear({ keepAssets: viewKind === 'voxel' }); note.hidden = true;
            waiting(Object.hasOwn(VIEW_ERRORS, viewError) ? VIEW_ERRORS[viewError] : undefined, Object.hasOwn(VIEW_ERRORS, viewError));
            return;
        }
        if (frame.type === 'native' && Object.hasOwn(VIEW_ERRORS, viewError)) { ack(frame); return; }
        if (frame.type === 'native' && viewEpoch !== null && frame.epoch !== viewEpoch) { ack(frame); return; }
        const active = selectView(frame.type === 'native' ? 'native' : 'voxel');
        if (!active) { if (frame.type === 'native') ack(frame); return; }
        lastJar = frame.jar;
        status.hidden = active.render(frame);
        startMetrics();
        // Without the player's Minecraft files the view falls back to plain colours, and says so.
        note.hidden = frame.type === 'native' || frame.jar !== false || !status.hidden;
    });
    observe(canvas);
    window.addEventListener('resize', () => { if (!panel.hidden) { view?.redraw(); requestSize(); } });
    window.addEventListener('beforeunload', () => { stopMetrics(); cancelSize(); resizing.disconnect(); releaseView(); });
    dispatch('ready');
})();
