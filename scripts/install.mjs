#!/usr/bin/env node
// Install/uninstall dsh-session-minimap into a DSH profile (default: desktop).
// Idempotent, backs up package.json, creates a junction/symlink in node_modules.
// Usage: node scripts/install.mjs [--profile desktop] [--home <DSH_HOME>] [--dry-run] [--uninstall]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_DIR = path.resolve(HERE, '..')
const NAME = 'dsh-session-minimap'
const args = process.argv.slice(2)
function opt(name, fallback) {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const profile = opt('--profile', 'desktop')
const dshHome = path.resolve(opt('--home', path.join(os.homedir(), '.dsh')))
const dryRun = args.includes('--dry-run')
const uninstall = args.includes('--uninstall')
const profileDir = path.join(dshHome, 'profiles', profile)
const pkgPath = path.join(profileDir, 'package.json')
const linkPath = path.join(profileDir, 'node_modules', NAME)

if (!fs.existsSync(pkgPath)) {
  console.error('profile package.json not found: ' + pkgPath)
  process.exit(1)
}
const original = fs.readFileSync(pkgPath, 'utf8')
let pkg
try { pkg = JSON.parse(original) } catch (err) {
  console.error('profile package.json is not valid JSON: ' + err.message)
  process.exit(1)
}
pkg.dependencies = pkg.dependencies && typeof pkg.dependencies === 'object' ? pkg.dependencies : {}
pkg.dsh = pkg.dsh && typeof pkg.dsh === 'object' ? pkg.dsh : {}
pkg.dsh.profile = pkg.dsh.profile && typeof pkg.dsh.profile === 'object' ? pkg.dsh.profile : {}
const bundles = Array.isArray(pkg.dsh.profile.bundles) ? pkg.dsh.profile.bundles : []
const dependencyValue = 'link:' + PLUGIN_DIR.replace(/\\/g, '/')

const report = { plugin: NAME, profileDir, dryRun, uninstall, actions: [], warnings: [] }
if (uninstall) {
  if (Object.prototype.hasOwnProperty.call(pkg.dependencies, NAME)) { delete pkg.dependencies[NAME]; report.actions.push('remove dependency') }
  const idx = bundles.indexOf(NAME)
  if (idx >= 0) { bundles.splice(idx, 1); report.actions.push('remove bundle') }
  pkg.dsh.profile.bundles = bundles
  report.actions.push('remove node_modules link')
} else {
  if (pkg.dependencies[NAME] !== dependencyValue) { pkg.dependencies[NAME] = dependencyValue; report.actions.push('set dependency ' + dependencyValue) }
  if (!bundles.includes(NAME)) { bundles.push(NAME); report.actions.push('append bundle') }
  pkg.dsh.profile.bundles = bundles
  if (!fs.existsSync(path.join(PLUGIN_DIR, 'lib', 'client.js'))) report.warnings.push('lib/client.js missing in source; build/implementation may be incomplete')
  report.actions.push('ensure node_modules link -> ' + PLUGIN_DIR)
}
if (!dryRun) {
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
  const backup = pkgPath + '.bak-' + NAME + '-' + stamp
  fs.copyFileSync(pkgPath, backup)
  report.backup = backup
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8')
  if (uninstall) {
    try {
      const st = fs.lstatSync(linkPath)
      if (st.isSymbolicLink()) fs.unlinkSync(linkPath)
      else report.warnings.push('node_modules entry is a real directory; left untouched: ' + linkPath)
    } catch (err) { if (err.code !== 'ENOENT') throw err }
  } else {
    fs.mkdirSync(path.dirname(linkPath), { recursive: true })
    let exists = false
    try {
      const st = fs.lstatSync(linkPath)
      exists = true
      if (!st.isSymbolicLink()) {
        report.warnings.push('node_modules entry is a real directory; not replacing: ' + linkPath)
      } else {
        fs.unlinkSync(linkPath)
        exists = false
      }
    } catch (err) { if (err.code !== 'ENOENT') throw err }
    if (!exists) fs.symlinkSync(PLUGIN_DIR, linkPath, process.platform === 'win32' ? 'junction' : 'dir')
  }
  report.packageJson = pkgPath
  report.linkPath = linkPath
  report.next = uninstall ? 'Restart DeepSeek Harness to unload the plugin.' : 'Fully restart DeepSeek Harness (client bundles load at startup), then open a session with 2+ turns.'
}
console.log(JSON.stringify(report, null, 2))
