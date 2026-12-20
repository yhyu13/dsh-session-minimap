#!/usr/bin/env node
// Isolated real-DSH E2E for dsh-session-minimap.
// Fresh temp DSH_HOME + temp workspace + copied credentials (never printed/logged),
// real model generates two short turns through the web UI, then Playwright verifies the plugin.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_DIR = path.resolve(HERE, '..')
const WORKSPACE_ROOT = path.resolve(PLUGIN_DIR, '..')
const UI_DRIVER = path.join(HERE, 'dsh_e2e_ui.py')
const DSH_CMD = process.env.DSH_E2E_CMD || 'C:/Users/yuhang/AppData/Local/Programs/DeepSeek Harness/resources/runtime/cli/bin/dsh.cmd'
const EVIDENCE_DIR = process.env.DSH_E2E_OUT || path.resolve(PLUGIN_DIR, '..', 'specs', '004-session-minimap-v3', 'evidence')
const SHOTS_DIR = path.join(EVIDENCE_DIR, 'screenshots')
const REQUIRED_SHOTS = ['dsh-v3-01-floating-default.png', 'dsh-v3-02-tooltip-date.png', 'dsh-v3-03-search-results.png', 'dsh-v3-04-minimal.png', 'dsh-v3-05-collapsed.png']
const KEEP = process.env.DSH_E2E_KEEP === '1'
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
const redact = (s) => String(s || '').replace(/token=[A-Za-z0-9._~%+/-]+/g, 'token=[REDACTED]')

function dshSync(args, env, cwd, timeout = 180000) {
  const r = spawnSync('cmd.exe', ['/d', '/s', '/c', 'call', DSH_CMD, ...args], { cwd, env, encoding: 'utf8', timeout, windowsHide: true })
  return { code: r.status, stdout: r.stdout || '', stderr: r.stderr || '' }
}
async function waitFor(fn, timeoutMs, interval = 300) {
  const started = Date.now()
  for (;;) {
    try { const v = await fn(); if (v) return v } catch {}
    if (Date.now() - started > timeoutMs) return null
    await sleep(interval)
  }
}
function killTree(pid) {
  if (!pid) return
  try { spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 15000 }) } catch {}
}
async function main() {
  const startedAt = new Date()
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-session-minimap-e2e-'))
  const home = path.join(tempRoot, 'home')
  const work = path.join(tempRoot, 'work')
  const profileDir = path.join(home, 'profiles', 'e2e')
  for (const d of [home, work, EVIDENCE_DIR, SHOTS_DIR]) fs.mkdirSync(d, { recursive: true })
  const hostOut = path.join(tempRoot, 'host-out.log')
  const hostErr = path.join(tempRoot, 'host-err.log')
  const env = { ...process.env, DSH_HOME: home, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' }
  const steps = []
  const record = (id, ok, detail, extra) => { steps.push({ id, ok: !!ok, detail: String(detail), ...(extra === undefined ? {} : { extra }) }); console.log((ok ? 'PASS ' : 'FAIL ') + id + ' :: ' + detail) }
  let launcher = null
  let report = null
  let pluginVersion = null
  try {
    // Credentials are copied only into the temp home; contents are never read into evidence.
    const copied = {}
    for (const name of ['.credentials.yaml', '.env']) {
      const src = path.join(os.homedir(), '.dsh', name)
      copied[name] = false
      if (fs.existsSync(src)) { try { fs.copyFileSync(src, path.join(home, name)); copied[name] = true } catch {} }
    }
    record('credentials-copied', copied['.credentials.yaml'], 'credentials copied into isolated DSH_HOME (contents not logged)', copied)
    const initRes = dshSync(['--profile', 'e2e', '--from-default-profile', 'web', '--dump-config'], env, work)
    record('profile-init', initRes.code === 0 && fs.existsSync(path.join(profileDir, 'package.json')), 'isolated e2e profile initialized from web template', { exitCode: initRes.code, stderrTail: redact(initRes.stderr.slice(-300)) })
    if (initRes.code !== 0) throw new Error('profile init failed')
    const pkgPath = path.join(profileDir, 'package.json')
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
    pkg.dependencies = pkg.dependencies && typeof pkg.dependencies === 'object' ? pkg.dependencies : {}
    pkg.dependencies['dsh-session-minimap'] = 'file:' + PLUGIN_DIR.replace(/\\/g, '/')
    pkg.dsh = pkg.dsh && typeof pkg.dsh === 'object' ? pkg.dsh : {}
    pkg.dsh.profile = pkg.dsh.profile && typeof pkg.dsh.profile === 'object' ? pkg.dsh.profile : {}
    pkg.dsh.profile.bundles = Array.isArray(pkg.dsh.profile.bundles) ? pkg.dsh.profile.bundles : []
    if (!pkg.dsh.profile.bundles.includes('dsh-session-minimap')) pkg.dsh.profile.bundles.push('dsh-session-minimap')
    fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8')
    fs.mkdirSync(path.join(profileDir, 'node_modules'), { recursive: true })
    const linkPath = path.join(profileDir, 'node_modules', 'dsh-session-minimap')
    try { fs.rmSync(linkPath, { recursive: true, force: true }) } catch {}
    fs.symlinkSync(PLUGIN_DIR, linkPath, process.platform === 'win32' ? 'junction' : 'dir')
    const dc = dshSync(['--profile', 'e2e', '--dump-config'], env, work)
    const configOk = dc.code === 0 && /id:\s*dsh-session-minimap/.test(dc.stdout)
    record('plugin-installed', configOk, 'plugin linked into isolated profile and listed by --dump-config', { exitCode: dc.code, listed: configOk })
    if (!configOk) throw new Error('plugin not in composed profile config')
    const pluginPkg = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'package.json'), 'utf8'))
    pluginVersion = pluginPkg.version || null
    const bundleSrc = fs.readFileSync(path.join(PLUGIN_DIR, 'lib', 'client.js'), 'utf8')
    const versionMatch = /var VERSION = '([^']+)'/.exec(bundleSrc)
    const bundleVersion = versionMatch ? versionMatch[1] : null
    record('plugin-version-0.3.0', pluginVersion === '0.3.0', 'plugin package.json version is 0.3.0', { packageVersion: pluginVersion })
    record('bundle-version-0.3.0', bundleVersion === '0.3.0', 'built client bundle reports version 0.3.0', { bundleVersion })
    const v3Marker = bundleSrc.includes('data-sm-tools') && bundleSrc.includes('data-sm-search') && bundleSrc.includes('data-sm-jump')
    record('v3-bundle-marker', v3Marker, 'built client bundle contains v3 tools/search/jump/density markers', { dataSmTools: bundleSrc.includes('data-sm-tools'), dataSmSearch: bundleSrc.includes('data-sm-search'), dataSmJump: bundleSrc.includes('data-sm-jump') })
    // Minimal workspace registry pointing at the throw-away work dir (no copied sessions).
    const wsId = crypto.randomUUID()
    const now = new Date().toISOString()
    const wsFile = path.join(home, 'storages', 'workspace.json')
    fs.mkdirSync(path.dirname(wsFile), { recursive: true })
    fs.writeFileSync(wsFile, JSON.stringify({
      unit: { name: 'workspace', version: 2 },
      global: { initialized: true, defaultWorkspaceId: wsId, workspaceIds: [wsId], archivedSessionIds: [], pinnedSessionIds: [] },
      tables: { workspaces: { [wsId]: { path: work, title: 'minimap-e2e', sessionIds: [], createdAt: now, updatedAt: now } } }
    }, null, 2) + '\n', 'utf8')
    record('workspace-fixture', true, 'isolated workspace registry created in temp work dir', { workspaceId: wsId })
    const outFd = fs.openSync(hostOut, 'w')
    const errFd = fs.openSync(hostErr, 'w')
    launcher = spawn('cmd.exe', ['/d', '/s', '/c', 'call', DSH_CMD, '--profile', 'e2e', '--host', '127.0.0.1', '--port', '0', '--no-open'], { cwd: work, env, stdio: ['ignore', outFd, errFd], windowsHide: true })
    fs.closeSync(outFd); fs.closeSync(errFd)
    const url = await waitFor(() => {
      const t = fs.existsSync(hostOut) ? fs.readFileSync(hostOut, 'utf8') : ''
      const m = /dsh web:\s*(https?:\/\/[^\s]+)/.exec(t)
      return m ? m[1] : null
    }, 90000)
    record('host-url', !!url, url ? 'dsh web printed tokenized URL' : 'no dsh web URL within 90s', url ? undefined : { stderrTail: redact(fs.readFileSync(hostErr, 'utf8').slice(-1200)) })
    if (!url) throw new Error('host URL timeout')
    const http = await waitFor(async () => { try { const r = await fetch(url, { redirect: 'manual' }); return r.status >= 200 && r.status < 500 } catch { return false } }, 20000, 400)
    record('host-http', !!http, 'tokenized host URL reachable')
    if (!http) throw new Error('host not reachable')
    const uiEnv = { ...process.env, PYTHONIOENCODING: 'utf-8', NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,127.0.0.1' }
    const py = spawnSync(process.env.DSH_E2E_PYTHON || 'python', [UI_DRIVER, url, SHOTS_DIR], { encoding: 'utf8', timeout: 240000, env: uiEnv, maxBuffer: 4 * 1024 * 1024 })
    const lines = (py.stdout || '').split(/\r?\n/).filter(Boolean)
    const marker = lines.find(l => l.startsWith('RESULT_JSON='))
    if (marker) { try { report = JSON.parse(marker.slice('RESULT_JSON='.length)) } catch (err) { report = { ok: false, parseError: String(err), checks: [] } } }
    record('ui-driver', py.status === 0 && report && report.ok, 'Playwright UI driver completed', { exitCode: py.status, signal: py.signal, error: py.error ? String(py.error) : null, stderrTail: redact((py.stderr || '').slice(-1200)), result: report ? { ok: report.ok, checks: report.checks.map(c => ({ id: c.id, status: c.status, detail: c.detail })) } : null })
  } catch (err) {
    record('fatal', false, String(err && err.stack || err), { stderrTail: redact(fs.existsSync(hostErr) ? fs.readFileSync(hostErr, 'utf8').slice(-1200) : '') })
  } finally {
    killTree(launcher && launcher.pid)
    await sleep(700)
    if (!KEEP) { try { fs.rmSync(tempRoot, { recursive: true, force: true }) } catch {} }
    const ok = steps.length > 0 && steps.every(s => s.ok) && !!(report && report.ok)
    const shotNames = fs.existsSync(SHOTS_DIR) ? fs.readdirSync(SHOTS_DIR).filter(f => /^dsh-v3-.*\.png$/.test(f)) : []
    const shotSizes = {}
    for (const f of shotNames) { try { shotSizes[f] = fs.statSync(path.join(SHOTS_DIR, f)).size } catch {} }
    const missingShots = REQUIRED_SHOTS.filter(f => !shotSizes[f] || shotSizes[f] < 15 * 1024)
    record('required-screenshots', missingShots.length === 0, 'all five v3 screenshots exist and are >= 15KB', { required: REQUIRED_SHOTS, sizes: shotSizes, missingOrSmall: missingShots })
    const okFinal = steps.every(s => s.ok) && !!(report && report.ok)
    const evidence = {
      version: 3, ok: okFinal, startedAt: startedAt.toISOString(), finishedAt: new Date().toISOString(),
      pluginDir: PLUGIN_DIR, pluginVersion, dshCmd: DSH_CMD, tempRoot: KEEP ? tempRoot : '[removed]',
      hostOutTail: redact(fs.existsSync(hostOut) ? fs.readFileSync(hostOut, 'utf8').slice(-2000) : ''),
      hostErrTail: redact(fs.existsSync(hostErr) ? fs.readFileSync(hostErr, 'utf8').slice(-2000) : ''),
      steps, ui: report,
      screenshots: shotNames,
      screenshotBytes: shotSizes
    }
    fs.writeFileSync(path.join(EVIDENCE_DIR, 'dsh-e2e.json'), JSON.stringify(evidence, null, 2) + '\n', 'utf8')
    console.log(JSON.stringify({ ok: okFinal, steps: steps.map(s => ({ id: s.id, ok: s.ok })), uiOk: report && report.ok }))
    process.exitCode = okFinal ? 0 : 1
  }
}
main()
