// The local script is chosen at launch. No command, path or project data
// is accepted from a renderer.
const { spawn, spawnSync } = require('node:child_process')
const fs = require('node:fs/promises')
const path = require('node:path')
let active = null
let busy = false

function stopGenerator() {
  active?.()
}

function run(script, timeout) {
  return new Promise((resolve, reject) => {
    const windows = process.platform === 'win32'
    const python = windows ? 'python' : 'python3'
    const child = spawn(python, ['-I', '-X', 'utf8', script], {
      windowsHide: true, detached: !windows, stdio: ['ignore', 'pipe', 'ignore'],
    })
    // A descendant can inherit the pipe and delay close even after Python exits.
    // Keep the deadline independent of both process and stream events.
    const timer = setTimeout(cancel, timeout)
    active = cancel
    function cancel() {
      if (active !== cancel) return
      active = null
      clearTimeout(timer)
      reject(new Error('Generator failed'))
      child.stdout.destroy()
      if (!child.pid) return
      if (windows) {
        if (child.exitCode !== null || child.signalCode !== null) return
        const taskkill = path.join(process.env.SystemRoot || 'C:/Windows', 'System32', 'taskkill.exe')
        spawnSync(taskkill, ['/PID', String(child.pid), '/T', '/F'], {
          stdio: 'ignore', windowsHide: true, timeout: 2000,
        })
      } else {
        try {
          process.kill(-child.pid, 'SIGKILL')
          return
        } catch { /* The group may already have exited. */ }
      }
      child.kill('SIGKILL')
    }

    const chunks = []
    let size = 0
    child.stdout.on('data', chunk => {
      size += chunk.length
      if (size > 16384) cancel()
      else chunks.push(chunk)
    })
    child.stdout.on('error', cancel)
    child.on('error', cancel)
    child.once('close', code => {
      if (active !== cancel) return
      if (code !== 0) return cancel()
      active = null
      clearTimeout(timer)
      resolve(Buffer.concat(chunks).toString('utf8').trim())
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
