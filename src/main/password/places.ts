// 教わった入れる場所の保存。アプリ全体で一つ（欄の場所はサイトの作りで決まり、どのプロファイルで入るかによらない）。
// 普段使いの Swift 版の一覧は、ファイルがないときだけ一度読んで引き継ぐ（読むだけで書かない）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LoginFieldList, parseLoginFields, type LoginFieldPlace } from '../../shared/loginFields.ts';
import { writeJSON } from '../storage.ts';

const swiftFile = path.join(os.homedir(), 'Library', 'Application Support', 'Hane', 'login-fields.json');

function read(file: string): LoginFieldPlace[] | undefined {
  try {
    return parseLoginFields(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return undefined;
  }
}

export function loadLoginFields(file: string, importFrom = swiftFile): LoginFieldList {
  if (fs.existsSync(file)) {
    const places = read(file);
    if (places) return new LoginFieldList(places);
    // 読めないファイルをそのまま上書きすると中身を失うので、横へ退避してから空で始める。
    fs.renameSync(file, `${file}.broken-${Math.floor(Date.now() / 1000)}`);
    return new LoginFieldList();
  }
  const imported = read(importFrom);
  const list = new LoginFieldList(imported ?? []);
  if (imported) writeJSON(file, list.places);
  return list;
}

export interface LoginFieldStore {
  readonly list: LoginFieldList;
  save(): void;
}

let shared: LoginFieldStore | undefined;

/** アプリ全体で一つ。初めて使うときに読む。 */
export function loginFields(file: string): LoginFieldStore {
  if (!shared) {
    const list = loadLoginFields(file);
    shared = { list, save: () => writeJSON(file, list.places) };
  }
  return shared;
}
