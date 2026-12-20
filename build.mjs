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
// @ghostery/adblocker-electron の preload_path.js は実行時に node_modules から preload を探す。
// preload は自前の preload-adblock.cjs にまとめて組み込むので、探索のコードを空にして main.cjs へバンドルする。
const stubAdblockerPreloadPath = {
  name: 'stub-adblocker-preload-path',
  setup(b) {
    b.onLoad({ filter: /@ghostery\/adblocker-electron\/dist\/.*\/preload_path\.js$/ }, () => ({
      contents: 'export const PRELOAD_PATH = "";',
      loader: 'js',
    }));
  },
};

const common = { bundle: true, sourcemap: 'linked', logLevel: 'warning', minify: !dev };
const uiMode = dev ? { conditions: ['development'] } : {};
fs.mkdirSync('dist', { recursive: true });
await Promise.all([
  build({ ...common, entryPoints: ['src/main/index.ts'], outfile: 'dist/main.cjs', platform: 'node', format: 'cjs', external: ['electron'], plugins: [stubAdblockerPreloadPath] }),
  build({ ...common, entryPoints: ['src/preload/adblock/index.ts'], outfile: 'dist/preload-adblock.cjs', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/preload/ui.ts'], outfile: 'dist/preload-ui.cjs', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/preload/keynav.ts'], outfile: 'dist/preload-keynav.cjs', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/preload/passkey.ts'], outfile: 'dist/preload-passkey.cjs', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/preload/keepa.ts'], outfile: 'dist/preload-keepa.cjs', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/preload/errors.ts'], outfile: 'dist/preload-errors.cjs', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/preload/swipe.ts'], outfile: 'dist/preload-swipe.cjs', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/preload/settings.ts'], outfile: 'dist/preload-settings.cjs', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/settings/index.ts'], outfile: 'dist/settings.js', platform: 'browser', format: 'iife' }),
  build({ ...common, entryPoints: ['src/hanectl/index.ts'], outfile: 'dist/hanectl.cjs', platform: 'node', format: 'cjs' }),
  build({ ...common, entryPoints: ['src/ui/index.tsx'], outfile: 'dist/ui.js', platform: 'browser', format: 'iife', plugins: [solid], ...uiMode }),
]);
fs.copyFileSync('src/ui/ui.html', 'dist/ui.html');
fs.copyFileSync('src/settings/settings.html', 'dist/settings.html');
// hanectl の a11y がページに入れる。使うときだけ読む。
fs.copyFileSync('node_modules/axe-core/axe.min.js', 'dist/axe.min.js');
// hanectl ui の「作った時刻」。main.cjs は中身が変わらないと書き直されないので、別に残す。
fs.writeFileSync('dist/build-info.json', JSON.stringify({ time: new Date().toISOString() }));
// ui-sdk の土台の層は、画面のどの指定より先に宣言する決まり。
fs.writeFileSync('dist/ui.css', fs.readFileSync('node_modules/@ui-sdk/core/dist/layer.css', 'utf8') + fs.readFileSync('src/ui/ui.css', 'utf8'));
