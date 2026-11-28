# Third-party notices

## Minecraft 26.3 compatibility

Pinned PrismarineJS compatibility sources and their MIT licenses are recorded in `patches/minecraft-26.3/README.md`, `manifest.json`, and the accompanying license files. The patch installer verifies the original and modified dependency files. Minecraft game JARs are not distributed in the companion packages.

## mineflayer-pathfinder

`action/player-app/route-movements.js` adapts `getMoveDropDown`, `getMoveDown` and `getLandingBlock` from mineflayer-pathfinder 2.4.5 `lib/movements.js` (https://github.com/PrismarineJS/mineflayer-pathfinder). Its MIT license is in `minecraft/patches/mineflayer-pathfinder.LICENSE`, beside the patch recipe for its `index.js`.

## Baritone (idea only, no code copied)

Two behaviours were written anew after reading Baritone (https://github.com/cabaletta/baritone, LGPL-3.0); no Baritone code is copied. From `MovementPillar`: before a pillar jump Aro stands within 0.17 blocks of the column's middle, and places the block only once the feet are above the cell being filled (the pillar edits in `minecraft/patches/mineflayer-pathfinder-2.4.5.json`, which also address mineflayer-pathfinder issues #296 and #232). From its movement timeout: a dig on a route counts as progress only for the block's dig time plus a margin (`walkRouteOnce` in `action/player-app/mineflayer.js`, `MOVEMENT_POLICY.stall_dig_margin_ms`).

## Mindcraft

Parts of `observation/player-app/game-observation.js` adapt Mindcraft's inventory aggregation and observation patterns. Source: https://github.com/mindcraft-bots/mindcraft, upstream revision `f6a9556cf756e6bd88a75cc2fa0d5aed7599b101`, and the local Mindcraft `src/agent/library/full_state.js`.

MIT License

Copyright (c) 2024 Kolby Nottingham

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Prismarine Viewer

The vanilla blockstate selection and block model handling in `minecraft/player-app/minecraft-block-models.js` were informed by Prismarine Viewer's `viewer/lib/models.js` and `modelsBuilder.js`, version 1.33.0 (https://github.com/PrismarineJS/prismarine-viewer). The viewport depth pass and worker integration are implemented locally. Minecraft assets are read from the user's installed game and are not included in this repository.

MIT License

Copyright (c) 2020 PrismarineJS

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
