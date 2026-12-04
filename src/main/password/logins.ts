// 1Password CLI（op）の答えの読み方と、ページのホストに合うログインの選び方。Electron にも op にも依らない純粋な部分。

/** 一覧に出す分だけで、パスワードは持たない。 */
export interface LoginItem {
  id: string;
  title: string;
  /** 一覧で見分けるためのユーザー名（1Password が一覧に添える additional_information）。 */
  username: string;
  /** 登録してあるアドレスのホスト。小文字で、先頭の `www.` は外してある。 */
  hosts: string[];
  /** どの 1Password アカウントのものか（account_uuid）。中身を尋ねるときに要る。 */
  account: string;
  /** 一覧で見分けるためのアカウントの名前（my.1password.com など）。 */
  accountName: string;
}

export interface Field {
  /** 入れる項目の名前。ユーザー名・パスワード・ワンタイムコードは決まった名前で、自分で足した項目は見出しで呼ぶ。 */
  key: string;
  label: string;
  value: string;
}

/** 入れる中身。使い終えたら捨て、どこにも書かない。 */
export interface Credentials {
  fields: Field[];
}

export const usernameKey = 'username';
export const passwordKey = 'password';
export const oneTimeCodeKey = 'one-time-code';

export const valueOf = (credentials: Credentials, key: string): string => credentials.fields.find((f) => f.key === key)?.value ?? '';

export function normalizeHost(host: string): string {
  const lower = host.toLowerCase();
  return lower.startsWith('www.') ? lower.slice(4) : lower;
}

/**
 * ページのホストに合うものだけを、ホストがそのまま合うものを先にして並べる。
 * 登録したホストのサブドメインのページにも合わせる（google.com のログインを accounts.google.com で）。
 * 逆向き（登録したのがサブドメインで、ページが親）は合わせない。
 */
export function candidates(items: LoginItem[], pageHost: string): LoginItem[] {
  const host = normalizeHost(pageHost);
  const rank = (item: LoginItem): number | undefined => {
    if (item.hosts.includes(host)) return 0;
    // com のような一段だけのものは、どのページにも合ってしまうので外す。
    if (item.hosts.some((h) => h.includes('.') && host.endsWith(`.${h}`))) return 1;
    return undefined;
  };
  return items
    .flatMap((item) => {
      const r = rank(item);
      return r === undefined ? [] : [{ item, r }];
    })
    .sort((a, b) => a.r - b.r || a.item.title.localeCompare(b.item.title, undefined, { numeric: true }))
    .map((x) => x.item);
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** `op item list --categories Login --format json` の答え。account は呼び出し側が付ける。 */
export function parseItemList(json: string, account: { id: string; name: string }): LoginItem[] {
  const raw: unknown = JSON.parse(json);
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry): LoginItem[] => {
    if (!isRecord(entry)) return [];
    const id = str(entry.id);
    if (id === undefined) return [];
    const urls = Array.isArray(entry.urls) ? entry.urls : [];
    const hosts = urls.flatMap((u): string[] => {
      const href = isRecord(u) ? str(u.href) : undefined;
      if (href === undefined) return [];
      // 1Password には github.com のようにスキームなしで登録されているものもある。
      try {
        return [normalizeHost(new URL(href.includes('://') ? href : `https://${href}`).hostname)];
      } catch {
        return [];
      }
    });
    return [{ id, title: str(entry.title) ?? '', username: str(entry.additional_information) ?? '', hosts, account: account.id, accountName: account.name }];
  });
}

/** `op account list --format json` の答え。 */
export function parseAccounts(json: string): { id: string; name: string }[] {
  const raw: unknown = JSON.parse(json);
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((a): { id: string; name: string }[] => {
    if (!isRecord(a)) return [];
    const id = str(a.account_uuid);
    return id === undefined ? [] : [{ id, name: str(a.url) ?? '' }];
  });
}

/** `op item get --reveal --format json` の答え。 */
export function parseCredentials(json: string): Credentials {
  const raw: unknown = JSON.parse(json);
  const rawFields = isRecord(raw) && Array.isArray(raw.fields) ? raw.fields : [];
  const fields: Field[] = [];
  for (const f of rawFields) {
    if (!isRecord(f)) continue;
    const value = str(f.value);
    let field: Field | undefined;
    if (f.purpose === 'USERNAME') field = value === undefined ? undefined : { key: usernameKey, label: 'ユーザー名', value };
    else if (f.purpose === 'PASSWORD') field = value === undefined ? undefined : { key: passwordKey, label: 'パスワード', value };
    else if (f.purpose === 'NOTES') field = undefined;
    // 値は otpauth の URI なので、今のコード（totp）を使う。
    else if (f.type === 'OTP') {
      const totp = str(f.totp);
      field = totp === undefined ? undefined : { key: oneTimeCodeKey, label: 'ワンタイムコード', value: totp };
    } else {
      const label = str(f.label) ?? str(f.id);
      field = label === undefined || value === undefined ? undefined : { key: `label:${label}`, label, value };
    }
    // 同じ名前の項目が二つあれば、先のものを使う。
    if (field && field.value !== '' && !fields.some((x) => x.key === field.key)) fields.push(field);
  }
  return { fields };
}

/** `[ERROR] 2026/11/13 10:00:00 中身` の頭を外す。 */
export function cleanOpError(stderr: string): string {
  return stderr.trim().replace(/^\[ERROR\] \S+ \S+ /, '');
}

/**
 * その項目をその欄に入れてよいか。ユーザー名をパスワード欄に入れたり、パスワードを伏せない欄に入れて画面に出したりしない。
 * 教わるときのメニューと、教わった場所に入れるときの両方で守る（取り違えて覚えたものも入れない）。
 */
export function fits(field: string, passwordField: boolean): boolean {
  if (field === usernameKey) return !passwordField;
  if (field === passwordKey) return passwordField;
  return true;
}
