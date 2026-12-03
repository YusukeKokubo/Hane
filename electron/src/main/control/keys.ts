// `page-key` と `page-type` のキーの名前を、webContents.sendInputEvent が受ける形にする。純粋な部分。
import { ControlError } from './args.ts';

export type Modifier = 'shift' | 'control' | 'alt' | 'meta';

export interface PageKey {
  /** sendInputEvent の keyCode（Accelerator のキー名）。 */
  keyCode: string;
  modifiers: Modifier[];
  /** char 事象で届ける字。なければ keyDown と keyUp だけ。 */
  text?: string;
}

const named: Record<string, { keyCode: string; text?: string }> = {
  return: { keyCode: 'Enter', text: '\r' },
  enter: { keyCode: 'Enter', text: '\r' },
  escape: { keyCode: 'Escape' },
  esc: { keyCode: 'Escape' },
  delete: { keyCode: 'Backspace' },
  backspace: { keyCode: 'Backspace' },
  forwarddelete: { keyCode: 'Delete' },
  tab: { keyCode: 'Tab', text: '\t' },
  space: { keyCode: 'Space', text: ' ' },
  up: { keyCode: 'Up' },
  down: { keyCode: 'Down' },
  left: { keyCode: 'Left' },
  right: { keyCode: 'Right' },
  home: { keyCode: 'Home' },
  end: { keyCode: 'End' },
  pageup: { keyCode: 'PageUp' },
  pagedown: { keyCode: 'PageDown' },
};

/** Shift で打つ記号と、そのキーの Shift なしの字（US 配列）。 */
const shiftedSymbols: Record<string, string> = {
  '!': '1', '@': '2', '#': '3', $: '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0',
  _: '-', '+': '=', '{': '[', '}': ']', '|': '\\', ':': ';', '"': "'", '<': ',', '>': '.', '?': '/', '~': '`',
};

const plainSymbols = new Set('-=[]\\;\',./`');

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
  return { keyCode: key.keyCode, modifiers: [...modifiers], text: typing ? key.text : undefined };
}

function baseKey(name: string, modifiers: Set<Modifier>): { keyCode: string; text?: string } | undefined {
  const special = named[name];
  if (special) return special;
  const shifted = shiftedSymbols[name];
  if (shifted !== undefined) {
    modifiers.add('shift');
    return { keyCode: shifted, text: name };
  }
  if (/^[A-Z]$/.test(name)) {
    modifiers.add('shift');
    return { keyCode: name.toLowerCase(), text: name };
  }
  if (/^[a-z]$/.test(name)) return { keyCode: name, text: modifiers.has('shift') ? name.toUpperCase() : name };
  if (/^[0-9]$/.test(name) || plainSymbols.has(name)) {
    return { keyCode: name, text: modifiers.has('shift') ? (shiftedFor(name) ?? name) : name };
  }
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
