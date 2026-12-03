// まっさらなタブの中身。履歴から、今の時間にいつも開くもの、よく行くもの、読みかけを並べる。
// 並べるものは出したときに一度だけ本体に数えてもらう。開いたままにしていても数え直さない。
import { useEffect } from 'react';
import type { HistoryEntry } from '../shared/history.ts';
import type { FrequentNode, FrequentSite, Habit, NewTabData } from '../shared/historyNewTab.ts';

const open = (url: string) => window.hane.send({ type: 'openURL', url });

const titleOf = (e: HistoryEntry) => e.title || hostOf(e.url);

function hostOf(url: string): string {
  try {
    return new URL(url).hostname || url;
  } catch {
    return url;
  }
}

function greeting(): string {
  const hour = new Date().getHours();
  if (hour >= 4 && hour < 10) return 'おはようございます';
  if (hour >= 10 && hour < 17) return 'こんにちは';
  return 'こんばんは';
}

export function NewTabView({ data }: { data?: NewTabData }) {
  useEffect(() => window.hane.send({ type: 'newTabSuggestions' }), []);
  if (!data) return <div className="newtab" />;
  const empty = data.habits.length === 0 && data.frequent.length === 0 && data.unfinished.length === 0;
  return (
    <div className="newtab">
      <div className="newtab-body">
        {empty && <p className="newtab-empty">履歴がたまると、この時間にいつも開くページがここに出ます</p>}
        {data.habits.length > 0 && <Habits habits={data.habits} />}
        {data.frequent.length > 0 && (
          <section>
            <h2>よく行く</h2>
            <p className="note">開いた回数（打って開いたものは重く）と、最近かどうかで並べています</p>
            <div className="grid sites">
              {data.frequent.map((site) => (
                <SiteCard key={site.site} site={site} />
              ))}
            </div>
          </section>
        )}
        {data.unfinished.length > 0 && (
          <section className="card">
            <h3>読みかけ</h3>
            {data.unfinished.map((e) => (
              <a key={e.url} title={e.url} onClick={() => open(e.url)}>
                {titleOf(e)}
              </a>
            ))}
            <p className="note">リンクから開いて、少しだけ見て離れたページ</p>
          </section>
        )}
      </div>
    </div>
  );
}

function Habits({ habits }: { habits: Habit[] }) {
  const kind = habits[0]!.dayKind === 'weekday' ? '平日' : '休日';
  return (
    <section>
      <div className="habits-head">
        <div>
          <h1>{greeting()}</h1>
          <p className="note">{kind}のこの時間は、たいていこれを開いています</p>
        </div>
        <button onClick={() => window.hane.send({ type: 'openAll', urls: habits.map((h) => h.entry.url) })}>まとめて開く</button>
      </div>
      <div className="grid habits">
        {habits.map((h) => (
          <button key={h.entry.url} className="card habit" title={h.entry.url} onClick={() => open(h.entry.url)}>
            <Icon url={h.entry.url} size={32} />
            <span className="habit-title">{titleOf(h.entry)}</span>
            <span className="badge">
              {kind} {Math.floor(h.minute / 60)}:{String(h.minute % 60).padStart(2, '0')}ごろ · {h.days}日
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

function SiteCard({ site }: { site: FrequentSite }) {
  const rows: { node: FrequentNode; depth: number }[] = [];
  const walk = (nodes: FrequentNode[], depth: number) => {
    for (const node of nodes) {
      rows.push({ node, depth });
      walk(node.children, depth + 1);
    }
  };
  walk(site.root.children, 0);
  const iconURL = site.root.entry?.url ?? rows.find((r) => r.node.entry)?.node.entry?.url ?? `https://${site.site}/`;
  const rootEntry = site.root.entry;
  return (
    <div className="card site">
      <div className="site-head">
        <Icon url={iconURL} size={18} />
        {rootEntry ? (
          <a className="site-name" title={rootEntry.url} onClick={() => open(rootEntry.url)}>
            {site.site}
          </a>
        ) : (
          <span className="site-name">{site.site}</span>
        )}
      </div>
      {rows.map(({ node, depth }) => (
        <div key={node.id} style={{ paddingLeft: depth * 16 }}>
          {node.entry ? (
            <a title={node.entry.url} onClick={() => open(node.entry!.url)}>
              {node.entry.title || node.label}
            </a>
          ) : (
            <span className="folder">{node.label}</span>
          )}
        </div>
      ))}
    </div>
  );
}

/** サイトのアイコンは覚えていないので、サイト名の頭の文字で代える。 */
function Icon({ url, size }: { url: string; size: number }) {
  const letter = hostOf(url).replace(/^www\./, '').slice(0, 1).toUpperCase();
  return (
    <span className="site-icon" style={{ width: size, height: size, fontSize: size * 0.45, borderRadius: size / 4 }}>
      {letter}
    </span>
  );
}
