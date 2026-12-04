// The file names of a dream studio render (render-show --dream-only). Pure: tested in tests/dream-only-names.test.ts.
//
// What is seen is the dream alone (black where no mood plays): <stem>.mp4. The hidden pulse it dreams over keeps the master's
// own extension, <stem>.pulse.<ext>; the plan, the sight video, the share copy and the sheet sit beside them.
import path from 'node:path';

/** root: the repo; id: the show's; out: --out (with or without an extension); ext: the master's own ('.mp4' or '.mov'). */
export function dreamOnlyNames({ root, id, out, ext = '.mp4' }) {
  const stem = out ? path.resolve(out).replace(/\.[^./\\]+$/, '') : path.join(root, 'renders', 'dreams', id);
  const pulseExt = out && path.extname(out) ? path.extname(out) : ext;
  return {
    stem,
    pulse: `${stem}.pulse${pulseExt}`,
    dream: `${stem}.mp4`,
    plan: `${stem}.dream.jsonl`,
    sight: `${stem}.sight.mp4`,
    share: `${stem}-share.mp4`,
    sheet: `${stem}-sheet.png`,
  };
}
