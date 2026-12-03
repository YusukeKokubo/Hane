// 組んだエンジンの置き場の決まり。フィルタの中身が変わったときだけ組み直すための鍵を作る。
import crypto from 'node:crypto';

/**
 * フィルタの名前と中身、組み方の版から鍵を作る。リストを入れ替えたり組み方（config）を変えたら、
 * `recipe` を上げれば組み直される。エンジン自体の版違いは deserialize が投げるので、呼び出し側が組み直す。
 */
export function engineKey(lists: readonly { name: string; text: string }[], recipe: number): string {
  const hash = crypto.createHash('sha256');
  hash.update(`recipe:${recipe}\n`);
  for (const { name, text } of lists) {
    hash.update(`${name}:${text.length}\n`);
    hash.update(text);
  }
  return hash.digest('hex');
}
