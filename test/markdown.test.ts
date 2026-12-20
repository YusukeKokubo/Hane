import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markdownOf, readPageScript, type MdNode } from '../src/shared/markdown.ts';

type Child = MdNode | string;
const text = (s: string): MdNode => ({ nodeType: 3, nodeName: '#text', textContent: s, childNodes: [] });
function h(tag: string, attrs: Record<string, string> | Child = {}, ...kids: Child[]): MdNode {
  if (typeof attrs === 'string' || 'nodeType' in attrs) {
    kids.unshift(attrs as Child);
    attrs = {};
  }
  const childNodes = kids.map((k) => (typeof k === 'string' ? text(k) : k));
  const own = attrs as Record<string, string>;
  return {
    nodeType: 1,
    nodeName: tag.toUpperCase(),
    childNodes,
    get textContent() {
      return childNodes.map((c) => c.textContent).join('');
    },
    getAttribute: (name) => own[name] ?? null,
  };
}

test('見出し・段落・強調・リンクを Markdown にする', () => {
  const root = h('article',
    h('h1', '題'),
    h('p', 'これは ', h('strong', '太字'), ' と ', h('a', { href: '/next' }, '次'), ' と ', h('code', 'x < y'), '。'),
    h('p', '  改行の\n  詰まった   文  '));
  assert.equal(markdownOf(root, { base: 'https://example.com/a/b' }), '# 題\n\nこれは **太字** と [次](https://example.com/next) と `x < y`。\n\n改行の 詰まった 文');
});

test('入れ子のリストは字下げし、番号つきは番号を振る', () => {
  const root = h('div',
    h('ul', h('li', 'りんご', h('ul', h('li', '赤'), h('li', '青'))), h('li', 'みかん')),
    h('ol', h('li', '一'), h('li', '二')));
  assert.equal(markdownOf(root), '- りんご\n  - 赤\n  - 青\n- みかん\n\n1. 一\n2. 二');
});

test('pre の字下げと改行を残す', () => {
  const root = h('div', h('pre', 'if (a) {\n  b();\n}\n'));
  assert.equal(markdownOf(root), '```\nif (a) {\n  b();\n}\n```');
});

test('表は頭の行の下に区切りを入れ、セルの | を逃がす', () => {
  const root = h('table', h('thead', h('tr', h('th', '名'), h('th', '値'))), h('tbody', h('tr', h('td', 'a|b'), h('td', '1'))));
  assert.equal(markdownOf(root), '| 名 | 値 |\n| --- | --- |\n| a\\|b | 1 |');
});

test('本文でないもの、見えないもの、中身のないリンクを落とす', () => {
  const hiddenOne = h('p', '隠れた');
  const root = h('main',
    h('nav', 'メニュー'), h('script', 'x()'), hiddenOne,
    h('p', h('a', { href: 'javascript:void 0' }, '押す'), h('a', { href: '/x' }), h('img', { src: 'data:image/png;base64,AA' }), h('img', { src: 'a.png', alt: '図' })),
    h('blockquote', h('p', '引用一'), h('p', '引用二')));
  assert.equal(markdownOf(root, { base: 'https://e.com/', hidden: (n) => n === hiddenOne }), '押す![図](https://e.com/a.png)\n\n> 引用一\n>\n> 引用二');
});

test('ページで走らせる式は、関数の中身を含んだ文法として正しい JS になる', () => {
  assert.doesNotThrow(() => new Function(`return ${readPageScript}`));
});

test('markdownOf は関数の外の名前を使わない（文字列から作り直しても同じ結果になる）', () => {
  const rebuilt = new Function(`return (${markdownOf})`)() as typeof markdownOf;
  const hiddenOne = h('p', '隠れた');
  const root = h('main',
    h('h1', '題'), h('nav', 'メニュー'), hiddenOne,
    h('p', 'これは ', h('strong', '太字'), ' と ', h('a', { href: '/next' }, '次'), h('img', { src: 'a.png', alt: '図' })),
    h('ul', h('li', 'りんご', h('ol', h('li', '赤')))),
    h('pre', 'a\n  b\n'),
    h('table', h('tr', h('th', '名')), h('tr', h('td', 'a|b'))),
    h('blockquote', h('p', '引用')));
  const options = { base: 'https://e.com/', hidden: (n: MdNode) => n === hiddenOne };
  assert.equal(rebuilt(root, options), markdownOf(root, options));
});
