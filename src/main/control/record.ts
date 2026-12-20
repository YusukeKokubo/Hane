// record: 画面が変わるたびの絵（Page.startScreencast）を JPEG で書き出す。ffmpeg があれば、動画と一覧の画像も作る。
// 記録している間だけ CDP を付けておく。窓に出ているページでしか絵は届かない。
import type { WebContents } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { ControlError } from './args.ts';
import { Cdp } from './cdp.ts';

const holder = 'record';
const maxFrames = 1500;
const sheetFrames = 12;

interface Recording {
  cdp: Cdp;
  dir: string;
  /** 書いた絵のファイル名と、届いた時刻（秒）。 */
  frames: { file: string; time: number }[];
  dropped: number;
  started: number;
  off: () => void;
}

const recordings = new WeakMap<WebContents, Recording>();

export function isRecording(wc: WebContents): boolean {
  const recording = recordings.get(wc);
  if (recording && !recording.cdp.isHeld(holder)) recordings.delete(wc);
  return recordings.has(wc);
}

export async function startScreenRecording(wc: WebContents, dir: string, maxWidth: number): Promise<string> {
  if (isRecording(wc)) throw new ControlError('もう記録している。record stop で止めること。');
  fs.mkdirSync(dir, { recursive: true });
  if (fs.readdirSync(dir).some((f) => /^frame-\d+\.jpg$/.test(f))) throw new ControlError(`${dir} には前の記録の絵がある。空の場所を指すこと。`);
  const cdp = await Cdp.open(wc, holder);
  const recording: Recording = { cdp, dir, frames: [], dropped: 0, started: Date.now(), off: () => {} };
  recording.off = cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }, session) => {
    if (session) return;
    void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    if (recording.frames.length >= maxFrames) {
      recording.dropped++;
      return;
    }
    const file = `frame-${String(recording.frames.length + 1).padStart(5, '0')}.jpg`;
    fs.writeFileSync(path.join(dir, file), Buffer.from(data, 'base64'));
    recording.frames.push({ file, time: metadata.timestamp ?? Date.now() / 1000 });
  });
  try {
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth, maxHeight: maxWidth * 4 });
  } catch (error) {
    recording.off();
    cdp.release(holder);
    throw error;
  }
  recordings.set(wc, recording);
  return `${dir} に記録している（画面が変わるたびに 1 枚。${maxFrames} 枚まで）。record stop で止める`;
}

export async function stopScreenRecording(wc: WebContents): Promise<string> {
  const recording = recordings.get(wc);
  if (!recording || !isRecording(wc)) throw new ControlError('記録していない。record start <保存先のフォルダ> で始めること。');
  recordings.delete(wc);
  const { cdp, dir, frames, dropped } = recording;
  try {
    await cdp.send('Page.stopScreencast').catch(() => {});
  } finally {
    recording.off();
    cdp.release(holder);
  }
  const seconds = (Date.now() - recording.started) / 1000;
  const lines = [`${frames.length} 枚、${seconds.toFixed(1)} 秒を ${dir} に書いた（frame-00001.jpg から）${dropped > 0 ? `。${maxFrames} 枚を超えた ${dropped} 枚は捨てた` : ''}`];
  if (frames.length === 0) {
    lines.push('（絵が届かなかった。窓に出ているタブでしか記録できない）');
    return lines.join('\n');
  }
  const ffmpeg = findFfmpeg();
  if (!ffmpeg) {
    lines.push('（ffmpeg が見つからないので、動画と一覧の画像は作らなかった）');
    return lines.join('\n');
  }
  try {
    const video = path.join(dir, 'record.mp4');
    await makeVideo(ffmpeg, dir, frames, video);
    lines.push(`動画: ${video}`);
    const sheet = path.join(dir, 'sheet.jpg');
    const picked = await makeSheet(ffmpeg, dir, frames, sheet);
    const start = frames[0]!.time;
    lines.push(`一覧の画像: ${sheet}（${picked.length} 枚を左上から順に。${picked.map((f) => `${f.file.slice(6, 11)}@${(f.time - start).toFixed(1)}s`).join(' ')}）`);
  } catch (error) {
    lines.push(`（ffmpeg が失敗した: ${error instanceof Error ? error.message.split('\n').slice(-3).join(' ') : String(error)}）`);
  }
  return lines.join('\n');
}

function findFfmpeg(): string | undefined {
  // Finder から起こした Hane の PATH には Homebrew が入っていない。
  const dirs = [...(process.env.PATH ?? '').split(':'), '/opt/homebrew/bin', '/usr/local/bin'];
  return dirs.map((d) => path.join(d, 'ffmpeg')).find((f) => fs.existsSync(f));
}

const run = promisify(execFile);

/** 絵の届いた間隔をそのまま、それぞれの絵を出す長さにする（画面が変わらない間は絵が来ない）。 */
async function makeVideo(ffmpeg: string, dir: string, frames: Recording['frames'], out: string): Promise<void> {
  const list = frames.flatMap((f, i) => {
    const next = frames[i + 1]?.time ?? f.time + 0.5;
    return [`file '${f.file}'`, `duration ${Math.max(next - f.time, 0.01).toFixed(3)}`];
  });
  // 最後の絵は duration が効かないので、もう一度並べる。
  list.push(`file '${frames.at(-1)!.file}'`);
  const listFile = path.join(dir, 'frames.txt');
  fs.writeFileSync(listFile, list.join('\n') + '\n');
  try {
    await run(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listFile, '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-fps_mode', 'vfr', '-pix_fmt', 'yuv420p', out]);
  } finally {
    fs.rmSync(listFile, { force: true });
  }
}

/** 記録の全体から、間を空けて選んだ絵を 4 列に並べた一枚。 */
async function makeSheet(ffmpeg: string, dir: string, frames: Recording['frames'], out: string): Promise<Recording['frames']> {
  const count = Math.min(sheetFrames, frames.length);
  const picked = [...new Set(Array.from({ length: count }, (_, i) => Math.round((i * (frames.length - 1)) / Math.max(count - 1, 1))))].map((i) => frames[i]!);
  const columns = Math.min(4, picked.length);
  const rows = Math.ceil(picked.length / columns);
  const listFile = path.join(dir, 'sheet.txt');
  fs.writeFileSync(listFile, picked.map((f) => `file '${f.file}'`).join('\n') + '\n');
  try {
    await run(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listFile, '-vf', `scale=480:-2,tile=${columns}x${rows}:padding=4:color=gray`, '-frames:v', '1', out]);
  } finally {
    fs.rmSync(listFile, { force: true });
  }
  return picked;
}
