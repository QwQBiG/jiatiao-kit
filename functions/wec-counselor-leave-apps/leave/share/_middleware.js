import { isSharePage, renderShareHead, renderShareHeadStream } from '../../../_shared/share-card.js';
import { ID_PATTERN, readLeaveRecord, createLeavePayload } from '../../../_shared/leave-record.js';
import { SHARE_ASSET_LINK } from '../../../_shared/share-assets.js';
import { loadShareInline } from '../../../_shared/share-inline.js';
import built from '../../../_shared/share-inline-build.js';
import { shareTemplateBody } from '../../../_shared/share-template.js';

const publicHtml = built?.link === SHARE_ASSET_LINK ? built.html : null;

// Development and direct Wrangler builds read the current static files.
async function loadAssets(context, url) {
    // Static template validators do not describe the personalized document.
    const assetUrl = new URL('/wec-counselor-leave-apps/leave/share/', url.origin);
    const assetStartedAt = performance.now();
    let assetMs;
    const assetRequest = context.env.ASSETS.fetch(new Request(assetUrl, { method: context.request.method })).then(response => {
        assetMs = performance.now() - assetStartedAt;
        return response;
    });
    const inlineStartedAt = performance.now();
    let inlineMs;
    const inlineRequest = context.request.method === 'GET' ? loadShareInline(context.env.ASSETS, url).then(result => {
        inlineMs = performance.now() - inlineStartedAt;
        return result;
    }) : null;
    const response = await assetRequest;
    if (response.status !== 200 ||
        !response.headers.get('Content-Type')?.includes('text/html')) return { passthrough: response };
    const template = context.request.method === 'GET'
        ? shareTemplateBody(context.env.ASSETS, assetUrl, response) : { body: null, reused: false };
    const inline = await inlineRequest;
    return { response, template, inline, assetMs, inlineMs };
}

export async function onRequest(context) {
    const startedAt = performance.now();
    const url = new URL(context.request.url);
    if (!isSharePage(url.pathname) || !['GET', 'HEAD'].includes(context.request.method)) return context.next();
    const get = context.request.method === 'GET';
    const assets = publicHtml ? null : loadAssets(context, url);
    const id = url.searchParams.get('id') || '';
    const timings = {};
    const recordRequest = get && ID_PATTERN.test(id) && context.env.DB
        ? readLeaveRecord(id, context.env, timings) : null;
    const files = await assets;
    if (files?.passthrough) return files.passthrough;
    const snapshot = await recordRequest;
    const headers = new Headers(files?.response.headers ?? {
        'Content-Type': 'text/html; charset=utf-8', 'Pragma': 'no-cache', 'Expires': '0'
    });
    headers.delete('Content-Length');
    headers.delete('Content-Encoding');
    const acceptedEncoding = context.request.cf?.clientAcceptEncoding
        ?? context.request.headers.get('Accept-Encoding') ?? '';
    const acceptsGzip = acceptedEncoding.split(',').some(value => {
        const match = /^\s*gzip\s*(?:;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/i.exec(value);
        return match && (match[1] === undefined || Number(match[1]) > 0);
    });
    if (acceptsGzip) {
        // The runtime compresses the transformed document using this negotiated encoding.
        headers.set('Content-Encoding', 'gzip');
        headers.append('Vary', 'Accept-Encoding');
    }
    headers.delete('ETag');
    headers.delete('Last-Modified');
    // Preserve the negotiated encoding through intermediaries.
    headers.set('Cache-Control', 'private, no-store, max-age=0' + (acceptsGzip ? ', no-transform' : ''));
    headers.set('Referrer-Policy', 'no-referrer');
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('X-Frame-Options', 'DENY');
    headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (publicHtml || files.inline) headers.delete('Link');
    else if (get) headers.set('Link', SHARE_ASSET_LINK);
    // Recheck expiration and anchor the clock after the parallel reads finish.
    const bootstrap = snapshot ? { id: id.toLowerCase(), ...createLeavePayload(snapshot) } : null;
    for (const name of ['hash', 'db']) {
        if (typeof timings[name] === 'number') headers.append('Server-Timing', `${name};dur=${timings[name].toFixed(2)}`);
    }
    if (get) headers.append('Server-Timing', publicHtml ? 'inline;dur=0.00;desc="embedded"'
        : `inline;dur=${files.inlineMs.toFixed(2)}`);
    const assetDescription = !get ? 'headers-only' : publicHtml ? 'embedded' : files.template.reused ? 'body-reused' : 'body-read';
    const body = !get ? null : publicHtml ? renderShareHead(publicHtml, context.request.url, bootstrap)
        : renderShareHeadStream(files.template.body, context.request.url, bootstrap, files.inline);
    headers.append('Server-Timing', `assets;dur=${(files?.assetMs ?? 0).toFixed(2)};desc="${assetDescription}", prepare;dur=${(performance.now() - startedAt).toFixed(2)}`);
    return new Response(body, {
        status: 200, statusText: files?.response.statusText ?? 'OK', headers, encodeBody: 'automatic'
    });
}
