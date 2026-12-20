// まっさらなタブの中身。履歴から、今の時間にいつも開くもの、よく行くもの、読みかけを並べる。
// 並べるものは出したときに一度だけ本体に数えてもらう。開いたままにしていても数え直さない。
import { createMemo, For, onSettled, Show } from 'solid-js';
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

export function NewTabView(props: { data?: NewTabData }) {
  onSettled(() => window.hane.send({ type: 'newTabSuggestions' }));
  return (
    <div class="newtab">
      <Show when={props.data}>
        {(data) => (
          <div class="newtab-body">
            <Show when={data().habits.length === 0 && data().frequent.length === 0 && data().unfinished.length === 0}>
              <p class="newtab-empty">履歴がたまると、この時間にいつも開くページがここに出ます</p>
            </Show>
            <Show when={data().habits.length > 0}>
              <Habits habits={data().habits} />
            </Show>
            <Show when={data().frequent.length > 0}>
              <section>
                <h2>よく開くページ</h2>
                <p class="note">開いた回数（アドレスバーに入力して開いたものを重視）と、最近開いたかどうかで並べています</p>
                <div class="grid sites">
                  <For each={data().frequent}>{(site) => <SiteCard site={site} />}</For>
                </div>
              </section>
            </Show>
            <Show when={data().unfinished.length > 0}>
              <section class="card">
                <h3>読みかけのページ</h3>
                <For each={data().unfinished}>
                  {(e) => (
                    <a title={e.url} onClick={() => open(e.url)}>
                      {titleOf(e)}
                    </a>
                  )}
                </For>
                <p class="note">リンクから開いて、少しだけ見て離れたページ</p>
              </section>
            </Show>
          </div>
        )}
      </Show>
    </div>
  );
}

function Habits(props: { habits: Habit[] }) {
  const kind = createMemo(() => (props.habits[0]!.dayKind === 'weekday' ? '平日' : '休日'));
  return (
    <section>
      <div class="habits-head">
        <div>
          <h1>{greeting()}</h1>
          <p class="note">{kind()}のこの時間は、よくこれらのページを開いています</p>
        </div>
        <button onClick={() => window.hane.send({ type: 'openAll', urls: props.habits.map((h) => h.entry.url) })}>まとめて開く</button>
      </div>
      <div class="grid habits">
        <For each={props.habits}>
          {(h) => (
            <button class="card habit" title={h.entry.url} onClick={() => open(h.entry.url)}>
              <Icon url={h.entry.url} size={32} />
              <span class="habit-title">{titleOf(h.entry)}</span>
              <span class="badge">
                {kind()} {Math.floor(h.minute / 60)}:{String(h.minute % 60).padStart(2, '0')}ごろ · {h.days}日
              </span>
            </button>
          )}
        </For>
      </div>
    </section>
  );
}

function SiteCard(props: { site: FrequentSite }) {
  const rows = createMemo(() => {
    const rows: { node: FrequentNode; depth: number }[] = [];
    const walk = (nodes: FrequentNode[], depth: number) => {
      for (const node of nodes) {
        rows.push({ node, depth });
        walk(node.children, depth + 1);
      }
    };
    walk(props.site.root.children, 0);
    return rows;
  });
  const iconURL = createMemo(() => props.site.root.entry?.url ?? rows().find((r) => r.node.entry)?.node.entry?.url ?? `https://${props.site.site}/`);
  return (
    <div class="card site">
      <div class="site-head">
        <Icon url={iconURL()} size={18} />
        <Show when={props.site.root.entry} fallback={<span class="site-name">{props.site.site}</span>}>
          {(root) => (
            <a class="site-name" title={root().url} onClick={() => open(root().url)}>
              {props.site.site}
            </a>
          )}
        </Show>
      </div>
      <For each={rows()}>
        {(row) => (
          <div style={{ 'padding-left': `${row.depth * 16}px` }}>
            <Show when={row.node.entry} fallback={<span class="folder">{row.node.label}</span>}>
              {(entry) => (
                <a title={entry().url} onClick={() => open(entry().url)}>
                  {entry().title || row.node.label}
                </a>
              )}
            </Show>
          </div>
        )}
      </For>
    </div>
  );
}

/** サイトのアイコンは覚えていないので、サイト名の頭の文字で代える。 */
function Icon(props: { url: string; size: number }) {
  return (
    <span
      class="site-icon"
      style={{ width: `${props.size}px`, height: `${props.size}px`, 'font-size': `${props.size * 0.45}px`, 'border-radius': `${props.size / 4}px` }}
    >
      {hostOf(props.url).replace(/^www\./, '').slice(0, 1).toUpperCase()}
    </span>
  );
}
