// The local script is chosen at launch. No command, path or project data
// is accepted from a renderer.
const { execFile } = require('node:child_process')
const fs = require('node:fs/promises')
const path = require('node:path')
const { promisify } = require('node:util')

const run = promisify(execFile)
let busy = false

async function generate(script) {
  if (busy || !script || !path.isAbsolute(script)) throw new Error('Generator unavailable')
  busy = true
  try {
    const python = process.platform === 'win32' ? 'python' : 'python3'
    const { stdout } = await run(python, ['-I', '-X', 'utf8', script], {
      windowsHide: true, timeout: 15 * 60 * 1000, maxBuffer: 16384,
    })
    const output = stdout.trim()
    if (!output) return null
    if (!path.isAbsolute(output) || path.dirname(output) !== path.dirname(script) ||
        !/\.(png|jpe?g|webp)$/i.test(output) || /[\r\n]/.test(output)) {
      throw new Error('Invalid image path')
    }
    const stat = await fs.lstat(output)
    if (!stat.isFile() || stat.size > 32 * 1024 * 1024) throw new Error('Invalid image file')
    const data = await fs.readFile(output)
    return { name: path.basename(output), data }
  } finally {
    busy = false
  }
}

module.exports = { generate }
