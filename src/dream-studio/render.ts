/**
 * "Render overnight": the dream studio's replacement for the Export menu. Recording the canvas would record the hidden
 * pulse, so the dream is rendered on this computer by npm run render-show --dream-only (POST /api/render/<id>?app=dream),
 * frame by frame, SDXL-Turbo. Modelled on src/studio/ui/record.ts mountHd; it reuses that menu's class names.
 * The menu shows the command always, and the buttons and the progress only when the dev API answers.
 */
import type { Player } from '../studio/ui/player';
import type { Store } from '../studio/ui/store';
import type { RenderJobView } from '../studio/ui/record';
import { clock } from '../studio/ui/timeline';

export interface RenderDeps {
  host: HTMLElement; before: Element | null; store: Store; player: Player;
  notify(level: 'info' | 'warn' | 'error', text: string): void;
}

const apiBase = (): string => new URL('.', location.href).pathname.replace(/\/$/, '');
const fileName = (p: string): string => p.split(/[\\/]/).pop() ?? p;
const folderOf = (p: string): string => p.slice(0, Math.max(0, p.length - fileName(p).length - 1));

export function mountRenderButton(d: RenderDeps): void {
  const base = apiBase();
  const wrap = document.createElement('div');
  wrap.className = 'export';
  wrap.innerHTML = `
    <button type="button" class="export-btn" data-render aria-haspopup="dialog" aria-expanded="false" title="Dream the whole song frame by frame, on this computer"><span>Render overnight</span></button>
    <div class="export-menu" role="dialog" aria-label="Render overnight" hidden>
      <p class="menu-title">Render overnight</p>
      <p class="dim small">The dream, frame by frame, with the song's sound:<br><code data-command style="white-space:normal;overflow-wrap:anywhere"></code></p>
      <p class="dim small">SDXL-Turbo, about an hour or more. Live dreaming shares the GPU: stop <code>npm run dream</code> first.</p>
      <p class="dim small">A mood that holds is painted now and then and moved by the pulse in between (with spot or flow, patched where hits land and as the rest flows), as on this screen.</p>
      <section class="hd" hidden style="display:grid;grid-template-columns:minmax(0,1fr);gap:8px">
        <button type="button" class="primary rec-go" data-go="song">Render the whole song</button>
        <button type="button" class="rec-go" data-go="here">From the playhead</button>
        <div class="hd-job" hidden aria-live="polite" style="display:grid;grid-template-columns:minmax(0,1fr);gap:6px">
          <progress max="1" value="0" style="width:100%;accent-color:var(--on)"></progress>
          <p class="small hd-msg" style="overflow-wrap:anywhere"></p>
          <ul class="hd-files small" style="margin:0;padding-left:18px;overflow-wrap:anywhere"></ul>
          <button type="button" data-cancel hidden>Cancel the render</button>
        </div>
      </section>
    </div>`;
  d.host.insertBefore(wrap, d.before);
  const q = <T extends Element>(s: string) => wrap.querySelector<T>(s)!;
  const btn = q<HTMLButtonElement>('[data-render]'), menu = q<HTMLElement>('.export-menu'), section = q<HTMLElement>('.hd');
  const box = q<HTMLElement>('.hd-job'), bar = q<HTMLProgressElement>('progress'), msg = q<HTMLElement>('.hd-msg');
  const list = q<HTMLElement>('.hd-files'), cancel = q<HTMLButtonElement>('[data-cancel]');
  const go = [...wrap.querySelectorAll<HTMLButtonElement>('[data-go]')];
  let job: RenderJobView | null = null, timer = 0, watched = false, starting = false;

  const command = () => `npm run render-show -- dreams/${d.store.state.show?.id ?? '<song>'}.json --dream-only --scale 1 --fps 30`;
  const refresh = () => {
    const running = job?.state === 'running', p = d.player;
    q('[data-command]').textContent = command();
    for (const b of go) b.disabled = running || starting || !d.store.state.show || !p.duration || (b.dataset.go === 'here' && (p.time < 0.5 || p.duration - p.time < 1));
    btn.querySelector('span')!.textContent = running ? `Rendering ${Math.round(100 * job!.progress)} %` : 'Render overnight';
    box.hidden = !job;
    if (!job) return;
    bar.hidden = job.state !== 'running' && job.state !== 'done';
    bar.value = job.progress;
    msg.textContent = job.state === 'running' ? `${Math.round(100 * job.progress)} %${job.eta !== null ? `, about ${clock(job.eta)} left` : ''} (${job.message})`
      : job.state === 'done' ? `Done: ${job.show}, in ${folderOf(job.files?.[0] ?? '') || 'renders/dreams'}:`
      : job.state === 'cancelled' ? 'Cancelled.' : `It stopped: ${job.message}`;
    list.replaceChildren();
    for (const f of job.files ?? []) {
      const li = document.createElement('li'), c = document.createElement('code');
      c.textContent = fileName(f); c.style.whiteSpace = 'normal';
      li.append(c); list.append(li);
    }
    cancel.hidden = !running;
  };

  const finished = (j: RenderJobView) => {
    if (!watched) return;
    watched = false;
    const first = j.files?.[0];
    if (j.state === 'done') d.notify('info', first ? `The dream is ready: ${fileName(first)} in renders/dreams.` : 'The render finished, but render-show named no files.');
    else if (j.state === 'failed') d.notify('error', `The dream render stopped: ${j.message}`);
  };
  const follow = (j: RenderJobView | null, watch: boolean) => {
    job = j;
    clearInterval(timer);
    if (j?.state === 'running') { watched ||= watch; timer = window.setInterval(() => void poll(), 2000); }
    else if (j) finished(j);
    refresh();
  };
  const poll = async () => {
    if (!job) return;
    try {
      const r = await fetch(`${base}/api/render/jobs/${encodeURIComponent(job.id)}`, { cache: 'no-store' });
      if (r.ok) follow((await r.json()) as RenderJobView, false);
    } catch { /* the dev server restarts: try again next tick */ }
  };

  const start = async (from: number | null) => {
    const show = d.store.state.show;
    if (!show || starting) return;
    const qs = new URLSearchParams({ app: 'dream' });
    if (from !== null) qs.set('from', from.toFixed(3));
    starting = true; refresh();
    try {
      const r = await fetch(`${base}/api/render/${encodeURIComponent(show.id)}?${qs}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(show),
      });
      const body = (await r.json().catch(() => ({}))) as { job?: RenderJobView; error?: string };
      if (r.status === 409) {
        d.notify('warn', 'A render is already running: one at a time.');
        const now = await fetch(`${base}/api/render/jobs`, { cache: 'no-store' }).then((x) => x.json() as Promise<{ job: RenderJobView | null }>);
        follow(now.job, true);
      } else if (!r.ok || !body.job) d.notify('error', `The dream render did not start: ${body.error ?? `${r.status} ${r.statusText}`}`);
      else follow(body.job, true);
    } catch (e) {
      d.notify('error', `The dream render did not start: ${(e as Error).message}`);
    } finally { starting = false; refresh(); }
  };
  for (const b of go) b.addEventListener('click', () => void start(b.dataset.go === 'here' ? d.player.time : null));
  cancel.addEventListener('click', async () => {
    if (!job) return;
    watched = false;
    const r = await fetch(`${base}/api/render/jobs/${encodeURIComponent(job.id)}`, { method: 'DELETE' }).catch(() => null);
    if (r?.ok) follow((await r.json()) as RenderJobView, false);
  });

  const open = (on: boolean) => {
    menu.hidden = !on;
    btn.setAttribute('aria-expanded', String(on));
    if (on) refresh();
  };
  btn.addEventListener('click', () => open(menu.hidden));
  document.addEventListener('pointerdown', (e) => { if (!menu.hidden && !wrap.contains(e.target as Node)) open(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { e.preventDefault(); e.stopPropagation(); open(false); btn.focus(); } }, true);
  refresh();

  // The dev API's render jobs: the buttons show only when it answers (also gives back a render still running from before a reload).
  (async () => {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 1500);
    try {
      const r = await fetch(`${base}/api/render/jobs`, { cache: 'no-store', signal: ctl.signal });
      if (!r.ok) return;
      const body = (await r.json()) as { job?: RenderJobView | null };
      if (!('job' in body)) return;
      section.hidden = false;
      follow(body.job ?? null, true);
    } catch { /* no dev server: the command only */ } finally { clearTimeout(t); }
  })();
}
