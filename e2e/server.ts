// e2e のページを配るサーバー。127.0.0.1 と localhost を別のサイトとして使うので、同じ番号で両方に立てる。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { parentPort } from 'node:worker_threads';

const root = path.resolve(import.meta.dirname, '..');
const fixtureDirs = [path.join(root, 'e2e', 'fixtures'), path.join(root, 'test', 'fixtures')];
const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
let port = 0;

function serve(request: http.IncomingMessage, response: http.ServerResponse): void {
  const pathname = new URL(request.url ?? '/', 'http://x').pathname;
  if (pathname === '/cross.html') {
    // 別のサイト（localhost）の iframe を持つページ。プロセスが分かれる。
    response.writeHead(200, { 'content-type': types['.html'] });
    response.end(`<!doctype html><meta charset="utf-8"><title>別サイトの枠</title><iframe title="外" src="http://localhost:${port}/frame.html" width="300" height="120"></iframe>`);
    return;
  }
  if (pathname === '/headers') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(request.headers));
    return;
  }
  if (pathname === '/moved') {
    // よそへ送り返すアドレス（twitter.com → x.com のような）。
    response.writeHead(301, { location: `http://127.0.0.1:${port}/form.html` }).end();
    return;
  }
  if (pathname === '/download') {
    // 開かずに保存させるファイル。
    response.writeHead(200, { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="hane-e2e.txt"' });
    response.end('downloaded by hane e2e\n');
    return;
  }
  if (pathname === '/slow') {
    // 少し遅れて返す。wait --idle が終わるのを待つ通信。
    setTimeout(() => response.writeHead(200, { 'content-type': 'text/plain' }).end('slow'), 800);
    return;
  }
  if (pathname === '/hang') {
    // 返事を終えない。中の枠がいつまでも読み込み中のページ（通話や広告）を作る。
    response.writeHead(200, { 'content-type': types['.html'] });
    response.write('<!doctype html>');
    return;
  }
  const file = fixtureDirs.map((dir) => path.join(dir, pathname)).find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
  if (!file) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream' });
  response.end(fs.readFileSync(file));
}

const servers = [http.createServer(serve), http.createServer(serve)];
await new Promise<void>((resolve) => servers[0]!.listen(0, '127.0.0.1', resolve));
port = (servers[0]!.address() as { port: number }).port;
await new Promise<void>((resolve) => servers[1]!.listen(port, '::1', resolve));
parentPort!.postMessage(port);
