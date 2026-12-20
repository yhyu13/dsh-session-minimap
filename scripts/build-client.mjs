#!/usr/bin/env node
// Build lib/client.js = pure core functions (src/core.js) + DOM runtime (src/client.runtime.js),
// wrapped in the DSH web-client ModuleLoader bundle format. Zero external dependencies.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const core = fs.readFileSync(path.join(ROOT, 'src', 'core.js'), 'utf8')
  .replace(/^export\s+function\s+/gm, 'function ')
  .replace(/^export\s+/gm, '')
const styleSource = fs.readFileSync(path.join(ROOT, 'src', 'client.css'), 'utf8')
const runtimeFixed = fs.readFileSync(path.join(ROOT, 'src', 'client.runtime.js'), 'utf8').replace('__STYLE_JSON__', JSON.stringify(styleSource))
const out = [
  '// dsh-session-minimap — semantic session mini map for DeepSeek Harness web client.',
  '// Generated from src/core.js + src/client.runtime.js + src/client.css by scripts/build-client.mjs.',
  '(function () {',
  "  'use strict';",
  "  if (window.__dshSessionMinimapBundle__ === true) return;",
  "  if (!window.__ModuleLoader__ || typeof window.__ModuleLoader__.load !== 'function') return;",
  '  try {',
  '    window.__ModuleLoader__.load({',
  "      id: 'dsh-session-minimap',",
  '      factory: function (require) {',
  '        var module = { exports: {} };',
  '        var exports = module.exports;',
  "        var VERSION = '0.4.0';",
  '        var INTERNALS = {};',
  core,
  runtimeFixed.replace('var __controller = null;', "INTERNALS = { version: VERSION, groupTurnRects: groupTurnRects, layoutScopes: layoutScopes, computeScrollTarget: computeScrollTarget, computeActiveTurn: computeActiveTurn, computeThumb: computeThumb, buildPreview: buildPreview, cleanClockText: cleanClockText, parseClockMinutes: parseClockMinutes, formatClockDuration: formatClockDuration, nextDockMode: nextDockMode, normalizeDockState: normalizeDockState, snapDockMode: snapDockMode, clampPanelPosition: clampPanelPosition, normalizeDensity: normalizeDensity, nextDensity: nextDensity, normalizeOutline: normalizeOutline, formatEventDateTime: formatEventDateTime, formatDurationRange: formatDurationRange, estimateTurnHeight: estimateTurnHeight, searchTurns: searchTurns, computeVisibleTurnRange: computeVisibleTurnRange, computeThumbForTurnRange: computeThumbForTurnRange, foldTurnTimings: foldTurnTimings, normalizePanelSize: normalizePanelSize };\nvar __controller = null;"),
  '        exports.apply = apply;',
  "        exports.inject = ['sessions'];",
  '        exports.version = VERSION;',
  '        exports.__internals = INTERNALS;',
  '        return module.exports;',
  '      }',
  '    });',
  '    window.__dshSessionMinimapBundle__ = true;',
  '  } catch (err) {',
  "    try { console.error('[dsh-session-minimap] bundle load failed', err); } catch (e) {}",
  '  }',
  '})();',
  ''
].join('\n')
const requiredMarkers = [
  "var VERSION = '0.4.0';",
  "exports.inject = ['sessions'];",
  'exports.__internals = INTERNALS;',
  'INTERNALS = { version: VERSION,',
  'foldTurnTimings: foldTurnTimings',
  'data-sm-search',
  'data-sm-jump',
]
for (const marker of requiredMarkers) {
  if (!out.includes(marker)) throw new Error('build assertion failed: missing marker ' + marker)
}
if (out.includes('exports.inject = []')) throw new Error('build assertion failed: stale inject = []')
if (!/function foldTurnTimings\(/.test(out)) throw new Error('build assertion failed: foldTurnTimings not inlined')
const outFile = path.join(ROOT, 'lib', 'client.js')
fs.writeFileSync(outFile, out, 'utf8')
console.log('built ' + outFile + ' (' + Buffer.byteLength(out) + ' bytes)')
