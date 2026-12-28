import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { SHARE_ASSET_LINK } from '../functions/_shared/share-assets.js';
import { fetchPublicResources } from '../functions/_shared/share-inline.js';

const share = '/wec-counselor-leave-apps/leave/share/';

// Read from the same public directory that will be uploaded with the bundle.
export async function prepareShareInline(workspace) {
    const publicRoot = path.join(workspace, 'public');
    const replacements = await fetchPublicResources({
        async fetch(request) {
            const url = new URL(request.url);
            const file = path.join(publicRoot, url.pathname.slice(1));
            if (!file.startsWith(publicRoot + path.sep)) throw Error('Invalid share asset path');
            const bytes = await readFile(file);
            const script = url.pathname.endsWith('.js');
            if (script && createHash('sha256').update(bytes).digest('hex').slice(0, 12) !== url.searchParams.get('v')) {
                throw Error('Share script fingerprint does not match its file');
            }
            return new Response(bytes, { headers: { 'Content-Type': script ? 'text/javascript' : 'text/css' } });
        }
    }, new URL(share, 'https://example.test'));
    if (!replacements) throw Error('Could not embed the public share assets. Check the files and their references.');
    let html = await readFile(path.join(publicRoot, share.slice(1), 'index.html'), 'utf8');
    const markers = ['__CARD_PAGE_URL__', '__CARD_IMAGE_URL__', '<meta charset="utf-8">', '<!--__LEAVE_BOOTSTRAP__-->'];
    for (const [original, value] of replacements) {
        const tag = html.includes(original) ? original : original.replaceAll('\n', '\r\n');
        if (html.split(tag).length !== 2 || markers.some(marker => value.includes(marker))) {
            throw Error('Share template does not match its asset references');
        }
        html = html.replace(tag, () => value);
    }
    if (markers.some(marker => !html.includes(marker)) || html.split('<!--__LEAVE_BOOTSTRAP__-->').length !== 2 ||
        /<script\b[^>]*\bid=["']leaveBootstrap["']/i.test(html) || !/<\/html>\s*$/i.test(html)) {
        throw Error('Invalid public share template');
    }
    const bundle = { link: SHARE_ASSET_LINK, html };
    await writeFile(path.join(workspace, 'functions/_shared/share-inline-build.js'),
        'export default ' + JSON.stringify(bundle) + ';\n', 'utf8');
}
