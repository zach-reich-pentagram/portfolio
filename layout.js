// The logic behind the page, with no DOM in it, so `node check.mjs` can test it.

// A repeatable random number in [0, 1) for a seed and a key. Sliders re-pack with the same
// numbers, so the grid changes shape as they move rather than reshuffling; a refresh picks a new seed.
export function noise(seed, key) {
  let h = 2166136261 ^ seed;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  h ^= h >>> 15; h = Math.imul(h, 2246822519);
  h ^= h >>> 13; h = Math.imul(h, 3266489917);
  h ^= h >>> 16;
  return (h >>> 0) / 2 ** 32;
}

// On Instagram the first line is the title and everything after it is the description.
export function parseCaption(caption = '') {
  const [title = '', ...rest] = caption.trim().split(/\r?\n/);
  return { title: title.trim(), desc: rest.join('\n').trim() };
}

// A carousel's caption can hold one caption per frame, in order, each starting with the same title
// line. A paragraph (split by blank lines) that repeats the title starts the next frame's; one that
// doesn't (an UPDATE, say) belongs to the caption before it. Instagram cuts captions at 2,200
// characters, so later frames can be left without one: they show the title alone. A caption with
// the title only once is shared by every frame.
export function frameCaptions(caption = '', frames = 1) {
  const blocks = caption.trim().split(/\r?\n\s*\r?\n/).map(b => b.trim()).filter(Boolean);
  const first = b => b.split(/\r?\n/)[0].trim(), groups = [];
  for (const b of blocks) groups.length && first(b) !== first(blocks[0]) ? groups[groups.length - 1] += '\n\n' + b : groups.push(b);
  if (frames < 2 || groups.length < 2) return Array.from({ length: frames }, () => parseCaption(caption));
  return Array.from({ length: frames }, (_, i) => groups[i] ? parseCaption(groups[i]) : { title: first(blocks[0]), desc: '' });
}

// Text to pieces of plain text and links: [label](https://…), or a bare URL. Only http(s) and
// mailto become links, and the page builds them as DOM nodes, so a caption can't inject anything.
export function parseRich(text = '') {
  const re = /\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)|(https?:\/\/[^\s<]*[^\s<.,;:!?)\]])/g;
  const out = [];
  let at = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    out.push({ text: m[1] ?? m[3], href: m[2] ?? m[3] });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

// The order frames are offered to the grid. Posts are ranked by the chosen order. In random order
// each frame's place blends its post's rank with a place of its own: all its own at grouping 0, so
// frames of one post land no nearer each other than any two frames, all the post's at 1. For newest
// and A–Z a post's first frame stays put, so those read strictly from the top, and only its other
// frames drift, by up to a quarter of the list.
export function sequence(posts, { order = 'random', group = 0, seed = 1 }) {
  const ranked = [...posts];
  if (order === 'chronological') ranked.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
  else if (order === 'alphabetical') ranked.sort((a, b) => (a.title || '￿').localeCompare(b.title || '￿'));
  else ranked.sort((a, b) => noise(seed, 'post' + a.id) - noise(seed, 'post' + b.id));
  const ordered = order !== 'random', n = ranked.length;
  const place = (rank, j, u) => ordered ? rank + (j ? (1 - group) * Math.max(1, n / 4) * u : 0) : group * rank + (1 - group) * n * u;
  return ranked
    .flatMap((p, rank) => p.frames.map((f, j) => ({ f, key: place(rank, j, noise(seed, 'order' + f.id)) + j * 1e-4 })))
    .sort((a, b) => a.key - b.key)
    .map(x => x.f);
}

const CELL = 24;  // px: the rough grid, fine enough that frame sizes don't fall into steps

// How far a slot is from a rectangle, in cells
const away = (t, c, r) => Math.hypot(Math.max(t.x - c, 0, c - (t.x + t.w - 1)), Math.max(t.y - r, 0, r - (t.y + t.h - 1)));

// The arrangement: a rough bento on a grid. Each frame goes in the highest, leftmost free cell, so
// frames interlock with no rows or columns running through. This only decides who touches whom;
// measure() below works out the true sizes.
function arrange(frames, { cols, size, irr, group, space = 0, seed, maxRows, min, unitPx = 1, fitSteer = 1 }) {
  const asks = f => f.width && f.width * (f.fit ? fitSteer : 1);   // px: the width a frame asks for, if any
  const sky = new Array(cols).fill(0), left = [...frames], tiles = [], placed = new Map();
  let blanks = 0;
  const chance = 1 - (1 - space) ** 3;   // posts only stand clear near certainty, so the slider's middle reaches there
  const unit = size / 6;   // a sixth of an average frame: how far apart is near depends on how big frames are
  const near = group * 2 * unit, hold = group > 0 ? (1 - group) ** 2 * cols * 2 + 3 * unit : Infinity;   // in cells
  while (left.length) {
    let r = Math.min(...sky), c = sky.indexOf(r), run = 1;
    while (c + run < cols && sky[c + run] === r) run++;

    // A frame whose post is already on the grid and touches this slot goes here. One whose post is
    // too far off waits for a nearer slot; otherwise the next frame in line goes.
    // Negative space: a slot against a frame, beside it or under it, gets a blank instead, `space`
    // of the time. Blanks are packed like frames but never drawn, so posts stand apart.
    const against = tiles.some(t => !t.f.blank && (((t.x + t.w === c || t.x === c + run) && t.y <= r && t.y + t.h > r) || (t.y + t.h === r && t.x < c + run && t.x + t.w > c)));
    let f;
    const blank = () => ({ id: 'blank' + blanks, post: {}, aspect: 2 ** (2 * noise(seed, 'blank' + blanks++) - 1), blank: true });
    if (against && blanks < 6 * frames.length && noise(seed, 'space' + tiles.length) < chance) {
      f = blank();
    } else {
      let nearest = Infinity, closest = 0, first = -1;
      left.forEach((f, i) => {
        const d = group > 0 ? Math.min(Infinity, ...(placed.get(f.post) || []).map(t => away(t, c, r))) : Infinity;
        if (d < nearest) { nearest = d; closest = i; }
        if (first < 0 && (d === Infinity || d <= hold)) first = i;
      });
      let pick = nearest <= near ? closest : first >= 0 ? first : closest;
      // A frame that asked for a width waits for a slot near that wide: something else goes here, or,
      // with nothing else left, empty space, until a wide enough slot comes up.
      const waits = asks(left[pick]) && run * unitPx < asks(left[pick]) * 0.8;
      if (waits && left.length > 1) pick = pick ? 0 : 1;
      f = waits && left.length === 1 && blanks < 6 * frames.length ? { ...blank(), wait: true } : left.splice(pick, 1)[0];
    }

    // Up to 10× either way, weighted towards small so a few large frames stand among many little ones.
    // The range is worked out under this frame's height limit, or the limit would flatten every
    // tall frame to one size and leave Irregularity nothing to do.
    const cap = maxRows * f.aspect, centre = Math.min(size, cap * 0.7);
    // Limits apply after the pick: applied to the range, the two ends stop moving and Scale goes dead.
    const chosen = f.width ? asks(f) / unitPx : centre * 10 ** (irr * (2 * noise(seed, 'size' + f.id) ** 1.8 - 1));   // f.width: a frame that asks for its width, in px
    const want = asks(f) ? Math.max(min, chosen) : Math.max(min, Math.min(chosen, Math.max(min, cap * (1 + 0.25 * irr))));

    // A big frame needs a wide slot, and exact heights rarely line up to leave one. So the frames
    // along this slot's top are drawn down to a neighbour close by: only on the grid, as the true
    // sizes are solved afterwards. Without this the columns only ever split, and everything shrinks.
    for (const reach = irr * want * 0.6; run < want;) {
      const lh = c > 0 ? sky[c - 1] : Infinity, rh = c + run < cols ? sky[c + run] : Infinity, to = Math.min(lh, rh);
      if (to - r > reach) break;
      // only frames that end along exactly this slot can be drawn down
      const above = tiles.filter(t => t.y + t.h === r && t.x < c + run && t.x + t.w > c);
      if (above.reduce((n, t) => n + t.w, 0) !== run || above.some(t => t.x < c || t.x + t.w > c + run)) break;
      if (sky.every((h, i) => h === to || (i >= c && i < c + run))) break;    // never level the whole page into a row
      for (const t of above) t.h = to - t.y;
      for (let i = c; i < c + run; i++) sky[i] = to;
      r = to;
      while (c > 0 && sky[c - 1] === r) { c--; run++; }
      while (c + run < cols && sky[c + run] === r) run++;
    }
    let w = Math.max(min, Math.min(run, Math.round(want)));
    if (run - w < min) w = run;    // never leave a gap too narrow for anything to fit
    const h = Math.min(Math.max(min, Math.round(w / f.aspect)), Math.max(min, maxRows));

    const t = { f, x: c, y: r, w, h };
    tiles.push(t);
    (placed.get(f.post) || placed.set(f.post, []).get(f.post)).push(t);
    for (let i = c; i < c + w; i++) sky[i] = r + h;
  }
  // Square off the foot, on the grid only: the true sizes come out flush whatever happens here
  const line = Math.max(Math.round(sky.reduce((a, b) => a + b, 0) / cols), ...tiles.map(t => t.y + min));
  for (const t of tiles) if (t.y + t.h > line) t.h = line - t.y;
  const rows = Math.max(...tiles.map(t => t.y + t.h)), used = new Uint8Array(cols * rows);
  const mark = t => { for (let y = t.y; y < t.y + t.h; y++) used.fill(1, t.x + y * cols, t.x + t.w + y * cols); };
  tiles.forEach(mark);
  const free = (x0, x1, y0, y1) => {
    if (x0 < 0 || x1 > cols || y1 > rows) return false;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (used[x + y * cols]) return false;
    return true;
  };
  for (let moved = true; moved;) {
    moved = false;
    for (const t of tiles) {
      if (free(t.x, t.x + t.w, t.y + t.h, t.y + t.h + 1)) { t.h++; mark(t); moved = true; }
      if (free(t.x - 1, t.x, t.y, t.y + t.h)) { t.x--; t.w++; mark(t); moved = true; }
      if (free(t.x + t.w, t.x + t.w + 1, t.y, t.y + t.h)) { t.w++; mark(t); moved = true; }
    }
  }
  return { tiles, rows };
}

// A frame's height limit: about a window, but growing with Scale past 100%, or a tall frame
// would hit the limit there and the slider would go on moving with nothing left to change.
export const maxFrameHeight = (scale, windowH) => windowH * 0.92 * Math.max(1, scale / 100);

// The true sizes. Any arrangement of rectangles with set shapes has exactly one solution, the same
// sums as squaring the square: each horizontal seam is a node whose height is unknown, a frame
// carries its width across the seams above and below it (w = aspect × h), and what a seam takes in
// from above it passes on below. So every frame keeps its picture's shape exactly and the edges
// all come out flush, with no cropping and no holes.
function measure({ tiles, rows }, cols, width, gap) {
  // seams: runs of columns along a grid line where a frame ends or starts
  const seams = new Map();
  let count = 1;    // 0 is the top of the page
  const seamAt = new Map();
  const lines = new Map();
  const touch = (y, t) => { const l = lines.get(y) || lines.set(y, new Uint8Array(cols)).get(y); l.fill(1, t.x, t.x + t.w); };
  for (const t of tiles) { touch(t.y, t); touch(t.y + t.h, t); }
  for (const [y, l] of lines) for (let c = 0; c < cols; c++) {
    if (!l[c]) continue;
    const id = y === 0 ? 0 : c && l[c - 1] ? seamAt.get(y * cols + c - 1) : count++;
    seamAt.set(y * cols + c, id);
  }
  const top = t => seamAt.get(t.y * cols + t.x), bottom = t => seamAt.get((t.y + t.h) * cols + t.x);
  const foot = seamAt.get(rows * cols);

  // one line for each seam but the top: what comes in equals what goes out. A frame's full width,
  // its gap included, is aspect × (drop − gap) + gap. The foot's line is that it all adds up to the page.
  const n = count - 1, m = Array.from({ length: n }, () => new Float64Array(n + 1));
  const add = (row, t, sign) => {
    const a = t.f.aspect, s = top(t), e = bottom(t);
    if (e) m[row][e - 1] += sign * a;
    if (s) m[row][s - 1] -= sign * a;
    m[row][n] -= sign * gap * (1 - a);
  };
  for (const t of tiles) {
    const s = top(t), e = bottom(t);
    add(e - 1, t, 1);
    if (s) add(s - 1, t, -1);
  }
  m[foot - 1][n] += width + gap;
  // Gaussian elimination with pivoting
  for (let i = 0; i < n; i++) {
    let best = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(m[r][i]) > Math.abs(m[best][i])) best = r;
    [m[i], m[best]] = [m[best], m[i]];
    for (let r = 0; r < n; r++) {
      if (r === i || !m[r][i]) continue;
      const k = m[r][i] / m[i][i];
      for (let c = i; c <= n; c++) m[r][c] -= k * m[i][c];
    }
  }
  const at = id => id ? m[id - 1][n] / m[id - 1][id - 1] : 0;

  // Each frame sits against the one to its left
  const out = [...tiles].sort((a, b) => a.x - b.x).map(g => ({ g, f: g.f, y: at(top(g)), h: at(bottom(g)) - at(top(g)) - gap }));
  for (const t of out) {
    t.w = t.f.aspect * t.h;
    const by = t.g.x && out.find(o => o.x !== undefined && o.g.x + o.g.w === t.g.x && o.g.y < t.g.y + t.g.h && t.g.y < o.g.y + o.g.h);
    t.x = by ? by.x + by.w + gap : 0;
  }
  // a seam right across the page would read as a row
  const rowed = [...lines].filter(([y, l]) => y && y !== rows && l.every(Boolean)).length;
  return { tiles: out.map(({ f, x, y, w, h }) => ({ f, x, y, w, h })), height: at(foot) - gap, rowed };
}

// The size of the rough grid follows the frame size asked for. An arrangement can solve to a frame
// narrower than `min`, or have a seam right across; the next seed's sizes usually don't, so the
// best of a few is kept.
export function pack(frames, { width, gap = 0, base, irr = 0, group = 0, space = 0, seed = 1, maxH = Infinity, min = 1, tries = 24 }) {
  const cols = Math.max(6, Math.round((width + gap) / CELL)), u = (width + gap) / cols;
  const cells = Math.max(2, Math.ceil(min / u));
  // What Scale promises: frames' average area grows with its square, which fixes the page's height.
  // An arrangement's true sizes depend on who touches whom, so the size handed to arrange() is
  // steered towards that height from one try to the next. 0.6 sets how big 100% looks.
  const target = 0.6 * frames.reduce((sum, f) => sum + base * base / f.aspect, 0) / width;
  let best = null, score = -Infinity, steer = 1, fitSteer = 1;
  for (let i = 0; i < tries; i++) {
    const done = measure(arrange(frames, { cols, size: steer * base / u, irr: i ? Math.max(irr, 0.1) : irr, group, space, seed: seed + i, unitPx: u, min: cells, maxRows: Math.floor(maxH / u), fitSteer }), cols, width, gap);
    const narrow = Math.min(...done.tiles.map(t => t.w));
    const tall = Math.max(...done.tiles.map(t => t.h)) / maxH - 1.25;  // the solve can grow a frame past its limit
    // Four corners meeting at a point can, very rarely, solve to frames that overlap or vanish: never use those
    const clash = narrow <= 0 || done.tiles.some((a, j) => done.tiles.some((b, k) => k > j && Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) + gap > 1e-6 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) + gap > 1e-6));
    // Scale is about the posts, so blanks' share of the page doesn't count towards its height
    const area = ts => ts.reduce((a, t) => a + t.w * t.h, 0);
    const posts = done.height * area(done.tiles.filter(t => !t.f.blank)) / area(done.tiles);
    const off = Math.abs(Math.log(posts / target));
    // a frame that asked for a width should get at least that, and not far more
    // f.fit (a clicked frame): either way hurts the same, as focusOn() stretches the rest to make up the difference
    const asked = done.tiles.reduce((p, t) => !t.f.width ? p : t.f.fit ? p + Math.abs(Math.log(t.f.width / t.w)) * 100 : p + Math.max(0, Math.log(t.f.width / t.w)) * 100 + Math.max(0, Math.log(t.w / t.f.width) - 0.7) * 10, 0);   // narrower hurts; much wider, a little
    const holes = done.tiles.filter(t => t.f.wait).length * 20;   // space left while a wide frame waited: holes nobody asked for
    const s = (clash ? -1e9 : 0) + (Math.min(narrow, min) - min) * 100 - done.rowed - Math.max(0, tall) * 10 - Math.max(0, off - 0.1) * 50 - asked - holes;    // a frame's width comes first
    if (s > score) { best = done; score = s; }
    if (s === 0) break;
    steer = Math.min(8, Math.max(1 / 8, steer * Math.sqrt(target / posts)));
    const fit = done.tiles.find(t => t.f.fit);   // a clicked frame's width is steered the same way
    if (fit) fitSteer = Math.min(4, Math.max(1 / 4, fitSteer * Math.sqrt(fit.f.width / fit.w)));
  }
  return best;
}

// A clicked frame at exactly the size asked for (w × h). The bento comes close but can't be exact, as
// every frame's size follows from the page's width, so the rest is made up by stretching: the band of
// rows the frame spans grows or shrinks to its height, pushing everything below down or up, and the
// columns either side share out the change in its width. Every edge stays flush; frames in that band
// or those columns crop a little (they're drawn with object-fit: cover). Too big a change in width
// would squeeze the columns beside it to nothing, so then only the height is made exact.
export function focusOn(tiles, height, f, w, h, width) {
  const t = tiles.find(t => t.f === f);
  if (!t) return { tiles, height };
  const out = width - t.w, kx = out > 1 ? (width - w) / out : 0, ok = kx >= 0.5;
  const nw = ok ? w : t.w, nx = ok ? t.x * kx : t.x;
  const mapX = v => v <= t.x ? v * (nx / t.x || 0) : v >= t.x + t.w ? nx + nw + (v - t.x - t.w) * ((width - nx - nw) / (width - t.x - t.w) || 0) : nx + (v - t.x) * nw / t.w;
  const mapY = v => v <= t.y ? v : v >= t.y + t.h ? v + h - t.h : t.y + (v - t.y) * h / t.h;
  return {
    tiles: tiles.map(o => {
      const x = mapX(o.x), y = mapY(o.y);
      return { ...o, x, y, w: mapX(o.x + o.w) - x, h: mapY(o.y + o.h) - y };
    }),
    height: height + h - t.h,
  };
}

// The bento with frame f as tall as h px, or as wide as the page if that's less. A frame that wide
// gets a band of its own, the frames before it packed above and those after it below; anything
// narrower asks the bento for its width, and focusOn() makes the size exact.
export function packFocus(frames, opts, f, h, near = {}) {
  // near: { x, y }, where on the page the frame's centre should land: x where it stood, y the middle of
  // the window, so it grows in place and the page needs next to no scroll.
  const W = opts.width, gap = opts.gap ?? 0, w = Math.min(W, f.aspect * h), wide = w >= W - 0.5;
  h = w / f.aspect;
  const rest = frames.filter(x => x !== f), n = rest.length, step = Math.max(2, Math.round(n / 16));
  const crop = r => r.tiles.reduce((m, t) => t.f.blank ? m + (t.f.wait ? 1 : 0) : Math.max(m, Math.abs(Math.log(t.w / t.h / t.f.aspect))), 0);
  const centre = r => { const t = r.tiles.find(t => t.f === f); return [t.x + t.w / 2, t.y + t.h / 2]; };
  // x as near where it stood as the page's edges allow; drift the edges force costs nothing
  const nx = near.x == null ? null : Math.min(Math.max(near.x, w / 2), W - w / 2);
  const score = r => {
    const [x, y] = centre(r);
    const c = crop(r);   // past a third, cropping costs far more: no scroll saved is worth a squashed post
    return c + 10 * Math.max(0, c - 0.3) + (nx == null ? 0 : 2 * Math.abs(x - nx) / W) + (near.y == null ? 0 : 4 * Math.abs(y - near.y) / h);
  };
  const mirror = r => ({ ...r, tiles: r.tiles.map(t => ({ ...t, x: W - t.x - t.w })) });
  const part = (fs, seed) => fs.length ? pack(fs, { ...opts, seed }) : null;
  // The frame goes in at place i of the rest. Narrower than the page, it's packed with the others and
  // the rows and columns round it stretch to make it exact; as wide as the page, it gets a band of its
  // own between what comes before it and what comes after.
  const build = (i, seed) => {
    if (!wide) {
      const order = [...rest]; order.splice(i, 0, f);
      const p = pack(order, { ...opts, seed, tries: 8 });   // fewer each, so more places get tried
      return focusOn(p.tiles, p.height, f, w, h, W);
    }
    const above = part(rest.slice(0, i), seed), below = part(rest.slice(i), seed + 1);
    const y = above ? above.height + gap : 0, under = y + h + gap;
    return {
      tiles: [...above?.tiles ?? [], { f, x: 0, y, w, h }, ...(below?.tiles ?? []).map(t => ({ ...t, y: t.y + under }))],
      height: below ? under + below.height : y + h,
    };
  };
  // Its place in the order sets how far down it lands, about evenly, so the place is searched for like
  // a root: each try narrows the range of places between one that landed too high and one too low, and
  // aims at where the middle of the window falls between them. Where it lands also jumps about with the
  // seed, so a place already tried gets the next seed, then the nearest place not yet tried. Each try
  // is also scored mirrored, which costs nothing.
  let best = null, worst = Infinity, i = frames.indexOf(f), lo = [0, -Infinity], hi = [n, Infinity];
  const SEEDS = 4, tried = new Set(), start = performance.now();   // ponytail: a time budget; a slow machine gets fewer tries
  const untried = i => {
    for (let d = 0; d <= n; d++) for (const j of [i - d, i + d]) for (let s = 0; s < SEEDS; s++) if (j >= 0 && j <= n && !tried.has(j * SEEDS + s)) return [j, s];
  };
  if (!wide) { f.width = w; f.fit = true; }
  for (let k = 0; k < 60 && worst > 0.1 && performance.now() - start < 150; k++) {
    const next = untried(i);
    if (!next) break;
    const [j, s] = next;
    tried.add(j * SEEDS + s);
    const r = build(j, opts.seed + s * 104729);
    for (const c of wide ? [r] : [r, mirror(r)]) {
      const v = score(c);
      if (v < worst) { best = c; worst = v; }
    }
    if (near.y == null) { i = Math.max(0, j - (s === SEEDS - 1 ? step : 0)); continue; }   // no target: earlier, for room
    const y = centre(r)[1];
    if (y < near.y) { if (j >= lo[0]) lo = [j, y]; } else if (j <= hi[0]) hi = [j, y];
    const a = lo[1] === -Infinity ? [0, 0] : lo, b = hi[1] === Infinity ? [n, r.height] : hi;
    i = Math.max(0, Math.min(n, Math.round(b[0] === a[0] ? a[0] : a[0] + (near.y - a[1]) / (b[1] - a[1] || 1) * (b[0] - a[0]))));
  }
  delete f.width; delete f.fit;
  return best;
}

// ---------- the hover card's colour
// Black or white, whichever has the higher contrast on this colour (WCAG; channels 0-255).
export function inkOn(rgb) {
  const [r, g, b] = rgb.map(v => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return (lum + 0.05) / 0.05 > 1.05 / (lum + 0.05) ? '#000' : '#fff';
}
// Any hue, saturated enough to stand apart from a grey page.
export function randomColour(rand = Math.random) {
  const h = rand() * 360, s = 0.6 + rand() * 0.4, l = 0.35 + rand() * 0.4;
  const rgb = [0, 8, 4].map(n => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  });
  return { bg: `rgb(${rgb})`, ink: inkOn(rgb) };
}
