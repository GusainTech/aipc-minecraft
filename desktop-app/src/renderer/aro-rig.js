// The Aro character from its original renders. Each expression is one atlas made by
// scripts/aro/build-art.js from a generated image: the render on the left and a part map on the
// right. Three parts (body, ring, eyes) are recolored here; a part whose chosen color is the color
// the art was made in keeps its original pixels. The headset is always drawn as rendered, in white
// (owner decision 2026-10-22). Palette keys mirror APPEARANCE_COLORS in @companion/protocol
// (test/aro-rig.test.js keeps them equal). The default look is not defined here: the main process
// supplies it.
(() => {
    'use strict';
    const NS = 'http://www.w3.org/2000/svg';
    const ART_PATH = 'assets/aro/';
    // This file also runs as the art worker (see artWorker below), which has no window or document.
    const SCRIPT_URL = typeof document === 'undefined' ? null : document.currentScript?.src ?? null;
    const solid = (key, name, color) => Object.freeze({ key, name, color, swatch: color });
    // color is the representative solid (contrast checks, the ring bead, preset dots).
    const blend = (key, name, stops, color, direction) => Object.freeze({ key, name, color, stops: Object.freeze(stops),
        swatch: `linear-gradient(${direction}, ${stops[0]}, ${stops[1]})` });
    const PALETTE = Object.freeze({
        body: Object.freeze([
            solid('powder', 'Powder blue', '#A9C6EE'), solid('sky', 'Sky', '#5DA9F0'), solid('cobalt', 'Cobalt', '#2E5FE0'),
            solid('periwinkle', 'Periwinkle', '#8E95EE'), solid('lavender', 'Lavender', '#B39CE6'), solid('plum', 'Plum', '#6A2D6E'),
            solid('pink', 'Pink', '#FF86B0'), solid('coral', 'Coral', '#FF7666'), solid('tangerine', 'Tangerine', '#FF8A2C'),
            solid('sunflower', 'Sunflower', '#FFC63A'), solid('terracotta', 'Terracotta', '#C46448'), solid('leaf', 'Leaf', '#5CC264'),
            solid('mint', 'Mint', '#8EDDB4'), solid('navy', 'Navy', '#1E2B57'), solid('black', 'Black', '#1B1B1F'),
            solid('white', 'White', '#F2F4F7')
        ]),
        ring: Object.freeze([
            blend('sunset', 'Sunset', ['#FF8A2C', '#FF4F8B'], '#FF7A3D', '90deg'),
            blend('aurora', 'Aurora', ['#3EC6F0', '#8B6CF0'], '#5FA6F2', '90deg'),
            solid('navy', 'Navy', '#1E2B57'), solid('white', 'White', '#F7F8FA'), solid('coral', 'Coral', '#FF6B5E'),
            solid('tangerine', 'Tangerine', '#FF8A2C'), solid('cobalt', 'Cobalt', '#2E5FE0'), solid('black', 'Black', '#1B1B1F')
        ]),
        eyes: Object.freeze([
            solid('navy', 'Navy', '#1B2340'), solid('black', 'Black', '#111214'), solid('white', 'White', '#FFFFFF'),
            solid('amber', 'Amber', '#FFB547'), solid('ice', 'Ice blue', '#8FD3FF')
        ]),
        // Not chosen any more: any stored headset color resolves to the white the art was made in.
        headset: Object.freeze([solid('white', 'White', '#F4F5F7')])
    });
    const PARTS = Object.freeze(['body', 'ring', 'eyes', 'headset']);
    // The parts the creator offers; the headset stays white.
    const CHOOSABLE = Object.freeze(['body', 'ring', 'eyes']);
    const EXPRESSIONS = Object.freeze([
        ['neutral', 'Neutral'], ['happy', 'Happy'], ['excited', 'Excited'], ['surprised', 'Surprised'], ['thinking', 'Thinking'],
        ['sleepy', 'Sleepy'], ['sorry', 'Sorry'], ['wink', 'Wink'], ['focused', 'Focused'], ['gaming', 'Gaming']
    ].map(([key, name]) => Object.freeze({ key, name })));
    // Each expression's eye shapes (left eye, right eye, then a glance offset). The art build reads
    // them to tell solid eyes from arcs; the rig uses the keys to name the atlases.
    const EYES = Object.freeze({
        neutral: ['pill', 'pill', 0, 0], happy: ['arc', 'arc', 0, 0], excited: ['arc', 'arc', 0, 0],
        surprised: ['dot', 'dot', 0, 0], thinking: ['pill', 'pill', 6, -8], sleepy: ['line', 'line', 0, 2],
        sorry: ['droop', 'droop', 0, 2], wink: ['arc', 'pill', 0, 0], focused: ['pill', 'pill', 0, 0],
        gaming: ['pill', 'pill', 6, 0], nemesis: ['pill', 'pill', 0, 0]
    });
    // Expressions whose open eyes blink; their atlases have a matching closed-eye frame.
    const BLINKING = new Set(['neutral', 'thinking']);
    // Composed frames each figure keeps: every pose and blink frame of one look, plus a few more.
    const PAINTED_KEEP = 12;

    // A color the player picked outside the palette (#209): #RRGGBB, as @companion/protocol keeps it,
    // for the parts the creator offers. It is painted like any solid palette color.
    const isCustom = (part, key) => CHOOSABLE.includes(part) && typeof key === 'string' && /^#[0-9A-F]{6}$/.test(key);
    const find = (part, key) => PALETTE[part].find(entry => entry.key === key) || (isCustom(part, key) ? solid(key, 'Custom', key) : PALETTE[part][0]);
    const resolve = look => Object.fromEntries(PARTS.map(part => [part, find(part, look?.[part])]));
    function node(tag, attrs = {}, children = []) {
        const element = document.createElementNS(NS, tag);
        for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, String(value));
        for (const child of children) element.appendChild(child);
        return element;
    }
    // WCAG relative luminance contrast between two #RRGGBB colors.
    function contrast(a, b) {
        const lum = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
            .map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
            .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
        return (hi + 0.05) / (lo + 0.05);
    }
    const lowEyeContrast = look => { const parts = resolve(look); return contrast(parts.body.color, parts.eyes.color) < 2.2; };
    const describe = look => { const parts = resolve(look); return `${parts.body.name} body, ${parts.ring.name} ring, ${parts.eyes.name} eyes`; };

    // ---------- recoloring the original art ----------
    // Atlas panes (scripts/aro/build-art.js), each the size of the figure:
    //   1. the original render (straight RGBA), drawn as is for the look the art was made in;
    //   2. top part id (blue / 16), its shade d (red, 0-255 is 0-2) and white highlight s (green);
    //   3. how much the top part covers the body (red), and the body's own d (green) and s (blue).
    // A pixel is cover * top color + (1 - cover) * body color, so edges between parts stay clean.
    const PART = Object.freeze({ body: 1, ring: 2, bead: 3, eyes: 4, headset: 5, pad: 7 });
    const SOURCE_LOOK = Object.freeze({ body: 'powder', ring: 'sunset', eyes: 'navy', headset: 'white' });
    const OWNER = Object.freeze({ [PART.ring]: 'ring', [PART.bead]: 'ring', [PART.eyes]: 'eyes', [PART.headset]: 'headset' });
    const TO_LINEAR = new Float32Array(256).map((_, i) => { const v = i / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    const TO_SRGB = new Uint8ClampedArray(4096).map((_, i) => { const v = i / 4095; return Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055)); });
    const linear = hex => [1, 3, 5].map(i => TO_LINEAR[parseInt(hex.slice(i, i + 2), 16)]);
    const RING_BIN = 8;
    // The largest body or ring island inside a headset cup that is read as a reflection.
    const REFLECTION_MAX = 600;

    // Channel-wise median of the original color of the selected pixels, in linear light, or null
    // per group. binOf(i) is the group of pixel i, or -1 to skip it; one pass serves every group.
    function medians(rgba, groups, binOf) {
        const hist = new Uint32Array(groups * 768), count = new Uint32Array(groups);
        for (let i = 0; i < rgba.length / 4; i++) {
            if (rgba[i * 4 + 3] < 250) continue;
            const group = binOf(i);
            if (group < 0) continue;
            for (let c = 0; c < 3; c++) hist[group * 768 + c * 256 + rgba[i * 4 + c]]++;
            count[group]++;
        }
        return Array.from(count, (total, group) => (total ? [0, 1, 2].map(c => {
            let seen = 0;
            for (let v = 0; v < 256; v++) { seen += hist[group * 768 + c * 256 + v]; if (seen * 2 >= total) return TO_LINEAR[v]; }
            return 1;
        }) : null));
    }
    const median = (rgba, pick) => medians(rgba, 1, i => (pick(i) ? 0 : -1))[0];

    // Separable box blur with radius r (two passes approximate a Gaussian).
    function blur(values, width, height, r) {
        const tmp = new Float32Array(values.length), out = new Float32Array(values.length), size = 2 * r + 1;
        for (let y = 0; y < height; y++) {
            let sum = 0;
            for (let x = -r; x <= r; x++) sum += values[y * width + Math.min(width - 1, Math.max(0, x))];
            for (let x = 0; x < width; x++) {
                tmp[y * width + x] = sum / size;
                sum += values[y * width + Math.min(width - 1, x + r + 1)] - values[y * width + Math.max(0, x - r)];
            }
        }
        for (let x = 0; x < width; x++) {
            let sum = 0;
            for (let y = -r; y <= r; y++) sum += tmp[Math.min(height - 1, Math.max(0, y)) * width + x];
            for (let y = 0; y < height; y++) {
                out[y * width + x] = sum / size;
                sum += tmp[Math.min(height - 1, y + r + 1) * width + x] - tmp[Math.max(0, y - r) * width + x];
            }
        }
        return out;
    }

    // Splits one atlas (the getImageData pixels of the whole image) into its panes and measures
    // the source color of each part, which reproduces the original wherever a color is unchanged.
    function analyze(atlas, atlasWidth, height) {
        const width = atlasWidth / 3, n = width * height;
        const rgba = new Uint8ClampedArray(n * 4), top = new Uint8Array(n), cover = new Float32Array(n);
        const shade = new Float32Array(n), shine = new Float32Array(n), bodyShade = new Float32Array(n), bodyShine = new Float32Array(n);
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const a = (y * atlasWidth + x) * 4, b = a + width * 4, c = b + width * 4, i = y * width + x;
                rgba[i * 4] = atlas[a]; rgba[i * 4 + 1] = atlas[a + 1]; rgba[i * 4 + 2] = atlas[a + 2]; rgba[i * 4 + 3] = atlas[a + 3];
                shade[i] = atlas[b] / 255 * 2; shine[i] = atlas[b + 1] / 255; top[i] = Math.round(atlas[b + 2] / 16);
                cover[i] = atlas[c] / 255; bodyShade[i] = atlas[c + 1] / 255 * 2; bodyShine[i] = atlas[c + 2] / 255;
            }
        }
        // The chrome cups mirror the body and ring, and those reflections carry their labels. Small
        // islands of body or ring bordered mostly by headset are metal: they keep the cup's own
        // pixels, and the headset edges around them stop mixing in the body color. A second pass
        // catches islands nested in islands (a ring reflection inside a body reflection).
        const seen = new Uint8Array(n), stack = new Int32Array(n), members = new Int32Array(REFLECTION_MAX + 1), reflection = [];
        for (let pass = 0; pass < 2; pass++) {
            seen.fill(0);
            for (let start = 0; start < n; start++) {
                const id = top[start];
                if (seen[start] || !rgba[start * 4 + 3] || (id !== PART.body && id !== PART.ring && id !== PART.bead)) continue;
                let size = 1, count = 0, edge = 0, metal = 0;
                stack[0] = start; seen[start] = 1;
                while (size) {
                    const i = stack[--size], x = i % width;
                    if (count <= REFLECTION_MAX) members[count] = i;
                    count++;
                    for (let k = 0; k < 4; k++) {
                        const j = k === 0 ? (x > 0 ? i - 1 : -1) : k === 1 ? (x < width - 1 ? i + 1 : -1) : k === 2 ? i - width : i + width;
                        if (j < 0 || j >= n) continue;
                        if (top[j] === id && rgba[j * 4 + 3]) { if (!seen[j]) { seen[j] = 1; stack[size++] = j; } }
                        else { edge++; if (top[j] === PART.headset) metal++; }
                    }
                }
                if (count > REFLECTION_MAX || metal * 2 <= edge) continue;
                for (let m = 0; m < count; m++) {
                    const i = members[m];
                    top[i] = PART.headset; cover[i] = 1; reflection.push(i);
                    shade[i] = 0.2126 * TO_LINEAR[rgba[i * 4]] + 0.7152 * TO_LINEAR[rgba[i * 4 + 1]] + 0.0722 * TO_LINEAR[rgba[i * 4 + 2]];
                }
            }
        }
        for (const i of reflection) {
            const x = i % width, y = (i - x) / width;
            for (let dy = -3; dy <= 3; dy++) {
                for (let dx = -3; dx <= 3; dx++) {
                    const j = (y + dy) * width + x + dx;
                    if (x + dx >= 0 && x + dx < width && j >= 0 && j < n && top[j] === PART.headset) cover[j] = 1;
                }
            }
        }
        const solid = id => i => top[i] === id && (id === PART.body || cover[i] > 0.99);
        const box = id => {
            let left = width, right = -1, upper = height, lower = -1;
            for (let i = 0; i < n; i++) {
                if (top[i] !== id) continue;
                const x = i % width, y = (i - x) / width;
                if (x < left) left = x; if (x > right) right = x; if (y < upper) upper = y; if (y > lower) lower = y;
            }
            return right < 0 ? null : { left, right, top: upper, bottom: lower };
        };
        const bins = Math.ceil(width / RING_BIN), solidRing = solid(PART.ring);
        const ring = medians(rgba, bins, i => (solidRing(i) ? Math.floor((i % width) / RING_BIN) : -1));
        for (let bin = 0; bin < bins; bin++) {
            if (ring[bin]) continue;
            let near = null;
            for (let k = 1; k < bins && !near; k++) near = ring[bin - k] ?? ring[bin + k] ?? null;
            ring[bin] = near ?? linear('#FF7A3D');
        }
        // The broad, soft part of the body highlight: lit areas of the light source body read as
        // whiter, which darker colors should not inherit (see bodyShineFor in compose).
        const field = new Float32Array(n), weight = new Float32Array(n);
        for (let i = 0; i < n; i++) {
            if (!rgba[i * 4 + 3] || (top[i] !== PART.body && cover[i] >= 1)) continue;
            field[i] = top[i] === PART.body ? shine[i] : bodyShine[i]; weight[i] = 1;
        }
        const blurredField = blur(blur(field, width, height, 9), width, height, 9), blurredWeight = blur(blur(weight, width, height, 9), width, height, 9);
        const softShine = new Float32Array(n);
        for (let i = 0; i < n; i++) softShine[i] = blurredWeight[i] > 1e-3 ? blurredField[i] / blurredWeight[i] : 0;
        // The body's light at each pixel: the original render's luminance over the body color's.
        // It rises smoothly into every highlight, where the stored shade dips (the light source
        // body clips toward white there), so a new body color shows no blotches.
        const bodyBase = median(rgba, solid(PART.body)) ?? linear('#9CC8F5');
        const bodyLuma = Math.max(1e-3, 0.2126 * bodyBase[0] + 0.7152 * bodyBase[1] + 0.0722 * bodyBase[2]);
        const light = new Float32Array(n);
        for (let i = 0; i < n; i++) {
            if (!rgba[i * 4 + 3]) continue;
            light[i] = top[i] === PART.body
                ? (0.2126 * TO_LINEAR[rgba[i * 4]] + 0.7152 * TO_LINEAR[rgba[i * 4 + 1]] + 0.0722 * TO_LINEAR[rgba[i * 4 + 2]]) / bodyLuma
                : bodyShade[i] + bodyShine[i] / bodyLuma;
        }
        const ringBox = box(PART.ring);
        return { width, height, rgba, top, cover, shade, shine, bodyShade, bodyShine, softShine, light, head: box(PART.headset),
            ringSpan: ringBox ? [ringBox.left, Math.max(ringBox.left + 1, ringBox.right)] : [0, width],
            base: { body: bodyBase, eyes: median(rgba, solid(PART.eyes)), bead: median(rgba, solid(PART.bead)),
                pad: median(rgba, solid(PART.pad)), ring } };
    }

    // Colors one analyzed expression with a look; returns straight RGBA pixels.
    function compose(art, look, out = new Uint8ClampedArray(art.rgba.length)) {
        const parts = resolve(look), { rgba, width, base } = art;
        const source = Object.fromEntries(PARTS.map(part => [part, parts[part].key === SOURCE_LOOK[part]]));
        if (PARTS.every(part => source[part])) { out.set(rgba); return out; }
        const tint = {
            body: source.body ? base.body : linear(parts.body.color), eyes: source.eyes ? base.eyes : linear(parts.eyes.color),
            bead: source.ring ? base.bead : linear(parts.ring.color), pad: base.pad ?? linear('#E6E9EE')
        };
        const stops = (parts.ring.stops ?? [parts.ring.color]).map(linear);
        const [left, right] = art.ringSpan;
        // Darker bodies keep only the crisp part of each highlight, like glossy dark vinyl.
        const luma = c => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
        const keepSoft = source.body ? 1 : Math.min(1, Math.max(0.12, luma(tint.body) / Math.max(luma(base.body), 1e-3)));
        const ringAt = x => {
            if (source.ring) return base.ring[Math.floor(x / RING_BIN)];
            if (stops.length === 1) return stops[0];
            const t = Math.min(1, Math.max(0, (x - left) / (right - left))) * (stops.length - 1), k = Math.min(stops.length - 2, Math.floor(t)), f = t - k;
            return [0, 1, 2].map(c => stops[k][c] + (stops[k + 1][c] - stops[k][c]) * f);
        };
        // A part's linear color from its shade and highlight; eyes in a new color shade more softly.
        let i = 0;
        function layer(id, d, s, x, into) {
            // The headset is always the white it was rendered in: its stored shade is its brightness.
            if (id === PART.headset) { into[0] = into[1] = into[2] = d; return into; }
            // The body follows the render's own light; darker colors add back only the crisp part
            // of each highlight (a small floor hides faint mottling), like glossy dark vinyl.
            if (id === PART.body) {
                const gloss = Math.max(0, s - art.softShine[i] - 0.03) * (1 - keepSoft);
                for (let c = 0; c < 3; c++) into[c] = tint.body[c] * art.light[i] + gloss;
                return into;
            }
            const color = id === PART.ring ? ringAt(x) : id === PART.bead ? tint.bead : id === PART.eyes ? tint.eyes : id === PART.pad ? tint.pad : tint.body;
            const k = id === PART.eyes && !source.eyes ? d + (1 - d) * 0.45 : d;
            for (let c = 0; c < 3; c++) into[c] = color[c] * k + s;
            return into;
        }
        const over = [0, 0, 0], under = [0, 0, 0];
        for (i = 0; i < art.top.length; i++) {
            const o = i * 4, alpha = rgba[o + 3];
            out[o + 3] = alpha;
            if (!alpha) { out[o] = out[o + 1] = out[o + 2] = 0; continue; }
            const id = art.top[i], x = i % width;
            // Unchanged parts keep their original pixels; only changed parts and their edges are redrawn.
            const unchanged = id === PART.body || !id ? source.body
                : (id === PART.pad || source[OWNER[id]]) && (art.cover[i] >= 1 || source.body);
            if (unchanged) { out[o] = rgba[o]; out[o + 1] = rgba[o + 1]; out[o + 2] = rgba[o + 2]; continue; }
            if (id === PART.body || !id) layer(PART.body, art.shade[i], art.shine[i], x, over);
            else {
                layer(id, art.shade[i], art.shine[i], x, over);
                const amount = art.cover[i];
                if (amount < 1) {
                    layer(PART.body, art.bodyShade[i], art.bodyShine[i], x, under);
                    for (let c = 0; c < 3; c++) over[c] = over[c] * amount + under[c] * (1 - amount);
                }
            }
            for (let c = 0; c < 3; c++) out[o + c] = TO_SRGB[Math.round(Math.min(1, Math.max(0, over[c])) * 4095)];
        }
        return out;
    }

    // Decoded and analyzed atlases (one per expression and blink frame), shared by every rig. An
    // analysis holds about 14 MB and each rig keeps the frames it composed, so only the most
    // recently used few are kept; another is decoded again when a new look needs it. With the art
    // worker they live in the worker; this cache serves only the in-window fallback.
    const ART_KEEP = 4, artCache = new Map();
    function remember(cache, name, value) {
        cache.delete(name); cache.set(name, value);
        while (cache.size > ART_KEEP) cache.delete(cache.keys().next().value);
        return value;
    }
    function loadArt(name) {
        let art = artCache.get(name);
        if (art) artCache.delete(name);
        else {
            art = new Promise((resolve, reject) => {
                const image = new Image();
                image.onload = () => {
                    try {
                        const canvas = document.createElement('canvas');
                        canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
                        const context = canvas.getContext('2d', { willReadFrequently: true });
                        context.drawImage(image, 0, 0);
                        resolve(analyze(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height));
                    } catch (error) { reject(error); }
                };
                image.onerror = () => reject(new Error(`Could not load the Aro art: ${name}`));
                image.src = `${ART_PATH}${name}.png`;
            }).catch((error) => { if (artCache.get(name) === art) artCache.delete(name); throw error; });
        }
        return remember(artCache, name, art);
    }

    // The art worker: this same file in a dedicated worker, so analysis (about 100 ms per atlas)
    // and recoloring never block the window. The window decodes each atlas to an ImageBitmap and
    // hands it over once; the worker keeps the analysis and answers each frame request with the
    // composed pixels. Without a worker (tests, a failed start) the window does the same work.
    let worker = null, nextRequest = 0;
    const requests = new Map(), supplying = new Map();
    function artWorker() {
        if (worker === null) {
            try {
                worker = SCRIPT_URL && typeof Worker === 'function' && typeof createImageBitmap === 'function' ? new Worker(SCRIPT_URL) : false;
            } catch { worker = false; }
            if (worker) {
                worker.onmessage = ({ data }) => { const done = requests.get(data.id); requests.delete(data.id); done?.(data); };
                worker.onerror = () => { worker.terminate(); worker = false; for (const done of requests.values()) done({ failed: true }); requests.clear(); };
            }
        }
        return worker || null;
    }
    function ask(message, transfer = []) {
        return new Promise(resolve => { const id = ++nextRequest; requests.set(id, resolve); worker.postMessage({ id, ...message }, transfer); });
    }
    // Decodes one atlas to a bitmap and gives it to the worker; concurrent requests share one.
    function supply(name) {
        if (!supplying.has(name)) {
            supplying.set(name, new Promise((resolve, reject) => {
                const image = new Image();
                image.onload = () => createImageBitmap(image).then(resolve, reject);
                image.onerror = () => reject(new Error(`Could not load the Aro art: ${name}`));
                image.src = `${ART_PATH}${name}.png`;
            }).then(bitmap => ask({ name, bitmap }, [bitmap])).finally(() => supplying.delete(name)));
        }
        return supplying.get(name);
    }
    // One composed frame for a look: { pixels, width, height, head, frame: [full width, full height] }.
    // From the worker it is `fitted` for a figure shown `size` pixels high (0: as composed).
    async function composeFrame(name, look, size = 0) {
        const plain = look ? Object.fromEntries(PARTS.map(part => [part, look[part]])) : null;
        for (let attempt = 0; attempt < 3 && artWorker(); attempt++) {
            const reply = await ask({ name, look: plain, size });
            if (reply.frame) return reply.frame;
            if (reply.error) throw new Error(reply.error);
            if (reply.missing) await supply(name);
        }
        const art = await loadArt(name);
        return { pixels: compose(art, look), width: art.width, height: art.height, head: art.head, frame: [art.width, art.height] };
    }
    // Smooths a frame for a figure shown `size` pixels high (worker only): resampled down to that size
    // with high quality and back up to the full frame. The canvas keeps its full size, and the window
    // then shrinks a frame with no detail finer than its pixels, so it does not alias.
    function soften(pixels, width, height, size) {
        if (!size || size >= height) return { pixels, width, height, fitted: true };
        const smooth = (canvas) => { const context = canvas.getContext('2d', { willReadFrequently: true }); context.imageSmoothingEnabled = true; context.imageSmoothingQuality = 'high'; return context; };
        const full = new OffscreenCanvas(width, height), small = new OffscreenCanvas(Math.max(1, Math.round(width * size / height)), size);
        smooth(full).putImageData(new ImageData(pixels, width, height), 0, 0);
        smooth(small).drawImage(full, 0, 0, small.width, small.height);
        const back = smooth(full); back.clearRect(0, 0, width, height); back.drawImage(small, 0, 0, width, height);
        return { pixels: back.getImageData(0, 0, width, height).data, width, height, fitted: true };
    }
    // Worker side: store a handed-over atlas, or compose a frame from a stored one.
    const workerArt = new Map();
    function serve({ data: { id, name, look, size, bitmap } }) {
        try {
            if (bitmap) {
                const canvas = new OffscreenCanvas(bitmap.width, bitmap.height), context = canvas.getContext('2d', { willReadFrequently: true });
                context.drawImage(bitmap, 0, 0); bitmap.close();
                remember(workerArt, name, analyze(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height));
                self.postMessage({ id, stored: true });
                return;
            }
            const art = workerArt.get(name);
            if (!art) { self.postMessage({ id, missing: true }); return; }
            remember(workerArt, name, art);
            const shown = soften(compose(art, look), art.width, art.height, size);
            self.postMessage({ id, frame: { ...shown, head: art.head, frame: [art.width, art.height] } }, [shown.pixels.buffer]);
        } catch (error) { self.postMessage({ id, error: String(error?.message ?? error) }); }
    }

    // Small 2D accents beside the head, like the expression sheet: sparkles, surprise lines, z's.
    function drawExtras(target, expression, head) {
        if (!head) { target.replaceChildren(); return; }
        const { left, right, top } = head;
        const star = (x, y, s) => node('path', { fill: '#FFC94D', d: `M${x},${y - s} Q${x + s * 0.18},${y - s * 0.18} ${x + s},${y} `
            + `Q${x + s * 0.18},${y + s * 0.18} ${x},${y + s} Q${x - s * 0.18},${y + s * 0.18} ${x - s},${y} Q${x - s * 0.18},${y - s * 0.18} ${x},${y - s} Z` });
        const line = (x1, y1, x2, y2) => node('path', { d: `M${x1},${y1} L${x2},${y2}`, stroke: '#8A93A3', 'stroke-width': 8, 'stroke-linecap': 'round', fill: 'none' });
        const z = (x, y, size) => { const text = node('text', { x, y, fill: '#8A93A3', 'font-family': 'Inter, Arial, sans-serif', 'font-weight': 700, 'font-size': size }); text.textContent = 'z'; return text; };
        const extras = {
            excited: () => [star(left - 18, top + 70, 20), star(right + 14, top + 20, 24), star(right + 34, top + 120, 15)],
            surprised: () => [line(left - 8, top + 64, left - 30, top + 40), line(left - 14, top + 96, left - 44, top + 90), line(left + 18, top + 34, left + 10, top + 6)],
            sleepy: () => [z(right + 4, top + 70, 46), z(right + 40, top + 24, 30)]
        }[expression];
        target.replaceChildren(...(extras ? extras() : []));
    }

    // A recolorable Aro. Returns { element, ready, set, prepare, destroy }; set() takes appearance
    // and/or expression, prepare() composes an expression for the current look without showing it.
    // fit: each frame is smoothed for the size the figure is shown at (device pixels) in the art
    // worker, and drawn again when the window is resized, because a small figure (80 px) scaled down
    // from the full frame by the compositor looks jagged. Without it frames are drawn as composed.
    function create(container, { appearance = null, expression = 'neutral', label = 'Your Aro', fit = false } = {}) {
        const element = document.createElement('div');
        element.className = 'aro-figure';
        element.setAttribute('role', 'img');
        const breath = document.createElement('div'); breath.className = 'aro-breath';
        const canvas = document.createElement('canvas'); canvas.className = 'aro-canvas';
        const blink = document.createElement('canvas'); blink.className = 'aro-blink'; blink.hidden = true;
        const extras = node('svg', { class: 'aro-extras', 'aria-hidden': 'true' });
        breath.append(canvas, blink, extras);
        const shadow = document.createElement('div'); shadow.className = 'aro-shadow';
        element.append(shadow, breath);
        container.appendChild(element);
        const state = { appearance, expression, token: 0 };
        const valid = value => (EYES[value] ? value : 'neutral');
        // Composed frames per expression and look (about 1.7 MB each), most recently used last, so
        // a pose seen before repaints without its atlas.
        const painted = new Map();
        // fit: the height the canvases are shown at, in device pixels (0 before layout or while hidden).
        const measure = () => (fit ? Math.round((canvas.clientHeight || 0) * (window.devicePixelRatio || 1)) : 0);
        async function frame(name, look, size = measure()) {
            const key = `${name}|${PARTS.map(part => find(part, look?.[part]).key).join('|')}|${size}`;
            let entry = painted.get(key);
            if (!entry) {
                const made = await composeFrame(name, look, size);
                entry = painted.get(key) ?? made;
            }
            painted.delete(key); painted.set(key, entry);
            if (painted.size > PAINTED_KEEP) painted.delete(painted.keys().next().value);
            return entry;
        }
        // A frame from the worker is copied as is; a full frame composed in the window (no worker)
        // is resampled to the shown size here instead.
        let shownSize = 0, staging = null;
        function paint(target, entry, size) {
            const height = size > 0 && !entry.fitted ? Math.min(entry.height, size) : entry.height;
            if (height === entry.height) {
                target.width = entry.width; target.height = entry.height;
                target.getContext('2d').putImageData(new ImageData(entry.pixels, entry.width, entry.height), 0, 0);
                return;
            }
            staging ??= document.createElement('canvas');
            staging.width = entry.width; staging.height = entry.height;
            staging.getContext('2d').putImageData(new ImageData(entry.pixels, entry.width, entry.height), 0, 0);
            target.width = Math.max(1, Math.round(entry.width * height / entry.height)); target.height = height;
            const context = target.getContext('2d');
            context.imageSmoothingEnabled = true; context.imageSmoothingQuality = 'high';
            context.drawImage(staging, 0, 0, target.width, target.height);
            staging.width = staging.height = 0;
        }
        // A new shown size (window resize across a layout breakpoint) draws the frames again.
        if (fit) window.addEventListener('resize', () => { if (measure() !== shownSize) void render(); });
        async function render() {
            const token = ++state.token, name = valid(state.expression), look = state.appearance;
            element.dataset.expression = name;
            element.setAttribute('aria-label', `${label}: ${describe(look)}`);
            // 'true' means the current look and expression are on screen; frames arrive asynchronously.
            element.dataset.ready = 'false';
            try {
                const size = measure(), open = await frame(name, look, size);
                if (token !== state.token) return;
                extras.setAttribute('viewBox', `0 0 ${open.frame[0]} ${open.frame[1]}`);
                drawExtras(extras, name, open.head);
                paint(canvas, open, size); shownSize = size;
                const closed = BLINKING.has(name) ? await frame(`${name}-blink`, look, size).catch(() => null) : null;
                if (token !== state.token) return;
                if (closed) paint(blink, closed, size);
                blink.hidden = !closed;
                element.dataset.ready = 'true';
            } catch {
                if (token === state.token) element.dataset.ready = 'error';
            }
        }
        const ready = render();
        return {
            element,
            ready,
            set(next = {}) {
                if (Object.hasOwn(next, 'appearance')) state.appearance = next.appearance;
                if (Object.hasOwn(next, 'expression')) state.expression = next.expression;
                return render();
            },
            prepare(next) {
                const name = valid(next), look = state.appearance, size = measure();
                return frame(name, look, size).then(() => (BLINKING.has(name) ? frame(`${name}-blink`, look, size) : null)).then(() => undefined);
            },
            destroy() { state.token++; element.remove(); }
        };
    }
    if (typeof window === 'undefined') { self.onmessage = serve; return; }
    window.AroRig = Object.freeze({ PALETTE, PARTS, CHOOSABLE, EXPRESSIONS, EYES, PART, SOURCE_LOOK, ART_PATH, isCustom, find, resolve,
        contrast, lowEyeContrast, describe, analyze, compose, create });
})();
