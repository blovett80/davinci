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
