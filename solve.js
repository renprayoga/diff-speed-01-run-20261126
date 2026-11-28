// solve.js — a faster drop-in for makefun-diff 1.0.0 (make.fun's own line diff).
//
// Strategy
// --------
// The reference spends its time in two places: it tokenises with string
// concatenation, and it runs Myers's search while allocating one linked-list
// node per step and per path, so the garbage collector does most of the work.
// This module keeps the exact same search — the same diagonals, the same
// deletion-wins tie-break, the same snake following, the same first path to
// reach both ends — but changes what the search runs on and what it stores:
//
//   1. Lines are interned to small integer ids (one Map, one pass over the
//      middle region only). Comparing two lines is then one integer compare,
//      and the repeated lines the generator emits (blank lines, closing
//      braces, boilerplate — about one line in four) intern once.
//   2. The search keeps its V arrays as Int32Arrays, one per edit distance
//      d, holding the furthest old-lines-consumed count per diagonal (or -1
//      for no path). No object is allocated per step or per path, so the
//      search is a tight loop over typed arrays and the collector stays out.
//   3. The edit script is recovered by walking those V arrays backwards from
//      the first (d, k) that reaches both ends, replaying the same tie-break
//      the forward search used, so the recovered script is the forward
//      search's own first path.
//   4. The common prefix and suffix are trimmed on the raw line strings
//      before interning, so the search only ever sees the lines that can
//      change, and the patch writer is the reference's own hunk rule: 3 kept
//      lines of context, runs at most 6 kept lines apart share a hunk,
//      deletions before insertions, "%" after a line with no trailing
//      newline.
//
// Nothing is cached between cases: every call rebuilds its tables from its
// own two texts, and the result is deterministic, so two runs agree byte
// for byte.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;

// Op codes in a run: kept, deleted, inserted.
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** A text's lines, each with its "\n" (the last one without, when the text does not end in one). */
function tokenize(text) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const lines = new Array(last);
  for (let i = 0; i < last; i++) lines[i] = parts[i] + '\n';
  if (parts[last] !== '') lines[last] = parts[last];
  else lines.length = last;
  return lines;
}

/**
 * The edit runs of the middle region, as { kind, count } in order, from
 * Myers's greedy search with make.fun's tie-break. a and b hold the interned
 * line ids of the two middles, n and m their lengths.
 */
function myersRuns(a, b, n, m) {
  // traces[d] is the V array of edit distance d: traces[d][k + d] is the
  // furthest old-lines-consumed count a path of d edits reaches on diagonal
  // k (k = old consumed - new consumed), or -1 when no such path exists.
  const traces = new Array(n + m + 1);
  // d = 0: the snake from the first lines of both middles.
  let x = 0;
  let y = 0;
  while (x < n && y < m && a[x] === b[y]) { x++; y++; }
  const v0 = new Int32Array(1);
  v0[0] = x;
  traces[0] = v0;
  let D = -1;
  if (x >= n && y >= m) {
    D = 0;
  } else {
    outer: for (let d = 1; d <= n + m; d++) {
      const vPrev = traces[d - 1];
      const vCur = new Int32Array(2 * d + 1).fill(-1);
      traces[d] = vCur;
      for (let k = -d; k <= d; k += 2) {
        // d grows outward and k grows left to right, so the first (d, k)
        // to reach both ends is the first path there, as the rule wants.
        // The deletion's source is diagonal k - 1 of d - 1 (index k + d - 2);
        // the insertion's is diagonal k + 1 (index k + d). A source off the
        // edge of d - 1's diagonals holds no path, as in the reference.
        let xDel = -1;
        let xIns = -1;
        if (k > -d) {
          const s = vPrev[k + d - 2];
          if (s !== -1 && s < n) xDel = s + 1;
        }
        if (k < d) {
          const s = vPrev[k + d];
          if (s !== -1 && s - (k + 1) < m) xIns = s;
        }
        if (xDel < 0 && xIns < 0) continue;
        // Further into the old text wins; the deletion wins a tie.
        let xx = xDel >= 0 && xDel >= xIns ? xDel : xIns;
        let yy = xx - k;
        while (xx < n && yy < m && a[xx] === b[yy]) { xx++; yy++; }
        vCur[k + d] = xx;
        if (xx >= n && yy >= m) { D = d; break outer; }
      }
    }
    if (D < 0) throw new Error('makefun-diff: the search ended without reaching both ends');
  }
  // Walk the V arrays backwards from the first (D, k) that reaches both
  // ends, replaying the forward tie-break at every step, and collect the
  // run segments in reverse: each step's snake (kept lines) then its edit.
  const segs = [];
  let cx = n;
  let cy = m;
  for (let d = D; d >= 1; d--) {
    const vPrev = traces[d - 1];
    const k = cx - cy;
    let xDel = -1;
    let xIns = -1;
    if (k > -d) {
      const s = vPrev[k + d - 2];
      if (s !== -1 && s < n) xDel = s + 1;
    }
    if (k < d) {
      const s = vPrev[k + d];
      if (s !== -1 && s - (k + 1) < m) xIns = s;
    }
    let px;
    let py;
    let kind;
    if (xDel < 0 && xIns < 0) throw new Error('makefun-diff: the backtrack lost the forward path');
    if (xDel >= 0 && xDel >= xIns) {
      kind = DELETE;
      px = xDel - 1;
      py = px - (k - 1);
    } else {
      kind = INSERT;
      px = xIns;
      py = px - (k + 1);
    }
    const sx = kind === DELETE ? px + 1 : px;
    const snake = cx - sx;
    if (snake > 0) segs.push({ kind: KEEP, count: snake });
    segs.push({ kind, count: 1 });
    cx = px;
    cy = py;
  }
  if (cx > 0) segs.push({ kind: KEEP, count: cx });
  // Reverse into forward order, merging runs of one kind that touch.
  const runs = [];
  for (let i = segs.length - 1; i >= 0; i--) {
    const s = segs[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === s.kind) last.count += s.count;
    else runs.push({ kind: s.kind, count: s.count });
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/** make.fun's own patch of input.old into input.new. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const a = tokenize(input.old);
  const b = tokenize(input.new);
  const n = a.length;
  const m = b.length;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  // Intern the middle region's lines: one id per distinct line, so the
  // search compares integers and the repeated lines cost one Map entry.
  const ids = new Map();
  const midA = new Int32Array(n - prefix - suffix);
  const midB = new Int32Array(m - prefix - suffix);
  let nextId = 0;
  for (let i = 0; i < midA.length; i++) {
    const line = a[prefix + i];
    let id = ids.get(line);
    if (id === undefined) { id = nextId++; ids.set(line, id); }
    midA[i] = id;
  }
  for (let i = 0; i < midB.length; i++) {
    const line = b[prefix + i];
    let id = ids.get(line);
    if (id === undefined) { id = nextId++; ids.set(line, id); }
    midB[i] = id;
  }
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...myersRuns(midA, midB, midA.length, midB.length));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', a[at]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', a[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', b[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', a[at]));
  }
  return out.join('');
}
