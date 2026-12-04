// Swift 版の Hane のブックマークと組を、この版の形へ写す。読むだけで、Swift 版のファイルは変えない。
import type { Bookmark } from './bookmarks.ts';
import { UNGROUPED, type Group } from './tabs.ts';

interface SwiftBookmark {
  id: string;
  title: string;
  url: string;
  /** なければどの組でも並ぶもの。あって id がなければグループなしの固定。 */
  group?: { id?: string | null } | null;
}

interface SwiftSession {
  groups?: { id: string; name: string; showsInBar?: boolean }[];
  currentGroup?: string | null;
}

export interface Imported {
  bookmarks: Bookmark[];
  groups: Group[];
  currentGroupId: string;
}

export function convertSwift(bookmarksJSON: unknown, sessionJSON: unknown): Imported {
  const session = (sessionJSON ?? {}) as SwiftSession;
  const groups = (session.groups ?? []).map((g) => ({ id: g.id.toLowerCase(), name: g.name, showsInBar: g.showsInBar ?? false }));
  const known = new Set(groups.map((g) => g.id));
  const list = ((bookmarksJSON as { bookmarks?: SwiftBookmark[] } | undefined)?.bookmarks ?? []).filter(
    (b) => typeof b.url === 'string',
  );
  const bookmarks = list.map((b): Bookmark => {
    const bookmark: Bookmark = { id: b.id.toLowerCase(), title: b.title, url: b.url };
    if (b.group) {
      // 消えた組の固定は、Swift 版で組を解いたときと同じくグループなしの固定にする。
      const groupId = b.group.id?.toLowerCase();
      bookmark.groupId = groupId && known.has(groupId) ? groupId : UNGROUPED;
    }
    return bookmark;
  });
  const current = session.currentGroup?.toLowerCase();
  return { bookmarks, groups, currentGroupId: current && known.has(current) ? current : UNGROUPED };
}
