// ページの中で文字のキーだけでスクロールやリンクの選択をする（Vimium と同じ考え方）。
//
// 入力欄に打っているかを正しく知っているのはページだけなので、キーはここ（セッションの preload、isolated world）で拾う。
// スクロールとリンクの印はページの中で済ませ、タブの移動や戻る・進むなど本体にしかできないものだけ ipcRenderer で頼む。
// 合成されたキー（isTrusted でないもの）は無視する。ページが勝手にタブを閉じたり開いたりできないようにするため。
// 頼みの形は src/main/keynav/index.ts と揃える。
import { ipcRenderer } from 'electron';
import { keyNavChannel, type KeyNavRequest } from '../main/keynav/protocol.ts';

// iframe の中では動かさない。入力欄の判断も、頼みの出どころの確かめも、トップのページだけで足りる。
if (process.isMainFrame) main();

function main(): void {
  const send = (request: KeyNavRequest) => ipcRenderer.send(keyNavChannel.request, request);

  // 本体が使ってよいと答えるまでは何もしない。答えはすぐ返る。
  let enabled = false;
  void ipcRenderer.invoke(keyNavChannel.hello).then(
    (answer: unknown) => setEnabled(answer === true),
    () => {},
  );
  ipcRenderer.on(keyNavChannel.enabled, (_e, value: unknown) => setEnabled(value === true));

  function setEnabled(value: boolean): void {
    enabled = value;
    if (!enabled) {
      stopHints();
      pending = '';
    }
  }

  // MARK: 入力欄かどうか

  const notText = new Set(['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file', 'image', 'hidden']);
  const isEditable = (target: unknown): boolean => {
    const el = target as HTMLElement | null;
    if (!el || el.nodeType !== 1) return false;
    if (el.isContentEditable) return true;
    const tag = el.localName;
    if (tag === 'textarea' || tag === 'select') return true;
    return tag === 'input' && !notText.has((el as HTMLInputElement).type);
  };
  // 部品の中に閉じこめた DOM（シャドウ DOM）の中の入力欄までたどる。
  const deepActive = (): Element | null => {
    let el = document.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    return el;
  };
  const parentOf = (el: Element): Element | null => el.parentElement ?? (el.parentNode as ShadowRoot | null)?.host ?? null;

  // MARK: スクロール

  // 最後に押した所の近くからスクロールできる箱を探す。ページ全体でなく中の箱がスクロールするサイトが多いため。
  let lastClicked: Element | null = null;
  addEventListener(
    'mousedown',
    (event) => {
      if (event.isTrusted) lastClicked = event.composedPath()[0] as Element;
    },
    true,
  );

  const root = () => document.scrollingElement ?? document.documentElement;
  const canScroll = (el: Element, vertical: boolean): boolean => {
    const room = vertical ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth;
    if (room <= 1) return false;
    const overflow = (e: Element) => (vertical ? getComputedStyle(e).overflowY : getComputedStyle(e).overflowX);
    if (el === root()) {
      // 全体のスクロールを止めているページ（ダイアログを出している間など）は動かさない。
      const blocked = (e: Element | null) => e && /hidden|clip/.test(overflow(e));
      return !blocked(document.documentElement) && !blocked(document.body);
    }
    return /auto|scroll|overlay/.test(overflow(el));
  };
  const scroller = (vertical: boolean): Element => {
    const starts: Element[] = [];
    if (lastClicked?.isConnected) starts.push(lastClicked);
    const center = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    if (center) starts.push(center);
    for (const start of starts) {
      for (let el: Element | null = start; el && el.nodeType === 1; el = parentOf(el)) {
        if (canScroll(el, vertical)) return el;
      }
    }
    return root();
  };
  const viewHeight = (el: Element) => (el === root() ? innerHeight : el.clientHeight);

  // 動きは自分でフレームごとに刻む。押せば一歩ぶんを滑らかに進め、押しっぱなしの間は一定の速さで流し、離せば止める。
  // OS のキーの繰り返しに合わせて一歩ずつ動かすと、繰り返しの間隔ごとに飛んでカクつく。
  // ブラウザの smooth に任せると、続けて頼んだとき前の動きを打ち消して進まなくなる。
  // フレームを回すのは動いている間だけ。窓が隠れているとフレームの合図が止まるので、来なければタイマーで代わりに進める。
  const step = 70;
  const easing = 60; // 残りの道のりを詰める速さ（ミリ秒）。小さいほどきびきび止まる。
  const holdSpeed = 1.0; // 押しっぱなしの間の速さ（ピクセル/ミリ秒）。
  const holdDelay = 90; // 押してから流し始めるまで。軽く叩いたときは一歩だけ進めるため。
  const holdRamp = 150; // 流す速さまで上げきる時間。一歩の動きから途切れずにつなぐため。
  interface Hold {
    code: string;
    x: number;
    y: number;
    start: number;
  }
  const glide = {
    el: null as Element | null,
    x: 0,
    y: 0,
    carryX: 0,
    carryY: 0,
    hold: null as Hold | null,
    last: 0,
    frame: 0,
    timer: 0 as unknown as ReturnType<typeof setTimeout> | 0,
  };

  const unschedule = () => {
    cancelAnimationFrame(glide.frame);
    clearTimeout(glide.timer || undefined);
    glide.frame = 0;
    glide.timer = 0;
  };
  const schedule = () => {
    glide.frame = requestAnimationFrame(tick);
    glide.timer = setTimeout(() => tick(performance.now()), 50);
  };
  const stopGlide = () => {
    unschedule();
    Object.assign(glide, { el: null, x: 0, y: 0, carryX: 0, carryY: 0, hold: null });
  };
  function tick(now: number): void {
    unschedule();
    const el = glide.el;
    if (!el || !el.isConnected) return stopGlide();
    const dt = Math.max(0, Math.min(now - glide.last, 50));
    glide.last = now;
    const f = 1 - Math.exp(-dt / easing);
    const take = (rest: number) => (Math.abs(rest) < 1 ? rest : rest * f);
    const mx = take(glide.x);
    const my = take(glide.y);
    glide.x -= mx;
    glide.y -= my;
    let vx = 0;
    let vy = 0;
    const hold = glide.hold;
    if (hold && now > hold.start) {
      const speed = holdSpeed * Math.min(1, (now - hold.start) / holdRamp) * dt;
      vx = hold.x * speed;
      vy = hold.y * speed;
    }
    // 1ピクセルに満たない分は持ち越す。小刻みに頼むと端数が丸められて消えるため。動きの終わりには丸めて片付ける。
    glide.carryX += mx + vx;
    glide.carryY += my + vy;
    const settle = (rest: number, carry: number, held: number | undefined) => (rest === 0 && !held ? Math.round(carry) : Math.trunc(carry));
    const ix = settle(glide.x, glide.carryX, hold?.x);
    const iy = settle(glide.y, glide.carryY, hold?.y);
    glide.carryX -= ix;
    glide.carryY -= iy;
    if (ix || iy) {
      const bx = el.scrollLeft;
      const by = el.scrollTop;
      // 'instant' を明示する。ページの CSS が smooth にしていると、刻んだ動きがさらに遅れて重なるため。
      el.scrollBy({ left: ix, top: iy, behavior: 'instant' });
      // 端に着いたらその向きの動きをやめる。押しっぱなしのまま空回りさせないため。
      if (ix && el.scrollLeft === bx) {
        glide.x = glide.carryX = 0;
        if (hold?.x) glide.hold = null;
      }
      if (iy && el.scrollTop === by) {
        glide.y = glide.carryY = 0;
        if (hold?.y) glide.hold = null;
      }
    }
    if (glide.x || glide.y || glide.hold) schedule();
    else stopGlide();
  }
  const glideBy = (el: Element, dx: number, dy: number) => {
    if (glide.el !== el) {
      stopGlide();
      glide.el = el;
    }
    glide.x += dx;
    glide.y += dy;
    if (!glide.timer) {
      glide.last = performance.now();
      schedule();
    }
  };
  const releaseHold = (code?: string) => {
    if (glide.hold && (code === undefined || glide.hold.code === code)) glide.hold = null;
  };
  // キーを離した知らせを取りこぼしても流れ続けないよう、窓から外れたら止める。
  addEventListener('blur', () => releaseHold());
  document.addEventListener('visibilitychange', () => releaseHold());

  const scrollBy = (dx: number, dy: number, event: KeyboardEvent) => {
    // 押しっぱなしの繰り返しは流れのほうが受け持つ。
    if (event.repeat) return;
    glideBy(scroller(dy !== 0), dx, dy);
    glide.hold = { code: event.code, x: Math.sign(dx), y: Math.sign(dy), start: performance.now() + holdDelay };
  };
  const scrollPage = (fraction: number) => {
    const el = scroller(true);
    glideBy(el, 0, viewHeight(el) * fraction);
  };
  // 端までの一息の動きはブラウザに任せる。長い道のりを刻むと、窓が隠れてタイマーが間引かれたとき着くのが遅れるため。
  const scrollToEdge = (bottom: boolean) => {
    const el = scroller(true);
    stopGlide();
    el.scrollTo({ top: bottom ? el.scrollHeight : 0, behavior: 'smooth' });
  };

  // MARK: リンクの印

  const clickable =
    'a[href],button,input,textarea,select,summary,label[for],[role=button],[role=link],[role=tab],' +
    '[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=checkbox],[role=radio],' +
    '[role=switch],[role=treeitem],[role=combobox],[contenteditable=""],[contenteditable=true],[onclick],' +
    '[tabindex]:not([tabindex="-1"])';
  const alphabet = 'sadfjklewcmpgh';

  const visibleRect = (el: Element): DOMRect | null => {
    for (const r of el.getClientRects()) {
      if (r.width < 3 || r.height < 3) continue;
      if (r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) continue;
      return r;
    }
    return null;
  };
  // ほかの要素に覆われていないか。押したときに実際に届く要素かを、真ん中と左上寄りの点で確かめる。
  const reachable = (el: Element, r: DOMRect): boolean => {
    const points: [number, number][] = [
      [r.left + r.width / 2, r.top + r.height / 2],
      [r.left + Math.min(4, r.width / 2), r.top + Math.min(4, r.height / 2)],
    ];
    for (const [x, y] of points) {
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
      let hit = document.elementFromPoint(x, y);
      while (hit?.shadowRoot) {
        const inner = hit.shadowRoot.elementFromPoint(x, y);
        if (!inner || inner === hit) break;
        hit = inner;
      }
      for (let e: Element | null = hit; e; e = parentOf(e)) if (e === el) return true;
    }
    return false;
  };
  const collect = (scope: Document | ShadowRoot, out: Element[]): Element[] => {
    for (const el of scope.querySelectorAll(clickable)) out.push(el);
    for (const el of scope.querySelectorAll('*')) if (el.shadowRoot) collect(el.shadowRoot, out);
    return out;
  };
  const labelsFor = (count: number): string[] => {
    let length = 1;
    while (alphabet.length ** length < count) length++;
    return Array.from({ length: count }, (_, i) => {
      let label = '';
      for (let k = 0, n = i; k < length; k++, n = Math.floor(n / alphabet.length)) label = alphabet[n % alphabet.length]! + label;
      return label;
    });
  };

  // ページの CSS に崩されないよう、閉じたシャドウルートの中に、文字列の HTML を使わずに組み立てる。
  const style = (el: HTMLElement, props: Record<string, string>) => {
    for (const [k, v] of Object.entries(props)) el.style.setProperty(k, v, 'important');
  };
  interface HintItem {
    el: Element;
    label: string;
    tag: HTMLElement;
    typed: HTMLElement;
    rest: HTMLElement;
  }
  let hints: { host: HTMLElement; items: HintItem[]; typed: string; newTab: boolean } | null = null;

  const startHints = (newTab: boolean) => {
    const picked: { el: Element; r: DOMRect }[] = [];
    const seen = new Set<Element>();
    for (const el of collect(document, [])) {
      if (seen.has(el)) continue;
      // リンクやボタンの中の部品には付けない。押せば同じ所へ行くため。
      const outer = el.parentElement?.closest('a[href],button');
      if (outer && seen.has(outer)) continue;
      const r = visibleRect(el);
      if (!r || !reachable(el, r)) continue;
      seen.add(el);
      picked.push({ el, r });
    }
    if (!picked.length) return;
    const host = document.createElement('hane-key-hints');
    style(host, { all: 'initial', position: 'fixed', top: '0', left: '0', width: '0', height: '0', 'z-index': '2147483647' });
    const shadow = host.attachShadow({ mode: 'closed' });
    const labels = labelsFor(picked.length);
    const items = picked.map(({ el, r }, i): HintItem => {
      const tag = document.createElement('div');
      style(tag, {
        position: 'fixed',
        left: `${Math.max(0, r.left)}px`,
        top: `${Math.max(0, r.top)}px`,
        padding: '0 3px',
        background: '#ffd84d',
        color: '#1f1f1f',
        border: '1px solid #b8860b',
        'border-radius': '3px',
        font: 'bold 11px/15px ui-monospace, monospace',
        'text-transform': 'uppercase',
        'pointer-events': 'none',
        'box-shadow': '0 1px 3px rgba(0,0,0,0.3)',
        'white-space': 'nowrap',
      });
      const typed = document.createElement('span');
      style(typed, { opacity: '0.35' });
      const rest = document.createElement('span');
      rest.textContent = labels[i]!;
      tag.append(typed, rest);
      shadow.append(tag);
      return { el, label: labels[i]!, tag, typed, rest };
    });
    (document.body ?? document.documentElement).append(host);
    hints = { host, items, typed: '', newTab };
    // 印を出している間にページが動いたら、位置がずれるのでやめる。中の箱のスクロールは拾わない
    // （勝手に流れる箱がページにあると、印がすぐ消えてしまうため）。
    addEventListener('scroll', stopHints);
    addEventListener('resize', stopHints, true);
    addEventListener('mousedown', stopHints, true);
  };

  function stopHints(): void {
    if (!hints) return;
    hints.host.remove();
    hints = null;
    removeEventListener('scroll', stopHints);
    removeEventListener('resize', stopHints, true);
    removeEventListener('mousedown', stopHints, true);
  }

  const typeHint = (key: string) => {
    if (!hints) return;
    const typed = hints.typed + key;
    const matching = hints.items.filter((item) => item.label.startsWith(typed));
    if (!matching.length) return;
    hints.typed = typed;
    if (matching.length === 1 && matching[0]!.label === typed) {
      const { el } = matching[0]!;
      const newTab = hints.newTab;
      stopHints();
      activate(el, newTab);
      return;
    }
    for (const item of hints.items) {
      const on = item.label.startsWith(typed);
      style(item.tag, { display: on ? 'block' : 'none' });
      item.typed.textContent = on ? typed : '';
      item.rest.textContent = on ? item.label.slice(typed.length) : item.label;
    }
  };

  const activate = (el: Element, newTab: boolean) => {
    const link = el.closest('a[href]');
    if (newTab && link) {
      send({ command: 'openTab', url: (link as HTMLAnchorElement).href });
      return;
    }
    if (isEditable(el)) {
      (el as HTMLElement).focus();
      return;
    }
    // マウスで押したときと同じ順に事象を送る。押し下げで動くメニューやボタンが多いため。
    if (typeof (el as HTMLElement).focus === 'function') (el as HTMLElement).focus({ preventScroll: true });
    const r = el.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    for (const type of ['pointerover', 'mouseover', 'pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
      const init = { ...at, buttons: type.endsWith('down') ? 1 : 0 };
      el.dispatchEvent(
        type.startsWith('pointer') ? new PointerEvent(type, { ...init, pointerId: 1, pointerType: 'mouse', isPrimary: true }) : new MouseEvent(type, init),
      );
    }
    (el as HTMLElement).click();
  };

  const focusFirstInput = () => {
    for (const el of document.querySelectorAll('input,textarea,[contenteditable=""],[contenteditable=true]')) {
      if (isEditable(el) && !(el as HTMLInputElement).disabled && visibleRect(el)) {
        (el as HTMLElement).focus();
        return;
      }
    }
  };

  // MARK: キー

  const commands: Record<string, (event: KeyboardEvent) => void> = {
    j: (e) => scrollBy(0, step, e),
    k: (e) => scrollBy(0, -step, e),
    h: (e) => scrollBy(-step, 0, e),
    l: (e) => scrollBy(step, 0, e),
    d: () => scrollPage(0.5),
    u: () => scrollPage(-0.5),
    gg: () => scrollToEdge(false),
    G: () => scrollToEdge(true),
    f: () => startHints(false),
    F: () => startHints(true),
    gi: focusFirstInput,
    H: () => send({ command: 'back' }),
    L: () => send({ command: 'forward' }),
    r: () => send({ command: 'reload' }),
    K: () => send({ command: 'nextTab' }),
    gt: () => send({ command: 'nextTab' }),
    J: () => send({ command: 'previousTab' }),
    gT: () => send({ command: 'previousTab' }),
    x: () => send({ command: 'closeTab' }),
    X: () => send({ command: 'reopenClosedTab' }),
    o: () => send({ command: 'focusAddressBar' }),
    yy: () => send({ command: 'copyURL' }),
  };
  const prefixes = new Set(['g', 'y']);
  let pending = '';
  // 受け取ったキーは、離したときもページへ渡さない。押したときだけ横取りすると、離したときだけ届いて誤動作するページがある。
  const swallowed = new Set<string>();

  const consume = (event: KeyboardEvent) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    swallowed.add(event.code);
  };

  addEventListener(
    'keydown',
    (event) => {
      if (!enabled || !event.isTrusted || event.isComposing || event.keyCode === 229) return;
      if (event.metaKey || event.ctrlKey || event.altKey) {
        // ⌘ の付いたキーはメニューへ。印を出していればやめる。
        stopHints();
        pending = '';
        return;
      }
      if (hints) {
        consume(event);
        if (event.key === 'Escape') stopHints();
        else if (event.key === 'Backspace') {
          hints.typed = hints.typed.slice(0, -1);
          typeHint('');
        } else if (event.key.length === 1 && alphabet.includes(event.key.toLowerCase())) typeHint(event.key.toLowerCase());
        return;
      }
      const active = deepActive();
      if (isEditable(event.composedPath()[0]) || isEditable(active)) {
        // 入力欄から抜ける。Esc はページにも渡す（候補の一覧を閉じるなど、ページ自身も使うため）。
        if (event.key === 'Escape' && active && typeof (active as HTMLElement).blur === 'function') (active as HTMLElement).blur();
        return;
      }
      if (event.key.length !== 1) {
        if (event.key === 'Escape') pending = '';
        return;
      }
      for (const sequence of pending ? [pending + event.key, event.key] : [event.key]) {
        const command = commands[sequence];
        if (command) {
          pending = '';
          consume(event);
          command(event);
          return;
        }
        if (prefixes.has(sequence)) {
          pending = sequence;
          consume(event);
          return;
        }
      }
      pending = '';
    },
    true,
  );

  for (const type of ['keypress', 'keyup'] as const) {
    addEventListener(
      type,
      (event) => {
        if (!event.isTrusted) return;
        if (type === 'keyup') releaseHold(event.code);
        if (!swallowed.has(event.code)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (type === 'keyup') swallowed.delete(event.code);
      },
      true,
    );
  }
}
