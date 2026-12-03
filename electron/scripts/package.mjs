// dist と要るものだけを Electron に載せて、build/ に Hane Electron.app を作る。署名とアイコンは bundle.sh が後でする。
import { packager } from '@electron/packager';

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
  // 広告ブロックの部品は preload の置き場を実行時に node_modules から引くので、asar に詰めない。
  asar: false,
  prune: true,
  ignore: [/^\/src/, /^\/test/, /^\/scripts/, /^\/build/, /^\/bin/, /\.map$/, /^\/tsconfig\.json/, /^\/build\.mjs/, /^\/CLAUDE\.md/, /^\/PLAN\.md/],
  extendInfo: {
    LSMinimumSystemVersion: '26.0',
    // 自前のページを読むだけで、知らない http のサーバーへつなぐのはページの側。
    NSAppTransportSecurity: { NSAllowsArbitraryLoads: true },
  },
});
console.log(appPath);
