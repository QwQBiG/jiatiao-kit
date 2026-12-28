import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { prepareShareInline } from '../tools/prepare-share-inline.mjs';
import { onRequest as unbundled } from '../functions/wec-counselor-leave-apps/leave/share/_middleware.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const share = '/wec-counselor-leave-apps/leave/share/';
const request = new Request('https://example.test' + share + 'index.html');

test('a prepared Worker emits the same document without static reads and uses fresh data', async t => {
    const temporary = await realpath(tmpdir());
    const workspace = await mkdtemp(path.join(temporary, 'jt-inline-'));
    t.after(async () => {
        assert.equal(path.dirname(await realpath(workspace)), temporary);
        await rm(workspace, { recursive: true });
    });
    await Promise.all([
        cp(path.join(root, 'public'), path.join(workspace, 'public'), { recursive: true,
            filter: source => !path.relative(path.join(root, 'public'), source).split(path.sep).includes('local-theme') }),
        cp(path.join(root, 'functions'), path.join(workspace, 'functions'), { recursive: true }),
        writeFile(path.join(workspace, 'package.json'), '{"type":"module"}\n', 'utf8')
    ]);
    await prepareShareInline(workspace);
    const module = pathToFileURL(path.join(workspace, 'functions', share.slice(1), '_middleware.js'));
    const { onRequest: prepared } = await import(module.href);

    async function render(handler, count) {
        const requested = [];
        const response = await handler({ request, env: { ASSETS: { async fetch(assetRequest) {
            const pathname = new URL(assetRequest.url).pathname;
            requested.push(pathname);
            const file = path.join(workspace, 'public', pathname.slice(1), pathname === share ? 'index.html' : '');
            const type = pathname === share ? 'text/html' : pathname.endsWith('.js') ? 'text/javascript' : 'text/css';
            return new Response(await readFile(file), { headers: { 'Content-Type': type } });
        } } } });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('Link'), null);
        assert.match(response.headers.get('Cache-Control'), /^private, no-store/);
        assert.equal(response.headers.get('Server-Timing').includes('desc="embedded"'), count === 0);
        assert.equal(requested.length, count);
        return response.text();
    }
    assert.equal(await render(prepared, 0), await render(unbundled, 5));
    const url = request.url + '?id=' + 'abcd'.repeat(8);
    let reads = 0;
    let row = { status: 'approved', reason: '</script> & __CARD_IMAGE_URL__', leave_type: 'Example',
        start_at: '2026-01-01T00:00:00Z', end_at: '2026-01-02T00:00:00Z' };
    const env = { DB: { prepare: () => ({ bind: () => ({ async first() { reads++; return row; } }) }) } };
    const navigate = (method = 'GET') => prepared({ request: new Request(url, { method }), env });
    const response = await navigate();
    assert.equal(response.headers.get('X-Frame-Options'), 'DENY');
    assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
    assert.match(response.headers.get('Server-Timing'), /assets;dur=0\.00;desc="embedded"/);
    const bootstrap = html => JSON.parse(/id="leaveBootstrap" type="application\/json">([\s\S]*?)<\/script>/.exec(html)[1]);
    const html = await response.text();
    assert.equal(html.includes(row.reason), false);
    assert.equal(bootstrap(html).payload.record.reason, row.reason);
    row = { ...row, expires_at: '2000-01-01T00:00:00Z' };
    assert.equal(bootstrap(await (await navigate()).text()).status, 410);
    row = null;
    assert.equal(bootstrap(await (await navigate()).text()).status, 404);
    assert.equal((await navigate('HEAD')).body, null);
    assert.equal(reads, 3);
    const script = path.join(workspace, 'public', share.slice(1), 'app.js');
    const originalScript = await readFile(script, 'utf8');
    await writeFile(script, originalScript + '\n// changed asset\n', 'utf8');
    await assert.rejects(prepareShareInline(workspace), /Could not embed/);
    await writeFile(script, originalScript, 'utf8');
    const template = path.join(workspace, 'public', share.slice(1), 'index.html');
    const original = await readFile(template, 'utf8');
    await writeFile(template, original.replace('<!--__LEAVE_BOOTSTRAP__-->', ''), 'utf8');
    await assert.rejects(prepareShareInline(workspace), /Invalid public share template/);
    await writeFile(template, '<html><title>Incomplete</title></html>', 'utf8');
    await assert.rejects(prepareShareInline(workspace), /Share template does not match/);
});
