// Swift 版の PageScripts.swift から移したページ内スクリプト。関数本体で、引数は const で束ねてから走る。
// 控え（番号と要素の対応）は window の Symbol.for('hane.ctl') の下に置き、列挙や JSON には出ないようにする。
// WebFrameMain から走らせられるのは主ワールドだけで、Swift 版のような専用の実行環境は取れないため。

/** 控えの置き場。ページのスクリプトが普通に走査しても見えない。 */
const state = "const S = (window[Symbol.for('hane.ctl')] ||= {});\n";

const childFrames = String.raw`const childFrames = () => Array.from(document.querySelectorAll('iframe, frame')).filter(f => {
  if (!f.contentWindow || !f.getClientRects().length) return false;
  const style = getComputedStyle(f);
  return style.visibility !== 'hidden' && style.display !== 'none';
});`;

const layers = String.raw`const visible = el => {
  const style = getComputedStyle(el);
  if (style.visibility === 'hidden' || style.display === 'none') return false;
  if (el.getClientRects().length) return true;
  // display: contents の要素は自分の箱を持たず、子の箱で見える。
  return style.display === 'contents' && Array.from(el.children).some(visible);
};
const layerSelector = 'dialog[open],[role=dialog],[role=alertdialog],[role=menu],[role=listbox],[aria-modal=true],:popover-open';
const frontLayers = () => Array.from(document.querySelectorAll(layerSelector))
  .filter(layer => visible(layer) && !(layer.parentElement && layer.parentElement.closest(layerSelector)))
  .reverse();
const layerLabel = layer => {
  const label = (layer.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
  return (layer.getAttribute('role') || layer.localName) + (label ? ' "' + label.slice(0, 60) + '"' : '');
};`;

const route = String.raw`if (ref > 0 && window === window.top) {
  const routed = (S.frameRefs || []).find(r => ref >= r.from && ref <= r.to);
  if (routed) return JSON.stringify({ descend: routed.path });
}`;

const routeFocus = String.raw`if (ref === 0 && document.activeElement && /^(iframe|frame)$/i.test(document.activeElement.localName)) {
  const index = childFrames().indexOf(document.activeElement);
  if (index >= 0) return JSON.stringify({ descend: [index] });
}`;

const allFrames = String.raw`const allFrames = () => Array.from(document.querySelectorAll('iframe, frame')).filter(f => f.contentWindow);`;

export const frame = childFrames + allFrames + String.raw`const f = (every ? allFrames() : childFrames())[index];
if (!f) return { error: 'フレームが見つからない（ページが変わった）。snapshot を取り直すこと。' };
if (reveal) {
  const r = f.getBoundingClientRect();
  if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) {
    f.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  }
}
const r = f.getBoundingClientRect();
const style = getComputedStyle(f);
return {
  allIndex: allFrames().indexOf(f),
  left: r.left + f.clientLeft + parseFloat(style.paddingLeft || 0),
  top: r.top + f.clientTop + parseFloat(style.paddingTop || 0),
  width: innerWidth, height: innerHeight
};`;

export const snapshot = childFrames + layers + state + String.raw`const selector = 'a[href],button,input,textarea,select,summary,[role=button],[role=link],[role=tab],' +
  '[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=checkbox],[role=radio],[role=switch],' +
  '[role=textbox],[role=searchbox],[role=combobox],[role=option],[role=gridcell],[role=treeitem],[contenteditable=""],[contenteditable=true],[onclick],h1,h2,h3';
const clean = s => (s == null ? '' : String(s)).replace(/\s+/g, ' ').trim();
const clip = (s, n) => s.length > n ? s.slice(0, n - 1) + '…' : s;
const roleOf = el => {
  const explicit = el.getAttribute('role');
  if (explicit) return explicit;
  const tag = el.tagName.toLowerCase();
  if (tag === 'a') return 'link';
  if (tag === 'select') return 'select';
  if (tag === 'textarea') return 'textbox';
  if (tag === 'summary') return 'button';
  if (tag === 'input') {
    const type = (el.type || 'text').toLowerCase();
    if (['button', 'submit', 'reset', 'image'].includes(type)) return 'button';
    if (['checkbox', 'radio'].includes(type)) return type;
    return type === 'text' ? 'textbox' : 'textbox(' + type + ')';
  }
  if (el.isContentEditable) return 'textbox';
  return 'button';
};
const nameOf = el => {
  const labelled = (el.getAttribute('aria-labelledby') || '').split(/\s+/)
    .map(id => id && document.getElementById(id)).filter(Boolean).map(e => e.innerText).join(' ');
  const tag = el.tagName.toLowerCase();
  const isField = tag === 'input' || tag === 'textarea' || tag === 'select';
  return clean(el.getAttribute('aria-label')) || clean(labelled) ||
    clean(el.labels && el.labels[0] && el.labels[0].innerText) ||
    (isField ? '' : clean(el.innerText)) ||
    clean(el.getAttribute('placeholder')) || clean(el.getAttribute('title')) ||
    clean(el.querySelector && el.querySelector('img[alt]') && el.querySelector('img[alt]').alt) ||
    (tag === 'input' && ['button', 'submit', 'reset'].includes(el.type) ? clean(el.value) : '') ||
    clean(el.getAttribute('name')) || clean(el.id);
};

// 開いたメニューやダイアログは文書の末尾に足されることが多く、文書の順に並べると上限で切れる。
// そこで手前の層ごとに中の要素を先に出す。
const groups = frontLayers().map(layer => ({ layer, items: [] }));
const rest = { layer: null, items: [] };
for (const el of document.querySelectorAll(selector)) {
  if (!visible(el)) continue;
  if (el.tagName.toLowerCase() === 'input' && el.type === 'hidden') continue;
  const group = groups.find(g => g.layer.contains(el)) || rest;
  group.items.push(el);
}

// 番号は通しなので、控えは番号の位置に置く（子フレームの控えは手前が空いた並びになる）。
const refs = [];
const lines = [];
let count = 0;
let skipped = 0;
// 名前のない同じ役割の要素が続く所（表のセルなど）は、番号の範囲と数の一行にまとめる。
let run = null;
// 名前のない要素が、一覧に出した要素の中にあれば（メニューの項目の中の飾りのボタンなど）、その行の後ろに番号だけ添える。
const listed = new Map();
const flush = () => {
  if (!run) return;
  lines.push(run.from === run.to ? run.line
    : '[' + run.from + '-' + run.to + '] ' + run.role + ' ""（名前なしが ' + (run.to - run.from + 1) + ' 個）');
  run = null;
};
for (const group of groups.concat([rest])) {
  if (!group.items.length) continue;
  if (group.layer) {
    flush();
    if (count < limit) lines.push('（手前の層: ' + layerLabel(group.layer) + '）');
  } else if (groups.some(g => g.items.length)) {
    flush();
    if (count < limit) lines.push('（ここからページ）');
  }
  for (const el of group.items) {
    const tag = el.tagName.toLowerCase();
    if (/^h[1-3]$/.test(tag)) {
      const heading = clean(el.innerText);
      if (heading && count < limit) { flush(); lines.push('#'.repeat(Number(tag[1])) + ' ' + clip(heading, 100)); }
      continue;
    }
    if (count >= limit) { skipped++; continue; }

    const number = start + count;
    refs[number - 1] = el;
    count++;
    const role = roleOf(el);
    const name = clip(nameOf(el), 80);
    let line = '[' + number + '] ' + role + ' "' + name + '"';
    // 名前を aria-label などから取り、見えている字と違うときは字も出す。見えている字で探しても見つかるように。
    const shown = /^(input|textarea|select)$/.test(tag) ? '' : clip(clean(el.innerText), 60);
    if (shown && shown !== name && !name.includes(shown)) line += '（字: ' + shown + '）';
    if (tag === 'a') line += ' -> ' + clip(el.href, 120);
    if (tag === 'input' || tag === 'textarea') {
      if (el.type === 'checkbox' || el.type === 'radio') line += el.checked ? ' (checked)' : ' (unchecked)';
      else if (el.type === 'password') line += el.value ? ' value="***"' : '';
      else if (!['button', 'submit', 'reset', 'image'].includes(el.type) && el.value) {
        line += ' value="' + clip(clean(el.value), 60) + '"';
      }
    }
    if (tag === 'select') {
      const chosen = el.selectedOptions[0];
      line += ' value="' + clip(clean(chosen ? chosen.text : ''), 60) + '"';
      line += ' options=[' + Array.from(el.options).slice(0, 20).map(o => clean(o.text)).join(' | ') + ']';
    }
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') line += ' (disabled)';
    const plain = line === '[' + number + '] ' + role + ' ""';
    if (plain) {
      let owner;
      for (let a = el.parentElement; a && !owner; a = a.parentElement) owner = listed.get(a);
      if (owner) {
        owner.inner.push(role + ' [' + number + ']');
        lines[owner.index] = owner.line + '（中に名前なし: ' + owner.inner.join(', ') + '）';
        continue;
      }
    }
    if (plain && run && run.role === role) { run.to = number; continue; }
    flush();
    if (plain) run = { from: number, to: number, role, line };
    else { listed.set(el, { index: lines.length, line, inner: [] }); lines.push(line); }
  }
}
flush();
S.refs = refs;
if (window === window.top) S.frameRefs = [];
const frames = childFrames().map(f => {
  let label = f.localName;
  if (f.id) label += '#' + f.id;
  const name = clean(f.getAttribute('title') || f.getAttribute('aria-label') || f.getAttribute('name'));
  if (name) label += ' "' + clip(name, 60) + '"';
  return label;
});
return { lines, count, skipped, frames };`;

export const act = state + childFrames + layers + route + routeFocus + String.raw`const fail = message => JSON.stringify({ error: message });
let el;
if (ref > 0) {
  el = (S.refs || [])[ref - 1];
  if (!el || !el.isConnected) return fail('番号 ' + ref + ' の要素が見つからない。snapshot を取り直すこと。');
} else {
  el = document.activeElement || document.body;
}
const fire = (type, init) => el.dispatchEvent(new Event(type, Object.assign({ bubbles: true }, init)));

if (action === 'click') {
  el.scrollIntoView({ block: 'center', inline: 'center' });
  if (el.focus) el.focus();
  // 本物の操作しか受けないページでは何も起きないので、変わったかを見張って \`clickEffect\` で答える。
  // チェックボックスは押しても DOM の属性が変わらないので、checked も見る。
  const watch = { changed: false, focus: document.activeElement, url: location.href, layers: new Set(frontLayers()),
                  checked: el.checked };
  watch.observer = new MutationObserver(() => { watch.changed = true; watch.observer.disconnect(); });
  watch.observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  watch.element = el;
  S.clickWatch = watch;
  el.click();
  return '{}';
}

if (action === 'dblclick') {
  el.scrollIntoView({ block: 'center', inline: 'center' });
  if (el.focus) el.focus();
  // 押して離すのを二度送り、続けて dblclick を送る。本物の操作と同じ順にしないと、
  // mousedown や click の detail を見て二度目を数えるページで効かない。
  const box = el.getBoundingClientRect();
  const at = { bubbles: true, cancelable: true, composed: true, view: window, button: 0,
               clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
  for (const detail of [1, 2]) {
    el.dispatchEvent(new MouseEvent('mousedown', Object.assign({ detail, buttons: 1 }, at)));
    el.dispatchEvent(new MouseEvent('mouseup', Object.assign({ detail }, at)));
    el.dispatchEvent(new MouseEvent('click', Object.assign({ detail }, at)));
  }
  el.dispatchEvent(new MouseEvent('dblclick', Object.assign({ detail: 2 }, at)));
  return '{}';
}

if (action === 'fill') {
  const editable = e => /^(input|textarea|select)$/i.test(e.localName) || e.isContentEditable;
  if (!editable(el)) {
    // 番号が入力欄を包む箱（エディタの外枠など）を指していれば、中の入力欄が一つだけのときそれに入れる。
    const inner = Array.from(el.querySelectorAll('input:not([type=hidden]),textarea,select,[contenteditable]'))
      .filter(e => editable(e) && e.getClientRects().length);
    if (inner.length === 1) el = inner[0];
  }
  el.scrollIntoView({ block: 'center', inline: 'center' });
  if (el.focus) el.focus();
  const tag = el.tagName.toLowerCase();
  if (tag === 'select') {
    const option = Array.from(el.options).find(o => o.value === text || o.text.trim() === text.trim());
    if (!option) return fail('選択肢 "' + text + '" がない。');
    el.value = option.value;
  } else if (tag === 'input' || tag === 'textarea') {
    // Reactなどが値の代入を横取りしているので、元の設定関数を直接呼ぶ。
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
    if (document.execCommand('insertText', false, text)) return '{}';
    el.textContent = text;
  } else {
    return fail('番号 ' + ref + ' は入力できる要素ではない。');
  }
  fire('input');
  fire('change');
  return '{}';
}

if (action === 'press') {
  const init = { key: text, code: text, bubbles: true, cancelable: true };
  const proceed = el.dispatchEvent(new KeyboardEvent('keydown', init));
  el.dispatchEvent(new KeyboardEvent('keyup', init));
  // 合成したキーイベントでは既定の動作が起きないので、Enterでの送信だけ補う。
  if (proceed && text === 'Enter' && el.form) {
    el.form.requestSubmit();
  }
  return '{}';
}
return fail('未知の操作: ' + action);`;

export const clickEffect = layers + state + String.raw`const watch = S.clickWatch;
S.clickWatch = null;
if (!watch) return { changed: true, layers: [] };
watch.observer.disconnect();
return {
  changed: watch.changed || document.activeElement !== watch.focus || location.href !== watch.url ||
    watch.element.checked !== watch.checked,
  layers: frontLayers().filter(layer => !watch.layers.has(layer)).map(layerLabel)
};`;

export const locate = state + childFrames + route + String.raw`const fail = message => JSON.stringify({ error: message });
const describe = el => {
  if (!el) return '(なにもない)';
  let text = el.localName;
  if (el.id) text += '#' + el.id;
  const words = (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
  if (words) text += ' "' + (words.length > 40 ? words.slice(0, 39) + '…' : words) + '"';
  return text;
};
let px = x, py = y, el = null;
if (ref > 0) {
  el = (S.refs || [])[ref - 1];
  if (!el || !el.isConnected) return fail('番号 ' + ref + ' の要素が見つからない。snapshot を取り直すこと。');
  let r = el.getBoundingClientRect();
  const inside = r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
  if (!inside) {
    // ページの CSS が smooth にしていても、測る前に動き終えるよう instant にする。
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    r = el.getBoundingClientRect();
  }
  if (!r.width || !r.height) return fail('番号 ' + ref + ' の要素は大きさがなく、押せない。');
  px = r.left + r.width / 2;
  py = r.top + r.height / 2;
}
if (px < 0 || py < 0 || px >= innerWidth || py >= innerHeight) {
  return fail('位置 ' + Math.round(px) + ',' + Math.round(py) + ' は表示している範囲（' + innerWidth + 'x' + innerHeight + '）の外。');
}
const hit = document.elementFromPoint(px, py);
let target = describe(hit);
// 番号の要素がほかの要素に覆われていれば、事象は手前の要素が受ける。
if (el && hit && hit !== el && !el.contains(hit)) target = describe(el) + '（手前の ' + describe(hit) + ' が受ける）';
return JSON.stringify({ x: px, y: py, target });`;

export const hide = String.raw`let found;
try { found = document.querySelectorAll(selector); }
catch { return JSON.stringify({ error: 'CSSセレクタとして読めない: ' + selector }); }
if (!found.length) return JSON.stringify({ error: '合う要素がない: ' + selector });
for (const el of found) el.style.setProperty('display', 'none', 'important');
return JSON.stringify({ count: found.length });`;

export const requests = childFrames + allFrames + String.raw`const strip = u => String(u).split('#')[0];
const entries = performance.getEntriesByType('navigation').concat(performance.getEntriesByType('resource')).map(e => ({
  type: e.entryType === 'navigation' ? 'navigation' : (e.initiatorType || 'other'),
  url: e.name, start: e.startTime, duration: e.duration,
  transfer: e.transferSize || 0, encoded: e.encodedBodySize || 0, decoded: e.decodedBodySize || 0,
  protocol: e.nextHopProtocol || ''
}));
const seen = new Set(entries.map(e => strip(e.url)));
const missing = [];
const listed = new Set();
const note = (type, url, hint) => {
  const key = type + ' ' + strip(url);
  if (seen.has(strip(url)) || listed.has(key)) return;
  listed.add(key);
  missing.push({ type, url, hint });
};
const web = u => /^https?:/i.test(u);
// file: の資源は WebKit が記録しないので、状態で失敗が分かる要素だけ file: も見る。
const fetched = u => /^(https?|file):/i.test(u);
for (const el of document.querySelectorAll('script[src]')) {
  const type = (el.getAttribute('type') || '').trim().toLowerCase();
  if (el.noModule || (type && type !== 'module' && !/javascript|ecmascript/.test(type))) continue;
  if (web(el.src)) note('script', el.src, '');
}
for (const el of document.querySelectorAll('img')) {
  const url = el.currentSrc || el.src;
  // 読み込み中や、遅延読み込みでまだ頼んでいないものは complete が false。
  if (fetched(url) && el.complete && !el.naturalWidth) note('img', url, '画像が出ていない');
}
for (const el of document.querySelectorAll('link[href]')) {
  if (!/(^|\s)stylesheet(\s|$)/i.test(el.rel) || el.disabled) continue;
  if (fetched(el.href) && !el.sheet) note('link', el.href, 'スタイルが当たっていない');
}
for (const f of document.querySelectorAll('iframe[src], frame[src]')) {
  if (!fetched(f.src)) continue;
  // 止められたフレームは about:blank のまま残る。つながらなかったものはエラーのページになり、中を覗けない。
  // 親の記録にはフレームの行がキャッシュから読んだとき出ないことがあるので、記録では決めない。
  let href;
  try { href = f.contentWindow && f.contentWindow.location.href; } catch { continue; }
  if (href === 'about:blank') {
    const key = f.localName + ' ' + strip(f.src);
    if (!listed.has(key)) { listed.add(key); missing.push({ type: f.localName, url: f.src, hint: '中身が空のまま（about:blank）' }); }
  }
}
const visible = childFrames();
const frames = allFrames().map(f => {
  let label = f.localName;
  if (f.id) label += '#' + f.id;
  const name = (f.getAttribute('title') || f.getAttribute('aria-label') || f.getAttribute('name') || '').replace(/\s+/g, ' ').trim();
  if (name) label += ' "' + (name.length > 60 ? name.slice(0, 59) + '…' : name) + '"';
  return { visible: visible.indexOf(f), label };
});
return {
  origin: performance.timeOrigin, url: location.href, entries,
  resources: performance.getEntriesByType('resource').length, missing, frames
};`;

export const text = String.raw`const body = document.body ? document.body.innerText : '';
return body.length > limit ? body.slice(0, limit) + '\n… （以下省略。全' + body.length + '文字）' : body;`;

export const waitCondition = String.raw`const result = {};
if (text !== null) result.text = document.body ? document.body.innerText.includes(text) : false;
if (selector !== null) {
  result.selector = Array.from(document.querySelectorAll(selector)).filter(el =>
    el.getClientRects().length > 0 && el.checkVisibility({ visibilityProperty: true })).length;
}
return result;`;

/** 子フレームの番号の範囲と道筋を主フレームに控える。act と locate が引く。 */
export const setFrameRefs = state + 'S.frameRefs = ranges;';

/** スクロール。引数: where（down up top bottom pagedown pageup）, amount（画素。0 なら画面の 8 割）。 */
export const scroll = `const h = innerHeight;
const by = amount || Math.round(h * 0.8);
if (where === 'down') scrollBy(0, by);
else if (where === 'up') scrollBy(0, -by);
else if (where === 'pagedown') scrollBy(0, h);
else if (where === 'pageup') scrollBy(0, -h);
else if (where === 'top') scrollTo(0, 0);
else if (where === 'bottom') scrollTo(0, document.documentElement.scrollHeight);
const el = document.scrollingElement || document.documentElement;
return Math.round(el.scrollTop) + ' / ' + Math.round(el.scrollHeight - h);`;
