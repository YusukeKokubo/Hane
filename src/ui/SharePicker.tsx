// ページが画面の共有を頼んだときに出す選び窓。Chrome と同じく、タブ・窓・画面全体から一つ選び、タブと画面は音声も乗せられる。
// 頼みは本体が持ち（UiState.share）、選んだものを本体へ返すだけ。
import { createMemo, createSignal, For, Show } from 'solid-js';
import { Checkbox, CheckboxIndicator } from '@ui-sdk/solid/checkbox';
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@ui-sdk/solid/dialog';
import { Listbox, ListboxItem } from '@ui-sdk/solid/listbox';
import { Tabs, TabsList, TabsPanel, TabsTab } from '@ui-sdk/solid/tabs';
import type { ShareSourceView, ShareView } from '../shared/protocol.ts';
import { Favicon } from './TabBar.tsx';
import { useOverlay } from './useOverlay.ts';
import { titleEmoji } from '../shared/titleEmoji.ts';

type Kind = ShareSourceView['kind'];

const kinds: { kind: Kind; label: string }[] = [
  { kind: 'tab', label: 'タブ' },
  { kind: 'window', label: 'ウインドウ' },
  { kind: 'screen', label: '画面全体' },
];

/** 音声を乗せるときの言い方。窓を選んでも、乗るのはその窓の音だけでなく Mac 全体の音。 */
const audioLabel: Record<Kind, string> = {
  tab: 'タブの音声も共有する',
  window: 'Mac の音声も共有する（このウインドウの音声だけではありません）',
  screen: 'Mac の音声も共有する',
};

export function SharePicker(props: { share: ShareView }) {
  useOverlay(() => true);
  const [kind, setKind] = createSignal<Kind>('tab');
  const [chosen, setChosen] = createSignal<string | null>(null);
  const [audio, setAudio] = createSignal(true);
  const source = createMemo(() => props.share.sources.find((s) => s.id === chosen() && s.kind === kind()));
  const audioText = createMemo(() => (props.share.audio ? audioLabel[kind()] : undefined));

  const answer = (picked?: string) =>
    window.hane.send({ type: 'shareChoose', id: props.share.id, source: picked, audio: picked !== undefined && audio() && audioText() !== undefined });

  return (
    <Dialog open onOpenChange={(open) => !open && answer()}>
      <DialogBackdrop class="backdrop dim" />
      <DialogContent class="popover share-picker">
        <DialogTitle class="title">共有するものを選ぶ</DialogTitle>
        <DialogDescription>{props.share.site} が画面の共有を求めています。</DialogDescription>
        <Tabs value={kind()} onValueChange={(next) => setKind(next as Kind)}>
          <TabsList class="share-kinds" aria-label="共有するものの種類">
            <For each={kinds}>{(k) => <TabsTab value={k.kind}>{k.label}</TabsTab>}</For>
          </TabsList>
          <For each={kinds}>
            {(k) => (
              <TabsPanel value={k.kind}>
                <Show when={k.kind === 'tab' || props.share.desktop === 'listed'} fallback={<DesktopStatus desktop={props.share.desktop} />}>
                  <Sources rows={k.kind === 'tab'} sources={props.share.sources.filter((s) => s.kind === k.kind)} value={chosen()} onChange={setChosen} onPick={answer} />
                </Show>
              </TabsPanel>
            )}
          </For>
        </Tabs>
        <div class="share-footer">
          <Show when={audioText()}>
            {(text) => (
              <label class="share-audio">
                <Checkbox checked={audio()} onCheckedChange={(next) => setAudio(next === true)}>
                  <CheckboxIndicator>✓</CheckboxIndicator>
                </Checkbox>
                {text()}
              </label>
            )}
          </Show>
          <div class="buttons">
            <DialogClose type="button">キャンセル</DialogClose>
            <button type="button" class="primary" disabled={!source()} onClick={() => answer(source()?.id)}>
              共有
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** 窓と画面をまだ並べられないわけ。 */
function DesktopStatus(props: { desktop: ShareView['desktop'] }) {
  return (
    <div class="share-empty">
      <Show when={props.desktop === 'denied'} fallback={<p>{props.desktop === 'loading' ? 'ウインドウと画面を読み込んでいます…' : 'ウインドウと画面を読み込めませんでした。'}</p>}>
        <p>Mac の「画面収録とシステムオーディオ録音」で Hane を許可すると、ウインドウと画面が表示されます。許可したあと、Hane を開き直してください。</p>
        <button type="button" onClick={() => window.hane.send({ type: 'openScreenCaptureSettings' })}>
          システム設定を開く
        </button>
      </Show>
    </div>
  );
}

/** タブは題名で見分けるので一行ずつ、窓と画面は縮めた絵で見分けるので並べる。 */
function Sources(props: { rows: boolean; sources: ShareSourceView[]; value: string | null; onChange: (id: string | null) => void; onPick: (id: string) => void }) {
  return (
    <Show when={props.sources.length > 0} fallback={<p class="share-empty">ここに出せるものはありません。</p>}>
      <Listbox
        class={['share-sources', { rows: props.rows }]}
        aria-label="共有するもの"
        value={props.value}
        onValueChange={(id) => props.onChange(id)}
        onDblClick={() => props.value !== null && props.onPick(props.value)}
      >
        <For each={props.sources}>
          {(s) => (
            <ListboxItem class="share-source" value={s.id} label={s.title}>
              <Show when={s.thumbnail} fallback={<Favicon favicon={s.icon} emoji={titleEmoji(s.title)?.emoji} />}>
                {(thumbnail) => <img class="thumbnail" src={thumbnail()} alt="" />}
              </Show>
              <span class="share-title">{s.title}</span>
            </ListboxItem>
          )}
        </For>
      </Listbox>
    </Show>
  );
}
