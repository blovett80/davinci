// The local script is chosen at launch. No command, path or project data
// is accepted from a renderer.
const { spawn } = require('node:child_process')
const fs = require('node:fs/promises')
const path = require('node:path')
let active = null
let busy = false

function stopGenerator() {
  active?.kill('SIGKILL')
}

function run(script, timeout) {
  return new Promise((resolve, reject) => {
    const python = process.platform === 'win32' ? 'python' : 'python3'
    const child = spawn(python, ['-I', '-X', 'utf8', script], {
      windowsHide: true, timeout, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'ignore'],
    })
    active = child
    const chunks = []
    let size = 0
    child.stdout.on('data', chunk => {
      size += chunk.length
      if (size > 16384) child.kill('SIGKILL')
      else chunks.push(chunk)
    })
    child.stdout.on('error', () => child.kill('SIGKILL'))
    child.once('error', reject)
    child.once('close', code => {
      if (code !== 0 || size > 16384) reject(new Error('Generator failed'))
      else resolve(Buffer.concat(chunks).toString('utf8').trim())
    })
  })
}

async function generate(script, timeout = 15 * 60 * 1000) {
  if (busy || !script || !path.isAbsolute(script)) throw new Error('Generator unavailable')
  busy = true
  try {
    const output = await run(script, timeout)
    if (!output) return null
    if (!path.isAbsolute(output) || (await fs.realpath(path.dirname(output))) !== (await fs.realpath(path.dirname(script))) ||
        !/\.(png|jpe?g|webp)$/i.test(output) || /[\r\n]/.test(output)) {
      throw new Error('Invalid image path')
    }
    const stat = await fs.lstat(output)
    if (!stat.isFile() || stat.size > 32 * 1024 * 1024) throw new Error('Invalid image file')
    const data = await fs.readFile(output)
    return { name: path.basename(output), data }
  } finally {
    active = null
    busy = false
  }
}

module.exports = { generate, stopGenerator }
