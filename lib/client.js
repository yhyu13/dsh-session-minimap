// dsh-session-minimap — semantic session mini map for DeepSeek Harness web client.
// Generated from src/core.js + src/client.runtime.js + src/client.css by scripts/build-client.mjs.
(function () {
  'use strict';
  if (window.__dshSessionMinimapBundle__ === true) return;
  if (!window.__ModuleLoader__ || typeof window.__ModuleLoader__.load !== 'function') return;
  try {
    window.__ModuleLoader__.load({
      id: 'dsh-session-minimap',
      factory: function (require) {
        var module = { exports: {} };
        var exports = module.exports;
        var VERSION = '0.4.0';
        var INTERNALS = {};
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
function groupTurnRects(rects) {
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
 * @param {{minHeight?:number, gap?:number, compact?:boolean}} [options]
 * @returns {{
 *   trackHeight: number,
 *   overflow: boolean,
 *   blocks: {turn:number, top:number, height:number, start:number, end:number, startY:number, endY:number}[],
 *   contentToTrackY: (pos:number) => number
 * }}
 */
function layoutScopes(scopes, totalHeight, availableHeight, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const minHeight = isFiniteNumber(opts.minHeight)
    ? Math.max(0, opts.minHeight)
    : DEFAULT_OPTIONS.minHeight;
  const gap = isFiniteNumber(opts.gap) ? Math.max(0, opts.gap) : DEFAULT_OPTIONS.gap;
  const compact = opts.compact === true;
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
  if (compact) {
    heights = list.map(() => minHeight);
    trackHeight = minHeight * n + gap * (n - 1);
    overflow = trackHeight > avail + 1e-6;
  } else if (sumDesired <= blockBudget) {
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
function computeScrollTarget(scope, edge, viewportHeight, maxScroll, options) {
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
function computeActiveTurn(scopes, scrollTop, viewportHeight) {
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
function computeThumb(scopes, scrollTop, viewportHeight, layout) {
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
function buildPreview(text, limit) {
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
function cleanClockText(raw) {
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
function parseClockMinutes(text) {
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
function formatClockDuration(userText, replyText, lang) {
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
function nextDockMode(mode) {
  if (mode === 'right') return 'left';
  if (mode === 'left') return 'float';
  if (mode === 'float') return 'right';
  return 'right';
}

/**
 * Normalize a persisted panel state for the floating-only layout. Every input
 * (including legacy left/right dock records) migrates to mode 'float'; finite
 * x/y coordinates are preserved and clamped to the viewport while keeping at
 * least minVisible pixels on screen (default 40). Invalid x/y become null.
 *
 * @param {unknown} raw
 * @param {number} viewportWidth
 * @param {number} viewportHeight
 * @param {number} [minVisible]
 * @returns {{mode:'float', x:number|null, y:number|null}}
 */
function normalizeDockState(raw, viewportWidth, viewportHeight, minVisible) {
  const src = raw && typeof raw === 'object' ? /** @type {Record<string, unknown>} */ (raw) : {};
  const vw = isFiniteNumber(viewportWidth) ? Math.max(0, viewportWidth) : 0;
  const vh = isFiniteNumber(viewportHeight) ? Math.max(0, viewportHeight) : 0;
  const visible = isFiniteNumber(minVisible) ? Math.max(0, minVisible) : 40;
  const maxX = Math.max(0, vw - visible);
  const maxY = Math.max(0, vh - visible);
  const x = isFiniteNumber(src.x) ? clamp(Math.round(src.x), 0, maxX) : null;
  const y = isFiniteNumber(src.y) ? clamp(Math.round(src.y), 0, maxY) : null;
  return { mode: 'float', x, y };
}

/**
 * Normalize a persisted custom panel size. Missing/invalid axes become null
 * (use the density/default height); finite values are rounded and clamped to
 * the supported range, then further bounded by the current viewport.
 *
 * @param {unknown} raw
 * @param {number} [viewportWidth]
 * @param {number} [viewportHeight]
 * @returns {{w:number|null, h:number|null}}
 */
function normalizePanelSize(raw, viewportWidth, viewportHeight) {
  const src = raw && typeof raw === 'object' ? /** @type {Record<string, unknown>} */ (raw) : {};
  const vw = isFiniteNumber(viewportWidth) ? Math.max(0, viewportWidth) : 0;
  const vh = isFiniteNumber(viewportHeight) ? Math.max(0, viewportHeight) : 0;
  let w = isFiniteNumber(src.w) && src.w > 0 ? clamp(Math.round(src.w), 200, 600) : null;
  let h = isFiniteNumber(src.h) && src.h > 0 ? clamp(Math.round(src.h), 260, 840) : null;
  if (w !== null && vw > 0) w = Math.max(160, Math.min(w, Math.max(160, vw - 16)));
  if (h !== null && vh > 0) h = Math.max(220, Math.min(h, Math.max(220, vh - 16)));
  return { w, h };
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
function snapDockMode(pointerX, viewportWidth, threshold) {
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
function clampPanelPosition(rect, viewportWidth, viewportHeight, pad) {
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

/* ------------------------------------------------------------------------- *
 * v3 helpers: density, full-history outline, event dates, search, full map.
 * ------------------------------------------------------------------------- */

function cleanExcerpt(value, limit) {
  if (typeof value !== 'string') return '';
  const lim = isFiniteNumber(limit) ? Math.max(0, Math.floor(limit)) : 200;
  // Bound the work before regex/trim: a hostile or huge excerpt must not make
  // every outline refresh scan an unbounded string. 16x+256 leaves ample room
  // for whitespace collapsing while capping the raw scan at ~4KB for 240.
  const rawCap = lim * 16 + 256;
  const bounded = value.length > rawCap ? value.slice(0, rawCap) : value;
  const collapsed = bounded.replace(/\s+/g, ' ').trim();
  return collapsed.length > lim ? collapsed.slice(0, lim) : collapsed;
}

/**
 * Normalize a density setting. Only 'minimal' and 'default' exist; unknown
 * values fall back to 'default'.
 * @param {unknown} value
 * @returns {'minimal'|'default'}
 */
function normalizeDensity(value) {
  return value === 'minimal' ? 'minimal' : 'default';
}

/**
 * Toggle between the two v3 simplification levels.
 * @param {unknown} value
 * @returns {'minimal'|'default'}
 */
function nextDensity(value) {
  return normalizeDensity(value) === 'minimal' ? 'default' : 'minimal';
}

/**
 * Sanitize host turnOutline projection data. Keeps only well-formed entries
 * (non-negative integer turn/seq, string excerpts), dedupes by turn, sorts by
 * turn, bounds excerpt lengths (200/240) and caps the number of turns.
 *
 * @param {unknown} raw
 * @param {number} [maxTurns]
 * @returns {Array<{turn:number, seq:number, prompt:string, response:string}>}
 */
function normalizeOutline(raw, maxTurns) {
  if (!Array.isArray(raw)) return [];
  const cap = isFiniteNumber(maxTurns) ? Math.max(0, Math.min(10000, Math.floor(maxTurns))) : 5000;
  if (cap === 0) return [];
  const out = [];
  const seen = new Set();
  for (let i = 0; i < raw.length && out.length < cap; i++) {
    try {
      const item = raw[i];
      if (!item || typeof item !== 'object') continue;
      const turn = item.turn;
      const seq = item.seq;
      if (!isFiniteNumber(turn) || !Number.isInteger(turn) || turn < 0) continue;
      if (!isFiniteNumber(seq) || !Number.isInteger(seq) || seq < 0) continue;
      if (seen.has(turn)) continue;
      const prompt = cleanExcerpt(item.prompt, 200);
      const response = cleanExcerpt(item.response, 240);
      seen.add(turn);
      out.push({ turn, seq, prompt, response });
    } catch (e) {
      // Malformed entries (including throwing getters) are skipped; one bad
      // row must never poison the whole outline projection.
      continue;
    }
  }
  out.sort((a, b) => a.turn - b.turn);
  return out;
}

/**
 * Format a Unix-epoch millisecond timestamp using the local timezone.
 * Rejects non-finite input and dates outside [2000, 2100] so malformed wire
 * values never render as bogus dates.
 *
 * @param {unknown} ms
 * @returns {{year:string,date:string,short:string,time:string,full:string,ms:number}|null}
 */
function formatEventDateTime(ms) {
  if (!isFiniteNumber(ms)) return null;
  const d = new Date(ms);
  const t = d.getTime();
  if (!Number.isFinite(t)) return null;
  const year = d.getFullYear();
  if (year < 2000 || year > 2100) return null;
  const p2 = (n) => (n < 10 ? '0' : '') + n;
  const y = String(year);
  const md = p2(d.getMonth() + 1) + '-' + p2(d.getDate());
  const date = y + '-' + md;
  const time = p2(d.getHours()) + ':' + p2(d.getMinutes());
  return { year: y, date, short: md, time, full: date + ' ' + time, ms: t };
}

/**
 * Format elapsed time between two Unix-epoch millisecond timestamps.
 * Returns '' unless both are finite and the delta is in [0, 24h].
 *
 * @param {unknown} startMs
 * @param {unknown} endMs
 * @param {'zh'|'en'} [lang]
 * @returns {string}
 */
function formatDurationRange(startMs, endMs, lang) {
  if (!isFiniteNumber(startMs) || !isFiniteNumber(endMs)) return '';
  const diff = endMs - startMs;
  if (diff < 0 || diff > 86400000) return '';
  const mins = Math.round(diff / 60000);
  const en = lang === 'en';
  if (mins < 1) return en ? '<1 min' : '不到 1 分钟';
  if (mins < 60) return en ? mins + ' min' : mins + ' 分钟';
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (en) return h + 'h' + (m ? ' ' + m + 'm' : '');
  return h + ' 小时' + (m ? ' ' + m + ' 分钟' : '');
}

/**
 * Estimated visual weight for an outline turn that is not loaded in the DOM
 * window yet. Deterministic function of the bounded prompt/response excerpts.
 *
 * @param {{prompt?:string,response?:string}} entry
 * @returns {number}
 */
function estimateTurnHeight(entry) {
  const e = entry && typeof entry === 'object' ? entry : {};
  const p = typeof e.prompt === 'string' ? e.prompt.length : 0;
  const r = typeof e.response === 'string' ? e.response.length : 0;
  const raw = 120 + Math.min(180, p * 1.8) + Math.min(220, r * 1.4);
  return Math.max(120, Math.min(520, Math.round(raw)));
}

function excerptAround(text, needle, context) {
  const lower = text.toLowerCase();
  const q = needle.toLowerCase();
  const idx = lower.indexOf(q);
  if (idx < 0) return null;
  const ctx = isFiniteNumber(context) ? Math.max(0, Math.min(80, Math.floor(context))) : 24;
  const start = Math.max(0, idx - ctx);
  const end = Math.min(text.length, idx + q.length + ctx);
  return {
    prefix: (start > 0 ? '…' : '') + text.slice(start, idx),
    match: text.slice(idx, idx + q.length),
    suffix: text.slice(idx + q.length, end) + (end < text.length ? '…' : ''),
  };
}

/**
 * Search normalized turn excerpts (prompt = turn start, response = turn end).
 * Case-insensitive literal substring match; returns one result per matching
 * turn with at most one snippet for each field. Results are bounded.
 *
 * @param {Array<{turn:number,prompt?:string,response?:string}>} turns
 * @param {unknown} query
 * @param {{limit?:number, context?:number}} [options]
 * @returns {Array<{turn:number, fields:Array<{field:'prompt'|'response',prefix:string,match:string,suffix:string}>}>}
 */
function searchTurns(turns, query, options) {
  if (!Array.isArray(turns) || typeof query !== 'string') return [];
  const q = query.replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!q) return [];
  const opts = options && typeof options === 'object' ? options : {};
  const limit = isFiniteNumber(opts.limit) ? Math.max(1, Math.min(100, Math.floor(opts.limit))) : 30;
  const context = isFiniteNumber(opts.context) ? opts.context : 24;
  const results = [];
  for (let i = 0; i < turns.length && results.length < limit; i++) {
    const t = turns[i];
    if (!t || typeof t !== 'object' || !isFiniteNumber(t.turn) || !Number.isInteger(t.turn) || t.turn < 0) continue;
    const fields = [];
    if (typeof t.prompt === 'string') {
      const snip = excerptAround(t.prompt, q, context);
      if (snip) fields.push({ field: 'prompt', prefix: snip.prefix, match: snip.match, suffix: snip.suffix });
    }
    if (typeof t.response === 'string') {
      const snip = excerptAround(t.response, q, context);
      if (snip) fields.push({ field: 'response', prefix: snip.prefix, match: snip.match, suffix: snip.suffix });
    }
    if (fields.length) results.push({ turn: t.turn, fields });
  }
  results.sort((a, b) => a.turn - b.turn);
  return results;
}

/**
 * Fold loaded SessionEvent journal entries into per-turn start/end timestamps.
 * Accepts either journal entries ({ event: SessionEvent }) or raw events.
 * Only turn/start and turn/end events with a finite epoch time and integer
 * non-negative turn contribute. Returns a plain object keyed by turn number.
 *
 * @param {unknown} entries
 * @param {Record<string, {startTime:number, endTime?:number}>} [base] optional prior fold to extend
 * @returns {Record<string, {startTime:number, endTime?:number}>}
 */
function foldTurnTimings(entries, base) {
  const out = {};
  if (base && typeof base === 'object') {
    for (const key of Object.keys(base)) {
      const b = base[key];
      if (!b || typeof b !== 'object' || !isFiniteNumber(b.startTime) || b.startTime <= 0) continue;
      const copy = { startTime: b.startTime };
      if (isFiniteNumber(b.endTime)) copy.endTime = b.endTime;
      out[key] = copy;
    }
  }
  if (!Array.isArray(entries)) return out;
  // Bounded work, but keep the *latest* events when the array is huge:
  // truncating from the front would drop timings for the newest turns.
  const cap = 100000;
  const start = Math.max(0, entries.length - cap);
  for (let i = start; i < entries.length; i++) {
    const raw = entries[i];
    const ev = raw && typeof raw === 'object' && raw.event && typeof raw.event === 'object' ? raw.event : raw;
    if (!ev || typeof ev !== 'object') continue;
    if (ev.type !== 'turn/start' && ev.type !== 'turn/end') continue;
    const turn = ev.data && typeof ev.data === 'object' ? ev.data.turn : undefined;
    if (!isFiniteNumber(turn) || !Number.isInteger(turn) || turn < 0) continue;
    if (!isFiniteNumber(ev.time) || ev.time <= 0) continue;
    const key = String(turn);
    const cur = out[key] || (out[key] = { startTime: 0 });
    if (ev.type === 'turn/start') {
      if (!(cur.startTime > 0) || ev.time < cur.startTime) cur.startTime = ev.time;
    } else {
      if (cur.endTime === undefined || ev.time > cur.endTime) cur.endTime = ev.time;
    }
  }
  for (const key of Object.keys(out)) {
    if (!(out[key].startTime > 0)) delete out[key];
  }
  return out;
}

/**
 * Find the first/last turn whose content coordinates intersect the viewport.
 * Used to place the map viewport thumb against a full-history turn layout.
 *
 * @param {Array<{turn:number,start:number,end:number}>} scopes
 * @param {number} scrollTop
 * @param {number} viewportHeight
 * @returns {{firstTurn:number, lastTurn:number}|null}
 */
function computeVisibleTurnRange(scopes, scrollTop, viewportHeight) {
  if (!Array.isArray(scopes) || scopes.length === 0) return null;
  if (!isFiniteNumber(scrollTop) || !isFiniteNumber(viewportHeight) || viewportHeight <= 0) return null;
  const top = scrollTop;
  const bottom = scrollTop + viewportHeight;
  let first = null, last = null;
  for (let i = 0; i < scopes.length; i++) {
    const s = scopes[i];
    if (!s || !isFiniteNumber(s.start) || !isFiniteNumber(s.end) || s.end <= s.start) continue;
    if (s.end > top && s.start < bottom) {
      if (first === null || s.turn < first) first = s.turn;
      if (last === null || s.turn > last) last = s.turn;
    }
  }
  if (first === null || last === null) return null;
  return { firstTurn: first, lastTurn: last };
}

/**
 * Map a visible turn range onto the full-history layout blocks.
 *
 * @param {{blocks?:Array<{turn:number,top:number,height:number}>}} layout
 * @param {number} firstTurn
 * @param {number} lastTurn
 * @returns {{top:number,height:number}|null}
 */
function computeThumbForTurnRange(layout, firstTurn, lastTurn) {
  if (!layout || !Array.isArray(layout.blocks) || !isFiniteNumber(firstTurn) || !isFiniteNumber(lastTurn)) return null;
  let top = Infinity, bottom = -Infinity;
  for (let i = 0; i < layout.blocks.length; i++) {
    const b = layout.blocks[i];
    if (!b || !isFiniteNumber(b.turn) || !isFiniteNumber(b.top) || !isFiniteNumber(b.height)) continue;
    if (b.turn < firstTurn || b.turn > lastTurn) continue;
    if (b.top < top) top = b.top;
    const end = b.top + b.height;
    if (end > bottom) bottom = end;
  }
  if (!Number.isFinite(top) || !Number.isFinite(bottom) || bottom <= top) return null;
  return { top, height: bottom - top };
}




var GUARD = '__dshSessionMinimapV1';
var HOST_ID = 'dsh-session-minimap';
var GLOBAL_STYLE_ID = 'dsh-session-minimap-global-style';
var NATIVE_ATTR = 'data-dsh-session-minimap-native-rail';
var COLLAPSE_KEY = 'dsh-session-minimap:collapsed';
var DOCK_KEY = 'dsh-session-minimap:dock';
var DENSITY_KEY = 'dsh-session-minimap:density';
var SIZE_KEY = 'dsh-session-minimap:size';
var SESSION_LAYOUTS_KEY = 'dsh-session-minimap:session-layouts';
var MAX_SESSION_LAYOUTS = 60;
var MIN_HEIGHT = 56;
var GAP = 4;
var PREVIEW_LIMIT = 160;
var PANEL_WIDTH = 224;
var MINIMAL_WIDTH = 180;
var COLLAPSED_WIDTH = 148;
var MIN_PANEL_WIDTH = 200, MAX_PANEL_WIDTH = 600;
var MIN_PANEL_HEIGHT = 260, MAX_PANEL_HEIGHT = 840;
var DEFAULT_MAX_PANEL_HEIGHT = 560;
var MAX_MAP_HEIGHT = 720;
var VIRTUAL_THRESHOLD = 80;
var NAV_ANCHORS = ['begin', 'start', 'end'];
var SEARCH_LIMIT = 30;
var STYLE_TEXT = ":host{all:initial;position:fixed;z-index:60;display:none;pointer-events:none;box-sizing:border-box;\n  --sm-accent:var(--dsw-alias-state-business-primary,#2563eb);\n  --sm-accent-strong:#1d4ed8;\n  --sm-bg:var(--dsw-alias-bg-layer-1,#ffffff);\n  --sm-soft:#f5f7fa;\n  --sm-soft-2:#eef2f7;\n  --sm-ink:var(--dsw-alias-label-primary,#111827);\n  --sm-muted:var(--dsw-alias-label-caption,#667085);\n  --sm-line:var(--dsw-alias-border-l4,#d6dce6);\n  --sm-start-bg:#e0f2fe;\n  --sm-start-ink:#075985;\n  --sm-start-line:#0ea5e9;\n  --sm-end-bg:#ffedd5;\n  --sm-end-ink:#9a3412;\n  --sm-end-line:#f97316;\n  --sm-font:var(--dsw-font-sans,system-ui,-apple-system,\"Segoe UI\",\"Microsoft YaHei\",sans-serif);\n}\n.scope[data-sm-nav=\"true\"]{outline:2px dashed var(--sm-accent);outline-offset:1px}\n@media (prefers-color-scheme: dark){\n  :host{\n    --sm-bg:#151920;\n    --sm-soft:#1d232c;\n    --sm-soft-2:#252c37;\n    --sm-ink:#f3f4f6;\n    --sm-muted:#a3adbb;\n    --sm-line:#343c49;\n    --sm-start-bg:#082f49;\n    --sm-start-ink:#e0f2fe;\n    --sm-start-line:#38bdf8;\n    --sm-end-bg:#431407;\n    --sm-end-ink:#ffedd5;\n    --sm-end-line:#fb923c;\n    --sm-accent-strong:#93c5fd;\n  }\n}\n*{box-sizing:border-box}\n.panel{pointer-events:auto;position:relative;width:100%;height:100%;display:flex;flex-direction:column;min-width:0;\n  background:var(--sm-bg);color:var(--sm-ink);border:1.5px solid var(--sm-line);border-radius:14px;\n  box-shadow:0 3px 0 var(--sm-line);font-family:var(--sm-font);overflow:hidden}\n.head{display:flex;align-items:center;gap:5px;height:40px;flex:0 0 40px;padding:0 7px;border-bottom:1px solid var(--sm-line);white-space:nowrap;cursor:grab;user-select:none;touch-action:none;min-width:0}\n.head:active{cursor:grabbing}\n.toggle,.density-btn{flex:0 0 auto;height:25px;border:1px solid var(--sm-line);border-radius:8px;background:var(--sm-soft);color:var(--sm-ink);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0;font-family:var(--sm-font);font-size:11px;font-weight:700}\n.toggle{width:25px}\n.density-btn{padding:0 7px;min-width:0;line-height:1}\n.toggle:hover,.density-btn:hover{color:var(--sm-accent-strong);border-color:var(--sm-accent);background:var(--sm-start-bg)}\n.toggle:focus-visible,.density-btn:focus-visible,.edge:focus-visible,.search:focus-visible,.result:focus-visible,.search-clear:focus-visible,.jump:focus-visible{outline:2px solid var(--sm-accent);outline-offset:1px}\n.grip{flex:0 0 auto;font-size:10px;line-height:1;letter-spacing:-1px;color:var(--sm-muted);cursor:grab;user-select:none}\n.title{font-size:12px;font-weight:800;letter-spacing:.01em;overflow:hidden;text-overflow:ellipsis;flex:1 1 auto;min-width:0}\n.count{font-size:10.5px;font-weight:700;color:var(--sm-muted);background:var(--sm-soft);border:1px solid var(--sm-line);border-radius:999px;padding:1px 6px;flex:0 0 auto}\n.collapsed-meta{display:none;flex:1 1 auto;min-width:0;justify-content:center;align-items:center;overflow:hidden}\n.mini{display:inline-block;font:800 11px/1.2 var(--sm-font);color:var(--sm-accent-strong);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}\n.panel[data-state=\"collapsed\"]{width:100%;height:40px;border-radius:12px}\n.panel[data-state=\"collapsed\"] .head{border-bottom:0;height:40px;padding:0 7px;gap:5px}\n.panel[data-state=\"collapsed\"] .title,.panel[data-state=\"collapsed\"] .grip,.panel[data-state=\"collapsed\"] .count,.panel[data-state=\"collapsed\"] .density-btn{display:none}\n.panel[data-state=\"collapsed\"] .collapsed-meta{display:flex}\n.panel[data-state=\"collapsed\"] .toggle{width:24px;height:24px}\n/* high-contrast START / END bands */\n.you-bar,.reply-bar{flex:0 0 auto;display:flex;align-items:center;gap:6px;padding:3px 8px;font:700 11px/1.3 var(--sm-font);min-width:0;white-space:nowrap}\n.you-bar{background:var(--sm-start-bg);border-bottom:2px solid var(--sm-start-line);color:var(--sm-start-ink)}\n.reply-bar{background:var(--sm-end-bg);border-top:2px solid var(--sm-end-line);color:var(--sm-end-ink)}\n.bar-badge{flex:0 0 auto;font-weight:800;letter-spacing:.02em}\n.bar-hint{flex:1 1 auto;min-width:0;font-weight:600;font-size:10px;color:inherit;opacity:.9;overflow:hidden;text-overflow:ellipsis;text-align:right}\n.panel[data-state=\"collapsed\"] .you-bar,.panel[data-state=\"collapsed\"] .reply-bar,.panel[data-state=\"collapsed\"] .mapwrap,.panel[data-state=\"collapsed\"] .tools,.panel[data-state=\"collapsed\"] .hint,.panel[data-state=\"collapsed\"] .drag-hint{display:none}\n.mapwrap{position:relative;flex:1 1 auto;min-height:84px;display:flex;overflow:hidden;background:var(--sm-soft)}\n.map{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;padding:5px 6px;scrollbar-width:thin;scrollbar-color:var(--sm-line) transparent;overscroll-behavior:contain}\n.map::-webkit-scrollbar{width:6px}\n.map::-webkit-scrollbar-thumb{background:var(--sm-line);border-radius:6px}\n.track{position:relative;width:100%;min-height:1px}\n.scope{position:absolute;left:0;right:0;border:1px solid var(--sm-line);border-left:3px solid #94a3b8;border-radius:8px;background:var(--sm-bg);overflow:hidden;z-index:1}\n.scope[data-loaded=\"false\"]{border-style:dashed;border-left-style:solid;border-left-color:#cbd5e1;background:var(--sm-soft)}\n.scope:hover,.scope:focus-within{border-color:var(--sm-accent);box-shadow:0 0 0 1.5px var(--sm-accent);z-index:2}\n.scope[data-active=\"true\"]{border-color:var(--sm-accent);border-left:5px solid var(--sm-accent);background:var(--sm-start-bg);box-shadow:0 0 0 2px var(--sm-accent),inset 0 0 0 1px var(--sm-bg);z-index:3}\n.scope[data-active=\"true\"] .turn-tag{color:#fff;background:var(--sm-accent);border-color:var(--sm-accent)}\n.scope[data-flash=\"true\"]{outline:3px solid var(--sm-accent);outline-offset:1px;z-index:4}\n/* clickable start/end edge bands: vivid, high contrast */\n.edge{position:absolute;left:0;right:0;height:18px;border:0;margin:0;font:700 11px/18px var(--sm-font);display:flex;align-items:center;gap:4px;padding:0 5px;cursor:pointer;z-index:2}\n.edge.start{top:0;justify-content:flex-start;background:var(--sm-start-bg);color:var(--sm-start-ink);border-bottom:1px solid var(--sm-start-line)}\n.edge.end{bottom:0;justify-content:flex-end;background:var(--sm-end-bg);color:var(--sm-end-ink);border-top:1px solid var(--sm-end-line)}\n.edge:hover{filter:brightness(.96);box-shadow:inset 0 0 0 1.5px currentColor}\n.edge:focus,.edge:focus-visible{outline:2px solid var(--sm-accent);outline-offset:-2px;box-shadow:inset 0 0 0 1.5px currentColor}\n.turn-tag{display:inline-block;border:1px solid var(--sm-line);background:var(--sm-bg);color:var(--sm-ink);border-radius:999px;padding:0 4px;font:800 10.5px/14px var(--sm-font);min-width:22px;text-align:center;flex:0 0 auto}\n.edge-clock{display:inline-block;min-width:0;max-width:96px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;background:var(--sm-bg);border:1px solid var(--sm-line);border-radius:5px;padding:0 4px;font:700 10.5px/15px var(--sm-font);color:var(--sm-ink);flex:0 0 auto}\n.edge-word{font-size:10px;letter-spacing:.02em;font-weight:800;opacity:.95;flex:0 0 auto}\n.edge-chevron{font-size:9px;opacity:.9;line-height:1;flex:0 0 auto}\n.edge.start .edge-chevron{margin-left:auto}\n.body{position:absolute;left:0;right:0;top:18px;bottom:18px;overflow:hidden;padding:1px 6px;pointer-events:auto;cursor:zoom-in;display:flex;flex-direction:column;gap:1px}\n.scope[data-size=\"tiny\"] .body{display:none}\n.prev{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font:500 10.5px/1.25 var(--sm-font);color:var(--sm-ink);opacity:.9}\n.panel[data-density=\"minimal\"] .body,.panel[data-density=\"minimal\"] .edge-word,.panel[data-density=\"minimal\"] .bar-hint{display:none}\n.panel[data-density=\"minimal\"] .edge{height:15px;line-height:15px;padding:0 4px}\n.panel[data-density=\"minimal\"] .edge-clock{max-width:60px}\n.thumb{position:absolute;left:-1px;right:-1px;border-left:4px solid var(--sm-accent-strong);border-right:4px solid var(--sm-accent-strong);background:rgba(37,99,235,.14);border-radius:4px;pointer-events:none;z-index:4;display:none;box-shadow:0 0 0 1px var(--sm-bg)}\n.empty{position:absolute;inset:0;display:none;align-items:center;justify-content:center;padding:16px;text-align:center;color:var(--sm-muted);font:500 11px/1.5 var(--sm-font)}\n/* locate & search section */\n.tools{flex:0 0 auto;display:flex;flex-direction:column;gap:4px;padding:5px 20px 6px 8px;border-top:1px solid var(--sm-line);background:var(--sm-bg);min-width:0}\n.tools-head{display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0}\n.tools-title{font:800 9.5px/1.2 var(--sm-font);letter-spacing:.06em;text-transform:uppercase;color:var(--sm-muted);flex:0 0 auto}\n.status{font:600 10px/1.2 var(--sm-font);color:var(--sm-accent-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}\n.tool-row{display:flex;align-items:center;gap:6px;min-width:0}\n.jump-row .tool-k{font:700 10.5px/1.2 var(--sm-font);color:var(--sm-muted);flex:0 0 auto}\n.jump{flex:1 1 auto;min-width:0;height:16px;margin:0;accent-color:var(--sm-accent);cursor:pointer}\n.jump:disabled{opacity:.45;cursor:default}\n.jump-readout{font:800 10.5px/1.2 var(--sm-font);color:var(--sm-ink);min-width:46px;text-align:right;flex:0 0 auto;white-space:nowrap}\n.search-box{position:relative;display:flex;align-items:center;width:100%;min-width:0}\n.search{width:100%;height:26px;border:1.5px solid var(--sm-line);border-radius:8px;background:var(--sm-soft);color:var(--sm-ink);padding:0 24px 0 8px;font:500 11px/1.2 var(--sm-font);min-width:0}\n.search::placeholder{color:var(--sm-muted);opacity:.9}\n.search:focus{border-color:var(--sm-accent);background:var(--sm-bg)}\n.search-clear{position:absolute;right:3px;top:50%;transform:translateY(-50%);width:20px;height:20px;border:0;border-radius:6px;background:transparent;color:var(--sm-muted);font:700 14px/1 var(--sm-font);cursor:pointer;padding:0}\n.search-clear:hover{background:var(--sm-soft-2);color:var(--sm-ink)}\n.search-clear[hidden]{display:none}\n.search-meta{font:700 10px/1.2 var(--sm-font);color:var(--sm-muted);min-height:0}\n.search-meta:empty{display:none}\n.search-results{display:flex;flex-direction:column;gap:3px;max-height:112px;overflow-y:auto;scrollbar-width:thin;overscroll-behavior:contain}\n.search-results:empty{display:none}\n.result{display:flex;flex-direction:column;gap:1px;width:100%;text-align:left;border:1px solid var(--sm-line);border-radius:7px;background:var(--sm-soft);color:var(--sm-ink);padding:3px 6px;cursor:pointer;font-family:var(--sm-font);min-width:0}\n.result:hover,.result:focus-visible{border-color:var(--sm-accent);background:var(--sm-start-bg)}\n.result-turn{font:800 10.5px/1.3 var(--sm-font);color:var(--sm-accent-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}\n.result-line{display:flex;align-items:baseline;gap:4px;min-width:0;font:500 10px/1.35 var(--sm-font)}\n.result-kind{flex:0 0 auto;font:800 9px/1.2 var(--sm-font);color:var(--sm-muted);border:1px solid var(--sm-line);border-radius:4px;padding:0 3px;background:var(--sm-bg)}\n.result-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}\n.result mark{background:#fde68a;color:#78350f;border-radius:2px;padding:0 1px}\n.hint{flex:0 0 auto;border-top:1px solid var(--sm-line);padding:2px 8px;color:var(--sm-muted);font:600 10px/1.35 var(--sm-font);text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n.drag-hint{display:none}\n.tooltip{position:fixed;z-index:20;width:284px;max-width:min(284px,calc(100vw - 16px));pointer-events:auto;background:var(--sm-bg);color:var(--sm-ink);border:1.5px solid var(--sm-line);border-radius:12px;box-shadow:0 3px 0 var(--sm-line),0 10px 26px rgba(15,23,42,.16);padding:10px 11px;font-family:var(--sm-font);opacity:0;visibility:hidden;max-height:min(72vh,520px);overflow-y:auto;overscroll-behavior:contain}\n.tooltip[data-visible=\"true\"]{opacity:1;visibility:visible}\n.tooltip.pinned{border-color:var(--sm-accent);box-shadow:0 3px 0 var(--sm-line),0 10px 24px rgba(15,23,42,.22)}\n.tooltip .tip-head{flex-wrap:wrap}\n.tooltip .preview-title{min-width:0;overflow-wrap:anywhere}\n.preview-state{display:inline-block;font:700 9.5px/1.25 var(--sm-font);color:var(--sm-accent-strong);background:var(--sm-start-bg);border:1px solid var(--sm-start-line);border-radius:4px;padding:1px 4px;vertical-align:1px}\n.preview-actions{display:flex;align-items:center;gap:4px;flex:0 0 auto;margin-left:auto}\n.preview-btn{border:1px solid var(--sm-line);background:var(--sm-soft);color:var(--sm-ink);border-radius:6px;padding:1px 5px;font:700 10px/1.5 var(--sm-font);cursor:pointer;white-space:nowrap}\n.preview-btn:hover{border-color:var(--sm-accent);color:var(--sm-accent-strong)}\n.preview-btn[aria-pressed=\"true\"]{background:var(--sm-accent);border-color:var(--sm-accent);color:#fff}\n.preview-close{font-size:13px;line-height:1.15;padding:0 5px}\n.preview-load{margin-left:6px}\n.tooltip .tip-row{flex:0 0 auto}\n.tooltip .tip-text{white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word}\n.tooltip .tip-hint{flex:0 0 auto}\n.resize-grip{position:absolute;right:1px;bottom:1px;width:16px;height:16px;padding:0;margin:0;border:0;border-radius:0 0 13px 0;background:linear-gradient(135deg,transparent 0 42%,var(--sm-muted) 42% 48%,transparent 48% 58%,var(--sm-muted) 58% 64%,transparent 64% 74%,var(--sm-muted) 74% 80%,transparent 80%);cursor:nwse-resize;z-index:15;opacity:.85;touch-action:none;pointer-events:auto}\n.resize-grip:hover,.resize-grip:focus-visible{opacity:1;outline:2px solid var(--sm-accent);outline-offset:-2px}\n.panel[data-state=\"collapsed\"] .resize-grip{display:none}\n.tip-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font:800 12px/1.35 var(--sm-font);margin-bottom:6px}\n.tip-dur{font:700 11px/1.2 var(--sm-font);color:var(--sm-accent-strong);background:var(--sm-start-bg);border:1px solid var(--sm-start-line);border-radius:999px;padding:2px 6px;white-space:nowrap}\n.tip-row{display:grid;grid-template-columns:40px minmax(0,1fr);gap:7px;margin-top:5px;font:500 11px/1.5 var(--sm-font)}\n.tip-k{color:var(--sm-muted);font-weight:800;font-size:11px;padding-top:2px;letter-spacing:.02em}\n.tip-v{display:flex;flex-direction:column;gap:3px;min-width:0}\n.tip-time{align-self:flex-start;display:inline-block;font:700 11px/1.3 var(--sm-font);color:var(--sm-accent-strong);background:var(--sm-start-bg);border:1px solid var(--sm-start-line);border-radius:6px;padding:1px 5px;white-space:nowrap}\n.tip-text{color:var(--sm-ink);word-break:break-word}\n.tip-text.is-empty{color:var(--sm-muted);font-style:italic}\n.tip-hint{margin-top:8px;padding-top:6px;border-top:1px dashed var(--sm-line);color:var(--sm-muted);font:500 10.5px/1.4 var(--sm-font)}\n@media (prefers-color-scheme: dark){\n  .scope{border-left-color:#64748b;background:var(--sm-bg)}\n  .scope[data-loaded=\"false\"]{border-left-color:#475569;background:var(--sm-soft)}\n  .scope[data-active=\"true\"]{background:#12304d;border-color:#60a5fa;border-left-color:#60a5fa;box-shadow:0 0 0 2px #60a5fa,inset 0 0 0 1px #0b1420}\n  .scope[data-active=\"true\"] .turn-tag{color:#0b1420;background:#93c5fd;border-color:#93c5fd}\n  .thumb{border-left-color:#93c5fd;border-right-color:#93c5fd;background:rgba(96,165,250,.18);box-shadow:0 0 0 1px #0b1420}\n  .result mark{background:#854d0e;color:#fef3c7}\n  .result:hover,.result:focus-visible{background:#12304d}\n  .edge-clock{background:rgba(15,23,42,.35)}\n  .tooltip{box-shadow:0 3px 0 var(--sm-line),0 10px 24px rgba(0,0,0,.45)}\n  .preview-state{background:#12304d;color:#bae6fd;border-color:#38bdf8}\n}\n@media (prefers-reduced-motion: reduce){\n  .scope,.edge,.result,.tooltip{transition:none !important}\n}\n";

function esc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
    return ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '"' ? '&quot;' : '&#39;';
  });
}

function detectStrings() {
  var lang = '';
  try { lang = ((document.documentElement && document.documentElement.lang) || '').toLowerCase(); } catch (e) {}
  if (!lang) { try { lang = (navigator.language || '').toLowerCase(); } catch (e2) {} }
  var zh = lang.indexOf('zh') === 0;
  if (zh) {
    return {
      lang: 'zh', title: '会话地图', count: function (n) { return n + ' 轮'; }, empty: '暂无对话轮次',
      collapse: '折叠地图', expand: '展开地图', startLabel: '开头', endLabel: '结尾',
      jumpStart: function (n, t) { return '跳转到第 ' + n + ' 轮开头' + (t ? '（' + t + '）' : ''); },
      jumpEnd: function (n, t) { return '跳转到第 ' + n + ' 轮结尾' + (t ? '（' + t + '）' : ''); },
      turnLabel: function (n) { return '第 ' + n + ' 轮'; },
      promptLabel: 'YOU', responseLabel: 'REPLY', tipHint: '悬停看详情 · 点块空白/固定钉到右侧 · 点 T 后 ↑/↓ 切换 begin/start/end',
      noPrompt: '（无文字提问）', emptyPreview: '（无文字预览）', navLabel: '会话地图',
      partialHint: '仅已加载轮次 · 上=开头 下=结尾',
      outlineHint: function (total, loaded) { return total === loaded ? ('共 ' + total + ' 轮') : ('共 ' + total + ' 轮 · 已载入 ' + loaded); },
      youBar: 'YOU · 对话开始', replyBar: 'REPLY · 对话结束',
      youHint: '上沿 = 开头 · 点击跳到这一轮起点', replyHint: '下沿 = 结尾 · 点击跳到这一轮终点',
      noTime: '未标注', unloaded: '未加载', loadingTurn: '正在加载历史…', loadFailed: '无法加载该轮历史',
      duration: function (t) { return '耗时 ' + t; }, dragHint: '拖动标题栏移动 · 双击复位',
      densityName: function (d) { return d === 'minimal' ? '极简' : '默认'; },
      densityAria: function (cur, next) { return '简化等级：' + (cur === 'minimal' ? '极简' : '默认') + ' · 点击切换到' + (next === 'minimal' ? '极简' : '默认'); },
      previewLabel: '轮次展开预览', previewPinned: '已固定', previewPeek: '悬停预览', previewPinDock: '固定到右侧', previewPin: '固定', previewUnpin: '取消固定', previewClose: '关闭预览', previewLoad: '加载并查看',
      previewFullHint: '已加载全文（最多 1200 字符/侧）', previewExcerptHint: '开头/结尾摘录（最多 200/240 字符）',
      resizeTitle: '拖动调整面板大小 · 方向键微调 · 双击或 Home 复位',
      toolsTitle: '定位与搜索', jumpAria: '快速定位到某一轮', jumpLabel: '定位',
      jumpReadout: function (t, n) { return t === null || t === undefined ? '— / ' + n : 'T' + t + ' / ' + n; },
      searchPlaceholder: '搜索开头/结尾片段…', searchLabel: '搜索每轮开头或结尾摘录（最多 200/240 字符）；Enter 跳转，Esc 清空',
      searchCount: function (n, capped) { return capped ? (n + '+ 个匹配（仅显示前 ' + n + ' 条）') : (n + ' 个匹配'); }, searchEmpty: '无匹配', searchClear: '清空搜索',
      searchGo: function (t) { return '跳转到第 ' + t + ' 轮'; }, searchYou: 'YOU', searchReply: 'REPLY',
      unloadedHint: '该轮历史尚未加载 · 点击上/下沿载入'
    };
  }
  return {
    lang: 'en', title: 'Session Map', count: function (n) { return n + (n === 1 ? ' turn' : ' turns'); }, empty: 'No turns yet',
    collapse: 'Collapse map', expand: 'Expand map', startLabel: 'START', endLabel: 'END',
    jumpStart: function (n, t) { return 'Jump to start of turn ' + n + (t ? ' (' + t + ')' : ''); },
    jumpEnd: function (n, t) { return 'Jump to end of turn ' + n + (t ? ' (' + t + ')' : ''); },
    turnLabel: function (n) { return 'Turn ' + n; },
    promptLabel: 'YOU', responseLabel: 'REPLY', tipHint: 'Hover for details · Click blank / Pin to dock right · Click T then ↑/↓ cycles begin/start/end',
    noPrompt: '(no text prompt)', emptyPreview: '(no preview)', navLabel: 'Session mini map',
    partialHint: 'Loaded turns only · Top=start Bottom=end',
    outlineHint: function (total, loaded) { return loaded === total ? (total + (total === 1 ? ' turn' : ' turns')) : (total + ' turns · ' + loaded + ' loaded'); },
    youBar: 'YOU · START', replyBar: 'REPLY · END',
    youHint: 'Top edge = start · click to jump to turn start', replyHint: 'Bottom edge = end · click to jump to turn end',
    noTime: 'no time', unloaded: 'not loaded', loadingTurn: 'Loading history…', loadFailed: 'Could not load that turn',
    duration: function (t) { return 'duration ' + t; }, dragHint: 'Drag header to move · Double-click to reset',
    densityName: function (d) { return d === 'minimal' ? 'Minimal' : 'Default'; },
    densityAria: function (cur, next) { return 'Detail level: ' + (cur === 'minimal' ? 'Minimal' : 'Default') + ' · click for ' + (next === 'minimal' ? 'Minimal' : 'Default'); },
    previewLabel: 'Expanded turn preview', previewPinned: 'Pinned', previewPeek: 'Hover preview', previewPinDock: 'Pin to right', previewPin: 'Pin', previewUnpin: 'Unpin', previewClose: 'Close preview', previewLoad: 'Load and view',
    previewFullHint: 'Loaded full text (max 1200 chars/side)', previewExcerptHint: 'Start/end excerpts (max 200/240 chars)',
    resizeTitle: 'Drag to resize panel · Arrow keys fine-tune · Double-click or Home resets',
    toolsTitle: 'Locate & Search', jumpAria: 'Quick jump to a turn', jumpLabel: 'Jump',
    jumpReadout: function (t, n) { return t === null || t === undefined ? '— / ' + n : 'T' + t + ' / ' + n; },
    searchPlaceholder: 'Search start/end excerpts…', searchLabel: 'Search each turn start/end excerpts (max 200/240 chars); Enter jumps, Esc clears',
    searchCount: function (n, capped) { return capped ? (n + '+ matches (showing first ' + n + ')') : (n + (n === 1 ? ' match' : ' matches')); }, searchEmpty: 'No matches', searchClear: 'Clear search',
    searchGo: function (t) { return 'Jump to turn ' + t; }, searchYou: 'YOU', searchReply: 'REPLY',
    unloadedHint: 'This turn is not loaded yet · click an edge to load it'
  };
}

function isEditable(target) {
  if (!target || !target.closest) return false;
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]'));
}
function isEditableNode(node) {
  if (!node || node.nodeType !== 1) return false;
  if (node.matches && node.matches('input, textarea, select, [role="textbox"]')) return true;
  var ce = node.getAttribute ? node.getAttribute('contenteditable') : null;
  return ce === '' || ce === 'true' || ce === 'plaintext-only';
}
function isEditableEvent(ev) {
  if (!ev) return false;
  var path = typeof ev.composedPath === 'function' ? ev.composedPath() : [];
  for (var i = 0; i < path.length; i++) { if (isEditableNode(path[i])) return true; }
  return isEditableNode(ev.target) || isEditable(ev.target);
}
function isFiniteRect(r) { return r && r.width > 0.5 && r.height > 0.5; }
var sleepTimers = [];
function sleep(ms) {
  return new Promise(function (resolve) {
    var id = setTimeout(function () {
      var ix = sleepTimers.indexOf(id);
      if (ix >= 0) sleepTimers.splice(ix, 1);
      resolve();
    }, ms);
    sleepTimers.push(id);
  });
}

function findConversation(preferred) {
  if (!document || !document.querySelectorAll) return null;
  var list = document.querySelectorAll('[data-conversation-content]');
  var candidates = [];
  for (var i = 0; i < list.length; i++) {
    var el = list[i];
    var r;
    try { r = el.getBoundingClientRect(); } catch (e) { continue; }
    if (!r || r.width < 40 || r.height < 80) continue;
    if (!el.querySelector('[data-chat-flow]')) continue;
    candidates.push({ el: el, area: r.width * r.height, phase: el.getAttribute('data-content-phase') || '', hasSession: !!el.getAttribute('data-conversation-session') });
  }
  if (!candidates.length) return null;
  var active = candidates.filter(function (c) { return c.phase === 'active' && c.hasSession; });
  if (active.length) {
    active.sort(function (a, b) { return b.area - a.area; });
    return active[0].el;
  }
  if (preferred && preferred.isConnected) {
    for (var p = 0; p < candidates.length; p++) if (candidates[p].el === preferred) return preferred;
  }
  var withSession = candidates.filter(function (c) { return c.hasSession; });
  var pool = withSession.length ? withSession : candidates;
  pool.sort(function (a, b) { return b.area - a.area; });
  return pool[0].el;
}

function findColumn(conv) {
  if (!conv) return null;
  var flows = conv.querySelectorAll('[data-chat-flow]');
  for (var i = 0; i < flows.length; i++) {
    var el = flows[i];
    if (el.closest && el.closest('[data-chat-turn], [data-chat-group-key], [data-step-process-content]')) continue;
    return el;
  }
  return conv.querySelector('[data-chat-flow]');
}

function findScroller(column, conv) {
  var el = column ? column.parentElement : null;
  var firstOverflow = null;
  while (el && el !== document.body && el !== document.documentElement) {
    var cs = null;
    try { cs = getComputedStyle(el); } catch (e) { break; }
    var oy = cs && cs.overflowY ? cs.overflowY : '';
    if (/(auto|scroll|overlay)/.test(oy)) {
      if (!firstOverflow) firstOverflow = el;
      if (el.scrollHeight > el.clientHeight + 2) return el;
    }
    if (el === conv) break;
    el = el.parentElement;
  }
  if (firstOverflow) return firstOverflow;
  var fallback = conv ? conv.querySelector('[data-conversation-scroll]') : null;
  if (fallback) return fallback;
  return column ? column.parentElement : null;
}

function clipText(text, limit) {
  var raw = String(text || '');
  var cap = Math.max(160, limit * 8);
  if (raw.length > cap) raw = raw.slice(0, cap);
  var normalized = raw.replace(/\s+/g, ' ').trim();
  if (normalized.length > limit * 2) normalized = normalized.slice(0, limit * 2);
  return normalized;
}

var SKIP_TAGS = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, BUTTON: 1, SVG: 1, TEXTAREA: 1, SELECT: 1, INPUT: 1 };
function extractPreviewText(root, limit) {
  if (!root) return '';
  var budget = Math.max(80, limit * 2);
  var out = '';
  function walk(node) {
    if (!node || out.length >= budget) return;
    if (node.nodeType === 3) {
      var nv = node.nodeValue || '';
      var remain = budget - out.length;
      if (remain > 0 && nv) out += nv.slice(0, remain) + ' ';
      return;
    }
    if (node.nodeType !== 1) return;
    var tag = node.tagName ? String(node.tagName).toUpperCase() : '';
    if (SKIP_TAGS[tag]) return;
    if (node.getAttribute) {
      if (node.getAttribute('aria-hidden') === 'true') return;
      if (node.hasAttribute('data-sm-skip')) return;
    }
    for (var c = node.firstChild; c; c = c.nextSibling) walk(c);
  }
  walk(root);
  return clipText(out, limit);
}

function getService(ctx, name) {
  if (!ctx) return null;
  try { if (ctx[name]) return ctx[name]; } catch (e0) {}
  try { if (typeof ctx.get === 'function') { var s = ctx.get(name); if (s) return s; } } catch (e1) {}
  try { if (ctx.reflect && typeof ctx.reflect.get === 'function') { var s2 = ctx.reflect.get(name); if (s2) return s2; } } catch (e2) {}
  try { if (name in ctx && ctx[name]) return ctx[name]; } catch (e3) {}
  return null;
}

function createController(ctx) {
  var disposed = false;
  var strings = detectStrings();
  var collapsed = false;
  try { collapsed = window.localStorage.getItem(COLLAPSE_KEY) === '1'; } catch (e) {}
  var density = 'default';
  try { density = normalizeDensity(window.localStorage.getItem(DENSITY_KEY)); } catch (eDen) { density = 'default'; }

  var host = null, shadow = null, panel = null, titleEl = null, countEl = null, toggleBtn = null, densityBtn = null;
  var headerEl = null, youBarEl = null, replyBarEl = null, miniEl = null;
  var mapScroll = null, track = null, thumbEl = null, tooltipEl = null, pinnedEl = null, emptyEl = null, hintEl = null;
  var toolsEl = null, jumpInput = null, jumpReadoutEl = null, searchInput = null, searchClearBtn = null, searchCountEl = null, searchResultsEl = null, statusEl = null;
  var globalStyle = null, globalStyleOwned = false;

  var convEl = null, columnEl = null, scrollerEl = null, composerEl = null;
  var scopes = [], layout = null, activeTurn = null, hoverTurn = null, focusTurn = null, pinnedTurn = null, pinTarget = null, pinSettled = false;
  var navTurn = null, navAnchor = null, hintBase = '';
  var activeSessionKey = null;
  var scopeEls = Object.create(null);
  var promptByTurn = Object.create(null);
  var responseByTurn = Object.create(null);
  var timeByTurn = Object.create(null);
  var durationByTurn = Object.create(null);
  var loadedTurnMap = Object.create(null);
  var turnInfoByTurn = Object.create(null);
  var turnIndex = [];
  var sliderTurns = [];
  var markedNavs = [];

  var sessionsSvc = null, listUnsub = null, sessionUnsubs = [];
  var sessionId = null, boundBinding = null, boundSession = null, outlineFace = null;
  var outlineTurns = [], outlineSource = 'dom';
  var lastSnapRef = null, lastTimingsRef = null, lastEventRevision = -1, lastEventChangeKind = null;
  var snapTimingsByTurn = Object.create(null), eventTimingsByTurn = Object.create(null);
  var timingsByTurn = Object.create(null);
  var searchResults = [], lastSearchSig = '', searchActiveIndex = -1;
  var pseudoLayout = false;
  var sliderDragging = false, loadingTurn = null, jumpGen = 0;
  var statusTimer = 0;

  var resizeObs = null, mutationObs = null, bodyObs = null, convObs = null;
  var rafScroll = 0, rafMeasure = 0, rafResize = 0, rafMap = 0;
  var timerMeasure = 0, timerAdopt = 0, timerFlash = 0, timerPin = 0, timerJump = 0, timerBodyObs = 0;
  var timerSessionBind = 0, timerSessionSnap = 0, timerSearch = 0, timerSlider = 0;
  var flashTurn = null;
  var bound = false;

  var dock = { mode: 'float', x: null, y: null };
  try {
    var rawDock = window.localStorage.getItem(DOCK_KEY);
    var parsedDock = rawDock ? JSON.parse(rawDock) : null;
    var norm = normalizeDockState(parsedDock, window.innerWidth, window.innerHeight);
    if (norm && norm.x !== null && norm.y !== null) { dock.x = norm.x; dock.y = norm.y; }
  } catch (eDock) { dock = { mode: 'float', x: null, y: null }; }
  var dragState = null;
  var dragListenersBound = false;
  var size = { w: null, h: null };
  try {
    var rawSize = window.localStorage.getItem(SIZE_KEY);
    if (rawSize) size = normalizePanelSize(JSON.parse(rawSize), window.innerWidth, window.innerHeight);
  } catch (eSize) { size = { w: null, h: null }; }
  var sessionLayouts = Object.create(null);
  var sessionLayoutKey = '';
  try {
    var rawLayouts = window.localStorage.getItem(SESSION_LAYOUTS_KEY);
    var parsedLayouts = rawLayouts ? JSON.parse(rawLayouts) : null;
    if (parsedLayouts && typeof parsedLayouts === 'object' && !Array.isArray(parsedLayouts)) {
      var lkeys = Object.keys(parsedLayouts);
      for (var lki = 0; lki < lkeys.length && lki < MAX_SESSION_LAYOUTS; lki++) {
        var lrec = parsedLayouts[lkeys[lki]];
        if (!lrec || typeof lrec !== 'object') continue;
        var lnorm = {};
        if (isFiniteNumber(lrec.x)) lnorm.x = lrec.x;
        if (isFiniteNumber(lrec.y)) lnorm.y = lrec.y;
        if (isFiniteNumber(lrec.w) && lrec.w > 0) lnorm.w = lrec.w;
        if (isFiniteNumber(lrec.h) && lrec.h > 0) lnorm.h = lrec.h;
        if (isFiniteNumber(lrec.pinnedTurn) && lrec.pinnedTurn >= 0) lnorm.pinnedTurn = Math.floor(lrec.pinnedTurn);
        sessionLayouts[lkeys[lki]] = lnorm;
      }
    }
  } catch (eLayouts) { sessionLayouts = Object.create(null); }
  var resizeState = null, resizeListenersBound = false;
  var resizeHandle = null;
  var previewTurn = null, pinnedPreviewTurn = null, previewHovered = false, timerPreviewHide = 0;
  var hoverSuppress = null;

  function currentSessionLayoutKey() { return sessionId || activeSessionKey || ''; }
  function saveSessionLayout(key) {
    var k = key || sessionLayoutKey;
    if (!k) return;
    try {
      delete sessionLayouts[k];
      sessionLayouts[k] = {
        x: dock.x === null ? null : Math.round(dock.x),
        y: dock.y === null ? null : Math.round(dock.y),
        w: size.w, h: size.h,
        pinnedTurn: pinnedPreviewTurn
      };
      var keys = Object.keys(sessionLayouts);
      while (keys.length > MAX_SESSION_LAYOUTS) { var oldest = keys.shift(); delete sessionLayouts[oldest]; }
      window.localStorage.setItem(SESSION_LAYOUTS_KEY, JSON.stringify(sessionLayouts));
    } catch (eSL) {}
  }
  function applySessionLayout(key) {
    var rec = sessionLayouts[key];
    if (!rec) { pinnedPreviewTurn = null; hidePinnedCard(); return; }
    var nd = normalizeDockState({ mode: 'float', x: rec.x, y: rec.y }, window.innerWidth, window.innerHeight);
    if (nd && nd.x !== null && nd.y !== null) { dock.x = nd.x; dock.y = nd.y; } else { dock.x = null; dock.y = null; }
    var ns = normalizePanelSize({ w: rec.w, h: rec.h }, window.innerWidth, window.innerHeight);
    size = { w: ns.w, h: ns.h };
    pinnedPreviewTurn = (isFiniteNumber(rec.pinnedTurn) && rec.pinnedTurn >= 0 && Math.floor(rec.pinnedTurn) === rec.pinnedTurn) ? rec.pinnedTurn : null;
  }
  function syncSessionLayout() {
    var key = currentSessionLayoutKey();
    if (!key || key === sessionLayoutKey) return;
    if (sessionLayoutKey) saveSessionLayout(sessionLayoutKey);
    sessionLayoutKey = key;
    if (host) host.setAttribute('data-sm-layout-key', sessionLayoutKey);
    hideTooltipNow(); hidePinnedCard(); hoverTurn = null; focusTurn = null; previewHovered = false;
    pinnedPreviewTurn = null;
    if (sessionLayouts[key]) applySessionLayout(key);
    syncDockUi();
    try { if (convEl) syncGeometry(convEl, columnEl); } catch (eSyncL) {}
    scheduleMeasure(0);
  }
  function persistDock() {
    try { window.localStorage.setItem(DOCK_KEY, JSON.stringify({ mode: 'float', x: dock.x, y: dock.y })); } catch (e1) {}
    if (sessionLayoutKey) saveSessionLayout(sessionLayoutKey);
  }
  function syncDockUi() {
    dock.mode = 'float';
    if (host) host.setAttribute('data-sm-dock', 'float');
    if (panel) panel.setAttribute('data-dock', 'float');
  }
  function bindDragListeners() {
    if (dragListenersBound) return;
    dragListenersBound = true;
    window.addEventListener('pointermove', onDragMove, { passive: false });
    window.addEventListener('pointerup', onDragEnd, { passive: false });
    window.addEventListener('pointercancel', onDragCancel, { passive: false });
    window.addEventListener('blur', onDragCancel);
    window.addEventListener('lostpointercapture', onDragCancel, true);
  }
  function removeDragListeners() {
    if (!dragListenersBound) return;
    dragListenersBound = false;
    try { window.removeEventListener('pointermove', onDragMove, { passive: false }); } catch (e1) {}
    try { window.removeEventListener('pointerup', onDragEnd, { passive: false }); } catch (e2) {}
    try { window.removeEventListener('pointercancel', onDragCancel, { passive: false }); } catch (e3) {}
    try { window.removeEventListener('blur', onDragCancel); } catch (e4) {}
    try { window.removeEventListener('lostpointercapture', onDragCancel, true); } catch (e5) {}
  }
  function restoreDragOrigin(origin) {
    if (!origin) return;
    dock.mode = 'float'; dock.x = origin.origX; dock.y = origin.origY;
    syncDockUi();
    if (convEl) syncGeometry(convEl, columnEl); else scheduleMeasure(0);
  }
  function onHeaderPointerDown(ev) {
    if (disposed || !ev || !host || host.style.display === 'none') return;
    if (ev.target && ev.target.closest && ev.target.closest('input, textarea, select, button, [data-sm-tools]')) return;
    if (typeof ev.button === 'number' && ev.button !== 0) return;
    if (typeof ev.isPrimary === 'boolean' && !ev.isPrimary) return;
    if (dragState) return;
    var rect = host.getBoundingClientRect();
    dragState = {
      pointerId: ev.pointerId, startX: ev.clientX, startY: ev.clientY,
      origLeft: rect.left, origTop: rect.top, width: rect.width, height: rect.height,
      origX: dock.x, origY: dock.y, moved: false
    };
    try { if (headerEl && headerEl.setPointerCapture && ev.pointerId !== undefined) headerEl.setPointerCapture(ev.pointerId); } catch (eCap) {}
    bindDragListeners();
    hideTooltip();
    if (ev.preventDefault) ev.preventDefault();
  }
  function onDragMove(ev) {
    if (!dragState || disposed || !host) return;
    if (ev.pointerId !== undefined && dragState.pointerId !== undefined && ev.pointerId !== dragState.pointerId) return;
    if (typeof ev.buttons === 'number' && ev.buttons === 0) { onDragCancel(ev); return; }
    var dx = ev.clientX - dragState.startX;
    var dy = ev.clientY - dragState.startY;
    if (!dragState.moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
    dragState.moved = true;
    var clamped = clampPanelPosition({ left: dragState.origLeft + dx, top: dragState.origTop + dy, width: dragState.width, height: dragState.height }, window.innerWidth, window.innerHeight, 4);
    host.style.left = Math.round(clamped.left) + 'px';
    host.style.top = Math.round(clamped.top) + 'px';
    dock.mode = 'float'; dock.x = Math.round(clamped.left); dock.y = Math.round(clamped.top);
    syncDockUi();
    if (ev.preventDefault) ev.preventDefault();
  }
  function onDragEnd(ev) {
    if (!dragState) return;
    if (ev.pointerId !== undefined && dragState.pointerId !== undefined && ev.pointerId !== dragState.pointerId) return;
    var ended = dragState;
    var px = ev.clientX, py = ev.clientY;
    dragState = null;
    removeDragListeners();
    if (!ended.moved) { restoreDragOrigin(ended); return; }
    var clamped = clampPanelPosition({ left: ended.origLeft + (px - ended.startX), top: ended.origTop + (py - ended.startY), width: ended.width, height: ended.height }, window.innerWidth, window.innerHeight, 4);
    dock.mode = 'float'; dock.x = Math.round(clamped.left); dock.y = Math.round(clamped.top);
    persistDock(); syncDockUi();
    if (convEl) syncGeometry(convEl, columnEl);
    scheduleMeasure(0);
  }
  function onDragCancel() {
    if (!dragState) return;
    var ended = dragState;
    dragState = null;
    removeDragListeners();
    restoreDragOrigin(ended);
  }
  function onHeaderDblClick(ev) {
    if (disposed || !ev) return;
    if (ev.target && ev.target.closest && ev.target.closest('input, textarea, select, button, [data-sm-tools]')) return;
    dock.x = null; dock.y = null;
    persistDock(); syncDockUi();
    if (convEl) syncGeometry(convEl, columnEl);
    scheduleMeasure(0);
  }

  function persistSize() {
    try {
      if (size.w === null && size.h === null) window.localStorage.removeItem(SIZE_KEY);
      else window.localStorage.setItem(SIZE_KEY, JSON.stringify({ w: size.w, h: size.h }));
    } catch (eSizePersist) {}
    if (sessionLayoutKey) saveSessionLayout(sessionLayoutKey);
  }
  function applySizeLive() {
    if (convEl) syncGeometry(convEl, columnEl);
    scheduleMeasure(0);
  }
  function resetPanelSize() {
    size = { w: null, h: null };
    persistSize();
    applySizeLive();
  }
  function bindResizeListeners() {
    if (resizeListenersBound) return;
    resizeListenersBound = true;
    window.addEventListener('pointermove', onResizeMove, { passive: false });
    window.addEventListener('pointerup', onResizeEnd, { passive: false });
    window.addEventListener('pointercancel', onResizeCancel, { passive: false });
    window.addEventListener('blur', onResizeCancel);
  }
  function removeResizeListeners() {
    if (!resizeListenersBound) return;
    resizeListenersBound = false;
    try { window.removeEventListener('pointermove', onResizeMove, { passive: false }); } catch (eR1) {}
    try { window.removeEventListener('pointerup', onResizeEnd, { passive: false }); } catch (eR2) {}
    try { window.removeEventListener('pointercancel', onResizeCancel, { passive: false }); } catch (eR3) {}
    try { window.removeEventListener('blur', onResizeCancel); } catch (eR4) {}
  }
  function onResizePointerDown(ev) {
    if (disposed || !ev || !host || host.style.display === 'none' || collapsed) return;
    if (typeof ev.button === 'number' && ev.button !== 0) return;
    if (typeof ev.isPrimary === 'boolean' && !ev.isPrimary) return;
    if (resizeState) return;
    var rect = host.getBoundingClientRect();
    resizeState = {
      pointerId: ev.pointerId, startX: ev.clientX, startY: ev.clientY,
      startW: rect.width, startH: rect.height,
      origSize: { w: size.w, h: size.h }, moved: false
    };
    try { if (resizeHandle && resizeHandle.setPointerCapture && ev.pointerId !== undefined) resizeHandle.setPointerCapture(ev.pointerId); } catch (eRCap) {}
    bindResizeListeners();
    if (ev.preventDefault) ev.preventDefault();
    if (ev.stopPropagation) ev.stopPropagation();
  }
  function onResizeMove(ev) {
    if (!resizeState || disposed || !host) return;
    if (ev.pointerId !== undefined && resizeState.pointerId !== undefined && ev.pointerId !== resizeState.pointerId) return;
    if (typeof ev.buttons === 'number' && ev.buttons === 0) { onResizeCancel(ev); return; }
    var dx = ev.clientX - resizeState.startX;
    var dy = ev.clientY - resizeState.startY;
    if (!resizeState.moved && Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
    resizeState.moved = true;
    var norm = normalizePanelSize({ w: Math.max(1, resizeState.startW + dx), h: Math.max(1, resizeState.startH + dy) }, window.innerWidth, window.innerHeight);
    size.w = norm.w; size.h = norm.h;
    applySizeLive();
    if (ev.preventDefault) ev.preventDefault();
  }
  function onResizeEnd(ev) {
    if (!resizeState) return;
    if (ev.pointerId !== undefined && resizeState.pointerId !== undefined && ev.pointerId !== resizeState.pointerId) return;
    var ended = resizeState;
    resizeState = null;
    removeResizeListeners();
    if (ended.moved) { persistSize(); applySizeLive(); }
  }
  function onResizeCancel() {
    if (!resizeState) return;
    var ended = resizeState;
    size.w = ended.origSize.w; size.h = ended.origSize.h;
    resizeState = null;
    removeResizeListeners();
    applySizeLive();
  }
  function onResizeDblClick(ev) {
    if (disposed || !ev) return;
    if (ev.preventDefault) ev.preventDefault();
    if (ev.stopPropagation) ev.stopPropagation();
    resetPanelSize();
  }
  function onResizeKeyDown(ev) {
    if (disposed || !ev || !host || collapsed) return;
    var key = ev.key ? String(ev.key) : '';
    if (key === 'Home' || key === '0') {
      if (ev.preventDefault) ev.preventDefault();
      if (ev.stopPropagation) ev.stopPropagation();
      resetPanelSize();
      return;
    }
    if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'ArrowUp' && key !== 'ArrowDown') return;
    if (ev.preventDefault) ev.preventDefault();
    if (ev.stopPropagation) ev.stopPropagation();
    var step = ev.shiftKey ? 48 : 16;
    var rect = host.getBoundingClientRect();
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      var curW = size.w !== null ? size.w : Math.round(rect.width);
      var normW = normalizePanelSize({ w: curW + (key === 'ArrowRight' ? step : -step), h: size.h }, window.innerWidth, window.innerHeight);
      size.w = normW.w;
    } else {
      var curH = size.h !== null ? size.h : Math.round(rect.height);
      var normH = normalizePanelSize({ w: size.w, h: curH + (key === 'ArrowDown' ? step : -step) }, window.innerWidth, window.innerHeight);
      size.h = normH.h;
    }
    persistSize();
    applySizeLive();
  }

  function ensureGlobalStyle() {
    var styleId = GLOBAL_STYLE_ID;
    var existing = document.getElementById(styleId);
    if (existing) {
      var n = 0;
      do { n++; styleId = GLOBAL_STYLE_ID + '-rule-' + n; existing = document.getElementById(styleId); } while (existing);
    }
    globalStyle = document.createElement('style');
    globalStyle.id = styleId;
    globalStyle.setAttribute('data-dsh-session-minimap-owned', '1');
    globalStyle.textContent = '[' + NATIVE_ATTR + '="1"]{display:none !important;}';
    (document.head || document.documentElement).appendChild(globalStyle);
    globalStyleOwned = true;
  }

  function syncDensityUi() {
    if (panel) panel.setAttribute('data-density', density);
    if (host) host.setAttribute('data-density', density);
    if (densityBtn) {
      var label = strings.densityName(density);
      var next = nextDensity(density);
      densityBtn.textContent = label;
      densityBtn.setAttribute('data-density', density);
      densityBtn.setAttribute('aria-label', strings.densityAria(density, next));
      densityBtn.setAttribute('title', strings.densityAria(density, next));
    }
  }

  function buildDom() {
    host = document.createElement('aside');
    host.id = HOST_ID;
    host.setAttribute('data-dsh-session-minimap', '');
    host.setAttribute('data-sm-dock', 'float');
    host.setAttribute('data-density', density);
    host.setAttribute('data-sm-outline', outlineSource);
    host.setAttribute('data-sm-timings', '0');
    host.style.cssText = 'all:initial;position:fixed;z-index:60;display:none;pointer-events:none;box-sizing:border-box;';
    shadow = host.attachShadow({ mode: 'open' });
    var style = document.createElement('style');
    style.textContent = STYLE_TEXT;
    shadow.appendChild(style);

    panel = document.createElement('div');
    panel.className = 'panel';
    panel.setAttribute('data-sm-panel', '');
    panel.setAttribute('data-dock', 'float');
    panel.setAttribute('data-density', density);
    panel.setAttribute('data-state', collapsed ? 'collapsed' : 'expanded');
    panel.innerHTML =
      '<div class="head" data-sm-header>' +
        '<button type="button" class="toggle" data-sm-toggle aria-label="" title=""></button>' +
        '<span class="grip" data-sm-grip aria-hidden="true">⋮⋮</span>' +
        '<span class="title"></span>' +
        '<span class="count" data-sm-count></span>' +
        '<span class="collapsed-meta"><span class="mini" data-sm-mini aria-live="polite" aria-atomic="true"></span></span>' +
        '<button type="button" class="density-btn" data-sm-density-btn aria-label="" title=""></button>' +
      '</div>' +
      '<div class="you-bar" data-sm-you-bar><span class="bar-badge"></span><span class="bar-hint"></span></div>' +
      '<div class="mapwrap"><div class="map" data-sm-map-scroll><div class="track" data-sm-track><div class="thumb" data-sm-thumb></div></div></div><div class="empty" data-sm-empty></div></div>' +
      '<div class="reply-bar" data-sm-reply-bar><span class="bar-badge"></span><span class="bar-hint"></span></div>' +
      '<section class="tools" data-sm-tools>' +
        '<div class="tools-head"><span class="tools-title"></span><span class="status" data-sm-status role="status" aria-live="polite"></span></div>' +
        '<div class="tool-row jump-row">' +
          '<label class="tool-k" for="dsh-sm-jump"></label>' +
          '<input type="range" class="jump" id="dsh-sm-jump" data-sm-jump min="0" max="0" step="1" value="0" aria-label="">' +
          '<span class="jump-readout" data-sm-jump-readout></span>' +
        '</div>' +
        '<div class="tool-row search-row">' +
          '<div class="search-box">' +
            '<input type="search" class="search" data-sm-search placeholder="" aria-label="" autocomplete="off" spellcheck="false" maxlength="120" aria-controls="dsh-sm-search-results" role="combobox" aria-autocomplete="list" aria-expanded="false">' +
            '<button type="button" class="search-clear" data-sm-search-clear aria-label="" title="" hidden>×</button>' +
          '</div>' +
        '</div>' +
        '<div class="search-meta" data-sm-search-count role="status" aria-live="polite"></div>' +
        '<div class="search-results" id="dsh-sm-search-results" data-sm-search-results role="listbox" aria-label=""></div>' +
      '</section>' +
      '<div class="hint" data-sm-hint></div>' +
      '<div class="drag-hint" data-sm-drag-hint></div>' +
      '<button type="button" class="resize-grip" data-sm-resize aria-label="" title=""></button>' +
      '<div class="tooltip" id="dsh-sm-tooltip" data-sm-tooltip data-sm-preview data-visible="false" role="region" aria-live="polite" aria-label=""></div>' +
      '<div class="tooltip pinned" id="dsh-sm-pinned" data-sm-pinned-preview data-sm-preview data-visible="false" data-pinned="true" role="region" aria-live="polite" aria-label=""></div>';
    shadow.appendChild(panel);

    headerEl = panel.querySelector('[data-sm-header]');
    titleEl = panel.querySelector('.title');
    countEl = panel.querySelector('[data-sm-count]');
    toggleBtn = panel.querySelector('[data-sm-toggle]');
    densityBtn = panel.querySelector('[data-sm-density-btn]');
    youBarEl = panel.querySelector('[data-sm-you-bar]');
    replyBarEl = panel.querySelector('[data-sm-reply-bar]');
    miniEl = panel.querySelector('[data-sm-mini]');
    hintEl = panel.querySelector('[data-sm-hint]');
    mapScroll = panel.querySelector('[data-sm-map-scroll]');
    track = panel.querySelector('[data-sm-track]');
    thumbEl = panel.querySelector('[data-sm-thumb]');
    tooltipEl = panel.querySelector('[data-sm-tooltip]');
    pinnedEl = panel.querySelector('[data-sm-pinned-preview]');
    resizeHandle = panel.querySelector('[data-sm-resize]');
    emptyEl = panel.querySelector('[data-sm-empty]');
    toolsEl = panel.querySelector('[data-sm-tools]');
    jumpInput = panel.querySelector('[data-sm-jump]');
    jumpReadoutEl = panel.querySelector('[data-sm-jump-readout]');
    searchInput = panel.querySelector('[data-sm-search]');
    searchClearBtn = panel.querySelector('[data-sm-search-clear]');
    searchCountEl = panel.querySelector('[data-sm-search-count]');
    searchResultsEl = panel.querySelector('[data-sm-search-results]');
    statusEl = panel.querySelector('[data-sm-status]');

    titleEl.textContent = strings.title;
    hintEl.textContent = strings.tipHint;
    var dragHintEl = panel.querySelector('[data-sm-drag-hint]');
    if (dragHintEl) dragHintEl.textContent = strings.dragHint;
    if (headerEl) headerEl.setAttribute('title', strings.dragHint);
    panel.setAttribute('role', 'navigation');
    panel.setAttribute('aria-label', strings.navLabel);
    if (youBarEl) {
      youBarEl.querySelector('.bar-badge').textContent = strings.youBar;
      youBarEl.querySelector('.bar-hint').textContent = strings.youHint;
    }
    if (replyBarEl) {
      replyBarEl.querySelector('.bar-badge').textContent = strings.replyBar;
      replyBarEl.querySelector('.bar-hint').textContent = strings.replyHint;
    }
    if (toolsEl) {
      toolsEl.setAttribute('aria-label', strings.toolsTitle);
      var toolsTitle = toolsEl.querySelector('.tools-title');
      if (toolsTitle) toolsTitle.textContent = strings.toolsTitle;
    }
    if (jumpInput) {
      jumpInput.setAttribute('aria-label', strings.jumpAria);
      var jk = panel.querySelector('.tool-k');
      if (jk) jk.textContent = strings.jumpLabel;
    }
    if (searchInput) {
      searchInput.setAttribute('placeholder', strings.searchPlaceholder);
      searchInput.setAttribute('aria-label', strings.searchLabel);
    }
    if (searchClearBtn) {
      searchClearBtn.setAttribute('aria-label', strings.searchClear);
      searchClearBtn.setAttribute('title', strings.searchClear);
    }
    if (searchCountEl) searchCountEl.textContent = '';
    if (tooltipEl) tooltipEl.setAttribute('aria-label', strings.previewLabel);
    if (pinnedEl) pinnedEl.setAttribute('aria-label', strings.previewLabel);
    if (resizeHandle) {
      resizeHandle.setAttribute('aria-label', strings.resizeTitle);
      resizeHandle.setAttribute('title', strings.resizeTitle);
    }

    toggleBtn.innerHTML = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M3 4h10M3 8h7M3 12h10" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
    syncDockUi();
    syncDensityUi();
    syncToggleUi();

    toggleBtn.addEventListener('click', function (ev) { ev.stopPropagation(); setCollapsed(!collapsed, true); });
    densityBtn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      density = nextDensity(density);
      try { window.localStorage.setItem(DENSITY_KEY, density); } catch (e) {}
      syncDensityUi();
      scheduleMeasure(0);
    });
    headerEl.addEventListener('pointerdown', onHeaderPointerDown);
    headerEl.addEventListener('dblclick', onHeaderDblClick);

    if (resizeHandle) {
      resizeHandle.addEventListener('pointerdown', onResizePointerDown);
      resizeHandle.addEventListener('dblclick', onResizeDblClick);
      resizeHandle.addEventListener('keydown', onResizeKeyDown);
    }
    if (tooltipEl) {
      tooltipEl.addEventListener('pointerenter', onPreviewEnter);
      tooltipEl.addEventListener('pointerleave', onPreviewLeave);
      tooltipEl.addEventListener('click', onPreviewClick);
      tooltipEl.addEventListener('keydown', onPreviewKeyDown);
    }
    if (pinnedEl) {
      pinnedEl.addEventListener('click', onPinnedClick);
      pinnedEl.addEventListener('keydown', onPinnedKeyDown);
    }
    track.addEventListener('click', onTrackClick);
    track.addEventListener('mouseover', onTrackOver);
    track.addEventListener('mouseout', onTrackOut);
    track.addEventListener('focusin', onTrackFocusIn);
    track.addEventListener('focusout', onTrackFocusOut);
    mapScroll.addEventListener('scroll', onMapScroll, { passive: true });

    if (jumpInput) {
      jumpInput.addEventListener('pointerdown', function () { sliderDragging = true; });
      jumpInput.addEventListener('input', onJumpInput);
      jumpInput.addEventListener('change', onJumpChange);
      jumpInput.addEventListener('blur', function () { sliderDragging = false; });
    }
    if (searchInput) {
      searchInput.addEventListener('input', onSearchInput);
      searchInput.addEventListener('keydown', onSearchKeyDown);
    }
    if (searchClearBtn) {
      searchClearBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        if (searchInput) { searchInput.value = ''; searchInput.focus(); }
        updateSearchOutput();
      });
    }
    if (searchResultsEl) {
      searchResultsEl.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest('[data-sm-search-result]') : null;
        if (!btn) return;
        var t = Number(btn.getAttribute('data-turn'));
        if (!isFinite(t)) return;
        jumpToTurn(t, 'start');
      });
    }
    document.body.appendChild(host);
  }

  function syncToggleUi() {
    if (!toggleBtn || !panel) return;
    var label = collapsed ? strings.expand : strings.collapse;
    toggleBtn.setAttribute('aria-label', label);
    toggleBtn.setAttribute('title', label + ' (Alt+M)');
    toggleBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    panel.setAttribute('data-state', collapsed ? 'collapsed' : 'expanded');
  }

  function setCollapsed(next, persist) {
    if (disposed) return;
    var wasInside = !!(panel && document.activeElement && panel.contains(document.activeElement));
    collapsed = Boolean(next);
    if (persist) { try { window.localStorage.setItem(COLLAPSE_KEY, collapsed ? '1' : '0'); } catch (e) {} }
    if (collapsed) {
      sliderDragging = false;
      if (panel) panel.classList.remove('search-open');
      if (timerPreviewHide) { clearTimeout(timerPreviewHide); timerPreviewHide = 0; }
      previewTurn = null; previewHovered = false; hoverTurn = null; focusTurn = null;
      if (tooltipEl) tooltipEl.setAttribute('data-visible', 'false');
      hidePinnedCard();
    }
    syncToggleUi();
    if (host) {
      if (collapsed) hideTooltip();
      scheduleMeasure(0);
    }
    if (collapsed && wasInside && toggleBtn) { try { toggleBtn.focus(); } catch (eFocus) {} }
  }

  function scopeFromEvent(target) {
    if (!target || !target.closest) return null;
    return target.closest('[data-sm-scope]');
  }
  function turnOf(scopeEl) {
    if (!scopeEl) return null;
    var n = Number(scopeEl.getAttribute('data-turn'));
    return typeof n === 'number' && isFinite(n) ? n : null;
  }
  function syncNavUi() {
    if (host) {
      host.setAttribute('data-sm-nav-turn', navTurn === null ? '' : String(navTurn));
      host.setAttribute('data-sm-nav-anchor', navAnchor || '');
    }
    if (panel) panel.setAttribute('data-sm-nav-anchor', navAnchor || '');
    if (hintEl) hintEl.textContent = navTurn !== null ? ('T' + navTurn + ' · ' + (navAnchor ? String(navAnchor).toUpperCase() : '↑/↓ begin/start/end')) : (hintBase || strings.tipHint);
    var els = track ? track.querySelectorAll('[data-sm-scope]') : [];
    for (var i = 0; i < els.length; i++) {
      var t = Number(els[i].getAttribute('data-turn'));
      if (navTurn !== null && t === navTurn) els[i].setAttribute('data-sm-nav', 'true');
      else els[i].removeAttribute('data-sm-nav');
    }
  }
  function clearNavSelection() {
    if (navTurn === null && navAnchor === null) return;
    navTurn = null; navAnchor = null; syncNavUi();
  }
  function setNavSelection(turn, anchor) {
    navTurn = turn; navAnchor = anchor || null; syncNavUi();
  }
  function cycleNav(delta) {
    if (navTurn === null) return false;
    var i = navAnchor === null ? (delta > 0 ? -1 : 0) : NAV_ANCHORS.indexOf(navAnchor);
    var next = NAV_ANCHORS[(i + delta + NAV_ANCHORS.length) % NAV_ANCHORS.length];
    var turn = navTurn;
    jumpToTurn(turn, next);
    setNavSelection(turn, next);
    return true;
  }
  function onTrackClick(ev) {
    if (disposed) return;
    var btn = ev.target && ev.target.closest ? ev.target.closest('[data-sm-edge]') : null;
    if (btn) {
      var edgeScope = scopeFromEvent(btn);
      var edgeTurn = turnOf(edgeScope);
      if (edgeTurn === null) return;
      jumpToTurn(edgeTurn, btn.getAttribute('data-sm-edge'));
      setNavSelection(edgeTurn, btn.getAttribute('data-sm-edge'));
      return;
    }
    var scopeEl = scopeFromEvent(ev.target);
    if (!scopeEl) return;
    var turn = turnOf(scopeEl);
    if (turn === null) return;
    if (ev.target && ev.target.closest && ev.target.closest('.tooltip, [data-sm-tools]')) return;
    setNavSelection(turn, null);
    if (pinnedPreviewTurn === turn) unpinPreview();
    else pinPreview(turn);
  }
  function onTrackOver(ev) {
    var scopeEl = scopeFromEvent(ev.target);
    if (!scopeEl) return;
    var turn = turnOf(scopeEl);
    if (turn === null) return;
    if (hoverSuppress) {
      if (Math.abs(ev.clientX - hoverSuppress.x) < 6 && Math.abs(ev.clientY - hoverSuppress.y) < 6) return;
      hoverSuppress = null;
    }
    if (hoverTurn === turn) return;
    hoverTurn = turn;
    showTooltip(turn, scopeEl);
  }
  function onTrackOut(ev) {
    var scopeEl = scopeFromEvent(ev.target);
    if (!scopeEl) return;
    var to = ev.relatedTarget;
    if (to && scopeEl.contains(to)) return;
    hoverTurn = null;
    if (focusTurn !== null && scopeEls[focusTurn]) showTooltip(focusTurn, scopeEls[focusTurn]);
    else hideTooltip();
  }
  function onTrackFocusIn(ev) {
    var scopeEl = scopeFromEvent(ev.target);
    if (!scopeEl) return;
    var turn = turnOf(scopeEl);
    if (turn === null) return;
    hoverSuppress = null;
    focusTurn = turn;
    showTooltip(turn, scopeEl);
  }
  function onTrackFocusOut(ev) {
    var scopeEl = scopeFromEvent(ev.target);
    if (!scopeEl) return;
    var to = ev.relatedTarget;
    if (to && scopeEl.contains(to)) return;
    focusTurn = null;
    if (to && tooltipEl && tooltipEl.contains(to)) return;
    if (to && pinnedEl && pinnedEl.contains(to)) return;
    if (hoverTurn !== null && scopeEls[hoverTurn]) { showTooltip(hoverTurn, scopeEls[hoverTurn]); return; }
    hideTooltipNow();
  }

  function infoFor(turn) {
    var info = turnInfoByTurn[turn];
    if (info) return info;
    return { turn: turn, prompt: promptByTurn[turn] || '', response: responseByTurn[turn] || '', loaded: !!loadedTurnMap[turn], userTime: '', replyTime: '', userFull: '', replyFull: '', duration: '', seq: null };
  }
  function loadedFullTexts(turn) {
    if (!columnEl) return null;
    var els;
    try { els = columnEl.querySelectorAll('[data-chat-turn="' + turn + '"]'); } catch (eQ) { return null; }
    if (!els || !els.length) return null;
    var promptEl = null, respEl = null;
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (el.querySelector && el.querySelector('[data-chat-turn]')) continue;
      var kind = el.getAttribute('data-chat-flow-kind') || '';
      if (kind === 'user' && !promptEl) promptEl = el;
      if (kind.indexOf('assistant') === 0) respEl = el;
    }
    if (!promptEl && !respEl) return null;
    function bound(s) { return String(s || '').replace(/\s+/g, ' ').trim().slice(0, 1200); }
    var p = promptEl ? bound(extractPreviewText(promptEl, 1300)) : '';
    var r = respEl ? bound(extractPreviewText(respEl, 1300)) : '';
    return { prompt: p, response: r, any: !!(p || r) };
  }
  function positionTooltip(scopeEl) {
    if (!scopeEl || !tooltipEl) return;
    var sr = scopeEl.getBoundingClientRect();
    var vw = window.innerWidth;
    var vh = window.innerHeight;
    var tw = tooltipEl.offsetWidth || Math.min(284, vw - 16);
    var th = tooltipEl.offsetHeight || 160;
    var left = sr.left - tw - 10;
    if (left < 8) {
      var rightCandidate = sr.right + 10;
      if (rightCandidate + tw <= vw - 8) left = rightCandidate;
      else left = Math.min(sr.left, vw - tw - 8);
    }
    left = Math.max(8, Math.min(left, Math.max(8, vw - tw - 8)));
    var top = Math.max(8, Math.min(sr.top + 8, Math.max(8, vh - th - 8)));
    tooltipEl.style.left = Math.round(left) + 'px';
    tooltipEl.style.top = Math.round(top) + 'px';
  }
  function positionPinned() {
    if (!pinnedEl || !host) return;
    var vw = window.innerWidth;
    var vh = window.innerHeight;
    var hr = host.getBoundingClientRect();
    var w = pinnedEl.offsetWidth || 284;
    var h = pinnedEl.offsetHeight || 160;
    var gap = 10;
    var side = 'right';
    var left = hr.right + gap;
    if (left + w > vw - 8) {
      var lc = hr.left - w - gap;
      if (lc >= 8) { left = lc; side = 'left'; }
      else { left = Math.max(8, Math.min(left, Math.max(8, vw - w - 8))); side = 'clamp'; }
    }
    var top = Math.max(8, Math.min(hr.top, Math.max(8, vh - h - 8)));
    pinnedEl.style.left = Math.round(left) + 'px';
    pinnedEl.style.top = Math.round(top) + 'px';
    pinnedEl.setAttribute('data-side', side);
  }
  function renderCard(el, turn, mode, scopeEl) {
    if (!el || collapsed) return;
    var info = infoFor(turn);
    var loaded = !!info.loaded || !!loadedTurnMap[turn];
    var prompt = info.prompt || '';
    var response = info.response || '';
    var full = false;
    if (loaded) {
      var ft = loadedFullTexts(turn);
      if (ft && ft.any) {
        if (ft.prompt) prompt = ft.prompt;
        if (ft.response) response = ft.response;
        full = true;
      }
    }
    var userFull = info.userFull || info.userTime || (loaded ? strings.noTime : strings.unloaded);
    var replyFull = info.replyFull || info.replyTime || (loaded ? strings.noTime : strings.unloaded);
    var dur = info.duration || '';
    var pinned = mode === 'pinned';
    var stateLabel = pinned ? strings.previewPinned : strings.previewPeek;
    var hintText = !loaded ? strings.unloadedHint : (full ? strings.previewFullHint : strings.previewExcerptHint);
    var loadBtn = !loaded ? '<button type="button" class="preview-btn preview-load" data-sm-preview-load>' + esc(strings.previewLoad) + '</button>' : '';
    el.innerHTML =
      '<div class="tip-head"><span class="preview-title">' + esc(strings.turnLabel(turn)) +
        ' <span class="preview-state" data-sm-preview-state>' + esc(stateLabel) + '</span></span>' +
        (dur ? '<span class="tip-dur" data-sm-duration>' + esc(strings.duration(dur)) + '</span>' : '') +
        '<span class="preview-actions">' +
          '<button type="button" class="preview-btn preview-pin" data-sm-preview-pin aria-pressed="' + (pinned ? 'true' : 'false') + '">' + esc(pinned ? strings.previewUnpin : strings.previewPinDock) + '</button>' +
          '<button type="button" class="preview-btn preview-close" data-sm-preview-close aria-label="' + esc(strings.previewClose) + '" title="' + esc(strings.previewClose) + '">×</button>' +
        '</span>' +
      '</div>' +
      '<div class="tip-row"><span class="tip-k">' + esc(strings.promptLabel) + '</span><div class="tip-v">' +
        '<span class="tip-time" data-sm-time="user">' + esc(userFull) + '</span>' +
        '<span class="tip-text" data-sm-preview-text="prompt">' + esc(prompt || strings.emptyPreview) + '</span>' +
      '</div></div>' +
      '<div class="tip-row"><span class="tip-k">' + esc(strings.responseLabel) + '</span><div class="tip-v">' +
        '<span class="tip-time" data-sm-time="reply">' + esc(replyFull) + '</span>' +
        '<span class="tip-text" data-sm-preview-text="reply">' + esc(response || strings.emptyPreview) + '</span>' +
      '</div></div>' +
      '<div class="tip-hint">' + esc(hintText) + loadBtn + '</div>';
    el.setAttribute('data-visible', 'true');
    el.setAttribute('data-pinned', pinned ? 'true' : 'false');
    if (mode === 'pinned') positionPinned();
    else positionTooltip(scopeEl || scopeEls[turn]);
  }
  function renderPreview(turn, scopeEl) { renderCard(tooltipEl, turn, 'hover', scopeEl); }
  function renderPinned(turn) { renderCard(pinnedEl, turn, 'pinned'); }
  function hidePinnedCard() { if (pinnedEl) pinnedEl.setAttribute('data-visible', 'false'); }
  function unpinPreview() {
    pinnedPreviewTurn = null;
    hidePinnedCard();
    if (sessionLayoutKey) saveSessionLayout(sessionLayoutKey);
    if (hoverTurn !== null && scopeEls[hoverTurn]) showTooltip(hoverTurn, scopeEls[hoverTurn]);
    else if (focusTurn !== null && scopeEls[focusTurn]) showTooltip(focusTurn, scopeEls[focusTurn]);
  }
  function pinPreview(turn) {
    if (turn === null) return;
    pinnedPreviewTurn = turn;
    hideTooltipNow();
    renderPinned(turn);
    if (sessionLayoutKey) saveSessionLayout(sessionLayoutKey);
  }
  function showTooltip(turn, scopeEl) {
    if (!tooltipEl || collapsed) return;
    if (pinnedPreviewTurn === turn) { hideTooltipNow(); return; }
    if (timerPreviewHide) { clearTimeout(timerPreviewHide); timerPreviewHide = 0; }
    previewTurn = turn;
    renderPreview(turn, scopeEl);
  }
  function hideTooltipNow() {
    previewTurn = null;
    if (timerPreviewHide) { clearTimeout(timerPreviewHide); timerPreviewHide = 0; }
    if (tooltipEl) tooltipEl.setAttribute('data-visible', 'false');
  }
  function hideTooltip() {
    if (!tooltipEl) return;
    if (timerPreviewHide) return;
    timerPreviewHide = setTimeout(function () {
      timerPreviewHide = 0;
      if (disposed) return;
      if (previewHovered || hoverTurn !== null || focusTurn !== null) return;
      hideTooltipNow();
    }, 180);
  }
  function onPreviewEnter() {
    previewHovered = true;
    if (timerPreviewHide) { clearTimeout(timerPreviewHide); timerPreviewHide = 0; }
  }
  function onPreviewLeave() {
    previewHovered = false;
    if (hoverTurn === null && focusTurn === null) hideTooltip();
  }
  function closeAllPreviews() {
    var hadPinned = pinnedPreviewTurn !== null;
    pinnedPreviewTurn = null; hoverTurn = null; focusTurn = null; previewHovered = false;
    hideTooltipNow(); hidePinnedCard();
    if (hadPinned && sessionLayoutKey) saveSessionLayout(sessionLayoutKey);
  }
  function onPreviewClick(ev) {
    if (disposed || !ev) return;
    var pin = ev.target && ev.target.closest ? ev.target.closest('[data-sm-preview-pin]') : null;
    if (pin) { if (previewTurn !== null) pinPreview(previewTurn); if (ev.stopPropagation) ev.stopPropagation(); return; }
    var close = ev.target && ev.target.closest ? ev.target.closest('[data-sm-preview-close]') : null;
    if (close) {
      hoverSuppress = { x: ev.clientX || 0, y: ev.clientY || 0 };
      hoverTurn = null; focusTurn = null; hideTooltipNow();
      return;
    }
    var load = ev.target && ev.target.closest ? ev.target.closest('[data-sm-preview-load]') : null;
    if (load && previewTurn !== null) { var t = previewTurn; pinPreview(t); jumpToTurn(t, 'start'); }
  }
  function onPinnedClick(ev) {
    if (disposed || !ev) return;
    var pin = ev.target && ev.target.closest ? ev.target.closest('[data-sm-preview-pin]') : null;
    var close = ev.target && ev.target.closest ? ev.target.closest('[data-sm-preview-close]') : null;
    if (pin || close) { unpinPreview(); if (ev.stopPropagation) ev.stopPropagation(); return; }
    var load = ev.target && ev.target.closest ? ev.target.closest('[data-sm-preview-load]') : null;
    if (load && pinnedPreviewTurn !== null) jumpToTurn(pinnedPreviewTurn, 'start');
  }
  function onPreviewKeyDown(ev) { if (ev && ev.key === 'Escape') { if (ev.preventDefault) ev.preventDefault(); closeAllPreviews(); } }
  function onPinnedKeyDown(ev) { if (ev && ev.key === 'Escape') { if (ev.preventDefault) ev.preventDefault(); closeAllPreviews(); } }
  function findClockText(el, dir) {
    if (!el || !el.querySelector) return '';
    var clockEl = null;
    try { clockEl = el.querySelector('[data-clock="' + dir + '"]'); } catch (e1) { clockEl = null; }
    if (!clockEl) return '';
    var spans = clockEl.querySelectorAll('span');
    for (var i = spans.length - 1; i >= 0; i--) {
      var nested = cleanClockText(spans[i].textContent);
      if (nested) return nested;
    }
    return cleanClockText(clockEl.textContent);
  }
  function localClockFromIso(iso) {
    if (!iso) return '';
    if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(iso)) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    function p2(n) { return n < 10 ? '0' + n : '' + n; }
    return p2(d.getHours()) + ':' + p2(d.getMinutes());
  }
  function findTimeText(el, dir) {
    var clock = findClockText(el, dir);
    if (clock) return clock;
    if (!el || !el.querySelector) return '';
    var nodes = el.querySelectorAll('time[datetime]');
    for (var i = 0; i < nodes.length; i++) {
      var c = localClockFromIso(nodes[i].getAttribute('datetime'));
      if (c) return c;
    }
    return '';
  }

  /* ---------- session service integration (lazy, optional) ---------- */

  function outlineEqual(a, b) {
    if (a === b) return true;
    if (!a || !b || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (a[i].turn !== b[i].turn || a[i].seq !== b[i].seq || a[i].prompt !== b[i].prompt || a[i].response !== b[i].response) return false;
    }
    return true;
  }
  function timingsEqual(a, b) {
    var ka = [], kb = [];
    for (var k in a) if (has(a, k)) ka.push(k);
    for (var k2 in b) if (has(b, k2)) kb.push(k2);
    if (ka.length !== kb.length) return false;
    for (var i = 0; i < ka.length; i++) {
      var key = ka[i];
      if (!has(b, key)) return false;
      if (a[key].startTime !== b[key].startTime || a[key].endTime !== b[key].endTime) return false;
    }
    return true;
  }
  function has(obj, key) { return Object.prototype.hasOwnProperty.call(obj, key); }
  function updateOutlineAttr() {
    if (host) host.setAttribute('data-sm-outline', outlineSource);
  }
  function readOutlineFace() {
    if (!outlineFace || typeof outlineFace.getSnapshot !== 'function') {
      if (outlineSource !== 'dom' || outlineTurns.length) { outlineTurns = []; outlineSource = 'dom'; updateOutlineAttr(); scheduleMeasure(0); }
      return;
    }
    var raw;
    try { raw = outlineFace.getSnapshot(); } catch (e) { return; }
    var next = normalizeOutline(raw);
    var changed = !outlineEqual(next, outlineTurns);
    outlineTurns = next;
    outlineSource = next.length ? 'outline' : 'dom';
    updateOutlineAttr();
    if (changed) scheduleMeasure(0);
  }
  function onOutlineFaceChange() { if (!disposed) readOutlineFace(); }
  function scheduleSessionSnapshot() {
    if (disposed || timerSessionSnap) return;
    timerSessionSnap = setTimeout(function () {
      timerSessionSnap = 0;
      if (!disposed) readSessionSnapshot();
    }, 150);
  }
  function timingsFaceOf(snap) {
    if (!snap) return null;
    if (snap.turnTimings) return snap.turnTimings;
    if (snap.chat && snap.chat.legacy && snap.chat.legacy.turnTimings) return snap.chat.legacy.turnTimings;
    if (snap.legacy && snap.legacy.turnTimings) return snap.legacy.turnTimings;
    return null;
  }
  function timingCount(obj) {
    var n = 0;
    for (var k in obj) if (has(obj, k)) n++;
    return n;
  }
  function mergeTimings(base, override) {
    var out = Object.create(null);
    var k;
    for (k in base) if (has(base, k)) out[k] = base[k];
    for (k in override) if (has(override, k)) out[k] = override[k];
    return out;
  }
  function readSessionSnapshot() {
    if (disposed || !boundSession) return;
    var changed = false;
    var snap = null;
    if (typeof boundSession.getSnapshot === 'function') {
      try { snap = boundSession.getSnapshot(); } catch (e) { snap = null; }
    }
    if (snap) {
      var tt = timingsFaceOf(snap);
      if (tt !== lastTimingsRef) {
        lastTimingsRef = tt;
        var nextSnap = Object.create(null);
        function addTiming(k, v) {
          var turn = Number(k);
          if (!isFinite(turn) || !Number.isInteger(turn) || turn < 0) return;
          if (!v || typeof v !== 'object' || !isFiniteNumber(v.startTime)) return;
          var entry = { startTime: v.startTime };
          if (isFiniteNumber(v.endTime)) entry.endTime = v.endTime;
          nextSnap[turn] = entry;
        }
        try {
          if (tt && typeof tt.forEach === 'function') tt.forEach(function (v, k) { addTiming(k, v); });
          else if (tt && typeof tt === 'object') { for (var kk in tt) if (has(tt, kk)) addTiming(kk, tt[kk]); }
        } catch (eMap) {}
        snapTimingsByTurn = nextSnap;
        changed = true;
      }
      lastSnapRef = snap;
    }
    try {
      var es = boundSession.eventSource;
      if (es && typeof es.getSnapshot === 'function') {
        var esSnap = es.getSnapshot();
        if (esSnap && esSnap.revision !== lastEventRevision) {
          lastEventRevision = esSnap.revision;
          var ch = esSnap.change || null;
          lastEventChangeKind = ch && ch.kind ? ch.kind : null;
          var folded = foldTurnTimings(esSnap.entries);
          if (!timingsEqual(folded, eventTimingsByTurn)) {
            eventTimingsByTurn = folded;
            changed = true;
          }
        }
      }
    } catch (eSrc) {}
    var merged = mergeTimings(eventTimingsByTurn, snapTimingsByTurn);
    if (!timingsEqual(merged, timingsByTurn)) {
      timingsByTurn = merged;
      changed = true;
    }
    if (host) host.setAttribute('data-sm-timings', String(timingCount(timingsByTurn)));
    if (changed) scheduleMeasure(0);
  }
  function scheduleSessionBind(delay) {
    if (disposed) return;
    if (timerSessionBind) { clearTimeout(timerSessionBind); timerSessionBind = 0; }
    timerSessionBind = setTimeout(function () {
      timerSessionBind = 0;
      if (!disposed) bindCurrentSession();
    }, typeof delay === 'number' ? delay : 30);
  }
  function detachSession() {
    for (var i = 0; i < sessionUnsubs.length; i++) { try { var u = sessionUnsubs[i]; if (typeof u === 'function') u(); } catch (e) {} }
    sessionUnsubs = [];
    outlineFace = null; boundBinding = null; boundSession = null; sessionId = null;
    lastSnapRef = null; lastTimingsRef = null; lastEventRevision = -1; lastEventChangeKind = null;
    outlineTurns = []; outlineSource = 'dom';
    snapTimingsByTurn = Object.create(null); eventTimingsByTurn = Object.create(null);
    timingsByTurn = Object.create(null);
    if (host) host.setAttribute('data-sm-timings', '0');
    jumpGen++;
    loadingTurn = null;
    promptByTurn = Object.create(null);
    responseByTurn = Object.create(null);
    searchResults = [];
    lastSearchSig = '';
    if (searchResultsEl) searchResultsEl.textContent = '';
    updateOutlineAttr();
  }
  function bindSessions() {
    if (sessionsSvc) return;
    sessionsSvc = getService(ctx, 'sessions');
    if (!sessionsSvc) return;
    try {
      if (sessionsSvc.list && typeof sessionsSvc.list.subscribe === 'function') {
        listUnsub = sessionsSvc.list.subscribe(function () { scheduleSessionBind(0); });
      }
    } catch (e) { listUnsub = null; }
    bindCurrentSession();
  }
  function bindCurrentSession() {
    if (disposed || !sessionsSvc) return;
    var list = null;
    try { list = sessionsSvc.list && typeof sessionsSvc.list.getSnapshot === 'function' ? sessionsSvc.list.getSnapshot() : null; } catch (e) { list = null; }
    var id = list && list.current ? String(list.current) : null;
    if (!id) {
      var c = findConversation(convEl);
      if (c) id = c.getAttribute('data-conversation-session') || null;
    }
    if (!id) {
      if (sessionId || boundSession || outlineTurns.length) { detachSession(); scheduleMeasure(0); }
      return;
    }
    if (id === sessionId && boundSession) return;
    detachSession();
    sessionId = id;
    syncSessionLayout();
    var binding = null;
    try { if (typeof sessionsSvc.binding === 'function') binding = sessionsSvc.binding(id); } catch (e) { binding = null; }
    var session = binding && binding.session ? binding.session : null;
    if (!session) { scheduleMeasure(0); return; }
    boundBinding = binding; boundSession = session;
    try {
      if (session.projections && typeof session.projections.faceOf === 'function') {
        outlineFace = session.projections.faceOf('turnOutline');
        if (outlineFace && typeof outlineFace.subscribe === 'function') {
          var uo = outlineFace.subscribe(function () { onOutlineFaceChange(); });
          if (typeof uo === 'function') sessionUnsubs.push(uo);
        }
        readOutlineFace();
      }
    } catch (eProj) { outlineFace = null; outlineTurns = []; outlineSource = 'dom'; updateOutlineAttr(); }
    try {
      if (typeof session.subscribe === 'function') {
        var us = session.subscribe(function () { scheduleSessionSnapshot(); });
        if (typeof us === 'function') sessionUnsubs.push(us);
      }
    } catch (eSub) {}
    try {
      if (session.eventSource && typeof session.eventSource.subscribe === 'function') {
        var ue = session.eventSource.subscribe(function () { scheduleSessionSnapshot(); });
        if (typeof ue === 'function') sessionUnsubs.push(ue);
      }
    } catch (eEvt) {}
    readSessionSnapshot();
    scheduleMeasure(0);
  }
  function detachSessions() {
    detachSession();
    try { if (typeof listUnsub === 'function') listUnsub(); } catch (e) {}
    listUnsub = null;
    sessionsSvc = null;
  }

  /* ---------- search + slider UI ---------- */

  function setStatus(text) {
    if (!statusEl) return;
    statusEl.textContent = text || '';
    if (statusTimer) { clearTimeout(statusTimer); statusTimer = 0; }
    if (text) statusTimer = setTimeout(function () { statusTimer = 0; if (statusEl) statusEl.textContent = ''; }, 5000);
  }

  function updateSearchOutput() {
    if (!searchInput || !searchResultsEl || !searchCountEl) return;
    var raw = searchInput.value || '';
    var q = raw.replace(/\s+/g, ' ').trim().slice(0, 120);
    var results = q ? searchTurns(turnIndex, q, { limit: SEARCH_LIMIT, context: 24 }) : [];
    searchResults = results;
    if (searchClearBtn) searchClearBtn.hidden = !raw;
    var sig = q + '\u0001' + results.map(function (r) {
      return r.turn + ':' + r.fields.map(function (f) { return f.field + '|' + f.prefix + '|' + f.match + '|' + f.suffix; }).join(',');
    }).join('\u0002');
    if (sig === lastSearchSig) { updateSearchMeta(q, results); return; }
    lastSearchSig = sig;
    searchResultsEl.textContent = '';
    searchActiveIndex = -1;
    if (searchInput) searchInput.setAttribute('aria-activedescendant', '');
    updateSearchMeta(q, results);
    if (!q || !results.length) return;
    for (var i = 0; i < results.length; i++) {
      var res = results[i];
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'result';
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', 'false');
      btn.setAttribute('data-sm-search-result', '');
      btn.setAttribute('data-turn', String(res.turn));
      btn.id = 'dsh-sm-opt-' + i;
      btn.tabIndex = -1;
      var ariaParts = [];
      for (var af = 0; af < res.fields.length; af++) {
        var afld = res.fields[af];
        ariaParts.push((afld.field === 'prompt' ? strings.searchYou : strings.searchReply) + ': ' + (afld.prefix + afld.match + afld.suffix));
      }
      btn.setAttribute('aria-label', strings.searchGo(res.turn) + ' · ' + ariaParts.join(' / '));
      var head = document.createElement('span');
      head.className = 'result-turn';
      var info = turnInfoByTurn[res.turn];
      head.textContent = 'T' + res.turn + (info && info.userTime ? ' · ' + info.userTime : '');
      btn.appendChild(head);
      for (var f = 0; f < res.fields.length; f++) {
        var fld = res.fields[f];
        var line = document.createElement('span');
        line.className = 'result-line';
        var kind = document.createElement('span');
        kind.className = 'result-kind';
        kind.textContent = fld.field === 'prompt' ? strings.searchYou : strings.searchReply;
        var txt = document.createElement('span');
        txt.className = 'result-text';
        if (fld.prefix) txt.appendChild(document.createTextNode(fld.prefix));
        var mark = document.createElement('mark');
        mark.setAttribute('data-sm-search-mark', '');
        mark.textContent = fld.match;
        txt.appendChild(mark);
        if (fld.suffix) txt.appendChild(document.createTextNode(fld.suffix));
        line.appendChild(kind);
        line.appendChild(txt);
        btn.appendChild(line);
      }
      searchResultsEl.appendChild(btn);
    }
  }
  function updateSearchMeta(q, results) {
    if (searchInput) searchInput.setAttribute('aria-expanded', (q && results.length) ? 'true' : 'false');
    if (!searchCountEl) return;
    if (!q) { searchCountEl.textContent = ''; return; }
    if (!results.length) { searchCountEl.textContent = strings.searchEmpty; return; }
    searchCountEl.textContent = strings.searchCount(results.length, results.length >= SEARCH_LIMIT);
  }
  function setSearchActive(index) {
    if (!searchResultsEl) return;
    searchActiveIndex = index;
    var btns = searchResultsEl.querySelectorAll('[data-sm-search-result]');
    for (var i = 0; i < btns.length; i++) {
      var selected = i === index;
      btns[i].setAttribute('aria-selected', selected ? 'true' : 'false');
      if (selected && searchInput) searchInput.setAttribute('aria-activedescendant', btns[i].id || '');
      if (selected) { try { btns[i].scrollIntoView({ block: 'nearest' }); } catch (e) {} }
    }
    if (index < 0 && searchInput) searchInput.setAttribute('aria-activedescendant', '');
  }
  function onSearchInput() {
    if (searchClearBtn && searchInput) searchClearBtn.hidden = !searchInput.value;
    if (timerSearch) { clearTimeout(timerSearch); timerSearch = 0; }
    var q = searchInput ? searchInput.value : '';
    if (!q) { updateSearchOutput(); return; }
    timerSearch = setTimeout(function () { timerSearch = 0; if (!disposed) updateSearchOutput(); }, 70);
  }
  function onSearchKeyDown(ev) {
    if (!ev || ev.isComposing || ev.keyCode === 229) return;
    if (timerSearch) { clearTimeout(timerSearch); timerSearch = 0; updateSearchOutput(); }
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      if (searchResults.length) {
        ev.preventDefault();
        var delta = ev.key === 'ArrowDown' ? 1 : -1;
        var nextIdx;
        if (searchActiveIndex < 0) nextIdx = delta > 0 ? 0 : searchResults.length - 1;
        else nextIdx = (searchActiveIndex + delta + searchResults.length) % searchResults.length;
        setSearchActive(nextIdx);
      }
      return;
    }
    if (ev.key === 'Enter') {
      if (searchResults.length) {
        ev.preventDefault();
        var chosen = searchActiveIndex >= 0 && searchActiveIndex < searchResults.length ? searchResults[searchActiveIndex] : searchResults[0];
        jumpToTurn(chosen.turn, 'start');
      }
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      if (searchInput) searchInput.value = '';
      updateSearchOutput();
    }
  }
  function onSearchResultClick(ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest('[data-sm-search-result]') : null;
    if (!btn) return;
    var t = Number(btn.getAttribute('data-turn'));
    if (isFinite(t)) jumpToTurn(t, 'start');
  }

  function updateJumpUi(rebuild) {
    if (!jumpInput) return;
    var turns = sliderTurns;
    if (rebuild !== false) {
      turns = [];
      for (var i = 0; i < turnIndex.length; i++) turns.push(turnIndex[i].turn);
      sliderTurns = turns;
    }
    if (!turns.length) {
      jumpInput.disabled = true;
      jumpInput.min = '0'; jumpInput.max = '0'; jumpInput.value = '0';
      if (jumpReadoutEl) jumpReadoutEl.textContent = strings.jumpReadout(null, 0);
      return;
    }
    jumpInput.disabled = false;
    jumpInput.min = '0';
    jumpInput.max = String(turns.length - 1);
    var idx = 0;
    if (activeTurn !== null) { var found = turns.indexOf(activeTurn); if (found >= 0) idx = found; }
    if (!sliderDragging) jumpInput.value = String(idx);
    var shown = activeTurn !== null && turns.indexOf(activeTurn) >= 0 ? activeTurn : turns[idx];
    if (jumpReadoutEl) jumpReadoutEl.textContent = strings.jumpReadout(shown, turns.length);
  }
  function onJumpInput() {
    if (!jumpInput) return;
    sliderDragging = true;
    var idx = Number(jumpInput.value);
    if (!isFinite(idx)) idx = 0;
    var turn = sliderTurns[idx];
    if (jumpReadoutEl) jumpReadoutEl.textContent = strings.jumpReadout(turn === undefined ? null : turn, sliderTurns.length);
    if (timerSlider) { clearTimeout(timerSlider); timerSlider = 0; }
    if (turn === undefined) return;
    timerSlider = setTimeout(function () {
      timerSlider = 0;
      if (!disposed) jumpToTurn(turn, 'start');
    }, 160);
  }
  function onJumpChange() {
    if (timerSlider) { clearTimeout(timerSlider); timerSlider = 0; }
    var idx = jumpInput ? Number(jumpInput.value) : NaN;
    sliderDragging = false;
    var turn = isFinite(idx) ? sliderTurns[idx] : undefined;
    if (turn !== undefined) jumpToTurn(turn, 'start');
  }

  /* ---------- native rail, scroll, attach ---------- */

  function clearNativeRail() {
    for (var i = 0; i < markedNavs.length; i++) {
      try { markedNavs[i].removeAttribute(NATIVE_ATTR); } catch (e) {}
    }
    markedNavs = [];
  }
  function validNativeNav(nav, conv) {
    if (!nav || !conv || !conv.contains(nav)) return false;
    if (nav.closest && nav.closest('[data-chat-turn]')) return false;
    if (nav.id === HOST_ID) return false;
    var btnList = nav.querySelectorAll('button[data-index]');
    for (var i = 0; i < btnList.length; i++) {
      var idx = btnList[i].getAttribute('data-index') || '';
      if (!/^\d+$/.test(idx)) return false;
    }
    return true;
  }
  function updateNativeRail(conv, active) {
    var wanted = [];
    if (conv && active) {
      for (var m = 0; m < markedNavs.length; m++) {
        if (validNativeNav(markedNavs[m], conv) && markedNavs[m].isConnected) wanted.push(markedNavs[m]);
      }
      var btns = conv.querySelectorAll('nav button[data-index]');
      for (var i = 0; i < btns.length; i++) {
        var nav = btns[i].closest ? btns[i].closest('nav') : null;
        if (nav && wanted.indexOf(nav) < 0 && validNativeNav(nav, conv)) wanted.push(nav);
      }
    }
    for (var j = 0; j < markedNavs.length; j++) {
      if (wanted.indexOf(markedNavs[j]) < 0) {
        try { markedNavs[j].removeAttribute(NATIVE_ATTR); } catch (e) {}
      }
    }
    for (var k = 0; k < wanted.length; k++) {
      if (wanted[k].getAttribute(NATIVE_ATTR) !== '1') wanted[k].setAttribute(NATIVE_ATTR, '1');
    }
    markedNavs = wanted;
  }

  function clearPin() {
    if (pinnedTurn !== null) { pinnedTurn = null; pinSettled = false; pinTarget = null; if (timerPin) { clearTimeout(timerPin); timerPin = 0; } scheduleScroll(); }
  }
  function onUserScrollIntent() { clearPin(); }
  function onScrollEnd() { if (disposed) return; if (pinnedTurn !== null) pinSettled = true; }

  function detachConversation() {
    if (scrollerEl) {
      try { scrollerEl.removeEventListener('scroll', onScroll); } catch (e) {}
      try { scrollerEl.removeEventListener('wheel', onUserScrollIntent); } catch (e1) {}
      try { scrollerEl.removeEventListener('touchstart', onUserScrollIntent); } catch (e2) {}
      try { scrollerEl.removeEventListener('pointerdown', onUserScrollIntent); } catch (e3) {}
      try { scrollerEl.removeEventListener('scrollend', onScrollEnd); } catch (e4) {}
    }
    if (convObs) { try { convObs.disconnect(); } catch (e5) {} convObs = null; }
    activeSessionKey = null;
    if (resizeObs) { try { resizeObs.disconnect(); } catch (e2) {} resizeObs = null; }
    if (mutationObs) { try { mutationObs.disconnect(); } catch (e3) {} mutationObs = null; }
    composerEl = null;
    convEl = null; columnEl = null; scrollerEl = null;
  }
  function attachConversation(conv, column, scroller) {
    convEl = conv; columnEl = column; scrollerEl = scroller;
    try { scroller.addEventListener('scroll', onScroll, { passive: true }); } catch (e) {}
    try { scroller.addEventListener('wheel', onUserScrollIntent, { passive: true }); } catch (e4) {}
    try { scroller.addEventListener('touchstart', onUserScrollIntent, { passive: true }); } catch (e5) {}
    try { scroller.addEventListener('pointerdown', onUserScrollIntent, { passive: true }); } catch (e6) {}
    try { scroller.addEventListener('scrollend', onScrollEnd, { passive: true }); } catch (e7) {}
    if (typeof MutationObserver === 'function') {
      convObs = new MutationObserver(function () { scheduleAdopt(); });
      try { convObs.observe(conv, { attributes: true, attributeFilter: ['data-conversation-session', 'data-content-phase'] }); } catch (e8) {}
    }
    if (typeof ResizeObserver === 'function') {
      resizeObs = new ResizeObserver(function () { scheduleMeasure(30); });
      try {
        resizeObs.observe(scroller);
        resizeObs.observe(column);
        resizeObs.observe(conv);
        composerEl = conv.querySelector('[data-composer-seat]');
        if (composerEl) resizeObs.observe(composerEl);
      } catch (e2) {}
    }
    if (typeof MutationObserver === 'function') {
      mutationObs = new MutationObserver(function () { scheduleMeasure(120); });
      try {
        mutationObs.observe(column, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'aria-expanded', 'style', 'data-chat-turn', 'data-chat-flow-kind', 'data-turn-process-hidden'] });
      } catch (e3) {}
    }
  }
  function detachAll() {
    detachConversation();
    if (bodyObs) { try { bodyObs.disconnect(); } catch (e) {} bodyObs = null; }
  }

  function onScroll() {
    if (disposed || rafScroll) return;
    rafScroll = requestAnimationFrame(function () {
      rafScroll = 0;
      if (!disposed) updateScrollUi();
    });
  }
  function scheduleScroll() {
    if (disposed || rafScroll) return;
    rafScroll = requestAnimationFrame(function () {
      rafScroll = 0;
      if (!disposed) updateScrollUi();
    });
  }
  function scheduleMeasure(delay) {
    if (disposed) return;
    var d = typeof delay === 'number' ? delay : 80;
    if (timerMeasure) { clearTimeout(timerMeasure); timerMeasure = 0; }
    timerMeasure = setTimeout(function () {
      timerMeasure = 0;
      if (rafMeasure) cancelAnimationFrame(rafMeasure);
      rafMeasure = requestAnimationFrame(function () {
        rafMeasure = 0;
        if (!disposed) refresh();
      });
    }, Math.max(0, d));
  }
  function scheduleAdopt() {
    if (disposed || timerAdopt) return;
    timerAdopt = setTimeout(function () {
      timerAdopt = 0;
      if (disposed) return;
      var current = findConversation(convEl);
      var key = current ? (current.getAttribute('data-conversation-session') || null) : null;
      var col = current ? findColumn(current) : null;
      if (current !== convEl || !convEl || !convEl.isConnected || key !== activeSessionKey || !columnEl || !columnEl.isConnected || (col && col !== columnEl)) refresh();
    }, 200);
  }

  function syncGeometry(conv, column) {
    if (!host || !conv) return;
    var cr = conv.getBoundingClientRect();
    var vw = window.innerWidth;
    var vh = window.innerHeight;
    var top = cr.top + 10;
    var bottom = cr.bottom - 10;
    var comp = conv.querySelector('[data-composer-seat]');
    if (comp) {
      var pr = comp.getBoundingClientRect();
      if (pr.height > 0 && pr.top > cr.top + 100) bottom = Math.min(bottom, pr.top - 6);
    }
    var minPanelH = collapsed ? 40 : Math.min(MIN_PANEL_HEIGHT, Math.max(120, bottom - top));
    var available = Math.max(minPanelH, bottom - top);
    var defaultW = density === 'minimal' ? MINIMAL_WIDTH : PANEL_WIDTH;
    var w = collapsed ? COLLAPSED_WIDTH : (size.w !== null ? size.w : defaultW);
    w = Math.min(w, Math.max(120, vw - 8));
    var defaultH = Math.min(DEFAULT_MAX_PANEL_HEIGHT, available);
    var height = collapsed ? 40 : Math.min(available, size.h !== null ? size.h : defaultH);
    var wantX, wantY;
    if (dock.x !== null && dock.y !== null) {
      wantX = dock.x; wantY = dock.y;
    } else {
      var colRect = column ? column.getBoundingClientRect() : null;
      if (colRect && colRect.width > 0) {
        var gutter = cr.right - colRect.right;
        if (gutter >= w + 12) wantX = colRect.right + 6;
        else wantX = cr.right - w - 8;
      } else {
        wantX = cr.right - w - 8;
      }
      wantX = Math.max(cr.left + 6, Math.min(wantX, cr.right - w - 6));
      wantY = cr.top + 14;
    }
    var clamped = clampPanelPosition({ left: wantX, top: wantY, width: w, height: height }, vw, vh, 4);
    var left = clamped.left;
    var finalTop = clamped.top;
    if (dock.x !== null && dock.y !== null && (dock.x !== left || dock.y !== finalTop)) {
      dock.x = left; dock.y = finalTop;
      persistDock();
    }
    var finalHeight = collapsed ? 40 : Math.max(minPanelH, Math.min(height, vh - finalTop - 4));
    host.style.left = Math.round(left) + 'px';
    host.style.top = Math.round(finalTop) + 'px';
    host.style.width = w + 'px';
    host.style.height = Math.round(finalHeight) + 'px';
    host.setAttribute('data-sm-size', (size.w !== null || size.h !== null) ? 'custom' : 'default');
    host.style.display = 'block';
    if (pinnedEl && pinnedPreviewTurn !== null && pinnedEl.getAttribute('data-visible') === 'true') positionPinned();
  }

  function updateCount(n) {
    if (countEl) countEl.textContent = strings.count(n);
  }
  function updateMini() {
    if (!miniEl) return;
    var total = turnIndex.length || scopes.length;
    if (activeTurn === null || total === 0) { miniEl.textContent = total ? strings.count(total) : ''; return; }
    miniEl.textContent = 'T' + activeTurn + '/' + total + ' · ' + strings.count(total);
  }

  function rebuildTurnIndex(nextPrompt, nextResponse, nextTime, nextDuration) {
    loadedTurnMap = Object.create(null);
    for (var s = 0; s < scopes.length; s++) loadedTurnMap[scopes[s].turn] = true;
    var map = Object.create(null);
    var outlineSeen = Object.create(null);
    function add(turn, o) {
      var tm = timingsByTurn[turn] || {};
      var dom = (nextTime && nextTime[turn]) || {};
      var loaded = !!loadedTurnMap[turn];
      var prompt = (o && o.prompt) || (nextPrompt && nextPrompt[turn]) || '';
      var response = (o && o.response) || (nextResponse && nextResponse[turn]) || '';
      var dtS = formatEventDateTime(tm.startTime);
      var dtE = formatEventDateTime(tm.endTime);
      var userShort = dtS ? (density === 'minimal' ? dtS.time : dtS.short + ' ' + dtS.time) : (dom.user || '');
      var replyShort = dtE ? (density === 'minimal' ? dtE.time : dtE.short + ' ' + dtE.time) : (dom.reply || '');
      var userFull = dtS ? dtS.full : (dom.user || '');
      var replyFull = dtE ? dtE.full : (dom.reply || '');
      var dur = '';
      if (isFiniteNumber(tm.startTime) && isFiniteNumber(tm.endTime)) dur = formatDurationRange(tm.startTime, tm.endTime, strings.lang);
      else if (nextDuration && nextDuration[turn]) dur = nextDuration[turn];
      map[turn] = {
        turn: turn, seq: o && o.seq !== undefined ? o.seq : null,
        prompt: prompt, response: response, loaded: loaded,
        userTime: userShort, replyTime: replyShort, userFull: userFull, replyFull: replyFull,
        duration: dur, startMs: tm.startTime, endMs: tm.endTime
      };
    }
    if (outlineSource === 'outline') {
      for (var i = 0; i < outlineTurns.length; i++) {
        var o = outlineTurns[i];
        outlineSeen[o.turn] = true;
        add(o.turn, o);
      }
    }
    for (var t = 0; t < scopes.length; t++) {
      var turn = scopes[t].turn;
      if (!outlineSeen[turn]) add(turn, { seq: null, prompt: '', response: '' });
    }
    var arr = [];
    for (var k in map) if (has(map, k)) arr.push(map[k]);
    arr.sort(function (a, b) { return a.turn - b.turn; });
    turnInfoByTurn = map;
    turnIndex = arr;
  }

  function buildPseudoScopes() {
    var pseudo = [];
    var acc = 0;
    var scopesByTurn = Object.create(null);
    for (var si = 0; si < scopes.length; si++) scopesByTurn[scopes[si].turn] = scopes[si];
    var outlineByTurn = Object.create(null);
    for (var oi = 0; oi < outlineTurns.length; oi++) outlineByTurn[outlineTurns[oi].turn] = outlineTurns[oi];
    for (var i = 0; i < turnIndex.length; i++) {
      var info = turnIndex[i];
      var weight;
      if (info.loaded) {
        var sc = scopesByTurn[info.turn];
        weight = sc ? Math.max(24, sc.end - sc.start) : 120;
      } else {
        var o = outlineByTurn[info.turn];
        weight = estimateTurnHeight(o || info);
      }
      pseudo.push({ turn: info.turn, start: acc, end: acc + weight });
      acc += weight;
    }
    return { scopes: pseudo, totalHeight: acc };
  }

  function measureAndRender() {
    if (disposed) return;
    var conv = findConversation(convEl);
    if (!conv) {
      if (convEl) detachConversation();
      clearNativeRail();
      pseudoLayout = false;
      scopes = []; layout = null; activeTurn = null; hoverTurn = null; focusTurn = null; pinnedTurn = null; pinSettled = false; pinTarget = null;
      promptByTurn = Object.create(null); responseByTurn = Object.create(null); timeByTurn = Object.create(null); durationByTurn = Object.create(null); scopeEls = Object.create(null); loadedTurnMap = Object.create(null);
      turnInfoByTurn = Object.create(null); turnIndex = []; sliderTurns = [];
      if (tooltipEl) tooltipEl.setAttribute('data-visible', 'false');
      if (host) host.style.display = 'none';
      updateMini();
      return;
    }
    var column = findColumn(conv);
    var scroller = findScroller(column, conv);
    if (!column || !scroller) {
      if (convEl) detachConversation();
      clearNativeRail();
      pseudoLayout = false;
      scopes = []; layout = null; activeTurn = null; hoverTurn = null; focusTurn = null; pinnedTurn = null; pinSettled = false; pinTarget = null;
      promptByTurn = Object.create(null); responseByTurn = Object.create(null); timeByTurn = Object.create(null); durationByTurn = Object.create(null); scopeEls = Object.create(null); loadedTurnMap = Object.create(null);
      turnInfoByTurn = Object.create(null); turnIndex = []; sliderTurns = [];
      if (host) host.style.display = 'none';
      if (tooltipEl) tooltipEl.setAttribute('data-visible', 'false');
      updateMini();
      return;
    }
    if (conv !== convEl || column !== columnEl || scroller !== scrollerEl) {
      detachConversation();
      attachConversation(conv, column, scroller);
    }
    activeSessionKey = conv.getAttribute('data-conversation-session') || null;
    syncSessionLayout();
    if (sessionsSvc && !boundSession) scheduleSessionBind(0);
    if (boundSession) readSessionSnapshot();
    syncGeometry(conv, column);

    var scRect = scroller.getBoundingClientRect();
    var scrollTop = scroller.scrollTop || 0;
    var els, rawRects = [], byTurnEls = Object.create(null);
    try { els = column.querySelectorAll('[data-chat-turn]'); } catch (e) { els = []; }
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var turnAttr = el.getAttribute('data-chat-turn');
      if (turnAttr === null || turnAttr === '') continue;
      var turn = Number(turnAttr);
      if (!isFiniteNumber(turn) || !Number.isInteger(turn) || turn < 0) continue;
      var r;
      try { r = el.getBoundingClientRect(); } catch (e2) { continue; }
      if (!r || r.height <= 0.5 || r.width <= 0.5) continue;
      var top = r.top - scRect.top + scrollTop;
      var bottom = r.bottom - scRect.top + scrollTop;
      rawRects.push({ turn: turn, top: top, bottom: bottom });
      if (!byTurnEls[turn]) byTurnEls[turn] = [];
      byTurnEls[turn].push(el);
    }
    var grouped = groupTurnRects(rawRects);
    var nextPrompt = Object.create(null), nextResponse = Object.create(null), nextTime = Object.create(null), nextDuration = Object.create(null);
    scopes = [];
    for (var g = 0; g < grouped.length; g++) {
      var s = grouped[g];
      scopes.push({ turn: s.turn, start: s.start, end: s.end });
      var groupEls = byTurnEls[s.turn] || [];
      var promptEl = null, respEl = null;
      for (var j = 0; j < groupEls.length; j++) {
        var ge = groupEls[j];
        if (ge.querySelector && ge.querySelector('[data-chat-turn]')) continue;
        var kind = ge.getAttribute('data-chat-flow-kind') || '';
        if (kind === 'user' && !promptEl) promptEl = ge;
        if (kind.indexOf('assistant') === 0) respEl = ge;
      }
      if (!promptEl) {
        for (var p = 0; p < groupEls.length; p++) {
          if (groupEls[p].querySelector && groupEls[p].querySelector('[data-chat-turn]')) continue;
          if ((groupEls[p].getAttribute('data-chat-flow-kind') || '') === 'user') { promptEl = groupEls[p]; break; }
        }
      }
      if (!respEl) {
        for (var q = groupEls.length - 1; q >= 0; q--) {
          if (groupEls[q].querySelector && groupEls[q].querySelector('[data-chat-turn]')) continue;
          var k2 = groupEls[q].getAttribute('data-chat-flow-kind') || '';
          if (k2 !== 'user' && k2 !== 'turn-tail' && k2 !== 'turn-process' && k2 !== 'steering') { respEl = groupEls[q]; break; }
        }
      }
      nextPrompt[s.turn] = buildPreview(extractPreviewText(promptEl, 420), PREVIEW_LIMIT);
      nextResponse[s.turn] = buildPreview(extractPreviewText(respEl, 560), PREVIEW_LIMIT);
      var userT = '', replyT = '';
      for (var ti = 0; ti < groupEls.length; ti++) {
        var tel = groupEls[ti];
        if (tel.querySelector && tel.querySelector('[data-chat-turn]')) continue;
        if (!userT) userT = findClockText(tel, 'start');
        if (!replyT) replyT = findClockText(tel, 'end');
      }
      if (!userT) userT = findTimeText(promptEl, 'start');
      if (!replyT) replyT = findTimeText(respEl, 'end');
      nextTime[s.turn] = { user: userT, reply: replyT };
      nextDuration[s.turn] = formatClockDuration(userT, replyT, strings.lang || 'zh');
    }
    promptByTurn = nextPrompt;
    responseByTurn = nextResponse;
    timeByTurn = nextTime;
    durationByTurn = nextDuration;
    if (pinnedTurn !== null) {
      var pinExists = false;
      for (var ps = 0; ps < scopes.length; ps++) { if (scopes[ps].turn === pinnedTurn) { pinExists = true; break; } }
      if (!pinExists) pinnedTurn = null;
    }

    rebuildTurnIndex(nextPrompt, nextResponse, nextTime, nextDuration);

    var partialHistory = false;
    try { partialHistory = !!conv.querySelector('[data-chat-history]'); } catch (eHist) { partialHistory = false; }
    panel.setAttribute('data-partial', partialHistory ? 'true' : 'false');
    if (hintEl) {
      if (outlineSource === 'outline') hintEl.textContent = strings.outlineHint(turnIndex.length, scopes.length);
      else hintEl.textContent = partialHistory ? strings.partialHint : strings.tipHint;
      hintBase = hintEl.textContent;
    }
    updateNativeRail(conv, scopes.length > 0 && (!partialHistory || outlineSource === 'outline'));
    updateCount(turnIndex.length);
    updateMini();

    var mapH = 0;
    if (!collapsed) { try { mapH = mapScroll.clientHeight; } catch (e3) { mapH = 0; } }
    if (!mapH || mapH < 60) mapH = Math.max(120, Math.min(MAX_MAP_HEIGHT, host ? host.clientHeight - 190 : MAX_MAP_HEIGHT));
    if (mapH > MAX_MAP_HEIGHT) mapH = MAX_MAP_HEIGHT;
    var totalHeight = Math.max(1, scroller.scrollHeight || 0);
    var hasUnloaded = false;
    for (var ui = 0; ui < turnIndex.length; ui++) { if (!turnIndex[ui].loaded) { hasUnloaded = true; break; } }
    pseudoLayout = outlineSource === 'outline' && hasUnloaded && turnIndex.length > 0;
    if (pseudoLayout) {
      var pseudo = buildPseudoScopes();
      // Default keeps >=56px (so the single-line prompt stays visible); minimal edges
      // are 15px each inside a 1px border: 32px total keeps START/END non-overlapping.
      layout = layoutScopes(pseudo.scopes, pseudo.totalHeight, mapH, { minHeight: density === 'minimal' ? 32 : 56, gap: GAP, compact: true });
    } else {
      layout = layoutScopes(scopes, totalHeight, mapH, { minHeight: density === 'minimal' ? 40 : MIN_HEIGHT, gap: GAP, compact: true });
    }
    if (collapsed) { if (layout) layout.trackHeight = 1; }
    renderTrack();
    updateSearchOutput();
    updateJumpUi(true);
    updateScrollUi();
    if (!collapsed && layout.overflow && activeTurn !== null) ensureActiveVisible();
    if (collapsed) {
      if (tooltipEl) tooltipEl.setAttribute('data-visible', 'false');
      if (pinnedEl) pinnedEl.setAttribute('data-visible', 'false');
    } else {
      if (pinnedPreviewTurn !== null && !findTurnEntry(pinnedPreviewTurn) && !hasLoadedTurn(pinnedPreviewTurn)) {
        pinnedPreviewTurn = null; hidePinnedCard();
        if (sessionLayoutKey) saveSessionLayout(sessionLayoutKey);
      }
      if (previewTurn !== null) renderPreview(previewTurn);
      if (pinnedPreviewTurn !== null) renderPinned(pinnedPreviewTurn);
    }
  }

  function refresh() { if (!disposed) measureAndRender(); }

  function buildScopeEl(block) {
    var info = infoFor(block.turn);
    var userTime = info.userTime || '';
    var replyTime = info.replyTime || '';
    var loaded = !!info.loaded || !!loadedTurnMap[block.turn];
    var scopeEl = document.createElement('div');
    scopeEl.className = 'scope';
    scopeEl.setAttribute('data-sm-scope', '');
    scopeEl.setAttribute('data-turn', String(block.turn));
    scopeEl.setAttribute('data-active', block.turn === activeTurn ? 'true' : 'false');
    scopeEl.setAttribute('data-loaded', loaded ? 'true' : 'false');
    scopeEl.style.top = Math.round(block.top) + 'px';
    scopeEl.style.height = Math.max(1, Math.round(block.height)) + 'px';
    var size = block.height >= 72 ? 'tall' : block.height >= 44 ? 'mid' : 'tiny';
    scopeEl.setAttribute('data-size', size);
    if (flashTurn === block.turn) scopeEl.setAttribute('data-flash', 'true');

    var startLabel = strings.jumpStart(block.turn, userTime || (loaded ? strings.noTime : strings.unloaded));
    var endLabel = strings.jumpEnd(block.turn, replyTime || (loaded ? strings.noTime : strings.unloaded));
    var startBtn = document.createElement('button');
    startBtn.type = 'button';
    startBtn.className = 'edge start';
    startBtn.setAttribute('data-sm-edge', 'start');
    startBtn.setAttribute('aria-label', startLabel);
    startBtn.setAttribute('title', startLabel);
    startBtn.setAttribute('aria-describedby', 'dsh-sm-tooltip');
    startBtn.innerHTML = '<span class="turn-tag">T' + block.turn + '</span>' +
      (userTime ? '<span class="edge-clock" data-sm-edge-time="user">' + esc(userTime) + '</span>' : '') +
      '<span class="edge-word">' + esc(strings.startLabel) + '</span><span class="edge-chevron" aria-hidden="true">▲</span>';
    var endBtn = document.createElement('button');
    endBtn.type = 'button';
    endBtn.className = 'edge end';
    endBtn.setAttribute('data-sm-edge', 'end');
    endBtn.setAttribute('aria-label', endLabel);
    endBtn.setAttribute('title', endLabel);
    endBtn.setAttribute('aria-describedby', 'dsh-sm-tooltip');
    endBtn.innerHTML = (replyTime ? '<span class="edge-clock" data-sm-edge-time="reply">' + esc(replyTime) + '</span>' : '') +
      '<span class="edge-word">' + esc(strings.endLabel) + '</span><span class="edge-chevron" aria-hidden="true">▼</span>';

    scopeEl.appendChild(startBtn);
    scopeEl.appendChild(endBtn);
    if (density === 'default') {
      var body = document.createElement('div');
      body.className = 'body';
      var promptText = info.prompt || '';
      body.innerHTML = '<div class="prev prompt">' + esc(promptText || strings.noPrompt) + '</div>';
      scopeEl.appendChild(body);
    }
    return scopeEl;
  }

  function renderVisibleScopes() {
    if (!track || !layout) return;
    var old = track.querySelectorAll('[data-sm-scope]');
    for (var i = 0; i < old.length; i++) { if (old[i].parentNode) old[i].parentNode.removeChild(old[i]); }
    scopeEls = Object.create(null);
    var blocks = layout.blocks || [];
    if (collapsed || blocks.length === 0) return;
    var selected;
    if (blocks.length <= VIRTUAL_THRESHOLD) {
      selected = blocks;
    } else {
      var viewTop = mapScroll.scrollTop || 0;
      var viewH = mapScroll.clientHeight || 0;
      var overscan = Math.max(80, viewH * 0.6);
      var lo = viewTop - overscan;
      var hi = viewTop + viewH + overscan;
      selected = [];
      for (var b = 0; b < blocks.length; b++) {
        var bb = blocks[b];
        if (bb.top + bb.height >= lo && bb.top <= hi) selected.push(bb);
      }
      if (selected.length === 0) selected = blocks.slice(0, Math.min(20, blocks.length));
    }
    for (var s = 0; s < selected.length; s++) {
      var block = selected[s];
      var el = buildScopeEl(block);
      track.appendChild(el);
      scopeEls[block.turn] = el;
    }
    if (hoverTurn !== null && !scopeEls[hoverTurn]) { hoverTurn = null; hideTooltip(); }
    syncNavUi();
  }

  function renderTrack() {
    if (!track) return;
    scopeEls = Object.create(null);
    var old = track.querySelectorAll('[data-sm-scope]');
    for (var i = 0; i < old.length; i++) { if (old[i].parentNode) old[i].parentNode.removeChild(old[i]); }
    if (collapsed) { track.style.height = '1px'; updateMini(); return; }
    if (!layout || !layout.blocks || layout.blocks.length === 0) {
      track.style.height = '1px';
      mapScroll.style.display = 'none';
      emptyEl.style.display = 'flex';
      emptyEl.textContent = strings.empty;
      thumbEl.style.display = 'none';
      updateMini();
      return;
    }
    emptyEl.style.display = 'none';
    mapScroll.style.display = 'block';
    track.style.height = Math.max(1, layout.trackHeight) + 'px';
    renderVisibleScopes();
  }

  function scheduleMapRender() {
    if (disposed || rafMap) return;
    rafMap = requestAnimationFrame(function () {
      rafMap = 0;
      if (disposed) return;
      if (layout && layout.blocks && layout.blocks.length > VIRTUAL_THRESHOLD && !collapsed) renderVisibleScopes();
    });
  }
  function onMapScroll() { scheduleMapRender(); }

  function findLayoutBlock(turn) {
    if (!layout || !layout.blocks) return null;
    for (var i = 0; i < layout.blocks.length; i++) if (layout.blocks[i].turn === turn) return layout.blocks[i];
    return null;
  }

  function updateScrollUi() {
    if (disposed || !scrollerEl || !layout) return;
    var top = scrollerEl.scrollTop || 0;
    var vh = scrollerEl.clientHeight || 0;
    if (pinnedTurn !== null) {
      var dist = pinTarget === null ? 0 : Math.abs(top - pinTarget);
      if (dist <= 3) pinSettled = true;
      else if (pinSettled && dist > 6) { pinnedTurn = null; pinSettled = false; pinTarget = null; if (timerPin) { clearTimeout(timerPin); timerPin = 0; } }
    }
    var computedTurn = computeActiveTurn(scopes, top, vh);
    var next = pinnedTurn !== null ? pinnedTurn : computedTurn;
    if (next !== activeTurn) {
      activeTurn = next;
      for (var t in scopeEls) {
        if (has(scopeEls, t)) scopeEls[t].setAttribute('data-active', Number(t) === activeTurn ? 'true' : 'false');
      }
      updateMini();
    }
    if (scopes.length > 0 && layout.trackHeight > 0) {
      var th = null;
      if (pseudoLayout) {
        // layout uses pseudo (estimated) coordinates; never feed real DOM scrollTop into computeThumb here.
        var range = computeVisibleTurnRange(scopes, top, vh);
        if (range) th = computeThumbForTurnRange(layout, range.firstTurn, range.lastTurn);
        else {
          var fallbackTurn = activeTurn !== null ? activeTurn : (turnIndex.length ? turnIndex[0].turn : null);
          if (fallbackTurn !== null) th = computeThumbForTurnRange(layout, fallbackTurn, fallbackTurn);
        }
      } else {
        th = computeThumb(scopes, top, vh, layout);
      }
      if (th) {
        thumbEl.style.display = 'block';
        var maxTop = Math.max(0, layout.trackHeight - 16);
        var yy = Math.max(0, Math.min(th.top, maxTop));
        thumbEl.style.top = Math.round(yy) + 'px';
        thumbEl.style.height = Math.max(16, Math.min(Math.round(th.height), Math.max(16, layout.trackHeight - yy))) + 'px';
      } else {
        thumbEl.style.display = 'none';
      }
    } else {
      thumbEl.style.display = 'none';
    }
    updateJumpUi(false);
  }

  function ensureActiveVisible() {
    if (!mapScroll || activeTurn === null) return;
    var block = findLayoutBlock(activeTurn);
    if (!block) return;
    var top = block.top, h = block.height;
    var viewH = mapScroll.clientHeight || 0;
    if (viewH <= 0) return;
    var viewTop = mapScroll.scrollTop || 0;
    if (top < viewTop + 2 || top + h > viewTop + viewH - 2) {
      mapScroll.scrollTop = Math.max(0, top + h / 2 - viewH / 2);
      if (layout && layout.blocks && layout.blocks.length > VIRTUAL_THRESHOLD) scheduleMapRender();
    }
  }

  function computeEdgesForTurn(turn) {
    if (!columnEl || !scrollerEl) return null;
    var scRect = scrollerEl.getBoundingClientRect();
    var st = scrollerEl.scrollTop || 0;
    var list;
    try { list = columnEl.querySelectorAll('[data-chat-turn="' + turn + '"]'); } catch (e) { return null; }
    var start = Infinity, end = -Infinity;
    for (var i = 0; i < list.length; i++) {
      var r = list[i].getBoundingClientRect();
      if (!r || r.height <= 0.5 || r.width <= 0.5) continue;
      var top = r.top - scRect.top + st;
      var bottom = r.bottom - scRect.top + st;
      if (top < start) start = top;
      if (bottom > end) end = bottom;
    }
    if (!isFinite(start) || !isFinite(end) || !isFiniteNumber(start) || !isFiniteNumber(end)) return null;
    return { start: start, end: end };
  }

  function flashScope(turn) {
    flashTurn = turn;
    for (var t in scopeEls) {
      if (!has(scopeEls, t)) continue;
      if (Number(t) === turn) scopeEls[t].setAttribute('data-flash', 'true');
      else scopeEls[t].removeAttribute('data-flash');
    }
    if (timerFlash) clearTimeout(timerFlash);
    timerFlash = setTimeout(function () {
      timerFlash = 0;
      flashTurn = null;
      for (var k in scopeEls) {
        if (has(scopeEls, k)) scopeEls[k].removeAttribute('data-flash');
      }
    }, 900);
  }

  function jumpToEdge(turn, edge) {
    if (disposed || !scrollerEl || (edge !== 'begin' && edge !== 'start' && edge !== 'end')) return;
    var edges = computeEdgesForTurn(turn);
    if (!edges) return;
    var maxScroll = Math.max(0, scrollerEl.scrollHeight - scrollerEl.clientHeight);
    var target = edge === 'begin'
      ? Math.max(0, Math.min(maxScroll, edges.start))
      : computeScrollTarget(edges, edge, scrollerEl.clientHeight, maxScroll);
    pinnedTurn = turn;
    pinTarget = target;
    pinSettled = false;
    if (timerPin) clearTimeout(timerPin);
    timerPin = setTimeout(function () { timerPin = 0; if (!disposed && pinnedTurn !== null) pinSettled = true; }, 900);
    var reduce = false;
    try { reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) {}
    try {
      if (typeof scrollerEl.scrollTo === 'function') scrollerEl.scrollTo({ top: target, behavior: reduce ? 'auto' : 'smooth' });
      else scrollerEl.scrollTop = target;
    } catch (e2) {
      scrollerEl.scrollTop = target;
    }
    flashScope(turn);
    scheduleScroll();
    if (timerJump) clearTimeout(timerJump);
    timerJump = setTimeout(function () { timerJump = 0; if (!disposed) scheduleScroll(); }, 60);
  }

  function hasLoadedTurn(turn) {
    return !!loadedTurnMap[turn] || Object.prototype.hasOwnProperty.call(loadedTurnMap, String(turn));
  }
  function findTurnEntry(turn) {
    if (turnInfoByTurn[turn]) return turnInfoByTurn[turn];
    for (var i = 0; i < outlineTurns.length; i++) if (outlineTurns[i].turn === turn) return outlineTurns[i];
    return null;
  }
  function jumpToTurn(turn, edge) {
    if (disposed || !isFiniteNumber(turn)) return;
    clearNavSelection();
    if (hasLoadedTurn(turn)) { jumpToEdge(turn, edge); return; }
    var entry = findTurnEntry(turn);
    if (!boundSession || !entry) { setStatus(strings.loadFailed); return; }
    var gen = ++jumpGen;
    loadingTurn = turn;
    setStatus(strings.loadingTurn);
    loadTurnAndJump(turn, edge, entry, gen);
  }
  async function loadTurnAndJump(turn, edge, entry, gen) {
    var ok = false;
    try {
      if (!hasLoadedTurn(turn) && typeof boundSession.loadThrough === 'function' && isFiniteNumber(entry.seq)) {
        try { var thr = boundSession.loadThrough(entry.seq); if (thr && typeof thr.then === 'function') await thr; } catch (eT) {}
        for (var a = 0; a < 25 && !disposed && gen === jumpGen; a++) {
          refresh();
          if (hasLoadedTurn(turn)) { ok = true; break; }
          await sleep(70);
        }
      }
      if (!ok && typeof boundSession.loadOlder === 'function') {
        var stalls = 0;
        for (var p = 0; p < 60 && !disposed && gen === jumpGen; p++) {
          refresh();
          if (hasLoadedTurn(turn)) { ok = true; break; }
          var snap = null;
          try { snap = boundSession.getSnapshot ? boundSession.getSnapshot() : null; } catch (eS) { snap = null; }
          if (snap && snap.loadingOlder) { await sleep(90); continue; }
          if (snap && snap.hasMore === false) break;
          var beforeCount = scopes.length;
          var beforeMin = scopes.length ? scopes[0].turn : null;
          try {
            var pr = boundSession.loadOlder();
            if (pr && typeof pr.then === 'function') await pr;
          } catch (eL) {}
          var progressed = false;
          for (var w = 0; w < 30 && !disposed && gen === jumpGen; w++) {
            await sleep(65);
            refresh();
            if (hasLoadedTurn(turn)) { ok = true; break; }
            if (scopes.length !== beforeCount || (scopes.length && scopes[0].turn !== beforeMin)) { progressed = true; break; }
            var s2 = null;
            try { s2 = boundSession.getSnapshot ? boundSession.getSnapshot() : null; } catch (eS2) { s2 = null; }
            if (s2 && !s2.loadingOlder) break;
          }
          if (ok) break;
          if (progressed) { stalls = 0; continue; }
          stalls++;
          if (stalls >= 2) break;
        }
      }
    } finally {
      if (gen === jumpGen && !disposed) {
        loadingTurn = null;
        if (ok) {
          refresh();
          jumpToEdge(turn, edge);
          setStatus('');
        } else {
          setStatus(strings.loadFailed);
        }
      }
    }
  }

  function onWindowResize() {
    if (disposed || rafResize) return;
    rafResize = requestAnimationFrame(function () {
      rafResize = 0;
      if (!disposed) { if (convEl) syncGeometry(convEl, columnEl); scheduleMeasure(0); }
    });
  }

  function onWindowPointerUp() { sliderDragging = false; }

  function onKeyDown(ev) {
    if (disposed || !ev) return;
    if (ev.isComposing || ev.keyCode === 229 || ev.repeat) return;
    if (ev.key === 'Escape' && resizeState) { if (ev.preventDefault) ev.preventDefault(); onResizeCancel(); return; }
    if (ev.key === 'Escape' && dragState) { if (ev.preventDefault) ev.preventDefault(); onDragCancel(); return; }
    if (ev.key === 'Escape' && (navTurn !== null || pinnedPreviewTurn !== null || previewTurn !== null || previewHovered || (tooltipEl && tooltipEl.getAttribute('data-visible') === 'true'))) {
      if (ev.preventDefault) ev.preventDefault();
      closeAllPreviews();
      clearNavSelection();
      return;
    }
    if (!ev.altKey && !ev.ctrlKey && !ev.metaKey && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') && !isEditableEvent(ev) && navTurn !== null) {
      if (ev.preventDefault) ev.preventDefault();
      cycleNav(ev.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    var navKey = ev.key ? String(ev.key) : '';
    if (!ev.altKey && !ev.ctrlKey && !ev.metaKey && /^(PageUp|PageDown|ArrowUp|ArrowDown|Home|End)$/.test(navKey) && !isEditableEvent(ev)) {
      clearPin();
      return;
    }
    if (!ev.altKey || ev.ctrlKey || ev.metaKey) return;
    var key = ev.key ? String(ev.key).toLowerCase() : '';
    if (key !== 'm' && ev.code !== 'KeyM') return;
    if (isEditableEvent(ev)) return;
    if (!host || host.style.display === 'none' || !turnIndex.length) return;
    ev.preventDefault();
    setCollapsed(!collapsed, true);
  }

  function mount() {
    if (disposed) return;
    ensureGlobalStyle();
    buildDom();
    window.addEventListener('resize', onWindowResize, { passive: true });
    window.addEventListener('pointerup', onWindowPointerUp, { passive: true });
    document.addEventListener('keydown', onKeyDown, true);
    bindSessions();
    if (typeof MutationObserver === 'function') {
      bodyObs = new MutationObserver(function () {
        if (disposed || timerBodyObs) return;
        timerBodyObs = setTimeout(function () {
          timerBodyObs = 0;
          if (disposed) return;
          var missingMark = false;
          try { missingMark = !!(convEl && convEl.isConnected && convEl.querySelector('nav button[data-index]') && !convEl.querySelector('nav[' + NATIVE_ATTR + '="1"]')); } catch (eRail) {}
          if (missingMark) { scheduleMeasure(80); return; }
          if (!convEl || !convEl.isConnected || (columnEl && !columnEl.isConnected) || convEl.getAttribute('data-conversation-session') !== activeSessionKey) scheduleAdopt();
        }, 60);
      });
      try { bodyObs.observe(document.body, { childList: true, subtree: true }); } catch (e) {}
    }
    refresh();
    scheduleMeasure(0);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    jumpGen++;
    window.removeEventListener('resize', onWindowResize);
    window.removeEventListener('pointerup', onWindowPointerUp);
    document.removeEventListener('keydown', onKeyDown, true);
    dragState = null;
    removeDragListeners();
    resizeState = null;
    removeResizeListeners();
    if (timerPreviewHide) { clearTimeout(timerPreviewHide); timerPreviewHide = 0; }
    previewTurn = null; pinnedPreviewTurn = null; previewHovered = false;
    detachAll();
    detachSessions();
    clearNativeRail();
    if (rafScroll) { try { cancelAnimationFrame(rafScroll); } catch (e) {} rafScroll = 0; }
    if (rafMeasure) { try { cancelAnimationFrame(rafMeasure); } catch (e2) {} rafMeasure = 0; }
    if (rafResize) { try { cancelAnimationFrame(rafResize); } catch (e3) {} rafResize = 0; }
    if (rafMap) { try { cancelAnimationFrame(rafMap); } catch (e4) {} rafMap = 0; }
    if (timerMeasure) { clearTimeout(timerMeasure); timerMeasure = 0; }
    if (timerAdopt) { clearTimeout(timerAdopt); timerAdopt = 0; }
    if (timerFlash) { clearTimeout(timerFlash); timerFlash = 0; }
    if (timerPin) { clearTimeout(timerPin); timerPin = 0; }
    if (timerJump) { clearTimeout(timerJump); timerJump = 0; }
    if (timerBodyObs) { clearTimeout(timerBodyObs); timerBodyObs = 0; }
    if (timerSessionBind) { clearTimeout(timerSessionBind); timerSessionBind = 0; }
    if (timerSessionSnap) { clearTimeout(timerSessionSnap); timerSessionSnap = 0; }
    if (timerSearch) { clearTimeout(timerSearch); timerSearch = 0; }
    if (timerSlider) { clearTimeout(timerSlider); timerSlider = 0; }
    if (statusTimer) { clearTimeout(statusTimer); statusTimer = 0; }
    for (var sti = 0; sti < sleepTimers.length; sti++) { try { clearTimeout(sleepTimers[sti]); } catch (eSleep) {} }
    sleepTimers = [];
    if (host && host.parentNode) {
      try { host.parentNode.removeChild(host); } catch (e5) {}
    }
    if (globalStyle && globalStyleOwned && globalStyle.parentNode) {
      try { globalStyle.parentNode.removeChild(globalStyle); } catch (e6) {}
    }
    globalStyle = null; globalStyleOwned = false;
    host = shadow = panel = titleEl = countEl = toggleBtn = densityBtn = mapScroll = track = thumbEl = tooltipEl = pinnedEl = emptyEl = miniEl = hintEl = null;
    headerEl = youBarEl = replyBarEl = toolsEl = jumpInput = jumpReadoutEl = searchInput = searchClearBtn = searchCountEl = searchResultsEl = statusEl = null;
    scopeEls = {}; scopes = []; layout = null; activeTurn = null; hoverTurn = null; focusTurn = null; pinnedTurn = null; pinTarget = null; pinSettled = false; activeSessionKey = null;
    timeByTurn = Object.create(null); durationByTurn = Object.create(null); turnInfoByTurn = Object.create(null); turnIndex = []; sliderTurns = []; loadedTurnMap = Object.create(null);
    promptByTurn = Object.create(null); responseByTurn = Object.create(null); searchResults = []; lastSearchSig = ''; lastSnapRef = null; lastTimingsRef = null; lastEventRevision = -1; lastEventChangeKind = null;
    snapTimingsByTurn = Object.create(null); eventTimingsByTurn = Object.create(null); timingsByTurn = Object.create(null);
    if (window[GUARD] && window[GUARD].dispose === dispose) {
      try { delete window[GUARD]; } catch (e7) { window[GUARD] = undefined; }
    }
  }

  function debugInfo(verbose) {
    var allowDetail = verbose === true && window.__dshSessionMinimapDebug === true;
    var snap = null;
    try { snap = boundSession && boundSession.getSnapshot ? boundSession.getSnapshot() : null; } catch (e) {}
    var tt = timingsFaceOf(snap);
    var sample = null;
    for (var k in timingsByTurn) { if (has(timingsByTurn, k)) { sample = { turn: k, startTime: timingsByTurn[k].startTime, endTime: timingsByTurn[k].endTime }; break; } }
    var out = {
      hasSessionsSvc: !!sessionsSvc, hasBoundSession: !!boundSession,
      outlineSource: outlineSource, outlineCount: outlineTurns.length, timingsCount: timingCount(timingsByTurn),
      topTimingsType: snap && snap.turnTimings ? Object.prototype.toString.call(snap.turnTimings) : null,
      topTimingsSize: snap && snap.turnTimings && typeof snap.turnTimings.size === 'number' ? snap.turnTimings.size : null,
      viaTimingsType: tt ? Object.prototype.toString.call(tt) : null,
      viaTimingsSize: tt && typeof tt.size === 'number' ? tt.size : null,
      chatLegacy: !!(snap && snap.chat && snap.chat.legacy),
      chatLegacySize: snap && snap.chat && snap.chat.legacy && snap.chat.legacy.turnTimings && typeof snap.chat.legacy.turnTimings.size === 'number' ? snap.chat.legacy.turnTimings.size : null,
      sameRef: !!(snap && tt === lastTimingsRef),
      hasEventSource: !!(boundSession && boundSession.eventSource && typeof boundSession.eventSource.getSnapshot === 'function'),
      hasLoadThrough: !!(boundSession && typeof boundSession.loadThrough === 'function'),
      hasLoadOlder: !!(boundSession && typeof boundSession.loadOlder === 'function'),
      eventRevision: lastEventRevision,
      lastEventChangeKind: lastEventChangeKind,
      eventTimingsCount: timingCount(eventTimingsByTurn),
      snapTimingsCount: timingCount(snapTimingsByTurn)
    };
    // Default is counts/types only (no session id, snapshot keys or user text).
    // Tests that explicitly set window.__dshSessionMinimapDebug = true and call
    // debug(true) may inspect session id / snapshot shape / one timing sample.
    if (allowDetail) {
      out.sessionId = sessionId;
      out.snapKeys = snap ? Object.keys(snap).slice(0, 30) : null;
      out.sample = sample;
    }
    return out;
  }

  return { mount: mount, dispose: dispose, refresh: refresh, debug: debugInfo };
}

INTERNALS = { version: VERSION, groupTurnRects: groupTurnRects, layoutScopes: layoutScopes, computeScrollTarget: computeScrollTarget, computeActiveTurn: computeActiveTurn, computeThumb: computeThumb, buildPreview: buildPreview, cleanClockText: cleanClockText, parseClockMinutes: parseClockMinutes, formatClockDuration: formatClockDuration, nextDockMode: nextDockMode, normalizeDockState: normalizeDockState, snapDockMode: snapDockMode, clampPanelPosition: clampPanelPosition, normalizeDensity: normalizeDensity, nextDensity: nextDensity, normalizeOutline: normalizeOutline, formatEventDateTime: formatEventDateTime, formatDurationRange: formatDurationRange, estimateTurnHeight: estimateTurnHeight, searchTurns: searchTurns, computeVisibleTurnRange: computeVisibleTurnRange, computeThumbForTurnRange: computeThumbForTurnRange, foldTurnTimings: foldTurnTimings, normalizePanelSize: normalizePanelSize };
var __controller = null;

function apply(ctx) {
  if (window[GUARD] && typeof window[GUARD].dispose === 'function') {
    try { window[GUARD].dispose(); } catch (e0) {}
    window[GUARD] = undefined;
  }
  var controller = createController(ctx);
  var guard = { version: VERSION, dispose: controller.dispose, controller: controller };
  window[GUARD] = guard;
  try { controller.mount(); } catch (err) {
    try { controller.dispose(); } catch (eDis) {}
    try { console.error('[dsh-session-minimap] mount failed', err); } catch (e) {}
  }
  if (ctx && typeof ctx.effect === 'function') {
    try {
      ctx.effect(function () { return function () { if (controller) controller.dispose(); }; }, 'dsh-session-minimap: overlay');
    } catch (e2) {}
  }
  return controller.dispose;
}

        exports.apply = apply;
        exports.inject = ['sessions'];
        exports.version = VERSION;
        exports.__internals = INTERNALS;
        return module.exports;
      }
    });
    window.__dshSessionMinimapBundle__ = true;
  } catch (err) {
    try { console.error('[dsh-session-minimap] bundle load failed', err); } catch (e) {}
  }
})();
