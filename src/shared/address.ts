// アドレスバーの入力を、開くべき URL に変える。
export const searchEndpoint = 'https://www.google.com/search';
export const searchQueryName = 'q';

const directSchemes = new Set(['http:', 'https:', 'file:', 'about:', 'data:', 'blob:']);

export function resolveAddress(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  return explicitURL(text) ?? hostLikeURL(text) ?? searchURL(text);
}

export function searchURL(query: string): string {
  const url = new URL(searchEndpoint);
  url.searchParams.set(searchQueryName, query);
  return url.href;
}

export function isSearch(url: string): boolean {
  try {
    const u = new URL(url);
    const e = new URL(searchEndpoint);
    return u.host === e.host && u.pathname === e.pathname;
  } catch {
    return false;
  }
}

function explicitURL(text: string): string | null {
  // data: は中身に空白を含みうるので、空白があっても検索に回さない。
  if (text.toLowerCase().startsWith('data:')) return text;
  if (text.includes(' ')) return null;
  // "localhost:3000" は URL としては "localhost:" という scheme に読めてしまうので、ここで弾く。
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (!directSchemes.has(url.protocol)) return null;
  if ((url.protocol === 'http:' || url.protocol === 'https:') && !url.host) return null;
  return url.href;
}

function hostLikeURL(text: string): string | null {
  if (text.includes(' ')) return null;
  const authority = text.split(/[/?#]/, 1)[0] ?? '';
  let host = authority;
  const colon = authority.lastIndexOf(':');
  if (colon >= 0) {
    const port = authority.slice(colon + 1);
    if (!/^\d+$/.test(port)) return null;
    host = authority.slice(0, colon);
  }
  if (!host) return null;
  const isLocal = host === 'localhost' || isIPv4(host);
  if (!isLocal && !looksLikeDomain(host)) return null;
  try {
    return new URL(`${isLocal ? 'http' : 'https'}://${text}`).href;
  } catch {
    return null;
  }
}

function isIPv4(host: string): boolean {
  const parts = host.split('.');
  return parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}

function looksLikeDomain(host: string): boolean {
  const labels = host.split('.');
  if (labels.length < 2 || labels.some((l) => !l)) return false;
  // 末尾ラベルが英字2文字以上なら、ドメイン名とみなす（"3.14" などは検索に回す）。
  const tld = labels[labels.length - 1]!;
  if (!/^\p{L}{2,}$/u.test(tld)) return false;
  return /^[\p{L}\p{N}.-]+$/u.test(host);
}
