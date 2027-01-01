import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { capture } from '../capture.mjs'
import { compare, contract } from '../compare.mjs'
import { report } from '../report.mjs'
import { read, write } from '../io.mjs'
import { dependency } from '../deps.mjs'

test('unrelated markup, repeated labels, dynamic sibling insertion, iframe and offline review', async (t) => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-portable-'))
  const file = (x) => path.join(work, x)
  t.after(() => fs.rmSync(work, { recursive: true, force: true }))
  const launch = { channel: process.env.CHROME_CHANNEL || 'chrome' }
  const side = (app) => {
    const field = (id) =>
      `<div id="${id}"><span>Any</span><svg width="16" height="16" style="margin-left:${app && id === 'second' ? 7 : 2}px"><path d="M0 0 L10 4"/></svg></div>`
    const html = `<style>button{width:100px}#first,#second{width:180px}</style>
  <div style="height:30px" id="orbit"></div>
  <${app ? 'section' : 'article'}>${field('first')}${field('second')}</${app ? 'section' : 'article'}>
  <button>Proceed</button><iframe srcdoc="&lt;strong&gt;Inline&lt;/strong&gt;"></iframe>
  <script>setInterval(()=>{const p=document.querySelector('#orbit');if(p.children.length)p.firstChild.remove();else p.append(document.createElement('i'))},50)</script>`
    return { url: 'data:text/html,' + encodeURIComponent(html) }
  }
  write(file('plan.json'), {
    launch,
    reference: 'a',
    sides: { a: side(false), b: side(true) },
    scenes: [
      {
        id: 'demo',
        bind: { one: '#first', two: '#second', cta: 'button', frame: { css: 'strong', frame: 1 } },
        required: ['one', 'two', 'frame', 'cta'],
        explore: [{ id: 'test', target: 'button', states: ['hover', 'focus', 'press', 'reduced'] }],
      },
    ],
  })
  await capture(file('plan.json'), file('run'))
  const m = contract(file('run'))
  assert.equal(m.results.length, 10)
  assert.ok(m.results.every((r) => r.status === 'captured'))
  for (const r of m.results) {
    const rows = read(file('run/' + r.raw)).frames.flatMap((f) => f.rows)
    const second = rows.find((n) => n.aliases.includes('two'))
    assert.ok(!second.unstable)
    const cta = rows.find((n) => n.aliases.includes('cta'))
    if (r.state === 'test-press') assert.equal(cta.state.press, true)
    if (r.state === 'test-focus') assert.equal(cta.state.keyboard, true)
    assert.ok(rows.find((n) => n.aliases.includes('frame')).rect[1] > 35)
  }
  compare(file('run'), file('run/reports/b'), 'b')
  const reportData = read(file('run/reports/b/00005.json.gz'))
  assert.ok(
    reportData.rows.some((r) => r.id === '@two' && r.field === 'icons.0.rect.0' && r.y - r.x === 5),
  )
  assert.ok(!reportData.rows.some((r) => r.id === '@one' && r.field === 'icons.0.rect.0'))
  report(file('run'), 'b', file('view'))
  const browser = await dependency('playwright-core').chromium.launch(launch)
  try {
    const page = await browser.newPage(),
      issues = []
    page.on('pageerror', (e) => issues.push(e.message))
    await page.goto(pathToFileURL(file('view/index.html')).href)
    assert.equal(await page.locator('tbody a').count(), 5)
    await page.locator('tbody a').first().click()
    await page.getByPlaceholder('筛选名称或属性').fill('@two')
    await page.waitForSelector('.marker', { timeout: 4000 })
    assert.equal(await page.locator('.marker').count(), 2)
    assert.deepEqual(issues, [])
  } finally {
    await browser.close()
  }
})
