/**
 * "Dreams from": the part of a mood's clip tab where it is tied to pulse clips (its `sees`). Nothing ticked: the mood dreams
 * from every pulse. Ticking sets sees and, while the words are still untouched, fills them from the tied widgets' words.
 */
import { DREAM, overlaps, type Clip } from '../studio/show/show';
import { selectedClip } from '../studio/ui/clip-actions';
import type { Store, StudioState } from '../studio/ui/store';
import { clock } from '../studio/ui/timeline';
import { prefillWorld } from './layout';
import type { DreamWords } from './words';

/** The pulse clips a mood could dream from: the non-dream clips that play during its span, by start then track. */
export function pulsesUnder(clips: readonly Clip[], mood: Pick<Clip, 'start' | 'end'>): Clip[] {
  return clips.filter((c) => c.widget !== DREAM && overlaps(c, mood)).sort((a, b) => a.start - b.start || a.track - b.track);
}

/** The widget ids of the clips a mood is tied to, in tie order (clips that are gone are skipped). */
export function tiedWidgets(clips: readonly Clip[], sees: readonly string[] | undefined): string[] {
  return (sees ?? []).map((id) => clips.find((c) => c.id === id)?.widget).filter((w): w is string => !!w);
}

const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);

/** The Panel's clipExtras: the "Dreams from" section on a mood, drawn once and kept in step on each sync. */
export function dreamsFromExtras(store: Store, names: (widget: string) => string, words: DreamWords): (clip: Clip, body: HTMLElement, state: StudioState) => void {
  const change = (box: HTMLElement) => {
    const cur = selectedClip(store.state), clips = store.state.show?.clips;
    if (!cur || !clips) return;
    const boxes = [...box.querySelectorAll<HTMLInputElement>('input[data-from]')];
    const shown = new Set(boxes.map((b) => b.dataset.from!));
    const prevIds = cur.sees ?? [];
    // A tie to a clip that no longer plays under the mood is not shown, so it stays as it was.
    const ids = [...prevIds.filter((id) => !shown.has(id)), ...boxes.filter((b) => b.checked).map((b) => b.dataset.from!)];
    const world = prefillWorld(cur.world, tiedWidgets(clips, prevIds), tiedWidgets(clips, ids), words);
    store.dispatch({ type: 'edit', edit: { kind: 'setClip', clip: cur.id, patch: { sees: ids.length ? ids : null, ...(world !== undefined ? { world } : {}) } } });
  };

  return (clip, body, state) => {
    let box = body.querySelector<HTMLElement>('.dream-from');
    if (clip.widget !== DREAM || !state.show) { box?.remove(); return; }
    const under = pulsesUnder(state.show.clips, clip);
    const key = JSON.stringify(under.map((c) => [c.id, c.widget, c.start, c.end]));
    if (!box) {
      box = document.createElement('section');
      box.className = 'dream-from';
      box.addEventListener('change', () => change(box!));
      body.querySelector('.params')?.before(box);
    }
    if (box.dataset.key !== key) {
      box.dataset.key = key;
      box.innerHTML = `<h3 class="layers-title">Dreams from <span class="dim">the pulse clips this mood follows</span></h3>
        ${under.length ? under.map((c) => `<label class="from"><input type="checkbox" data-from="${esc(c.id)}"><span>${esc(names(c.widget))}</span> <span class="dim small">${clock(c.start)}–${clock(c.end)}</span></label>`).join('')
          : '<p class="dim small">No pulse plays under this mood yet.</p>'}
        <p class="dim small">Nothing ticked: it dreams from every pulse. Moods that overlap share one dream.</p>`;
    }
    for (const b of box.querySelectorAll<HTMLInputElement>('input[data-from]')) b.checked = !!clip.sees?.includes(b.dataset.from!);
  };
}
