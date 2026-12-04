// 実体（HANE_INSTANCE）ごとの置き場。本体と hanectl の両方が使うので Electron に依らない。
import os from 'node:os';
import path from 'node:path';

export function instanceName(env: NodeJS.ProcessEnv = process.env): string {
  return env.HANE_INSTANCE || 'default';
}

export function dataDir(instance: string): string {
  const base = path.join(os.homedir(), 'Library', 'Application Support', 'Hane Electron');
  return instance === 'default' ? base : path.join(base, 'instances', instance);
}

export function socketPath(instance: string): string {
  return path.join(dataDir(instance), 'control.sock');
}
