# Desktop identity

`companion.ico` and `companion.png` are the Aro app icon: the head, white headphones, a waving arm and the orbit ring of the
Aro design redrawn on 2026-10-22, in its default colors. The image was generated that day with the Codex CLI's built-in image
tool (`codex exec --skip-git-repo-check -s workspace-write -i ref-n2-front.png -i ref-old-icon.png -`: the owner-picked design's
front view, see `scripts/aro/prompts.md`, and the previous icon for the composition only). Source image (1254 × 1254,
transparent, not committed): SHA-256 `394c7f79556217d1a3568042fa91d44e87ceae4fd1bfff75eba4caafa3e0622a`. No external artwork
is included. The 2026-10-19 icon (silver headset) remains in Git history.

`companion.ico` holds PNG entries at 16, 24, 32, 48, 64, 128 and 256px, resized from the source
with Lanczos filtering (standard six-byte header and one 16-byte directory entry per PNG);
`companion.png` is the 256px entry. Electron loads the ICO for the BrowserWindow and the taskbar;
electron-builder embeds it in the executable with resource editing enabled and executable signing
disabled for the local unpacked build. The earlier pebble icon (`companion.svg`) is no longer
shipped; it remains in Git history.
