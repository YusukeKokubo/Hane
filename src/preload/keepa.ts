// Amazon の商品ページに、Keepa の価格の推移グラフを差し込む。
// Keepa の拡張機能は Electron に無い API（alarms・offscreen など）を使うので読み込まず、公開のグラフ画像だけを使う。
import { amazonTld, keepaGraphUrl, keepaPageUrl, keepaProduct } from '../shared/keepa.ts';

const ID = 'hane-keepa';

function insert(): void {
  const product = keepaProduct(location.href);
  if (!product || document.getElementById(ID)) return;
  // 商品の説明の塊（画像・題名・値段）のすぐ下に、窓の幅いっぱいで置く。
  // 2026-12 の作りでは #dp-container の中の #bottomRow がその下の塊で、古い作りでは #ppd がその塊。
  const below = document.querySelector('#dp-container > #bottomRow');
  const above = below ? undefined : document.getElementById('ppd');
  const container = below?.parentElement ?? above?.parentElement;
  if (!container) return;

  const box = document.createElement('div');
  box.id = ID;
  box.style.cssText = 'margin:12px 0 20px;clear:both';
  const link = document.createElement('a');
  link.href = keepaPageUrl(product);
  link.target = '_blank';
  link.rel = 'noopener';
  link.title = 'Keepa で開く';
  const img = document.createElement('img');
  const width = Math.min(1000, container.clientWidth || 1000);
  const height = 280;
  img.src = keepaGraphUrl(product, width, height);
  img.width = width;
  img.height = height;
  img.alt = 'Keepa の価格の推移';
  img.style.cssText = 'display:block;max-width:100%;height:auto';
  link.append(img);
  box.append(link);
  if (below) below.before(box);
  else above?.after(box);
}

if (process.isMainFrame && amazonTld(location.hostname)) {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', insert, { once: true });
  else insert();
}
