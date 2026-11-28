(() => {
    // Aro's view: the blocks round Aro with the shapes and textures of the player's own Minecraft
    // (src/companion/aro-view.js and aro-view-worker.cjs), lit the way Minecraft lights a block face
    // (top brightest, bottom darkest, corners darker next to other blocks) and by the game's own
    // light values, so night and caves are dark. Players wear their skin; mobs keep their shapes, and
    // walk, swing their arm, crouch and sleep as the game animates them, with what they hold in hand;
    // items dropped on the ground bob and spin as the game draws them. A block that breaks flies apart
    // in fragments and a block being mined gives off dust, as the game's block particles do.
    // Room for the most parts one entity model has (the spider's 11: head, neck, body and eight legs,
    // MODELS below; a piglin's 8 and its two hands, 10); a model with more is drawn as the plain box, and
    // hands past the room hold nothing. Each part's pose is a mat3 and a vec3 per
    // draw: 12 parts take 48 of the 128 vertex uniform vectors every WebGL implementation has, the rest of
    // the shader 7.
    const MAX_PARTS = 12;
    const vertexSource = `
        attribute vec3 position;
        attribute vec2 uv;
        attribute vec4 color;
        attribute vec2 light;
        attribute float part;
        uniform vec3 eye, right, up, forward, offset;
        uniform mat3 bend[${MAX_PARTS}];
        uniform vec3 shift[${MAX_PARTS}];
        uniform vec2 scale;
        uniform vec2 clip;
        varying vec2 vUv;
        varying vec4 vColor;
        varying vec2 vLight;
        varying float reach;
        void main() {
            vec3 point = position;
            // A vertex of an entity model moves with its part (0 and up): the part's turn about its pivot,
            // the head's look and the body's facing, set per actor and frame (poseActor). Terrain and crack
            // marks have no part (-1) and stay where they are.
            if (part > -.5) {
                int index = int(part + .5);
                point = bend[index] * point + shift[index];
            }
            vec3 delta = point + offset - eye;
            float depth = dot(delta, forward);
            reach = length(delta);
            vUv = uv;
            vColor = color;
            vLight = light;
            // Perspective projection, near plane .07 blocks and far plane twice the view's reach (clip, set
            // per frame: 48 blocks at today's reach of 24).
            gl_Position = vec4(dot(delta, right) * scale.x, dot(delta, up) * scale.y,
                depth * clip.x - clip.y, depth);
        }
    `;
    const fragmentSource = `
        precision mediump float;
        varying vec2 vUv;
        varying vec4 vColor;
        varying vec2 vLight;
        varying float reach;
        uniform sampler2D image;
        uniform vec3 fog;
        uniform float cutoff;
        uniform float blended;
        uniform float darken;
        uniform float ambient;
        uniform float lift;
        uniform float crumble;
        uniform vec2 fogRange;
        void main() {
            vec4 texel = texture2D(image, vUv) * vColor;
            if (texel.a < cutoff) discard;
            // Aro's view holds the blocks within the frame's reach of Aro (aro-view.js); fog closes it off
            // before the edge, as a short render distance does in Minecraft (fogRange, set per frame).
            float fogged = smoothstep(fogRange.x, fogRange.y, reach);
            if (crumble > .5) {
                // A crack mark multiplies the lit, fogged block under it by twice its colour (the blend in
                // drawMarks), so mid-grey changes nothing. Light or the fog colour here would light the block
                // twice or paint a bright patch in the fog: the mark fades to mid-grey instead.
                gl_FragColor = vec4(mix(texel.rgb, vec3(.5), fogged), 1.0);
            } else {
                // Minecraft's light: the sky light less what night takes away, or the block light if
                // brighter, on its brightness curve at the default brightness setting.
                float level = max(vLight.x - darken, vLight.y) / 15.0;
                float lit = level / (4.0 - 3.0 * level);
                lit = max(mix(lit, 1.0 - pow(1.0 - lit, 4.0), .5), ambient);
                // The game's own curve leaves a cave with no light almost black, and in a window this small
                // nothing of what Aro sees there could be made out (owner, 2026-11-13). Nothing is drawn
                // darker than the lift; whatever the game lights brighter than that keeps its own brightness,
                // so daylight, shade and torchlight look as before. What was raised turns a little blue, the
                // more the further it was raised, so the place still reads as dark.
                float raised = clamp((lift - lit) / max(lift, .001), 0.0, 1.0);
                vec3 shade = max(lit, lift) * mix(vec3(1.0), vec3(.82, .9, 1.0), raised);
                // Leaves and plants are cut out, not see-through: only water and stained glass blend.
                gl_FragColor = vec4(mix(texel.rgb * shade, fog, fogged), blended > .5 ? texel.a : 1.0);
            }
        }
    `;
    const { STRIDE, UNKNOWN, ATLAS, TILE, PER_ROW, CUBE, SECTION, CELLS, TINTS, fallbackColor, pushQuad, sectionKey, validSection } = globalThis.voxelGeometry;
    const CRACK_TEXTURE = (stage) => `block/destroy_stage_${stage}`;
    // Terrain arrives as 16-block sections (aro-view.js); each has its own mesh and GPU buffers, so a
    // block change or a newly read section costs one section's work, not the whole view's.
    // Two mesh jobs in flight: the worker is one thread, and with the next job already queued it starts
    // it the moment it finishes one instead of idling for a round trip through this thread. More would
    // only queue there, and a block change waits behind every queued job: with two it waits for at most
    // two section meshes (the whole 49 x 49 x 41 box, about 48 sections, took 160 ms, so a few ms each).
    const MESH_JOBS = 2;
    // At most 1 MiB of vertices goes to the GPU per drawn frame, the rest the next frame. A section's
    // mesh is about 100 KB (the box's 4.9 MB over its 48 sections), so the first scene takes about five
    // frames and reach 48 (21.8 MB) about twenty-two, while copying 1 MiB stays well under a millisecond
    // of the 16.7 ms frame. A larger section still goes alone in its frame rather than never.
    const UPLOAD_BYTES = 1 << 20;
    // A frame without a reach (an older sampler) covers today's 24 blocks.
    const DEFAULT_REACH = 24, NEAR = .07;
    const NEIGHBOURS = [];
    for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        if (dx || dy || dz) NEIGHBOURS.push([dx, dy, dz]);
    }
    const NONE = Object.freeze([]);
    const BLOCK_ATTRIBUTES = ['position', 'uv', 'color', 'light'];
    // Crack marks (aro-view.js `marks`): at most as many as the sampler sends (MAX_MARKS there), each a
    // cell near the frame's origin (the view's box is about 2 x 24 + 32 blocks across; anything far past
    // that is not a mark of this view), and a few dozen of their meshes kept for reuse.
    const MAX_MARKS = 8, MARK_RANGE = 512, MARK_MESHES = 32;
    // Simple view has no crack textures: a block being mined darkens evenly, 5% more per stage (95% of its
    // brightness at stage 0, half at stage 9). Subtle at first, clear just before it breaks; no owner spec.
    const SIMPLE_DARKEN = .05;
    const FLUID_TEXTURES = new Set(['block/water_still', 'block/lava_still']);
    // Block particles: the fragments of a block that broke (aro-view.js `bursts`) and the dust off a block
    // being mined (its `marks`), as the game's TerrainParticle draws them. They live only in this window,
    // never in the engine's process. The game moves particles once a tick and draws them between ticks.
    const PARTICLE_TICK_MS = 50;
    // Every live particle goes into one vertex buffer rewritten each drawn frame, the one per-frame upload
    // in the view: at most 256 quads (four whole blocks' 64 fragments; the game allows 16,384), six
    // vertices of STRIDE (11) floats each, 256 x 6 x 11 x 4 = 67,584 bytes. When more come, the oldest go.
    const MAX_PARTICLES = 256;
    // The bursts one frame may carry (MAX_BURSTS in aro-view.js).
    const MAX_BURSTS = 16;
    // Dust: one hit particle per block being mined every 200 ms. The game's client adds one every tick, and
    // only for its own player's mining (MultiPlayerGameMode.continueDestroyBlock -> ParticleEngine.crack);
    // here anyone's mining shows it, at a fifth of that rate, once per arm swing of a miner (a swing
    // restarts every four ticks): dust off the face, not a fountain. No owner spec for the rate.
    const DUST_MS = 200;
    // Nothing is left once every particle has outlived the longest lifetime (40 ticks) plus the tick that
    // removes it, so a long pause between draws never runs more ticks than this.
    const MAX_PARTICLE_TICKS = 41;
    // One particle's floats: where it is and where it was a tick ago, its speed, its age and lifetime in
    // ticks, half its size (quadSize), the corner of its texture piece in atlas texels, its colour, and the
    // cell of the block it came from (for its light).
    const P_X = 0, P_XO = 3, P_D = 6, P_AGE = 9, P_LIFE = 10, P_SIZE = 11, P_U = 12, P_V = 13, P_RGB = 14, P_CELL = 17, P_FLOATS = 20;
    // A particle's six vertices: its square's corners in camera right and up, two triangles.
    const PARTICLE_CORNERS = [[-1, -1], [-1, 1], [1, 1], [-1, -1], [1, 1], [1, -1]];
    // The faces a mark's `face` names (aro-view.js, the game's Direction order: down, up, north, south, west,
    // east): the axis each lies across and whether it is the box's far (1) or near (0) side on that axis.
    const FACE_AXIS = [1, 1, 2, 2, 0, 0], FACE_FAR = [0, 1, 0, 1, 0, 1];
    // One mark's vertices, local to its cell: the faces of the shape the mesher draws for that block (a
    // plain cube for a box), so stairs, slabs and fences crack on their real faces. Water a waterlogged
    // block stands in is left out, as Minecraft cracks only the block's own model. The texture is laid on
    // each face along the face's own axes, as Minecraft projects it (SheetedDecalTextureGenerator), not
    // through the model's UVs. `slot`: the stage's atlas tile, 0 (white) in Simple view, coloured by `tint`.
    // Returns null for a block the mesher draws nothing for.
    function markVertices(def, slot, tint) {
        const faces = def.box ? CUBE.map((face) => face.p)
            : (Array.isArray(def.quads) ? def.quads : NONE).filter((quad) => !FLUID_TEXTURES.has(quad.tex) && quad.p?.length === 12)
                .map((quad) => [0, 1, 2, 3].map((i) => [quad.p[i * 3], quad.p[i * 3 + 1], quad.p[i * 3 + 2]]));
        if (!faces.length) return null;
        const out = [], tx = (slot % PER_ROW) * TILE, ty = Math.floor(slot / PER_ROW) * TILE;
        const texel = (value, base) => (base + Math.min(15.98, Math.max(.02, value * TILE))) / ATLAS;
        const light = [[15, 0], [15, 0], [15, 0], [15, 0]], shade = [1, 1, 1, 1];
        for (const points of faces) {
            // The face's normal (the reader winds faces clockwise seen from outside: e2 x e1) picks the axes.
            const e1 = points[1].map((v, i) => v - points[0][i]), e2 = points[3].map((v, i) => v - points[0][i]);
            const n = [e2[1] * e1[2] - e2[2] * e1[1], e2[2] * e1[0] - e2[0] * e1[2], e2[0] * e1[1] - e2[1] * e1[0]].map(Math.abs);
            const axis = n[1] >= n[0] && n[1] >= n[2] ? 1 : n[0] >= n[2] ? 0 : 2;
            const uvs = points.map(([x, y, z]) => axis === 1 ? [texel(x, tx), texel(z, ty)]
                : axis === 0 ? [texel(z, tx), texel(1 - y, ty)] : [texel(x, tx), texel(1 - y, ty)]);
            pushQuad(out, points, uvs, shade, tint, light);
        }
        return new Float32Array(out);
    }
    const validKey = (key) => Array.isArray(key) && key.length === 3 && validSection(key[0], key[1], key[2]);
    // Typed arrays from another realm (IPC, tests) fail instanceof; their tag does not.
    function typed(value, Type, length) {
        if (!value || value.length !== length || !(Array.isArray(value) || ArrayBuffer.isView(value))) return null;
        return Object.prototype.toString.call(value) === `[object ${Type.name}]` ? value : Type.from(value);
    }
    // The sky behind the canvas (mini.css) fades to its horizon colour; fog uses the same. The
    // overworld's sky darkens with the night; the nether and the end keep theirs, and a dim light
    // (ambient) where no light reaches, as the game does. `lift` is the view's own: the least brightness
    // anything in the overworld is drawn at (see the shader). .3 is what the nether's dimmest place already
    // has here, so a cave is as readable as the nether; the nether and the end need none.
    const SKY = {
        overworld: { day: [[.47, .65, 1], [.765, .851, 1]], night: [[.02, .025, .06], [.04, .05, .09]], ambient: .04, lift: .3 },
        nether: { day: [[.23, .08, .08], [.353, .149, .125]], ambient: .3, lift: 0 },
        end: { day: [[.07, .06, .11], [.165, .137, .251]], ambient: .35, lift: 0 }
    };
    // A sheep's wool in each of the sixteen colours, as the game tints it.
    const WOOL = [0xf9fffe, 0xf9801d, 0xc74ebd, 0x3ab3da, 0xfed83d, 0x80c71f, 0xf38baa, 0x474f52,
        0x9d9d97, 0x169c9c, 0x8932b8, 0x3c44aa, 0x835432, 0x5e7c16, 0xb02e26, 0x1d1d21];
    // An entity's eyes at this share of its height: Minecraft's default eye height (EntityDimensions, 0.85).
    // A player's are at 0.9 (1.62 of 1.8); the light needs only a cell inside the body, not the exact one.
    const EYE = .85;
    // A player's standing eye height, which the game pulls a sleeping player towards the foot of the bed by.
    const PLAYER_EYE = 1.62;
    // A bed's facing (block state `facing`: from its foot to its head) as [x, z] in the world.
    const BEDS = { north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] };

    // Entity models, written as in Minecraft Java's model code so each can be checked against it: a
    // part has a pivot, a rotation [x, y, z] and boxes (texture offset u v, corner x y z, size w h d).
    // Java's model space: y grows downwards, the feet at y 24, the front towards -z, +x the entity's
    // left. Box options: grow (Java's CubeDeformation) and mirror (a mirrored texture). A part's `role`
    // names it as Java's model does (rightArm, leftHindLeg...), for the animations below; `rot` is the
    // rotation it rests at, which Java's setupAnim starts from.
    const box = (u, v, x, y, z, w, h, d, options = {}) => ({ u, v, x, y, z, w, h, d, ...options });
    const part = (pivot, boxes, options = {}) => ({ pivot, boxes, rot: [0, 0, 0], ...options });
    // Four legs in QuadrupedModel's order: right hind, left hind, right front, left front (+z is the back).
    const QUAD_ROLES = ['rightHindLeg', 'leftHindLeg', 'rightFrontLeg', 'leftFrontLeg'];
    const legs = (cube, pivots, grow = 0) => pivots.map((pivot, i) => part(pivot, [{ ...cube, grow }], { role: QUAD_ROLES[i] }));
    const HALF_PI = Math.PI / 2;
    function humanoid({ tall = true, slim = false, arms = 0, overlays = tall, head = null } = {}) {
        const arm = slim ? 3 : 4, layer = (list) => overlays ? list : [];
        return [
            part([0, 0, 0], head ?? [box(0, 0, -4, -8, -4, 8, 8, 8), box(32, 0, -4, -8, -4, 8, 8, 8, { grow: .5 })], { head: true, role: 'head' }),
            part([0, 0, 0], [box(16, 16, -4, 0, -2, 8, 12, 4), ...layer([box(16, 32, -4, 0, -2, 8, 12, 4, { grow: .25 })])], { role: 'body' }),
            part([-5, 2, 0], [box(40, 16, slim ? -2 : -3, -2, -2, arm, 12, 4),
                ...layer([box(40, 32, slim ? -2 : -3, -2, -2, arm, 12, 4, { grow: .25 })])], { rot: [arms, 0, 0], role: 'rightArm' }),
            part([5, 2, 0], tall ? [box(32, 48, -1, -2, -2, arm, 12, 4), ...layer([box(48, 48, -1, -2, -2, arm, 12, 4, { grow: .25 })])]
                : [box(40, 16, -1, -2, -2, 4, 12, 4, { mirror: true })], { rot: [arms, 0, 0], role: 'leftArm' }),
            part([-1.9, 12, 0], [box(0, 16, -2, 0, -2, 4, 12, 4), ...layer([box(0, 32, -2, 0, -2, 4, 12, 4, { grow: .25 })])], { role: 'rightLeg' }),
            part([1.9, 12, 0], tall ? [box(16, 48, -2, 0, -2, 4, 12, 4), ...layer([box(0, 48, -2, 0, -2, 4, 12, 4, { grow: .25 })])]
                : [box(0, 16, -2, 0, -2, 4, 12, 4, { mirror: true })], { role: 'leftLeg' })
        ];
    }
    const QUAD_LEGS = { cow: [[-4, 12, 7], [4, 12, 7], [-4, 12, -6], [4, 12, -6]], pig: [[-3, 18, 7], [3, 18, 7], [-3, 18, -5], [3, 18, -5]],
        sheep: [[-3, 12, 7], [3, 12, 7], [-3, 12, -5], [3, 12, -5]] };
    // SpiderModel's legs, hind to front, right before left.
    const SPIDER_ROLES = ['rightHindLeg', 'leftHindLeg', 'rightMiddleHindLeg', 'leftMiddleHindLeg',
        'rightMiddleFrontLeg', 'leftMiddleFrontLeg', 'rightFrontLeg', 'leftFrontLeg'];
    // Where a model holds items, as the game's item layers place them: per hand the part whose pose the
    // item takes (`role`), how far the point the item turns about lies from that part's pivot in Java model
    // pixels (`at`), the layer's own steps from there in Java's PoseStack order (t: move, in blocks; rx, ry,
    // rz: turn about x, y, z, in degrees), and the item's display transform it uses (`context`: right, left
    // or ground; `left` mirrors it as the game does in the left hand, ItemTransform.apply).
    // ItemInHandLayer.renderArmWithItem: the hand, then a quarter turn back about x, a half turn about y and
    // 1/16 outwards, 2/16 down, 10/16 forwards. HumanoidModel.translateToHand turns about the arm's pivot;
    // PlayerModel with slim arms moves that point half a pixel towards the body first, SkeletonModel one.
    const handSteps = (left) => [['rx', -90], ['ry', 180], ['t', (left ? -1 : 1) / 16, .125, -.625]];
    const armHands = (at = 0) => ({
        mainHand: { role: 'rightArm', at: [at, 0, 0], steps: handSteps(false), context: 'right' },
        offHand: { role: 'leftArm', at: [-at, 0, 0], steps: handSteps(true), context: 'left', left: true }
    });
    // CrossedArmsItemLayer: an item in front of the crossed arms, upside down, drawn as an item on the
    // ground is; it hangs from the model's root (the body here, which neither turns nor moves).
    const crossedArms = [['t', 0, .4, -.4], ['rx', 180]];
    // WitchItemLayer: a witch holds a potion at her nose (head and nose, then these steps, then the crossed
    // arms' own), anything else as a villager does.
    const witchPotion = [['t', 1 / 16, .25, 0], ['rz', 180], ['rx', 140], ['rz', 10], ['t', 0, -.4, .4], ...crossedArms];
    // Each returns { scale, parts, layer, animation, hands }: scale on top of Minecraft's 1/16 block per
    // model pixel; animation names its setupAnim in ANIMATIONS (none: the model keeps still). A layer's parts
    // have the roles and pivots of `parts`, and move with them. `hands` (above): where it holds items;
    // `itemArms`: the arm holding one is raised as a player's is (ArmPose.ITEM, humanoidAnimation).
    const MODELS = {
        humanoid: ({ slim, tall }) => ({ scale: .9375, animation: 'humanoid', parts: humanoid({ slim, tall }), hands: armHands(slim ? .5 : 0), itemArms: true }),
        zombie: ({ tall }) => ({ animation: 'zombie', parts: humanoid({ tall, arms: -HALF_PI }), hands: armHands() }),
        skeleton: () => ({ animation: 'humanoid', hands: armHands(1), parts: [
            part([0, 0, 0], [box(0, 0, -4, -8, -4, 8, 8, 8), box(32, 0, -4, -8, -4, 8, 8, 8, { grow: .5 })], { head: true, role: 'head' }),
            part([0, 0, 0], [box(16, 16, -4, 0, -2, 8, 12, 4)], { role: 'body' }),
            part([-5, 2, 0], [box(40, 16, -1, -2, -1, 2, 12, 2)], { role: 'rightArm' }),
            part([5, 2, 0], [box(40, 16, -1, -2, -1, 2, 12, 2, { mirror: true })], { role: 'leftArm' }),
            part([-2, 12, 0], [box(0, 16, -1, 0, -1, 2, 12, 2)], { role: 'rightLeg' }),
            part([2, 12, 0], [box(0, 16, -1, 0, -1, 2, 12, 2, { mirror: true })], { role: 'leftLeg' })
        ] }),
        creeper: () => ({ animation: 'quadruped', parts: [
            part([0, 6, 0], [box(0, 0, -4, -8, -4, 8, 8, 8)], { head: true }),
            part([0, 6, 0], [box(16, 16, -4, 0, -2, 8, 12, 4)]),
            ...legs(box(0, 16, -2, 0, -2, 4, 6, 4), [[-2, 18, 4], [2, 18, 4], [-2, 18, -4], [2, 18, -4]])
        ] }),
        // From 1.21.5 the cow's texture is 64 x 64 and its muzzle a box of its own.
        cow: ({ tall }) => ({ animation: 'quadruped', parts: [
            part([0, 4, -8], [box(0, 0, -4, -4, -6, 8, 8, 6), box(22, 0, -5, -5, -4, 1, 3, 1), box(22, 0, 4, -5, -4, 1, 3, 1),
                ...(tall ? [box(1, 33, -3, 1, -7, 6, 3, 1)] : [])], { head: true }),
            part([0, 5, 2], [box(18, 4, -6, -10, -7, 12, 18, 10), box(52, 0, -2, 2, -8, 4, 6, 1)], { rot: [HALF_PI, 0, 0] }),
            ...legs(box(0, 16, -2, 0, -2, 4, 12, 4), QUAD_LEGS.cow)
        ] }),
        pig: () => ({ animation: 'quadruped', parts: [
            part([0, 12, -6], [box(0, 0, -4, -4, -8, 8, 8, 8), box(16, 16, -2, 0, -9, 4, 3, 1)], { head: true }),
            part([0, 11, 2], [box(28, 8, -5, -10, -7, 10, 16, 8)], { rot: [HALF_PI, 0, 0] }),
            ...legs(box(0, 16, -2, 0, -2, 4, 6, 4), QUAD_LEGS.pig)
        ] }),
        sheep: () => ({
            animation: 'quadruped',
            parts: [
                part([0, 6, -8], [box(0, 0, -3, -4, -6, 6, 6, 8)], { head: true, role: 'head' }),
                part([0, 5, 2], [box(28, 8, -4, -10, -7, 8, 16, 6)], { rot: [HALF_PI, 0, 0], role: 'body' }),
                ...legs(box(0, 16, -2, 0, -2, 4, 12, 4), QUAD_LEGS.sheep)
            ],
            layer: [
                part([0, 6, -8], [box(0, 0, -3, -4, -4, 6, 6, 6, { grow: .6 })], { head: true, role: 'head' }),
                part([0, 5, 2], [box(28, 8, -4, -10, -7, 8, 16, 6, { grow: 1.75 })], { rot: [HALF_PI, 0, 0], role: 'body' }),
                ...legs(box(0, 16, -2, 0, -2, 4, 6, 4), QUAD_LEGS.sheep, .5)
            ]
        }),
        chicken: () => ({ animation: 'chicken', parts: [
            part([0, 15, -4], [box(0, 0, -2, -6, -2, 4, 6, 3), box(14, 0, -2, -4, -4, 4, 2, 2), box(14, 4, -1, -2, -3, 2, 2, 2)], { head: true }),
            part([0, 16, 0], [box(0, 9, -3, -4, -3, 6, 8, 6)], { rot: [HALF_PI, 0, 0] }),
            part([-2, 19, 1], [box(26, 0, -1, 0, -3, 3, 5, 3)], { role: 'rightLeg' }),
            part([1, 19, 1], [box(26, 0, -1, 0, -3, 3, 5, 3)], { role: 'leftLeg' }),
            part([-4, 13, 0], [box(24, 13, 0, 0, -3, 1, 4, 6)]), part([4, 13, 0], [box(24, 13, -1, 0, -3, 1, 4, 6)])
        ] }),
        spider: ({ name }) => {
            const q = Math.PI / 4, m = .58119464, e = .3926991;
            let next = 0;
            const leg = (x, z, yRot, zRot) => part([x, 15, z], [x < 0 ? box(18, 0, -15, -1, -1, 16, 2, 2)
                : box(18, 0, -1, -1, -1, 16, 2, 2, { mirror: true })], { rot: [0, yRot, zRot], role: SPIDER_ROLES[next++] });
            return { scale: name === 'cave_spider' ? .7 : 1, animation: 'spider', parts: [
                part([0, 15, -3], [box(32, 4, -4, -4, -8, 8, 8, 8)], { head: true }),
                part([0, 15, 0], [box(0, 0, -3, -3, -3, 6, 6, 6)]),
                part([0, 15, 9], [box(0, 12, -5, -4, -6, 10, 8, 12)]),
                leg(-4, 2, q, -q), leg(4, 2, -q, q), leg(-4, 1, e, -m), leg(4, 1, -e, m),
                leg(-4, 0, -e, -m), leg(4, 0, e, m), leg(-4, -1, -q, -q), leg(4, -1, q, q)
            ] };
        },
        enderman: () => ({ animation: 'enderman', parts: [
            part([0, -13, 0], [box(0, 0, -4, -8, -4, 8, 8, 8), box(0, 16, -4, -8, -4, 8, 8, 8, { grow: -.5 })], { head: true, role: 'head' }),
            part([0, -14, 0], [box(32, 16, -4, 0, -2, 8, 12, 4)], { role: 'body' }),
            part([-5, -12, 0], [box(56, 0, -1, -2, -1, 2, 30, 2)], { role: 'rightArm' }),
            part([5, -12, 0], [box(56, 0, -1, -2, -1, 2, 30, 2, { mirror: true })], { role: 'leftArm' }),
            part([-2, -5, 0], [box(56, 0, -1, 0, -1, 2, 30, 2)], { role: 'rightLeg' }),
            part([2, -5, 0], [box(56, 0, -1, 0, -1, 2, 30, 2, { mirror: true })], { role: 'leftLeg' })
        ] }),
        // The ears hang from the head (Java nests them in it), so they turn and move with it.
        piglin: () => ({ animation: 'humanoid', hands: armHands(), parts: [
            ...humanoid({ head: [box(0, 0, -5, -8, -4, 10, 8, 8), box(31, 1, -2, -4, -5, 4, 4, 1), box(2, 4, 2, -2, -5, 1, 2, 1), box(2, 0, -3, -2, -5, 1, 2, 1)] }),
            part([4.5, -6, 0], [box(51, 6, 0, 0, -2, 1, 5, 4)], { rot: [0, 0, -Math.PI / 6], head: true }),
            part([-4.5, -6, 0], [box(39, 6, -1, 0, -2, 1, 5, 4)], { rot: [0, 0, Math.PI / 6], head: true })
        ] }),
        // Villagers, and witches without their hat. Their crossed arms stay still, as in the game. A villager
        // shows a player with an emerald what it trades; a witch drinks from a potion.
        villager: ({ name }) => ({ scale: .9375, animation: 'villager', hands: {
            mainHand: { role: 'body', steps: crossedArms, context: 'ground' },
            ...(name === 'witch' ? { potion: { role: 'nose', steps: witchPotion, context: 'ground' } } : {})
        }, parts: [
            part([0, 0, 0], [box(0, 0, -4, -10, -4, 8, 10, 8), box(32, 0, -4, -10, -4, 8, 10, 8, { grow: .51 })], { head: true }),
            part([0, -2, 0], [box(24, 0, -1, -1, -6, 2, 4, 2)], { head: true, role: 'nose' }),
            part([0, 0, 0], [box(16, 20, -4, 0, -3, 8, 12, 6), box(0, 38, -4, 0, -3, 8, 20, 6, { grow: .5 })], { role: 'body' }),
            part([0, 3, -1], [box(44, 22, -8, -2, -2, 4, 8, 4), box(44, 22, 4, -2, -2, 4, 8, 4, { mirror: true }), box(40, 38, -4, 2, -2, 8, 4, 4)], { rot: [-.75, 0, 0] }),
            part([-2, 12, 0], [box(0, 22, -2, 0, -2, 4, 12, 4)], { role: 'rightLeg' }),
            part([2, 12, 0], [box(0, 22, -2, 0, -2, 4, 12, 4, { mirror: true })], { role: 'leftLeg' })
        ] }),
        iron_golem: () => ({ animation: 'golem', parts: [
            part([0, -7, -2], [box(0, 0, -4, -12, -5.5, 8, 10, 8), box(24, 0, -1, -5, -7.5, 2, 4, 2)], { head: true }),
            part([0, -7, 0], [box(0, 40, -9, -2, -6, 18, 12, 11), box(0, 70, -4.5, 10, -3, 9, 5, 6, { grow: .5 })]),
            part([0, -7, 0], [box(60, 21, -13, -2.5, -3, 4, 30, 6)], { role: 'rightArm' }),
            part([0, -7, 0], [box(60, 58, 9, -2.5, -3, 4, 30, 6)], { role: 'leftArm' }),
            part([-4, 11, 0], [box(37, 0, -3.5, -3, -3, 6, 16, 5)], { role: 'rightLeg' }),
            part([5, 11, 0], [box(60, 0, -3.5, -3, -3, 6, 16, 5, { mirror: true })], { role: 'leftLeg' })
        ] }),
        wolf: () => ({ animation: 'wolf', parts: [
            part([-1, 13.5, -7], [box(0, 0, -2, -3, -2, 6, 6, 4), box(16, 14, -2, -5, 0, 2, 2, 1), box(16, 14, 2, -5, 0, 2, 2, 1),
                box(0, 10, -.5, -.001, -5, 3, 3, 4)], { head: true }),
            part([0, 14, 2], [box(18, 14, -3, -2, -3, 6, 9, 6)], { rot: [HALF_PI, 0, 0] }),
            part([-1, 14, -3], [box(21, 0, -3, -3, -3, 8, 6, 7)], { rot: [HALF_PI, 0, 0] }),
            ...legs(box(0, 18, 0, 0, -1, 2, 8, 2), [[-2.5, 16, 7], [.5, 16, 7], [-2.5, 16, -4], [.5, 16, -4]]),
            part([-1, 12, 8], [box(9, 18, 0, 0, -1, 2, 8, 2)], { rot: [Math.PI / 5, 0, 0], role: 'tail' })
        ] }),
        // A slime has no limbs: it keeps still, as the game draws it between jumps.
        slime: ({ size }) => ({ scale: size, parts: [
            part([0, 0, 0], [box(0, 16, -3, 17, -3, 6, 6, 6), box(32, 0, -3.25, 18, -3.5, 2, 2, 2), box(32, 4, 1.25, 18, -3.5, 2, 2, 2),
                box(32, 8, 0, 21, -3.5, 1, 1, 1)]),
            part([0, 0, 0], [box(0, 0, -4, 16, -4, 8, 8, 8)])
        ] })
    };

    // Each model's setupAnim, read from Minecraft Java's model classes: they set part rotations (`rot`,
    // radians in Java's axes, x first) and pivot moves (`move`, model pixels in Java's axes, y down) on
    // top of the rest pose. `s` holds the frame's state: limbSwing (L) and limbSwingAmount (A) from the
    // walked distance (view-motion.js), attack (attackTime 0..1, 0 when not swinging), headX (Java's
    // head.xRot, the look's pitch down), crouching, and mainItem and offItem (a hand holds an item). A role
    // a model lacks is skipped.
    const SWING = .6662;
    function animator(rot, move, roles) {
        const at = (role, axis, value, add) => {
            const i = roles[role];
            if (i === undefined) return;
            if (add) rot[i * 3 + axis] += value; else rot[i * 3 + axis] = value;
        };
        return {
            set: (role, axis, value) => at(role, axis, value, false),
            add: (role, axis, value) => at(role, axis, value, true),
            get: (role, axis) => roles[role] === undefined ? 0 : rot[roles[role] * 3 + axis],
            move(role, axis, value) { const i = roles[role]; if (i !== undefined) move[i * 3 + axis] += value; },
            clear(role) { const i = roles[role]; if (i !== undefined) move[i * 3] = move[i * 3 + 1] = move[i * 3 + 2] = 0; }
        };
    }
    // HumanoidModel.setupAttackAnimation, for the main arm (the right one; left-handed players are not read).
    function attackAnimation(p, t, headX) {
        if (!(t > 0)) return;
        const bodyY = Math.sin(Math.sqrt(t) * Math.PI * 2) * .2;
        p.set('body', 1, bodyY);
        // rightArm.x = -cos(body.yRot) * 5, z = sin(body.yRot) * 5, and the left arm the mirror: from the
        // rest pivots at x -5 and 5.
        p.move('rightArm', 0, 5 - Math.cos(bodyY) * 5); p.move('rightArm', 2, Math.sin(bodyY) * 5);
        p.move('leftArm', 0, Math.cos(bodyY) * 5 - 5); p.move('leftArm', 2, -Math.sin(bodyY) * 5);
        p.add('rightArm', 1, bodyY); p.add('leftArm', 1, bodyY); p.add('leftArm', 0, bodyY);
        let f = 1 - t;
        f *= f; f *= f; f = 1 - f;
        const f1 = Math.sin(f * Math.PI), f2 = Math.sin(t * Math.PI) * -(headX - .7) * .75;
        p.add('rightArm', 0, -(f1 * 1.2 + f2));
        p.add('rightArm', 1, bodyY * 2);
        p.add('rightArm', 2, Math.sin(t * Math.PI) * -.4);
    }
    // HumanoidModel.setupAnim: arms swing against their legs (cos(L * 0.6662 + pi) * 2 * A * 0.5), legs
    // cos(L * 0.6662) * 1.4 * A; then the attack swing; then crouching, which leans the body 0.5, adds 0.4
    // to both arms and moves the pivots to their crouched places (legs y 12.2 z 4, head y 4.2, body y 3.2,
    // arms y 5.2; the rest pose is legs y 12 z 0, head and body 0, arms 2).
    function humanoidAnimation(p, s) {
        const c = Math.cos(s.L * SWING), back = Math.cos(s.L * SWING + Math.PI);
        p.add('rightArm', 0, back * 2 * s.A * .5);
        p.add('leftArm', 0, c * 2 * s.A * .5);
        // HumanoidModel.poseRightArm / poseLeftArm, ArmPose.ITEM: a player's arm that holds an item it is not
        // using (PlayerRenderer.getArmPose) swings half as far, held forwards by a tenth of a half turn. Mobs
        // keep ArmPose.EMPTY (s.mainItem and s.offItem are set only for models with `itemArms`).
        if (s.mainItem) p.set('rightArm', 0, p.get('rightArm', 0) * .5 - Math.PI / 10);
        if (s.offItem) p.set('leftArm', 0, p.get('leftArm', 0) * .5 - Math.PI / 10);
        p.set('rightLeg', 0, c * 1.4 * s.A);
        p.set('leftLeg', 0, back * 1.4 * s.A);
        attackAnimation(p, s.attack, s.headX);
        if (!s.crouching) return;
        p.set('body', 0, .5);
        p.add('rightArm', 0, .4); p.add('leftArm', 0, .4);
        for (const leg of ['rightLeg', 'leftLeg']) { p.move(leg, 1, .2); p.move(leg, 2, 4); }
        p.move('head', 1, 4.2); p.move('body', 1, 3.2);
        p.move('rightArm', 1, 3.2); p.move('leftArm', 1, 3.2);
    }
    // QuadrupedModel (cow, pig, sheep), CreeperModel and WolfModel's legs: diagonal pairs in step,
    // cos(L * 0.6662) * 1.4 * A for the right hind and left front leg, half a cycle later for the others.
    function quadrupedAnimation(p, s) {
        const c = Math.cos(s.L * SWING) * 1.4 * s.A, back = Math.cos(s.L * SWING + Math.PI) * 1.4 * s.A;
        p.set('rightHindLeg', 0, c); p.set('leftHindLeg', 0, back);
        p.set('rightFrontLeg', 0, back); p.set('leftFrontLeg', 0, c);
    }
    // IronGolemModel: legs and arms follow a triangle wave of period 13 instead of a cosine.
    const triangleWave = (x, period) => (Math.abs(x % period - period * .5) - period * .25) / (period * .25);
    const ANIMATIONS = {
        humanoid: humanoidAnimation,
        // AbstractZombieModel: the humanoid's walk and attack, then AnimationUtils.animateZombieArms sets the
        // arms: held out (the rest pose here), swinging down and in with the attack.
        zombie(p, s) {
            humanoidAnimation(p, s);
            const f = Math.sin(s.attack * Math.PI), f1 = Math.sin((1 - (1 - s.attack) * (1 - s.attack)) * Math.PI);
            p.set('rightArm', 2, 0); p.set('leftArm', 2, 0);
            p.set('rightArm', 1, -(.1 - f * .6)); p.set('leftArm', 1, .1 - f * .6);
            p.set('rightArm', 0, -HALF_PI + f * 1.2 - f1 * .4); p.set('leftArm', 0, -HALF_PI + f * 1.2 - f1 * .4);
        },
        // EndermanModel: the humanoid's swings at half size and no further than 0.4, the arms at their own pivots.
        enderman(p, s) {
            humanoidAnimation(p, s);
            for (const limb of ['rightArm', 'leftArm', 'rightLeg', 'leftLeg']) p.set(limb, 0, Math.max(-.4, Math.min(.4, p.get(limb, 0) * .5)));
            p.clear('rightArm'); p.clear('leftArm');
        },
        quadruped: quadrupedAnimation,
        // WolfModel.prepareMobModel: the quadruped's legs, and the tail wags sideways cos(L * 0.6662) * 1.4 * A.
        wolf(p, s) {
            quadrupedAnimation(p, s);
            p.set('tail', 1, Math.cos(s.L * SWING) * 1.4 * s.A);
        },
        // ChickenModel: two legs, cos(L * 0.6662) * 1.4 * A and half a cycle later.
        chicken(p, s) {
            p.set('rightLeg', 0, Math.cos(s.L * SWING) * 1.4 * s.A);
            p.set('leftLeg', 0, Math.cos(s.L * SWING + Math.PI) * 1.4 * s.A);
        },
        // VillagerModel (and WitchModel): the legs at half the humanoid's swing.
        villager(p, s) {
            p.set('rightLeg', 0, Math.cos(s.L * SWING) * 1.4 * s.A * .5);
            p.set('leftLeg', 0, Math.cos(s.L * SWING + Math.PI) * 1.4 * s.A * .5);
        },
        // IronGolemModel.setupAnim and prepareMobModel (no attack or flower).
        golem(p, s) {
            const wave = triangleWave(s.L, 13);
            p.set('rightLeg', 0, -1.5 * wave * s.A); p.set('leftLeg', 0, 1.5 * wave * s.A);
            p.set('rightArm', 0, (-.2 + 1.5 * wave) * s.A); p.set('leftArm', 0, (-.2 - 1.5 * wave) * s.A);
        },
        // SpiderModel: each pair of legs sweeps sideways (y) by -cos(2 * L * 0.6662 + phase) * 0.4 * A and
        // lifts (z) by |sin(L * 0.6662 + phase)| * 0.4 * A, the left leg mirrored, from the rest pose.
        spider(p, s) {
            const phases = [0, Math.PI, HALF_PI, Math.PI * 1.5];
            for (let pair = 0; pair < 4; pair++) {
                const sweep = -(Math.cos(s.L * SWING * 2 + phases[pair]) * .4) * s.A;
                const lift = Math.abs(Math.sin(s.L * SWING + phases[pair]) * .4) * s.A;
                const right = SPIDER_ROLES[pair * 2], left = SPIDER_ROLES[pair * 2 + 1];
                p.add(right, 1, sweep); p.add(left, 1, -sweep);
                p.add(right, 2, lift); p.add(left, 2, -lift);
            }
        }
    };

    // Java model space to the view's (y up from the feet, +x the entity's right).
    const fromJava = ([x, y, z]) => [-x, 24 - y, z];

    // 3 x 3 matrices, column-major as WebGL takes them, in reused arrays: posing 32 actors a frame
    // allocates nothing. partMatrix writes a part's turn by Java's rotation (x, y, z): Java turns a part
    // z, then y, then x (rotationZYX), and in the view's space x and y turn the other way, so the matrix
    // is Rz(z) Ry(-y) Rx(-x), the turn `place` used to bake into the vertices.
    function partMatrix(out, x, y, z) {
        const ca = Math.cos(-x), sa = Math.sin(-x), cb = Math.cos(-y), sb = Math.sin(-y), cc = Math.cos(z), sc = Math.sin(z);
        out[0] = cc * cb; out[1] = sc * cb; out[2] = -sb;
        out[3] = cc * sb * sa - sc * ca; out[4] = sc * sb * sa + cc * ca; out[5] = cb * sa;
        out[6] = cc * sb * ca + sc * sa; out[7] = sc * sb * ca - cc * sa; out[8] = cb * ca;
    }
    // A turn about x, then one about y: Ry(y) Rx(x). Ry(yaw) turns a model's -z (its front) towards the
    // direction Aro's camera calls yaw; Rx(pitch) tilts a head up by Mineflayer's pitch.
    function turnMatrix(out, y, x = 0) {
        const cy = Math.cos(y), sy = Math.sin(y), cx = Math.cos(x), sx = Math.sin(x);
        out[0] = cy; out[1] = 0; out[2] = -sy;
        out[3] = sy * sx; out[4] = cx; out[5] = cy * sx;
        out[6] = sy * cx; out[7] = -sx; out[8] = cy * cx;
    }
    // out = a b (out may not be a or b).
    function multiply(out, a, b) {
        for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) {
            out[c * 3 + r] = a[r] * b[c * 3] + a[3 + r] * b[c * 3 + 1] + a[6 + r] * b[c * 3 + 2];
        }
    }
    // m v into out[o..o+2].
    function transform(out, o, m, x, y, z) {
        out[o] = m[0] * x + m[3] * y + m[6] * z;
        out[o + 1] = m[1] * x + m[4] * y + m[7] * z;
        out[o + 2] = m[2] * x + m[5] * y + m[8] * z;
    }

    // Java's PoseStack for a held item, in Java's model space (blocks, y down): a 3 x 3 matrix (column-major)
    // in [0..8] and a move in [9..11]. Each step applies to everything after it, as pose.translate,
    // pose.mulPose (Axis.XP/YP/ZP.rotationDegrees) and pose.scale do.
    const poseScratch = new Float64Array(9), poseTurn = new Float64Array(9);
    function poseStep(m, kind, a = 0, b = 0, c = 0) {
        if (kind === 't') {
            m[9] += m[0] * a + m[3] * b + m[6] * c; m[10] += m[1] * a + m[4] * b + m[7] * c; m[11] += m[2] * a + m[5] * b + m[8] * c;
            return;
        }
        poseTurn.fill(0);
        if (kind === 's') { poseTurn[0] = a; poseTurn[4] = b; poseTurn[8] = c; }
        else {
            const angle = a * Math.PI / 180, cs = Math.cos(angle), sn = Math.sin(angle);
            const [i, j, k] = kind === 'rx' ? [0, 1, 2] : kind === 'ry' ? [1, 2, 0] : [2, 0, 1];
            // A right-handed turn about axis i: j towards k.
            poseTurn[i * 4] = 1; poseTurn[j * 3 + j] = cs; poseTurn[j * 3 + k] = sn; poseTurn[k * 3 + j] = -sn; poseTurn[k * 3 + k] = cs;
        }
        multiply(poseScratch, m, poseTurn);
        for (let i = 0; i < 9; i++) m[i] = poseScratch[i];
    }
    // ItemTransform.apply: move (model pixels, mirrored in x for the left hand), turn x then y then z
    // (Quaternionf.rotationXYZ; y and z the other way for the left hand), scale.
    function displayStep(m, display, left) {
        if (!display) return;
        const side = left ? -1 : 1, { rotation: r, translation: t, scale: s } = display;
        poseStep(m, 't', side * t[0] / 16, t[1] / 16, t[2] / 16);
        poseStep(m, 'rx', r[0]); poseStep(m, 'ry', side * r[1]); poseStep(m, 'rz', side * r[2]);
        poseStep(m, 's', s[0], s[1], s[2]);
    }
    const finiteTriple = (value) => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
    // An item def's display transform for one context, or null (the game's NO_TRANSFORM) when it is not well formed.
    function displayOf(def, context) {
        const value = def?.display?.[context];
        return value && finiteTriple(value.rotation) && finiteTriple(value.translation) && finiteTriple(value.scale) ? value : null;
    }

    // Dropped items (aro-view.js: an actor named 'item' with `item` and `count`), as ItemEntityRenderer draws
    // them. The game counts an item entity's age in 50 ms ticks from when the client saw it, and gives each
    // one a random bobOffs in 0..2 pi (ItemEntity's constructor) so that items do not move in step.
    const ITEM_TICK_MS = 50;
    // ItemEntityRenderer.getRenderedAmount (1.20; getRenderedAmount(count) from 1.20.5, the same steps):
    // one copy of a single item, two up to 16, three up to 32, four up to 48, five above.
    function renderedCopies(count) {
        const n = Number.isFinite(count) ? count : 1;
        return n <= 1 ? 1 : n <= 16 ? 2 : n <= 32 ? 3 : n <= 48 ? 4 : 5;
    }
    // FNV-1a of a string, 32 bits.
    function hashOf(text) {
        let hash = 0x811c9dc5;
        for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0;
        return hash;
    }
    // The view never learns the client's bobOffs, so each entity's comes from its id: stable while it lies
    // there, different from its neighbours'.
    const bobOffset = (id) => hashOf(String(id)) / 2 ** 32 * Math.PI * 2;
    // LegacyRandomSource (java.util.Random's generator): setSeed, then nextFloat. ItemEntityRenderer seeds it
    // with the item's registry id (Item.getId plus its damage) before it scatters the copies, so each kind of
    // item lies in the same arrangement every time; the view has the item's name, not its id, and seeds with
    // the name's hash: one arrangement per kind of item as well, though not the game's.
    function javaRandom(seed) {
        const MASK = (1n << 48n) - 1n;
        let state = (BigInt(seed) ^ 0x5DEECE66Dn) & MASK;
        return () => {
            state = (state * 0x5DEECE66Dn + 0xBn) & MASK;
            return Number(state >> 24n) / 2 ** 24;
        };
    }

    // One box of an entity model, its six faces cut from the texture the way Minecraft lays them out;
    // its vertices move with model part `index`.
    function addBox(out, cube, pivot, place, size, light, tint, index) {
        const g = cube.grow ?? 0, { u, v, w, h, d } = cube;
        const [x0, y0, z0] = fromJava([pivot[0] + cube.x + w + g, pivot[1] + cube.y + h + g, pivot[2] + cube.z - g]);
        const [x1, y1, z1] = fromJava([pivot[0] + cube.x - g, pivot[1] + cube.y - g, pivot[2] + cube.z + d + g]);
        const [tw, th] = size;
        const rect = (ru, rv, rw, rh) => [ru / tw, rv / th, (ru + rw) / tw, (rv + rh) / th];
        const faces = [
            { r: rect(u + d, v, w, d), p: [[x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]], shade: 1, uv: 'top' },
            { r: rect(u + d + w, v, w, d), p: [[x1, y0, z0], [x0, y0, z0], [x0, y0, z1], [x1, y0, z1]], shade: .5, uv: 'top' },
            { r: rect(u, v + d, d, h), p: [[x1, y1, z1], [x1, y1, z0], [x1, y0, z0], [x1, y0, z1]], shade: .6 },
            { r: rect(u + d, v + d, w, h), p: [[x1, y1, z0], [x0, y1, z0], [x0, y0, z0], [x1, y0, z0]], shade: .8 },
            { r: rect(u + d + w, v + d, d, h), p: [[x0, y1, z0], [x0, y1, z1], [x0, y0, z1], [x0, y0, z0]], shade: .6 },
            { r: rect(u + d + w + d, v + d, w, h), p: [[x0, y1, z1], [x1, y1, z1], [x1, y0, z1], [x0, y0, z1]], shade: .8 }
        ];
        // A mirrored box keeps its place and shows its texture flipped, so its sides trade places.
        const middle = (x0 + x1) / 2;
        for (const face of faces) {
            const [a0, b0, a1, b1] = face.r;
            // Top and bottom: u runs from the right side to the left, v from the back to the front.
            const corners = face.uv === 'top' ? [[a0, b1], [a1, b1], [a1, b0], [a0, b0]] : [[a0, b0], [a1, b0], [a1, b1], [a0, b1]];
            const points = face.p.map((point) => place(cube.mirror ? [2 * middle - point[0], point[1], point[2]] : point));
            pushQuad(out, points, corners, [face.shade, face.shade, face.shade, face.shade], tint, [light, light, light, light], index);
        }
    }

    // maxFps caps drawing: Mini's view 60, the main window's small preview card (view-card.js) less.
    window.createVoxelView = (canvas, { metrics = false, maxFps = 60 } = {}) => {
        const drawInterval = 1000 / (Number.isFinite(maxFps) && maxFps > 0 ? Math.min(60, maxFps) : 60);
        // No multisampling: Minecraft's own edges are hard pixels, and on the owner's PC (2026-11-05)
        // it drew light seams along rows of blocks.
        const options = { alpha: true, antialias: false, preserveDrawingBuffer: false };
        const gl = canvas.getContext('webgl2', options) || canvas.getContext('webgl', options);
        if (!gl) throw new Error('WebGL unavailable');
        const program = gl.createProgram();
        for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]]) {
            const shader = gl.createShader(type);
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
            gl.attachShader(program, shader);
            gl.deleteShader(shader);
        }
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('Could not initialize Aro’s view');
        gl.useProgram(program);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
        const attributes = Object.fromEntries(['position', 'uv', 'color', 'light', 'part'].map((name) => [name, gl.getAttribLocation(program, name)]));
        const uniforms = Object.fromEntries(['eye', 'right', 'up', 'forward', 'offset', 'bend', 'shift', 'scale', 'clip', 'fog', 'fogRange', 'cutoff', 'blended', 'darken', 'ambient', 'lift', 'crumble', 'image']
            .map((name) => [name, gl.getUniformLocation(program, name)]));
        gl.uniform1i(uniforms.image, 0);

        // Block textures share one atlas of 16 px tiles; tile 0 is white for blocks without a texture.
        const atlas = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, atlas);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_LINEAR);
        if (gl.TEXTURE_MAX_LEVEL) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 4);
        function initializeAtlas() {
            gl.bindTexture(gl.TEXTURE_2D, atlas);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, ATLAS, ATLAS, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TILE, TILE, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(TILE * TILE * 4).fill(255));
            gl.generateMipmap(gl.TEXTURE_2D);
        }
        initializeAtlas();
        const tiles = new Map(), images = new Map();
        let atlasDirty = false, assetGeneration = 0;
        async function decode(png, crop, generation) {
            const bitmap = await createImageBitmap(new Blob([png], { type: 'image/png' }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
            if (generation !== assetGeneration || gl.isContextLost()) { bitmap.close(); return null; }
            if (!crop) return bitmap;
            try {
                return await createImageBitmap(bitmap, 0, 0, bitmap.width, Math.min(bitmap.width, bitmap.height),
                    { premultiplyAlpha: 'none', colorSpaceConversion: 'none', resizeWidth: TILE, resizeHeight: TILE, resizeQuality: 'pixelated' });
            } finally { bitmap.close(); }
        }
        // Returns the new slot, which the mesh worker needs; meshes only name the slot, so the decode
        // finishing later needs no new mesh.
        function addTile(key, png) {
            if (tiles.has(key) || tiles.size + 1 >= PER_ROW * PER_ROW) return 0;
            const slot = tiles.size + 1;
            tiles.set(key, slot);
            // Animated textures (water, lava, fire) stack their frames; the first frame is enough.
            const generation = assetGeneration;
            void decode(png, true, generation).then((bitmap) => {
                if (!bitmap) return;
                try {
                    if (generation !== assetGeneration || gl.isContextLost()) return;
                    gl.bindTexture(gl.TEXTURE_2D, atlas);
                    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
                    gl.texSubImage2D(gl.TEXTURE_2D, 0, (slot % PER_ROW) * TILE, Math.floor(slot / PER_ROW) * TILE, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
                    atlasDirty = true;
                    schedule();
                } finally { bitmap.close(); }
            }, () => {});
            return slot;
        }
        // Entity textures and skins are small images of their own.
        function addImage(key, png) {
            if (images.has(key)) return;
            const entry = { texture: null, size: [64, 64] };
            images.set(key, entry);
            const generation = assetGeneration;
            void decode(png, false, generation).then((bitmap) => {
                if (!bitmap) return;
                try {
                    if (generation !== assetGeneration || gl.isContextLost()) return;
                    entry.texture = gl.createTexture();
                    entry.size = [bitmap.width, bitmap.height];
                    gl.bindTexture(gl.TEXTURE_2D, entry.texture);
                    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
                    for (const [name, value] of [[gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_MIN_FILTER, gl.NEAREST],
                        [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, name, value);
                    schedule();
                } finally { bitmap.close(); }
            }, () => {});
        }

        // Item shapes by item name (aro-view.js `items`); their textures share the block atlas.
        const entities = new Map(), skins = new Map(), items = new Map();
        const actorMeshes = new Map();
        // The latest frame's crack marks, and their meshes by shape, stage tile and colour (oldest first).
        let marks = NONE;
        const markMeshes = new Map();
        // `lightDefs`: each palette number's light facts (aro-view.js), for the worker's light (voxel-light.js).
        let defs = new Map(), lightDefs = new Map(), tints = [], epoch = null;
        const motion = window.createViewMotion();
        let frame = null, scheduled = null, nextDrawAt = 0;
        let viewportWidth = 0, viewportHeight = 0, resizeAt = 0, backingReady = false;
        let measuredAt = performance.now(), measuredDraws = 0, measuredUpdates = 0, measuredMotion = 0;
        let lastDrawAt = null, lastPacketAt = null, lastSourceAt = null, sourceEpoch = null;
        let maxDrawGap = 0, maxPacketGap = 0, maxSourceGap = 0, maxSampleMs = 0;
        let renderMs = 0, meshPostMs = 0, meshWaitMs = 0, meshUploadMs = 0, rafWaitMs = 0, terrainUpdates = 0;
        const drawCosts = [], lastCamera = new Float64Array(5);
        const gapThresholds = [100, 250, 500, 1000];
        const gapWindow = () => ({ counts: [0, 0, 0, 0], duration: 0, end: 0 });
        let drawGaps = gapWindow(), inputGaps = gapWindow();
        function recordGap(bucket, duration, at) {
            for (let i = 0; i < gapThresholds.length; i++) if (duration > gapThresholds[i]) bucket.counts[i]++;
            if (duration > bucket.duration) {
                bucket.duration = duration;
                bucket.end = Date.now() - Math.max(0, performance.now() - at);
            }
        }
        function readGaps(bucket, prefix) {
            // Thresholds overlap: a 1100 ms interval increments all four counters, once each.
            // Only completed intervals count; reads cannot count an ongoing silence repeatedly.
            const value = Object.fromEntries(gapThresholds.map((threshold, i) => [`${prefix}GapOver${threshold}`, bucket.counts[i]]));
            value[`${prefix}StallMs`] = bucket.duration;
            value[`${prefix}StallEndAtMs`] = bucket.end;
            value[`${prefix}StallStartAtMs`] = bucket.end - bucket.duration;
            return value;
        }
        let cameraMeasured = false;

        // Sections by sectionKey. Each keeps what this thread needs (its light, for actors and the fog,
        // its biomes, whether it holds any block) and its mesh state; the cells live in the worker.
        // `version` counts the changes that need a new mesh; a reply for an older version is dropped.
        const sections = new Map(), drawList = [];
        const dirty = new Set(), urgent = new Set(), incomplete = new Set(), jobs = new Map(), uploads = [];
        const eyeWorld = new Float64Array(3), offset = new Float32Array(3);
        let mesher = null, meshFresh = false, meshBroken = false, meshSerial = 0, uploadHead = 0, ready = false;
        // Counts the update messages posted to the worker; a mesh job remembers the last one before it, so a
        // light message for an update it already saw needs no new mesh of its section.
        let updateSeq = 0;

        function stopMesher() {
            mesher?.terminate();
            mesher = null;
            jobs.clear();
            for (const section of drawList) section.job = 0;
        }
        function meshFailed() {
            stopMesher();
            // The worker held the only copy of the cells, so this view cannot mesh again until its terrain
            // is sent anew. A failed worker must not silently fall back to blocking the animation thread.
            meshBroken = true;
            canvas.dispatchEvent(new Event('viewerror'));
        }
        function ensureMesher() {
            if (mesher) return true;
            if (meshBroken) return false;
            try { mesher = new Worker('voxel-mesh-worker.js'); }
            catch { meshFailed(); return false; }
            // A new worker knows nothing yet: the next update carries every def, tile and tint.
            meshFresh = true;
            const worker = mesher;
            worker.onerror = () => { if (mesher === worker) meshFailed(); };
            worker.onmessage = ({ data }) => {
                if (mesher !== worker) return;
                if (data?.type === 'light') { acceptLight(data); pump(); return; }
                if (data?.error) { meshFailed(); return; }
                const job = jobs.get(data?.id);
                if (!job) return;
                jobs.delete(data.id);
                const section = job.section;
                if (section.job === data.id) section.job = 0;
                if (metrics) meshWaitMs = Math.max(meshWaitMs, performance.now() - job.began);
                // Dropped, reset or changed again since the request: a newer mesh is on its way.
                if (sections.get(section.id) === section && section.version === job.version) accept(section, data, job);
                pump();
            };
            return true;
        }
        function post(message, transfer) {
            try { mesher.postMessage(message, transfer); return true; }
            catch { meshFailed(); return false; }
        }
        function accept(section, data, job) {
            const missingDefs = Array.isArray(data.missingDefs) ? data.missingDefs : NONE;
            const missingTiles = Array.isArray(data.missingTiles) ? data.missingTiles : NONE;
            section.missingDefs = missingDefs; section.missingTiles = missingTiles; section.missingTints = data.missingTints === true;
            if (missingDefs.length || missingTiles.length || section.missingTints) incomplete.add(section);
            else incomplete.delete(section);
            section.pending = { solid: data.solid, water: data.water, defs: missingDefs.length === 0 };
            if (!section.queued) { section.queued = true; uploads.push(section); }
            // What the mesh lacked may have come while it was built: build it again with that.
            if (missingDefs.some((index) => defs.has(index)) || missingTiles.some((key) => tiles.has(key))
                || section.missingTints && tints.length !== job.tints) markDirty(section);
            schedule();
        }
        // The worker's light where blocks changed (voxel-mesh-worker.js): it replaces this thread's copy,
        // which characters, particles and the fog's cave dimming read, and the sections whose mesh reads a
        // changed cell are meshed again, unless their mesh is already on its way: queued, or a job posted
        // after that update (the worker worked the light out before meshing it).
        function acceptLight({ seq, sections: lit, remesh }) {
            for (const entry of Array.isArray(lit) ? lit : NONE) {
                const section = Array.isArray(entry) ? sections.get(entry[0]) : null;
                const light = section ? typed(entry[1], Uint8Array, CELLS) : null;
                if (light) section.light = light;
            }
            for (const key of Array.isArray(remesh) ? remesh : NONE) {
                const section = sections.get(key);
                if (!section?.blocks || dirty.has(section) || urgent.has(section)) continue;
                if (section.job && jobs.get(section.job)?.update >= seq) continue;
                markDirty(section);
            }
            schedule();
        }
        // Nearest to Aro's eye first, sections with a job in flight excepted (their reply comes first).
        function nearest(pool) {
            let best = null, bestDistance = Infinity;
            for (const section of pool) {
                if (section.job) continue;
                const dx = section.x + SECTION / 2 - eyeWorld[0], dy = section.y + SECTION / 2 - eyeWorld[1], dz = section.z + SECTION / 2 - eyeWorld[2];
                const distance = dx * dx + dy * dy + dz * dz;
                if (distance < bestDistance) { best = section; bestDistance = distance; }
            }
            return best;
        }
        // Sections a block change touched go first, then the nearest.
        function pump() {
            while (mesher && jobs.size < MESH_JOBS) {
                const section = nearest(urgent) ?? nearest(dirty);
                if (!section) return;
                const id = ++meshSerial;
                section.job = id;
                dirty.delete(section); urgent.delete(section);
                jobs.set(id, { section, version: section.version, tints: tints.length, update: updateSeq, began: metrics ? performance.now() : 0 });
                post({ type: 'mesh', id, key: section.key });
            }
        }

        function freeBuffers(section) {
            if (section.solid) gl.deleteBuffer(section.solid);
            if (section.water) gl.deleteBuffer(section.water);
            section.solid = section.water = null;
            section.solidCount = section.waterCount = 0;
        }
        function markDirty(section, blockChange = false) {
            section.version++;
            if (section.blocks) {
                dirty.add(section);
                if (blockChange) urgent.add(section);
                return;
            }
            // No block, no faces, whatever the neighbours hold: its mesh is empty without the worker.
            freeBuffers(section);
            section.pending = null;
            section.shown = section.shownDefs = true;
            section.missingDefs = section.missingTiles = NONE; section.missingTints = false;
            dirty.delete(section); urgent.delete(section); incomplete.delete(section);
        }
        // Neighbours of a section that hold blocks and pass `touches`, whose faces or light read it.
        function remeshAround(section, blockChange, touches) {
            for (const [dx, dy, dz] of NEIGHBOURS) {
                if (touches && !touches(dx, dy, dz)) continue;
                const near = sections.get(sectionKey(section.key[0] + dx, section.key[1] + dy, section.key[2] + dz));
                if (near?.blocks) markDirty(near, blockChange);
            }
        }
        function forget(section) {
            freeBuffers(section);
            section.pending = null;
            sections.delete(section.id);
            dirty.delete(section); urgent.delete(section); incomplete.delete(section);
            const last = drawList.pop();
            if (last !== section) { drawList[section.slot] = last; last.slot = section.slot; }
        }
        // The game's light at a world cell as sky << 4 | block; where the view has no section, open sky.
        function lightValue(x, y, z) {
            const section = sections.get(sectionKey(x >> 4, y >> 4, z >> 4));
            return section ? section.light[((y & 15) * SECTION + (z & 15)) * SECTION + (x & 15)] : 0xf0;
        }

        // Applies a frame's drop, sections and changes in that order, and sends the worker the same
        // with any new defs, tiles, tints and light facts. Returns whether any terrain came.
        function applyTerrain(next, newDefs, newTiles, tintsChanged, newLights) {
            const message = { type: 'update' }, transfer = [];
            const dropped = [], added = [], changes = [];
            for (const key of Array.isArray(next.drop) ? next.drop : NONE) {
                const section = validKey(key) ? sections.get(sectionKey(key[0], key[1], key[2])) : null;
                if (!section) continue;
                forget(section);
                dropped.push(section);
            }
            for (const entry of Array.isArray(next.sections) ? next.sections : NONE) {
                if (!validKey(entry?.key)) continue;
                const cells = entry.cells === null ? null : typed(entry.cells, Uint16Array, CELLS);
                const light = typed(entry.light, Uint8Array, CELLS);
                if (entry.cells !== null && !cells || !light) continue;
                const biomes = typed(entry.biomes, Uint8Array, SECTION * SECTION);
                const [sx, sy, sz] = entry.key, id = sectionKey(sx, sy, sz);
                let section = sections.get(id);
                if (!section) {
                    // A refreshed section keeps its buffers and is drawn as it was until its new mesh arrives.
                    section = { key: [sx, sy, sz], id, x: sx * SECTION, y: sy * SECTION, z: sz * SECTION, slot: drawList.length,
                        light: null, biomes: null, blocks: false, version: 0, job: 0, queued: false, pending: null,
                        shown: false, shownDefs: false, missingDefs: NONE, missingTiles: NONE, missingTints: false,
                        solid: null, water: null, solidCount: 0, waterCount: 0 };
                    sections.set(id, section);
                    drawList.push(section);
                }
                let blocks = false;
                if (cells) for (let i = 0; i < CELLS; i++) if (cells[i] > UNKNOWN) { blocks = true; break; }
                section.light = light; section.biomes = biomes; section.blocks = blocks;
                added.push(section);
                // The worker keeps the only copy of the cells: hand their memory over instead of copying it,
                // unless it is shared with other data. Light and biomes are copied; this thread reads them too.
                message.sections ??= [];
                message.sections.push({ key: section.key, cells, light, biomes });
                if (cells && cells.byteOffset === 0 && cells.byteLength === cells.buffer.byteLength && !transfer.includes(cells.buffer)) transfer.push(cells.buffer);
            }
            for (const change of Array.isArray(next.changes) ? next.changes : NONE) {
                const section = validKey(change?.key) ? sections.get(sectionKey(change.key[0], change.key[1], change.key[2])) : null;
                const { index, cell, light } = change ?? {};
                if (!section || !Number.isInteger(index) || index < 0 || index >= CELLS
                    || !Number.isInteger(cell) || cell < 0 || cell > 0xffff) continue;
                const lit = Number.isInteger(light) && light >= 0 && light <= 255 ? light : -1;
                if (lit >= 0) section.light[index] = lit;
                if (cell > UNKNOWN) section.blocks = true;
                changes.push([section.key, index, cell, lit]);
                markDirty(section, true);
                // A cell on a face, edge or corner is read by the neighbours that touch it there.
                const x = index & 15, z = (index >> 4) & 15, y = index >> 8;
                const edge = (d, v) => d === 0 || (d < 0 ? v === 0 : v === SECTION - 1);
                if (x === 0 || x === 15 || y === 0 || y === 15 || z === 0 || z === 15) {
                    remeshAround(section, true, (dx, dy, dz) => edge(dx, x) && edge(dy, y) && edge(dz, z));
                }
            }
            // Faces towards a dropped section hide again; faces towards a new one may show.
            for (const section of dropped) remeshAround(section, false);
            for (const section of added) { markDirty(section); remeshAround(section, false); }
            if (dropped.length) message.drop = dropped.map((section) => section.key);
            if (changes.length) message.changes = changes;
            const terrain = Boolean(dropped.length || added.length || changes.length);
            if (terrain) ensureMesher();
            if (!mesher) return terrain;
            if (meshFresh) {
                meshFresh = false;
                message.defs = [...defs.values()]; message.tiles = [...tiles]; message.tints = tints;
                message.lights = [...lightDefs.values()];
            } else {
                if (newDefs.length) message.defs = newDefs;
                if (newTiles.length) message.tiles = newTiles;
                if (tintsChanged) message.tints = tints;
                if (newLights.length) message.lights = newLights;
            }
            if (Object.keys(message).length === 1) return terrain;
            message.seq = ++updateSeq;
            const began = metrics ? performance.now() : 0;
            if (post(message, transfer) && metrics) meshPostMs = Math.max(meshPostMs, performance.now() - began);
            return terrain;
        }
        // A frame's light facts ([index, filter, emit, pass, unsure], aro-view.js `lightDefs`), kept for this
        // epoch; returns the valid ones for the worker.
        function readLightDefs(list) {
            const out = [];
            const level = (value) => Number.isInteger(value) && value >= 0 && value <= 15;
            const bit = (value) => value === 0 || value === 1;
            for (const fact of Array.isArray(list) ? list : NONE) {
                if (!Array.isArray(fact) || fact.length !== 5) continue;
                const [index, filter, emit, pass, unsure] = fact;
                if (!Number.isInteger(index) || index < 2 || index > 0xffff || !level(filter) || !level(emit) || !bit(pass) || !bit(unsure)) continue;
                const valid = [index, filter, emit, pass, unsure];
                lightDefs.set(index, valid); out.push(valid);
            }
            return out;
        }
        // Defs, tiles or tints a section's last mesh lacked have come: mesh it again. A section with a
        // job in flight is checked when its reply arrives.
        function remeshIncomplete(newDefs, newTiles, tintsChanged) {
            if (!newDefs.length && !newTiles.length && !tintsChanged) return;
            const defIndices = new Set(newDefs.map((def) => def.index)), tileKeys = new Set(newTiles.map(([key]) => key));
            for (const section of [...incomplete]) {
                if (section.job) continue;
                if (section.missingDefs.some((index) => defIndices.has(index)) || section.missingTiles.some((key) => tileKeys.has(key))
                    || section.missingTints && tintsChanged) markDirty(section);
            }
        }
        // Ready once the section round Aro's eye has come and has a mesh with its defs on screen; when that
        // one holds no block, the nearest section that does; when none does, the eye's own (empty) one.
        function checkReady() {
            if (ready || !frame) return ready;
            const eye = sections.get(sectionKey(Math.floor(eyeWorld[0]) >> 4, Math.floor(eyeWorld[1]) >> 4, Math.floor(eyeWorld[2]) >> 4));
            if (!eye) return false;
            let target = eye.blocks ? eye : null;
            if (!target) {
                let bestDistance = Infinity;
                for (const section of drawList) {
                    if (!section.blocks) continue;
                    const dx = section.x + SECTION / 2 - eyeWorld[0], dy = section.y + SECTION / 2 - eyeWorld[1], dz = section.z + SECTION / 2 - eyeWorld[2];
                    const distance = dx * dx + dy * dy + dz * dz;
                    if (distance < bestDistance) { target = section; bestDistance = distance; }
                }
                target ??= eye;
            }
            if (target.shown && target.shownDefs) {
                ready = true;
                canvas.dispatchEvent(new Event('viewready'));
            }
            return ready;
        }

        function upload(buffer, data, usage = gl.STATIC_DRAW, stride = STRIDE) {
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
            gl.bufferData(gl.ARRAY_BUFFER, data, usage);
            return data.length / stride;
        }
        function place(section, pass, data) {
            if (!data?.length) {
                if (section[pass]) { gl.deleteBuffer(section[pass]); section[pass] = null; }
                return 0;
            }
            section[pass] ??= gl.createBuffer();
            return upload(section[pass], data);
        }
        // Uploads waiting meshes, at most UPLOAD_BYTES per drawn frame. Returns whether any arrived.
        function uploadMeshes() {
            let bytes = 0, uploaded = false;
            while (uploadHead < uploads.length) {
                const section = uploads[uploadHead], mesh = section.pending;
                if (!mesh || sections.get(section.id) !== section) { section.queued = false; uploadHead++; continue; }
                const size = mesh.solid.byteLength + mesh.water.byteLength;
                if (bytes > 0 && bytes + size > UPLOAD_BYTES) break;
                uploadHead++; bytes += size;
                section.queued = false; section.pending = null;
                section.solidCount = place(section, 'solid', mesh.solid);
                section.waterCount = place(section, 'water', mesh.water);
                section.shown = true; section.shownDefs = mesh.defs;
                uploaded = true;
            }
            if (uploadHead === uploads.length) { uploads.length = 0; uploadHead = 0; }
            return uploaded;
        }
        function drawSections(water) {
            const origin = frame.origin;
            for (let i = 0; i < drawList.length; i++) {
                const section = drawList[i], count = water ? section.waterCount : section.solidCount;
                if (!count) continue;
                // Each mesh is local to its section, placed in world space round the frame's origin, so
                // a new origin moves nothing on screen.
                offset[0] = section.x - origin[0]; offset[1] = section.y - origin[1]; offset[2] = section.z - origin[2];
                gl.uniform3fv(uniforms.offset, offset);
                draw(water ? section.water : section.solid, count);
            }
        }
        function draw(buffer, count, actor = false) {
            if (!count) return;
            const stride = (STRIDE + (actor ? 1 : 0)) * 4;
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
            gl.vertexAttribPointer(attributes.position, 3, gl.FLOAT, false, stride, 0);
            gl.vertexAttribPointer(attributes.uv, 2, gl.FLOAT, false, stride, 12);
            gl.vertexAttribPointer(attributes.color, 4, gl.FLOAT, false, stride, 20);
            gl.vertexAttribPointer(attributes.light, 2, gl.FLOAT, false, stride, 36);
            for (let i = 0; i < BLOCK_ATTRIBUTES.length; i++) gl.enableVertexAttribArray(attributes[BLOCK_ATTRIBUTES[i]]);
            if (actor) {
                gl.enableVertexAttribArray(attributes.part);
                gl.vertexAttribPointer(attributes.part, 1, gl.FLOAT, false, stride, STRIDE * 4);
            } else {
                // Terrain and marks belong to no model part (the shader leaves them where they are).
                gl.disableVertexAttribArray(attributes.part);
                gl.vertexAttrib1f(attributes.part, -1);
            }
            gl.drawArrays(gl.TRIANGLES, 0, count);
        }

        // Static meshes, each model part in its rest place unturned, are shared by matching actors. Every
        // vertex names its part; the pose of each part (its turn about its pivot, the head's look, the
        // body's facing, the walk, the arm swing, crouching and sleeping) goes as uniforms per draw
        // (poseActor): moving 32 mobs must not allocate and upload 32 models at 60 Hz. A held item is drawn
        // the same way: a small mesh of its own whose vertices name the hand's slot (heldMesh), a part after
        // the model's own that takes the pose of the part holding it (`sources`).
        function releaseActorMesh(mesh) {
            for (const draw of mesh.draws) gl.deleteBuffer(draw.buffer);
            for (const byName of mesh.held.values()) for (const held of byName.values()) if (held) gl.deleteBuffer(held.buffer);
            mesh.held.clear();
        }
        function actorDraws(actor) {
            const entity = entities.get(actor.name);
            const skin = actor.skin ? skins.get(actor.skin) : null;
            const image = images.get(skin ?? entity?.tex);
            const make = MODELS[entity?.model];
            const boxed = !make || !image?.texture;
            // The game's light as [sky, block], from the cell at the actor's eyes, where Minecraft samples an
            // entity's light (Entity.getLightProbePosition); positions are relative to the frame's origin.
            // The feet's cell is the block itself when the feet sink into it (soul sand, mud: 2/16 deep) or
            // when a step up is drawn halfway, and a solid block holds no light: with the feet's cell the
            // actor came out black on lit ground.
            const h = actor.height * (actor.baby ? .5 : 1);
            const origin = frame.origin, value = lightValue(Math.floor(actor.position[0]) + origin[0],
                Math.floor(actor.position[1] + h * EYE) + origin[1], Math.floor(actor.position[2]) + origin[2]);
            const light = [value >> 4, value & 15];
            const wool = entity?.layer ? images.get(entity.layer) : null;
            const key = JSON.stringify([actor.name, skin ?? entity?.tex, Boolean(image?.texture), Boolean(wool?.texture), entity?.model,
                actor.slim, actor.baby, actor.size, actor.sheared, actor.wool, actor.width, actor.height, actor.color, ...light]);
            if (actorMeshes.has(key)) {
                const cached = actorMeshes.get(key);
                actorMeshes.delete(key); actorMeshes.set(key, cached);
                return cached;
            }
            const cache = (draws, rig) => {
                // `held`: the meshes of items in each hand, by item name, built when first drawn (heldMesh).
                const value = { ...rig, light, held: new Map(), draws: draws.map(([out, texture]) => {
                    const buffer = gl.createBuffer();
                    return { buffer, texture, count: upload(buffer, new Float32Array(out), gl.STATIC_DRAW, STRIDE + 1) };
                }) };
                if (actorMeshes.size >= 128) {
                    const oldest = actorMeshes.keys().next().value;
                    releaseActorMesh(actorMeshes.get(oldest));
                    actorMeshes.delete(oldest);
                }
                actorMeshes.set(key, value);
                return value;
            };
            const model = boxed ? null : make({ name: actor.name, slim: actor.slim, tall: image.size[1] >= 64, size: actor.size ?? 1 });
            if (!model || model.parts.length > MAX_PARTS) {
                // No shape for this entity: a box with a head, in its colour; one part, which faces and lies
                // down but has no limbs.
                const out = [];
                const w = actor.width, head = Math.min(w * .8, h * .4);
                const cube = (bx, by, bz, bw, bh) => {
                    for (const face of CUBE) {
                        const shade = face.n[1] > 0 ? 1 : face.n[1] < 0 ? .5 : face.n[2] ? .8 : .6;
                        pushQuad(out, face.p.map(([px, py, pz]) => [bx + px * bw - bw / 2, by + py * bh, bz + pz * bw - bw / 2]),
                            [[0, 0], [.01, 0], [.01, .01], [0, .01]], [shade, shade, shade, shade], actor.color, [light, light, light, light], 0);
                    }
                };
                cube(0, 0, 0, w, h - head);
                cube(0, h - head, 0, head, head);
                return cache([[out, atlas]], { parts: 1, slots: 1, sources: new Uint8Array(1), pivots: new Float64Array(3), rest: new Float64Array(3),
                    heads: new Uint8Array(1), roles: {}, hands: {}, neck: new Float64Array(3), neckPart: 0, unit: 0, animate: null, rig: null });
            }
            const neckIndex = model.parts.findIndex((p) => p.head);
            const neck = neckIndex >= 0 ? fromJava(model.parts[neckIndex].pivot) : [0, 24, 0];
            const scale = (model.scale ?? 1) / 16;
            // A baby is half size with a head three quarters the size, as the game draws one.
            const body = actor.baby ? .5 : 1, headSize = actor.baby ? .75 : 1;
            // Model space (view axes) to the mesh's: the actor's size, and a baby's head scaled about its neck.
            const sized = (vertex, head) => vertex.map((value, i) => (head ? neck[i] * body + (value - neck[i]) * headSize : value * body) * scale);
            const n = model.parts.length, roles = {};
            model.parts.forEach((p, i) => { if (p.role) roles[p.role] = i; });
            // A slot after the model's parts for each hand it holds items in, while there is room: the part
            // holding it (`source`) lends it its turn and move, about the hand's own pivot (`at` from the part's).
            const hands = {};
            let slots = n;
            for (const [hand, spec] of Object.entries(model.hands ?? {})) {
                const source = roles[spec.role];
                if (source === undefined || slots >= MAX_PARTS) continue;
                const p = model.parts[source];
                hands[hand] = { slot: slots++, source, head: Boolean(p.head), steps: spec.steps, context: spec.context, left: spec.left === true,
                    pivot: p.pivot.map((value, i) => value + (spec.at?.[i] ?? 0)) };
            }
            const pivots = new Float64Array(slots * 3), rest = new Float64Array(n * 3), heads = new Uint8Array(slots);
            const sources = Uint8Array.from({ length: slots }, (_, i) => i);
            model.parts.forEach((p, i) => {
                pivots.set(sized(fromJava(p.pivot), p.head), i * 3);
                rest.set(p.rot, i * 3);
                heads[i] = p.head ? 1 : 0;
            });
            for (const hand of Object.values(hands)) {
                pivots.set(sized(fromJava(hand.pivot), hand.head), hand.slot * 3);
                heads[hand.slot] = heads[hand.source]; sources[hand.slot] = hand.source;
            }
            const draws = [];
            const build = (parts, texture, size, tint) => {
                const out = [];
                parts.forEach((p, i) => {
                    // A layer's part moves with the model's part of the same role (the sheep's wool on each part).
                    const index = p.role && roles[p.role] !== undefined ? roles[p.role] : i;
                    for (const cube of p.boxes) addBox(out, cube, p.pivot, (vertex) => sized(vertex, p.head), size, light, tint, index);
                });
                draws.push([out, texture]);
            };
            build(model.parts, image.texture, image.size, 0xffffff);
            if (model.layer && wool?.texture && !actor.sheared) build(model.layer, wool.texture, wool.size, WOOL[actor.wool ?? 0] ?? WOOL[0]);
            const animate = ANIMATIONS[model.animation] ?? null;
            return cache(draws, { parts: n, slots, sources, pivots, rest, heads, roles, hands, itemArms: model.itemArms === true,
                neck: Float64Array.from(sized(neck, true)), neckPart: Math.max(0, neckIndex),
                // A pivot move of one model pixel, in the mesh's units.
                unit: body * scale, animate, rig: animate ? animator(poseRot, poseMove, roles) : null,
                // A point in Java's model space (pixels) to the mesh's, for the items it holds.
                place: (vertex, head) => sized(fromJava(vertex), head) });
        }

        // An item def's quads in the hand `hand` of `mesh`: each corner through the hand's steps, the item's
        // display transform and the game's centring (ItemRenderer: translate -0.5), from blocks to model
        // pixels about the hand's pivot, then into the mesh's space; textures from the block atlas, lit as
        // the actor is. The game lights entities from two fixed directions; here each face takes the shade a
        // block face would have in the hand's rest pose, as the model's own faces do.
        const HELD_UV = [[0, 1], [2, 3], [4, 5], [6, 7]];
        // Pushes an item def's quads through the pose `m` (blocks) and `place` (the posed corner to the mesh's
        // space) as vertices of model slot `part`, lit by `light` ([sky, block]).
        function pushItemQuads(out, quads, m, place, light, part) {
            const lights = [light, light, light, light];
            for (const quad of Array.isArray(quads) ? quads : NONE) {
                const p = quad?.p, uv = quad?.uv;
                if (!Array.isArray(p) || p.length !== 12 || !Array.isArray(uv) || uv.length !== 8 || !p.every(Number.isFinite) || !uv.every(Number.isFinite)) continue;
                const points = [0, 1, 2, 3].map((i) => {
                    const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
                    return place(m[0] * x + m[3] * y + m[6] * z + m[9], m[1] * x + m[4] * y + m[7] * z + m[10], m[2] * x + m[5] * y + m[8] * z + m[11]);
                });
                const slot = typeof quad.tex === 'string' ? tiles.get(quad.tex) ?? 0 : 0;
                const tx = (slot % PER_ROW) * TILE, ty = Math.floor(slot / PER_ROW) * TILE;
                const uvs = HELD_UV.map(([u, v]) => [(tx + Math.min(15.98, Math.max(.02, uv[u]))) / ATLAS, (ty + Math.min(15.98, Math.max(.02, uv[v]))) / ATLAS]);
                // The outward normal: the reader winds faces clockwise seen from outside (e2 x e1).
                const e1 = points[1].map((v, i) => v - points[0][i]), e2 = points[3].map((v, i) => v - points[0][i]);
                const n = [e2[1] * e1[2] - e2[2] * e1[1], e2[2] * e1[0] - e2[0] * e1[2], e2[0] * e1[1] - e2[1] * e1[0]];
                const length = Math.hypot(...n) || 1;
                const ny = n[1] / length, nx = Math.abs(n[0] / length), nz = Math.abs(n[2] / length);
                const shade = ny > .7 ? 1 : ny < -.7 ? .5 : nz > nx ? .8 : .6;
                pushQuad(out, points, uvs, [shade, shade, shade, shade], Number.isInteger(quad.tint) ? quad.tint & 0xffffff : 0xffffff, lights, part);
            }
        }
        function heldVertices(def, mesh, hand) {
            const m = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
            for (const [kind, a, b, c] of hand.steps) poseStep(m, kind, a, b, c);
            displayStep(m, displayOf(def, hand.context), hand.left);
            poseStep(m, 't', -.5, -.5, -.5);
            const out = [], [px, py, pz] = hand.pivot;
            pushItemQuads(out, def.quads, m, (x, y, z) => mesh.place([px + 16 * x, py + 16 * y, pz + 16 * z], hand.head), mesh.light, hand.slot);
            return out.length ? new Float32Array(out) : null;
        }
        // The mesh of item `name` in `hand` of an actor mesh, built and uploaded once; null while its def has
        // not come (asked again next draw) and for an item with no shape (Simple view, a shield).
        const HELD_PER_HAND = 16;
        function heldMesh(mesh, hand, name) {
            let byName = mesh.held.get(hand);
            if (!byName) mesh.held.set(hand, byName = new Map());
            if (byName.has(name)) return byName.get(name);
            const def = items.get(name);
            if (!def) return null;
            const data = heldVertices(def, mesh, mesh.hands[hand]);
            const held = data ? { buffer: gl.createBuffer(), count: 0 } : null;
            if (held) held.count = upload(held.buffer, data, gl.STATIC_DRAW, STRIDE + 1);
            // A player going through the hotbar: the oldest items in this hand go first.
            if (byName.size >= HELD_PER_HAND) {
                const oldest = byName.keys().next().value;
                if (byName.get(oldest)) gl.deleteBuffer(byName.get(oldest).buffer);
                byName.delete(oldest);
            }
            byName.set(name, held);
            return held;
        }
        const HELD_HANDS = ['mainHand', 'offHand'];
        // Draws what the actor holds, with the pose poseActor just set (the hand slots take their parts' pose).
        function drawHeld(mesh, actor) {
            let bound = false;
            for (const hand of HELD_HANDS) {
                const name = actor[hand];
                if (typeof name !== 'string' || !name || name.length > 64) continue;
                // WitchItemLayer: a witch's potion goes to her nose.
                const slot = hand === 'mainHand' && name === 'potion' && mesh.hands.potion ? 'potion' : hand;
                if (!mesh.hands[slot]) continue;
                const held = heldMesh(mesh, slot, name);
                if (!held) continue;
                if (!bound) { gl.bindTexture(gl.TEXTURE_2D, atlas); bound = true; }
                draw(held.buffer, held.count, true);
            }
        }

        // A dropped item's copies, still: everything ItemEntityRenderer does after its spin, in the item
        // entity's own space (blocks, y up, the world's axes), as model slot 0. The bob and the spin come
        // before that in the game, so they go per draw as slot 0's pose (drawDrop) and the vertices stay.
        // For copy k of n (renderMultipleFromCount): a flat item's pile starts 0.09375 * (n - 1) / 2 blocks
        // back along its z, scaled by its ground scale, and each copy lies 0.09375 further; every copy after
        // the first moves by random amounts, x and y in +-0.075 for a flat item, x, y and z in +-0.15 for a
        // block. Then ItemRenderer: the ground display transform, then -0.5 to centre the model.
        function dropVertices(shape, copies, light, seed) {
            const display = displayOf(shape, 'ground'), depth = display ? display.scale[2] : 1, flat = shape.flat === true;
            const random = javaRandom(seed), out = [], base = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
            const spread = () => random() * 2 - 1;
            if (flat) poseStep(base, 't', 0, 0, -.09375 * (copies - 1) * .5 * depth);
            for (let k = 0; k < copies; k++) {
                const m = base.slice();
                if (k > 0) {
                    // Java evaluates the offsets in this order: x, y, then z.
                    if (flat) { const x = spread() * .15 * .5, y = spread() * .15 * .5; poseStep(m, 't', x, y, 0); }
                    else { const x = spread() * .15, y = spread() * .15, z = spread() * .15; poseStep(m, 't', x, y, z); }
                }
                displayStep(m, display, false);
                poseStep(m, 't', -.5, -.5, -.5);
                pushItemQuads(out, shape.quads, m, (x, y, z) => [x, y, z], light, 0);
                if (flat) poseStep(base, 't', 0, 0, .09375 * depth);
            }
            return out.length ? new Float32Array(out) : null;
        }
        // Dropped-item meshes by item, copies and light, built and uploaded once, oldest first; null for one
        // whose quads gave no vertex. `lift`: how far the game raises the item above its entity's feet besides
        // the bob, 0.25 times its ground scale's y.
        const dropMeshes = new Map(), DROP_MESHES = 64;
        function dropMesh(name, count, light) {
            const def = items.get(name), shape = def?.ground ?? def;
            if (!Array.isArray(shape?.quads) || !shape.quads.length) return null;
            const copies = renderedCopies(count), key = `${name}:${copies}:${light[0]}:${light[1]}`;
            if (dropMeshes.has(key)) {
                const cached = dropMeshes.get(key);
                dropMeshes.delete(key); dropMeshes.set(key, cached);
                return cached;
            }
            const data = dropVertices(shape, copies, light, hashOf(name));
            const mesh = data ? { buffer: gl.createBuffer(), count: 0, lift: .25 * (displayOf(shape, 'ground')?.scale[1] ?? 1) } : null;
            if (mesh) mesh.count = upload(mesh.buffer, data, gl.STATIC_DRAW, STRIDE + 1);
            if (dropMeshes.size >= DROP_MESHES) {
                const oldest = dropMeshes.keys().next().value;
                if (dropMeshes.get(oldest)) gl.deleteBuffer(dropMeshes.get(oldest).buffer);
                dropMeshes.delete(oldest);
            }
            dropMeshes.set(key, mesh);
            return mesh;
        }
        function releaseDrops() {
            for (const mesh of dropMeshes.values()) if (mesh) gl.deleteBuffer(mesh.buffer);
            dropMeshes.clear();
        }
        // Draws a dropped item whose shape has come, bobbing and spinning at draw time `now` (ms); returns
        // false for anything else (the plain box then stands in, as in Simple view or for a shapeless item).
        // Per item and draw: one 3 x 3 and two 3-vectors of uniforms and one draw call; no vertices.
        function drawDrop(actor, now) {
            if (actor.name !== 'item' || typeof actor.item !== 'string' || !actor.item || actor.item.length > 64) return false;
            // The light at the item's own cell (it is a quarter of a block high), as for any entity.
            const origin = frame.origin, value = lightValue(Math.floor(actor.position[0]) + origin[0],
                Math.floor(actor.position[1] + finite(actor.height, .25) * EYE) + origin[1], Math.floor(actor.position[2]) + origin[2]);
            const mesh = dropMesh(actor.item, actor.count, [value >> 4, value & 15]);
            if (!mesh) return false;
            const age = now / ITEM_TICK_MS, phase = bobOffset(actor.id);
            // ItemEntity.getSpin: (age + partialTicks) / 20 + bobOffs radians about +y (Axis.YP).
            turnMatrix(dropBend, age / 20 + phase);
            // ItemEntityRenderer: up by sin((age + partialTicks) / 10 + bobOffs) * 0.1 + 0.1, plus 0.25 times
            // the ground scale's y.
            dropShift[0] = 0; dropShift[1] = Math.sin(age / 10 + phase) * .1 + .1 + mesh.lift; dropShift[2] = 0;
            placed[0] = actor.position[0]; placed[1] = actor.position[1]; placed[2] = actor.position[2];
            gl.uniform3fv(uniforms.offset, placed);
            gl.uniformMatrix3fv(uniforms.bend, false, dropBend);
            gl.uniform3fv(uniforms.shift, dropShift);
            gl.bindTexture(gl.TEXTURE_2D, atlas);
            draw(mesh.buffer, mesh.count, true);
            return true;
        }

        // The pose of the actor being drawn: per part a bend (mat3) and a shift for the shader, and the
        // actor's place. Written over for every actor; the draw reads them before the next one is posed.
        const bends = new Float32Array(MAX_PARTS * 9), shifts = new Float32Array(MAX_PARTS * 3), placed = new Float32Array(3);
        // Slot 0 of the pose arrays, which is all a dropped item's mesh reads (drawDrop).
        const dropBend = bends.subarray(0, 9), dropShift = shifts.subarray(0, 3);
        const poseRot = new Float64Array(MAX_PARTS * 3), poseMove = new Float64Array(MAX_PARTS * 3);
        const facing = new Float64Array(9), look = new Float64Array(9), facingLook = new Float64Array(9);
        const turned = new Float64Array(9), outer = new Float64Array(9), point = new Float64Array(3), moved = new Float64Array(3);
        const animation = { L: 0, A: 0, attack: 0, headX: 0, crouching: false, mainItem: false, offItem: false };
        const finite = (value, fallback = 0) => Number.isFinite(value) ? value : fallback;
        // Writes the pose of `actor` drawn with `mesh` into bends, shifts and placed. The part's own turn R
        // about its pivot P and its pivot move D, the head's look H about the neck N for the parts that hang
        // from the head, and the body's facing O: v -> O (R (v - P) + P + D), or for the head's parts
        // v -> O (H (R (v - P) + P - N) + N + D_head).
        function poseActor(mesh, actor) {
            const yaw = finite(actor.yaw), pitch = finite(actor.pitch), n = mesh.parts;
            const sleeping = actor.pose === 'sleeping', crouching = actor.pose === 'crouching';
            poseRot.set(mesh.rest); poseMove.fill(0, 0, n * 3);
            if (mesh.animate) {
                animation.L = finite(actor.limbSwing);
                animation.A = Math.min(1, Math.max(0, finite(actor.limbAmount)));
                animation.attack = Math.min(1, Math.max(0, finite(actor.attack)));
                // Java's head.xRot is the look's pitch downwards; Mineflayer's pitch grows upwards.
                animation.headX = -pitch;
                animation.crouching = crouching;
                animation.mainItem = mesh.itemArms === true && typeof actor.mainHand === 'string';
                animation.offItem = mesh.itemArms === true && typeof actor.offHand === 'string';
                mesh.animate(mesh.rig, animation);
            }
            placed[0] = actor.position[0]; placed[1] = actor.position[1]; placed[2] = actor.position[2];
            if (sleeping) {
                // LivingEntityRenderer: a sleeper lies on its back with its head towards the bed's head end,
                // pulled towards the foot by its standing eye height less 0.1 so that it lies on the bed
                // (the server puts a sleeper at the middle of the bed's head block). Without a bed it lies
                // where it is, its head to its facing's left (rotationYaw).
                const bed = Object.hasOwn(BEDS, actor.bed) ? BEDS[actor.bed] : null;
                const dx = bed ? bed[0] : Math.cos(yaw), dz = bed ? bed[1] : Math.sin(yaw);
                if (bed) {
                    const pull = (actor.name === 'player' ? PLAYER_EYE : finite(actor.height) * EYE) * (actor.baby ? .5 : 1) - .1;
                    placed[0] -= dx * pull; placed[2] -= dz * pull;
                }
                // On its back (a quarter turn about x puts the head towards +z and the face up), then the
                // head end towards (dx, dz).
                turnMatrix(facing, Math.atan2(dx, dz), HALF_PI);
            } else turnMatrix(facing, yaw);
            // PlayerRenderer.getRenderOffset: a crouching player is drawn 2/16 of a block lower.
            if (crouching && actor.name === 'player') placed[1] -= .125;
            // The head looks: pitch about x, then the head's turn from the body about y.
            turnMatrix(look, finite(actor.headYaw, yaw) - yaw, pitch);
            multiply(facingLook, facing, look);
            const neck = mesh.neck, unit = mesh.unit;
            // The model's parts, then the hand slots, each with the turn and move of its source part about its
            // own pivot.
            for (let i = 0; i < mesh.slots; i++) {
                const source = mesh.sources[i];
                partMatrix(turned, poseRot[source * 3], poseRot[source * 3 + 1], poseRot[source * 3 + 2]);
                const px = mesh.pivots[i * 3], py = mesh.pivots[i * 3 + 1], pz = mesh.pivots[i * 3 + 2];
                // P - R P: where the turn about the pivot leaves the part.
                transform(point, 0, turned, px, py, pz);
                point[0] = px - point[0]; point[1] = py - point[1]; point[2] = pz - point[2];
                // The pivot move, Java's axes (x left, y down) to the view's; the head's parts take the head's.
                const own = mesh.heads[i] ? mesh.neckPart : source;
                moved[0] = -poseMove[own * 3] * unit; moved[1] = -poseMove[own * 3 + 1] * unit; moved[2] = poseMove[own * 3 + 2] * unit;
                if (mesh.heads[i]) {
                    // Bend O H R, shift O (H (P - R P - N) + N + D_head).
                    multiply(outer, facingLook, turned);
                    transform(point, 0, look, point[0] - neck[0], point[1] - neck[1], point[2] - neck[2]);
                    transform(shifts, i * 3, facing, point[0] + neck[0] + moved[0], point[1] + neck[1] + moved[1], point[2] + neck[2] + moved[2]);
                } else {
                    // Bend O R, shift O (P - R P + D).
                    multiply(outer, facing, turned);
                    transform(shifts, i * 3, facing, point[0] + moved[0], point[1] + moved[1], point[2] + moved[2]);
                }
                bends.set(outer, i * 9);
            }
        }

        // A cell of a mark or a burst, relative to the frame's origin, and a block's palette number.
        const validCell = (at) => Array.isArray(at) && at.length === 3 && at.every((v) => Number.isInteger(v) && Math.abs(v) <= MARK_RANGE);
        const validBlock = (cell) => Number.isInteger(cell) && cell > UNKNOWN && cell <= 0xffff;
        // A frame's marks, checked like its changes: a malformed entry is skipped, never drawn. `face` is -1
        // when the frame names none (anyone's mining but Aro's).
        function readMarks(list) {
            if (!Array.isArray(list) || !list.length) return NONE;
            const out = [];
            for (const mark of list) {
                if (out.length >= MAX_MARKS) break;
                const at = mark?.at, stage = mark?.stage, cell = mark?.cell, face = mark?.face;
                if (!validCell(at) || !Number.isInteger(stage) || stage < 0 || stage > 9 || !validBlock(cell)) continue;
                out.push({ at: [at[0], at[1], at[2]], stage, cell, face: Number.isInteger(face) && face >= 0 && face < FACE_AXIS.length ? face : -1 });
            }
            return out;
        }
        // The mesh of one mark, built once per shape, stage tile and colour. A block whose shape has not
        // come yet is not drawn, and neither is its mark.
        function markMesh(mark) {
            const def = defs.get(mark.cell);
            if (!def) return null;
            const slot = tiles.get(CRACK_TEXTURE(mark.stage)) ?? 0;
            // With the stage's texture its colour is the texture's; Simple view's grey darkens through the
            // same blend (twice the grey times the block: 127.5 of 255 changes nothing).
            const tint = slot ? 0xffffff : Math.round(127.5 * (1 - SIMPLE_DARKEN * (mark.stage + 1))) * 0x010101;
            const key = `${mark.cell}:${slot}:${tint}`;
            if (markMeshes.has(key)) {
                const cached = markMeshes.get(key);
                markMeshes.delete(key); markMeshes.set(key, cached);
                return cached;
            }
            const data = markVertices(def, slot, tint);
            const mesh = data ? { buffer: gl.createBuffer(), count: 0 } : null;
            if (mesh) mesh.count = upload(mesh.buffer, data);
            if (markMeshes.size >= MARK_MESHES) {
                const oldest = markMeshes.keys().next().value;
                if (markMeshes.get(oldest)) gl.deleteBuffer(markMeshes.get(oldest).buffer);
                markMeshes.delete(oldest);
            }
            markMeshes.set(key, mesh);
            return mesh;
        }
        function releaseMarks() {
            for (const mesh of markMeshes.values()) if (mesh) gl.deleteBuffer(mesh.buffer);
            markMeshes.clear();
            marks = NONE;
        }
        // Cracks on blocks being mined, drawn over the terrain the way Minecraft draws them (its crumbling
        // render type): the colour behind times the mark's and the mark's times the colour behind, twice
        // the product, so mid-grey texels change nothing and dark cracks darken; the colour behind keeps
        // its alpha; depth tested but not written, and pulled towards the eye by a polygon offset (the
        // game's -1, -10) so it does not fight the block's own faces.
        function drawMarks() {
            gl.bindTexture(gl.TEXTURE_2D, atlas);
            gl.enable(gl.BLEND);
            gl.blendFuncSeparate(gl.DST_COLOR, gl.SRC_COLOR, gl.ZERO, gl.ONE);
            gl.depthMask(false);
            gl.enable(gl.POLYGON_OFFSET_FILL);
            gl.polygonOffset(-1, -10);
            // The game's crumbling shader drops texels under 0.1 alpha.
            gl.uniform1f(uniforms.cutoff, .1);
            gl.uniform1f(uniforms.crumble, 1);
            for (const mark of marks) {
                const mesh = markMesh(mark);
                if (!mesh) continue;
                offset[0] = mark.at[0]; offset[1] = mark.at[1]; offset[2] = mark.at[2];
                gl.uniform3fv(uniforms.offset, offset);
                draw(mesh.buffer, mesh.count);
            }
            gl.uniform1f(uniforms.crumble, 0);
            gl.polygonOffset(0, 0);
            gl.disable(gl.POLYGON_OFFSET_FILL);
            gl.disable(gl.BLEND);
            gl.depthMask(true);
        }

        // Block particles (PARTICLE_TICK_MS and the rest above). `particles` holds the live ones, oldest first,
        // P_FLOATS each; their world positions are absolute, so a new frame origin moves none of them.
        const particles = new Float64Array(MAX_PARTICLES * P_FLOATS), particleVertices = new Float32Array(MAX_PARTICLES * 6 * STRIDE);
        let particleCount = 0, particleClock = 0, particleBuffer = null, burstEpoch = null, lastBurst = 0;
        const particleRight = new Float64Array(3), particleUp = new Float64Array(3), particleRgb = new Float64Array(3);
        // When each block being mined next gives off dust, by its world cell.
        const dust = new Map();
        // What a block's particles look like, per def: the box they come from and the texture they are cut from.
        const particleLooks = new WeakMap();
        // The game cuts a block's particles from its model's particle texture (TerrainParticle:
        // getParticleIcon). A def carries only its faces' textures, so this takes the one covering most of the
        // block's faces, an untinted one on a tie (a grass block's sides over their tinted overlay; the game
        // gives a grass block dirt, untinted). The box is the bounds of those faces within the cell; the game
        // fills each box of the block's collision shape, so stairs get one grid here where the game has two.
        // Water a block stands in is not the block. Simple view: the whole cell (the cube its mesh draws).
        // Null for a block nothing is drawn for.
        function particleLook(def) {
            if (particleLooks.has(def)) return particleLooks.get(def);
            let look = null;
            if (def.box) look = { bounds: [0, 0, 0, 1, 1, 1], tex: null, tint: 0 };
            else if (Array.isArray(def.quads)) {
                const bounds = [1, 1, 1, 0, 0, 0], areas = new Map();
                let faces = 0;
                for (const quad of def.quads) {
                    const p = quad?.p;
                    if (!Array.isArray(p) || p.length !== 12 || !p.every(Number.isFinite) || FLUID_TEXTURES.has(quad.tex)) continue;
                    faces++;
                    for (let i = 0; i < 12; i++) {
                        const value = Math.min(1, Math.max(0, p[i])), axis = i % 3;
                        bounds[axis] = Math.min(bounds[axis], value); bounds[axis + 3] = Math.max(bounds[axis + 3], value);
                    }
                    if (typeof quad.tex !== 'string') continue;
                    // The face's area, |e1 x e2|.
                    const ax = p[3] - p[0], ay = p[4] - p[1], az = p[5] - p[2], bx = p[9] - p[0], by = p[10] - p[1], bz = p[11] - p[2];
                    const entry = areas.get(quad.tex) ?? { area: 0, tint: quad.tint };
                    entry.area += Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
                    areas.set(quad.tex, entry);
                }
                if (faces) {
                    let tex = null, best = null;
                    for (const [key, entry] of areas) {
                        const more = !best || entry.area > best.area + 1e-6, tie = best && Math.abs(entry.area - best.area) <= 1e-6;
                        if (more || (tie && best.tint && !entry.tint)) { tex = key; best = entry; }
                    }
                    look = { bounds, tex, tint: best?.tint ?? 0 };
                }
            }
            particleLooks.set(def, look);
            return look;
        }
        // TerrainParticle: rCol = gCol = bCol = 0.6, times the block's colour (BlockColors.getColor: the biome's
        // colour for a tinted texture, the cell's biome as the mesh takes it). Simple view, and a texture not in
        // the atlas, take the colour the mesh gives the block there (fallbackColor). Writes particleRgb and
        // returns the atlas tile the particles are cut from (0, white, for a plain colour).
        function particleColour(def, look, x, y, z) {
            const slot = look.tex ? tiles.get(look.tex) : undefined;
            let colour;
            if (slot === undefined) colour = fallbackColor(String(def.name ?? ''));
            else if (typeof look.tint === 'string') {
                const section = sections.get(sectionKey(x >> 4, y >> 4, z >> 4));
                colour = tints[section?.biomes?.[(z & 15) * SECTION + (x & 15)]]?.[TINTS[look.tint]] ?? 0xffffff;
            } else colour = Number.isInteger(look.tint) && look.tint ? look.tint & 0xffffff : 0xffffff;
            particleRgb[0] = .6 * (colour >> 16) / 255; particleRgb[1] = .6 * ((colour >> 8) & 255) / 255; particleRgb[2] = .6 * (colour & 255) / 255;
            return slot ?? 0;
        }
        // Room for `count` more particles: the oldest go first.
        function makeRoom(count) {
            const over = particleCount + count - MAX_PARTICLES;
            if (over <= 0) return;
            if (over >= particleCount) { particleCount = 0; return; }
            particles.copyWithin(0, over * P_FLOATS, particleCount * P_FLOATS);
            particleCount -= over;
        }
        // One TerrainParticle at world (x, y, z), pushed by (xa, ya, za), cut from atlas tile `slot` in
        // particleRgb, from the block at cell (bx, by, bz). `hit`: a mining hit's (ParticleEngine.crack).
        function addParticle(x, y, z, xa, ya, za, slot, bx, by, bz, hit) {
            makeRoom(1);
            // The tick clock starts with the first particle, so its first move comes a whole tick later.
            if (!particleCount) particleClock = performance.now();
            const o = particleCount++ * P_FLOATS;
            // Particle(level, x, y, z, xa, ya, za): the push plus up to 0.4 at random each way, scaled to a
            // length of (random + random + 1) * 0.15 * 0.4, then 0.1 more upwards.
            let xd = xa + (Math.random() * 2 - 1) * .4, yd = ya + (Math.random() * 2 - 1) * .4, zd = za + (Math.random() * 2 - 1) * .4;
            const speed = (Math.random() + Math.random() + 1) * .15, length = Math.hypot(xd, yd, zd) || 1;
            xd = xd / length * speed * .4; yd = yd / length * speed * .4 + .1; zd = zd / length * speed * .4;
            // SingleQuadParticle: quadSize = 0.1 * (random * 0.5 + 0.5) * 2; TerrainParticle halves it.
            let size = .1 * (Math.random() * .5 + .5);
            // ParticleEngine.crack: setPower(0.2) (xd and zd times 0.2, yd (yd - 0.1) * 0.2 + 0.1), scale(0.6).
            if (hit) { xd *= .2; yd = (yd - .1) * .2 + .1; zd *= .2; size *= .6; }
            particles[o + P_X] = particles[o + P_XO] = x;
            particles[o + P_X + 1] = particles[o + P_XO + 1] = y;
            particles[o + P_X + 2] = particles[o + P_XO + 2] = z;
            particles[o + P_D] = xd; particles[o + P_D + 1] = yd; particles[o + P_D + 2] = zd;
            particles[o + P_AGE] = 0;
            // Particle(level, x, y, z): lifetime = (int) (4 / (random * 0.9 + 0.1)), 4 to 40 ticks.
            particles[o + P_LIFE] = Math.floor(4 / (Math.random() * .9 + .1));
            particles[o + P_SIZE] = size;
            // TerrainParticle: uo, vo = random * 3, and the piece runs from uo / 4 to (uo + 1) / 4 of the
            // texture each way: a quarter of the tile (4 of its 16 texels) from up to three quarters in.
            particles[o + P_U] = (slot % PER_ROW) * TILE + Math.random() * 3 * TILE / 4;
            particles[o + P_V] = Math.floor(slot / PER_ROW) * TILE + Math.random() * 3 * TILE / 4;
            particles[o + P_RGB] = particleRgb[0]; particles[o + P_RGB + 1] = particleRgb[1]; particles[o + P_RGB + 2] = particleRgb[2];
            particles[o + P_CELL] = bx; particles[o + P_CELL + 1] = by; particles[o + P_CELL + 2] = bz;
        }
        // ParticleEngine.destroy: over the block's box, a grid of max(2, ceil(size / 0.25)) fragments each way
        // (4 x 4 x 4 for a whole block, sizes capped at 1), each at the middle of its grid cell and pushed out
        // from the box's middle by its place in the grid less 0.5 each way.
        function spawnBurst(cell, x, y, z) {
            const def = defs.get(cell), look = def ? particleLook(def) : null;
            if (!look) return;
            const slot = particleColour(def, look, x, y, z), [x0, y0, z0, x1, y1, z1] = look.bounds;
            const dx = Math.min(1, x1 - x0), dy = Math.min(1, y1 - y0), dz = Math.min(1, z1 - z0);
            const nx = Math.max(2, Math.ceil(dx / .25)), ny = Math.max(2, Math.ceil(dy / .25)), nz = Math.max(2, Math.ceil(dz / .25));
            makeRoom(nx * ny * nz);
            for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++) {
                const fx = (i + .5) / nx, fy = (j + .5) / ny, fz = (k + .5) / nz;
                addParticle(x + fx * dx + x0, y + fy * dy + y0, z + fz * dz + z0, fx - .5, fy - .5, fz - .5, slot, x, y, z, false);
            }
        }
        // Nobody tells Aro which face another player mines: the face of the block's box that most faces the
        // camera (along the axis on which the eye is furthest from the box's middle), the side Aro sees mined.
        function faceTowardsEye(bounds, x, y, z) {
            const dx = eyeWorld[0] - (x + (bounds[0] + bounds[3]) / 2), dy = eyeWorld[1] - (y + (bounds[1] + bounds[4]) / 2);
            const dz = eyeWorld[2] - (z + (bounds[2] + bounds[5]) / 2), ax = Math.abs(dx), ay = Math.abs(dy), az = Math.abs(dz);
            if (ay >= ax && ay >= az) return dy < 0 ? 0 : 1;
            return az >= ax ? (dz < 0 ? 2 : 3) : (dx < 0 ? 4 : 5);
        }
        // ParticleEngine.crack: a hit particle at a random place on the face being mined, 0.1 in from the box's
        // edges and 0.1 out from the face, with no push of its own (setPower and scale in addParticle).
        const dustAt = new Float64Array(3);
        function spawnDust(mark, x, y, z) {
            const def = defs.get(mark.cell), look = def ? particleLook(def) : null;
            if (!look) return;
            const slot = particleColour(def, look, x, y, z), b = look.bounds, base = [x, y, z];
            for (let axis = 0; axis < 3; axis++) dustAt[axis] = base[axis] + Math.random() * (b[axis + 3] - b[axis] - .2) + .1 + b[axis];
            const face = mark.face >= 0 ? mark.face : faceTowardsEye(b, x, y, z), axis = FACE_AXIS[face];
            dustAt[axis] = base[axis] + (FACE_FAR[face] ? b[axis + 3] + .1 : b[axis] - .1);
            addParticle(dustAt[0], dustAt[1], dustAt[2], 0, 0, 0, slot, x, y, z, true);
        }
        // A frame's bursts, checked like its marks. Each id is drawn once per sampler (its epoch): the sampler
        // repeats a burst over a few frames and counts ids up, so only ids above the last one drawn are new.
        function readBursts(next) {
            if (next.epoch !== burstEpoch) { burstEpoch = next.epoch; lastBurst = 0; }
            const list = next.bursts;
            if (!Array.isArray(list)) return;
            for (let i = 0; i < list.length && i < MAX_BURSTS; i++) {
                const id = list[i]?.id, at = list[i]?.at, cell = list[i]?.cell;
                if (!Number.isSafeInteger(id) || id <= lastBurst) continue;
                lastBurst = id;
                if (validCell(at) && validBlock(cell)) spawnBurst(cell, at[0] + next.origin[0], at[1] + next.origin[1], at[2] + next.origin[2]);
            }
        }
        const dustKey = (mark, origin) => `${mark.at[0] + origin[0]},${mark.at[1] + origin[1]},${mark.at[2] + origin[2]}`;
        // Dust off each block being mined: the first when its mark appears, then every DUST_MS; a mark that
        // is gone takes its beat with it (pruneDust).
        function mineDust(now) {
            if (!marks.length) return;
            const origin = frame.origin;
            for (const mark of marks) {
                const key = dustKey(mark, origin), next = dust.get(key);
                if (next !== undefined && now < next) continue;
                dust.set(key, next === undefined || now - next >= DUST_MS ? now + DUST_MS : next + DUST_MS);
                spawnDust(mark, mark.at[0] + origin[0], mark.at[1] + origin[1], mark.at[2] + origin[2]);
            }
        }
        function pruneDust(origin) {
            if (!dust.size) return;
            const kept = new Set(marks.map((mark) => dustKey(mark, origin)));
            for (const key of dust.keys()) if (!kept.has(key)) dust.delete(key);
        }
        // Particle.tick for every particle, once per 50 ms since the last: keep the old place (drawn from
        // between ticks), go once older than the lifetime, fall 0.04 (TerrainParticle's gravity 1), move, and
        // slow to 0.98 (friction). The move hits nothing: this window does not hold the cells (the mesh worker
        // does), and the ground's depth hides a fragment from the moment it sinks in, so it reads as landing
        // there. The game stops it on the ground instead and slows it to 0.7 sideways there.
        function tickParticles() {
            let kept = 0;
            for (let i = 0; i < particleCount; i++) {
                const o = i * P_FLOATS;
                particles[o + P_XO] = particles[o]; particles[o + P_XO + 1] = particles[o + 1]; particles[o + P_XO + 2] = particles[o + 2];
                if (particles[o + P_AGE]++ >= particles[o + P_LIFE]) continue;
                particles[o + P_D + 1] -= .04;
                particles[o] += particles[o + P_D]; particles[o + 1] += particles[o + P_D + 1]; particles[o + 2] += particles[o + P_D + 2];
                particles[o + P_D] *= .98; particles[o + P_D + 1] *= .98; particles[o + P_D + 2] *= .98;
                if (kept !== i) particles.copyWithin(kept * P_FLOATS, o, o + P_FLOATS);
                kept++;
            }
            particleCount = kept;
        }
        function stepParticles(now) {
            if (!particleCount) { particleClock = now; return; }
            let ticks = Math.floor((now - particleClock) / PARTICLE_TICK_MS);
            if (ticks <= 0) return;
            particleClock += ticks * PARTICLE_TICK_MS;
            for (ticks = Math.min(ticks, MAX_PARTICLE_TICKS); ticks > 0 && particleCount; ticks--) tickParticles();
        }
        // SingleQuadParticle.render: a square facing the camera (along its right and up), 2 x quadSize across,
        // at the place between the last tick and this one. TerrainParticle.getU0/U1/V0/V1: the corner at the
        // camera's left and bottom shows the piece's (uo / 4, vo / 4), the right and top (uo + 1) / 4, as in
        // the game. Lit by the light in its cell or, where that is 0 (inside a block), its block's own cell
        // (TerrainParticle.getLightColor). Opaque and cut out at alpha 0.1, depth tested and written, as the
        // game's terrain particle sheet; after the cracks and before water, so water in front blends over them.
        function drawParticles(now) {
            const origin = frame.origin, partial = Math.min(1, Math.max(0, (now - particleClock) / PARTICLE_TICK_MS));
            const right = particleRight, up = particleUp;
            let w = 0;
            for (let i = 0; i < particleCount; i++) {
                const o = i * P_FLOATS;
                const x = particles[o + P_XO] + (particles[o] - particles[o + P_XO]) * partial;
                const y = particles[o + P_XO + 1] + (particles[o + 1] - particles[o + P_XO + 1]) * partial;
                const z = particles[o + P_XO + 2] + (particles[o + 2] - particles[o + P_XO + 2]) * partial;
                let light = lightValue(Math.floor(x), Math.floor(y), Math.floor(z));
                if (light === 0) light = lightValue(particles[o + P_CELL], particles[o + P_CELL + 1], particles[o + P_CELL + 2]);
                const size = particles[o + P_SIZE], u = particles[o + P_U], v = particles[o + P_V];
                const u0 = (u + .02) / ATLAS, u1 = (u + TILE / 4 - .02) / ATLAS, v0 = (v + .02) / ATLAS, v1 = (v + TILE / 4 - .02) / ATLAS;
                const lx = x - origin[0], ly = y - origin[1], lz = z - origin[2];
                for (const [cx, cy] of PARTICLE_CORNERS) {
                    particleVertices[w++] = lx + (right[0] * cx + up[0] * cy) * size;
                    particleVertices[w++] = ly + (right[1] * cx + up[1] * cy) * size;
                    particleVertices[w++] = lz + (right[2] * cx + up[2] * cy) * size;
                    particleVertices[w++] = cx < 0 ? u0 : u1;
                    particleVertices[w++] = cy < 0 ? v0 : v1;
                    particleVertices[w++] = particles[o + P_RGB]; particleVertices[w++] = particles[o + P_RGB + 1]; particleVertices[w++] = particles[o + P_RGB + 2];
                    particleVertices[w++] = 1;
                    particleVertices[w++] = light >> 4; particleVertices[w++] = light & 15;
                }
            }
            if (!particleBuffer) {
                particleBuffer = gl.createBuffer();
                gl.bindBuffer(gl.ARRAY_BUFFER, particleBuffer);
                gl.bufferData(gl.ARRAY_BUFFER, particleVertices.byteLength, gl.DYNAMIC_DRAW);
            } else gl.bindBuffer(gl.ARRAY_BUFFER, particleBuffer);
            gl.bufferSubData(gl.ARRAY_BUFFER, 0, particleVertices.subarray(0, w));
            gl.bindTexture(gl.TEXTURE_2D, atlas);
            gl.uniform1f(uniforms.cutoff, .1);
            offset[0] = offset[1] = offset[2] = 0;
            gl.uniform3fv(uniforms.offset, offset);
            draw(particleBuffer, particleCount * 6);
        }
        function clearParticles() {
            particleCount = 0;
            dust.clear();
        }

        function redraw(now = performance.now()) {
            if (!frame || gl.isContextLost() || !canvas.clientHeight) return;
            const began = metrics ? performance.now() : 0;
            const pose = motion.at(now);
            if (atlasDirty) {
                gl.bindTexture(gl.TEXTURE_2D, atlas);
                gl.generateMipmap(gl.TEXTURE_2D);
                atlasDirty = false;
            }
            if (uploadHead < uploads.length) {
                const uploadBegan = metrics ? performance.now() : 0;
                const uploaded = uploadMeshes();
                if (metrics && uploaded) meshUploadMs = Math.max(meshUploadMs, performance.now() - uploadBegan);
                if (uploaded) checkReady();
            }
            const { yaw, pitch, eye } = pose;
            const { fov, dimension } = frame;
            const clientWidth = canvas.clientWidth, clientHeight = canvas.clientHeight;
            if (clientWidth !== viewportWidth || clientHeight !== viewportHeight) {
                resizeAt = viewportWidth ? now + 120 : now;
                viewportWidth = clientWidth; viewportHeight = clientHeight;
            }
            // Keep the drawing buffer while an edge is moving. Reallocating its colour/depth
            // storage for every mouse step stalls the GPU; CSS still follows the native edge.
            if (!backingReady || now >= resizeAt) {
                // At most a 1280×720 pixel budget in any window shape: the fallback view
                // should not look coarser than the Minecraft capture it stands in for.
                const pixelRatio = Math.min(window.devicePixelRatio, Math.sqrt(1280 * 720 / (clientWidth * clientHeight)));
                const width = Math.max(1, Math.round(clientWidth * pixelRatio));
                const height = Math.max(1, Math.round(clientHeight * pixelRatio));
                if (canvas.width !== width) canvas.width = width;
                if (canvas.height !== height) canvas.height = height;
                backingReady = true;
            }
            const width = canvas.width, height = canvas.height;
            const sy = Math.sin(yaw), cy = Math.cos(yaw), sp = Math.sin(pitch), cp = Math.cos(pitch);
            // Same Minecraft eye axes as the engine's observation camera.
            gl.uniform3fv(uniforms.eye, eye);
            gl.uniform3f(uniforms.forward, -sy * cp, sp, -cy * cp);
            gl.uniform3f(uniforms.right, cy, 0, -sy);
            gl.uniform3f(uniforms.up, sy * sp, cp, cy * sp);
            const zoom = 1 / Math.tan(Math.min(110, Math.max(30, fov)) * Math.PI / 360);
            gl.uniform2f(uniforms.scale, zoom * clientHeight / clientWidth, zoom);
            // Fog from 5/8 of the reach to the reach, the far plane at twice the reach: at today's 24 blocks
            // the 15, 24 and 48 the view always had.
            const reach = Number.isFinite(frame.reach) && frame.reach > 0 ? frame.reach : DEFAULT_REACH, far = 2 * reach;
            gl.uniform2f(uniforms.fogRange, .625 * reach, reach);
            gl.uniform2f(uniforms.clip, (far + NEAR) / (far - NEAR), 2 * far * NEAR / (far - NEAR));
            const world = String(dimension).includes('nether') ? 'nether' : String(dimension).includes('end') ? 'end' : 'overworld';
            if (canvas.dataset.dimension !== world) canvas.dataset.dimension = world;
            // Night takes up to 11 levels of sky light away and darkens the overworld's sky with it.
            const darken = world === 'overworld' ? Math.min(11, Math.max(0, Number(frame.darken) || 0)) : 0;
            const sky = SKY[world], night = darken / 11;
            const [top, horizonColor] = sky.night ? sky.day.map((color, i) => color.map((v, k) => v + (sky.night[i][k] - v) * night)) : sky.day;
            const css = (color) => `rgb(${color.map((v) => Math.round(v * 255)).join(' ')})`;
            canvas.style.setProperty('--sky-top', css(top));
            canvas.style.setProperty('--sky-horizon', css(horizonColor));
            // The sky behind meets the fog at the horizon, wherever Aro is looking (mini.css).
            const horizon = Math.min(100, Math.max(0, 50 * (1 + Math.tan(pitch) * zoom)));
            canvas.style.setProperty('--horizon', `${horizon.toFixed(1)}%`);
            // Underground the fog is dark: Minecraft dims it by the sky light where the eye is.
            const origin = frame.origin;
            const eyeSky = world === 'overworld' ? (lightValue(Math.floor(eye[0]) + origin[0], Math.floor(eye[1]) + origin[1], Math.floor(eye[2]) + origin[2]) >> 4) / 15 : 1;
            const dim = Math.max(.08, eyeSky / (4 - 3 * eyeSky));
            gl.uniform3fv(uniforms.fog, horizonColor.map((value) => value * dim));
            gl.uniform1f(uniforms.darken, darken);
            gl.uniform1f(uniforms.ambient, sky.ambient);
            gl.uniform1f(uniforms.lift, sky.lift);
            gl.viewport(0, 0, width, height);
            gl.clearColor(0, 0, 0, 0);
            gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
            gl.disable(gl.BLEND);
            gl.depthMask(true);
            gl.uniform1f(uniforms.cutoff, .5);
            gl.uniform1f(uniforms.blended, 0);
            gl.uniform1f(uniforms.crumble, 0);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, atlas);
            drawSections(false);
            // A dropped item never stops bobbing and spinning, so while one is drawn the view keeps drawing.
            let spinning = false;
            for (const actor of pose.actors) {
                if (drawDrop(actor, now)) { spinning = true; continue; }
                const mesh = actorDraws(actor);
                poseActor(mesh, actor);
                gl.uniform3fv(uniforms.offset, placed);
                gl.uniformMatrix3fv(uniforms.bend, false, bends);
                gl.uniform3fv(uniforms.shift, shifts);
                for (const part of mesh.draws) {
                    gl.bindTexture(gl.TEXTURE_2D, part.texture);
                    draw(part.buffer, part.count, true);
                }
                drawHeld(mesh, actor);
            }
            // Cracks after the solid terrain and the actors, before water, as Minecraft orders them. Their
            // own small meshes: a crack that grows never re-meshes a section.
            if (marks.length) drawMarks();
            // Block particles: moved on to now, dust added off the blocks being mined, then drawn facing the camera.
            stepParticles(now);
            mineDust(now);
            if (particleCount) {
                particleRight[0] = cy; particleRight[1] = 0; particleRight[2] = -sy;
                particleUp[0] = sy * sp; particleUp[1] = cp; particleUp[2] = cy * sp;
                drawParticles(now);
            }
            // Water and stained glass last, blended over what is behind them.
            gl.bindTexture(gl.TEXTURE_2D, atlas);
            gl.enable(gl.BLEND);
            // Keep the canvas opaque where water lies over the ground.
            gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
            gl.depthMask(false);
            gl.uniform1f(uniforms.cutoff, .01);
            gl.uniform1f(uniforms.blended, 1);
            drawSections(true);
            gl.depthMask(true);
            if (metrics) {
                measuredDraws++;
                if (lastDrawAt !== null) {
                    maxDrawGap = Math.max(maxDrawGap, now - lastDrawAt);
                    recordGap(drawGaps, now - lastDrawAt, now);
                }
                lastDrawAt = now;
                let moved = cameraMeasured && (Math.abs(yaw - lastCamera[3]) > .00001 || Math.abs(pitch - lastCamera[4]) > .00001);
                for (let i = 0; i < 3; i++) {
                    const coordinate = eye[i] + frame.origin[i];
                    if (cameraMeasured && Math.abs(coordinate - lastCamera[i]) > .00001) moved = true;
                    lastCamera[i] = coordinate;
                }
                lastCamera[3] = yaw; lastCamera[4] = pitch; cameraMeasured = true;
                if (moved) measuredMotion++;
                drawCosts.push(performance.now() - began);
                if (drawCosts.length > 120) drawCosts.shift();
            }
            if (now - nextDrawAt > drawInterval) nextDrawAt = now;
            nextDrawAt += drawInterval;
            // Meshes past this frame's upload budget go up in the next one. Live particles keep moving, so the
            // view keeps drawing until the last one is gone, and then goes idle again.
            if (pose.pending || spinning || particleCount || now < resizeAt || uploadHead < uploads.length) schedule();
        }
        function schedule() {
            if (scheduled !== null) return;
            const requestedAt = metrics ? performance.now() : 0;
            scheduled = requestAnimationFrame((now) => {
                scheduled = null;
                // Measure only time spent waiting for a requested animation callback. An idle
                // scene intentionally stops requesting frames, so its silence is not a stall.
                if (metrics) rafWaitMs = Math.max(rafWaitMs, performance.now() - requestedAt);
                // A 120/144 Hz display need not double the preview's GPU and geometry work.
                if (now + 1 < nextDrawAt) { schedule(); return; }
                redraw(now);
            });
        }
        // Forgets every section and frees its buffers; the sampler sends them all again.
        function resetTerrain() {
            stopMesher();
            meshBroken = false;
            for (const section of drawList) freeBuffers(section);
            sections.clear(); drawList.length = 0;
            dirty.clear(); urgent.clear(); incomplete.clear();
            uploads.length = 0; uploadHead = 0;
            ready = false;
            // Particles belong to the terrain they came from (another dimension, a lost world).
            clearParticles();
        }
        function reset() {
            resetTerrain();
            for (const mesh of actorMeshes.values()) releaseActorMesh(mesh);
            actorMeshes.clear();
            // Mark and dropped-item meshes name this epoch's shapes and atlas tiles.
            releaseMarks();
            releaseDrops();
            if (particleBuffer) { gl.deleteBuffer(particleBuffer); particleBuffer = null; }
            // A sampler epoch may belong to another Minecraft version or resource pack. Keys
            // alone cannot identify its PNG contents, and old decodes must not revive a hidden view.
            assetGeneration++;
            for (const image of images.values()) if (image.texture) gl.deleteTexture(image.texture);
            images.clear(); entities.clear(); skins.clear(); items.clear();
            if (tiles.size && !gl.isContextLost()) initializeAtlas();
            tiles.clear(); atlasDirty = false;
            defs = new Map(); lightDefs = new Map(); tints = [];
        }
        return {
            redraw: schedule,
            // Staging diagnostics expose numerical timing/counts only, never scene contents.
            readMetrics() {
                if (!metrics) return null;
                const now = performance.now(), elapsed = Math.max(1, now - measuredAt);
                const sorted = [...drawCosts].sort((a, b) => a - b);
                const value = { elapsedMs: elapsed, fps: measuredDraws * 1000 / elapsed, updates: measuredUpdates * 1000 / elapsed,
                    motionFps: measuredMotion * 1000 / elapsed, frameMs: sorted[Math.floor(sorted.length * .95)] ?? 0,
                    maxFrameGapMs: maxDrawGap, packetGapMs: maxPacketGap, sourceGapMs: maxSourceGap, sampleMs: maxSampleMs,
                    packetAgeMs: frame ? Math.max(0, Date.now() - frame.time) : 0,
                    renderMs, meshPostMs, meshWaitMs, meshUploadMs, rafWaitMs, terrainUpdates,
                    actorCount: frame?.actors?.length ?? 0, ...motion.readStats?.(),
                    ...readGaps(drawGaps, 'draw'), ...readGaps(inputGaps, 'input') };
                measuredAt = now; measuredDraws = measuredUpdates = measuredMotion = 0;
                maxDrawGap = maxPacketGap = maxSourceGap = maxSampleMs = 0; drawCosts.length = 0;
                renderMs = meshPostMs = meshWaitMs = meshUploadMs = rafWaitMs = terrainUpdates = 0;
                drawGaps = gapWindow(); inputGaps = gapWindow();
                return value;
            },
            render(next) {
                const began = metrics ? performance.now() : 0;
                if (metrics) {
                    const receivedAt = performance.now();
                    measuredUpdates++;
                    if (lastPacketAt !== null) {
                        maxPacketGap = Math.max(maxPacketGap, receivedAt - lastPacketAt);
                        recordGap(inputGaps, receivedAt - lastPacketAt, receivedAt);
                    }
                    lastPacketAt = receivedAt;
                    if (next.epoch === sourceEpoch && lastSourceAt !== null && next.time > lastSourceAt) maxSourceGap = Math.max(maxSourceGap, next.time - lastSourceAt);
                    sourceEpoch = next.epoch; lastSourceAt = next.time;
                    if (Number.isFinite(next.sampleMs)) maxSampleMs = Math.max(maxSampleMs, next.sampleMs);
                    if (next.drop?.length || next.sections?.length || next.changes?.length) terrainUpdates++;
                }
                if (next.epoch !== epoch) { reset(); epoch = next.epoch; }
                else if (frame && next.dimension !== frame.dimension) resetTerrain();
                const newTiles = [], newDefs = [];
                for (const texture of next.textures ?? []) {
                    // Block and item textures are 16 x 16 tiles of the atlas; entity textures and skins images.
                    if (!/^(block|item)\//.test(texture.key)) { addImage(texture.key, texture.png); continue; }
                    const slot = addTile(texture.key, texture.png);
                    if (slot) newTiles.push([texture.key, slot]);
                }
                for (const skin of next.skins ?? []) { addImage(skin.url, skin.png); skins.set(skin.url, skin.url); }
                for (const entity of next.entities ?? []) entities.set(entity.name, entity);
                for (const item of Array.isArray(next.items) ? next.items : NONE) if (typeof item?.name === 'string') items.set(item.name, item);
                for (const def of next.defs ?? []) if (Number.isInteger(def.index)) { defs.set(def.index, def); newDefs.push(def); }
                const newLights = readLightDefs(next.lightDefs);
                const tintsChanged = Array.isArray(next.tints);
                if (tintsChanged) tints = next.tints;
                for (let i = 0; i < 3; i++) eyeWorld[i] = next.eye[i] + next.origin[i];
                motion.push(next, performance.now(), Date.now());
                frame = next;
                applyTerrain(next, newDefs, newTiles, tintsChanged, newLights);
                remeshIncomplete(newDefs, newTiles, tintsChanged);
                // Each frame carries every mark there is now (a frame from an older sampler, none).
                marks = readMarks(next.marks);
                pruneDust(next.origin);
                // Bursts after the terrain: a burst's block shape is its def, its colour the cell's biome.
                readBursts(next);
                pump();
                schedule();
                if (metrics) renderMs = Math.max(renderMs, performance.now() - began);
                // Ready once the blocks round Aro are known and their shapes have come; a block whose
                // shape is still on its way is simply drawn when it arrives.
                return checkReady();
            },
            clear({ keepAssets = false } = {}) {
                if (scheduled !== null) cancelAnimationFrame(scheduled);
                scheduled = null;
                motion.clear();
                frame = null; marks = NONE;
                measuredAt = performance.now(); measuredDraws = measuredUpdates = measuredMotion = 0;
                lastDrawAt = lastPacketAt = lastSourceAt = sourceEpoch = null;
                maxDrawGap = maxPacketGap = maxSourceGap = maxSampleMs = 0;
                renderMs = meshPostMs = meshWaitMs = meshUploadMs = rafWaitMs = terrainUpdates = 0;
                drawGaps = gapWindow(); inputGaps = gapWindow();
                cameraMeasured = false; drawCosts.length = 0;
                // A temporary loss of chunks does not restart the sampler. It will
                // resend terrain but not the models and textures for this epoch.
                if (keepAssets) resetTerrain();
                else { reset(); epoch = null; }
            }
        };
    };
})();
