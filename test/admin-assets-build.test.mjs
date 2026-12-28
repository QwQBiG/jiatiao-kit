import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFile, cp, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { prepareAdminAssets } from '../tools/prepare-admin-assets.mjs';

async function copyAdmin(t) {
    const temp = await realpath(tmpdir());
    const stage = await mkdtemp(path.join(temp, 'jt-admin-'));
    t.after(async () => {
        assert.equal(path.dirname(await realpath(stage)), temp);
        await rm(stage, { recursive: true });
    });
    for (const file of ['admin', 'share-card', '_headers']) {
        await cp(new URL('../public/' + file, import.meta.url), path.join(stage, 'public', file), { recursive: true });
    }
    return stage;
}

test('deployment caches only content-addressed admin code and follows imported changes', async t => {
    async function build(changed) {
        const stage = await copyAdmin(t);
        const admin = path.join(stage, 'public/admin');
        if (changed) await appendFile(path.join(admin, 'admin-model.js'), '\nconsole.log("version 2");\n', 'utf8');
        const original = await readFile(path.join(admin, '../_headers'), 'utf8');
        await prepareAdminAssets(stage);
        const html = await readFile(path.join(admin, 'index.html'), 'utf8');
        const js = html.match(/src="\.\/code\/(admin-[a-f0-9]{16}\.js)"/)[1];
        const css = html.match(/href="\.\/code\/(admin-[a-f0-9]{16}\.css)"/)[1];
        assert.ok(html.includes('rel="modulepreload" href="./code/' + js + '"'));
        assert.equal(html.split('rel="modulepreload"').length, 2);
        let expected = original;
        for (const file of [css, js]) {
            const bytes = await readFile(path.join(admin, 'code', file));
            assert.ok(file.includes(createHash('sha256').update(bytes).digest('hex').slice(0, 16)));
            expected += '\n/admin/code/' + file + '\n  Cache-Control: private, max-age=31536000, immutable\n';
        }
        assert.equal(await readFile(path.join(admin, '../_headers'), 'utf8'), expected);
        const styles = await readFile(path.join(admin, 'code', css), 'utf8');
        assert.equal(styles, await readFile(path.join(admin, 'admin.css'), 'utf8'));
        return { js, css };
    }
    const a = await build(false), b = await build(true);
    assert.notEqual(a.js, b.js);
    assert.equal(a.css, b.css);
});

test('unexpected server imports cannot be bundled into the admin page', async t => {
    const stage = await copyAdmin(t);
    await appendFile(path.join(stage, 'public/admin/admin.js'), '\nimport "../../functions/private.js";\n', 'utf8');
    await assert.rejects(prepareAdminAssets(stage), /Unexpected admin import/);
});
