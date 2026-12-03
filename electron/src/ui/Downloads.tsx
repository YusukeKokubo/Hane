// ダウンロードの一覧。一つでもあればツールバーにボタンを出し、押すと一覧が開く。
import { useState } from 'react';
import type { DownloadView } from '../shared/protocol.ts';
import { useOverlay } from './useOverlay.ts';

const send = (...args: Parameters<typeof window.hane.send>) => window.hane.send(...args);

export function DownloadsButton({ downloads }: { downloads: DownloadView[] }) {
  const [open, setOpen] = useState(false);
  useOverlay(open);
  if (downloads.length === 0) return null;
  const active = downloads.filter((d) => d.state === 'progressing');
  const progress = active.reduce((n, d) => n + d.received, 0) / Math.max(1, active.reduce((n, d) => n + d.total, 0));

  return (
    <div className="downloads">
      <button title="ダウンロード" onClick={() => setOpen(!open)}>
        ↓{active.length > 0 && <span className="progress" style={{ width: `${Math.round(progress * 100)}%` }} />}
      </button>
      {open && (
        <>
          <div className="backdrop" onMouseDown={() => setOpen(false)} />
          <div className="downloads-panel">
            {downloads.map((d) => (
              <div key={d.id} className={`download ${d.state}`} onDoubleClick={() => send({ type: 'downloadOpen', id: d.id })}>
                <div className="name">{d.filename}</div>
                <div className="detail">{describe(d)}</div>
                <div className="actions">
                  {d.state === 'progressing' ? (
                    <button onClick={() => send({ type: 'downloadCancel', id: d.id })}>止める</button>
                  ) : (
                    <>
                      {d.state === 'completed' && <button onClick={() => send({ type: 'downloadOpen', id: d.id })}>開く</button>}
                      <button onClick={() => send({ type: 'downloadReveal', id: d.id })}>Finder で見る</button>
                    </>
                  )}
                </div>
              </div>
            ))}
            <hr />
            <button className="clear" onClick={() => send({ type: 'downloadsClear' })}>
              終わったものを一覧から消す
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function describe(d: DownloadView): string {
  switch (d.state) {
    case 'progressing':
      return d.total > 0 ? `${size(d.received)} / ${size(d.total)}` : size(d.received);
    case 'completed':
      return size(d.total || d.received);
    case 'cancelled':
      return '止めた';
    case 'interrupted':
      return '途中で切れた';
  }
}

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}
