// 題名の頭の絵文字。Notion のようにページごとの絵文字を題名の頭に付けるサイトでは、サイトのアイコンだけだと
// どれも同じに見えるので、バーではその絵文字をアイコンの場所に出し、題名からは外す。

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** 絵文字に空白が続き、その後ろに題名が残るときだけ分ける。 */
export function titleEmoji(title: string): { emoji: string; rest: string } | undefined {
  const first = segmenter.segment(title)[Symbol.iterator]().next().value?.segment;
  if (!first || !isEmoji(first)) return undefined;
  const after = title.slice(first.length);
  if (!after.startsWith(' ')) return undefined;
  const rest = after.trimStart();
  return rest ? { emoji: first, rest } : undefined;
}

/** 絵文字として描かれる文字か。数字や「©」のように、異体字セレクタがなければ文字として描かれるものは外す。 */
function isEmoji(grapheme: string): boolean {
  if (!/^\p{Emoji}/u.test(grapheme)) return false;
  return /^\p{Emoji_Presentation}/u.test(grapheme) || grapheme.includes('️');
}
