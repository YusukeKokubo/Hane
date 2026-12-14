// `press` と `type` のキーの名前を、CDP の Input.dispatchKeyEvent が受ける形にする。純粋な部分。
import { ControlError } from './args.ts';

export type Modifier = 'shift' | 'control' | 'alt' | 'meta';

export interface PageKey {
  /** KeyboardEvent.key。 */
  key: string;
  /** KeyboardEvent.code（US 配列の物理キー）。 */
  code: string;
  windowsVirtualKeyCode: number;
  modifiers: Modifier[];
  /** 打って入る字。なければ keydown と keyup だけ（矢印や cmd 付きなど）。 */
  text?: string;
  /** Mac で編集のショートカットを効かせる命令。合成したキーは OS の編集の仕組みを通らないので、名指しで頼む。 */
  commands?: string[];
}

const named: Record<string, { key: string; code: string; vk: number; text?: string }> = {
  return: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  escape: { key: 'Escape', code: 'Escape', vk: 27 },
  esc: { key: 'Escape', code: 'Escape', vk: 27 },
  delete: { key: 'Backspace', code: 'Backspace', vk: 8 },
  backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  forwarddelete: { key: 'Delete', code: 'Delete', vk: 46 },
  tab: { key: 'Tab', code: 'Tab', vk: 9 },
  space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  up: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  down: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  left: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  right: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  home: { key: 'Home', code: 'Home', vk: 36 },
  end: { key: 'End', code: 'End', vk: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', vk: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', vk: 34 },
};

/** 記号のキー（US 配列）。Shift なしの字、物理キー、仮想キーの番号。 */
const symbolKeys: Record<string, { code: string; vk: number }> = {
  '-': { code: 'Minus', vk: 189 }, '=': { code: 'Equal', vk: 187 }, '[': { code: 'BracketLeft', vk: 219 },
  ']': { code: 'BracketRight', vk: 221 }, '\\': { code: 'Backslash', vk: 220 }, ';': { code: 'Semicolon', vk: 186 },
  "'": { code: 'Quote', vk: 222 }, ',': { code: 'Comma', vk: 188 }, '.': { code: 'Period', vk: 190 },
  '/': { code: 'Slash', vk: 191 }, '`': { code: 'Backquote', vk: 192 },
};

/** Shift で打つ記号と、そのキーの Shift なしの字（US 配列）。 */
const shiftedSymbols: Record<string, string> = {
  '!': '1', '@': '2', '#': '3', $: '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0',
  _: '-', '+': '=', '{': '[', '}': ']', '|': '\\', ':': ';', '"': "'", '<': ',', '>': '.', '?': '/', '~': '`',
};

/**
 * 修飾つきの編集のショートカット（Mac）。修飾は cmd・opt・shift の順に並べた形で引く。
 * 名前は AppKit の選択子から末尾の「:」を除いたもので、Chromium がそのまま編集の命令として受ける。
 */
const editCommands: Record<string, string> = {
  'cmd+a': 'selectAll', 'cmd+c': 'copy', 'cmd+x': 'cut', 'cmd+v': 'paste', 'cmd+z': 'undo', 'cmd+shift+z': 'redo',
  'cmd+left': 'moveToLeftEndOfLine', 'cmd+right': 'moveToRightEndOfLine',
  'cmd+up': 'moveToBeginningOfDocument', 'cmd+down': 'moveToEndOfDocument',
  'cmd+shift+left': 'moveToLeftEndOfLineAndModifySelection', 'cmd+shift+right': 'moveToRightEndOfLineAndModifySelection',
  'cmd+shift+up': 'moveToBeginningOfDocumentAndModifySelection', 'cmd+shift+down': 'moveToEndOfDocumentAndModifySelection',
  'cmd+backspace': 'deleteToBeginningOfLine',
  'opt+left': 'moveWordLeft', 'opt+right': 'moveWordRight',
  'opt+up': 'moveToBeginningOfParagraph', 'opt+down': 'moveToEndOfParagraph',
  'opt+shift+left': 'moveWordLeftAndModifySelection', 'opt+shift+right': 'moveWordRightAndModifySelection',
  'opt+shift+up': 'moveParagraphBackwardAndModifySelection', 'opt+shift+down': 'moveParagraphForwardAndModifySelection',
  'opt+backspace': 'deleteWordBackward', 'opt+delete': 'deleteWordForward',
};

function editCommand(key: { code: string }, modifiers: Set<Modifier>): string | undefined {
  if (modifiers.has('control')) return undefined;
  const name = key.code.replace(/^(Key|Arrow)/, '').toLowerCase();
  const prefix = (modifiers.has('meta') ? 'cmd+' : '') + (modifiers.has('alt') ? 'opt+' : '') + (modifiers.has('shift') ? 'shift+' : '');
  return prefix ? editCommands[prefix + name] : undefined;
}

export function parseModifiers(names: string[]): Modifier[] {
  return names.map((name) => {
    switch (name.toLowerCase()) {
      case 'cmd':
        return 'meta';
      case 'ctrl':
        return 'control';
      case 'opt':
      case 'alt':
        return 'alt';
      case 'shift':
        return 'shift';
      default:
        throw new ControlError(`知らない修飾キー: ${name}（cmd, ctrl, opt, shift）`);
    }
  });
}

/** `j`、`G`、`shift+g`、`cmd+z`、`return`、`@` など。「+」そのものは `+` か `cmd++`。 */
export function parsePageKey(spec: string): PageKey {
  const parts = spec.split('+');
  // 末尾の空っぽ二つは「+」のキー。
  if (parts.length >= 2 && parts.at(-1) === '' && parts.at(-2) === '') parts.splice(-2, 2, '+');
  const last = parts.pop();
  if (!last) throw new ControlError(`キーがない: ${spec}`);
  const modifiers = new Set(parseModifiers(parts));
  const name = last.length === 1 ? last : last.toLowerCase();
  const key = baseKey(name, modifiers);
  if (!key) {
    throw new ControlError(`知らないキー: ${name}（a〜z、A〜Z、0〜9、記号、${Object.keys(named).join(' ')}）`);
  }
  const typing = !modifiers.has('control') && !modifiers.has('meta');
  const result: PageKey = { key: key.key, code: key.code, windowsVirtualKeyCode: key.vk, modifiers: [...modifiers] };
  if (typing && key.text !== undefined) result.text = key.text;
  const command = editCommand(key, modifiers);
  if (command) result.commands = [command];
  return result;
}

function baseKey(name: string, modifiers: Set<Modifier>): { key: string; code: string; vk: number; text?: string } | undefined {
  const special = named[name];
  if (special) return special;
  const shifted = shiftedSymbols[name];
  if (shifted !== undefined) {
    modifiers.add('shift');
    const base = plainKey(shifted)!;
    return { ...base, key: name, text: name };
  }
  if (/^[A-Z]$/.test(name)) {
    modifiers.add('shift');
    return { ...plainKey(name.toLowerCase())!, key: name, text: name };
  }
  const plain = plainKey(name);
  if (!plain) return undefined;
  if (!modifiers.has('shift')) return plain;
  const upper = /^[a-z]$/.test(name) ? name.toUpperCase() : (shiftedFor(name) ?? name);
  return { ...plain, key: upper, text: upper };
}

/** Shift なしで打つキー（a〜z、0〜9、記号）。 */
function plainKey(name: string): { key: string; code: string; vk: number; text: string } | undefined {
  if (/^[a-z]$/.test(name)) return { key: name, code: `Key${name.toUpperCase()}`, vk: name.toUpperCase().charCodeAt(0), text: name };
  if (/^[0-9]$/.test(name)) return { key: name, code: `Digit${name}`, vk: name.charCodeAt(0), text: name };
  const symbol = symbolKeys[name];
  if (symbol) return { key: name, code: symbol.code, vk: symbol.vk, text: name };
  return undefined;
}

function shiftedFor(plain: string): string | undefined {
  return Object.entries(shiftedSymbols).find(([, base]) => base === plain)?.[0];
}

export type Stroke = { kind: 'key'; key: PageKey } | { kind: 'text'; text: string };

/** 文字列を、US 配列で打つキーと、キーで打てない字（日本語など）の続きにする。 */
export function typedStrokes(text: string): Stroke[] {
  const strokes: Stroke[] = [];
  for (const character of text) {
    const key = typedKey(character);
    if (key) {
      strokes.push({ kind: 'key', key });
    } else {
      const last = strokes.at(-1);
      if (last?.kind === 'text') last.text += character;
      else strokes.push({ kind: 'text', text: character });
    }
  }
  return strokes;
}

function typedKey(character: string): PageKey | undefined {
  switch (character) {
    case ' ':
      return parsePageKey('space');
    case '\n':
    case '\r':
      return parsePageKey('return');
    case '\t':
      return parsePageKey('tab');
  }
  if (character.length !== 1 || character.charCodeAt(0) > 126 || character.charCodeAt(0) < 33) return undefined;
  return parsePageKey(character);
}

const modifierKeys: Record<Modifier, { key: string; code: string; vk: number }> = {
  shift: { key: 'Shift', code: 'ShiftLeft', vk: 16 },
  control: { key: 'Control', code: 'ControlLeft', vk: 17 },
  alt: { key: 'Alt', code: 'AltLeft', vk: 18 },
  meta: { key: 'Meta', code: 'MetaLeft', vk: 91 },
};

/** `key down` と `key up` のキー。修飾キーそのもの（shift、cmd、opt、ctrl）なら modifier を付ける。 */
export function parseHeldKey(spec: string): PageKey & { modifier?: Modifier } {
  const lower = spec.toLowerCase();
  if (['shift', 'cmd', 'ctrl', 'opt', 'alt'].includes(lower)) {
    const [modifier] = parseModifiers([lower]) as [Modifier];
    const k = modifierKeys[modifier];
    return { key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, modifiers: [], modifier };
  }
  return parsePageKey(spec);
}
