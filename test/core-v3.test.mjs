import test from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeDensity, nextDensity, normalizeOutline, formatEventDateTime,
  formatDurationRange, estimateTurnHeight, searchTurns, computeVisibleTurnRange,
  computeThumbForTurnRange, normalizeDockState, clampPanelPosition, foldTurnTimings,
} from '../src/core.js'

test('normalizeDensity/nextDensity handle values safely', () => {
  assert.equal(normalizeDensity('minimal'), 'minimal')
  assert.equal(normalizeDensity('default'), 'default')
  assert.equal(normalizeDensity('bogus'), 'default')
  assert.equal(normalizeDensity(null), 'default')
  assert.equal(nextDensity('minimal'), 'default')
  assert.equal(nextDensity('default'), 'minimal')
  assert.equal(nextDensity(undefined), 'minimal')
})

test('normalizeOutline filters malformed entries, dedupes, sorts and caps', () => {
  const raw = [
    { turn: 3, seq: 30, prompt: '  a   b  ', response: 'r' },
    { turn: 1, seq: 10, prompt: 'p1', response: 'r1' },
    { turn: 1, seq: 99, prompt: 'dup', response: 'dup' },
    { turn: -1, seq: 5, prompt: 'no', response: 'no' },
    { turn: 2, seq: 1.5, prompt: 'no', response: 'no' },
    { turn: 2, seq: 20, prompt: 7, response: null },
    null,
  ]
  const out = normalizeOutline(raw)
  assert.deepEqual(out.map(x => x.turn), [1, 2, 3])
  assert.equal(out[0].prompt, 'p1')
  assert.equal(out[1].prompt, '', 'non-string excerpt becomes empty')
  assert.equal(out[2].prompt, 'a b', 'whitespace collapsed')
  assert.equal(out[2].seq, 30)
  assert.deepEqual(normalizeOutline('nope'), [])
  const long = normalizeOutline([{ turn: 1, seq: 1, prompt: 'x'.repeat(5000), response: 'y'.repeat(5000) }])
  assert.equal(long[0].prompt.length, 200)
  assert.equal(long[0].response.length, 240)
  const capped = normalizeOutline(Array.from({ length: 50 }, (_, i) => ({ turn: i, seq: i, prompt: 'p', response: 'r' })), 5)
  assert.equal(capped.length, 5)
  assert.deepEqual(capped.map(x => x.turn), [0, 1, 2, 3, 4])
  assert.deepEqual(normalizeOutline([], 5), [])
})

test('formatEventDateTime returns local date/time parts only for sane epochs', () => {
  const ms = new Date(2026, 11, 20, 15, 7, 0).getTime()
  const dt = formatEventDateTime(ms)
  assert.deepEqual({ date: dt.date, short: dt.short, time: dt.time, full: dt.full }, {
    date: '2026-12-20', short: '12-20', time: '15:07', full: '2026-12-20 15:07',
  })
  for (const bad of [null, undefined, NaN, Infinity, '1710000000000', new Date(1990, 0, 1).getTime(), new Date(2200, 0, 1).getTime()]) {
    assert.equal(formatEventDateTime(bad), null, String(bad))
  }
})

test('formatDurationRange formats ms deltas and rejects invalid ranges', () => {
  const t0 = new Date(2026, 11, 20, 10, 0, 0).getTime()
  assert.equal(formatDurationRange(t0, t0 + 20_000, 'zh'), '不到 1 分钟')
  assert.equal(formatDurationRange(t0, t0 + 20_000, 'en'), '<1 min')
  assert.equal(formatDurationRange(t0, t0 + 5 * 60_000, 'zh'), '5 分钟')
  assert.equal(formatDurationRange(t0, t0 + 5 * 60_000, 'en'), '5 min')
  assert.equal(formatDurationRange(t0, t0 + 90 * 60_000, 'zh'), '1 小时 30 分钟')
  assert.equal(formatDurationRange(t0, t0 + 90 * 60_000, 'en'), '1h 30m')
  assert.equal(formatDurationRange(t0, t0 - 1, 'zh'), '')
  assert.equal(formatDurationRange(t0, t0 + 86_400_001, 'zh'), '')
  assert.equal(formatDurationRange(NaN, t0, 'zh'), '')
})

test('estimateTurnHeight is bounded and grows with excerpts', () => {
  const small = estimateTurnHeight({ prompt: '', response: '' })
  const big = estimateTurnHeight({ prompt: 'p'.repeat(200), response: 'r'.repeat(240) })
  assert.ok(small >= 120 && small <= 520)
  assert.ok(big >= small && big <= 520)
  assert.equal(estimateTurnHeight(null), 120)
})

test('searchTurns searches prompt and response case-insensitively with snippets', () => {
  const turns = [
    { turn: 1, prompt: 'Hello Quantum world', response: 'nothing here' },
    { turn: 2, prompt: 'plain', response: 'the NEEDLE is here and needle again' },
    { turn: 3, prompt: 'unrelated', response: 'still unrelated' },
    { turn: 4, prompt: 'quantum both', response: 'QUANTUM end' },
  ]
  const res = searchTurns(turns, '  quantum  ', { limit: 10, context: 6 })
  assert.deepEqual(res.map(r => r.turn), [1, 4])
  assert.equal(res[0].fields.length, 1)
  assert.equal(res[0].fields[0].field, 'prompt')
  assert.equal(res[0].fields[0].match, 'Quantum')
  assert.ok(res[0].fields[0].prefix.endsWith('Hello '))
  assert.equal(res[1].fields.length, 2, 'both fields match on turn 4')
  assert.deepEqual(res[1].fields.map(f => f.field), ['prompt', 'response'])
  assert.equal(searchTurns(turns, 'NEEDLE')[0].turn, 2)
  assert.equal(searchTurns(turns, '')[0], undefined)
  assert.equal(searchTurns(turns, '   ').length, 0)
  assert.equal(searchTurns(turns, 'zzz').length, 0)
  assert.equal(searchTurns(turns, 'q', { limit: 1 }).length, 1)
  assert.equal(searchTurns(turns, 'html <script>').length, 0)
  assert.equal(searchTurns([{ turn: -1, prompt: 'x', response: 'x' }, { turn: 1.5, prompt: 'x' }], 'x').length, 0)
})

test('computeVisibleTurnRange finds intersecting turn span', () => {
  const scopes = [
    { turn: 1, start: 0, end: 100 },
    { turn: 2, start: 120, end: 300 },
    { turn: 3, start: 320, end: 500 },
  ]
  assert.deepEqual(computeVisibleTurnRange(scopes, 0, 150), { firstTurn: 1, lastTurn: 2 })
  assert.deepEqual(computeVisibleTurnRange(scopes, 130, 100), { firstTurn: 2, lastTurn: 2 })
  assert.deepEqual(computeVisibleTurnRange(scopes, 250, 200), { firstTurn: 2, lastTurn: 3 })
  assert.equal(computeVisibleTurnRange(scopes, 600, 100), null)
  assert.equal(computeVisibleTurnRange([], 0, 100), null)
  assert.equal(computeVisibleTurnRange(scopes, NaN, 100), null)
})

test('computeThumbForTurnRange maps blocks across turn range', () => {
  const layout = { blocks: [
    { turn: 1, top: 0, height: 30 },
    { turn: 2, top: 34, height: 40 },
    { turn: 3, top: 78, height: 50 },
  ] }
  assert.deepEqual(computeThumbForTurnRange(layout, 2, 3), { top: 34, height: 94 })
  assert.deepEqual(computeThumbForTurnRange(layout, 1, 1), { top: 0, height: 30 })
  assert.equal(computeThumbForTurnRange(layout, 9, 10), null)
  assert.equal(computeThumbForTurnRange({ blocks: [] }, 1, 2), null)
})

test('foldTurnTimings folds journal entries and raw events safely', () => {
  const entries = [
    { event: { type: 'turn/start', seq: 1, time: 1700000000000, data: { turn: 1 } } },
    { event: { type: 'assistant/message', seq: 2, time: 1700000001000, data: { turn: 1 } } },
    { event: { type: 'turn/end', seq: 3, time: 1700000005000, data: { turn: 1 } } },
    { effect: { type: 'turn/start', time: 10, data: { turn: 2 } } },
    { type: 'turn/start', time: 1700000010000, data: { turn: 2 } },
    { type: 'turn/end', time: 1700000020000, data: { turn: 2 } },
    { type: 'turn/start', time: 'bad', data: { turn: 3 } },
    { type: 'turn/end', time: 1700000030000, data: { turn: 99 } },
    null,
  ]
  const out = foldTurnTimings(entries)
  assert.deepEqual(JSON.parse(JSON.stringify(out)), {
    '1': { startTime: 1700000000000, endTime: 1700000005000 },
    '2': { startTime: 1700000010000, endTime: 1700000020000 },
  })
  assert.deepEqual(JSON.parse(JSON.stringify(foldTurnTimings(null))), {})
  const huge = new Array(100000).fill({ type: 'assistant/chunk', seq: 1, time: 1700000000000, data: { turn: 0 } })
  huge.push({ type: 'turn/start', seq: 100001, time: 1700000090000, data: { turn: 9 } })
  huge.push({ type: 'turn/end', seq: 100002, time: 1700000099000, data: { turn: 9 } })
  const capped = foldTurnTimings(huge)
  assert.equal(capped['9'].startTime, 1700000090000)
  assert.equal(capped['9'].endTime, 1700000099000)
  const base = JSON.parse(JSON.stringify(out))
  const extended = foldTurnTimings([{ type: 'turn/start', time: 1700000040000, data: { turn: 4 } }, { type: 'turn/end', time: 1700000045000, data: { turn: 2 } }], base)
  assert.equal(extended['1'].startTime, 1700000000000)
  assert.equal(extended['2'].endTime, 1700000045000)
  assert.equal(extended['4'].startTime, 1700000040000)
})

test('normalizeOutline caps at 5000 and skips malformed/throwing entries safely', () => {
  const raw = []
  for (let i = 0; i < 5100; i++) raw.push({ turn: i, seq: i, prompt: 'p ' + i, response: 'r ' + i })
  const out = normalizeOutline(raw)
  assert.equal(out.length, 5000)
  assert.equal(out[0].turn, 0)
  assert.equal(out[4999].turn, 4999)
  const huge = 'x'.repeat(200000) + '   y'
  const bad = [
    { get turn() { throw new Error('boom') } },
    { turn: 7, seq: 7, prompt: '   ' + huge, response: huge },
    42,
    null,
    { turn: -1, seq: 0, prompt: 'neg', response: 'neg' },
    { turn: 8, seq: 'x', prompt: 'bad seq', response: 'bad seq' },
  ]
  const o2 = normalizeOutline(bad)
  assert.equal(o2.length, 1)
  assert.equal(o2[0].turn, 7)
  assert.ok(o2[0].prompt.length <= 200 && o2[0].response.length <= 240)
})

test('dock helpers still clamp migrated floating coordinates', () => {
  const s = normalizeDockState({ mode: 'float', x: 5000, y: -10 }, 800, 600)
  assert.equal(s.mode, 'float')
  assert.ok(s.x <= 760 && s.y === 0)
  const c = clampPanelPosition({ left: -20, top: 900, width: 224, height: 400 }, 800, 600, 4)
  assert.equal(c.left, 4)
  assert.equal(c.top, 196)
})
