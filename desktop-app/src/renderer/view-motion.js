(() => {
    // Interpolate actual pose changes, not the 20 Hz heartbeat. Mineflayer and the preview
    // have separate clocks: a repeated sample followed by a two-tick jump is still continuous
    // movement. Keeping every duplicate made a 60 fps draw loop stop and rush on alternate ticks.
    const DELAY_MS = 100, MAX_DELAY_MS = 250, SOURCE_RESET_MS = 1000;
    const MAX_GAP_MS = 250, TELEPORT = 8, TRANSPORT_WINDOW_MS = 1500;
    // Walking limbs (LivingEntity.calculateEntityAnimation and WalkAnimationState): every 50 ms tick the
    // game moves an entity's limb speed 0.4 of the way towards min(1, 4 x the blocks it moved across that
    // tick) and its limb swing on by that speed; the models swing their legs by cos(swing * 0.6662) times
    // the speed. Here the same runs on every draw from the interpolated position, over the ticks the draw
    // covers, so legs move with what is on screen and settle when the actor stands. A draw more than
    // WALK_GAP_MS after the last (a hidden view) starts again from where the actor is.
    const TICK_MS = 50, WALK_GAP_MS = 250, WALK_STOP = .003;
    // The arm swing (LivingEntity.swing): six ticks; a swing started within the last SWING_KEEP_MS goes
    // with each frame (aro-view.js swingAt), and the last few are kept to play in order behind the delay.
    const SWING_MS = 300, SWING_KEEP_MS = 1000, SWINGS = 4;
    const mix = (a, b, t) => a + (b - a) * t;
    const angle = (a, b, t) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;
    const world = (position, origin) => position.map((v, i) => v + origin[i]);
    const distance = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
    const same = (a, b) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < .00001);
    function track() {
        return { samples: [], changedAt: 0, delay: DELAY_MS, cursor: -Infinity, readAt: null, output: { value: [], pending: false, underrun: false } };
    }
    function push(track, value, time) {
        const last = track.samples.at(-1);
        if (last && same(last.value, value)) {
            // After a real stop, advance one stationary anchor so resuming does not smear
            // a new step across the whole idle period. No prediction past a known position.
            if (time - track.changedAt <= MAX_GAP_MS) return;
            if (!last.changed) { last.time = time; return; }
            track.samples.push({ time, value, changed: false });
        } else {
            if (last) track.delay = Math.max(track.delay, Math.min(MAX_DELAY_MS, time - last.time));
            track.changedAt = time;
            track.samples.push({ time, value, changed: true });
        }
        // Retain the small recovery buffer while a changed delivery delay is slewed out.
        if (track.samples.length > 32) track.samples.shift();
    }
    function at(track, clock, angular = false, now = clock) {
        const samples = track.samples;
        const desired = clock - track.delay, latest = samples.at(-1);
        const target = Math.min(desired, latest.time);
        // Clock/buffer corrections must neither reverse a pose nor skip ahead in one draw.
        const budget = track.readAt === null ? Infinity : Math.max(0, now - track.readAt) * 1.25;
        const time = track.cursor = Number.isFinite(track.cursor)
            ? Math.max(track.cursor, Math.min(target, track.cursor + budget)) : target;
        track.readAt = now;
        while (samples.length > 2 && samples[1].time <= time) samples.shift();
        const a = samples[0], b = samples[1] ?? a;
        const t = b.time > a.time ? Math.min(1, Math.max(0, (time - a.time) / (b.time - a.time))) : 1;
        // Four tracks per actor are read on every draw. Their temporary interpolation results
        // stay private and reusable; only the final camera/actor snapshot allocates a vector.
        const output = track.output, blend = angular ? angle : mix;
        for (let i = 0; i < a.value.length; i++) output.value[i] = blend(a.value[i], b.value[i], t);
        output.pending = false;
        output.underrun = desired > latest.time && latest.changed && samples.length > 1;
        for (let i = 1; i < samples.length; i++) {
            if (samples[i].changed && time < samples[i].time) { output.pending = true; break; }
        }
        return output;
    }
    const poseTracks = () => ({ position: track(), yaw: track(), pitch: track(), headYaw: track() });
    function pushPose(tracks, pose, time, origin) {
        push(tracks.position, world(pose.position, origin), time);
        push(tracks.yaw, [pose.yaw], time);
        push(tracks.pitch, [pose.pitch], time);
        if (pose.headYaw !== undefined) push(tracks.headYaw, [pose.headYaw], time);
    }
    // Advances an actor's walk to the draw at `now` from its interpolated world position (x, z).
    function walk(state, now, x, z) {
        const dt = now - state.at;
        if (state.at !== null && dt > 0 && dt <= WALK_GAP_MS) {
            const ticks = dt / TICK_MS, target = Math.min(1, Math.hypot(x - state.x, z - state.z) / ticks * 4);
            state.speed += (target - state.speed) * (1 - .6 ** ticks);
            if (target === 0 && state.speed < WALK_STOP) state.speed = 0;
            state.swing += state.speed * ticks;
        } else if (state.at === null || dt > WALK_GAP_MS) state.speed = 0;
        if (state.at === null || dt !== 0) { state.at = now; state.x = x; state.z = z; }
    }
    function writePose(tracks, time, origin, output, head = false, now = time) {
        const position = at(tracks.position, time, false, now), yaw = at(tracks.yaw, time, true, now), pitch = at(tracks.pitch, time, false, now);
        const headYaw = head ? at(tracks.headYaw, time, true, now) : null;
        const vector = [position.value[0] - origin[0], position.value[1] - origin[1], position.value[2] - origin[2]];
        if (head) { output.position = vector; output.headYaw = headYaw.value[0]; }
        else output.eye = vector;
        output.yaw = yaw.value[0]; output.pitch = pitch.value[0];
        output.pending = position.pending || yaw.pending || pitch.pending || Boolean(headYaw?.pending);
        return Number(position.underrun) + Number(yaw.underrun) + Number(pitch.underrun) + Number(headYaw?.underrun ?? false);
    }

    window.createViewMotion = () => {
        let latest = null, offset = 0, wallOffset = 0, camera = poseTracks();
        let lastReceived = null, lastWall = null, transportMs = 0, playbackAgeMs = 0, underrunTracks = 0;
        let recoveringQueue = false;
        const deliveries = [];
        const actors = new Map();
        function clear() {
            latest = null; camera = poseTracks(); actors.clear(); deliveries.length = 0;
            lastReceived = lastWall = null; transportMs = playbackAgeMs = underrunTracks = 0;
            recoveringQueue = false;
        }
        return {
            clear,
            // Production supplies Date.now() from the same PC as frame.time. Its wall-clock
            // offset excludes IPC age; measuring now - frame.time conflated those clocks forever.
            push(frame, now, wallNow) {
                const eye = world(frame.eye, frame.origin);
                if (latest && Number.isFinite(wallNow) && frame.epoch === latest.epoch && frame.dimension === latest.dimension
                    && (lastWall === null || Math.abs(wallNow - lastWall - (now - lastReceived)) <= MAX_GAP_MS)) {
                    const sourceStep = frame.time - latest.time;
                    const burst = sourceStep > 0 && lastReceived !== null && now - lastReceived < Math.min(10, sourceStep / 4);
                    if (recoveringQueue || burst && wallNow - frame.time > MAX_GAP_MS) {
                        if (burst && wallNow - frame.time > MAX_GAP_MS) {
                            // Discard seconds-old FIFO catch-up instead of evicting the playback
                            // anchor or replaying stale poses. Keep its world-space reference valid.
                            recoveringQueue = true;
                            latest.origin = frame.origin;
                            lastReceived = now; lastWall = wallNow;
                            return;
                        }
                        // Resync once when fresh input arrives or regular delivery resumes.
                        // A catch-up burst must not freeze a still-delayed but steady stream.
                        clear();
                    }
                }
                if (latest && (frame.epoch !== latest.epoch || frame.dimension !== latest.dimension
                    // A slow source is not a new session. Keep the known segment across brief
                    // gaps instead of turning a 251 ms cadence into repeated hard pose jumps.
                    || frame.time <= latest.time || frame.time - latest.time >= SOURCE_RESET_MS
                    || Number.isFinite(wallNow) && lastWall !== null && Math.abs(wallNow - lastWall - (now - lastReceived)) > MAX_GAP_MS
                    || distance(eye, latest.eye) > TELEPORT)) clear();
                if (Number.isFinite(wallNow)) {
                    wallOffset = now - wallNow;
                    const sourceStep = latest ? frame.time - latest.time : 0;
                    if (lastReceived !== null && now - lastReceived < Math.min(10, sourceStep / 4)) {
                        // A queued burst is not sustained transport latency. Replace its older
                        // age measurements as the burst catches up, preserving earlier jitter.
                        while (deliveries.length && deliveries.at(-1).received >= lastReceived) deliveries.pop();
                    }
                    while (deliveries.length && now - deliveries[0].received > TRANSPORT_WINDOW_MS) deliveries.shift();
                    deliveries.push({ received: now, age: Math.max(0, wallNow - frame.time) });
                    if (deliveries.length > 32) deliveries.shift();
                    transportMs = 0;
                    for (const delivery of deliveries) transportMs = Math.max(transportMs, delivery.age);
                    offset = wallOffset + transportMs;
                    lastWall = wallNow; lastReceived = now;
                } else if (!latest) wallOffset = offset = now - frame.time;
                pushPose(camera, { position: frame.eye, yaw: frame.yaw, pitch: frame.pitch }, frame.time, frame.origin);
                const present = new Set();
                for (const actor of frame.actors ?? []) {
                    present.add(actor.id);
                    let entry = actors.get(actor.id);
                    const position = world(actor.position, frame.origin);
                    if (!entry || entry.actor.name !== actor.name || distance(position, entry.position) > TELEPORT) {
                        entry = { tracks: poseTracks(), walk: { at: null, x: 0, z: 0, speed: 0, swing: 0 }, swings: [] };
                        actors.set(actor.id, entry);
                    }
                    pushPose(entry.tracks, actor, frame.time, frame.origin);
                    // A swing start in the frame's clock, at most SWING_KEEP_MS old; a new one goes after the last.
                    const swingAt = actor.swingAt;
                    if (Number.isFinite(swingAt) && swingAt <= frame.time && frame.time - swingAt <= SWING_KEEP_MS
                        && !(swingAt <= entry.swings.at(-1))) {
                        entry.swings.push(swingAt);
                        if (entry.swings.length > SWINGS) entry.swings.shift();
                    }
                    entry.actor = actor; entry.position = position;
                }
                for (const id of actors.keys()) if (!present.has(id)) actors.delete(id);
                // Retain poses and visual metadata, never terrain arrays or texture payloads.
                latest = { epoch: frame.epoch, dimension: frame.dimension, time: frame.time, eye, origin: frame.origin,
                    order: (frame.actors ?? []).map((actor) => actor.id) };
            },
            at(now) {
                if (!latest) return null;
                const time = now - offset;
                const rendered = new Array(latest.order.length), pose = { eye: null, yaw: 0, pitch: 0, actors: rendered, pending: false };
                underrunTracks = writePose(camera, time, latest.origin, pose, false, now);
                playbackAgeMs = Math.max(0, now - wallOffset - camera.position.cursor);
                for (let i = 0; i < latest.order.length; i++) {
                    const entry = actors.get(latest.order[i]), actor = { ...entry.actor };
                    underrunTracks += writePose(entry.tracks, time, latest.origin, actor, true, now);
                    const at = entry.tracks.position.output.value, state = entry.walk;
                    walk(state, now, at[0], at[2]);
                    actor.limbSwing = state.swing; actor.limbAmount = Math.min(1, state.speed);
                    // The swing shown is the last one started by the time the actor's position shows (its
                    // track's delay behind the source), as far through its six ticks as that time is.
                    const shown = time - entry.tracks.position.delay;
                    actor.attack = 0;
                    let swinging = false;
                    for (let k = entry.swings.length - 1; k >= 0; k--) {
                        if (entry.swings[k] > shown) { swinging = true; continue; }
                        const age = shown - entry.swings[k];
                        if (age < SWING_MS) { actor.attack = age / SWING_MS; swinging = true; }
                        break;
                    }
                    rendered[i] = actor;
                    // Limbs settling and a swing under way or still to come keep the view drawing.
                    if (actor.pending || state.speed > 0 || swinging) pose.pending = true;
                }
                return pose;
            },
            readStats() {
                return { transportMs, playbackAgeMs, underrunTracks };
            }
        };
    };
})();
