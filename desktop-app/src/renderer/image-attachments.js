(() => {
    'use strict';
    const MAX_FILES = 4, MAX_BYTES = 128 * 1024, MAX_SOURCE_BYTES = 10 * 1024 * 1024;
    async function prepare(file) {
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('Choose a PNG, JPG or WebP photo.');
        if (!file.size || file.size > MAX_SOURCE_BYTES) throw new Error('Choose a photo smaller than 10 MB.');
        let timeout, expired = false, bitmap;
        try {
            bitmap = await Promise.race([
                createImageBitmap(file).then(image => { if (expired) { image.close(); throw new Error('Photo took too long to open. Try another image.'); } return image; }),
                new Promise((_resolve, reject) => { timeout = setTimeout(() => { expired = true; reject(new Error('Photo took too long to open. Try another image.')); }, 10000); })
            ]);
            if (bitmap.width * bitmap.height > 40000000) throw new Error('This photo is too large. Choose one under 40 megapixels.');
            const canvas = document.createElement('canvas');
            for (const edge of [1280, 960, 720, 512]) {
                const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
                canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
                const context = canvas.getContext('2d');
                context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height);
                context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
                for (const quality of [.86, .7, .5]) {
                    const dataUrl = canvas.toDataURL('image/jpeg', quality);
                    if (dataUrl.length - 23 <= Math.floor(MAX_BYTES / 3) * 4) {
                        const leaf = (file.name || 'Pasted image').split(/[\\/]/).at(-1);
                        const name = [...leaf].filter(char => char.charCodeAt(0) >= 32).join('').slice(0, 120) || 'Photo';
                        return { name, dataUrl };
                    }
                }
            }
            throw new Error('Could not prepare this photo. Try a smaller image.');
        } finally { clearTimeout(timeout); bitmap?.close(); }
    }
    window.createImageAttachments = ({ onChange, onSchematics = () => {} }) => {
        const el = id => document.getElementById(id), tray = el('attachment-tray');
        let items = [], processing = 0, revision = 0, disabled = true, disposed = false, queue = Promise.resolve();
        const error = value => { el('attachment-error').textContent = value; el('attachment-error').hidden = !value; };
        function render() {
            tray.replaceChildren(); tray.hidden = items.length === 0;
            el('composer').classList.toggle('has-attachments', items.length > 0);
            for (const item of items) {
                const card = document.createElement('div'); card.className = 'attachment-card';
                const image = document.createElement('img'); image.src = item.dataUrl; image.alt = ''; image.width = image.height = 34;
                const label = document.createElement('span'); label.className = 'attachment-label'; label.textContent = item.name;
                const kind = document.createElement('small'); kind.textContent = 'Photo'; label.append(kind);
                const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'attachment-remove'; remove.textContent = '×';
                remove.setAttribute('aria-label', `Remove ${item.name}`); remove.disabled = disabled;
                remove.addEventListener('click', () => { items = items.filter(value => value !== item); error(''); render(); el('attach-image').focus(); onChange(); });
                card.append(image, label, remove); tray.append(card);
            }
            el('attach-image').disabled = disabled || items.length >= MAX_FILES;
            el('attachment-progress').hidden = processing === 0;
            el('composer').setAttribute('aria-busy', String(processing > 0));
        }
        function add(files) {
            if (disabled || disposed) return;
            const batch = Array.from(files), token = revision;
            if (!batch.length) return;
            error(''); processing++; render(); onChange();
            queue = queue.then(async () => {
                for (const file of batch) {
                    if (token !== revision) break;
                    if (items.length >= MAX_FILES) { error('You can attach up to four photos.'); break; }
                    try { const item = await prepare(file); if (token === revision) items.push(item); }
                    catch (issue) { if (token === revision) error(issue.message || 'Could not open this photo.'); }
                }
            }).finally(() => { processing--; if (!disposed) { render(); onChange(); } });
        }
        el('attach-image').addEventListener('click', () => el('image-files').click());
        // A .litematic chosen with + goes to Aro's schematics (onSchematics), not to the photos.
        el('image-files').addEventListener('change', event => {
            const files = [...event.target.files], schematics = files.filter(file => /\.litematic$/i.test(file.name));
            if (schematics.length) onSchematics(schematics);
            add(files.filter(file => !schematics.includes(file)));
            event.target.value = '';
        });
        el('message-input').addEventListener('paste', event => {
            const images = [...(event.clipboardData?.items ?? [])].filter(item => item.kind === 'file' && item.type.startsWith('image/')).map(item => item.getAsFile()).filter(Boolean);
            if (images.length) {
                event.preventDefault();
                if (disabled) error('Wait for the current reply before attaching a photo.');
                else add(images);
            }
        });
        render();
        return {
            get: () => items.map(item => ({ ...item })), has: () => items.length > 0, busy: () => processing > 0,
            // Photos dropped into the conversation (renderer.js).
            drop(files) { if (disabled) error('Wait for the current reply before attaching a photo.'); else add(files); },
            clear() { revision++; items = []; error(''); render(); },
            restore(images, message) { revision++; items = images.map(image => ({ ...image })); error(message); render(); },
            setDisabled(value) { if (disabled !== value) { disabled = value; render(); } },
            dispose() { disposed = true; revision++; items = []; }
        };
    };
})();
