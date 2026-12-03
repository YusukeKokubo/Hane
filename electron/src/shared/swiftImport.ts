// Swift 版の Hane のブックマークと組を、この版の形へ写す。読むだけで、Swift 版のファイルは変えない。
import type { Bookmark } from './bookmarks.ts';
import type { Group } from './tabs.ts';

interface SwiftBookmark {
  id: string;
  title: string;
  url: string;
  group?: { id?: string | null } | null;
}

interface SwiftSession {
  groups?: { id: string; name: string }[];
  currentGroup?: string | null;
}

export interface Imported {
  bookmarks: Bookmark[];
  groups: Group[];
  currentGroupId?: string;
}

export function convertSwift(bookmarksJSON: unknown, sessionJSON: unknown): Imported {
  const session = (sessionJSON ?? {}) as SwiftSession;
  const groups = (session.groups ?? []).map((g) => ({ id: g.id.toLowerCase(), name: g.name }));
  const known = new Set(groups.map((g) => g.id));
  const list = ((bookmarksJSON as { bookmarks?: SwiftBookmark[] } | undefined)?.bookmarks ?? []).filter(
    (b) => typeof b.url === 'string',
  );
  const bookmarks = list.map((b) => {
    const groupId = b.group?.id?.toLowerCase();
    return {
      id: b.id.toLowerCase(),
      title: b.title,
      url: b.url,
      // 組のないブックマーク、または消えた組の固定は、どの組でも並ぶものにする。
      ...(groupId && known.has(groupId) ? { groupId } : {}),
    };
  });
  const current = session.currentGroup?.toLowerCase();
  return { bookmarks, groups, ...(current && known.has(current) ? { currentGroupId: current } : {}) };
}
