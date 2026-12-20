/**
 * dsh-session-minimap — pure layout and geometry helpers.
 *
 * Zero DOM dependencies: every function accepts plain objects/numbers and
 * returns fresh, deterministic values. Invalid or non-finite input is ignored
 * or clamped rather than thrown, so the client can feed raw measurements in
 * without a defensive wrapper.
 *
 * Coordinate systems:
 * - "content" coordinates: pixels inside the scrollable conversation column
 *   (`scrollTop` / `getBoundingClientRect` mapped to scroll-content space).
 * - "track" coordinates: pixels inside the mini-map track (0..trackHeight),
 *   where blocks are stacked with `gap` between them.
 */

/** Default mini-map options (per contract). */
const DEFAULT_OPTIONS = Object.freeze({ minHeight: 34, gap: 4 });
/** Default preview length in characters. */
const DEFAULT_PREVIEW_LIMIT = 120;
/** Minimum viewport thumb height in track pixels. */
const MIN_THUMB_HEIGHT = 16;

/**
 * @param {unknown} value
 * @returns {value is number}
 */
function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clamp(value, min, max) {
  if (!isFiniteNumber(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * Normalize a list of scope-like objects into a clean, sorted array.
 * Invalid entries (non-object, non-finite turn/start/end, end < start) are dropped.
 *
 * @param {unknown} scopes
 * @returns {{turn:number,start:number,end:number}[]}
 */
function normalizeScopes(scopes) {
  /** @type {{turn:number,start:number,end:number}[]} */
  const list = [];
  if (!Array.isArray(scopes)) return list;
  for (const raw of scopes) {
    if (!raw || typeof raw !== 'object') continue;
    const { turn, start, end } = /** @type {Record<string, unknown>} */ (raw);
    if (!isFiniteNumber(turn) || !Number.isInteger(turn) || turn < 0) continue;
    if (!isFiniteNumber(start) || !isFiniteNumber(end)) continue;
    if (end < start) continue;
    list.push({ turn, start, end });
  }
  // Content order drives the track and makes contentToTrackY monotonic.
  list.sort((a, b) => a.start - b.start || a.turn - b.turn);
  return list;
}

/**
 * Group raw turn rectangles into one scope per turn.
 *
 * Each input rect is `{turn, top, bottom}` in scroll-content coordinates.
 * Rects with the same turn are merged into the union (min top, max bottom);
 * unsorted input is fine because the result is sorted by turn ascending.
 * Invalid input is ignored: non-array input, non-object entries, non-finite
 * turn/top/bottom, negative turn, inverted rects (bottom < top), and
 * zero-height rects (bottom === top, which cannot be a visible turn).
 *
 * @param {Array<{turn:number, top:number, bottom:number}>} rects
 * @returns {{turn:number, start:number, end:number, height:number}[]}
 */
export function groupTurnRects(rects) {
  if (!Array.isArray(rects)) return [];
  /** @type {Map<number, {start:number, end:number}>} */
  const byTurn = new Map();
  for (const raw of rects) {
    if (!raw || typeof raw !== 'object') continue;
    const { turn, top, bottom } = /** @type {Record<string, unknown>} */ (raw);
    if (!isFiniteNumber(turn) || !Number.isInteger(turn) || turn < 0) continue;
    if (!isFiniteNumber(top) || !isFiniteNumber(bottom)) continue;
    if (bottom <= top) continue;
    const existing = byTurn.get(turn);
    if (existing) {
      if (top < existing.start) existing.start = top;
      if (bottom > existing.end) existing.end = bottom;
    } else {
      byTurn.set(turn, { start: top, end: bottom });
    }
  }
  return Array.from(byTurn.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([turn, span]) => ({
      turn,
      start: span.start,
      end: span.end,
      height: span.end - span.start,
    }));
}

/**
 * Lay out scopes as proportional blocks inside the mini-map track.
 *
 * Rules (contract):
 * - n = 0: `trackHeight = availableHeight`, `overflow = false`, `blocks = []`.
 * - `blockBudget = max(0, availableHeight - gap * (n - 1))`.
 * - `rawH_i = (end_i - start_i) / totalHeight * blockBudget`;
 *   `desired_i = max(minHeight, rawH_i)`.
 * - If `sum(desired) <= blockBudget`: distribute the spare space
 *   proportionally to `rawH` (equal shares when sum of rawH is 0), and
 *   `trackHeight = availableHeight`, `overflow = false`.
 * - Otherwise use the desired heights, `trackHeight = sum(desired) + gap * (n - 1)`,
 *   `overflow = true`.
 *
 * Scopes are sorted by content `start` (then `turn`) so track order matches
 * content order. Invalid scopes and non-finite numbers are ignored/clamped.
 * `totalHeight <= 0` or non-finite falls back to the sum of scope heights
 * (equal raw heights if that is also 0). `availableHeight` clamps to >= 0.
 *
 * `contentToTrackY(pos)` maps a content Y coordinate to track Y coordinate:
 * linearly inside each block, linearly across gaps between adjacent blocks,
 * clamped to 0 before the first scope and to `trackHeight` after the last.
 * It is non-decreasing for ordered, non-overlapping scopes.
 *
 * @param {{turn:number,start:number,end:number}[]} scopes
 * @param {number} totalHeight
 * @param {number} availableHeight
 * @param {{minHeight?:number, gap?:number}} [options]
 * @returns {{
 *   trackHeight: number,
 *   overflow: boolean,
 *   blocks: {turn:number, top:number, height:number, start:number, end:number, startY:number, endY:number}[],
 *   contentToTrackY: (pos:number) => number
 * }}
 */
export function layoutScopes(scopes, totalHeight, availableHeight, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const minHeight = isFiniteNumber(opts.minHeight)
    ? Math.max(0, opts.minHeight)
    : DEFAULT_OPTIONS.minHeight;
  const gap = isFiniteNumber(opts.gap) ? Math.max(0, opts.gap) : DEFAULT_OPTIONS.gap;
  const avail = isFiniteNumber(availableHeight) ? Math.max(0, availableHeight) : 0;

  const list = normalizeScopes(scopes);
  const n = list.length;

  if (n === 0) {
    const safeTotal = isFiniteNumber(totalHeight) && totalHeight > 0 ? totalHeight : 0;
    const trackHeight = avail;
    const contentToTrackY = (pos) => {
      if (trackHeight <= 0) return 0;
      if (!isFiniteNumber(pos) || pos <= 0) return 0;
      if (safeTotal <= 0) return 0;
      if (pos >= safeTotal) return trackHeight;
      return clamp((pos / safeTotal) * trackHeight, 0, trackHeight);
    };
    return { trackHeight, overflow: false, blocks: [], contentToTrackY };
  }

  const sumLengths = list.reduce((sum, s) => sum + (s.end - s.start), 0);
  const safeTotal =
    isFiniteNumber(totalHeight) && totalHeight > 0
      ? totalHeight
      : sumLengths > 0
        ? sumLengths
        : 0;

  const blockBudget = Math.max(0, avail - gap * (n - 1));
  const raw = list.map((s) => {
    const length = s.end - s.start;
    if (safeTotal > 0) return (length / safeTotal) * blockBudget;
    return n > 0 ? blockBudget / n : 0;
  });
  const desired = raw.map((h) => Math.max(minHeight, h));
  const sumDesired = desired.reduce((sum, h) => sum + h, 0);
  const sumRaw = raw.reduce((sum, h) => sum + h, 0);

  let heights;
  let trackHeight;
  let overflow;
  if (sumDesired <= blockBudget) {
    const extra = blockBudget - sumDesired;
    heights = desired.map((h, i) =>
      h + (sumRaw > 0 ? (extra * raw[i]) / sumRaw : extra / n),
    );
    trackHeight = avail;
    overflow = false;
  } else {
    heights = desired.slice();
    trackHeight = sumDesired + gap * (n - 1);
    overflow = true;
  }

  const blocks = [];
  let cursor = 0;
  for (let i = 0; i < n; i++) {
    const s = list[i];
    const height = heights[i];
    const top = cursor;
    blocks.push({
      turn: s.turn,
      top,
      height,
      start: s.start,
      end: s.end,
      startY: top,
      endY: top + height,
    });
    cursor = top + height + gap;
  }

  const contentToTrackY = (pos) => {
    const trackH = Math.max(0, trackHeight);
    if (!isFiniteNumber(pos) || pos <= 0) return 0;
    if (trackH <= 0) return 0;
    const boundedTotal = safeTotal > 0 ? safeTotal : 0;
    let p = pos;
    if (boundedTotal > 0 && p > boundedTotal) p = boundedTotal;
    if (p <= blocks[0].start) return 0;
    const last = blocks[n - 1];
    if (p >= last.end) return trackH;
    for (let i = 0; i < n; i++) {
      const b = blocks[i];
      if (p >= b.start && p <= b.end) {
        if (b.end <= b.start) return clamp(b.startY, 0, trackH);
        const t = (p - b.start) / (b.end - b.start);
        return clamp(b.startY + t * b.height, 0, trackH);
      }
      const next = blocks[i + 1];
      if (next && p > b.end && p < next.start) {
        const span = next.start - b.end;
        if (span <= 0) return clamp(next.startY, 0, trackH);
        const t = (p - b.end) / span;
        return clamp(b.endY + t * (next.startY - b.endY), 0, trackH);
      }
    }
    return trackH;
  };

  return { trackHeight, overflow, blocks, contentToTrackY };
}

/**
 * Compute the scrollTop that brings a scope edge into the requested position.
 *
 * - `edge === 'start'`: `clamp(start - startMargin, 0, maxScroll)` (margin 28px).
 * - `edge === 'end'`: `clamp(end - viewportHeight + endMargin, 0, maxScroll)` (margin 80px).
 *
 * Invalid scope or unknown edge returns 0. Non-finite viewportHeight/maxScroll
 * are treated as 0; maxScroll clamps to >= 0. Optional `startMargin` /
 * `endMargin` override the defaults.
 *
 * @param {{start:number, end:number}} scope
 * @param {'start'|'end'} edge
 * @param {number} viewportHeight
 * @param {number} maxScroll
 * @param {{startMargin?:number, endMargin?:number}} [options]
 * @returns {number}
 */
export function computeScrollTarget(scope, edge, viewportHeight, maxScroll, options) {
  if (!scope || typeof scope !== 'object') return 0;
  const { start, end } = /** @type {Record<string, unknown>} */ (scope);
  if (!isFiniteNumber(start) || !isFiniteNumber(end)) return 0;
  const opts = options && typeof options === 'object' ? options : {};
  const startMargin = isFiniteNumber(opts.startMargin) ? opts.startMargin : 28;
  const endMargin = isFiniteNumber(opts.endMargin) ? opts.endMargin : 80;
  const vh = isFiniteNumber(viewportHeight) ? Math.max(0, viewportHeight) : 0;
  const max = isFiniteNumber(maxScroll) ? Math.max(0, maxScroll) : 0;
  let raw;
  if (edge === 'start') {
    raw = start - startMargin;
  } else if (edge === 'end') {
    raw = end - vh + endMargin;
  } else {
    return 0;
  }
  return clamp(raw, 0, max);
}

/**
 * Pick the active turn for the current viewport.
 *
 * Computes the intersection length between `[scrollTop, scrollTop + viewportHeight]`
 * and every valid scope `[start, end]`. The largest positive intersection wins;
 * ties go to the larger turn number. If the viewport is in a gap or outside all
 * scopes (no positive intersection), the scope whose midpoint is closest to the
 * viewport midpoint wins, again with ties going to the larger turn number.
 * Returns null for empty/invalid input.
 *
 * @param {{turn:number,start:number,end:number}[]} scopes
 * @param {number} scrollTop
 * @param {number} viewportHeight
 * @returns {number|null}
 */
export function computeActiveTurn(scopes, scrollTop, viewportHeight) {
  if (!Array.isArray(scopes)) return null;
  /** @type {{turn:number,start:number,end:number}[]} */
  const list = [];
  for (const raw of scopes) {
    if (!raw || typeof raw !== 'object') continue;
    const { turn, start, end } = /** @type {Record<string, unknown>} */ (raw);
    if (!isFiniteNumber(turn) || !Number.isInteger(turn) || turn < 0) continue;
    if (!isFiniteNumber(start) || !isFiniteNumber(end)) continue;
    if (end < start) continue;
    list.push({ turn, start, end });
  }
  if (list.length === 0) return null;

  const top = isFiniteNumber(scrollTop) ? scrollTop : 0;
  const vh = isFiniteNumber(viewportHeight) ? Math.max(0, viewportHeight) : 0;
  const viewStart = top;
  const viewEnd = top + vh;

  let best = null;
  let bestOverlap = 0;
  for (const s of list) {
    const overlap = Math.max(0, Math.min(viewEnd, s.end) - Math.max(viewStart, s.start));
    if (
      overlap > bestOverlap ||
      (overlap === bestOverlap && overlap > 0 && best !== null && s.turn > best.turn)
    ) {
      best = s;
      bestOverlap = overlap;
    }
  }
  if (best && bestOverlap > 0) return best.turn;

  const viewMid = (viewStart + viewEnd) / 2;
  let nearest = null;
  let nearestDist = Infinity;
  for (const s of list) {
    const dist = Math.abs((s.start + s.end) / 2 - viewMid);
    if (dist < nearestDist || (dist === nearestDist && (nearest === null || s.turn > nearest.turn))) {
      nearest = s;
      nearestDist = dist;
    }
  }
  return nearest ? nearest.turn : null;
}

/**
 * Compute the viewport thumb position/height inside the mini-map track.
 *
 * Maps `scrollTop` and `scrollTop + viewportHeight` through
 * `layout.contentToTrackY`, enforces a minimum height of 16px, and clamps the
 * result to `layout.trackHeight`. Returns `{top: 0, height: 0}` when the
 * layout is missing/invalid or the track has zero height.
 *
 * @param {{turn:number,start:number,end:number}[]} scopes  Retained for API symmetry.
 * @param {number} scrollTop
 * @param {number} viewportHeight
 * @param {{trackHeight:number, contentToTrackY:(pos:number)=>number}} layout
 * @returns {{top:number, height:number}}
 */
export function computeThumb(scopes, scrollTop, viewportHeight, layout) {
  if (!layout || typeof layout !== 'object') return { top: 0, height: 0 };
  if (typeof layout.contentToTrackY !== 'function') return { top: 0, height: 0 };
  const trackHeight = isFiniteNumber(layout.trackHeight) ? Math.max(0, layout.trackHeight) : 0;
  if (trackHeight <= 0) return { top: 0, height: 0 };

  const top = isFiniteNumber(scrollTop) ? scrollTop : 0;
  const vh = isFiniteNumber(viewportHeight) ? Math.max(0, viewportHeight) : 0;

  const mapY = (pos) => {
    let mapped;
    try {
      mapped = layout.contentToTrackY(pos);
    } catch {
      mapped = 0;
    }
    return clamp(isFiniteNumber(mapped) ? mapped : 0, 0, trackHeight);
  };

  const a = mapY(top);
  const b = mapY(top + vh);
  const y0 = Math.min(a, b);
  const y1 = Math.max(a, b);

  const height = Math.min(Math.max(MIN_THUMB_HEIGHT, y1 - y0), trackHeight);
  const position = clamp(y0, 0, Math.max(0, trackHeight - height));
  return { top: position, height };
}

/**
 * Collapse whitespace and truncate text for a preview line.
 *
 * All whitespace runs (spaces, tabs, newlines) collapse to a single space and
 * the result is trimmed. If the collapsed text exceeds `limit` characters it
 * is cut to `limit - 1` characters (trailing space removed) plus `…`, so the
 * returned string is never longer than `limit`. Non-string input returns ''.
 * Non-finite or missing `limit` falls back to 120; fractional limits floor;
 * `limit <= 0` returns ''.
 *
 * @param {string} text
 * @param {number} [limit]
 * @returns {string}
 */
export function buildPreview(text, limit) {
  if (typeof text !== 'string') return '';
  const collapsed = text.replace(/\s+/g, ' ').trim();
  const lim = isFiniteNumber(limit) ? Math.max(0, Math.floor(limit)) : DEFAULT_PREVIEW_LIMIT;
  if (lim <= 0) return '';
  if (collapsed.length <= lim) return collapsed;
  if (lim === 1) return '…';
  const head = collapsed.slice(0, lim - 1).replace(/\s+$/, '');
  return head + '…';
}

const CLOCK_PATTERN = /(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}\s+|\d{1,2}[-/]\d{1,2}\s+|\d{1,2}月\d{1,2}日\s*)?\d{1,2}:\d{2}/g;

/**
 * Extract the last clock-looking substring from a host text node and normalize it.
 * Usage containers such as '用量 10.8K tok 14:46' yield '14:46'; pure '14:46' stays
 * '14:46'; a localized date prefix like '12/20 14:46' or '12月20日 14:46' is kept.
 * Missing/empty/unparseable input returns '' (never fabricate a timestamp).
 *
 * @param {unknown} raw
 * @returns {string}
 */
export function cleanClockText(raw) {
  if (typeof raw !== 'string') return '';
  let bounded = raw;
  if (bounded.length > 4096) bounded = bounded.slice(bounded.length - 4096);
  const collapsed = bounded.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  const matches = collapsed.match(CLOCK_PATTERN);
  if (!matches || matches.length === 0) return '';
  const last = matches[matches.length - 1].replace(/\s+/g, ' ').trim();
  const m = /(\d{1,2}):(\d{2})$/.exec(last);
  if (!m) return '';
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh > 23 || mm > 59) return '';
  return last.length > 32 ? last.slice(last.length - 32).trim() : last;
}

/**
 * Parse a pure HH:mm clock string (no date prefix) into minutes since midnight.
 * @param {unknown} text
 * @returns {number|null}
 */
export function parseClockMinutes(text) {
  if (typeof text !== 'string') return null;
  const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(text);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh > 23 || mm > 59) return null;
  return hh * 60 + mm;
}

/**
 * Format the elapsed time between a user clock and a reply clock.
 * Only returns a label when both inputs are parseable pure HH:mm and the delta
 * is in [0, 24h]; otherwise returns '' (no guessed duration across days/dates).
 *
 * @param {unknown} userText
 * @param {unknown} replyText
 * @param {'zh'|'en'} [lang]
 * @returns {string}
 */
export function formatClockDuration(userText, replyText, lang) {
  const a = parseClockMinutes(userText);
  const b = parseClockMinutes(replyText);
  if (a === null || b === null) return '';
  const diff = b - a;
  if (diff < 0 || diff > 1440) return '';
  const en = lang === 'en';
  if (diff === 0) return en ? '<1 min' : '不到 1 分钟';
  if (diff < 60) return en ? diff + ' min' : diff + ' 分钟';
  const h = Math.floor(diff / 60);
  const m = diff % 60;
  if (en) return h + 'h' + (m ? ' ' + m + 'm' : '');
  return h + ' 小时' + (m ? ' ' + m + ' 分钟' : '');
}

/**
 * Cycle dock mode: right -> left -> float -> right.
 * @param {unknown} mode
 * @returns {'left'|'right'|'float'}
 */
export function nextDockMode(mode) {
  if (mode === 'right') return 'left';
  if (mode === 'left') return 'float';
  if (mode === 'float') return 'right';
  return 'right';
}

/**
 * Normalize a persisted dock state. Invalid/missing values fall back to the
 * default docked-right state. Floating coordinates must be finite numbers and
 * are clamped to the viewport with the given minimum visible size (default 40).
 *
 * @param {unknown} raw
 * @param {number} viewportWidth
 * @param {number} viewportHeight
 * @param {number} [minVisible]
 * @returns {{mode:'left'|'right'|'float', x:number|null, y:number|null}}
 */
export function normalizeDockState(raw, viewportWidth, viewportHeight, minVisible) {
  const src = raw && typeof raw === 'object' ? /** @type {Record<string, unknown>} */ (raw) : {};
  const mode = src.mode === 'left' || src.mode === 'right' || src.mode === 'float' ? src.mode : 'right';
  const vw = isFiniteNumber(viewportWidth) ? Math.max(0, viewportWidth) : 0;
  const vh = isFiniteNumber(viewportHeight) ? Math.max(0, viewportHeight) : 0;
  const visible = isFiniteNumber(minVisible) ? Math.max(0, minVisible) : 40;
  const maxX = Math.max(0, vw - visible);
  const maxY = Math.max(0, vh - visible);
  const x = mode === 'float' && isFiniteNumber(src.x) ? clamp(Math.round(src.x), 0, maxX) : null;
  const y = mode === 'float' && isFiniteNumber(src.y) ? clamp(Math.round(src.y), 0, maxY) : null;
  return { mode, x, y };
}

/**
 * Decide the dock target for a drag release at pointerX. Releasing within
 * threshold pixels of the left/right viewport edge snaps to that edge;
 * everything else stays floating.
 *
 * @param {number} pointerX
 * @param {number} viewportWidth
 * @param {number} [threshold]
 * @returns {'left'|'right'|'float'}
 */
export function snapDockMode(pointerX, viewportWidth, threshold) {
  const vw = isFiniteNumber(viewportWidth) ? Math.max(0, viewportWidth) : 0;
  const t = isFiniteNumber(threshold) ? Math.max(0, threshold) : 40;
  if (!isFiniteNumber(pointerX)) return 'float';
  if (pointerX <= t) return 'left';
  if (pointerX >= vw - t) return 'right';
  return 'float';
}

/**
 * Clamp a fixed panel rectangle so it stays as visible as possible inside the
 * viewport. Width/height are clamped only when they exceed the viewport.
 *
 * @param {{left:number, top:number, width:number, height:number}} rect
 * @param {number} viewportWidth
 * @param {number} viewportHeight
 * @param {number} [pad]
 * @returns {{left:number, top:number, width:number, height:number}}
 */
export function clampPanelPosition(rect, viewportWidth, viewportHeight, pad) {
  const r = rect && typeof rect === 'object' ? rect : {};
  const vw = isFiniteNumber(viewportWidth) ? Math.max(0, viewportWidth) : 0;
  const vh = isFiniteNumber(viewportHeight) ? Math.max(0, viewportHeight) : 0;
  const p = isFiniteNumber(pad) ? Math.max(0, pad) : 0;
  const width = Math.min(isFiniteNumber(r.width) ? Math.max(0, r.width) : 0, Math.max(0, vw - 2 * p));
  const height = Math.min(isFiniteNumber(r.height) ? Math.max(0, r.height) : 0, Math.max(0, vh - 2 * p));
  const maxLeft = Math.max(p, vw - width - p);
  const maxTop = Math.max(p, vh - height - p);
  const left = clamp(isFiniteNumber(r.left) ? Math.round(r.left) : p, p, maxLeft);
  const top = clamp(isFiniteNumber(r.top) ? Math.round(r.top) : p, p, maxTop);
  return { left, top, width, height };
}


