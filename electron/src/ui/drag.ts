// バーの中のドラッグ。運ぶのはタブかブックマークの id だけで、落とした先の意味は落とされた側が決める。
import type { DragEvent } from 'react';

export type DragItem = { kind: 'tab' | 'bookmark'; id: string };
const type = 'application/x-hane-item';

export function startDrag(event: DragEvent, item: DragItem): void {
  event.dataTransfer.setData(type, JSON.stringify(item));
  event.dataTransfer.effectAllowed = 'move';
}

export function draggedItem(event: DragEvent): DragItem | undefined {
  const data = event.dataTransfer.getData(type);
  return data ? (JSON.parse(data) as DragItem) : undefined;
}

export function isOurDrag(event: DragEvent): boolean {
  return event.dataTransfer.types.includes(type);
}

/** 要素の左半分なら前、右半分なら後ろ。 */
export function dropSide(event: DragEvent): 'before' | 'after' {
  const rect = event.currentTarget.getBoundingClientRect();
  return event.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
}
