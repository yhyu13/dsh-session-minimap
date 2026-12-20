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
        var VERSION = '0.1.0';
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
 * @param {{minHeight?:number, gap?:number}} [options]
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


var GUARD = '__dshSessionMinimapV1';
var HOST_ID = 'dsh-session-minimap';
var GLOBAL_STYLE_ID = 'dsh-session-minimap-global-style';
var NATIVE_ATTR = 'data-dsh-session-minimap-native-rail';
var COLLAPSE_KEY = 'dsh-session-minimap:collapsed';
var MIN_HEIGHT = 34;
var GAP = 4;
var PREVIEW_LIMIT = 160;
var STYLE_TEXT = "\n:host{all:initial;position:fixed;z-index:60;display:none;pointer-events:none;box-sizing:border-box;\n  --sm-accent:var(--dsw-alias-state-business-primary,#2563eb);\n  --sm-bg:var(--dsw-alias-bg-layer-1,#fff);\n  --sm-ink:var(--dsw-alias-label-primary,#16202e);\n  --sm-muted:var(--dsw-alias-label-caption,#667085);\n  --sm-line:var(--dsw-alias-border-l4,#d8dee8);\n  --sm-soft:#f4f8ff;\n  --sm-font:var(--dsw-font-sans,system-ui,-apple-system,\"Segoe UI\",\"Microsoft YaHei\",sans-serif);\n}\n@media (prefers-color-scheme: dark){\n  :host{--sm-bg:var(--dsw-alias-bg-layer-1,#171c26);--sm-ink:var(--dsw-alias-label-primary,#eef2f8);--sm-muted:var(--dsw-alias-label-caption,#9aa7ba);--sm-line:var(--dsw-alias-border-l4,#364152);--sm-soft:#1c2532}\n}\n*{box-sizing:border-box}\n.panel{pointer-events:auto;position:relative;width:100%;height:100%;display:flex;flex-direction:column;\n  background:var(--sm-bg);color:var(--sm-ink);border:1.5px solid var(--sm-line);border-radius:14px;\n  box-shadow:0 3px 0 var(--sm-line);font-family:var(--sm-font);overflow:visible}\n.panel[data-state=\"collapsed\"]{width:40px;height:40px;border-radius:12px;background:#fff;box-shadow:0 2px 0 var(--sm-line)}\n.head{display:flex;align-items:center;gap:6px;height:38px;flex:0 0 38px;padding:0 8px 0 10px;border-bottom:1px solid var(--sm-line);white-space:nowrap}\n.panel[data-state=\"collapsed\"] .head{border-bottom:0;height:40px;padding:0;justify-content:center}\n.glyph{display:inline-flex;color:var(--sm-accent);flex:0 0 auto}\n.title{font-size:12px;font-weight:800;letter-spacing:.01em;overflow:hidden;text-overflow:ellipsis;flex:1 1 auto}\n.count{font-size:10.5px;font-weight:700;color:var(--sm-muted);background:#eef4ff;border:1px solid #d7e3fb;border-radius:999px;padding:1px 7px;flex:0 0 auto}\n.panel[data-state=\"collapsed\"] .glyph,.panel[data-state=\"collapsed\"] .title,.panel[data-state=\"collapsed\"] .count{display:none}\n.toggle{flex:0 0 auto;width:24px;height:24px;border:1px solid var(--sm-line);border-radius:8px;background:var(--sm-bg);color:var(--sm-muted);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0}\n.toggle:hover{color:var(--sm-accent);border-color:#b9d0ff;background:#f3f8ff}\n.toggle:focus-visible{outline:2px solid var(--sm-accent);outline-offset:1px}\n.panel[data-state=\"collapsed\"] .toggle{width:32px;height:32px;border-radius:10px}\n.mini{display:none;position:absolute;left:0;right:0;bottom:-19px;text-align:center;font:700 10px/1 var(--sm-font);color:var(--sm-muted);pointer-events:none;white-space:nowrap}\n.panel[data-state=\"collapsed\"] .mini{display:block}\n.mapwrap{position:relative;flex:1 1 auto;min-height:90px;display:flex;overflow:hidden;border-radius:0 0 12px 12px}\n.panel[data-state=\"collapsed\"] .mapwrap,.panel[data-state=\"collapsed\"] .hint{display:none}\n.map{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;padding:5px 6px;scrollbar-width:thin;scrollbar-color:#c6d3e6 transparent;overscroll-behavior:contain}\n.map::-webkit-scrollbar{width:6px}\n.map::-webkit-scrollbar-thumb{background:#c6d3e6;border-radius:6px}\n.track{position:relative;width:100%;min-height:1px}\n.scope{position:absolute;left:0;right:0;border:1px solid #dde6f2;border-left:3px solid var(--tone,#3b82f6);border-radius:9px;background:var(--tone-bg,#f5f9ff);overflow:hidden;z-index:1;transition:box-shadow 120ms ease,background-color 120ms ease}\n.scope.tone-0{--tone:#3b82f6;--tone-bg:#f4f8ff}\n.scope.tone-1{--tone:#0ea5a4;--tone-bg:#f0fdfc}\n.scope.tone-2{--tone:#7c5cff;--tone-bg:#f6f3ff}\n.scope.tone-3{--tone:#f59e0b;--tone-bg:#fffaf0}\n.scope.tone-4{--tone:#ec4899;--tone-bg:#fff4f9}\n.scope:hover,.scope:focus-within{box-shadow:0 0 0 1.5px var(--sm-accent);z-index:2}\n.scope[data-active=\"true\"]{box-shadow:0 0 0 1.5px var(--sm-accent);background:#eef5ff;z-index:2}\n.scope[data-active=\"true\"] .turn-tag{color:#fff;background:var(--sm-accent);border-color:var(--sm-accent)}\n.scope[data-flash=\"true\"]{outline:2px solid var(--sm-accent);outline-offset:1px}\n.edge{position:absolute;left:0;right:0;height:16px;border:0;margin:0;background:transparent;color:#526075;font:700 10px/16px var(--sm-font);display:flex;align-items:center;gap:4px;padding:0 5px;cursor:pointer;z-index:2}\n.edge:hover{background:rgba(37,99,235,.13);color:#1d4ed8}\n.edge:focus-visible{outline:2px solid var(--sm-accent);outline-offset:-2px;background:rgba(37,99,235,.13)}\n.edge.start{top:0;justify-content:space-between}\n.edge.end{bottom:0;justify-content:flex-end}\n.scope[data-size=\"tiny\"] .edge.start{height:50%}\n.scope[data-size=\"tiny\"] .edge.end{height:50%}\n.turn-tag{display:inline-block;border:1px solid color-mix(in srgb,var(--tone,#3b82f6) 45%,#fff);background:#fff;color:var(--tone,#1d4ed8);border-radius:999px;padding:0 4px;font:800 9.5px/13px var(--sm-font);min-width:20px;text-align:center}\n.edge-word{font-size:9.5px;letter-spacing:.02em;opacity:.9}\n.scope[data-size=\"tiny\"] .edge-word{display:none}\n.scope[data-size=\"tiny\"] .edge.start{justify-content:flex-start}\n.body{position:absolute;left:0;right:0;top:16px;bottom:16px;overflow:hidden;padding:1px 6px;pointer-events:none;display:flex;flex-direction:column;gap:1px}\n.scope[data-size=\"tiny\"] .body{display:none}\n.prev{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font:500 10px/1.45 var(--sm-font);color:#44506a}\n.prev.response{color:var(--sm-muted);font-size:9.5px}\n.scope[data-size=\"mid\"] .prev.response{display:none}\n.thumb{position:absolute;left:-1px;right:-1px;border:1.5px solid rgba(37,99,235,.55);background:rgba(37,99,235,.09);border-radius:7px;pointer-events:none;z-index:4;display:none}\n.empty{position:absolute;inset:0;display:none;align-items:center;justify-content:center;padding:16px;text-align:center;color:var(--sm-muted);font:500 11px/1.5 var(--sm-font)}\n.hint{flex:0 0 auto;border-top:1px solid var(--sm-line);padding:5px 9px 6px;color:var(--sm-muted);font:500 9.5px/1.35 var(--sm-font);text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n.tooltip{position:fixed;z-index:20;width:260px;max-width:min(260px,calc(100vw - 16px));pointer-events:none;background:var(--sm-bg);color:var(--sm-ink);border:1.5px solid var(--sm-line);border-radius:12px;box-shadow:0 3px 0 var(--sm-line),0 10px 26px rgba(15,23,42,.14);padding:10px 11px;font-family:var(--sm-font);opacity:0;visibility:hidden;transition:opacity 100ms ease}\n.tooltip[data-visible=\"true\"]{opacity:1;visibility:visible}\n.tip-head{font:800 12px/1.35 var(--sm-font);margin-bottom:6px}\n.tip-row{display:grid;grid-template-columns:36px 1fr;gap:6px;margin-top:4px;font:500 11px/1.5 var(--sm-font)}\n.tip-k{color:var(--sm-muted);font-weight:700;font-size:10px;padding-top:1px}\n.tip-v{color:var(--sm-ink);word-break:break-word}\n.tip-hint{margin-top:8px;padding-top:6px;border-top:1px dashed var(--sm-line);color:var(--sm-muted);font:500 10px/1.4 var(--sm-font)}\n@media (prefers-reduced-motion: reduce){.scope,.tooltip{transition:none}}\n";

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
      title: '会话地图', count: function (n) { return n + ' 轮'; }, empty: '暂无对话轮次',
      collapse: '折叠地图', expand: '展开地图', startLabel: '开头', endLabel: '结尾',
      jumpStart: function (n) { return '跳转到第 ' + n + ' 轮开头'; },
      jumpEnd: function (n) { return '跳转到第 ' + n + ' 轮结尾'; },
      turnLabel: function (n) { return '第 ' + n + ' 轮'; },
      promptLabel: '提问', responseLabel: '回复', tipHint: '上沿 = 开头 · 下沿 = 结尾',
      noPrompt: '（无文字提问）', emptyPreview: '（无文字预览）', navLabel: '会话地图', partialHint: '仅已加载轮次 · 上=开头 下=结尾'
    };
  }
  return {
    title: 'Session Map', count: function (n) { return n + (n === 1 ? ' turn' : ' turns'); }, empty: 'No turns yet',
    collapse: 'Collapse map', expand: 'Expand map', startLabel: 'START', endLabel: 'END',
    jumpStart: function (n) { return 'Jump to start of turn ' + n; },
    jumpEnd: function (n) { return 'Jump to end of turn ' + n; },
    turnLabel: function (n) { return 'Turn ' + n; },
    promptLabel: 'YOU', responseLabel: 'REPLY', tipHint: 'Top edge = start · Bottom edge = end',
    noPrompt: '(no text prompt)', emptyPreview: '(no preview)', navLabel: 'Session mini map', partialHint: 'Loaded turns only · Top=start Bottom=end'
  };
}

function isEditable(target) {
  if (!target || !target.closest) return false;
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]'));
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
  var normalized = String(text || '').replace(/\s+/g, ' ').trim();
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
    if (node.nodeType === 3) { out += node.nodeValue + ' '; return; }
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

function createController() {
  var disposed = false;
  var strings = detectStrings();
  var collapsed = false;
  try { collapsed = window.localStorage.getItem(COLLAPSE_KEY) === '1'; } catch (e) {}

  var host = null, shadow = null, panel = null, titleEl = null, countEl = null, toggleBtn = null;
  var mapScroll = null, track = null, thumbEl = null, tooltipEl = null, emptyEl = null, miniEl = null, hintEl = null;
  var globalStyle = null, globalStyleOwned = false;

  var convEl = null, columnEl = null, scrollerEl = null, composerEl = null;
  var scopes = [], layout = null, activeTurn = null, hoverTurn = null, focusTurn = null, pinnedTurn = null, pinTarget = null, pinSettled = false;
  var activeSessionKey = null;
  var scopeEls = Object.create(null);
  var promptByTurn = Object.create(null);
  var responseByTurn = Object.create(null);
  var markedNavs = [];
  var resizeObs = null, mutationObs = null, bodyObs = null, convObs = null;
  var rafScroll = 0, rafMeasure = 0, timerMeasure = 0, timerAdopt = 0, timerFlash = 0, timerPin = 0, rafResize = 0;
  var flashTurn = null;
  var bound = false;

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

  function buildDom() {
    host = document.createElement('aside');
    host.id = HOST_ID;
    host.setAttribute('data-dsh-session-minimap', '');
    host.style.cssText = 'all:initial;position:fixed;z-index:60;display:none;pointer-events:none;box-sizing:border-box;';
    shadow = host.attachShadow({ mode: 'open' });
    var style = document.createElement('style');
    style.textContent = STYLE_TEXT;
    shadow.appendChild(style);

    panel = document.createElement('div');
    panel.className = 'panel';
    panel.setAttribute('data-sm-panel', '');
    panel.setAttribute('data-state', collapsed ? 'collapsed' : 'expanded');
    panel.innerHTML =
      '<div class="head">' +
        '<span class="glyph" aria-hidden="true"><svg viewBox="0 0 16 16" width="14" height="14"><rect x="2" y="2.5" width="12" height="2.2" rx="1.1" fill="currentColor"/><rect x="2" y="6.9" width="8" height="2.2" rx="1.1" fill="currentColor"/><rect x="2" y="11.3" width="10.5" height="2.2" rx="1.1" fill="currentColor"/></svg></span>' +
        '<span class="title"></span><span class="count" data-sm-count></span>' +
        '<button type="button" class="toggle" data-sm-toggle aria-label="" title=""></button>' +
      '</div>' +
      '<span class="mini" data-sm-mini></span>' +
      '<div class="mapwrap"><div class="map" data-sm-map-scroll><div class="track" data-sm-track><div class="thumb" data-sm-thumb></div></div></div><div class="empty" data-sm-empty></div></div>' +
      '<div class="hint" data-sm-hint></div>' +
      '<div class="tooltip" data-sm-tooltip data-visible="false" role="tooltip"></div>';
    shadow.appendChild(panel);

    titleEl = panel.querySelector('.title');
    countEl = panel.querySelector('[data-sm-count]');
    toggleBtn = panel.querySelector('[data-sm-toggle]');
    miniEl = panel.querySelector('[data-sm-mini]');
    hintEl = panel.querySelector('[data-sm-hint]');
    mapScroll = panel.querySelector('[data-sm-map-scroll]');
    track = panel.querySelector('[data-sm-track]');
    thumbEl = panel.querySelector('[data-sm-thumb]');
    tooltipEl = panel.querySelector('[data-sm-tooltip]');
    emptyEl = panel.querySelector('[data-sm-empty]');

    titleEl.textContent = strings.title;
    hintEl.textContent = strings.tipHint;
    panel.setAttribute('role', 'navigation');
    panel.setAttribute('aria-label', strings.navLabel);
    syncToggleUi();

    toggleBtn.innerHTML = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M3 4h10M3 8h7M3 12h10" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
    toggleBtn.addEventListener('click', function (ev) { ev.stopPropagation(); setCollapsed(!collapsed, true); });

    track.addEventListener('click', onTrackClick);
    track.addEventListener('mouseover', onTrackOver);
    track.addEventListener('mouseout', onTrackOut);
    track.addEventListener('focusin', onTrackFocusIn);
    track.addEventListener('focusout', onTrackFocusOut);
    mapScroll.addEventListener('scroll', function () {
      if (tooltipEl.getAttribute('data-visible') === 'true') {
        var t = hoverTurn !== null ? hoverTurn : focusTurn;
        if (t !== null && scopeEls[t]) positionTooltip(scopeEls[t]);
      }
    }, { passive: true });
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
    collapsed = Boolean(next);
    if (persist) { try { window.localStorage.setItem(COLLAPSE_KEY, collapsed ? '1' : '0'); } catch (e) {} }
    syncToggleUi();
    if (host) {
      if (collapsed) hideTooltip();
      scheduleMeasure(0);
    }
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
  function onTrackClick(ev) {
    if (disposed) return;
    var btn = ev.target && ev.target.closest ? ev.target.closest('[data-sm-edge]') : null;
    if (!btn) return;
    var scopeEl = scopeFromEvent(btn);
    var turn = turnOf(scopeEl);
    if (turn === null) return;
    jumpToEdge(turn, btn.getAttribute('data-sm-edge'));
  }
  function onTrackOver(ev) {
    var scopeEl = scopeFromEvent(ev.target);
    if (!scopeEl) return;
    var turn = turnOf(scopeEl);
    if (turn === null || hoverTurn === turn) return;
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
    focusTurn = turn;
    showTooltip(turn, scopeEl);
  }
  function onTrackFocusOut(ev) {
    var scopeEl = scopeFromEvent(ev.target);
    if (!scopeEl) return;
    var to = ev.relatedTarget;
    if (to && scopeEl.contains(to)) return;
    focusTurn = null;
    if (hoverTurn !== null && scopeEls[hoverTurn]) showTooltip(hoverTurn, scopeEls[hoverTurn]);
    else hideTooltip();
  }

  function showTooltip(turn, scopeEl) {
    if (!tooltipEl || collapsed) return;
    var prompt = promptByTurn[turn] || '';
    var response = responseByTurn[turn] || '';
    tooltipEl.style.left = '8px';
    tooltipEl.style.top = '8px';
    tooltipEl.innerHTML =
      '<div class="tip-head">' + esc(strings.turnLabel(turn)) + '</div>' +
      '<div class="tip-row"><span class="tip-k">' + esc(strings.promptLabel) + '</span><span class="tip-v">' + esc(prompt || strings.emptyPreview) + '</span></div>' +
      '<div class="tip-row"><span class="tip-k">' + esc(strings.responseLabel) + '</span><span class="tip-v">' + esc(response || strings.emptyPreview) + '</span></div>' +
      '<div class="tip-hint">' + esc(strings.tipHint) + '</div>';
    tooltipEl.setAttribute('data-visible', 'true');
    positionTooltip(scopeEl);
  }
  function positionTooltip(scopeEl) {
    if (!scopeEl || !tooltipEl) return;
    var sr = scopeEl.getBoundingClientRect();
    var vw = window.innerWidth;
    var vh = window.innerHeight;
    var tw = tooltipEl.offsetWidth || Math.min(260, vw - 16);
    var th = tooltipEl.offsetHeight || 140;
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
  function hideTooltip() { if (tooltipEl) tooltipEl.setAttribute('data-visible', 'false'); }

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
    var top = cr.top + 10;
    var bottom = cr.bottom - 10;
    var comp = conv.querySelector('[data-composer-seat]');
    if (comp) {
      var pr = comp.getBoundingClientRect();
      if (pr.height > 0 && pr.top > cr.top + 100) bottom = Math.min(bottom, pr.top - 6);
    }
    var maxHeight = Math.max(140, window.innerHeight - Math.max(4, top) - 6);
    var height = Math.max(140, bottom - top);
    if (height > maxHeight) height = maxHeight;
    var w = collapsed ? 40 : 200;
    var left;
    var colRect = column ? column.getBoundingClientRect() : null;
    if (colRect && colRect.width > 0) {
      var gutter = cr.right - colRect.right;
      if (gutter >= w + 12) left = colRect.right + 6;
      else left = cr.right - w - 8;
    } else {
      left = cr.right - w - 8;
    }
    left = Math.max(cr.left + 6, Math.min(left, cr.right - w - 6));
    left = Math.max(4, Math.min(left, window.innerWidth - w - 4));
    var finalTop = Math.max(4, Math.min(top, window.innerHeight - 140));
    host.style.left = Math.round(left) + 'px';
    host.style.top = Math.round(finalTop) + 'px';
    host.style.width = w + 'px';
    host.style.height = Math.max(40, Math.min(height, window.innerHeight - finalTop - 4)) + 'px';
    host.style.display = 'block';
  }

  function updateCount(n) {
    if (countEl) countEl.textContent = strings.count(n);
  }
  function updateMini() {
    if (miniEl) miniEl.textContent = activeTurn === null ? '' : 'T' + activeTurn;
  }

  function measureAndRender() {
    if (disposed) return;
    var conv = findConversation(convEl);
    if (!conv) {
      if (convEl) detachConversation();
      clearNativeRail();
      scopes = []; layout = null; activeTurn = null; hoverTurn = null; focusTurn = null; pinnedTurn = null; pinSettled = false; pinTarget = null;
      promptByTurn = Object.create(null); responseByTurn = Object.create(null); scopeEls = Object.create(null);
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
      scopes = []; layout = null; activeTurn = null; hoverTurn = null; focusTurn = null; pinnedTurn = null; pinSettled = false; pinTarget = null;
      promptByTurn = Object.create(null); responseByTurn = Object.create(null); scopeEls = Object.create(null);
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
    var nextPrompt = Object.create(null), nextResponse = Object.create(null);
    scopes = [];
    for (var g = 0; g < grouped.length; g++) {
      var s = grouped[g];
      scopes.push({ turn: s.turn, start: s.start, end: s.end });
      var groupEls = byTurnEls[s.turn] || [];
      var promptEl = null, respEl = null;
      for (var j = 0; j < groupEls.length; j++) {
        var ge = groupEls[j];
        if (ge.querySelector && ge.querySelector('[data-chat-turn]')) continue; /* group row, not a leaf seat */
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
    }
    promptByTurn = nextPrompt;
    responseByTurn = nextResponse;
    if (pinnedTurn !== null) {
      var pinExists = false;
      for (var ps = 0; ps < scopes.length; ps++) { if (scopes[ps].turn === pinnedTurn) { pinExists = true; break; } }
      if (!pinExists) pinnedTurn = null;
    }

    var partialHistory = false;
    try { partialHistory = !!conv.querySelector('[data-chat-history]'); } catch (eHist) { partialHistory = false; }
    panel.setAttribute('data-partial', partialHistory ? 'true' : 'false');
    if (hintEl) hintEl.textContent = partialHistory ? strings.partialHint : strings.tipHint;
    updateNativeRail(conv, scopes.length > 0 && !partialHistory);
    updateCount(scopes.length);

    var mapH = 0;
    if (!collapsed) { try { mapH = mapScroll.clientHeight; } catch (e3) { mapH = 0; } }
    if (!mapH || mapH < 60) mapH = Math.max(120, Math.min(380, host ? host.clientHeight - 64 : 320));
    var totalHeight = Math.max(1, scroller.scrollHeight || 0);
    var nextLayout = layoutScopes(scopes, totalHeight, mapH, { minHeight: MIN_HEIGHT, gap: GAP });
    layout = nextLayout;
    renderTrack();
    updateScrollUi();
    if (layout.overflow && activeTurn !== null) ensureActiveVisible();
  }

  function renderTrack() {
    if (!track) return;
    scopeEls = Object.create(null);
    var old = track.querySelectorAll('[data-sm-scope]');
    for (var i = 0; i < old.length; i++) { if (old[i].parentNode) old[i].parentNode.removeChild(old[i]); }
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

    for (var b = 0; b < layout.blocks.length; b++) {
      var block = layout.blocks[b];
      var scopeEl = document.createElement('div');
      scopeEl.className = 'scope tone-' + (b % 5);
      scopeEl.setAttribute('data-sm-scope', '');
      scopeEl.setAttribute('data-turn', String(block.turn));
      scopeEl.setAttribute('data-active', block.turn === activeTurn ? 'true' : 'false');
      scopeEl.style.top = Math.round(block.top) + 'px';
      scopeEl.style.height = Math.max(1, Math.round(block.height)) + 'px';
      var size = block.height >= 72 ? 'tall' : block.height >= 44 ? 'mid' : 'tiny';
      scopeEl.setAttribute('data-size', size);
      if (flashTurn === block.turn) scopeEl.setAttribute('data-flash', 'true');

      var startBtn = document.createElement('button');
      startBtn.type = 'button';
      startBtn.className = 'edge start';
      startBtn.setAttribute('data-sm-edge', 'start');
      startBtn.setAttribute('aria-label', strings.jumpStart(block.turn));
      startBtn.setAttribute('title', strings.jumpStart(block.turn));
      startBtn.innerHTML = '<span class="turn-tag">T' + block.turn + '</span><span class="edge-word">' + esc(strings.startLabel) + '</span>';
      var endBtn = document.createElement('button');
      endBtn.type = 'button';
      endBtn.className = 'edge end';
      endBtn.setAttribute('data-sm-edge', 'end');
      endBtn.setAttribute('aria-label', strings.jumpEnd(block.turn));
      endBtn.setAttribute('title', strings.jumpEnd(block.turn));
      endBtn.innerHTML = '<span class="edge-word">' + esc(strings.endLabel) + '</span>';

      var body = document.createElement('div');
      body.className = 'body';
      var promptText = promptByTurn[block.turn] || '';
      var responseText = responseByTurn[block.turn] || '';
      body.innerHTML = '<div class="prev prompt">' + esc(promptText || strings.noPrompt) + '</div>' +
        (responseText ? '<div class="prev response">' + esc(responseText) + '</div>' : '');
      scopeEl.appendChild(startBtn);
      scopeEl.appendChild(endBtn);
      scopeEl.appendChild(body);
      track.appendChild(scopeEl);
      scopeEls[block.turn] = scopeEl;
    }
  }

  function refresh() {
    if (disposed) return;
    measureAndRender();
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
        if (Object.prototype.hasOwnProperty.call(scopeEls, t)) {
          scopeEls[t].setAttribute('data-active', Number(t) === activeTurn ? 'true' : 'false');
        }
      }
      updateMini();
    }
    if (scopes.length > 0 && layout.trackHeight > 0) {
      var th = computeThumb(scopes, top, vh, layout);
      thumbEl.style.display = 'block';
      thumbEl.style.top = Math.round(th.top) + 'px';
      thumbEl.style.height = Math.max(16, Math.round(th.height)) + 'px';
    } else {
      thumbEl.style.display = 'none';
    }
    if (layout.overflow && activeTurn !== null) ensureActiveVisible();
  }

  function ensureActiveVisible() {
    if (!mapScroll || activeTurn === null) return;
    var el = scopeEls[activeTurn];
    if (!el) return;
    var top = parseFloat(el.style.top) || 0;
    var h = parseFloat(el.style.height) || 0;
    var viewH = mapScroll.clientHeight || 0;
    if (viewH <= 0) return;
    var viewTop = mapScroll.scrollTop || 0;
    if (top < viewTop + 2 || top + h > viewTop + viewH - 2) {
      mapScroll.scrollTop = Math.max(0, top + h / 2 - viewH / 2);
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
      if (!Object.prototype.hasOwnProperty.call(scopeEls, t)) continue;
      if (Number(t) === turn) scopeEls[t].setAttribute('data-flash', 'true');
      else scopeEls[t].removeAttribute('data-flash');
    }
    if (timerFlash) clearTimeout(timerFlash);
    timerFlash = setTimeout(function () {
      timerFlash = 0;
      flashTurn = null;
      for (var k in scopeEls) {
        if (Object.prototype.hasOwnProperty.call(scopeEls, k)) scopeEls[k].removeAttribute('data-flash');
      }
    }, 700);
  }

  function jumpToEdge(turn, edge) {
    if (disposed || !scrollerEl || (edge !== 'start' && edge !== 'end')) return;
    var edges = computeEdgesForTurn(turn);
    if (!edges) return;
    var maxScroll = Math.max(0, scrollerEl.scrollHeight - scrollerEl.clientHeight);
    var target = computeScrollTarget(edges, edge, scrollerEl.clientHeight, maxScroll);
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
    setTimeout(function () { if (!disposed) scheduleScroll(); }, 60);
  }

  function onWindowResize() {
    if (disposed || rafResize) return;
    rafResize = requestAnimationFrame(function () {
      rafResize = 0;
      if (!disposed) { if (convEl) syncGeometry(convEl, columnEl); scheduleMeasure(0); }
    });
  }

  function onKeyDown(ev) {
    if (disposed || !ev) return;
    if (ev.isComposing || ev.keyCode === 229 || ev.repeat) return;
    var navKey = ev.key ? String(ev.key) : '';
    if (!ev.altKey && !ev.ctrlKey && !ev.metaKey && /^(PageUp|PageDown|ArrowUp|ArrowDown|Home|End| )$/.test(navKey) && !isEditableEvent(ev)) {
      clearPin();
      return;
    }
    if (!ev.altKey || ev.ctrlKey || ev.metaKey) return;
    var key = ev.key ? String(ev.key).toLowerCase() : '';
    if (key !== 'm' && ev.code !== 'KeyM') return;
    if (isEditableEvent(ev)) return;
    if (!host || host.style.display === 'none' || !scopes.length) return;
    ev.preventDefault();
    setCollapsed(!collapsed, true);
  }

  function mount() {
    if (disposed) return;
    ensureGlobalStyle();
    buildDom();
    window.addEventListener('resize', onWindowResize, { passive: true });
    document.addEventListener('keydown', onKeyDown, true);
    if (typeof MutationObserver === 'function') {
      bodyObs = new MutationObserver(function () {
        if (disposed) return;
        var missingMark = false;
        try { missingMark = !!(convEl && convEl.isConnected && convEl.querySelector('nav button[data-index]') && !convEl.querySelector('nav[' + NATIVE_ATTR + '="1"]')); } catch (eRail) {}
        if (missingMark) { scheduleMeasure(80); return; }
        if (!convEl || !convEl.isConnected || (columnEl && !columnEl.isConnected) || convEl.getAttribute('data-conversation-session') !== activeSessionKey) scheduleAdopt();
      });
      try { bodyObs.observe(document.body, { childList: true, subtree: true }); } catch (e) {}
    }
    refresh();
    scheduleMeasure(0);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    window.removeEventListener('resize', onWindowResize);
    document.removeEventListener('keydown', onKeyDown, true);
    detachAll();
    clearNativeRail();
    if (rafScroll) { try { cancelAnimationFrame(rafScroll); } catch (e) {} rafScroll = 0; }
    if (rafMeasure) { try { cancelAnimationFrame(rafMeasure); } catch (e2) {} rafMeasure = 0; }
    if (rafResize) { try { cancelAnimationFrame(rafResize); } catch (e3) {} rafResize = 0; }
    if (timerMeasure) { clearTimeout(timerMeasure); timerMeasure = 0; }
    if (timerAdopt) { clearTimeout(timerAdopt); timerAdopt = 0; }
    if (timerFlash) { clearTimeout(timerFlash); timerFlash = 0; }
    if (timerPin) { clearTimeout(timerPin); timerPin = 0; }
    if (host && host.parentNode) {
      try { host.parentNode.removeChild(host); } catch (e4) {}
    }
    if (globalStyle && globalStyleOwned && globalStyle.parentNode) {
      try { globalStyle.parentNode.removeChild(globalStyle); } catch (e5) {}
    }
    globalStyle = null; globalStyleOwned = false;
    host = shadow = panel = titleEl = countEl = toggleBtn = mapScroll = track = thumbEl = tooltipEl = emptyEl = miniEl = hintEl = null;
    scopeEls = {}; scopes = []; layout = null; activeTurn = null; hoverTurn = null; focusTurn = null; pinnedTurn = null; pinTarget = null; pinSettled = false; activeSessionKey = null;
    if (window[GUARD] && window[GUARD].dispose === dispose) {
      try { delete window[GUARD]; } catch (e6) { window[GUARD] = undefined; }
    }
  }

  return { mount: mount, dispose: dispose, refresh: refresh };
}

INTERNALS = { version: VERSION, groupTurnRects: groupTurnRects, layoutScopes: layoutScopes, computeScrollTarget: computeScrollTarget, computeActiveTurn: computeActiveTurn, computeThumb: computeThumb, buildPreview: buildPreview };
var __controller = null;

function apply(ctx) {
  if (window[GUARD] && typeof window[GUARD].dispose === 'function') {
    try { window[GUARD].dispose(); } catch (eGuard) {}
  }
  if (!document || !document.body) return function () {};
  var controller = createController();
  __controller = controller;
  var guard = {
    version: VERSION,
    mounted: true,
    apply: apply,
    dispose: controller.dispose,
    refresh: controller.refresh,
    __internals: INTERNALS
  };
  window[GUARD] = guard;
  try { controller.mount(); } catch (err) {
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
        exports.inject = [];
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
