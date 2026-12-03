// main・preload・ui・hanectl を esbuild でまとめる。型は見ないので、型は npm run typecheck で見る。
import { build } from 'esbuild';
import fs from 'node:fs';

const common = { bundle: true, sourcemap: 'linked', logLevel: 'warning' };
fs.mkdirSync('dist', { recursive: true });
await Promise.all([
  build({ ...common, entryPoints: ['src/main/index.ts'], outfile: 'dist/main.cjs', platform: 'node', format: 'cjs', external: ['electron', '@ghostery/adblocker-electron'] }),
  build({ ...common, entryPoints: ['src/preload/adblock/index.ts'], outfile: 'dist/preload-adblock.cjs', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/preload/ui.ts'], outfile: 'dist/preload-ui.cjs', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/preload/keynav.ts'], outfile: 'dist/preload-keynav.cjs', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/preload/passkey.ts'], outfile: 'dist/preload-passkey.cjs', platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ ...common, entryPoints: ['src/hanectl/index.ts'], outfile: 'dist/hanectl.cjs', platform: 'node', format: 'cjs' }),
  build({ ...common, entryPoints: ['src/ui/index.tsx'], outfile: 'dist/ui.js', platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' }, minify: true }),
]);
fs.copyFileSync('src/ui/ui.html', 'dist/ui.html');
// hanectl ui の「作った時刻」。main.cjs は中身が変わらないと書き直されないので、別に残す。
fs.writeFileSync('dist/build-info.json', JSON.stringify({ time: new Date().toISOString() }));
fs.copyFileSync('src/ui/ui.css', 'dist/ui.css');
