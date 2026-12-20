// e2e のページを配るサーバー。127.0.0.1 と localhost を別のサイトとして使うので、同じ番号で両方に立てる。
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import type { Duplex } from 'node:stream';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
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
  if (pathname === '/basic') {
    // Basic 認証のページ。hane / secret で通す。
    const expected = `Basic ${Buffer.from('hane:secret').toString('base64')}`;
    if (request.headers.authorization !== expected) {
      response.writeHead(401, { 'www-authenticate': 'Basic realm="e2e"', 'content-type': types['.html'] });
      response.end('<!doctype html><title>認証が要る</title>401');
      return;
    }
    response.writeHead(200, { 'content-type': types['.html'] });
    response.end('<!doctype html><title>認証できた</title>ok');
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

/** /socket の WebSocket。届いた文字のフレームに echo: を付けて返す（125 字までの、一つで終わるフレームだけ）。 */
function upgrade(request: http.IncomingMessage, socket: Duplex): void {
  const key = request.headers['sec-websocket-key'];
  if (request.url !== '/socket' || typeof key !== 'string') return void socket.destroy();
  const accept = crypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.on('data', (data: Buffer) => {
    const opcode = data[0]! & 0x0f;
    if (opcode === 8) return void socket.end();
    const length = data[1]! & 0x7f;
    const mask = data.subarray(2, 6);
    const text = Buffer.from(data.subarray(6, 6 + length).map((b, i) => b ^ mask[i % 4]!)).toString();
    const reply = Buffer.from(`echo:${text}`);
    socket.write(Buffer.concat([Buffer.from([0x81, reply.length]), reply]));
  });
  socket.on('error', () => {});
}

const servers = [http.createServer(serve), http.createServer(serve)];
for (const server of servers) server.on('upgrade', upgrade);
await new Promise<void>((resolve) => servers[0]!.listen(0, '127.0.0.1', resolve));
port = (servers[0]!.address() as { port: number }).port;
await new Promise<void>((resolve) => servers[1]!.listen(port, '::1', resolve));
// 自己署名の証明書の https。証明書の誤りを見逃す確かめに使う。
const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hane-e2e-cert-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1', '-keyout', path.join(certDir, 'key.pem'), '-out', path.join(certDir, 'cert.pem')], { stdio: 'ignore' });
const secure = https.createServer({ key: fs.readFileSync(path.join(certDir, 'key.pem')), cert: fs.readFileSync(path.join(certDir, 'cert.pem')) }, serve);
fs.rmSync(certDir, { recursive: true, force: true });
await new Promise<void>((resolve) => secure.listen(0, '127.0.0.1', resolve));
parentPort!.postMessage({ port, securePort: (secure.address() as { port: number }).port });
