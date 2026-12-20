// ページの本文を Markdown にする。本体からページの中へ関数の文字列として送って走らせるので、
// markdownOf は外の名前を一つも使わない（toString した中身だけで動く）。テストは DOM の代わりの小さな木で回す。

/** markdownOf が読む DOM の部分。ページでは本物の Node が入る。 */
export interface MdNode {
  nodeType: number;
  nodeName: string;
  textContent: string | null;
  childNodes: ArrayLike<MdNode>;
  getAttribute?(name: string): string | null;
}

export interface MdOptions {
  /** 相対のリンクと画像を解く基準のアドレス。 */
  base?: string;
  /** 見えていない要素（display: none など）。ページの中でだけ渡す。 */
  hidden?(node: MdNode): boolean;
}

export function markdownOf(root: MdNode, options: MdOptions = {}): string {
  // 本文でないもの。header は記事の題名を持つことが多いので残す。
  const skip = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'IFRAME', 'NAV', 'FOOTER', 'ASIDE', 'FORM', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'DIALOG', 'CANVAS', 'VIDEO', 'AUDIO', 'OBJECT', 'EMBED']);
  const blocks = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'FIGURE', 'FIGCAPTION', 'DL', 'DT', 'DD', 'ADDRESS', 'DETAILS', 'SUMMARY', 'LI', 'CENTER', 'HGROUP']);
  // 字下げの空白は最後に行の頭を詰めるときに消えないよう、別の字で持っておく。
  const indent = '\u0001';
  const attr = (node: MdNode, name: string) => (node.getAttribute ? node.getAttribute(name) : null) ?? '';
  const absolute = (url: string) => {
    try {
      return options.base ? new URL(url, options.base).href : url;
    } catch {
      return url;
    }
  };
  const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
  const tidy = (text: string) => text.replace(/[ \t]*\n[ \t]*/g, '\n').replace(/ {2,}/g, ' ').replace(/\n{3,}/g, '\n\n');
  const block = (text: string) => `\n\n${text.trim()}\n\n`;
  const elements = (node: MdNode, names: string[]) => Array.from(node.childNodes).filter((n) => n.nodeType === 1 && names.includes(n.nodeName.toUpperCase()));
  const rowsOf = (table: MdNode): MdNode[] =>
    Array.from(table.childNodes).flatMap((n) => {
      if (n.nodeType !== 1) return [];
      const tag = n.nodeName.toUpperCase();
      if (tag === 'TR') return [n];
      return ['THEAD', 'TBODY', 'TFOOT'].includes(tag) ? rowsOf(n) : [];
    });

  const children = (node: MdNode): string => Array.from(node.childNodes).map(walk).join('');
  function walk(node: MdNode): string {
    if (node.nodeType === 3) return (node.textContent ?? '').replace(/\s+/g, ' ');
    if (node.nodeType !== 1) return '';
    const tag = node.nodeName.toUpperCase();
    if (skip.has(tag) || (options.hidden && options.hidden(node))) return '';
    switch (tag) {
      case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6': {
        const text = oneLine(children(node));
        return text ? block(`${'#'.repeat(Number(tag[1]))} ${text}`) : '';
      }
      case 'BR':
        return '\n';
      case 'HR':
        return block('---');
      case 'A': {
        const text = oneLine(children(node));
        const href = attr(node, 'href');
        if (!text || !href || href.startsWith('#') || href.startsWith('javascript:')) return text;
        return `[${text}](${absolute(href)})`;
      }
      case 'IMG': {
        const src = attr(node, 'src');
        if (!src || src.startsWith('data:')) return '';
        return `![${oneLine(attr(node, 'alt'))}](${absolute(src)})`;
      }
      case 'STRONG': case 'B': {
        const text = oneLine(children(node));
        return text ? `**${text}**` : '';
      }
      case 'EM': case 'I': {
        const text = oneLine(children(node));
        return text ? `*${text}*` : '';
      }
      case 'CODE': {
        const text = oneLine(node.textContent ?? '');
        return text ? `\`${text}\`` : '';
      }
      case 'PRE': {
        const code = (node.textContent ?? '').replace(/\n+$/, '').replace(/^[ \t]+/gm, (lead) => lead.replace(/\t/g, '    ').replace(/ /g, indent));
        return `\n\n\`\`\`\n${code}\n\`\`\`\n\n`;
      }
      case 'UL': case 'OL': {
        const lines = elements(node, ['LI']).map((li, i) => {
          const marker = tag === 'OL' ? `${i + 1}. ` : '- ';
          const body = tidy(children(li)).trim().replace(/\n{2,}/g, '\n');
          return marker + body.split('\n').join(`\n${indent.repeat(marker.length)}`);
        });
        return lines.length > 0 ? block(lines.join('\n')) : '';
      }
      case 'BLOCKQUOTE': {
        const body = tidy(children(node)).trim();
        return body ? block(body.split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n')) : '';
      }
      case 'TABLE': {
        const rows = rowsOf(node).map((tr) => elements(tr, ['TD', 'TH']).map((cell) => oneLine(children(cell)).replace(/\|/g, '\\|')));
        const width = Math.max(0, ...rows.map((r) => r.length));
        if (width === 0) return '';
        const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, i) => cells[i] ?? '').join(' | ')} |`;
        const [head, ...rest] = rows;
        return block([line(head!), line(Array(width).fill('---')), ...rest.map(line)].join('\n'));
      }
      default: {
        const text = children(node);
        return blocks.has(tag) ? block(text) : text;
      }
    }
  }
  return tidy(walk(root)).replace(new RegExp(indent, 'g'), ' ').trim();
}

/**
 * ページの中で走らせて、題名とアドレスを頭に付けた本文の Markdown を返す式。
 * いちばん長い article が本文の三割を超えればそれを、なければ main、それもなければ body を読む。
 */
export const readPageScript = `(() => {
  const markdownOf = ${markdownOf.toString()};
  const hidden = (el) => {
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') return true;
    const style = getComputedStyle(el);
    return style.display === 'none' || style.visibility === 'hidden';
  };
  const body = document.body;
  if (!body) return '';
  const length = (el) => (el.innerText || '').length;
  const article = Array.from(document.querySelectorAll('article')).sort((a, b) => length(b) - length(a))[0];
  const root = article && length(article) > length(body) * 0.3 ? article : document.querySelector('main, [role=main]') || body;
  return '# ' + document.title + '\\n\\n<' + location.href + '>\\n\\n' + markdownOf(root, { base: location.href, hidden });
})()`;
