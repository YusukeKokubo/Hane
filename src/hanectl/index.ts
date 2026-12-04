// hanectl: 動いている Hane へ命令を送る。命令の意味は知らず、引数をそのまま送るだけ。
// --stdin だけはここで読み、標準入力の中身を最後の引数にする（長い JavaScript や文章をシェルの引用なしで渡すため）。
// 開発用の実体（HANE_INSTANCE が default 以外）が動いていなければ、隣の Electron で起こす。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { instanceName, socketPath } from '../shared/paths.ts';

const instance = instanceName();
const socket = socketPath(instance);
const args = process.argv.slice(2);
const stdinFlag = args.indexOf('--stdin');
if (stdinFlag >= 0) {
  args.splice(stdinFlag, 1);
  args.push(fs.readFileSync(0, 'utf8').replace(/\n$/, ''));
}

function send(): Promise<{ ok: boolean; text: string }> {
  return new Promise((resolve, reject) => {
    const connection = net.createConnection(socket);
    let buffer = '';
    connection.on('connect', () => connection.write(JSON.stringify({ args }) + '\n'));
    connection.on('data', (chunk) => (buffer += chunk.toString('utf8')));
    connection.on('end', () => {
      try {
        resolve(JSON.parse(buffer));
      } catch (error) {
        reject(error);
      }
    });
    connection.on('error', reject);
  });
}

async function launch(): Promise<void> {
  const appDir = path.resolve(__dirname, '..');
  const electron = path.join(appDir, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');
  spawn(electron, [appDir], { detached: true, stdio: 'ignore', env: { ...process.env, HANE_INSTANCE: instance } }).unref();
  for (let i = 0; i < 100; i++) {
    await new Promise((r) => setTimeout(r, 150));
    try {
      await new Promise<void>((resolve, reject) => {
        const c = net.createConnection(socket, () => (c.end(), resolve()));
        c.on('error', reject);
      });
      return;
    } catch {}
  }
  throw new Error('起動を待ったが、口が開かなかった');
}

async function main(): Promise<void> {
  let reply;
  try {
    reply = await send();
  } catch {
    if (args[0] === 'quit') return;
    if (instance === 'default') {
      console.error('Hane が動いていない（普段使いの実体は hanectl からは起こさない）');
      process.exit(1);
    }
    await launch();
    // 最初の窓が出て画面が読み込まれるまで待つ。
    await new Promise((r) => setTimeout(r, 500));
    reply = await send();
  }
  (reply.ok ? process.stdout : process.stderr).write(reply.text + '\n');
  process.exit(reply.ok ? 0 : 1);
}

const timer = setTimeout(() => {
  console.error('120 秒待っても答えがない');
  process.exit(2);
}, 120_000);
timer.unref();
void main();
