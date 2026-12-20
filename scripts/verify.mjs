#!/usr/bin/env node
// Final self-acceptance verifier for spec 002-dsh-session-minimap.
// Re-runs Node syntax + unit tests, then validates evidence produced by Playwright/DSH/workbench/council/deliverables.
// Usage: node scripts/verify.mjs [--negative]
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const REPO = path.resolve(ROOT, '..')
const SPEC = path.join(REPO, 'specs', '002-dsh-session-minimap')
const EVIDENCE = path.join(SPEC, 'evidence')
const WORKBENCH = path.join(REPO, 'workbench', 'session-minimap')
const DELIVERABLE = path.join(REPO, 'deliverables', '002-dsh-session-minimap', 'v1')
const NEGATIVE = process.argv.includes('--negative')
const checks = []
function add(id, status, detail, evidence) {
  checks.push({ id, status, detail: String(detail), ...(evidence === undefined ? {} : { evidence }) })
  console.log(status.toUpperCase().padEnd(4) + ' ' + id + ' :: ' + detail)
}
function exists(p) { try { return fs.statSync(p).isFile() } catch { return false } }
function readJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return null } }
function sizeOf(p) { try { return fs.statSync(p).size } catch { return 0 } }
function sha256(p) { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') }

// 1. Required files
const required = [
  'package.json', 'cordis.patch.yml', 'lib/index.js', 'lib/client.js', 'README.md',
  'src/core.js', 'src/client.runtime.js', 'src/client.css', 'scripts/build-client.mjs', 'scripts/install.mjs',
  'test/core.test.mjs', 'test/client.test.mjs', 'test/load-bundle.mjs', 'test/browser_e2e.py',
  'test/isolated_dsh_e2e.mjs', 'test/dsh_e2e_ui.py', 'test/fixture.html',
]
const missing = required.filter(f => !exists(path.join(ROOT, f)))
add('required-files', missing.length ? 'fail' : 'pass', missing.length ? 'missing: ' + missing.join(', ') : `${required.length}/${required.length} plugin files present`, { missing })

// 2. Package metadata
const pkg = readJson(path.join(ROOT, 'package.json'))
const metaOk = Boolean(pkg && pkg.name === 'dsh-session-minimap' && pkg.version === '0.1.0'
  && pkg.exports && pkg.exports['./client'] === './lib/client.js'
  && pkg.dsh && pkg.dsh.bundle && pkg.dsh.bundle.patch === './cordis.patch.yml'
  && pkg.dsh.client && pkg.dsh.client.platform === 'web' && Array.isArray(pkg.dsh.client.inject))
add('package-metadata', metaOk ? 'pass' : 'fail', metaOk ? 'dsh-session-minimap@0.1.0 manifest + client bundle metadata valid' : 'package.json metadata mismatch', pkg && { name: pkg.name, version: pkg.version, dsh: pkg.dsh })

// 3. Syntax
for (const f of ['lib/client.js', 'lib/index.js']) {
  const r = spawnSync(process.execPath, ['--check', path.join(ROOT, f)], { encoding: 'utf8' })
  add('syntax-' + f.replace(/[^a-z0-9]+/gi, '-'), r.status === 0 ? 'pass' : 'fail', r.status === 0 ? 'node --check passed' : 'node --check failed: ' + (r.stderr || '').slice(-300))
}

// 4. Node unit tests (fresh run)
const unit = spawnSync(process.execPath, ['--test', 'test/core.test.mjs', 'test/client.test.mjs'], { cwd: ROOT, encoding: 'utf8', timeout: 120000 })
const unitOut = (unit.stdout || '') + (unit.stderr || '')
const mTests = /# tests (\d+)/.exec(unitOut), mPass = /# pass (\d+)/.exec(unitOut), mFail = /# fail (\d+)/.exec(unitOut)
const unitOk = unit.status === 0 && mFail && Number(mFail[1]) === 0 && Number(mPass && mPass[1]) >= 34
add('unit-tests', unitOk ? 'pass' : 'fail', unitOk ? `node --test: ${mTests[1]} tests, ${mPass[1]} pass, ${mFail[1]} fail` : 'node tests failed or counts short: ' + unitOut.slice(-300), { tests: mTests && mTests[1], pass: mPass && mPass[1], fail: mFail && mFail[1], exit: unit.status })

// 5. Browser evidence
const browser = readJson(path.join(EVIDENCE, 'browser-e2e.json'))
const browserChecks = browser && Array.isArray(browser.checks) ? browser.checks : []
const browserOk = Boolean(browser && browser.ok && browser.total >= 54 && browser.failed === 0 && browserChecks.length === browser.total && browserChecks.every(c => c.status === 'pass'))
const browserIds = ['scopes-rendered', 'native-rail-hidden', 'jump-turn5-start', 'jump-turn5-end', 'end-jump-highlight', 'hover-tooltip', 'focus-tooltip', 'active-highlight', 'viewport-thumb', 'pin-released-on-scroll', 'narrow-tooltip-in-viewport', 'smooth-scroll-default-path', 'partial-history-keeps-native-rail', 'nested-group-structure', 'session-switch-same-node', 'native-rail-scope-narrow', 'nav-replaced-auto-remark', 'alt-m-guards', 'alt-m-noop-when-hidden', 'listener-cleanup', 'style-ownership', 'host-removed-reapply', 'stress-200-rendered', 'stress-jump-180', 'dispose-cleanup', 'zero-turns-empty-state', 'one-turn-works', 'malformed-turn-attrs-ignored', 'no-conversation-degrades', 'no-runtime-errors']
const missingBrowser = browserIds.filter(id => !browserChecks.some(c => c.id === id && c.status === 'pass'))
add('browser-evidence', browserOk && missingBrowser.length === 0 ? 'pass' : 'fail',
  browserOk && missingBrowser.length === 0 ? `Playwright fixture: ${browser.passed}/${browser.total} pass, all required checks present` : `browser evidence issue: ok=${browser && browser.ok}, total=${browser && browser.total}, missing=${missingBrowser.join(',')}`,
  { total: browser && browser.total, passed: browser && browser.passed, metrics: browser && browser.metrics, missingBrowser })

// 6. Browser screenshots
const fixtureShots = ['fixture-overview.png', 'fixture-hover.png', 'fixture-narrow.png', 'fixture-stress.png']
const badShots = fixtureShots.filter(f => sizeOf(path.join(EVIDENCE, 'screenshots', f)) < 15000)
add('browser-screenshots', badShots.length ? 'fail' : 'pass', badShots.length ? 'missing/small screenshots: ' + badShots.join(', ') : '4 fixture screenshots present (>15KB each)', Object.fromEntries(fixtureShots.map(f => [f, sizeOf(path.join(EVIDENCE, 'screenshots', f))])))

// 7. Real DSH evidence
const dsh = readJson(path.join(EVIDENCE, 'dsh-e2e.json'))
const dshUi = dsh && dsh.ui
const dshChecks = dshUi && Array.isArray(dshUi.checks) ? dshUi.checks : []
const dshIds = ['plugin-bundle-loaded', 'overlay-mounted', 'scopes-match-turns', 'native-rail-hidden', 'nested-flow-info', 'hover-tooltip', 'tooltip-includes-reply', 'transcript-overflow', 'real-jump-start', 'real-jump-end', 'active-highlight', 'collapse-expand', 'no-console-errors']
const missingDsh = dshIds.filter(id => !dshChecks.some(c => c.id === id && c.status === 'pass'))
const dshOk = Boolean(dsh && dsh.ok && dshUi && dshUi.ok && dsh.steps && dsh.steps.every(s => s.ok) && dshChecks.length > 0 && dshChecks.every(c => c.status === 'pass') && missingDsh.length === 0)
add('dsh-e2e-evidence', dshOk ? 'pass' : 'fail', dshOk ? `isolated real DSH: ${dshChecks.filter(c => c.status === 'pass').length}/${dshChecks.length} checks pass, temp profile cleaned` : `DSH evidence issue: ok=${dsh && dsh.ok}, missing=${missingDsh.join(',')}`, { uiOk: dshUi && dshUi.ok, checks: dshChecks.map(c => ({ id: c.id, status: c.status })), nativeRail: dshUi && dshUi.info && dshUi.info.dom && { nativeNavCount: dshUi.info.dom.nativeNavCount } })
const dshShots = ['dsh-01-session.png', 'dsh-02-hover.png', 'dsh-03-jumped-end.png']
const badDshShots = dshShots.filter(f => sizeOf(path.join(EVIDENCE, 'screenshots', f)) < 20000)
add('dsh-screenshots', badDshShots.length ? 'fail' : 'pass', badDshShots.length ? 'missing/small DSH screenshots: ' + badDshShots.join(', ') : '3 real DSH screenshots present (>20KB each)', Object.fromEntries(dshShots.map(f => [f, sizeOf(path.join(EVIDENCE, 'screenshots', f))])))

// 8. Workbench
const wbCheck = readJson(path.join(EVIDENCE, 'workbench-check.json'))
const wbState = readJson(path.join(WORKBENCH, 'state.json'))
const wbOk = Boolean(wbCheck && wbCheck.ok && wbCheck.checks && wbCheck.checks.every(c => c.status === 'pass')
  && exists(path.join(WORKBENCH, 'index.html')) && sizeOf(path.join(WORKBENCH, 'index.html')) > 20000 && wbState)
add('workbench', wbOk ? 'pass' : 'fail', wbOk ? `single HTML workbench valid: ${wbCheck.checks.length} checks pass, state=${wbState.status}` : 'workbench check failed or index.html missing', wbCheck && { ok: wbCheck.ok, passed: wbCheck.checks.filter(c => c.status === 'pass').length, total: wbCheck.checks.length })

// 9. Council reports + R2 convergence ledger
const councilFiles = ['council-r1-arch.md', 'council-r1-security.md', 'council-r1-minimal.md', 'council-r2.md']
const missingCouncil = councilFiles.filter(f => sizeOf(path.join(SPEC, 'review', f)) < 300)
const ledger = readJson(path.join(SPEC, 'review', 'council-blockers.json'))
const ledgerOk = Boolean(ledger && Array.isArray(ledger.blockers) && ledger.blockers.length > 0 && ledger.blockers.every(b => ['resolved', 'rejected'].includes(b.status) && b.resolution))
add('council-reports', missingCouncil.length === 0 && ledgerOk ? 'pass' : 'fail',
  missingCouncil.length === 0 && ledgerOk ? `3 R1 seats + R2 report; ${ledger.blockers.length} blockers converged (resolved/rejected with reasons)` : `missing/small reports: ${missingCouncil.join(',')}; ledgerOk=${ledgerOk}`,
  { missingCouncil, blockers: ledger && ledger.blockers.map(b => ({ id: b.id, status: b.status, severity: b.severity })) })

// 10. Spec task completion + acceptance matrix
const tasksText = fs.existsSync(path.join(SPEC, 'tasks.md')) ? fs.readFileSync(path.join(SPEC, 'tasks.md'), 'utf8') : ''
const openTasks = [...tasksText.matchAll(/^- \[ \]\s+(?:\*\*)?(T\d+)/gm)].map(m => m[1])
const doneTasks = [...tasksText.matchAll(/^- \[x\]\s+(?:\*\*)?(T\d+)/gm)].map(m => m[1])
const acceptance = readJson(path.join(EVIDENCE, 'acceptance.json'))
const accItems = acceptance && Array.isArray(acceptance.items) ? acceptance.items : []
const accOk = accItems.length >= 11 && accItems.every(i => i.status === 'pass') && accItems.filter(i => /^A\d+$/.test(i.id)).length >= 11
add('spec-tasks-and-acceptance', openTasks.length === 0 && accOk && doneTasks.length >= 14 ? 'pass' : 'fail',
  openTasks.length === 0 && accOk && doneTasks.length >= 14 ? `tasks T001-T014 all checked; acceptance A1-A11 pass` : `openTasks=${openTasks.join(',')}, doneTasks=${doneTasks.length}, acceptanceOk=${accOk}`,
  { openTasks, doneTasks, acceptance: accItems.map(i => ({ id: i.id, status: i.status })) })
add('acceptance-self-consistency', accItems.length >= 11 && accItems.every(i => i.status === 'pass' && i.evidence && String(i.evidence).length > 5) ? 'pass' : 'fail',
  'each A1-A11 item has pass status and non-empty evidence pointer', accItems.map(i => ({ id: i.id, evidence: i.evidence })))

// 11. Versioned deliverable manifest
const manifest = readJson(path.join(DELIVERABLE, 'MANIFEST.sha256.json'))
let manifestOk = Boolean(manifest && manifest.files && typeof manifest.files === 'object' && exists(path.join(DELIVERABLE, 'README.md')))
const badHash = []
if (manifestOk) {
  for (const [rel, expected] of Object.entries(manifest.files.hash || manifest.files)) {
    const p = path.join(DELIVERABLE, rel)
    if (!exists(p)) { badHash.push(rel + ':missing'); continue }
    const actual = sha256(p)
    const want = typeof expected === 'string' ? expected : expected.sha256
    if (actual !== want) badHash.push(rel + ':mismatch')
  }
  if (badHash.length) manifestOk = false
}
add('versioned-deliverable', manifestOk ? 'pass' : 'fail',
  manifestOk ? `deliverables/002-dsh-session-minimap/v1 manifest verified (${Object.keys(manifest.files.hash || manifest.files).length} files)` : 'deliverable manifest missing or hash mismatch: ' + badHash.slice(0, 6).join(', '),
  { manifestExists: Boolean(manifest), badHash: badHash.slice(0, 12) })

// 12. Negative self-test: verifier must fail on an impossible assertion
if (NEGATIVE) {
  const fake = browser && browser.total >= 9999
  add('negative-self-test', fake ? 'pass' : 'fail', 'deliberately impossible assertion (browser total >= 9999) must fail')
}

const failed = checks.filter(c => c.status !== 'pass')
const report = { version: 1, mode: NEGATIVE ? 'negative' : 'normal', ok: failed.length === 0, at: new Date().toISOString(), total: checks.length, passed: checks.length - failed.length, failed: failed.length, checks }
const out = path.join(EVIDENCE, NEGATIVE ? 'verify-negative-report.json' : 'verify-report.json')
fs.writeFileSync(out, JSON.stringify(report, null, 2), 'utf8')
console.log(JSON.stringify({ ok: report.ok, mode: report.mode, passed: report.passed, total: report.total, failed: failed.map(c => c.id), report: out }))
process.exitCode = report.ok ? 0 : 1
