// main・preload・ui・hanectl を esbuild でまとめる。型は見ないので、型は npm run typecheck で見る。
import { transformAsync } from '@solidjs/compiler';
import { build } from 'esbuild';
import fs from 'node:fs';

// SOLID_DEV=1 で Solid の開発版を使う。読みの置き場の誤りなどを console に出してくれる。
const dev = !!process.env.SOLID_DEV;

// 画面の JSX は Solid の変換器に通す。esbuild の JSX 変換は React 向けの形にしかできないため。
// 変換器は型を残すので、型は esbuild に落とさせる。
const solid = {
  name: 'solid',
  setup(b) {
    b.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
      const source = await fs.promises.readFile(path, 'utf8');
      const result = await transformAsync(source, { filename: path, dev });
      return { contents: result.code, loader: 'ts' };
    });
  },
};
const common = { bundle: true, sourcemap: 'linked', logLevel: 'warning' };
const uiMode = dev ? { conditions: ['development'] } : { minify: true };
fs.mkdirSync('dist', { recursive: true });
await Promise.all([
  build({ ...common, entryPoints: ['src/main/index.ts'], outfile: 'dist/main.cjs', platform: 'node', format: 'cjs', external: ['electron', '@ghostery/adblocker-electron'] }),
  build({ ...common, entryPoints: ['src/preload/adblock/index.ts'], outfile: 'dist/preload-adblock.cjs', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/preload/ui.ts'], outfile: 'dist/preload-ui.cjs', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/preload/keynav.ts'], outfile: 'dist/preload-keynav.cjs', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/preload/passkey.ts'], outfile: 'dist/preload-passkey.cjs', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/hanectl/index.ts'], outfile: 'dist/hanectl.cjs', platform: 'node', format: 'cjs' }),
  build({ ...common, entryPoints: ['src/ui/index.tsx'], outfile: 'dist/ui.js', platform: 'browser', format: 'iife', plugins: [solid], ...uiMode }),
]);
fs.copyFileSync('src/ui/ui.html', 'dist/ui.html');
// hanectl ui の「作った時刻」。main.cjs は中身が変わらないと書き直されないので、別に残す。
fs.writeFileSync('dist/build-info.json', JSON.stringify({ time: new Date().toISOString() }));
// ui-sdk の土台の層は、画面のどの指定より先に宣言する決まり。
fs.writeFileSync('dist/ui.css', fs.readFileSync('node_modules/@ui-sdk/core/dist/layer.css', 'utf8') + fs.readFileSync('src/ui/ui.css', 'utf8'));
