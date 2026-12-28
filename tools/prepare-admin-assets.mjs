import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { rewriteShareCss } from '../functions/_shared/share-inline.js';

// Resolve only the public modules already loaded by the browser. No build-time
// environment, server modules or project-local settings belong in this bundle.
const modules = new Set([
    './admin-model.js', './attachment-thumbnails.js', '/share-card/share.js'
]);

async function bundleAdmin(root) {
    const { build } = await import('esbuild');
    const result = await build({
        absWorkingDir: root, entryPoints: ['admin/admin.js'], bundle: true, write: false,
        format: 'esm', charset: 'utf8', minifyWhitespace: true, logLevel: 'silent',
        plugins: [{
            name: 'public-admin-imports',
            setup(builder) {
                builder.onResolve({ filter: /.*/ }, args => {
                    if (args.kind === 'entry-point') return;
                    const name = args.path.split('?')[0];
                    if (!modules.has(name)) throw Error('Unexpected admin import: ' + name);
                    return { path: name.startsWith('/') ? path.join(root, name.slice(1))
                        : path.join(root, 'admin', name) };
                });
            }
        }]
    });
    return result.outputFiles[0].contents;
}

function filename(bytes, extension) {
    const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
    return 'admin-' + hash + '.' + extension;
}

// Only called on the deployment copy. Keep the original modules for Functions.
export async function prepareAdminAssets(workspace) {
    const root = path.join(workspace, 'public');
    const admin = path.join(root, 'admin');
    const out = path.join(admin, 'code');
    const index = path.join(admin, 'index.html');
    const [source, styles, script] = await Promise.all([
        readFile(index, 'utf8'), readFile(path.join(admin, 'admin.css'), 'utf8'), bundleAdmin(root)
    ]);
    const css = rewriteShareCss(styles, 'https://example.invalid/admin/admin.css');
    const jsFile = filename(script, 'js'), cssFile = filename(css, 'css');
    const html = source
        .replace(/href="\.\/admin\.css\?[^"]+"/, 'href="./code/' + cssFile + '"')
        .replace(/src="\.\/admin\.js\?[^"]+"/, 'src="./code/' + jsFile + '"')
        .replace(/^[ \t]*<link rel="modulepreload" href="([^"]+)">\r?\n/gm, (tag, href) =>
            modules.has(href.split('?')[0]) ? '' : tag)
        .replace('</head>', '    <link rel="modulepreload" href="./code/' + jsFile + '">\n</head>');
    if (!html.includes('href="./code/' + cssFile + '"') || !html.includes('src="./code/' + jsFile + '"')
        || html.split('rel="modulepreload"').length !== 2) {
        throw Error('Admin template does not match its asset references');
    }
    const rules = [cssFile, jsFile].map(file =>
        '\n/admin/code/' + file + '\n  Cache-Control: private, max-age=31536000, immutable\n');
    await mkdir(out);
    await Promise.all([
        writeFile(path.join(out, jsFile), script),
        writeFile(path.join(out, cssFile), css, 'utf8'),
        writeFile(index, html, 'utf8'),
        appendFile(path.join(root, '_headers'), rules.join(''), 'utf8')
    ]);
}
