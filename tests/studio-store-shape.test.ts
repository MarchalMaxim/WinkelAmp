import { describe, expect, it, vi } from 'vitest';
import type { SongPack } from '../src/studio/pack/pack';
import type { ShowEdit } from '../src/studio/show/edit';
import type { Show } from '../src/studio/show/show';
import { Store, type ShowShape } from '../src/studio/ui/store';

const pack = { id: 'demo', duration: 20 } as SongPack;
const show: Show = { version: 3, id: 'demo', song: 'demo', clips: [] };
const ADD: ShowEdit = { kind: 'addClip', widget: 'squares', start: 1, end: 5 };
const load = (shape?: ShowShape) => {
  const st = new Store(undefined, shape);
  st.dispatch({ type: 'loaded', song: pack, show, origin: 'file' });
  return st;
};

describe('Store shape hook', () => {
  it('without a shape an edit records one history step', () => {
    const st = load();
    st.dispatch({ type: 'edit', edit: ADD });
    expect(st.state.show!.clips).toHaveLength(1);
    expect(st.history.canUndo).toBe(true);
    st.dispatch({ type: 'undo' });
    expect(st.state.show).toBe(show);
    expect(st.history.canUndo).toBe(false);
  });

  it('a shape returning null refuses the edit: no change, no history, no notice to subscribers', () => {
    const st = load(() => null);
    const fn = vi.fn();
    st.subscribe(fn);
    st.dispatch({ type: 'edit', edit: ADD });
    expect(st.state.show).toBe(show);
    expect(st.history.canUndo).toBe(false);
    expect(fn).not.toHaveBeenCalled();
  });

  it('a shape returning a modified show stores it, and one undo returns to the show before', () => {
    const st = load((next) => ({ ...next, title: 'shaped' }));
    st.dispatch({ type: 'edit', edit: ADD });
    expect(st.state.show!.title).toBe('shaped');
    expect(st.state.show!.clips).toHaveLength(1);
    st.dispatch({ type: 'undo' });
    expect(st.state.show).toBe(show);
    expect(st.history.canUndo).toBe(false);
  });

  it('the shape receives the edit, the show before and the show after', () => {
    const shape = vi.fn<ShowShape>((next) => next);
    const st = load(shape);
    st.dispatch({ type: 'edit', edit: ADD });
    expect(shape).toHaveBeenCalledTimes(1);
    const [next, prev, edit] = shape.mock.calls[0];
    expect(edit).toBe(ADD);
    expect(prev).toBe(show);
    expect(next.clips).toHaveLength(1);
  });

  it('a shape returning next unchanged stores next', () => {
    const st = load((next) => next);
    st.dispatch({ type: 'edit', edit: ADD });
    expect(st.state.show!.clips.map((c) => c.id)).toEqual(['c1']);
    expect(st.history.canUndo).toBe(true);
  });

  it('is not applied to undo, redo or a load', () => {
    const shape = vi.fn<ShowShape>((next) => next);
    const st = load(shape);
    st.dispatch({ type: 'edit', edit: ADD });
    st.dispatch({ type: 'undo' });
    st.dispatch({ type: 'redo' });
    st.dispatch({ type: 'loaded', song: pack, show, origin: 'file' });
    expect(shape).toHaveBeenCalledTimes(1);
  });
});
