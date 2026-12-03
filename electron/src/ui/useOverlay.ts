import { useEffect } from 'react';

/** ページの上に重なるもの（一覧やポップオーバー）を出している間、画面をページより手前に出してもらう。 */
export function useOverlay(open: boolean): void {
  useEffect(() => {
    if (!open) return;
    window.hane.send({ type: 'overlay', on: true });
    return () => window.hane.send({ type: 'overlay', on: false });
  }, [open]);
}
