#!/usr/bin/env node
// Final self-acceptance verifier for spec 004-session-minimap-v3 / dsh-session-minimap v0.3.0.
// Re-runs Node syntax + unit tests, then validates evidence produced by Playwright/DSH/workbench/council/deliverables.
// Usage: node scripts/verify-v3.mjs [--negative]
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const REPO = path.resolve(ROOT, '..')
const SPEC = path.join(REPO, 'specs', '004-session-minimap-v3')
const EVIDENCE = path.join(SPEC, 'evidence')
const REVIEW = path.join(SPEC, 'review')
const WORKBENCH = path.join(REPO, 'workbench', 'session-minimap')
const DELIVERABLE = path.join(REPO, 'deliverables', '002-dsh-session-minimap', 'v3')
const V1 = path.join(REPO, 'deliverables', '002-dsh-session-minimap', 'v1')
const V2 = path.join(REPO, 'deliverables', '002-dsh-session-minimap', 'v2')
const NEGATIVE = process.argv.includes('--negative')
const checks = []

function add(id, status, detail, evidence) {
  checks.push({ id, status, detail: String(detail), ...(evidence === undefined ? {} : { evidence }) })
  console.log(status.toUpperCase().padEnd(4) + ' ' + id + ' :: ' + detail)
}
function exists(p) { try { return fs.statSync(p).isFile() } catch { return false } }
function readJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return null } }
function readText(p) { try { return fs.readFileSync(p, 'utf8') } catch { return '' } }
function sizeOf(p) { try { return fs.statSync(p).size } catch { return 0 } }
function mtimeOf(p) { try { return fs.statSync(p).mtimeMs } catch { return 0 } }
function sha256(p) { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') }

// 1. Required plugin + spec files
const requiredPlugin = [
  'package.json', 'cordis.patch.yml', 'lib/index.js', 'lib/client.js', 'README.md',
  'src/core.js', 'src/client.runtime.js', 'src/client.css', 'scripts/build-client.mjs', 'scripts/install.mjs', 'scripts/verify-v3.mjs',
  'test/core.test.mjs', 'test/core-v3.test.mjs', 'test/client.test.mjs', 'test/load-bundle.mjs',
  'test/browser_e2e.py', 'test/isolated_dsh_e2e.mjs', 'test/dsh_e2e_ui.py', 'test/fixture.html', 'test/fixture-v3.html',
]
const missingPlugin = requiredPlugin.filter(f => !exists(path.join(ROOT, f)))
add('required-plugin-files', missingPlugin.length ? 'fail' : 'pass', missingPlugin.length ? 'missing: ' + missingPlugin.join(', ') : requiredPlugin.length + '/' + requiredPlugin.length + ' plugin files present', { missing: missingPlugin })

const requiredSpec = [
  'spec.md', 'plan.md', 'tasks.md', 'data-model.md', 'contracts/client-and-layout.md', 'contracts/notes.md',
  'research.md', 'sessions.md', 'dependencies.md', 'quickstart.md', 'prompt-pro-brief.md', 'evidence.md', 'review/README.md',
  'evidence/browser-e2e.json', 'evidence/dsh-e2e.json', 'evidence/host-probe-v3.json', 'evidence/acceptance.json',
  'evidence/workbench-check.json', 'review/self-review.md', 'review/council-r1-arch.md', 'review/council-r1-security.md', 'review/council-r1-minimal.md',
  'review/council-r2-arch.md', 'review/council-r2-security.md', 'review/council-r2-minimal.md', 'review/council-r2.md', 'review/council-blockers.json',
]
const missingSpec = requiredSpec.filter(f => !exists(path.join(SPEC, f)))
add('required-spec-files', missingSpec.length ? 'fail' : 'pass', missingSpec.length ? 'missing: ' + missingSpec.join(', ') : requiredSpec.length + '/' + requiredSpec.length + ' spec files present', { missing: missingSpec })

// 2. Package + bundle metadata
const pkg = readJson(path.join(ROOT, 'package.json'))
const metaOk = Boolean(pkg && pkg.name === 'dsh-session-minimap' && pkg.version === '0.3.0'
  && pkg.exports && pkg.exports['./client'] === './lib/client.js'
  && pkg.dsh && pkg.dsh.bundle && pkg.dsh.bundle.patch === './cordis.patch.yml'
  && pkg.dsh.client && pkg.dsh.client.platform === 'web' && Array.isArray(pkg.dsh.client.inject))
add('package-metadata', metaOk ? 'pass' : 'fail', metaOk ? 'dsh-session-minimap@0.3.0 manifest + client bundle metadata valid' : 'package.json metadata mismatch', pkg && { name: pkg.name, version: pkg.version })
const bundle = readText(path.join(ROOT, 'lib/client.js'))
const bundleOk = bundle.includes("var VERSION = '0.3.0'") && bundle.includes("exports.inject = ['sessions']") && bundle.includes('foldTurnTimings') && bundle.includes('data-sm-search') && bundle.includes('data-sm-jump') && bundle.includes('data-sm-density-btn')
add('bundle-metadata', bundleOk ? 'pass' : 'fail', bundleOk ? 'bundle v0.3.0 + sessions inject + v3 markers present (' + sizeOf(path.join(ROOT, 'lib/client.js')) + ' bytes)' : 'bundle missing version/inject/v3 markers', { bytes: sizeOf(path.join(ROOT, 'lib/client.js')) })

// 3. Syntax
for (const f of ['lib/client.js', 'lib/index.js']) {
  const r = spawnSync(process.execPath, ['--check', path.join(ROOT, f)], { encoding: 'utf8' })
  add('syntax-' + f.replace(/[^a-z0-9]+/gi, '-'), r.status === 0 ? 'pass' : 'fail', r.status === 0 ? 'node --check passed' : 'node --check failed: ' + (r.stderr || '').slice(-300))
}

// 4. Node unit tests (fresh run)
const unit = spawnSync(process.execPath, ['--test', 'test/core.test.mjs', 'test/core-v3.test.mjs', 'test/client.test.mjs'], { cwd: ROOT, encoding: 'utf8', timeout: 120000 })
const unitOut = (unit.stdout || '') + (unit.stderr || '')
const mTests = /# tests (\d+)/.exec(unitOut), mPass = /# pass (\d+)/.exec(unitOut), mFail = /# fail (\d+)/.exec(unitOut)
const unitOk = unit.status === 0 && mFail && Number(mFail[1]) === 0 && Number(mPass && mPass[1]) >= 53
add('unit-tests', unitOk ? 'pass' : 'fail', unitOk ? 'node --test: ' + mTests[1] + ' tests, ' + mPass[1] + ' pass, ' + mFail[1] + ' fail (>=53)' : 'node tests failed or counts short: ' + unitOut.slice(-300), { tests: mTests && mTests[1], pass: mPass && mPass[1], fail: mFail && mFail[1] })

// 5. Browser evidence
const browser = readJson(path.join(EVIDENCE, 'browser-e2e.json'))
const bChecks = browser && Array.isArray(browser.checks) ? browser.checks : []
const bPass = bChecks.filter(c => c.status === 'pass').length
const bFail = bChecks.filter(c => c.status !== 'pass')
const requiredBrowserIds = [
  'apply-no-error', 'v3-outline-full-history', 'v3-edge-short-dates', 'v3-tooltip-full-date', 'v3-tooltip-unloaded', 'v3-missing-end-time',
  'v3-search-finds-both', 'v3-search-jump-loads-history', 'v3-search-xss-safe', 'v3-search-case-insensitive', 'v3-search-enter-jumps',
  'v3-slider-loaded-jump', 'v3-slider-follows-scroll', 'v3-slider-loads-unloaded', 'v3-load-older-fallback', 'v3-load-failure-status',
  'v3-density-minimal', 'v3-density-persist', 'v3-density-default-restored', 'v3-floating-drag', 'v3-floating-persist', 'v3-floating-reset',
  'v3-drag-escape-cancel', 'v3-legacy-dock-migrates-float', 'v3-strong-highlights', 'v3-dark-theme-contrast', 'v3-narrow-390-fits',
  'xss-text-safe', 'malformed-storage-recovery', 'dispose-cleanup', 'reapply-idempotent', 'long-text-budget',
  'perf-virtualized-200', 'perf-refresh-budget', 'perf-search-200', 'search-result-limit', 'perf-dom-200-virtualized', 'screenshots-size',
  'v3-outline-5000-virtualized', 'v3-outline-5000-search', 'v3-dispose-mid-load', 'v3-dispose-mid-drag', 'v3-outline-xss-tooltip',
  'v3-alt-m-collapse', 'v3-search-limit-message', 'v3-search-a11y', 'v3-minimal-edge-no-overlap', 'v3-session-null-detaches',
  'v3-cleanup-audit', 'v3-storage-huge-recovery',
]
const bById = Object.fromEntries(bChecks.map(c => [c.id, c.status]))
const missingBrowserIds = requiredBrowserIds.filter(id => bById[id] !== 'pass')
const browserFresh = mtimeOf(path.join(EVIDENCE, 'browser-e2e.json')) >= mtimeOf(path.join(ROOT, 'lib/client.js'))
const browserOk = Boolean(browser && browser.ok && browser.version === 3 && bFail.length === 0 && bChecks.length >= 96 && missingBrowserIds.length === 0 && browserFresh)
add('browser-e2e', browserOk ? 'pass' : 'fail', browserOk ? 'Playwright v3: ' + bPass + '/' + bChecks.length + ' pass; evidence fresh vs bundle' : 'browser evidence invalid/failing/stale: fail=' + bFail.map(c => c.id).join(',') + ' missing=' + missingBrowserIds.join(',') + ' fresh=' + browserFresh, { total: bChecks.length, passed: bPass, failed: bFail.map(c => c.id), missing: missingBrowserIds, fresh: browserFresh })

// 6. DSH evidence
const dsh = readJson(path.join(EVIDENCE, 'dsh-e2e.json'))
const dSteps = dsh && Array.isArray(dsh.steps) ? dsh.steps : []
const dUiChecks = dsh && dsh.ui && Array.isArray(dsh.ui.checks) ? dsh.ui.checks : []
const dUiFail = dUiChecks.filter(c => c.status !== 'pass')
const dStepsOk = dSteps.length >= 11 && dSteps.every(s => s.ok)
const dUiOk = Boolean(dsh && dsh.ui && dsh.ui.ok && dUiChecks.length >= 31 && dUiFail.length === 0)
const dShotBytes = dsh && dsh.screenshotBytes ? Object.values(dsh.screenshotBytes) : []
const dShotsOk = dShotBytes.length >= 5 && dShotBytes.every(n => n >= 15 * 1024)
const dFresh = mtimeOf(path.join(EVIDENCE, 'dsh-e2e.json')) >= mtimeOf(path.join(ROOT, 'lib/client.js'))
const dReal = Boolean(dsh && dsh.ui && dsh.ui.info && dsh.ui.info.dom && dsh.ui.info.dom.outline === 'outline' && dsh.ui.info.debug && dsh.ui.info.debug.debug && dsh.ui.info.debug.debug.timingsCount >= 2 && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test((dsh.ui.info.tooltip || {}).user || ''))
add('dsh-e2e', Boolean(dsh && dsh.ok && dStepsOk && dUiOk && dShotsOk && dFresh && dReal) ? 'pass' : 'fail',
  Boolean(dsh && dsh.ok && dStepsOk && dUiOk && dShotsOk && dFresh && dReal) ? 'isolated real DSH: steps ' + dSteps.length + '/' + dSteps.length + ', UI ' + dUiChecks.length + '/' + dUiChecks.length + ', real dates/outline, 5 screenshots >=15KB' : 'DSH evidence invalid: stepsOk=' + dStepsOk + ' uiOk=' + dUiOk + ' shots=' + dShotsOk + ' fresh=' + dFresh + ' real=' + dReal,
  { stepsPass: dSteps.filter(s => s.ok).length, stepsTotal: dSteps.length, uiPass: dUiChecks.length - dUiFail.length, uiTotal: dUiChecks.length, uiFail: dUiFail.map(c => c.id), fresh: dFresh, real: dReal })

// 7. Host probe v3
const probe = readJson(path.join(EVIDENCE, 'host-probe-v3.json'))
const pf = probe && probe.findings
const probeOk = Boolean(probe && probe.ok && pf && pf.sessionsService && pf.binding && pf.turnOutline && pf.turnOutline.wireView === 'array' && pf.turnOutline.source === 'outline' && pf.eventSource && pf.eventSource.present && pf.eventSource.foldedTurns >= 2 && pf.loadThrough && pf.loadOlder)
add('host-probe-v3', probeOk ? 'pass' : 'fail', probeOk ? 'real host probe: sessions/binding/outline(array)/eventSource folded turns/loadThrough/loadOlder' : 'host probe missing or incomplete', probe && { findings: pf })

// 8. Screenshots
const shots = path.join(EVIDENCE, 'screenshots')
const shotNames = fs.existsSync(shots) ? fs.readdirSync(shots).filter(f => /\.png$/.test(f)) : []
const v3Shots = shotNames.filter(f => /^v3-/.test(f))
const dshShots = shotNames.filter(f => /^dsh-v3-/.test(f))
const smallShots = shotNames.filter(f => sizeOf(path.join(shots, f)) < 15 * 1024)
add('screenshots', v3Shots.length >= 8 && dshShots.length >= 5 && smallShots.length === 0 ? 'pass' : 'fail',
  v3Shots.length >= 8 && dshShots.length >= 5 && smallShots.length === 0 ? v3Shots.length + ' fixture + ' + dshShots.length + ' real DSH screenshots present; all >=15KB' : 'screenshots incomplete: fixture=' + v3Shots.length + ' dsh=' + dshShots.length + ' small=' + smallShots.join(','),
  { fixture: v3Shots.length, dsh: dshShots.length, small: smallShots })

// 9. Workbench check
const wb = readJson(path.join(EVIDENCE, 'workbench-check.json'))
const wbChecks = wb && Array.isArray(wb.checks) ? wb.checks : []
const wbState = readJson(path.join(WORKBENCH, 'state.json'))
const wbTasks = wbState && Array.isArray(wbState.tasks) ? wbState.tasks : []
const wbLinks = wbState && Array.isArray(wbState.links) ? wbState.links : []
const wbLinkOk = wbLinks.some(x => String(x.href || '').includes('004-session-minimap-v3')) && wbLinks.some(x => String(x.href || '').includes('deliverables/002-dsh-session-minimap/v3'))
const wbOk = Boolean(wb && wb.ok && wbChecks.length >= 8 && wbChecks.every(c => c.status === 'pass') && exists(path.join(WORKBENCH, 'index.html'))
  && wbState && wbState.spec === '004-session-minimap-v3' && wbState.status === 'COMPLETE · VERIFIED · DELIVERED'
  && wbState.metrics && wbState.metrics.deliveryPct === 100 && wbState.metrics.acceptancePct === 100 && wbState.metrics.todo === 0 && wbState.metrics.blocking === 0
  && wbTasks.length >= 18 && wbTasks.every(t => t.status === 'done') && wbLinkOk)
add('workbench', wbOk ? 'pass' : 'fail', wbOk ? 'workbench checked: ' + wbChecks.length + '/' + wbChecks.length + '; state 100%/100%; ' + wbTasks.length + ' tasks done; v3 links present' : 'workbench check/state invalid', { wbOk: Boolean(wb && wb.ok), checks: wbChecks.length, state: wbState && { spec: wbState.spec, status: wbState.status, metrics: wbState.metrics, tasks: wbTasks.length, linksOk: wbLinkOk } })

// 10. Council + self-review + ledger
const reviewFiles = ['self-review.md', 'council-r1-arch.md', 'council-r1-security.md', 'council-r1-minimal.md', 'council-r2-arch.md', 'council-r2-security.md', 'council-r2-minimal.md', 'council-r2.md']
const badReview = reviewFiles.filter(f => sizeOf(path.join(REVIEW, f)) < 500)
const ledger = readJson(path.join(REVIEW, 'council-blockers.json'))
const blockers = ledger && Array.isArray(ledger.blockers) ? ledger.blockers : []
const unresolved = blockers.filter(b => b.status !== 'resolved' && b.status !== 'rejected')
const models = ledger && ledger.models ? Object.values(ledger.models) : []
const distinctModels = new Set(models.filter(Boolean))
const seatsOk = Boolean(ledger && ledger.seats && ledger.seats.length >= 3)
const r2Text = readText(path.join(REVIEW, 'council-r2.md'))
const ledgerOk = Boolean(ledger && ledger.spec === '004-session-minimap-v3' && seatsOk && blockers.length >= 1 && unresolved.length === 0 && distinctModels.size >= 3 && ledger.summary && ledger.summary.unresolved === 0 && r2Text.length > 500)
const councilOk = badReview.length === 0 && ledgerOk
add('council-and-self-review', councilOk ? 'pass' : 'fail', councilOk ? '3 distinct models (' + Array.from(distinctModels).join(' / ') + '); ' + blockers.length + ' blockers all resolved/rejected; unresolved=0; 8 review files present' : 'council review incomplete: badFiles=' + badReview.join(',') + ' ledgerOk=' + ledgerOk + ' unresolved=' + unresolved.map(b => b.id).join(','), { badReview, models: Array.from(distinctModels), blockers: blockers.map(b => ({ id: b.id, status: b.status })) })

// 11. Spec tasks + acceptance + evidence.md no TBD
const tasksText = readText(path.join(SPEC, 'tasks.md'))
const openTasks = [...tasksText.matchAll(/^- \[ \]\s+(?:\*\*)?(T-V3-\d+)/gm)].map(m => m[1])
const doneTasks = [...tasksText.matchAll(/^- \[x\]\s+(?:\*\*)?(T-V3-\d+)/gm)].map(m => m[1])
const acceptance = readJson(path.join(EVIDENCE, 'acceptance.json'))
const accItems = acceptance && Array.isArray(acceptance.items) ? acceptance.items : []
const accOk = accItems.length >= 12 && accItems.every(i => i.status === 'pass' && i.evidence && String(i.evidence).length > 5) && accItems.filter(i => /^A-V3-\d+$/.test(i.id)).length >= 12
const evidenceText = readText(path.join(SPEC, 'evidence.md'))
const tbdCount = (evidenceText.match(/TBD/g) || []).length
const tasksOk = openTasks.length === 0 && doneTasks.length >= 18 && accOk && tbdCount === 0
add('spec-tasks-acceptance', tasksOk ? 'pass' : 'fail', tasksOk ? 'tasks T-V3-001..018 all checked; acceptance A-V3-01..12 pass; evidence.md has 0 TBD' : 'openTasks=' + openTasks.join(',') + ' done=' + doneTasks.length + ' acceptanceOk=' + accOk + ' tbd=' + tbdCount, { openTasks, doneTasks: doneTasks.length, acceptance: accItems.map(i => ({ id: i.id, status: i.status })), tbdCount })

// 12. Versioned deliverable v3 manifest
const manifest = readJson(path.join(DELIVERABLE, 'MANIFEST.sha256.json'))
let manifestOk = Boolean(manifest && manifest.spec === '004-session-minimap-v3' && manifest.deliverable === 'v3' && manifest.files && manifest.files.hash && exists(path.join(DELIVERABLE, 'README.md')))
const badHash = []
if (manifestOk) {
  for (const [rel, want] of Object.entries(manifest.files.hash)) {
    const p = path.join(DELIVERABLE, rel)
    if (!exists(p)) { badHash.push(rel + ':missing'); continue }
    if (sha256(p) !== want) badHash.push(rel + ':mismatch')
  }
  if (badHash.length) manifestOk = false
}
const tgzFiles = fs.existsSync(path.join(DELIVERABLE, 'plugin')) ? fs.readdirSync(path.join(DELIVERABLE, 'plugin')).filter(f => /^dsh-session-minimap-0\.3\.0\.tgz$/.test(f)) : []
const tgzOk = tgzFiles.length === 1 && sizeOf(path.join(DELIVERABLE, 'plugin', tgzFiles[0])) > 20000
add('versioned-deliverable-v3', manifestOk && tgzOk ? 'pass' : 'fail',
  manifestOk && tgzOk ? 'v3 deliverable manifest verified (' + Object.keys(manifest.files.hash).length + ' hashed files) + tgz ' + sizeOf(path.join(DELIVERABLE, 'plugin', tgzFiles[0])) + ' bytes' : 'deliverable invalid: manifestOk=' + manifestOk + ' tgzOk=' + tgzOk + ' bad=' + badHash.slice(0, 6).join(','),
  { manifestExists: Boolean(manifest), hashed: manifest && manifest.files ? Object.keys(manifest.files.hash || {}).length : 0, badHash: badHash.slice(0, 12), tgzFiles })

// 13. v1/v2 frozen deliverables untouched
function manifestCheck(dir) {
  const m = readJson(path.join(dir, 'MANIFEST.sha256.json'))
  if (!m || !m.files || !m.files.hash) return { ok: false, count: 0, bad: ['manifest-missing'] }
  const bad = []
  for (const [rel, want] of Object.entries(m.files.hash)) {
    const p = path.join(dir, rel)
    if (!exists(p)) { bad.push(rel + ':missing'); continue }
    if (sha256(p) !== want) bad.push(rel + ':mismatch')
  }
  return { ok: bad.length === 0, count: Object.keys(m.files.hash).length, bad: bad.slice(0, 12) }
}
const v1c = manifestCheck(V1), v2c = manifestCheck(V2)
add('v1-v2-deliverables-untouched', v1c.ok && v2c.ok && v1c.count === 64 && v2c.count === 80 ? 'pass' : 'fail',
  v1c.ok && v2c.ok && v1c.count === 64 && v2c.count === 80 ? 'v1 (64 files) and v2 (80 files) frozen manifests still match' : 'frozen deliverable changed: v1=' + JSON.stringify(v1c) + ' v2=' + JSON.stringify(v2c),
  { v1: v1c, v2: v2c })

// 14. Negative self-test
if (NEGATIVE) {
  const fake = browser && browser.total >= 9999
  add('negative-self-test', fake ? 'pass' : 'fail', 'deliberately impossible assertion (browser total >= 9999) must fail')
}

const failed = checks.filter(c => c.status !== 'pass')
const ok = failed.length === 0
const report = { spec: '004-session-minimap-v3', version: 3, tool: 'verify-v3', mode: NEGATIVE ? 'negative' : 'normal', ok, total: checks.length, passed: checks.length - failed.length, failed: failed.map(c => c.id), checks, generatedAt: new Date().toISOString() }
const reportName = NEGATIVE ? 'verify-negative-report.json' : 'verify-report.json'
fs.writeFileSync(path.join(EVIDENCE, reportName), JSON.stringify(report, null, 2) + '\n', 'utf8')
console.log('\n' + (ok ? 'PASS' : 'FAIL') + ' ' + (checks.length - failed.length) + '/' + checks.length + ' checks; failed=' + (failed.map(c => c.id).join(',') || 'none'))
process.exit(ok ? 0 : 1)
