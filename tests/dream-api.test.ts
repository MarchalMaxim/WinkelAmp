/// <reference types="node" />
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { apiMiddleware, renderLine, type RenderChild } from '../scripts/studio-api';
import { canonicalShow, type Show } from '../src/studio/show/show';

const tmp = mkdtempSync(join(tmpdir(), 'wa-dream-api-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const songs = join(tmp, 'songs'), shows = join(tmp, 'shows'), dreams = join(tmp, 'dreams');
mkdirSync(join(songs, 'demo'), { recursive: true }); mkdirSync(shows);   // dreams/ is made by the first write

const PACK = {
  version: 1, id: 'demo', title: 'Demo song', audio: 'audio.wav', duration: 30,
  source: { name: 'demo.wav', bytes: 10, sha1: 'a'.repeat(40) },
  notes: [[1, 2, 60, 80], [2, 3, 64, 90]], notesFrom: 'file', transcriber: null,
  quality: { onsetCoverage: 1, notesPerMinute: 4, warnings: [] },
  sections: [{ start: 0, end: 30, novelty: 0 }], beats: [], loudness: { hop: 0.1, values: new Array(300).fill(0.1) },
  harmony: [], made: { by: 'ingest', at: '2026-10-31T00:00:00.000Z' },
};
writeFileSync(join(songs, 'demo', 'pack.json'), JSON.stringify(PACK));

class FakeChild extends EventEmitter implements RenderChild {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  kill(): boolean { setTimeout(() => this.emit('close', null), 0); return true; }
}
const spawned: { args: string[]; env: Record<string, string>; child: FakeChild }[] = [];
const mw = apiMiddleware({ songs, shows }, {
  spawnRender: (args, env) => { const child = new FakeChild(); spawned.push({ args, env, child }); return child; },
});

interface Res { status: number; body: Buffer }
function call(method: string, url: string, body?: string): Promise<Res> {
  return new Promise((resolve) => {
    const req = Object.assign(new EventEmitter(), { method, url, headers: {} as Record<string, string>, socket: { remoteAddress: '127.0.0.1' } });
    const chunks: Buffer[] = [];
    const res = {
      statusCode: 200, headers: {} as Record<string, string | number>,
      setHeader(k: string, v: string | number) { this.headers[k.toLowerCase()] = v; },
      writeHead(code: number) { this.statusCode = code; return this; },
      write(c: string | Buffer) { chunks.push(Buffer.from(c)); return true; },
      end(c?: string | Buffer) { if (c) chunks.push(Buffer.from(c)); resolve({ status: this.statusCode, body: Buffer.concat(chunks) }); },
      on() { return this; }, once() { return this; }, emit() { return true; },
    };
    mw(req as never, res as never, () => resolve({ status: 0, body: Buffer.alloc(0) }));
    setTimeout(() => { if (body !== undefined) req.emit('data', Buffer.from(body)); req.emit('end'); }, 0);
  });
}
const json = (r: Res) => JSON.parse(r.body.toString('utf8'));
/** Ends the running job, so the next POST is not a 409. */
const finish = () => { spawned.at(-1)!.child.emit('close', 0); return new Promise((r) => setTimeout(r, 5)); };

const SHOW: Show = { version: 3, id: 'demo', song: 'demo', clips: [{ id: 'c1', start: 0, end: 12, track: 0, widget: 'squares' }] };

describe('/api/dreams', () => {
  it('PUT /api/dreams/<id> writes dreams/<id>.json and not shows/<id>.json', async () => {
    expect((await call('PUT', '/api/dreams/demo', canonicalShow(SHOW))).status).toBe(204);
    expect(existsSync(join(dreams, 'demo.json'))).toBe(true);
    expect(existsSync(join(shows, 'demo.json'))).toBe(false);
    const r = await call('GET', '/api/dreams/demo');
    expect(r.status).toBe(200);
    expect(json(r).id).toBe('demo');
  });

  it('GET /api/dreams/<id> is 404 when only shows/<id>.json exists', async () => {
    writeFileSync(join(shows, 'other.json'), canonicalShow({ ...SHOW, id: 'other' }));
    const r = await call('GET', '/api/dreams/other');
    expect(r.status).toBe(404);
    expect(json(r).error).toBe('no dreams/other.json');
    expect((await call('GET', '/api/shows/other')).status).toBe(200);
  });

  it('PUT /api/dreams/<id> refuses an unknown widget like /api/shows does', async () => {
    const bad = canonicalShow({ ...SHOW, clips: [{ ...SHOW.clips[0], widget: 'no-such-widget' }] });
    const a = await call('PUT', '/api/dreams/demo', bad), b = await call('PUT', '/api/shows/demo', bad);
    expect(a.status).toBe(400);
    expect(b.status).toBe(400);
    expect(json(a)).toEqual(json(b));
  });

  it('/api/dreams/<id>/description round-trips into dreams/', async () => {
    expect((await call('PUT', '/api/dreams/demo/description', 'a dream, in words')).status).toBe(204);
    expect(readFileSync(join(dreams, 'demo.description.md'), 'utf8')).toBe('a dream, in words');
    expect(existsSync(join(shows, 'demo.description.md'))).toBe(false);
    expect((await call('GET', '/api/dreams/demo/description')).body.toString()).toBe('a dream, in words');
  });

  it('GET /api/songs reports hasDream from the dreams folder, hasShow from shows', async () => {
    const entry = () => call('GET', '/api/songs').then((r) => json(r).songs.find((s: { id: string }) => s.id === 'demo'));
    expect(await entry()).toMatchObject({ hasShow: false, hasDream: true });
    writeFileSync(join(shows, 'demo.json'), canonicalShow(SHOW));
    expect(await entry()).toMatchObject({ hasShow: true, hasDream: true });
    rmSync(join(dreams, 'demo.json'));
    const e = await entry();
    expect(e.hasShow).toBe(true);
    expect(e.hasDream).toBeFalsy();
    rmSync(join(shows, 'demo.json'));
  });
});

describe('POST /api/render?app=dream', () => {
  it('spawns --dream-only --fps 30 --scale 1 on dreams/<id>.json with WINKELAMP_DREAMS', async () => {
    writeFileSync(join(dreams, 'demo.json'), canonicalShow(SHOW));
    expect((await call('POST', '/api/render/demo?app=dream')).status).toBe(202);
    const s = spawned.at(-1)!;
    expect(s.args).toEqual([join(dreams, 'demo.json'), '--scale', '1', '--dream-only', '--fps', '30']);
    expect(s.env.WINKELAMP_DREAMS).toBe(dreams);
    await finish();
  });

  it('a bad ?model is 400; sd-turbo passes --dream-model sd-turbo', async () => {
    const n = spawned.length;
    expect((await call('POST', '/api/render/demo?app=dream&model=bogus')).status).toBe(400);
    expect(spawned).toHaveLength(n);
    expect((await call('POST', '/api/render/demo?app=dream&model=sd-turbo')).status).toBe(202);
    const a = spawned.at(-1)!.args;
    expect(a[a.indexOf('--dream-model') + 1]).toBe('sd-turbo');
    await finish();
  });

  it('a dream part render goes to renders/dreams/<id>-<from>-<to>', async () => {
    expect((await call('POST', '/api/render/demo?app=dream&from=10&to=20')).status).toBe(202);
    const a = spawned.at(-1)!.args, out = a[a.indexOf('--out') + 1].replace(/\\/g, '/');
    expect(out.endsWith('/renders/dreams/demo-10-20')).toBe(true);
    await finish();
  });

  it('without app it is unchanged: no --dream-only, scale 2, the shows file, no WINKELAMP_DREAMS', async () => {
    writeFileSync(join(shows, 'demo.json'), canonicalShow(SHOW));
    expect((await call('POST', '/api/render/demo')).status).toBe(202);
    const s = spawned.at(-1)!;
    expect(s.args).toEqual([join(shows, 'demo.json'), '--scale', '2']);
    expect(s.env).toEqual({ WINKELAMP_SONGS: songs, WINKELAMP_SHOWS: shows });
    await finish();
  });

  it('weights a dream job: the frames are the first fifth, the dream pass the rest', async () => {
    expect((await call('POST', '/api/render/demo?app=dream')).status).toBe(202);
    const c = spawned.at(-1)!.child;
    c.stdout.emit('data', '  0:05 of 0:10: 150/300 frames (50 %), 2.00 s per video second, about 0:05 left\n');
    expect(json(await call('GET', '/api/render/jobs')).job.progress).toBeCloseTo(0.1);
    c.stdout.emit('data', 'dream frame 150/300  12.0 fps  ETA 12 s  (150 dreamt)\n');
    const j = json(await call('GET', '/api/render/jobs')).job;
    expect(j.progress).toBeCloseTo(0.6);
    expect(j.eta).toBeGreaterThan(0);
    c.stdout.emit('data', 'pulse → /r/dreams/demo.pulse.mp4 (3 MB)\n');
    expect(json(await call('GET', '/api/render/jobs')).job.files).toEqual(['/r/dreams/demo.pulse.mp4']);
    await finish();
  });

  it('an old-studio job ignores dream lines for progress', async () => {
    expect((await call('POST', '/api/render/demo')).status).toBe(202);
    const c = spawned.at(-1)!.child;
    c.stdout.emit('data', '  0:10 of 0:10: 300/300 frames (100 %), 2.00 s per video second, about 0:00 left\n');
    c.stdout.emit('data', 'dream frame 1/300  12.0 fps  ETA 25 s  (1 dreamt)\n');
    expect(json(await call('GET', '/api/render/jobs')).job.progress).toBeCloseTo(1);
    await finish();
  });
});

describe('renderLine', () => {
  it('reads pulse → x (3 MB) and the dream frame line', () => {
    expect(renderLine('pulse → /r/demo.pulse.mp4 (3 MB)')).toEqual({ file: { kind: 'pulse', path: '/r/demo.pulse.mp4' } });
    expect(renderLine('dream frame 300/1800  12.0 fps  ETA 125 s  (300 dreamt)')).toEqual({ dream: { done: 300, n: 1800 }, left: 125 });
  });
});
