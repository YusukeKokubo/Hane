// hanectl: 動いている Hane へ命令を送る。命令の意味は知らず、引数をそのまま送るだけ。
// --stdin だけはここで読み、標準入力の中身を最後の引数にする（長い JavaScript や文章をシェルの引用なしで渡すため）。
// 開発用の実体（HANE_INSTANCE が default 以外）が動いていなければ、隣の Electron で起こす。
// 普段使いの実体は、取り違えて起こさないよう、start と restart で頼まれたときだけ ~/Applications の Hane.app で起こす。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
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

// build/ の Hane.app も同じバンドル ID で登録されているので、ID でなく置き場で指す。
const installedApp = path.join(os.homedir(), 'Applications', 'Hane.app');

function send(message: string[] = args): Promise<{ ok: boolean; text: string }> {
  return new Promise((resolve, reject) => {
    const connection = net.createConnection(socket);
    let buffer = '';
    connection.on('connect', () => connection.write(JSON.stringify({ args: message }) + '\n'));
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
  if (instance === 'default') {
    if (!fs.existsSync(installedApp)) throw new Error(`${installedApp} がない。scripts/bundle.sh --install で置くこと`);
    spawn('open', [installedApp], { stdio: 'ignore' });
  } else {
    const appDir = path.resolve(__dirname, '..');
    const electron = path.join(appDir, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');
    spawn(electron, [appDir], { detached: true, stdio: 'ignore', env: { ...process.env, HANE_INSTANCE: instance } }).unref();
  }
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

/** 動いている実体の pid。動いていなければ undefined。 */
async function runningPid(): Promise<number | undefined> {
  try {
    const reply = await send(['ui']);
    return Number(reply.text.match(/^pid (\d+)/m)?.[1]) || undefined;
  } catch {
    return undefined;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** 起こして、実体と pid、作った時刻の二行を返す（三行目からはタブの題名なので出さない）。 */
async function start(): Promise<string> {
  await launch();
  // 最初の窓が出て画面が読み込まれるまで待つ。
  await new Promise((r) => setTimeout(r, 500));
  return (await send(['ui'])).text.split('\n').slice(0, 2).join('\n');
}

/** 終えて、プロセスが消えるのを待つ。消える前に起こすと、二重起動の止めで新しいほうがすぐ終わる。 */
async function stop(pid: number): Promise<void> {
  await send(['quit']);
  for (let i = 0; i < 200 && alive(pid); i++) await new Promise((r) => setTimeout(r, 100));
  if (alive(pid)) throw new Error(`終えるよう頼んだが、20 秒たっても pid ${pid} が残っている`);
}

async function lifecycle(command: 'start' | 'restart'): Promise<string> {
  const pid = await runningPid();
  if (pid !== undefined) {
    if (command === 'start') return `もう動いている（pid ${pid}）。起こし直すなら restart`;
    await stop(pid);
  }
  return start();
}

async function main(): Promise<void> {
  if (args[0] === 'start' || args[0] === 'restart') {
    try {
      process.stdout.write((await lifecycle(args[0])) + '\n');
      process.exit(0);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    }
  }
  let reply;
  try {
    reply = await send();
  } catch {
    if (args[0] === 'quit') return;
    if (instance === 'default') {
      console.error('Hane が動いていない（普段使いの実体は、ほかの命令のついでには起こさない。起こすなら hanectl start）');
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

// batch は命令を並べるぶん長くかかる。
const waitSeconds = args[0] === 'batch' ? 600 : 120;
const timer = setTimeout(() => {
  console.error(`${waitSeconds} 秒待っても答えがない`);
  process.exit(2);
}, waitSeconds * 1000);
timer.unref();
void main();
