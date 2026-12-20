// cookies と storage: 選んでいるページの cookie と、localStorage・sessionStorage を読み書きする。
// cookie は Electron のセッションの口で扱う（HttpOnly のものも読めて、CDP を付けずに済む）。
import type { WebContents } from 'electron';
import { ControlError, takeFlag, takeOption } from './args.ts';

function clip(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function pageUrl(wc: WebContents): string {
  const url = wc.getURL();
  if (!/^https?:/.test(url)) throw new ControlError(`cookie を持てるページではない: ${url}`);
  return url;
}

export async function cookiesCommand(wc: WebContents, args: string[]): Promise<string> {
  const cookies = wc.session.cookies;
  const url = pageUrl(wc);
  const sub = args[0] ?? 'list';
  switch (sub) {
    case 'list': {
      const list = await cookies.get({ url });
      if (list.length === 0) return `${url} に送られる cookie はない`;
      return list
        .map((c) => {
          const flags = [c.httpOnly && 'HttpOnly', c.secure && 'Secure', c.sameSite && c.sameSite !== 'unspecified' && `SameSite=${c.sameSite}`].filter(Boolean).join(' ');
          const expires = c.session || c.expirationDate === undefined ? 'セッションの間' : new Date(c.expirationDate * 1000).toLocaleString('ja-JP');
          return `${c.name}=${clip(c.value, 60)}  ${c.domain}${c.path}  ${flags}  期限 ${expires}`;
        })
        .join('\n');
    }
    case 'set': {
      const rest = args.slice(1);
      const domain = takeOption(rest, '--domain');
      const path = takeOption(rest, '--path');
      const sameSite = takeOption(rest, '--same-site');
      const expires = takeOption(rest, '--expires');
      const httpOnly = takeFlag(rest, '--http-only');
      const secure = takeFlag(rest, '--secure');
      const [name, ...value] = rest;
      if (!name || value.length === 0) throw new ControlError('使い方: cookies set <名前> <値> [--domain d] [--path p] [--http-only] [--secure] [--same-site lax|strict|none] [--expires <秒後>]');
      if (sameSite !== undefined && !['lax', 'strict', 'none'].includes(sameSite)) throw new ControlError(`--same-site は lax、strict、none のどれか: ${sameSite}`);
      await cookies.set({
        url,
        name,
        value: value.join(' '),
        domain,
        path,
        httpOnly,
        secure,
        sameSite: sameSite === undefined ? undefined : sameSite === 'none' ? 'no_restriction' : (sameSite as 'lax' | 'strict'),
        expirationDate: expires === undefined ? undefined : Date.now() / 1000 + Number(expires),
      });
      return `set ${name}`;
    }
    case 'delete': {
      const name = args[1];
      if (!name) throw new ControlError('消す cookie の名前がない。例: cookies delete session');
      const found = (await cookies.get({ url, name })).length;
      if (found === 0) throw new ControlError(`${url} に送られる cookie に ${name} はない`);
      await cookies.remove(url, name);
      return `deleted ${name}`;
    }
    case 'clear': {
      const list = await cookies.get({ url });
      await Promise.all(list.map((c) => cookies.remove(url, c.name)));
      return `${url} に送られる cookie を ${list.length} 個消した`;
    }
  }
  throw new ControlError('cookies は list、set、delete、clear のどれか。何も指さなければ一覧');
}

/** ページの中で走らせる。kind は local か session。 */
export const storageScript = String.raw`return (() => {
  const store = kind === 'local' ? localStorage : sessionStorage;
  if (op === 'get') return store.getItem(key);
  if (op === 'set') { store.setItem(key, value); return null; }
  if (op === 'delete') { const had = store.getItem(key) !== null; store.removeItem(key); return had; }
  if (op === 'clear') { const n = store.length; store.clear(); return n; }
  return Array.from({ length: store.length }, (_, i) => [store.key(i), store.getItem(store.key(i))]);
})();`;

export interface StorageRequest {
  kind: 'local' | 'session';
  op: 'list' | 'get' | 'set' | 'delete' | 'clear';
  key?: string;
  value?: string;
}

export function parseStorage(args: string[]): StorageRequest {
  const [kind, op = 'list', key, ...value] = args;
  if (kind !== 'local' && kind !== 'session') throw new ControlError('storage local か storage session で指すこと。例: storage local、storage local get token');
  if (!['list', 'get', 'set', 'delete', 'clear'].includes(op)) throw new ControlError(`storage の操作は get、set、delete、clear のどれか: ${op}`);
  if ((op === 'get' || op === 'delete' || op === 'set') && key === undefined) throw new ControlError(`storage ${kind} ${op} には鍵が要る`);
  if (op === 'set' && value.length === 0) throw new ControlError(`storage ${kind} set には値が要る`);
  return { kind, op: op as StorageRequest['op'], key, value: value.join(' ') };
}

export function storageArgs(request: StorageRequest): Record<string, unknown> {
  return { kind: request.kind, op: request.op, key: request.key ?? null, value: request.value ?? null };
}

export function storageText(request: StorageRequest, result: unknown): string {
  switch (request.op) {
    case 'get':
      return result === null ? `（${request.key} はない）` : String(result);
    case 'set':
      return `set ${request.key}`;
    case 'delete':
      if (!result) throw new ControlError(`${request.key} はない`);
      return `deleted ${request.key}`;
    case 'clear':
      return `${result} 個消した`;
    default: {
      const entries = result as [string, string][];
      if (entries.length === 0) return '（空）';
      return entries.map(([k, v]) => `${k} = ${clip(v.replace(/\s+/g, ' '), 200)}`).join('\n');
    }
  }
}
