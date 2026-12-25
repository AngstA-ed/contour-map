// Bundles everything into one HTML file, so the map runs from a double-click or any web host.
import { build } from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const read = (p) => readFile(new URL(p, import.meta.url), 'utf8');
const worker = await build({ entryPoints: ['src/elevation-worker.js'], bundle: true, format: 'iife', minify: true, write: false, target: 'es2022', legalComments: 'none' });
const { outputFiles } = await build({
  entryPoints: ['src/app.js'], bundle: true, format: 'esm', minify: true, write: false, target: 'es2022', legalComments: 'inline',
  banner: { js: '/*! Includes MapLibre GL JS and maplibre-contour (BSD-3-Clause) and fflate (MIT). License texts are at the end of this file. */' },
  plugins: [{
    name: 'worker-code',
    setup(b) {
      b.onResolve({ filter: /^elevation-worker-code$/ }, () => ({ path: 'elevation', namespace: 'elevation' }));
      b.onLoad({ filter: /.*/, namespace: 'elevation' }, () => ({ contents: worker.outputFiles[0].text, loader: 'text' }));
      b.onResolve({ filter: /^maplibre-worker-code$/ }, () => ({ path: 'worker', namespace: 'worker' }));
      b.onLoad({ filter: /.*/, namespace: 'worker' }, async () => ({
        contents: (await read('node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs')).replace(/\/\/# sourceMappingURL=.*$/m, ''), loader: 'text',
      }));
    },
  }],
});
const js = outputFiles[0].text.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
const css = (await read('node_modules/maplibre-gl/dist/maplibre-gl.css')) + (await read('src/style.css'));
const licenses = (await Promise.all(['maplibre-gl/LICENSE.txt', 'maplibre-contour/LICENSE', 'fflate/LICENSE'].map((p) => read(`node_modules/${p}`)))).join('\n\n').replace(/--/g, '- -');
const html = (await read('src/template.html'))
  .replace('/*__CSS__*/', () => css).replace('/*__JS__*/', () => js)
  .replace('</html>', () => `</html>\n<!--\n${licenses}\n-->`);
await mkdir('docs', { recursive: true });
await writeFile('docs/index.html', html); // GitHub Pages serves this folder
console.log(`docs/index.html ${(html.length / 1e6).toFixed(2)} MB`);
