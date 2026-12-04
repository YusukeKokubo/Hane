// 1Password で入れる場所として教わった欄。Swift 版の login-fields.json と同じ形（{ site, selector, field, added }）で持つ。
// 値そのものは持たず、どの欄にどの項目を入れるかだけを覚える。

export interface LoginFieldPlace {
  /** `siteFor`（隠した要素と同じ決め方）のサイト。 */
  site: string;
  /** 欄を指す CSS セレクタ。 */
  selector: string;
  /** 入れる項目（`Field.key`）。 */
  field: string;
  /** ISO 8601（秒まで。Swift 版が読める形）。 */
  added: string;
}

function isPlace(value: unknown): value is LoginFieldPlace {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.site === 'string' && typeof v.selector === 'string' && typeof v.field === 'string' && typeof v.added === 'string';
}

/** 配列でなければ読めないファイルとして undefined。読めない行は捨てる。 */
export function parseLoginFields(value: unknown): LoginFieldPlace[] | undefined {
  return Array.isArray(value) ? value.filter(isPlace) : undefined;
}

export class LoginFieldList {
  private items: LoginFieldPlace[];

  constructor(items: LoginFieldPlace[] = []) {
    this.items = [...items];
  }

  get places(): readonly LoginFieldPlace[] {
    return this.items;
  }

  on(site: string): LoginFieldPlace[] {
    return this.items.filter((p) => p.site === site);
  }

  field(selector: string, site: string): string | undefined {
    return this.items.find((p) => p.site === site && p.selector === selector)?.field;
  }

  /** その欄に入れる項目を決める。`field` がなければ、その欄には入れないことにする。変わったら true。 */
  set(field: string | undefined, selector: string, site: string, now = new Date()): boolean {
    if (this.field(selector, site) === field) return false;
    this.items = this.items.filter((p) => !(p.site === site && p.selector === selector));
    if (field !== undefined) this.items.push({ site, selector, field, added: now.toISOString().replace(/\.\d{3}Z$/, 'Z') });
    return true;
  }

  /** そのサイトで教わった場所をすべて忘れ、忘れた数を返す。 */
  removeAll(site: string): number {
    const before = this.items.length;
    this.items = this.items.filter((p) => p.site !== site);
    return before - this.items.length;
  }
}
