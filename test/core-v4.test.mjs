import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizePanelSize, layoutScopes } from '../src/core.js'

test('normalizePanelSize clamps valid axes to supported range', () => {
  assert.deepEqual(normalizePanelSize({ w: 50, h: 9999 }, 1440, 900), { w: 200, h: 840 })
  assert.deepEqual(normalizePanelSize({ w: 700, h: 100 }, 1440, 900), { w: 600, h: 260 })
  assert.deepEqual(normalizePanelSize({ w: 384.6, h: 477.2 }, 1440, 900), { w: 385, h: 477 })
})

test('normalizePanelSize rejects invalid axes to null', () => {
  assert.deepEqual(normalizePanelSize(null), { w: null, h: null })
  assert.deepEqual(normalizePanelSize({ w: '500', h: NaN }), { w: null, h: null })
  assert.deepEqual(normalizePanelSize([500, 500], 1440, 900), { w: null, h: null })
  assert.deepEqual(normalizePanelSize({ w: Infinity, h: -3 }), { w: null, h: null })
})

test('normalizePanelSize respects small viewports without going below safe floor', () => {
  assert.deepEqual(normalizePanelSize({ w: 600, h: 840 }, 390, 700), { w: 374, h: 684 })
  assert.deepEqual(normalizePanelSize({ w: 600, h: 840 }, 100, 100), { w: 160, h: 220 })
  assert.deepEqual(normalizePanelSize({ w: 210, h: 300 }, undefined, undefined), { w: 210, h: 300 })
})

test('layoutScopes compact uses minHeight for every block and does not stretch long blocks', () => {
  const scopes = [{ turn: 1, start: 0, end: 100 }, { turn: 2, start: 100, end: 1000 }, { turn: 3, start: 1000, end: 1100 }]
  const tall = layoutScopes(scopes, 1100, 150, { minHeight: 56, gap: 4, compact: true })
  assert.deepEqual(tall.blocks.map((b) => b.height), [56, 56, 56])
  assert.equal(tall.trackHeight, 56 * 3 + 4 * 2)
  assert.equal(tall.overflow, true)
  const roomy = layoutScopes(scopes, 1100, 1000, { minHeight: 56, gap: 4, compact: true })
  assert.deepEqual(roomy.blocks.map((b) => b.height), [56, 56, 56])
  assert.equal(roomy.trackHeight, 176)
  assert.equal(roomy.overflow, false)
})
