// 組の切り替え。今の組の名前を押すと一覧が開き、ほかの組を選んだり新しい組を作ったりできる。
import { useEffect, useState } from 'react';
import type { Group } from '../shared/tabs.ts';
import type { TabView } from '../shared/protocol.ts';

export function GroupSwitcher({ groups, currentId, tabs }: { groups: Group[]; currentId: string; tabs: TabView[] }) {
  const [open, setOpen] = useState(false);
  const [naming, setNaming] = useState(false);
  const current = groups.find((g) => g.id === currentId);

  // 一覧はページの上に重なるので、開いている間は画面をページより手前に出してもらう。
  useEffect(() => {
    window.hane.send({ type: 'overlay', on: open });
  }, [open]);

  const close = () => {
    setOpen(false);
    setNaming(false);
  };

  return (
    <div className="group-switcher">
      <button className="group-current" onClick={() => setOpen(!open)}>
        {current?.name ?? '組'} ▾
      </button>
      {open && (
        <>
          <div className="backdrop" onMouseDown={close} />
          <div className="group-menu">
            {groups.map((g) => (
              <button
                key={g.id}
                className={g.id === currentId ? 'current' : ''}
                onClick={() => {
                  window.hane.send({ type: 'switchGroup', id: g.id });
                  close();
                }}
              >
                <span>{g.name}</span>
                <span className="count">{tabs.filter((t) => t.groupId === g.id).length}</span>
              </button>
            ))}
            <hr />
            {naming ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const name = new FormData(e.currentTarget).get('name')?.toString().trim();
                  if (name) window.hane.send({ type: 'addGroup', name });
                  close();
                }}
              >
                <input name="name" autoFocus placeholder="組の名前" onKeyDown={(e) => e.key === 'Escape' && close()} />
              </form>
            ) : (
              <button onClick={() => setNaming(true)}>新しい組…</button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
