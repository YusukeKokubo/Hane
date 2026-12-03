// バーの中のドラッグ。運ぶのはタブ・ブックマーク・組の id だけで、落とした先の意味は落とされた側が決める。
// 落とした項目の手前へ入る（Swift 版と同じ）。末尾へは並びの後ろの仕切りや新規タブのボタンへ落とす。
import { useState, type DragEvent } from 'react';

export type DragItem = { kind: 'tab' | 'bookmark' | 'group'; id: string };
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

/** 落とし先にする。重なっている間だけ印のクラスを付け、落とされたら運ばれてきたものを渡す。 */
export function useDropTarget(perform: (item: DragItem) => void) {
  const [over, setOver] = useState(false);
  return {
    className: over ? ' drop-target' : '',
    handlers: {
      onDragOver(e: DragEvent) {
        if (!isOurDrag(e)) return;
        e.preventDefault();
        e.stopPropagation();
        setOver(true);
      },
      onDragLeave() {
        setOver(false);
      },
      onDrop(e: DragEvent) {
        setOver(false);
        const item = draggedItem(e);
        if (!item) return;
        e.preventDefault();
        e.stopPropagation();
        perform(item);
      },
    },
  };
}
