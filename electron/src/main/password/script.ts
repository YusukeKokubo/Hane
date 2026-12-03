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
