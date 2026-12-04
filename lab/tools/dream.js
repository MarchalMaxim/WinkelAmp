// The dream: a clip of this widget draws nothing. The studio's sidecar (npm run dream) dreams over the stage with a
// one-step diffusion model, told the clip's world (its text) and how far to wander by these knobs; the clip's
// region says where, its intensity curve how far. Only the studio and the render read it, so the lab never lists it.
TOOLS.push({
  id: 'dream', name: 'Dream',
  blurb: 'A dream over the stage: the show is seen again by a model that is told a world in words. Its notes deepen it, its region says where, its curve how far.',
  params: [
    { key: 'depth', label: 'how far it wanders', min: 0.35, max: 0.95, value: 0.62, drive: '+hit',
      hint: 'How far the model may leave the show. Left: the show with a dream glaze. Right: its own picture. Attacks push it right.',
      icon: (g, v, w, h) => ICON.of.blur('square', ICON.gold)(g, v, w, h) },
    { key: 'glue', label: 'how much it holds on', min: 0, max: 0.8, value: 0.4, perNote: false,
      hint: 'How much of the last dream goes back in. Left: each moment dreams fresh. Right: it sticks to its own look.',
      icon: (g, v, w, h) => ICON.of.time(ICON.gold)(g, v, w, h) },
    { key: 'follow', label: 'how fast it follows', min: 0, max: 1, value: 0.45, perNote: false,
      hint: 'How fast the dream catches up with the show. Left: it lags and smears. Right: it keeps up.',
      icon: (g, v, w, h) => ICON.of.speed(ICON.gold)(g, v, w, h) },
    { key: 'drift', label: 'how fast it drifts', min: 0, max: 1, value: 0.1, drive: '+loud',
      hint: 'How fast the dream turns on itself even in a held chord. Left: still. Right: it churns. Loud music pushes it right.',
      icon: (g, v, w, h) => ICON.of.speed(ICON.gold)(g, v, w, h) },
    { key: 'through', label: 'how much of the show shows through', min: 0, max: 1, value: 0, perNote: false,
      hint: 'How much of the crisp show sits on top of the dream, where it is lit. Left: only the dream. Right: the show carries every attack.',
      icon: (g, v, w, h) => ICON.of.size('square', ICON.gold)(g, v, w, h) },
    { key: 'land', label: 'how hard hits land', min: 0, max: 1, value: 0.5, perNote: false,
      hint: 'Where something is newly lit, how fast the dream takes it in. Left: hits blur into the dream. Right: each hit lands at once, then settles.',
      icon: (g, v, w, h) => ICON.of.speed(ICON.gold)(g, v, w, h) },
    { key: 'presence', label: 'how present', min: 0, max: 1, value: 1,
      hint: 'How much of the dream there is. Left: the show as drawn. Right: the whole dream.',
      icon: (g, v, w, h) => ICON.much(g, v, w, h) },
  ],
  reset() {},
  onChord() {},
  frame() {},
});
