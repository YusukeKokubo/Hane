import type { Cookie, WebContents } from 'electron';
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
  if (kind !== 'local' && kind !== 'session') throw new ControlError('storage local、storage session、storage indexeddb、storage cache のどれかで指すこと。例: storage local、storage local get token');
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

// IndexedDB と Cache Storage は、ページの中の API で読む（CDP の IndexedDB ドメインは値を RemoteObject で返し、読み解く手間が大きい）。
// version を付けずに開くので、ページのデータベースを作り替えない。

/** db を省けば一覧、store を省けばその中の object store の一覧、両方あれば中身を limit 件。 */
export const indexedDbScript = String.raw`return (async () => {
  const show = (v) => {
    try {
      return JSON.stringify(v, (k, x) => x instanceof Blob ? '[Blob ' + x.size + ' バイト ' + x.type + ']' : x instanceof ArrayBuffer ? '[ArrayBuffer ' + x.byteLength + ' バイト]' : x instanceof Map ? Object.fromEntries(x) : x instanceof Set ? [...x] : x);
    } catch (e) { return String(v); }
  };
  const names = (await indexedDB.databases()).map((d) => [d.name, d.version]);
  if (db === null) return { databases: names };
  if (!names.some(([n]) => n === db)) return { error: 'missing-db', databases: names };
  const conn = await new Promise((resolve, reject) => {
    const r = indexedDB.open(db);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  const ask = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  try {
    const stores = Array.from(conn.objectStoreNames);
    if (store === null) {
      const out = [];
      for (const name of stores) {
        const s = conn.transaction(name, 'readonly').objectStore(name);
        out.push({ name, keyPath: s.keyPath, count: await ask(s.count()), indexes: Array.from(s.indexNames) });
      }
      return { stores: out };
    }
    if (!stores.includes(store)) return { error: 'missing-store', stores };
    const s = conn.transaction(store, 'readonly').objectStore(store);
    const count = await ask(s.count());
    const entries = [];
    await new Promise((resolve, reject) => {
      const r = s.openCursor();
      r.onerror = () => reject(r.error);
      r.onsuccess = () => {
        const c = r.result;
        if (!c || entries.length >= limit) return resolve();
        entries.push([show(c.primaryKey), show(c.value)]);
        c.continue();
      };
    });
    return { count, entries };
  } finally {
    conn.close();
  }
})();`;

export function indexedDbText(db: string | undefined, store: string | undefined, result: any): string {
  const databases = (list: [string, number][]) => (list.length === 0 ? '（データベースはない）' : list.map(([n, v]) => `${n}（version ${v}）`).join('\n'));
  if (result.error === 'missing-db') throw new ControlError(`${db} というデータベースはない。今あるもの:\n${databases(result.databases)}`);
  if (result.error === 'missing-store') throw new ControlError(`${db} に ${store} という object store はない。今あるもの: ${result.stores.join('、') || '（ない）'}`);
  if (result.databases) return `${databases(result.databases)}${result.databases.length > 0 ? '\n（storage indexeddb <データベース> で object store の一覧）' : ''}`;
  if (result.stores) {
    if (result.stores.length === 0) return '（object store はない）';
    const lines = result.stores.map((s: any) => `${s.name}  ${s.count} 件  keyPath ${JSON.stringify(s.keyPath)}${s.indexes.length > 0 ? `  index: ${s.indexes.join('、')}` : ''}`);
    return `${lines.join('\n')}\n（storage indexeddb ${db} <object store> で中身）`;
  }
  const rows = (result.entries as [string, string][]).map(([k, v]) => `${clip(k, 80)} = ${clip(v, 300)}`);
  const rest = result.count > rows.length ? `\n… 全 ${result.count} 件のうち先頭 ${rows.length} 件（--limit で増やせる）` : '';
  return `${rows.length === 0 ? '（空）' : rows.join('\n')}${rest}`;
}

/** name を省けばキャッシュの一覧、あればその中の URL を limit 件。 */
export const cacheScript = String.raw`return (async () => {
  if (typeof caches === 'undefined') return { error: 'unavailable' };
  const names = await caches.keys();
  if (name === null) {
    const out = [];
    for (const n of names) out.push([n, (await (await caches.open(n)).keys()).length]);
    return { caches: out };
  }
  if (!names.includes(name)) return { error: 'missing', names };
  const requests = await (await caches.open(name)).keys();
  const entries = [];
  for (const r of requests.slice(0, limit)) {
    const res = await caches.match(r, { cacheName: name });
    entries.push([r.method, r.url, res ? res.status : 0, res ? res.headers.get('content-type') || '' : '']);
  }
  return { count: requests.length, entries };
})();`;

export function cacheText(name: string | undefined, result: any): string {
  if (result.error === 'unavailable') throw new ControlError('このページでは Cache Storage を使えない（https か localhost のページだけ）。');
  if (result.error === 'missing') throw new ControlError(`${name} というキャッシュはない。今あるもの: ${result.names.join('、') || '（ない）'}`);
  if (result.caches) {
    if (result.caches.length === 0) return '（キャッシュはない）';
    return `${result.caches.map(([n, c]: [string, number]) => `${n}  ${c} 件`).join('\n')}\n（storage cache <名前> で中身の URL）`;
  }
  const rows = (result.entries as [string, string, number, string][]).map(([m, u, st, t]) => `${m} ${u}  ${st}${t ? `  ${t}` : ''}`);
  const rest = result.count > rows.length ? `\n… 全 ${result.count} 件のうち先頭 ${rows.length} 件（--limit で増やせる）` : '';
  return `${rows.length === 0 ? '（空）' : rows.join('\n')}${rest}`;
}

/** cookies.get の形から cookies.set の形へ。ドメインを付けると domain cookie になるので、host だけの cookie には付けない。 */
export function cookieDetails(c: Cookie): Electron.CookiesSetDetails {
  const host = (c.domain ?? '').replace(/^\./, '');
  return {
    url: `${c.secure ? 'https' : 'http'}://${host}${c.path ?? '/'}`,
    name: c.name,
    value: c.value,
    domain: c.hostOnly ? undefined : c.domain,
    path: c.path,
    secure: c.secure,
    httpOnly: c.httpOnly,
    expirationDate: c.session ? undefined : c.expirationDate,
    sameSite: c.sameSite === 'unspecified' ? undefined : c.sameSite,
  };
}

/** そのドメインと、サブドメインの cookie。Electron の cookies.get の domain は、サブドメインだけに送る cookie を返さないので、自分で絞る。 */
export function siteCookies(cookies: Cookie[], domain: string): Cookie[] {
  return cookies.filter((c) => {
    const host = (c.domain ?? '').replace(/^\./, '');
    return host === domain || host.endsWith(`.${domain}`);
  });
}
