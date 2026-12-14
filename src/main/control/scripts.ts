// ページの中で走らせる関数。CDP の Runtime.callFunctionOn で、要素（か文書、見張り）を this にして呼ぶ。
// 控えはページの window に置かず、返した物の参照（objectId）で持つ。層を見る二つは、関数を返す式。

const layers = String.raw`const visible = el => {
  const style = getComputedStyle(el);
  if (style.visibility === 'hidden' || style.display === 'none') return false;
  if (el.getClientRects().length) return true;
  // display: contents の要素は自分の箱を持たず、子の箱で見える。
  return style.display === 'contents' && Array.from(el.children).some(visible);
};
const layerSelector = 'dialog[open],[role=dialog],[role=alertdialog],[role=menu],[role=listbox],[aria-modal=true],:popover-open';
const frontLayers = () => Array.from(document.querySelectorAll(layerSelector))
  .filter(layer => visible(layer) && !(layer.parentElement && layer.parentElement.closest(layerSelector)));
const layerLabel = layer => {
  const label = (layer.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
  return (layer.getAttribute('role') || layer.localName) + (label ? ' "' + label.slice(0, 60) + '"' : '');
};`;

/** 要素の短い名札（押した位置で事象を受ける要素を知らせるため）。 */
export const describe = String.raw`function () {
  const el = this.nodeType === 1 ? this : this.parentElement;
  if (!el) return '(なにもない)';
  let text = el.localName;
  if (el.id) text += '#' + el.id;
  const words = (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
  if (words) text += ' "' + (words.length > 40 ? words.slice(0, 39) + '…' : words) + '"';
  return text;
}`;

/** 引数の要素が this の中にあるか。shadow DOM の境もまたぐ。 */
export const contains = String.raw`function (hit) {
  for (let n = hit; n; n = n.parentNode || n.host) if (n === this) return true;
  return false;
}`;

/**
 * 押す前に、DOM とフォーカス、URL、手前の層を見張り始める。返す見張りを effect に渡す。
 * チェックボックスは押しても DOM の属性が変わらないので、checked も見る。
 */
export const watch = '(function () {\n' + layers + String.raw`
return function () {
  const watch = { changed: false, focus: document.activeElement, url: location.href, layers: new Set(frontLayers()),
                  checked: this.checked, element: this };
  watch.observer = new MutationObserver(() => { watch.changed = true; watch.observer.disconnect(); });
  watch.observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  // 押す事象がページに届いたか。窓が隠れていると、動かす事象は届くのに押す事象は捨てられる。
  watch.pressed = false;
  watch.onPress = () => { watch.pressed = true; };
  addEventListener('pointerdown', watch.onPress, true);
  addEventListener('mousedown', watch.onPress, true);
  return watch;
};
})()`;

export const effect = '(function () {\n' + layers + String.raw`
return function () {
  this.observer.disconnect();
  removeEventListener('pointerdown', this.onPress, true);
  removeEventListener('mousedown', this.onPress, true);
  return {
    pressed: this.pressed,
    hidden: document.visibilityState === 'hidden',
    changed: this.changed || document.activeElement !== this.focus || location.href !== this.url || this.element.checked !== this.checked,
    layers: frontLayers().filter(layer => !this.layers.has(layer)).reverse().map(layerLabel)
  };
};
})()`;

export const isFrame = String.raw`function () { return this.localName === 'iframe' || this.localName === 'frame'; }`;

/** 押しても何も起きなかったときに添える、押せなかったわけ。なければ空の配列。 */
export const unclickable = String.raw`function () {
  const reasons = [];
  const style = getComputedStyle(this);
  if (style.visibility !== 'visible') reasons.push('visibility: ' + style.visibility + ' で見えていない');
  else if (!this.checkVisibility({ opacityProperty: true })) reasons.push('透明（opacity: 0）か、表示されていない');
  if (style.pointerEvents === 'none') reasons.push('pointer-events: none でマウスを受けない');
  if (this.disabled || this.getAttribute('aria-disabled') === 'true') reasons.push('disabled');
  return reasons;
}`;

/** 裏のタブ（本物の入力が届かない）で押すとき。ページの中で作った click で、isTrusted は false。 */
export const syntheticClick = String.raw`function (double) {
  this.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  if (this.focus) this.focus();
  this.click();
  if (double) {
    this.click();
    this.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, composed: true, detail: 2 }));
  }
}`;

/** 入力欄に値を入れる。エラーなら文を返す。 */
export const fill = String.raw`function (text) {
  let el = this;
  const editable = e => /^(input|textarea|select)$/i.test(e.localName) || e.isContentEditable;
  if (!editable(el)) {
    // 番号が入力欄を包む箱（エディタの外枠など）を指していれば、中の入力欄が一つだけのときそれに入れる。
    const inner = Array.from(el.querySelectorAll('input:not([type=hidden]),textarea,select,[contenteditable]'))
      .filter(e => editable(e) && e.getClientRects().length);
    if (inner.length === 1) el = inner[0];
  }
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  if (el.focus) el.focus();
  const fire = type => el.dispatchEvent(new Event(type, { bubbles: true }));
  const tag = el.localName;
  if (tag === 'select') {
    const option = Array.from(el.options).find(o => o.value === text || o.text.trim() === text.trim());
    if (!option) return '選択肢 "' + text + '" がない。（' + Array.from(el.options).map(o => o.text.trim()).join(' | ') + '）';
    el.value = option.value;
  } else if (tag === 'input' || tag === 'textarea') {
    // React などが値の代入を横取りしているので、元の設定関数を直接呼ぶ。
    const proto = tag === 'input' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text);
  } else if (el.isContentEditable) {
    // エディタ（Notion など）は中身の書き換えを受け付けず、入力の事象で自分の状態を作り直す。
    // 中身を選んで insertText で置き換えると、打ったときと同じ beforeinput / input が出る。
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    if (document.execCommand('insertText', false, text)) return '';
    el.textContent = text;
  } else {
    return '入力できる要素ではない。';
  }
  fire('input');
  fire('change');
  return '';
}`;

/** ファイルを選ぶ欄。番号が、欄の中の「ファイルを選択」のボタンや、欄を包むラベルを指していることがある。 */
export const fileInput = String.raw`function () {
  const is = e => e && e.localName === 'input' && e.type === 'file';
  if (is(this)) return this;
  const host = this.getRootNode().host;
  if (is(host)) return host;
  if (this.localName === 'label' && is(this.control)) return this.control;
  const inner = this.querySelectorAll ? this.querySelectorAll('input[type=file]') : [];
  return inner.length === 1 ? inner[0] : null;
}`;

// 以下は文書を this にして、関数本体として走らせる（引数は名前で渡る）。

export const text = String.raw`const body = document.body ? document.body.innerText : '';
return body.length > limit ? body.slice(0, limit) + '\n… （以下省略。全' + body.length + '文字）' : body;`;

export const waitCondition = String.raw`const result = {};
if (text !== null) result.text = document.body ? document.body.innerText.includes(text) : false;
if (selector !== null) {
  result.selector = Array.from(document.querySelectorAll(selector)).filter(el =>
    el.getClientRects().length > 0 && el.checkVisibility({ visibilityProperty: true })).length;
}
return result;`;

/** スクロール。引数: where（down up top bottom pagedown pageup）, amount（画素。0 なら画面の 8 割）。 */
/** this は document か要素。要素なら、その要素か、いちばん近いスクロールできる祖先を動かす。動かせるものがなければ null。 */
export const scroll = String.raw`function (where, amount) {
  const horizontal = where === 'left' || where === 'right';
  const page = (doc) => doc.scrollingElement || doc.documentElement;
  const scrollable = (e) => {
    const style = getComputedStyle(e);
    const overflow = horizontal ? style.overflowX : style.overflowY;
    if (e === page(e.ownerDocument)) return true;
    return /(auto|scroll|overlay)/.test(overflow) && (horizontal ? e.scrollWidth > e.clientWidth : e.scrollHeight > e.clientHeight);
  };
  let el = null;
  if (this.nodeType === 9) el = page(this);
  else for (let e = this; e; e = e.parentElement || (e.getRootNode() instanceof ShadowRoot ? e.getRootNode().host : null)) if (scrollable(e)) { el = e; break; }
  if (!el) return null;
  const isPage = el === page(el.ownerDocument);
  const view = el.ownerDocument.defaultView;
  const h = isPage ? view.innerHeight : el.clientHeight;
  const w = isPage ? view.innerWidth : el.clientWidth;
  const by = amount || Math.round((horizontal ? w : h) * 0.8);
  const move = { down: [0, by], up: [0, -by], right: [by, 0], left: [-by, 0], pagedown: [0, h], pageup: [0, -h] }[where];
  if (move) el.scrollBy({ left: move[0], top: move[1], behavior: 'instant' });
  else if (where === 'top') el.scrollTo({ top: 0, behavior: 'instant' });
  else if (where === 'bottom') el.scrollTo({ top: el.scrollHeight, behavior: 'instant' });
  const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/)[0] : '';
  const name = isPage ? 'ページ' : el.localName + (el.id ? '#' + el.id : '') + (cls ? '.' + cls : '');
  const position = horizontal
    ? '横 ' + Math.round(el.scrollLeft) + ' / ' + Math.round(el.scrollWidth - w)
    : Math.round(el.scrollTop) + ' / ' + Math.round(el.scrollHeight - h);
  return name + ': ' + position;
}`;

/**
 * 本文の字を探し、当たった字の真ん中の位置（このフレームの左上から、CSS の画素）と、字を持つ要素を返す。
 * 字は装飾の要素で分かれていることがあるので、見えている字の節をつないだ上で探す。開いた shadow DOM の中も見る。
 * 同じオリジンの入れ子のフレームなら、その枠の位置も足す（別のプロセスの枠は呼ぶ側が足す）。引数: needle, limit。
 */
export const findText = String.raw`const nodes = [];
const walk = (root) => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === 3) { if (n.data) nodes.push(n); }
    else if (n.shadowRoot) walk(n.shadowRoot);
  }
};
walk(document.body || document.documentElement);
let all = '';
const starts = nodes.map((n) => { const at = all.length; all += n.data; return at; });
const place = (index) => {
  let lo = 0, hi = nodes.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= index) lo = mid; else hi = mid - 1; }
  return { node: nodes[lo], offset: index - starts[lo] };
};
let frameX = 0, frameY = 0;
try {
  for (let w = window; w.frameElement; w = w.parent) {
    const box = w.frameElement.getBoundingClientRect();
    frameX += box.left + w.frameElement.clientLeft;
    frameY += box.top + w.frameElement.clientTop;
  }
} catch {}
const found = [];
for (let i = all.indexOf(needle); i >= 0 && found.length < limit; i = all.indexOf(needle, i + needle.length)) {
  const from = place(i), to = place(i + needle.length - 1);
  const range = document.createRange();
  range.setStart(from.node, from.offset);
  range.setEnd(to.node, to.offset + 1);
  const rect = range.getClientRects()[0];
  if (!rect || rect.width === 0 || rect.height === 0) continue;
  const el = from.node.parentElement;
  let element = el.localName;
  if (el.id) element += '#' + el.id;
  const block = el.closest('[contenteditable], [role], p, li, h1, h2, h3, h4, h5, h6, td, th, button, a, label') || el;
  const role = block.getAttribute('role');
  if (block !== el) element += ' in ' + block.localName;
  element += (role ? '[role=' + role + ']' : '') + (block.isContentEditable ? '[contenteditable]' : '');
  const words = (block.innerText || '').replace(/\s+/g, ' ').trim();
  if (words) element += ' "' + (words.length > 60 ? words.slice(0, 59) + '…' : words) + '"';
  const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
  found.push({ x: x + frameX, y: y + frameY, inView: x >= 0 && y >= 0 && x < innerWidth && y < innerHeight, element });
}
return found;`;
