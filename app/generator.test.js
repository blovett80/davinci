const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { generate } = require('./generator')

test('desktop generator only reads a single image beside the script', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'davinci test '))
  t.after(() => fs.rm(dir, { recursive: true }))
  const script = path.join(dir, 'generate.py')
  await fs.writeFile(script, 'from pathlib import Path\np = Path(__file__).with_name("test.png")\np.write_bytes(b"fixture")\nprint(p)')
  const result = await generate(script)
  assert.equal(result.name, 'test.png')
  assert.equal(result.data.toString(), 'fixture')
  for (const bad of [
    'print("relative.png")',
    'from pathlib import Path\nprint(Path(__file__).parent.parent / "test.png")',
    'print(__file__)',
    'raise SystemExit(1)',
  ]) {
    await fs.writeFile(script, bad)
    await assert.rejects(generate(script))
  }
  await fs.writeFile(script, '')
  const pending = generate(script)
  await assert.rejects(generate(script))
  assert.equal(await pending, null)
})

test('accepts equivalent directories and ignores noisy diagnostics', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'davinci paths '))
  t.after(() => fs.rm(dir, { recursive: true }))
  await fs.mkdir(path.join(dir, 'child'))
  const script = dir + '/child/../generate.py'
  await fs.writeFile(script, `import sys
from pathlib import Path
print("warning" * 10000, file=sys.stderr)
p = Path(__file__).resolve().with_name("test.png")
p.write_bytes(b"fixture")
print(p)`)
  assert.equal((await generate(script)).name, 'test.png')
  await fs.writeFile(script, 'print(" " * 20000)')
  await assert.rejects(generate(script))
})

test('deadline and shutdown terminate a stubborn generator and release busy', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'davinci stop '))
  t.after(() => fs.rm(dir, { recursive: true }))
  const script = path.join(dir, 'generate.py')
  await fs.writeFile(script, 'import signal, time\nsignal.signal(signal.SIGTERM, signal.SIG_IGN)\ntime.sleep(5)')
  const start = Date.now()
  await assert.rejects(generate(script, 500), /Generator failed/)
  const pending = generate(script)
  require('./generator').stopGenerator()
  await assert.rejects(pending, /Generator failed/)
  assert.ok(Date.now() - start < 4000)
  await fs.writeFile(script, '')
  assert.equal(await generate(script), null)
})

async function terminated(pid) {
  try {
    process.kill(pid, 0)
    if (process.platform !== 'linux') return false
    const status = await fs.readFile('/proc/' + pid + '/status', 'utf8')
    return /^State:\s+Z/m.test(status)
  } catch (error) {
    if (['ESRCH', 'ENOENT'].includes(error.code)) return true
    throw error
  }
}

test('shutdown and timeout stop helpers before another generation', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'davinci helper '))
  t.after(() => fs.rm(dir, { recursive: true }))
  const script = path.join(dir, 'generate.py')
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
  for (const shutdown of [true, false]) {
    const marker = path.join(dir, String(shutdown))
    await fs.writeFile(script, `import subprocess, sys, time
from pathlib import Path
child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(6)"])
marker = Path(__file__).with_name("${shutdown}")
tmp = marker.with_suffix(".tmp")
tmp.write_text(str(child.pid))
tmp.replace(marker)
time.sleep(6)`)
    const pending = assert.rejects(generate(script, shutdown ? 5000 : 1500), /Generator failed/)
    const start = Date.now()
    while (!require('node:fs').existsSync(marker) && Date.now() - start < 1400) await delay(20)
    const pid = Number(await fs.readFile(marker, 'utf8'))
    assert.ok(Number.isSafeInteger(pid) && pid > 0)
    if (shutdown) require('./generator').stopGenerator()
    await pending
    assert.ok(Date.now() - start < 3500)
    for (let i = 0; i < 50 && !(await terminated(pid)); i++) await delay(20)
    assert.ok(await terminated(pid))
    await fs.writeFile(script, '')
    assert.equal(await generate(script), null)
  }
})

test('generator output completes independently of a background helper', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'davinci background '))
  t.after(() => fs.rm(dir, { recursive: true }))
  const script = path.join(dir, 'generate.py')
  await fs.writeFile(script, `import subprocess, sys
from pathlib import Path
child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(5)"])
Path(__file__).with_name("helper.pid").write_text(str(child.pid))
image = Path(__file__).with_name("result.png")
image.write_bytes(b"fixture")
print(image)`)
  assert.equal((await generate(script, 2000)).name, 'result.png')
  const pid = Number(await fs.readFile(path.join(dir, 'helper.pid'), 'utf8'))
  assert.ok(Number.isSafeInteger(pid) && pid > 0)
  for (let i = 0; i < 50 && !(await terminated(pid)); i++) {
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.ok(await terminated(pid), 'successful generation left a helper running')
})

test('forked children cannot write to or delay the parent result', { skip: process.platform === 'win32' }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'davinci fork '))
  t.after(() => fs.rm(dir, { recursive: true }))
  const script = path.join(dir, 'generate.py')
  await fs.writeFile(script, `import errno, os, resource, time
from pathlib import Path
image = Path(__file__).with_name("result.png")
image.write_bytes(b"fixture")
# Ensure the child hook works without allocating a file descriptor.
soft, hard = resource.getrlimit(resource.RLIMIT_NOFILE)
resource.setrlimit(resource.RLIMIT_NOFILE, (min(soft, 64) if soft >= 0 else 64, hard))
try:
    while True:
        os.open(os.devnull, os.O_RDONLY)
except OSError as exc:
    if exc.errno != errno.EMFILE:
        raise
if os.fork() == 0:
    print("unrelated child output", flush=True)
    time.sleep(4)
    os._exit(0)
os.write(1, b"raw output")
print(image)`)
  assert.equal((await generate(script, 2000)).name, 'result.png')
})
