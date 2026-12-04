// dist と要るものだけを Electron に載せて、build/ に Hane Electron.app を作る。署名とアイコンは bundle.sh が後でする。
import { packager } from '@electron/packager';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Electron Fuses（v1）をフレームワークのバイナリへ書き込む。
 * 起動時に app.asar の外を探しに行かないようにし、不要な Node 実行口も閉じる（依存を増やさないため自前で書き換える）。
 */
function applyFuses(appBundle) {
  const binary = path.join(appBundle, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Electron Framework');
  const buf = fs.readFileSync(binary);
  const sentinel = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX');
  const start = buf.indexOf(sentinel);
  if (start < 0) throw new Error('Electron Fuses の印が見つからない');
  const version = buf[start + sentinel.length];
  const length = buf[start + sentinel.length + 1];
  if (version !== 1 || length < 6) throw new Error(`想定外の Electron Fuses 形式（version=${version}, length=${length}）`);
  const wire = start + sentinel.length + 2;
  // FuseV1Options の並び: 0=RunAsNode, 2=EnableNodeOptionsEnvironmentVariable, 3=EnableNodeCliInspectArguments, 5=OnlyLoadAppFromAsar
  const updates = { 0: '0', 2: '0', 3: '0', 5: '1' };
  for (const [index, value] of Object.entries(updates)) {
    buf[wire + Number(index)] = value.charCodeAt(0);
  }
  fs.writeFileSync(binary, buf);
}

const [appPath] = await packager({
  dir: '.',
  out: 'build',
  overwrite: true,
  platform: 'darwin',
  arch: 'arm64',
  name: 'Hane Electron',
  executableName: 'Hane Electron',
  appBundleId: 'local.personal.hane.electron',
  appCategoryType: 'public.app-category.productivity',
  // 既定のブラウザとして http と https のリンクを受け持つ。
  protocols: [{ name: 'Web', schemes: ['http', 'https'] }],
  // 依存はすべて dist/ にバンドル済みなので node_modules を同梱せず app.asar へ固める。
  asar: true,
  prune: false,
  ignore: [
    /^\/node_modules/,
    /^\/package-lock\.json/,
    /^\/\.gitignore$/,
    /^\/dist\/hanectl\.cjs$/,
    /^\/src/,
    /^\/test/,
    /^\/e2e/,
    /^\/docs/,
    /^\/\.claude/,
    /^\/resources\/AppIcon\.icon/,
    /^\/scripts/,
    /^\/build/,
    /^\/bin/,
    /\.map$/,
    /^\/tsconfig\.json/,
    /^\/build\.mjs/,
    /^\/CLAUDE\.md/,
    /^\/PLAN\.md/,
  ],
  extendInfo: {
    LSMinimumSystemVersion: '26.0',
    // 自前のページを読むだけで、知らない http のサーバーへつなぐのはページの側。
    NSAppTransportSecurity: { NSAllowsArbitraryLoads: true },
  },
});
applyFuses(path.join(appPath, 'Hane Electron.app'));
console.log(appPath);
