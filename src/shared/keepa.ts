// Amazon の商品ページから、Keepa の価格の推移グラフのアドレスを組む。
// 番号は Keepa の拡張機能（5.80 の content.js）が使う対応表と同じ。keepa.com の商品ページのアドレスに要る。
const DOMAINS: Record<string, number> = {
  com: 1,
  'co.uk': 2,
  de: 3,
  fr: 4,
  'co.jp': 5,
  ca: 6,
  it: 8,
  es: 9,
  in: 10,
  'com.mx': 11,
  'com.br': 12,
  'com.au': 13,
  nl: 14,
};

export interface KeepaProduct {
  /** amazon. の後ろ（co.jp など） */
  tld: string;
  asin: string;
}

const HOST = /^(?:[a-z0-9-]+\.)*amazon\.([a-z.]+)$/;
// 商品ページの道筋。/dp/ と /gp/product/ のほか、携帯向けの /gp/aw/d/ と古い /exec/obidos/ASIN/ がある。
const PATH = /\/(?:dp|gp\/product|gp\/aw\/d|exec\/obidos\/ASIN)\/([A-Z0-9]{10})(?:[/?#]|$)/i;

/** Amazon のアドレスなら、その tld を返す。Keepa が扱わない国のものは undefined。 */
export function amazonTld(hostname: string): string | undefined {
  const tld = HOST.exec(hostname.toLowerCase())?.[1];
  return tld && tld in DOMAINS ? tld : undefined;
}

/** 商品ページのアドレスから tld と ASIN を取る。商品ページでなければ undefined。 */
export function keepaProduct(url: string): KeepaProduct | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined;
  const tld = amazonTld(u.hostname);
  const asin = PATH.exec(u.pathname)?.[1];
  return tld && asin ? { tld, asin: asin.toUpperCase() } : undefined;
}

/** グラフの画像。type=2 で大きさの指定が効く（1 だと 500×200 に固定される）。 */
export function keepaGraphUrl(p: KeepaProduct, width: number, height: number): string {
  const w = Math.round(Math.min(1000, Math.max(300, width)));
  const h = Math.round(Math.min(1000, Math.max(150, height)));
  const q = new URLSearchParams({
    type: '2',
    asin: p.asin,
    domain: p.tld,
    width: String(w),
    height: String(h),
    amazon: '1',
    new: '1',
    used: '1',
    range: '365',
  });
  return `https://graph.keepa.com/pricehistory.png?${q}`;
}

/** keepa.com のその商品のページ。 */
export function keepaPageUrl(p: KeepaProduct): string {
  return `https://keepa.com/#!product/${DOMAINS[p.tld]}-${p.asin}`;
}
