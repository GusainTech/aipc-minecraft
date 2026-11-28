(() => {
    const vertex = `attribute vec2 position; uniform vec2 scale; varying vec2 uv;
        void main() { uv = vec2((position.x + 1.0) * .5, (1.0 - position.y) * .5);
            gl_Position = vec4(position * scale, 0.0, 1.0); }`;
    const fragment = `precision mediump float; uniform sampler2D image; uniform bool flipY; varying vec2 uv;
        void main() { gl_FragColor = texture2D(image, vec2(uv.x, flipY ? 1.0 - uv.y : uv.y)); }`;
    const LIMIT = 4096, thresholds = [100, 250, 500, 1000];
    const gaps = () => ({ counts: [0, 0, 0, 0], duration: 0, end: 0 });
    function recordGap(bucket, duration, at) {
        for (let i = 0; i < thresholds.length; i++) if (duration > thresholds[i]) bucket.counts[i]++;
        if (duration >= bucket.duration) { bucket.duration = duration; bucket.end = at; }
    }
    function gapMetrics(bucket, prefix) {
        return { ...Object.fromEntries(thresholds.map((limit, i) => [`${prefix}GapOver${limit}`, bucket.counts[i]])),
            [`${prefix}StallMs`]: bucket.duration, [`${prefix}StallStartAtMs`]: bucket.end - bucket.duration,
            [`${prefix}StallEndAtMs`]: bucket.end };
    }

    // A frame is uploaded once. Resizing draws the existing GPU texture; no image is copied by a timer.
    window.createNativeView = (canvas, { metrics = false, onFrameDone = () => {}, onFrameAccepted = () => {} } = {}) => {
        const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false });
        if (!gl) throw new Error('WebGL unavailable');
        const program = gl.createProgram();
        for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
            const shader = gl.createShader(type);
            gl.shaderSource(shader, source); gl.compileShader(shader); gl.attachShader(program, shader); gl.deleteShader(shader);
        }
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { gl.deleteProgram(program); throw new Error('Native view unavailable'); }
        const buffer = gl.createBuffer(), position = gl.getAttribLocation(program, 'position');
        const scale = gl.getUniformLocation(program, 'scale'), flip = gl.getUniformLocation(program, 'flipY');
        gl.useProgram(program); gl.uniform1i(gl.getUniformLocation(program, 'image'), 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
        let texture = null, pending = null, shown = null, scheduled = null, disposed = false, lost = false, size = null;
        let expectedEpoch = null, epoch = null, sequence = -1, measuredAt = performance.now();
        let draws = 0, updates = 0, lastDraw = null, lastInput = null, lastSource = null;
        let maxDrawGap = 0, maxInputGap = 0, maxSourceGap = 0, renderMs = 0;
        let drawGaps = gaps(), inputGaps = gaps();
        const costs = [], intervals = metrics ? [] : null;
        const done = frame => { if (frame) onFrameDone({ epoch: frame.epoch, sequence: frame.sequence }); };
        const accepted = frame => { if (frame) onFrameAccepted({ epoch: frame.epoch, sequence: frame.sequence }); };
        function resetMetrics() {
            measuredAt = performance.now(); draws = updates = 0;
            lastDraw = lastInput = lastSource = null; maxDrawGap = maxInputGap = maxSourceGap = renderMs = 0;
            drawGaps = gaps(); inputGaps = gaps(); costs.length = 0;
            if (intervals) intervals.length = 0;
        }
        function clear() {
            if (scheduled !== null) cancelAnimationFrame(scheduled);
            scheduled = null;
            const discarded = pending; pending = shown = size = null;
            if (texture) { gl.deleteTexture(texture); texture = null; }
            if (!lost) { gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); }
            sequence = -1; resetMetrics(); done(discarded);
        }
        function draw() {
            scheduled = null;
            if (disposed || lost) return;
            const frame = pending; pending = null;
            if (frame && expectedEpoch !== null && frame.epoch !== expectedEpoch) { done(frame); return; }
            const began = metrics ? performance.now() : 0;
            try {
                if (frame) {
                    if (!texture) {
                        texture = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, texture);
                        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
                    }
                    gl.bindTexture(gl.TEXTURE_2D, texture); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
                    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, frame.width, frame.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, frame.pixels);
                    // Retain metadata only; the received pixel array is released after this upload.
                    shown = { width: frame.width, height: frame.height, flipY: frame.flipY, time: frame.time };
                }
                if (!shown || !texture) return;
                if (!size) {
                    const box = canvas.getBoundingClientRect(), ratio = window.devicePixelRatio || 1;
                    const width = Math.max(1, Math.round(box.width * ratio)), height = Math.max(1, Math.round(box.height * ratio));
                    const fit = Math.min(1, LIMIT / width, LIMIT / height);
                    size = { width: Math.max(1, Math.round(width * fit)), height: Math.max(1, Math.round(height * fit)) };
                }
                const targetWidth = size.width, targetHeight = size.height;
                if (canvas.width !== targetWidth) canvas.width = targetWidth;
                if (canvas.height !== targetHeight) canvas.height = targetHeight;
                gl.viewport(0, 0, canvas.width, canvas.height); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
                const sourceAspect = shown.width / shown.height, aspect = canvas.width / canvas.height;
                gl.useProgram(program); gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.enableVertexAttribArray(position); gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
                gl.uniform2f(scale, Math.min(1, sourceAspect / aspect), Math.min(1, aspect / sourceAspect));
                gl.uniform1i(flip, Number(shown.flipY)); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texture); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
                if (metrics) {
                    const now = performance.now(), cost = now - began;
                    draws++; if (lastDraw !== null) {
                        const interval = now - lastDraw;
                        maxDrawGap = Math.max(maxDrawGap, interval); recordGap(drawGaps, interval, Date.now());
                        intervals.push(interval); if (intervals.length > 120) intervals.shift();
                    }
                    lastDraw = now; costs.push(cost); if (costs.length > 120) costs.shift();
                }
                canvas.dispatchEvent(new Event('viewready'));
            } catch { lost = true; canvas.dispatchEvent(new Event('viewerror')); }
            finally { done(frame); }
        }
        function schedule() { if (!disposed && !lost && scheduled === null && (pending || shown)) scheduled = requestAnimationFrame(draw); }
        function contextLost(event) {
            event.preventDefault();
            if (disposed || lost) return;
            lost = true; clear(); canvas.dispatchEvent(new Event('viewerror'));
        }
        canvas.addEventListener('webglcontextlost', contextLost);
        return {
            render(frame) {
                const began = metrics ? performance.now() : 0;
                const valid = frame?.type === 'native' && Number.isSafeInteger(frame.epoch) && frame.epoch >= 0
                    && Number.isSafeInteger(frame.sequence) && frame.sequence >= 0 && Number.isFinite(frame.time)
                    && Number.isInteger(frame.width) && frame.width > 0 && frame.width <= LIMIT && Number.isInteger(frame.height) && frame.height > 0 && frame.height <= LIMIT
                    && frame.pixels instanceof Uint8Array && frame.pixels.byteLength === frame.width * frame.height * 4 && typeof frame.flipY === 'boolean';
                if (!valid || disposed || lost || expectedEpoch !== null && frame.epoch !== expectedEpoch || epoch !== null && frame.epoch < epoch
                    || frame.epoch === epoch && frame.sequence <= sequence) { accepted(frame); done(frame); return Boolean(shown); }
                if (epoch !== frame.epoch) { clear(); epoch = frame.epoch; }
                sequence = frame.sequence;
                if (metrics) {
                    const now = performance.now(); updates++;
                    if (lastInput !== null) { maxInputGap = Math.max(maxInputGap, now - lastInput); recordGap(inputGaps, now - lastInput, Date.now()); }
                    if (lastSource !== null && frame.time > lastSource) maxSourceGap = Math.max(maxSourceGap, frame.time - lastSource);
                    lastInput = now; lastSource = frame.time; renderMs = Math.max(renderMs, performance.now() - began);
                }
                const discarded = pending; pending = frame; done(discarded); schedule();
                // The single latest-only slot now owns these bytes. Receipt releases transport
                // backpressure; draw/discard completion stays separate from source delivery.
                accepted(frame);
                return Boolean(shown);
            },
            setEpoch(value) { if (Number.isSafeInteger(value) && value >= 0 && expectedEpoch !== value) { clear(); expectedEpoch = value; epoch = value; } },
            redraw() { size = null; schedule(); },
            clear,
            readMetrics() {
                if (!metrics) return null;
                const now = performance.now(), elapsedMs = Math.max(1, now - measuredAt), sorted = [...costs].sort((a, b) => a - b);
                const cadence = [...intervals].sort((a, b) => a - b), count = cadence.length;
                const result = { elapsedMs, fps: draws * 1000 / elapsedMs, updates: updates * 1000 / elapsedMs,
                    frameMs: sorted[Math.floor(sorted.length * .95)] ?? 0, maxFrameGapMs: maxDrawGap, packetGapMs: maxInputGap,
                    sourceGapMs: maxSourceGap, packetAgeMs: shown ? Math.max(0, Date.now() - shown.time) : 0,
                    renderMs, ...gapMetrics(drawGaps, 'draw'), ...gapMetrics(inputGaps, 'input'),
                    ...(count ? { frameIntervalMedianMs: (cadence[Math.floor((count - 1) / 2)] + cadence[Math.floor(count / 2)]) / 2,
                        frameIntervalP95Ms: cadence[Math.ceil(count * .95) - 1], frameIntervalP99Ms: cadence[Math.ceil(count * .99) - 1] } : {}) };
                measuredAt = now; draws = updates = 0; maxDrawGap = maxInputGap = maxSourceGap = renderMs = 0;
                costs.length = intervals.length = 0; drawGaps = gaps(); inputGaps = gaps();
                return result;
            },
            dispose() { if (disposed) return; disposed = true; clear(); canvas.removeEventListener('webglcontextlost', contextLost); gl.deleteBuffer(buffer); gl.deleteProgram(program); }
        };
    };
})();
