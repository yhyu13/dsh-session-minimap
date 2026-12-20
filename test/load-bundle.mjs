import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BUNDLE = path.resolve(HERE, '..', 'lib', 'client.js')

/** Load the browser IIFE bundle in a minimal VM context and return its ModuleLoader exports. */
export function loadBundle() {
  const code = fs.readFileSync(BUNDLE, 'utf8')
  const logs = []
  let captured = null
  let loadCalls = 0
  const window = {
    __ModuleLoader__: {
      load(def) {
        loadCalls++
        const module = { exports: {} }
        const req = (name) => { throw new Error('unexpected require: ' + name) }
        const ret = def.factory(req)
        if (ret !== undefined) module.exports = ret
        captured = module.exports
      },
    },
  }
  const context = {
    window,
    console: { error: (...a) => logs.push(a.map(String).join(' ')), warn() {}, log() {} },
  }
  vm.runInNewContext(code, context, { filename: 'lib/client.js', timeout: 3000 })
  if (!captured) throw new Error('bundle did not register its ModuleLoader factory')
  return { plugin: captured, window, logs, loadCalls, context, code }
}
