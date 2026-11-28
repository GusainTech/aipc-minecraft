# Renderer assets

All assets load locally under the renderer's existing self-only content security policy.

## Aro: the companion character

`aro/<expression>.png` (neutral, happy, excited, surprised, thinking, sleepy, sorry, wink, focused, gaming) and `aro/neutral-blink.png`, `aro/thinking-blink.png` are 1920 × 672 atlases built by `scripts/aro/build-art.js` from ten images generated on 2026-10-22 with the Codex CLI's built-in image tool. They draw the redesigned Aro the owner chose that day, following the blue character of the owner's own mockup: one rounded gumdrop body, large navy oval eyes, stubby arms and legs, white over-ear headphones, the same sunset ring with one bead, and one sticker (Aro's head) on the back of the game controller in the focused pose. The references were a Codex edit of that mockup (tail, console and headphone drawings removed, the current ring put back) and the previous renders (for each pose and its eyes only). Gaming (Aro seated at a desk playing on a computer, seen at a three-quarter angle, shown while in Minecraft) is wider than the figure, so it is framed on its own at a smaller scale; the desk, chair and computer, like the controller, are a held object (kept as drawn, never recolored). Prompts, references and source hashes are in [scripts/aro/prompts.md](../../../scripts/aro/prompts.md). Each atlas holds the framed render (left), its part map with shade and highlight (middle) and each part's cover over the body with the body's own shade (right); `aro-rig.js` recolors the body, ring and eyes from them and keeps the original pixels for unchanged parts. The headset is always drawn as rendered, in white. No external artwork, screenshots or private content were supplied to the generator. The 2026-10-19 atlases (silver headset) remain in Git history.

The same atlases draw the creator, the sidebar companion and the How to play figures (`companion-avatar.js`), in the look saved in the creator, and the first-run welcome video (below) in the default look. CSS animates the sidebar's conversation and game poses. The sidebar's Nemesis pose uses a dedicated generated render of Aro gripping a diamond sword with narrowed eyes. It uses the same atlas and recoloring pipeline; the sword keeps its rendered colors. The earlier `amy-pebble.png` body plate and its prompt remain in Git history.

| File | SHA-256 |
| --- | --- |
| `aro/neutral.png` | `8f9d50679cbde8b8032405de60a71ecc90ce508997a6db9f4168c1cc3e9286fd` |
| `aro/neutral-blink.png` | `edf25abef0631d0269ea90bf0212194a2ea3f9fe26e378f7320bdcbc90b449ec` |
| `aro/happy.png` | `ff92ce57c53119db205fe29e00cbaa091bfa895a5f7f352ca221618e7f9edb4f` |
| `aro/excited.png` | `b99aabf4c383da684bc54cef45e81824006ea478de0b4d19cacc9c7dd91a1a31` |
| `aro/surprised.png` | `8d5992ac13875da5cd26880e403dd9d2a1ac22e20a5b00f1b73569420d71f94a` |
| `aro/thinking.png` | `98b6990ec1d5fca408c2558df4499b79b7a47fd61eeb8bc9ed7500bf6783697e` |
| `aro/thinking-blink.png` | `508f1673b3323b2f5066721bc53226e794ccdfc5020223ac25bff2c969382f34` |
| `aro/sleepy.png` | `246c3bfa4211e0e78896b2899e210dc0ac7377eedb76773b0a63bf69374338d1` |
| `aro/sorry.png` | `f8ecbd6a02f64f2599d7ca5c4c9f4fa4baf972f281c009de84dbc963fb7551f8` |
| `aro/wink.png` | `841a3a067bbd87391020dda05ad6318d2a22b28a53a07838f7e9ff53690dcc8d` |
| `aro/focused.png` | `09d7d783c3d028185864e9a2a62d8266a3686da1ab201bde8c88a5ff807dcba0` |
| `aro/gaming.png` | `3bc63e8f437795c00475007eed099440e58c9c40139892d1d5aed9da656b903c` |
| `aro/nemesis.png` | `3172bcdb065ff7c5acec42f542714c753fb8103483a4738d59166c0d2319970d` |

## Inter

`InterVariable.woff2` is the unmodified Inter variable font by the Inter Project Authors, downloaded on 2026-10-15 from the [official repository](https://github.com/rsms/inter), [font file](https://raw.githubusercontent.com/rsms/inter/master/docs/font-files/InterVariable.woff2).

SHA-256: `693b77d4f32ee9b8bfc995589b5fad5e99adf2832738661f5402f9978429a8e3`.

The unchanged SIL Open Font License 1.1 is bundled as `Inter-LICENSE.txt`, from the repository's [license](https://raw.githubusercontent.com/rsms/inter/master/LICENSE.txt). The font and license ship with the app. No remote font service is used.

## Discord symbol

`discord-symbol.svg` is the official black Discord symbol from [Discord's brand assets](https://discord.com/branding), copied byte for byte from the website's `products/server/web/images/discord-symbol.svg` (retrieved 2026-10-16 from https://cdn.prod.website-files.com/6257adef93867e50d84d30e2/66e3d8014ea898f3a4b2156c_Symbol.svg; provenance in `products/server/web/THIRD_PARTY.md`).

SHA-256: `3efc001289994d74fa3f919397259d1e7b8e77188c9161880243965ee284466e`.

The app shows it at its original aspect ratio as a CSS mask filled with the text color, so it reads black in Light and white in Dark (Discord's monochrome symbol colors); the file itself is unmodified. It links to the Aro Discord community. Discord's trademark remains its owner's; no partnership is implied.

## How to play game screens

`how-to-play/` holds the four Minecraft screens in the How to play checklist, in the order a player meets them (owner, 2026-10-21: show real game screens up to the point where the player presses the button in Aro; the owner approved Minecraft screenshots of Aro in use on 2026-10-20). The top session took them on the owner's PC on 2026-10-21 at 1920 x 1017, in Minecraft: Java Edition 1.21.6 in English: the first three with Minecraft's own screenshot key (F2) in a world named "My World", and the chat as a window capture at 18:52 KST, after Aro's in-game name became lowercase (production server, Desktop 0.1.5). Aro's reply is real and unedited.

Each is cropped to 16:9 and saved as WebP (quality 90). Edits, all of them:

- `mc-title.webp` (1120 x 630): only the title screen's buttons (no logo, splash text or copyright line); Singleplayer is marked with a green outline.
- `mc-worlds.webp` (1280 x 720): Select World with My World chosen; Play Selected World is marked. The dates on each second line, shown in the PC's Korean locale, are removed (black on the chosen row, the backdrop blended across on the others).
- `mc-world.webp` (1280 x 720): standing in the world in the morning, HUD on; no edits.
- `mc-chat.webp` (1280 x 720): Aro facing the player under its in-game name tag "aro", and the open chat with the player's "hi aro" and Aro's reply. It was taken before the name was written Aro (2026-10-25), so the tag and the chat still read "aro"; it is shot again after 0.2.0 (#145). The player's name stays as it is (the owner's choice, 2026-10-21). The frame (1536 x 864 from the top left, scaled down) ends above the hotbar, so the empty chat input bar and the Windows activation notice in the capture's corner fall outside.

| File | SHA-256 |
| --- | --- |
| `how-to-play/mc-title.webp` | `0d87dd4984a000125156b41ca7960ee9d402e0222109ec0607b4de0271711d88` |
| `how-to-play/mc-worlds.webp` | `65a78323ebc3b52e7a3147751df585772bab97e21e92443f1288909b7931bff1` |
| `how-to-play/mc-world.webp` | `80c1f3ae6cd1ee256ae0c8ff047c6b2b516025eadffe4ad0cf7aa7cdd16fde74` |
| `how-to-play/mc-chat.webp` | `cb2e6abcc24d983ddc56af64f58922d1a46bdd3dacc89d9299cddd69b830ac1c` |

Minecraft is Mojang's. These are screens of the game in use, without its logo or official art; the app says it is not an official Minecraft product and is not approved by or associated with Mojang or Microsoft. Mojang's guidelines for game screenshots in a commercial app were not confirmed against their current text (minecraft.net did not load on 2026-10-21).

## First-run welcome video

`first-run/welcome.webm` (VP9, 1600 × 1000, 60 fps, 10 s, silent, loops) and `first-run/welcome-poster.webp` (its first frame) are the first-run welcome screen's background (owner request 2026-10-21: a video of Aro going into Minecraft and becoming a Minecraft character; the default player character was fine). They are rendered from `scripts/aro/welcome-video/`; nothing in them is generated by a model.

- `scene.html` and `scene.js` draw one fixed timeline in Chromium: the creator renders `aro/focused.png`, `aro/surprised.png`, `aro/excited.png` and `aro/happy.png` (the left 640 × 672 frame, default look); re-rendered on 2026-10-22 with the redesigned Aro; moved with squash, stretch and arcs; the two game shots below; canvas pixelation, light flashes, square particles, an "Aro" name tag and an "Aro joined the game" chat line set in Inter (not Minecraft's font).
- The two files below were rendered on 2026-10-24 (#157) from the scene with the smaller game screen (420 × 262.5 at x 1275, y 450), which stays clear of the welcome text down to the default 1080 × 800 window, before the name was written Aro: they still show an "aro" name tag and "aro joined the game". Rendering them again from the current scene is deferred (owner decision 2026-10-25, #167).
- The game shots `scripts/aro/welcome-video/shots/character.webp` and `plate.webp` are F2 screenshots from the owner's Minecraft: Java Edition 1.21.6 (survival test world "Aro game test", savanna by a river, 1920 × 1017, HUD hidden with F1), taken on 2026-10-21 by Claude with computer use at the owner's request. `character` is the third-person front view (the owner's account, a default skin); `plate` is the same view from the camera's spot in spectator mode, without the character. The world's time and weather were set by command for the shot. Both were re-encoded once as WebP quality 92 from the PNGs. The owner approved Minecraft screenshots of Aro in use on 2026-10-20; Mojang's usage guidelines for screenshots in a commercial app are still unconfirmed (as for How to play).
- Render: `npx electron scripts/aro/welcome-video/render.cjs <absolute out-dir>` writes 600 PNG frames; ffmpeg 8.1 then runs `ffmpeg -framerate 60 -i frame-%04d.png -c:v libvpx-vp9 -b:v 0 -crf 33 -row-mt 1 -deadline good -cpu-used 2 -pix_fmt yuv420p -an welcome.webm` and `ffmpeg -i frame-0000.png -c:v libwebp -quality 80 welcome-poster.webp`.

| File | SHA-256 |
| --- | --- |
| `first-run/welcome.webm` | `65cc5b4ee4fd3d9dc66806b04274e0fd4b95963086ef5c1a24a41c674f37a812` |
| `first-run/welcome-poster.webp` | `67e5dbacfde8534f12af79ba0efd7040f62951bff44b5ba50a8e6fd004bb3e7b` |
| `scripts/aro/welcome-video/shots/character.webp` (from PNG `2cb2b36e42dc74817c89c2c5cbb6b94a01f3a7a9528637c30376cd0bf49bf4b6`) | `348b81e78576e438137111c96fe6790bff32a01688b291b98ad6d27c7e5a6b1e` |
| `scripts/aro/welcome-video/shots/plate.webp` (from PNG `7080076152d7735a3b7167fcc63c4d8e37ce580dc7b1af1787afdb482371e825`) | `939df247e10793bedf42ced44e5196a6087b8a2766012fb6bc36497678f81293` |
