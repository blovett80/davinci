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
