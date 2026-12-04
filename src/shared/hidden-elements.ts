// ⌥右クリックで隠した要素。Swift 版の hidden-elements.json と同じ形（{ site, selector, added }）で持つ。
// Electron に依らない純粋な部分なので、保存・読み込みの決まりと当てる CSS の組み立てをここに書いてテストする。

export interface HiddenElement {
  /** ホスト名（先頭の www. は除く）。ホストのない file:// などではページのアドレス。 */
  site: string;
  selector: string;
  /** ISO 8601（秒まで。Swift 版が読める形）。 */
  added: string;
}

/** ページのアドレスから、隠す範囲になるサイトを決める。www. の有無で別のサイトにすると同じ広告をもう一度隠すことになるので外す。 */
export function siteFor(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname) {
    const host = parsed.hostname.toLowerCase();
    return host.startsWith('www.') ? host.slice(4) : host;
  }
  if (parsed.protocol === 'file:') {
    parsed.hash = '';
    parsed.search = '';
    return parsed.href;
  }
  return undefined;
}

function isElement(value: unknown): value is HiddenElement {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.site === 'string' && typeof v.selector === 'string' && typeof v.added === 'string';
}

/** 配列でなければ読めないファイルとして undefined。読めない行は捨てる。 */
export function parseHiddenElements(value: unknown): HiddenElement[] | undefined {
  return Array.isArray(value) ? value.filter(isElement) : undefined;
}

export class HiddenElementList {
  private items: HiddenElement[];

  constructor(items: HiddenElement[] = []) {
    this.items = [...items];
  }

  get elements(): readonly HiddenElement[] {
    return this.items;
  }

  selectors(site: string): string[] {
    return this.items.filter((e) => e.site === site).map((e) => e.selector);
  }

  /** 足したら true。同じものがあれば何もしない。 */
  add(selector: string, site: string, now = new Date()): boolean {
    if (this.items.some((e) => e.site === site && e.selector === selector)) return false;
    this.items.push({ site, selector, added: now.toISOString().replace(/\.\d{3}Z$/, 'Z') });
    return true;
  }

  /** そのサイトで隠した要素をすべて戻し、戻した数を返す。 */
  removeAll(site: string): number {
    const before = this.items.length;
    this.items = this.items.filter((e) => e.site !== site);
    return before - this.items.length;
  }

  sites(): string[] {
    return [...new Set(this.items.map((e) => e.site))];
  }
}

/**
 * セレクタを隠す CSS にする。一つずつ別の規則にするのは、コンマで束ねると一つ壊れたセレクタで全部が落ちるため。
 * 規則を抜け出せる波括弧は、読み込んだ値に混ざっていても当てない。
 */
export function hidingCSS(selectors: readonly string[]): string {
  return selectors
    .filter((s) => s.trim() !== '' && !/[{}]/.test(s))
    .map((s) => `${s} { display: none !important; }`)
    .join('\n');
}
