// ページの入力欄に値を入れるスクリプト。isolated world で走らせ、ページの main world には何も残さない。
// 値は自分の world から入れるので、React などがページの側で値の書き込みを見張っていても素通りし、
// 続けて出す input で変化に気づいてもらえる。
import { oneTimeCodeKey, passwordKey, usernameKey } from './logins.ts';

/** ページのスクリプトから触られない実行環境の ID（0 は main world、999 は Electron の contextIsolation が使う）。 */
export const fillWorldId = 1001;

/** ページの location.host と同じ形（ポートがあれば付ける）。 */
export function pageHost(url: string): string | undefined {
  try {
    const u = new URL(url);
    return u.host === '' ? undefined : u.host;
  } catch {
    return undefined;
  }
}

export interface FillValues {
  host: string;
  username: string;
  password: string;
  oneTimeCode: string;
}

/**
 * 欄の選び方:
 * - パスワード欄は、フォーカスのあるものか、見えている最初のもの。
 * - ユーザー名は、フォーカスのある文字の欄（パスワード欄と同じフォームのとき）か、パスワード欄の手前にある最後の文字の欄。
 *   パスワード欄がない（ユーザー名だけ先に聞く）ページでは、名前やメールの欄らしいもの。
 * - パスワード欄がなく、ワンタイムコードの欄があれば、コードだけ入れる。
 * 入れた項目の名前の配列を返す。待っているあいだに別のホストへ移っていたら何も入れない。
 */
export function fillScript(values: FillValues): string {
  return `(() => {
  const v = ${JSON.stringify(values)};
  if (location.host !== v.host) return [];
  const shown = el => !el.disabled && !el.readOnly && el.getClientRects().length > 0
    && getComputedStyle(el).visibility !== "hidden";
  const put = (el, value) => {
    el.focus();
    el.value = value;
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertReplacementText", data: value }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const inputs = Array.from(document.querySelectorAll("input")).filter(shown);
  const hint = el => [el.name, el.id, el.autocomplete, el.placeholder, el.getAttribute("aria-label")]
    .join(" ").toLowerCase();
  const isCode = el => el.autocomplete === "one-time-code"
    || (["text", "tel", "number"].includes(el.type)
      && /otp|totp|2fa|mfa|one.?time|verification|auth.?code|security.?code/.test(hint(el)));
  const isName = el => ["text", "email", "tel"].includes(el.type) && !isCode(el);
  const active = inputs.includes(document.activeElement) ? document.activeElement : null;

  const password = active?.type === "password" ? active : inputs.find(el => el.type === "password");
  let name = null;
  let code = null;
  if (password) {
    if (active && isName(active) && active.form === password.form) {
      name = active;
    } else {
      const scope = password.form ? inputs.filter(el => el.form === password.form) : inputs;
      name = scope.filter(el => isName(el)
        && (el.compareDocumentPosition(password) & Node.DOCUMENT_POSITION_FOLLOWING)).at(-1) ?? null;
    }
  } else {
    code = active && isCode(active) ? active : inputs.find(isCode) ?? null;
    if (!code || !v.oneTimeCode) {
      code = null;
      name = active && isName(active) ? active
        : inputs.find(el => isName(el) && (el.type === "email" || /user|login|mail|account/.test(hint(el)))) ?? null;
    }
  }

  const filled = [];
  if (name && v.username) { put(name, v.username); filled.push(${JSON.stringify(usernameKey)}); }
  if (password && v.password) { put(password, v.password); filled.push(${JSON.stringify(passwordKey)}); }
  if (code && v.oneTimeCode) { put(code, v.oneTimeCode); filled.push(${JSON.stringify(oneTimeCodeKey)}); }
  return filled;
})()`;
}

/** 教わった場所に入れる一組。 */
export interface PlacePair {
  selector: string;
  value: string;
  field: string;
}

/**
 * 教わった場所に入れる。見つかって、項目に合う欄（`fits` と同じ決まり）だけに、ページの上から順に入れる（フォーカスが最後の欄に残る）。
 * 入れた項目の名前の配列を返す。
 */
export function placeScript(host: string, pairs: PlacePair[]): string {
  return `(() => {
  const host = ${JSON.stringify(host)};
  const pairs = ${JSON.stringify(pairs)};
  if (location.host !== host) return [];
  const shown = el => !el.disabled && !el.readOnly && el.getClientRects().length > 0
    && getComputedStyle(el).visibility !== "hidden";
  const put = (el, value) => {
    el.focus();
    el.value = value;
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertReplacementText", data: value }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const find = selector => { try { return document.querySelector(selector); } catch { return null; } };
  const fits = (field, el) => field === ${JSON.stringify(usernameKey)} ? el.type !== "password"
    : field === ${JSON.stringify(passwordKey)} ? el.type === "password" : true;
  const found = pairs.map(pair => ({ ...pair, el: find(pair.selector) }))
    .filter(pair => pair.el && shown(pair.el) && fits(pair.field, pair.el));
  found.sort((a, b) => a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  for (const pair of found) put(pair.el, pair.value);
  return found.map(pair => pair.field);
})()`;
}

/** 欄を選んでもらった答え。x・y はメニューを出す位置（欄の左下。ページの表示範囲の左上から、CSS の画素）。 */
export interface PickedField {
  selector: string;
  x: number;
  y: number;
  password: boolean;
}

export function parsePicked(value: unknown): PickedField | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const v = value as Record<string, unknown>;
  if (typeof v.selector !== 'string' || typeof v.x !== 'number' || typeof v.y !== 'number') return undefined;
  return { selector: v.selector, x: v.x, y: v.y, password: v.password === true };
}

export const stopPickingScript = 'globalThis.haneStopPicking?.()';

/**
 * 入力欄を一つクリックしてもらい、その欄のセレクタと位置（`PickedField`）を返す。
 * Esc か `haneStopPicking()` で null を返す。選んでいるあいだのクリックはページへ渡さない。
 *
 * 印は、ページの CSS に左右されないよう閉じたシャドウルートの中に置く。教わった欄には、入れる項目の名前を添える。
 * セレクタは、ページが作り直されても当たりやすいよう、`name` などの属性で一つに絞れればそれを使う。
 */
export function pickScript(host: string, title: string, assigned: { selector: string; label: string }[]): string {
  return `(async () => {
  const host = ${JSON.stringify(host)};
  const title = ${JSON.stringify(title)};
  const assigned = ${JSON.stringify(assigned)};
  if (location.host !== host) return null;
  globalThis.haneStopPicking?.();
  return await new Promise(resolve => {
    const isField = el => el instanceof HTMLInputElement
      && !["hidden", "submit", "button", "checkbox", "radio", "image", "reset", "file", "range", "color"].includes(el.type);
    const style = (el, props) => { for (const [k, v] of Object.entries(props)) el.style.setProperty(k, v, "important"); };
    const overlay = document.createElement("div");
    style(overlay, { position: "fixed", inset: "0", "z-index": "2147483647", "pointer-events": "none" });
    const root = overlay.attachShadow({ mode: "closed" });
    const banner = document.createElement("div");
    banner.textContent = "入れる欄をクリック — " + title + "（Esc で終わる）";
    style(banner, { position: "fixed", left: "50%", bottom: "16px", transform: "translateX(-50%)",
      padding: "6px 12px", "border-radius": "8px", background: "rgba(0,0,0,0.8)", color: "white",
      font: "13px -apple-system, sans-serif" });
    const hover = document.createElement("div");
    style(hover, { position: "fixed", border: "2px solid #0a84ff", "border-radius": "4px", display: "none" });
    const tags = document.createElement("div");
    root.append(tags, hover, banner);
    document.documentElement.append(overlay);

    let current = null;
    const box = (el, target, color) => {
      const r = el.getBoundingClientRect();
      style(target, { left: (r.left - 2) + "px", top: (r.top - 2) + "px", width: r.width + "px", height: r.height + "px",
        "border-color": color });
    };
    const render = () => {
      tags.replaceChildren();
      for (const { selector, label } of assigned) {
        let el = null;
        try { el = document.querySelector(selector); } catch {}
        if (!el) continue;
        const mark = document.createElement("div");
        style(mark, { position: "fixed", border: "2px solid #30d158", "border-radius": "4px" });
        box(el, mark, "#30d158");
        const name = document.createElement("div");
        name.textContent = label;
        style(name, { position: "absolute", right: "0", top: "-20px", padding: "1px 6px", "border-radius": "4px",
          background: "#30d158", color: "black", font: "11px -apple-system, sans-serif", "white-space": "nowrap" });
        mark.append(name);
        tags.append(mark);
      }
      if (current) { box(current, hover, "#0a84ff"); style(hover, { display: "block" }); }
      else style(hover, { display: "none" });
    };
    const unique = selector => { try { return document.querySelectorAll(selector).length === 1; } catch { return false; } };
    const selectorFor = el => {
      const tag = el.localName;
      for (const name of ["name", "autocomplete", "id", "type", "aria-label", "placeholder"]) {
        const value = el.getAttribute(name);
        if (!value) continue;
        const selector = name === "id" ? "#" + CSS.escape(value) : tag + "[" + name + "=\\"" + CSS.escape(value) + "\\"]";
        if (unique(selector)) return selector;
      }
      const parts = [];
      for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
        if (node.id && unique("#" + CSS.escape(node.id))) { parts.unshift("#" + CSS.escape(node.id)); break; }
        let part = CSS.escape(node.localName);
        const parentEl = node.parentElement;
        if (parentEl) {
          const sameTag = Array.from(parentEl.children).filter(child => child.localName === node.localName);
          if (sameTag.length > 1) part += ":nth-of-type(" + (sameTag.indexOf(node) + 1) + ")";
        }
        parts.unshift(part);
        if (unique(parts.join(" > "))) break;
      }
      return parts.join(" > ");
    };

    const swallow = event => {
      if (!isField(event.target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const onMove = event => {
      const next = isField(event.target) ? event.target : null;
      if (next !== current) { current = next; render(); }
    };
    const onClick = event => {
      if (!isField(event.target)) return;
      swallow(event);
      const r = event.target.getBoundingClientRect();
      finish({ selector: selectorFor(event.target), x: r.left, y: r.bottom, password: event.target.type === "password" });
    };
    const onKey = event => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      finish(null);
    };
    const listeners = [["mousemove", onMove], ["mousedown", swallow], ["mouseup", swallow], ["click", onClick],
      ["keydown", onKey], ["scroll", render]];
    for (const [type, listener] of listeners) addEventListener(type, listener, true);
    const finish = value => {
      for (const [type, listener] of listeners) removeEventListener(type, listener, true);
      overlay.remove();
      if (globalThis.haneStopPicking === stop) delete globalThis.haneStopPicking;
      resolve(value);
    };
    const stop = () => finish(null);
    globalThis.haneStopPicking = stop;
    render();
  });
})()`;
}
