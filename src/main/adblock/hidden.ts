// 隠した要素の保存。普段使いの Swift 版の一覧は、ファイルがないときだけ一度読んで引き継ぐ（読むだけで書かない）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HiddenElementList, parseHiddenElements, type HiddenElement } from '../../shared/hidden-elements.ts';
import { writeJSON } from '../storage.ts';

const swiftFile = path.join(os.homedir(), 'Library', 'Application Support', 'Hane', 'hidden-elements.json');

function readElements(file: string): HiddenElement[] | undefined {
  try {
    return parseHiddenElements(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return undefined;
  }
}

export function loadHidden(file: string, importFrom = swiftFile): HiddenElementList {
  if (fs.existsSync(file)) {
    const elements = readElements(file);
    if (elements) return new HiddenElementList(elements);
    // 読めないファイルをそのまま上書きすると中身を失うので、横へ退避してから空で始める。
    fs.renameSync(file, `${file}.broken-${Math.floor(Date.now() / 1000)}`);
    return new HiddenElementList();
  }
  const imported = readElements(importFrom);
  const list = new HiddenElementList(imported ?? []);
  if (imported) writeJSON(file, list.elements);
  return list;
}

export function saveHidden(file: string, list: HiddenElementList): void {
  writeJSON(file, list.elements);
}
