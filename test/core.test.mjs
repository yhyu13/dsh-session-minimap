import test from 'node:test';
import assert from 'node:assert/strict';
import {
  groupTurnRects,
  layoutScopes,
  computeScrollTarget,
  computeActiveTurn,
  computeThumb,
  buildPreview,
  cleanClockText,
  parseClockMinutes,
  formatClockDuration,
  nextDockMode,
  normalizeDockState,
  snapDockMode,
  clampPanelPosition,
} from '../src/core.js';

/**
 * Assert approximate numeric equality within a small epsilon.
 * @param {number} actual
 * @param {number} expected
 * @param {number} [eps]
 */
function close(actual, expected, eps = 1e-9) {
  assert.equal(typeof actual, 'number', 'expected a number');
  assert.ok(Number.isFinite(actual), `expected finite number, got ${actual}`);
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `expected ${expected}, got ${actual} (diff ${Math.abs(actual - expected)})`,
  );
}

/* ------------------------------------------------------------------ */
/* groupTurnRects                                                      */
/* ------------------------------------------------------------------ */

test('groupTurnRects: merges unsorted and overlapping rects per turn', () => {
  const rects = [
    { turn: 3, top: 400, bottom: 520 },
    { turn: 1, top: 10, bottom: 60 },
    { turn: 2, top: 150, bottom: 260 },
    { turn: 1, top: 20, bottom: 90 }, // overlaps/extends turn 1
    { turn: 2, top: 100, bottom: 180 }, // overlaps and extends upward
    { turn: 3, top: 430, bottom: 470 }, // nested inside turn 3
  ];
  const out = groupTurnRects(rects);
  assert.deepEqual(out, [
    { turn: 1, start: 10, end: 90, height: 80 },
    { turn: 2, start: 100, end: 260, height: 160 },
    { turn: 3, start: 400, end: 520, height: 120 },
  ]);
});

test('groupTurnRects: ignores malformed, non-finite and zero-height rects', () => {
  const rects = [
    null,
    undefined,
    42,
    'nope',
    { turn: 1 }, // missing top/bottom
    { turn: 2, top: 10, bottom: 20 }, // valid
    { turn: 3, top: Number.NaN, bottom: 20 },
    { turn: 4, top: 10, bottom: Number.POSITIVE_INFINITY },
    { turn: '5', top: 10, bottom: 20 },
    { turn: 6, top: '10', bottom: 20 },
    { turn: 7, top: 50, bottom: 40 }, // inverted
    { turn: 8, top: 50, bottom: 50 }, // zero height
    { turn: -1, top: 10, bottom: 20 },
    { turn: 9, top: 10, bottom: 20 }, // valid
  ];
  assert.deepEqual(groupTurnRects(rects), [
    { turn: 2, start: 10, end: 20, height: 10 },
    { turn: 9, start: 10, end: 20, height: 10 },
  ]);
});

test('groupTurnRects: handles non-array/empty input and is deterministic without mutating input', () => {
  assert.deepEqual(groupTurnRects([]), []);
  assert.deepEqual(groupTurnRects(null), []);
  assert.deepEqual(groupTurnRects(undefined), []);
  assert.deepEqual(groupTurnRects({ turn: 1, top: 0, bottom: 10 }), []);

  const rects = [
    Object.freeze({ turn: 2, top: 50, bottom: 120 }),
    Object.freeze({ turn: 1, top: 0, bottom: 40 }),
  ];
  const frozen = Object.freeze(rects);
  const a = groupTurnRects(frozen);
  const b = groupTurnRects(frozen);
  assert.deepEqual(a, b);
  assert.deepEqual(a, [
    { turn: 1, start: 0, end: 40, height: 40 },
    { turn: 2, start: 50, end: 120, height: 70 },
  ]);
  assert.equal(frozen.length, 2);
  assert.equal(frozen[0].top, 50);
});

/* ------------------------------------------------------------------ */
/* layoutScopes                                                        */
/* ------------------------------------------------------------------ */

test('layoutScopes: n=0 yields empty track sized to available height', () => {
  const layout = layoutScopes([], 1000, 240);
  assert.equal(layout.trackHeight, 240);
  assert.equal(layout.overflow, false);
  assert.deepEqual(layout.blocks, []);
  close(layout.contentToTrackY(0), 0);
  close(layout.contentToTrackY(500), 120);
  close(layout.contentToTrackY(1000), 240);
  close(layout.contentToTrackY(2000), 240);
  close(layout.contentToTrackY(-50), 0);
  close(layout.contentToTrackY(Number.NaN), 0);
});

test('layoutScopes: proportional layout with spare space, gap and proportional-to-raw extra', () => {
  // totalHeight 1000, scopes cover only 300 of it -> spare space is distributed
  // proportionally to rawH (1:2 ratio).
  const scopes = [
    { turn: 1, start: 0, end: 100 },
    { turn: 2, start: 100, end: 300 },
  ];
  const layout = layoutScopes(scopes, 1000, 400, { minHeight: 34, gap: 4 });
  assert.equal(layout.overflow, false);
  assert.equal(layout.trackHeight, 400);
  assert.equal(layout.blocks.length, 2);

  // blockBudget = 400 - 4 = 396; raw = [39.6, 79.2]; desired same; extra 277.2
  // split 1:2 -> heights 132 and 264.
  const [b1, b2] = layout.blocks;
  assert.deepEqual(
    { turn: b1.turn, start: b1.start, end: b1.end },
    { turn: 1, start: 0, end: 100 },
  );
  close(b1.height, 132);
  close(b1.top, 0);
  close(b1.startY, 0);
  close(b1.endY, 132);
  close(b2.height, 264);
  close(b2.top, 136); // 132 + 4 gap
  close(b2.startY, 136);
  close(b2.endY, 400);
  close(b1.height + b2.height + 4, 400);
  // Ratio of heights remains the ratio of raw heights.
  close(b2.height / b1.height, 2);
});

test('layoutScopes: minHeight bump then spare space distributed proportionally to rawH', () => {
  // totalHeight 1000, scope lengths 20 and 100, available 300, gap 4.
  // blockBudget 296, raw [5.92, 29.6], desired [34, 34], extra 228.
  // extra split by raw [5.92, 29.6] -> +38 and +190 -> heights 72 and 224.
  const scopes = [
    { turn: 1, start: 0, end: 20 },
    { turn: 2, start: 20, end: 120 },
  ];
  const layout = layoutScopes(scopes, 1000, 300, { minHeight: 34, gap: 4 });
  assert.equal(layout.overflow, false);
  assert.equal(layout.trackHeight, 300);
  const [b1, b2] = layout.blocks;
  close(b1.height, 72);
  close(b1.top, 0);
  close(b1.endY, 72);
  close(b2.height, 224);
  close(b2.top, 76);
  close(b2.endY, 300);
  close(layout.contentToTrackY(20), 72);
  close(layout.contentToTrackY(70), 76 + 0.5 * 224);
  close(layout.contentToTrackY(120), 300);
  close(layout.contentToTrackY(1000), 300);
});

test('layoutScopes: no spare space fits exactly with gaps honored', () => {
  const scopes = [
    { turn: 1, start: 0, end: 100 },
    { turn: 2, start: 100, end: 300 },
    { turn: 3, start: 300, end: 400 },
  ];
  const layout = layoutScopes(scopes, 400, 200);
  assert.equal(layout.overflow, false);
  assert.equal(layout.trackHeight, 200);
  assert.deepEqual(
    layout.blocks.map((b) => ({ turn: b.turn, top: b.top, height: b.height })),
    [
      { turn: 1, top: 0, height: 48 },
      { turn: 2, top: 52, height: 96 },
      { turn: 3, top: 152, height: 48 },
    ],
  );
  close(layout.contentToTrackY(50), 24);
  close(layout.contentToTrackY(100), 48);
  close(layout.contentToTrackY(150), 76);
  close(layout.contentToTrackY(200), 100);
  close(layout.contentToTrackY(300), 148);
  close(layout.contentToTrackY(400), 200);
});

test('layoutScopes: overflow when minHeight makes total desired height exceed budget', () => {
  const scopes = [
    { turn: 1, start: 0, end: 5 },
    { turn: 2, start: 10, end: 15 },
    { turn: 3, start: 20, end: 25 },
    { turn: 4, start: 30, end: 35 },
    { turn: 5, start: 40, end: 45 },
  ];
  // available 100, gap 4*4=16 -> blockBudget 84. raw each = 5/50*84 = 8.4
  // desired each 34 -> sum 170 > 84 -> overflow; trackHeight 170 + 16 = 186.
  const layout = layoutScopes(scopes, 50, 100, { minHeight: 34, gap: 4 });
  assert.equal(layout.overflow, true);
  assert.equal(layout.trackHeight, 186);
  assert.ok(layout.trackHeight > 100);
  assert.deepEqual(
    layout.blocks.map((b) => ({ turn: b.turn, top: b.top, height: b.height })),
    [
      { turn: 1, top: 0, height: 34 },
      { turn: 2, top: 38, height: 34 },
      { turn: 3, top: 76, height: 34 },
      { turn: 4, top: 114, height: 34 },
      { turn: 5, top: 152, height: 34 },
    ],
  );
  close(layout.blocks[4].endY, 186);
  close(layout.contentToTrackY(5), 34);
  close(layout.contentToTrackY(7.5), 36); // midpoint of content gap maps to track gap
  close(layout.contentToTrackY(10), 38);
  close(layout.contentToTrackY(50), 186);
});

test('layoutScopes: contentToTrackY maps linearly across gaps and clamps before/after and output', () => {
  const scopes = [
    { turn: 1, start: 100, end: 200 },
    { turn: 2, start: 300, end: 500 },
  ];
  const layout = layoutScopes(scopes, 600, 200, { minHeight: 20, gap: 10 });
  assert.equal(layout.overflow, false);
  assert.equal(layout.trackHeight, 200);
  const [b1, b2] = layout.blocks;
  // blockBudget 190; raw [31.666.., 63.333..]; extra 95 split by raw -> doubles.
  close(b1.height, 190 / 3);
  close(b2.height, 380 / 3);
  close(b1.top, 0);
  close(b2.top, 190 / 3 + 10);
  close(b2.endY, 200);

  // before first scope clamps to top
  close(layout.contentToTrackY(-20), 0);
  close(layout.contentToTrackY(0), 0);
  close(layout.contentToTrackY(50), 0);
  close(layout.contentToTrackY(100), 0);
  // inside blocks is linear
  close(layout.contentToTrackY(150), 190 / 6);
  close(layout.contentToTrackY(200), 190 / 3);
  // gap [200,300] maps linearly across [b1.endY, b2.top] = 10 track px
  close(layout.contentToTrackY(250), 190 / 3 + 5);
  close(layout.contentToTrackY(300), 190 / 3 + 10);
  close(layout.contentToTrackY(250) - layout.contentToTrackY(200), 5);
  close(layout.contentToTrackY(300) - layout.contentToTrackY(250), 5);
  // inside second block
  close(layout.contentToTrackY(400), 190 / 3 + 10 + 190 / 3);
  close(layout.contentToTrackY(500), 200);
  // after last scope and beyond totalHeight clamp to track bottom
  close(layout.contentToTrackY(550), 200);
  close(layout.contentToTrackY(600), 200);
  close(layout.contentToTrackY(9999), 200);
  // non-finite maps to 0
  close(layout.contentToTrackY(Number.NaN), 0);
  close(layout.contentToTrackY(undefined), 0);

  // Monotonic non-decreasing across the whole content range.
  let prev = -Infinity;
  for (let pos = -50; pos <= 650; pos += 5) {
    const y = layout.contentToTrackY(pos);
    assert.ok(Number.isFinite(y), `finite at ${pos}`);
    assert.ok(y >= 0 && y <= layout.trackHeight, `in range at ${pos}: ${y}`);
    assert.ok(y >= prev, `monotonic at ${pos}: ${y} < ${prev}`);
    prev = y;
  }
});

test('layoutScopes: ignores invalid scopes and non-finite options; single scope fills budget', () => {
  const scopes = [
    null,
    { turn: 'bad', start: 0, end: 50 },
    { turn: 2, start: Number.NaN, end: 50 },
    { turn: 3, start: 10, end: 5 }, // inverted
    { turn: 1, start: 0, end: 50 },
  ];
  const layout = layoutScopes(scopes, 100, 200, { minHeight: 34, gap: 4 });
  assert.equal(layout.blocks.length, 1);
  assert.equal(layout.blocks[0].turn, 1);
  assert.equal(layout.overflow, false);
  assert.equal(layout.trackHeight, 200);
  close(layout.blocks[0].height, 200);
  close(layout.blocks[0].endY, 200);

  // Non-finite availableHeight clamps to 0 -> minHeight forces overflow.
  const zero = layoutScopes([{ turn: 1, start: 0, end: 50 }], 50, Number.NaN);
  assert.equal(zero.overflow, true);
  assert.equal(zero.trackHeight, 34);
  assert.equal(zero.blocks[0].height, 34);

  // Negative minHeight/gap clamp to 0.
  const clamped = layoutScopes(
    [{ turn: 1, start: 0, end: 100 }],
    100,
    100,
    { minHeight: -5, gap: -2 },
  );
  assert.equal(clamped.overflow, false);
  assert.equal(clamped.trackHeight, 100);
  close(clamped.blocks[0].height, 100);

  // Non-array scopes behaves like empty input.
  const none = layoutScopes(null, 100, 50);
  assert.equal(none.trackHeight, 50);
  assert.equal(none.overflow, false);
  assert.deepEqual(none.blocks, []);
});

test('layoutScopes: deterministic output and does not mutate inputs', () => {
  const scopes = Object.freeze([
    Object.freeze({ turn: 2, start: 300, end: 500 }),
    Object.freeze({ turn: 1, start: 0, end: 200 }),
  ]);
  const a = layoutScopes(scopes, 600, 180, Object.freeze({ minHeight: 30, gap: 6 }));
  const b = layoutScopes(scopes, 600, 180, Object.freeze({ minHeight: 30, gap: 6 }));
  assert.deepEqual(
    { trackHeight: a.trackHeight, overflow: a.overflow, blocks: a.blocks },
    { trackHeight: b.trackHeight, overflow: b.overflow, blocks: b.blocks },
  );
  assert.deepEqual(
    a.blocks.map((x) => x.turn),
    [1, 2], // sorted by content start
  );
  for (const pos of [0, 100, 200, 250, 300, 400, 500, 600]) {
    close(a.contentToTrackY(pos), b.contentToTrackY(pos));
  }
});

/* ------------------------------------------------------------------ */
/* computeScrollTarget                                                 */
/* ------------------------------------------------------------------ */

test('computeScrollTarget: start edge uses 28px margin and clamps to [0, maxScroll]', () => {
  const scope = { start: 100, end: 300 };
  assert.equal(computeScrollTarget(scope, 'start', 200, 500), 72);
  // clamped low
  assert.equal(computeScrollTarget({ start: 10, end: 50 }, 'start', 200, 500), 0);
  // clamped high
  assert.equal(computeScrollTarget({ start: 2000, end: 2200 }, 'start', 200, 500), 500);
  // exact boundary
  assert.equal(computeScrollTarget({ start: 528, end: 600 }, 'start', 200, 500), 500);
});

test('computeScrollTarget: end edge uses 80px margin and viewportHeight, clamped', () => {
  const scope = { start: 100, end: 300 };
  assert.equal(computeScrollTarget(scope, 'end', 200, 500), 180);
  // clamped high
  assert.equal(computeScrollTarget({ start: 900, end: 2000 }, 'end', 200, 500), 500);
  // clamped low
  assert.equal(computeScrollTarget({ start: 0, end: 50 }, 'end', 200, 500), 0);
  // negative viewport height treated as 0
  assert.equal(computeScrollTarget(scope, 'end', -50, 500), 380);
  // non-finite maxScroll clamps to 0
  assert.equal(computeScrollTarget(scope, 'start', 200, Number.NaN), 0);
  assert.equal(computeScrollTarget(scope, 'end', 200, Number.POSITIVE_INFINITY), 0);
});

test('computeScrollTarget: custom margins and invalid inputs', () => {
  const scope = { start: 100, end: 300 };
  assert.equal(
    computeScrollTarget(scope, 'start', 200, 500, { startMargin: 0, endMargin: 0 }),
    100,
  );
  assert.equal(
    computeScrollTarget(scope, 'end', 200, 500, { startMargin: 0, endMargin: 0 }),
    100,
  );
  assert.equal(computeScrollTarget(scope, 'start', 200, 500, { startMargin: 10 }), 90);
  // non-finite margin falls back to default 28/80
  assert.equal(computeScrollTarget(scope, 'start', 200, 500, { startMargin: Number.NaN }), 72);
  assert.equal(computeScrollTarget(scope, 'end', 200, 500, { endMargin: Number.NaN }), 180);
  // invalid inputs
  assert.equal(computeScrollTarget(null, 'start', 200, 500), 0);
  assert.equal(computeScrollTarget({ start: Number.NaN, end: 10 }, 'start', 200, 500), 0);
  assert.equal(computeScrollTarget(scope, 'middle', 200, 500), 0);
});

/* ------------------------------------------------------------------ */
/* computeActiveTurn                                                   */
/* ------------------------------------------------------------------ */

test('computeActiveTurn: picks the largest overlap', () => {
  const scopes = [
    { turn: 1, start: 0, end: 100 },
    { turn: 2, start: 100, end: 300 },
    { turn: 3, start: 300, end: 400 },
  ];
  assert.equal(computeActiveTurn(scopes, 80, 100), 2); // overlaps 20 vs 80
  assert.equal(computeActiveTurn(scopes, 150, 100), 2); // fully inside turn 2
  assert.equal(computeActiveTurn(scopes, 310, 40), 3);
  assert.equal(computeActiveTurn(scopes, 0, 30), 1);
});

test('computeActiveTurn: equal overlap tie goes to the larger turn', () => {
  const scopes = [
    { turn: 1, start: 0, end: 100 },
    { turn: 2, start: 100, end: 200 },
  ];
  // viewport [50,150] overlaps each scope by 50
  assert.equal(computeActiveTurn(scopes, 50, 100), 2);
  // same in reverse order
  assert.equal(computeActiveTurn([...scopes].reverse(), 50, 100), 2);
});

test('computeActiveTurn: gap/outside uses nearest midpoint, tie goes to larger turn', () => {
  const scopes = [
    { turn: 1, start: 0, end: 100 },
    { turn: 2, start: 300, end: 400 },
  ];
  // viewport [150,200], mid 175 -> distances 125 (turn 1 mid 50) vs 175 (turn 2 mid 350)
  assert.equal(computeActiveTurn(scopes, 150, 50), 1);
  // viewport [175,225], mid 200 -> equal distance 150 -> larger turn
  assert.equal(computeActiveTurn(scopes, 175, 50), 2);
  // outside above all -> nearest is turn 1
  assert.equal(computeActiveTurn(scopes, -100, 50), 1);
  // outside below all -> nearest is turn 2
  assert.equal(computeActiveTurn(scopes, 800, 100), 2);
  // zero-height viewport exactly between two touching scopes: no overlap, tie -> larger turn
  const touching = [
    { turn: 1, start: 0, end: 100 },
    { turn: 2, start: 100, end: 200 },
  ];
  assert.equal(computeActiveTurn(touching, 100, 0), 2);
});

test('computeActiveTurn: empty, invalid and non-finite inputs', () => {
  assert.equal(computeActiveTurn([], 0, 500), null);
  assert.equal(computeActiveTurn(null, 0, 500), null);
  assert.equal(computeActiveTurn([null, { turn: Number.NaN, start: 0, end: 10 }], 0, 500), null);
  const scopes = [
    null,
    { turn: 'x', start: 0, end: 10 },
    { turn: 1, start: 0, end: Number.NaN },
    { turn: 2, start: 10, end: 5 },
    { turn: 3, start: 200, end: 300 },
  ];
  // only turn 3 is valid; non-finite scrollTop treated as 0 and viewportHeight as 0
  assert.equal(computeActiveTurn(scopes, Number.NaN, Number.NaN), 3);
  // viewportHeight NaN clamps to 0; at 250 -> inside turn 3
  assert.equal(computeActiveTurn(scopes, 250, Number.NaN), 3);
});

/* ------------------------------------------------------------------ */
/* computeThumb                                                        */
/* ------------------------------------------------------------------ */

test('computeThumb: maps viewport through contentToTrackY', () => {
  const scopes = [
    { turn: 1, start: 0, end: 500 },
    { turn: 2, start: 500, end: 1000 },
  ];
  const layout = layoutScopes(scopes, 1000, 500, { minHeight: 34, gap: 4 });
  // layout: block1 0..248, gap 248..252, block2 252..500
  const thumb = computeThumb(scopes, 200, 100, layout);
  close(thumb.top, 99.2);
  close(thumb.height, 49.6);
  // full viewport -> full track
  const full = computeThumb(scopes, 0, 5000, layout);
  close(full.top, 0);
  close(full.height, 500);
  // viewport at bottom -> thumb pinned to bottom
  const bottom = computeThumb(scopes, 1000, 0, layout);
  close(bottom.top, 484); // clamped from 500 with min height 16
  close(bottom.height, 16);
});

test('computeThumb: enforces min height 16 and clamps top to trackHeight - height', () => {
  const scopes = [
    { turn: 1, start: 0, end: 500 },
    { turn: 2, start: 500, end: 1000 },
  ];
  const layout = layoutScopes(scopes, 1000, 500, { minHeight: 34, gap: 4 });
  // tiny viewport in the middle: raw height 8.96 < 16 -> 16
  const mid = computeThumb(scopes, 495, 10, layout);
  close(mid.height, 16);
  close(mid.top, 245.52);
  // tiny viewport at the very bottom: top clamps to 500 - 16 = 484
  const bottom = computeThumb(scopes, 999, 10, layout);
  close(bottom.height, 16);
  close(bottom.top, 484);
  assert.ok(bottom.top + bottom.height <= layout.trackHeight + 1e-9);
  // non-finite viewport height treated as 0
  const nan = computeThumb(scopes, 200, Number.NaN, layout);
  close(nan.height, 16);
  close(nan.top, 99.2);
});

test('computeThumb: invalid layout/track returns zeros', () => {
  assert.deepEqual(computeThumb([], 0, 100, null), { top: 0, height: 0 });
  assert.deepEqual(computeThumb([], 0, 100, undefined), { top: 0, height: 0 });
  assert.deepEqual(computeThumb([], 0, 100, { trackHeight: 100 }), { top: 0, height: 0 });
  assert.deepEqual(
    computeThumb([], 0, 100, { trackHeight: 0, contentToTrackY: () => 0 }),
    { top: 0, height: 0 },
  );
  assert.deepEqual(
    computeThumb([], 0, 100, { trackHeight: Number.NaN, contentToTrackY: () => 0 }),
    { top: 0, height: 0 },
  );
  // mapper returning non-finite values degrades to finite zeros/thumbs
  const bad = computeThumb([], 10, 20, { trackHeight: 100, contentToTrackY: () => Number.NaN });
  close(bad.top, 0);
  close(bad.height, 16);
});

/* ------------------------------------------------------------------ */
/* buildPreview                                                        */
/* ------------------------------------------------------------------ */

test('buildPreview: collapses whitespace runs and trims', () => {
  assert.equal(buildPreview('  Hello\n\tworld   again  ', 50), 'Hello world again');
  assert.equal(buildPreview('line1\r\nline2\n\n\nline3', 50), 'line1 line2 line3');
  assert.equal(buildPreview('   ', 10), '');
  assert.equal(buildPreview('', 10), '');
});

test('buildPreview: truncates with ellipsis within limit', () => {
  const p = buildPreview('abcdefghij', 5);
  assert.equal(p, 'abcd…');
  assert.equal(p.length, 5);
  assert.ok(p.endsWith('…'));
  // exact limit is not truncated
  assert.equal(buildPreview('hello', 5), 'hello');
  // trailing space before ellipsis is removed
  assert.equal(buildPreview('abc   def', 5), 'abc…');
  // limit 1 and limit 0
  assert.equal(buildPreview('abcdef', 1), '…');
  assert.equal(buildPreview('abcdef', 0), '');
  assert.equal(buildPreview('abcdef', -3), '');
  // fractional limit floors
  assert.equal(buildPreview('abcdefgh', 4.9), 'abc…');
});

test('buildPreview: default/non-finite limit and invalid text inputs', () => {
  const long = 'a'.repeat(121);
  const def = buildPreview(long);
  assert.equal(def.length, 120);
  assert.ok(def.endsWith('…'));
  assert.equal(buildPreview('a'.repeat(120)), 'a'.repeat(120));
  const nanLimit = buildPreview(long, Number.NaN);
  assert.equal(nanLimit.length, 120);
  // non-string text
  assert.equal(buildPreview(null, 10), '');
  assert.equal(buildPreview(undefined, 10), '');
  assert.equal(buildPreview(12345, 10), '');
  assert.equal(buildPreview({}, 10), '');
  // non-finite limit with explicit string stays deterministic
  assert.equal(buildPreview('hello world', Number.POSITIVE_INFINITY), 'hello world');
});

/* ------------------------------------------------------------------ */
/* cross-cutting determinism                                           */
/* ------------------------------------------------------------------ */

test('all helpers are deterministic across repeated calls', () => {
  const scopes = groupTurnRects([
    { turn: 2, top: 120, bottom: 300 },
    { turn: 1, top: 0, bottom: 100 },
    { turn: 1, top: 100, bottom: 120 },
  ]);
  const layoutA = layoutScopes(scopes, 300, 150, { minHeight: 34, gap: 4 });
  const layoutB = layoutScopes(scopes, 300, 150, { minHeight: 34, gap: 4 });
  assert.deepEqual(layoutA.blocks, layoutB.blocks);
  assert.equal(layoutA.trackHeight, layoutB.trackHeight);
  assert.equal(layoutA.overflow, layoutB.overflow);
  assert.deepEqual(
    computeScrollTarget(scopes[1], 'end', 120, 900),
    computeScrollTarget(scopes[1], 'end', 120, 900),
  );
  assert.equal(computeActiveTurn(scopes, 90, 80), computeActiveTurn(scopes, 90, 80));
  assert.deepEqual(
    computeThumb(scopes, 90, 80, layoutA),
    computeThumb(scopes, 90, 80, layoutB),
  );
  assert.equal(buildPreview('hello\nworld', 20), buildPreview('hello\nworld', 20));
});

test('non-integer turn numbers are ignored everywhere', () => {
  assert.deepEqual(groupTurnRects([
    { turn: 1, top: 0, bottom: 50 },
    { turn: 2.5, top: 60, bottom: 160 },
    { turn: -3, top: 170, bottom: 220 },
  ]), [{ turn: 1, start: 0, end: 50, height: 50 }]);
  assert.deepEqual(groupTurnRects([{ turn: 2.5, top: 0, bottom: 100 }]), []);
  const layout = layoutScopes([{ turn: 1, start: 0, end: 100 }, { turn: 2.5, start: 100, end: 300 }], 300, 150, { minHeight: 34, gap: 4 });
  assert.equal(layout.blocks.length, 1);
  assert.equal(layout.blocks[0].turn, 1);
  assert.equal(computeActiveTurn([{ turn: 1, start: 0, end: 100 }, { turn: 2.5, start: 100, end: 300 }], 150, 100), 1);
  assert.equal(computeActiveTurn([{ turn: 2.5, start: 0, end: 100 }], 0, 100), null);
});

test('cleanClockText extracts host clock text and never fabricates times', () => {
  assert.equal(cleanClockText('14:46'), '14:46');
  assert.equal(cleanClockText('  用量 10.8K tok 14:46  '), '14:46');
  assert.equal(cleanClockText('12/20 09:05'), '12/20 09:05');
  assert.equal(cleanClockText('12月20日 09:05'), '12月20日 09:05');
  assert.equal(cleanClockText('用量 10.8K tok'), '');
  assert.equal(cleanClockText('25:99'), '');
  assert.equal(cleanClockText(''), '');
  assert.equal(cleanClockText(null), '');
  assert.equal(cleanClockText(123), '');
  assert.equal(cleanClockText('a'.repeat(80) + ' 08:03'), '08:03');
});

test('parseClockMinutes only accepts pure HH:mm values', () => {
  assert.equal(parseClockMinutes('00:00'), 0);
  assert.equal(parseClockMinutes('09:12'), 552);
  assert.equal(parseClockMinutes('23:59'), 1439);
  assert.equal(parseClockMinutes('24:00'), null);
  assert.equal(parseClockMinutes('9:5'), null);
  assert.equal(parseClockMinutes('12/20 09:12'), null);
  assert.equal(parseClockMinutes(''), null);
  assert.equal(parseClockMinutes(undefined), null);
});

test('formatClockDuration formats parseable same-day deltas and refuses the rest', () => {
  assert.equal(formatClockDuration('09:12', '09:12', 'zh'), '不到 1 分钟');
  assert.equal(formatClockDuration('09:12', '09:12', 'en'), '<1 min');
  assert.equal(formatClockDuration('09:12', '09:13', 'zh'), '1 分钟');
  assert.equal(formatClockDuration('09:12', '09:13', 'en'), '1 min');
  assert.equal(formatClockDuration('09:12', '10:42', 'zh'), '1 小时 30 分钟');
  assert.equal(formatClockDuration('09:12', '10:42', 'en'), '1h 30m');
  assert.equal(formatClockDuration('10:00', '11:00', 'zh'), '1 小时');
  assert.equal(formatClockDuration('23:50', '00:10', 'zh'), '');
  assert.equal(formatClockDuration('12/20 09:12', '09:13', 'zh'), '');
  assert.equal(formatClockDuration('09:12', '', 'zh'), '');
  assert.equal(formatClockDuration('09:12', '09:12', 'zh'), formatClockDuration('09:12', '09:12', 'zh'));
});

test('dock mode cycles right -> left -> float -> right and defaults safely', () => {
  assert.equal(nextDockMode('right'), 'left');
  assert.equal(nextDockMode('left'), 'float');
  assert.equal(nextDockMode('float'), 'right');
  assert.equal(nextDockMode('bogus'), 'right');
  assert.deepEqual(normalizeDockState(null, 1200, 800), { mode: 'float', x: null, y: null });
  assert.deepEqual(normalizeDockState({ mode: 'left', x: 5, y: 6 }, 1200, 800), { mode: 'float', x: 5, y: 6 });
  assert.deepEqual(normalizeDockState({ mode: 'right', x: 5000, y: -9 }, 1200, 800), { mode: 'float', x: 1160, y: 0 });
  assert.deepEqual(normalizeDockState({ mode: 'float', x: -20, y: 9999 }, 1200, 800), { mode: 'float', x: 0, y: 760 });
  assert.deepEqual(normalizeDockState({ mode: 'float', x: 'bad', y: NaN }, 1200, 800), { mode: 'float', x: null, y: null });
  assert.deepEqual(normalizeDockState({ mode: 'bogus' }, 1200, 800), { mode: 'float', x: null, y: null });
});

test('snapDockMode snaps only near left/right viewport edges', () => {
  assert.equal(snapDockMode(0, 1200, 40), 'left');
  assert.equal(snapDockMode(40, 1200, 40), 'left');
  assert.equal(snapDockMode(41, 1200, 40), 'float');
  assert.equal(snapDockMode(600, 1200, 40), 'float');
  assert.equal(snapDockMode(1160, 1200, 40), 'right');
  assert.equal(snapDockMode(1200, 1200, 40), 'right');
  assert.equal(snapDockMode(NaN, 1200, 40), 'float');
  assert.equal(snapDockMode(0, 30, 40), 'left');
});

test('clampPanelPosition keeps the panel inside the viewport with padding', () => {
  assert.deepEqual(clampPanelPosition({ left: -10, top: 900, width: 244, height: 300 }, 1200, 800, 8), { left: 8, top: 492, width: 244, height: 300 });
  assert.deepEqual(clampPanelPosition({ left: 1190, top: 4, width: 244, height: 300 }, 1200, 800, 8), { left: 948, top: 8, width: 244, height: 300 });
  assert.deepEqual(clampPanelPosition({ left: 0, top: 0, width: 5000, height: 5000 }, 390, 844, 6), { left: 6, top: 6, width: 378, height: 832 });
  assert.deepEqual(clampPanelPosition({ left: 10, top: 10, width: 244, height: 120 }, 390, 844, 6), { left: 10, top: 10, width: 244, height: 120 });
  assert.deepEqual(clampPanelPosition(null, 1200, 800, 8), { left: 8, top: 8, width: 0, height: 0 });
});

test('cleanClockText bounds huge input and still extracts the trailing clock', () => {
  const raw = 'x'.repeat(1_000_000) + ' 14:47';
  const t0 = Date.now();
  assert.equal(cleanClockText(raw), '14:47');
  assert.ok(Date.now() - t0 < 300, 'bounded clock cleaning should be fast');
});

