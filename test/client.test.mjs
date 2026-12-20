import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { loadBundle } from './load-bundle.mjs'
import * as core from '../src/core.js'

const { plugin, window, logs, loadCalls } = loadBundle()
const internals = plugin.__internals
const names = ['groupTurnRects', 'layoutScopes', 'computeScrollTarget', 'computeActiveTurn', 'computeThumb', 'buildPreview', 'cleanClockText', 'parseClockMinutes', 'formatClockDuration', 'nextDockMode', 'normalizeDockState', 'snapDockMode', 'clampPanelPosition', 'normalizeDensity', 'nextDensity', 'normalizeOutline', 'formatEventDateTime', 'formatDurationRange', 'estimateTurnHeight', 'searchTurns', 'computeVisibleTurnRange', 'computeThumbForTurnRange', 'foldTurnTimings', 'normalizePanelSize']
const plain = (value) => JSON.parse(JSON.stringify(value))

test('bundle registers through ModuleLoader once and exports apply/inject/version', () => {
  assert.equal(loadCalls, 1)
  assert.equal(window.__dshSessionMinimapBundle__, true)
  assert.equal(typeof plugin.apply, 'function')
  assert.deepEqual(plain(plugin.inject), ['sessions'])
  assert.equal(plugin.version, '0.4.0')
  assert.equal(internals.version, '0.4.0')
  assert.deepEqual(logs, [])
})

test('bundle exposes all pure layout helpers', () => {
  for (const name of names) assert.equal(typeof internals[name], 'function', name + ' exported')
})

test('bundle groupTurnRects matches src/core.js on messy input', () => {
  const input = [
    { turn: 3, top: 500, bottom: 620 }, { turn: 1, top: 20, bottom: 120 }, { turn: 3, top: 480, bottom: 610 },
    { turn: -1, top: 0, bottom: 10 }, { turn: 2, top: 50, bottom: 50 }, { turn: 2, top: NaN, bottom: 5 },
  ]
  assert.deepEqual(plain(internals.groupTurnRects(input)), core.groupTurnRects(input))
  assert.deepEqual(plain(internals.groupTurnRects(input)), [
    { turn: 1, start: 20, end: 120, height: 100 },
    { turn: 3, start: 480, end: 620, height: 140 },
  ])
})

test('bundle layoutScopes matches src/core.js for fit and overflow', () => {
  const scopes = Array.from({ length: 12 }, (_, i) => ({ turn: i + 1, start: i * 100, end: i * 100 + 70 + (i % 3) * 20 }))
  for (const available of [500, 180, 0]) {
    const a = internals.layoutScopes(scopes, 1400, available, { minHeight: 34, gap: 4 })
    const b = core.layoutScopes(scopes, 1400, available, { minHeight: 34, gap: 4 })
    assert.equal(a.trackHeight, b.trackHeight)
    assert.equal(a.overflow, b.overflow)
    assert.deepEqual(plain(a.blocks), b.blocks)
    for (const pos of [-10, 0, 150, 700, 1399, 1400, 5000]) assert.equal(a.contentToTrackY(pos), b.contentToTrackY(pos))
  }
  const overflow = internals.layoutScopes(scopes, 1400, 180, { minHeight: 34, gap: 4 })
  assert.equal(overflow.overflow, true)
  assert.ok(overflow.trackHeight > 180)
  const fit = internals.layoutScopes(scopes.slice(0, 3), 1400, 500, { minHeight: 34, gap: 4 })
  assert.equal(fit.overflow, false)
  assert.ok(Math.abs(fit.trackHeight - 500) < 1e-6)
})

test('bundle computeScrollTarget matches src/core.js', () => {
  const scope = { start: 1000, end: 2200 }
  for (const edge of ['start', 'end', 'nope']) {
    for (const [vh, max] of [[600, 3000], [800, 1500], [0, 0]]) {
      assert.equal(internals.computeScrollTarget(scope, edge, vh, max), core.computeScrollTarget(scope, edge, vh, max))
    }
  }
  assert.equal(internals.computeScrollTarget(scope, 'start', 600, 3000), 972)
  assert.equal(internals.computeScrollTarget(scope, 'end', 600, 3000), 1680)
})

test('bundle computeActiveTurn matches src/core.js incl. overlap, tie and gap', () => {
  const scopes = [
    { turn: 1, start: 0, end: 400 }, { turn: 2, start: 450, end: 900 }, { turn: 3, start: 900, end: 1300 },
  ]
  for (const [top, vh] of [[0, 500], [200, 400], [380, 100], [800, 300], [1300, 400], [-100, 50]]) {
    assert.equal(internals.computeActiveTurn(scopes, top, vh), core.computeActiveTurn(scopes, top, vh))
  }
  assert.equal(internals.computeActiveTurn(scopes, 420, 100), 2)
  assert.equal(internals.computeActiveTurn([], 0, 500), null)
})

test('bundle computeThumb and buildPreview match src/core.js', () => {
  const layout = internals.layoutScopes([{ turn: 1, start: 0, end: 600 }, { turn: 2, start: 600, end: 1200 }], 1200, 300, { minHeight: 34, gap: 4 })
  for (const [top, vh] of [[0, 200], [200, 200], [900, 200], [1200, 200]]) {
    assert.deepEqual(plain(internals.computeThumb([], top, vh, layout)), core.computeThumb([], top, vh, layout))
  }
  const samples = ['', '   hello   world  ', 'x'.repeat(200), 'line1\nline2\t end']
  for (const s of samples) {
    for (const limit of [undefined, 10, 1, 0, 120]) assert.equal(internals.buildPreview(s, limit), core.buildPreview(s, limit))
  }
})

test('bundle v2 helpers match src/core.js (clock extraction, duration, dock state)', () => {
  const clockSamples = ['14:46', '用量 10.8K tok 14:46', '12月20日 09:05', '12/20 09:05', 'no clock', '25:99', '']
  for (const s of clockSamples) assert.equal(internals.cleanClockText(s), core.cleanClockText(s))
  for (const pair of [['09:12', '09:13'], ['23:50', '00:10'], ['10:00', '11:30'], ['12/20 09:12', '09:13']]) {
    for (const lang of ['zh', 'en']) assert.equal(internals.formatClockDuration(pair[0], pair[1], lang), core.formatClockDuration(pair[0], pair[1], lang))
  }
  for (const mode of ['right', 'left', 'float', 'bogus']) assert.equal(internals.nextDockMode(mode), core.nextDockMode(mode))
  for (const raw of [null, { mode: 'float', x: 50, y: 70 }, { mode: 'float', x: -10, y: 9999 }, { mode: 'left', x: 5, y: 5 }]) {
    assert.deepEqual(plain(internals.normalizeDockState(raw, 1200, 800)), core.normalizeDockState(raw, 1200, 800))
  }
  assert.equal(internals.snapDockMode(6, 1200, 40), core.snapDockMode(6, 1200, 40))
  assert.deepEqual(plain(internals.clampPanelPosition({ left: -5, top: 900, width: 244, height: 300 }, 1200, 800, 8)), core.clampPanelPosition({ left: -5, top: 900, width: 244, height: 300 }, 1200, 800, 8))
})

test('bundle guard prevents a second bundle execution in the same window', () => {
  const { code, window: win, context } = loadBundle()
  let calls = 0
  win.__ModuleLoader__.load = () => { calls++ }
  vm.runInNewContext(code, context, { filename: 'lib/client.js', timeout: 3000 })
  assert.equal(calls, 0)
})
