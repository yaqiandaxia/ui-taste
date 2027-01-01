import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { mapSources } from '../source-map.mjs'
import { read, write } from '../io.mjs'
import { reactValue } from '../source-style.mjs'

test('source-only mode parses template literals and React JSX without invoking either script', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'map-source-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const f = (p) => path.join(dir, p)
  fs.writeFileSync(
    f('design.html'),
    `<style>.panel .add{font-size:12px;line-height:20px;color:var(--ink)}.add:hover{font-size:18px}</style>
 <script>throw new Error("Never execute")
 const page = \`<section class="panel"><button class="add" title="Join" onclick="bad()" style="padding-left:6px">Join \${icon('plus')}</button></section>\`</script>`,
  )
  fs.writeFileSync(
    f('app.tsx'),
    `import {Control} from './lib'
 export function Editor(){return <Control className="save" style={{fontSize:12,lineHeight:20}} onClick={submit}>Join</Control>}`,
  )
  fs.writeFileSync(f('app.css'), '.save { padding-left: 4px; }')
  const spec = {
    html: ['design.html'],
    react: ['app.tsx', 'app.css'],
    targets: [{ id: 'join', html: { class: 'add' }, react: { tag: 'Control' } }],
  }
  write(f('map.json'), spec)
  assert.equal(mapSources(f('map.json'), f('out')), 1)
  const [r] = read(f('out/objects/0.json.gz'))
  assert.equal(r.destination.match.best.module, './lib')
  assert.equal(r.destination.match.best.component, 'Editor')
  assert.deepEqual(r.destination.match.best.events, ['onClick'])
  assert.match(r.source.match.best.dynamic[0], /plus/)
  assert.equal(r.staticStyles.reference.fontSize.value, '12px')
  assert.equal(r.staticStyles.implementation.paddingLeft.value, '4px')
  assert.match(r.jsx, /dynamic slot/)
  assert.doesNotMatch(r.jsx, /onclick|bad\(/)
  const text = fs.readFileSync(f('out/style-map.tsv'), 'utf8')
  assert.match(text, /fontSize\t12px\t12\t12\t.*数值或表示相同/)
  assert.match(text, /lineHeight\t20px\t20px\t20\t.*声明不同/)
  assert.equal(reactValue('--space', '3px'), '3px')
  assert.equal(reactValue('marginTop', '-2px'), -2)
  assert.equal(reactValue('marginTop', '2rem'), '2rem')
})
test('multiple source candidates remain unresolved and source hashes cannot drift', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'map-duplicates-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const f = (p) => path.join(dir, p)
  fs.writeFileSync(f('design.html'), '<button>Save</button><button>Save</button>')
  fs.writeFileSync(f('source.tsx'), 'const B=()=> <button>Save</button>')
  const p = {
    html: ['design.html'],
    react: ['source.tsx'],
    targets: [{ id: 'a', html: { text: 'Save' }, react: { text: 'Save' } }],
  }
  write(f('plan.json'), p)
  assert.equal(mapSources(f('plan.json'), f('out')), 2)
  assert.equal(read(f('out/summary.json')).ambiguous, 1)
  assert.equal(read(f('out/objects/0.json.gz'))[0].jsx, null)
  write(f('bad.json'), { ...p, documentHash: 'wrong' })
  assert.throws(() => mapSources(f('bad.json'), f('new')), /version mismatch/)
})
test('automatic bindings work on different class names without a browser', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-bind-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const f = (x) => path.join(dir, x)
  fs.writeFileSync(
    f('index.html'),
    '<style>.join{margin-top:3px}</style><button class="join" aria-label="Join">Join</button>',
  )
  fs.writeFileSync(
    f('ui.tsx'),
    'export function Card(){ return <Action aria-label="Join" style={{marginTop:3}}/> }',
  )
  write(f('input.json'), { html: ['index.html'], react: ['ui.tsx'] })
  assert.equal(mapSources(f('input.json'), f('out')), 0)
  assert.equal(read(f('out/summary.json')).both, 1)
})
