// Interactive evidence is additive. A successful recovery never replaces the blocked receipt.
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { contract } from './compare.mjs'
import { measure } from './measure.mjs'
import { dependency } from './deps.mjs'
import { hash, read, safe, unique, mkdir, write, tsv } from './io.mjs'

const json = JSON.stringify
function identity(r, byId) {
  const group = [...r.scope]
  let p = r
  const seen = new Set()
  while (p && !seen.has(p)) {
    seen.add(p)
    if (p.tag === 'tr' || p.kind === 'row') {
      if (!group[2]) group[2] = p.label
      break
    }
    p = byId.get(p.parentId)
  }
  return json([group, r.kind, r.tag, r.label])
}
function group(rows) {
  const byId = new Map(rows.map((r) => [r.id, r])),
    m = new Map()
  for (const r of rows) {
    const k = identity(r, byId)
    if (!m.has(k)) m.set(k, [])
    m.get(k).push(r)
  }
  return { byId, m }
}
export function reconcile(old, now, records) {
  const a = group(old),
    b = group(now),
    used = new Set()
  return records.map((q) => {
    const r = a.byId.get(q.node)
    if (!r || r.path !== q.path) throw Error('Different source node: ' + q.node)
    const k = identity(r, a.byId),
      choices = b.m.get(k) || []
    let live
    if (choices.length === 1 && a.m.get(k).length === 1) live = choices[0]
    if (!live) {
      // Only accept a unique semantic anchor, never an ordinal or screen distance.
      const named = r.aliases.filter((x) => !/\[\d+\]$/.test(x))
      const bound = choices.filter((c) => named.some((x) => c.aliases.includes(x)))
      if (
        bound.length === 1 &&
        a.m.get(k).filter((c) => named.some((x) => c.aliases.includes(x))).length === 1
      )
        live = bound[0]
    }
    if (live && used.has(live.id)) throw Error('Reused control')
    if (live) used.add(live.id)
    return {
      ...q,
      live: live?.id,
      label: r.label,
      role: r.kind,
      reason: live ? null : choices.length ? 'ambiguous' : 'absent',
      evidence: {},
    }
  })
}
function tree() {
  const roots = [document],
    all = []
  for (const root of roots)
    for (const e of root.querySelectorAll('*')) {
      all.push(e)
      if (e.shadowRoot) roots.push(e.shadowRoot)
    }
  return all
}
function probe(e, scroll) {
  if (!e?.isConnected) return { issue: 'detached' }
  const c = getComputedStyle(e)
  if (scroll) e.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
  const r = e.getBoundingClientRect()
  if (
    !r.width ||
    !r.height ||
    c.visibility !== 'visible' ||
    !e.checkVisibility({ checkOpacity: true })
  )
    return { issue: 'hidden' }
  const hover = e.matches(e.localName + ':hover'),
    press = e.matches(e.localName + ':active')
  let point, blocker
  for (const u of [0.5, 0.15, 0.85])
    for (const v of [0.5, 0.25, 0.75]) {
      const x = r.x + u * r.width,
        y = r.y + v * r.height
      if (x < 0 || x >= innerWidth || y < 0 || y >= innerHeight) continue
      const n = e.getRootNode().elementFromPoint(x, y)
      if (n === e || e.contains(n)) {
        point ??= [x, y]
      } else if (n) blocker ??= n.localName + '.' + [...n.classList].slice(0, 3).join('.')
    }
  const disabled = e.matches(':disabled,[aria-disabled=true]') || !!e.closest('[inert]')
  const active = e.getRootNode().activeElement === e && document.hasFocus()
  const keyboard = active && e.matches(':focus-visible')
  const box = [r.x, r.y, r.width, r.height]
  const take = (s) => [
    s.color,
    s.backgroundColor,
    s.border,
    s.boxShadow,
    s.outline,
    s.outlineOffset,
    s.borderRadius,
    s.transition,
    s.transform,
    s.opacity,
    s.font,
  ]
  const animated = e.getAnimations().some((a) => a.playState === 'running')
  const editor =
    e.matches('input:not([type]),input[type=text],input[type=search],textarea') && !e.readOnly
  const owner = e.parentElement
  return {
    point,
    blocker,
    disabled,
    active,
    keyboard,
    hover,
    press,
    box,
    animated,
    editor,
    tabIndex: e.tabIndex,
    css: take(c),
    parent: owner ? take(getComputedStyle(owner)) : null,
    valueEmpty: editor ? e.value === '' : null,
    label: (
      e.labels?.[0]?.innerText ||
      e.getAttribute('aria-label') ||
      e.getAttribute('placeholder') ||
      e.getAttribute('alt') ||
      e.getAttribute('title') ||
      e.innerText ||
      e.textContent ||
      ''
    )
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 240),
  }
}
function sameNode(row, observed) {
  return !observed.issue && observed.label === row.label
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function runScene(browser, cfg, run, out, job, requested) {
  const { side, scene, viewport, state } = job,
    sites = cfg.sides[side],
    context = {
      ...job,
      role: side === cfg.reference ? 'reference' : 'implementation',
      config: sites,
    }
  const stored = read(path.join(run, safe(job.raw)), job.digest)
  if (!job.digest || stored.side !== side || stored.scene !== scene || stored.state !== state)
    throw Error('Wrong receipt')
  const src = stored.frames.flatMap((f) => f.rows)
  const responseHashes = []
  const rows = requested.map((x) => ({ ...x, evidence: {}, reason: 'setup' }))
  const page = await browser.newPage({
    locale: cfg.locale || 'en-US',
    timezoneId: cfg.timezone || 'UTC',
    ...cfg.context,
    viewport,
    deviceScaleFactor: 1,
    serviceWorkers: 'block',
  })
  page.setDefaultTimeout(cfg.timeout || 8500)
  page.on('response', (r) => {
    if (
      ['document', 'script', 'stylesheet', 'font'].includes(r.request().resourceType()) &&
      /^(file|https?):/.test(r.url())
    )
      responseHashes.push(
        r
          .body()
          .then(hash)
          .catch(() => null),
      )
  })
  const key = String(job.serial),
    shots = path.join(out, key)
  mkdir(shots)
  let recovered = false
  try {
    await cfg.setup(page, context)
    await sleep(cfg.settleMs ?? 350)
    const hashes = await Promise.all(responseHashes)
    if (
      !sites.documentHash ||
      !hashes.includes(sites.documentHash) ||
      !stored.resources.some((r) => r.type === 'document' && r.sha256 === sites.documentHash)
    )
      throw Error('Build changed')
    const docHashes = stored.resources.filter(
      (r) => ['script', 'stylesheet'].includes(r.type) && r.sha256,
    )
    if (docHashes.some((r) => !hashes.includes(r.sha256))) throw Error('Asset changed')
    const contexts = []
    const bindings = cfg.bind?.(context) || {}
    for (const [frame, f] of page.frames().entries()) {
      if (frame && !(await (await f.frameElement()).boundingBox())) continue
      const inventory = await f.evaluate(measure, {
        bindings,
        offset: [0, 0],
        frame,
        fullStyles: false,
      })
      const all = await f.evaluateHandle(tree)
      await f.evaluate(() => {
        // Suppress click activation only for diagnostic presses in a trusted isolated fixture.
        window.addEventListener(
          'click',
          (e) => {
            if (e.isTrusted) {
              e.preventDefault()
              e.stopImmediatePropagation()
            }
          },
          true,
        )
      })
      contexts.push({ all, frame, f, inventory })
    }
    const fresh = contexts.flatMap((c) => c.inventory.rows)
    const linked = reconcile(src, fresh, requested)
    rows.splice(0, rows.length, ...linked)
    const targets = new Map()
    for (const q of rows) {
      if (!q.live) continue
      const [frame, id] = q.live.split(':').map(Number),
        scope = contexts.find((x) => x.frame === frame)
      const element = await scope.all.evaluateHandle((a, i) => a[i], id)
      const first = await element.evaluate(probe, false)
      if (!sameNode(q, first)) {
        q.reason = first.issue || 'changed'
        continue
      }
      const row = fresh.find((r) => r.id === q.live)
      if (!(await element.evaluate((e, t) => e.localName === t, row.tag))) {
        q.reason = 'changed'
        continue
      }
      targets.set(q.live, { element, q, scope, first })
    }
    async function record(t, mode, initial) {
      const { q, element } = t
      if (!sameNode(q, initial)) return false
      if (initial.animated) await sleep(cfg.motionWait ?? 260)
      const v = initial.animated ? await element.evaluate(probe, false) : initial
      if (mode === 'idle' && (v.hover || v.active || v.press)) return false
      if (!sameNode(q, v) || !v.point || v.animated) return false
      if (
        (mode === 'keyboard' && !v.keyboard) ||
        (mode === 'hover' && !v.hover) ||
        (mode === 'press' && !v.press) ||
        (mode === 'input' && v.valueEmpty !== false) ||
        (mode === 'clear' && v.valueEmpty !== true)
      )
        return false
      const box = await element.boundingBox()
      if (
        !box ||
        box.x < 0 ||
        box.y < 0 ||
        box.x + box.width > viewport.width ||
        box.y + box.height > viewport.height
      )
        return false
      const pad = Math.max(6, (parseFloat(v.css[4]) || 0) + (parseFloat(v.css[5]) || 0) + 2)
      const x = Math.max(0, Math.floor(box.x - pad)),
        y = Math.max(0, Math.floor(box.y - pad))
      const clip = {
        x,
        y,
        width: Math.min(viewport.width, Math.ceil(box.x + box.width + pad)) - x,
        height: Math.min(viewport.height, Math.ceil(box.y + box.height + pad)) - y,
      }
      const bytes = await page.screenshot({ clip, scale: 'css', caret: 'hide', timeout: 5500 })
      const after = await element.evaluate(probe, false)
      if (
        !sameNode(q, after) ||
        !after.point ||
        [
          'box',
          'css',
          'parent',
          'keyboard',
          'active',
          'press',
          'hover',
          'valueEmpty',
          'disabled',
        ].some((k) => json(v[k]) !== json(after[k]))
      )
        return false
      const name = q.node.replace(':', '-') + '-' + mode + '.png'
      fs.writeFileSync(path.join(shots, name), bytes, { flag: 'wx' })
      q.evidence[mode] = { ...v, clip, png: key + '/' + name, hash: hash(bytes), recovered }
      return true
    }
    async function keyboard() {
      const seen = new Map()
      for (let i = 0; i < targets.size + 12; i++) {
        await page.keyboard.press('Tab')
        let focus
        for (const c of contexts) {
          if (c.f.isDetached()) continue
          const id = await c.all
            .evaluate((a) => {
              let el = document.activeElement
              while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement
              return document.hasFocus() ? a.indexOf(el) : -1
            })
            .catch(() => -1)
          if (id >= 0) focus = targets.get(c.frame + ':' + id) || focus
        }
        if (!focus) continue
        const n = seen.get(focus) || 0
        seen.set(focus, n + 1)
        if (n >= 2) break
        if (!focus.q.evidence.keyboard)
          await record(focus, 'keyboard', await focus.element.evaluate(probe, false)).catch(
            () => {},
          )
      }
    }
    async function pointer(t) {
      const { q, element } = t,
        e = q.evidence
      let v = await element.evaluate(probe, true)
      if (!sameNode(q, v)) {
        q.reason = v.issue || 'changed'
        return
      }
      if (v.disabled) {
        q.reason = 'disabled-or-inert'
        return
      }
      if (!v.point) {
        q.reason = v.blocker ? 'covered' : 'outside'
        q.blocker = v.blocker
        return
      }
      q.reason = null
      if (!e.hover || !e.press) {
        const box = await element.boundingBox()
        if (!box) return
        const x = box.x + v.point[0] - v.box[0],
          y = box.y + v.point[1] - v.box[1]
        if (q.needs.includes('idle') && !e.idle && !v.active && !v.hover && !v.press)
          await record(t, 'idle', v)
        await page.mouse.move(x, y)
        v = await element.evaluate(probe, false)
        if (!sameNode(q, v) || !v.hover || !v.point) {
          q.reason = 'missed'
          return
        }
        if (!e.hover) await record(t, 'hover', v)
        if (
          cfg.press &&
          !e.press &&
          (await element.evaluate((el) => !el.matches('select,input[type=file]')))
        ) {
          const guard = await element.evaluate(probe, false)
          if (!guard.hover || !guard.point || !sameNode(q, guard)) return
          await page.mouse.down()
          try {
            await record(t, 'press', await element.evaluate(probe, false))
          } finally {
            await page.mouse.up()
          }
          if (
            cfg.escape &&
            (await element
              .evaluate((el) => el.getAttribute('aria-expanded') === 'true')
              .catch(() => false))
          )
            await page.keyboard.press('Escape')
        }
      }
      if (v.editor && cfg.sample && cfg.editable?.(context, q) && !e.input) {
        if (!(await element.evaluate((el) => !el.value))) return
        const sample = cfg.sample
        await element.fill(sample, { timeout: 1200 })
        if ((await element.inputValue()) === sample)
          await record(t, 'input', await element.evaluate(probe, false))
        await element.fill('', { timeout: 1200 })
        await record(t, 'clear', await element.evaluate(probe, false))
      }
    }
    if (!cfg.pointerFirst) await keyboard()
    // Defer edits and popup triggers. Their handlers may rebuild the rest of the page.
    const risk = (t) =>
      Number(!t.first.point) +
      Number(t.first.editor) * 8 +
      Number(t.q.role === 'combobox' || t.q.role === 'option') * 4
    const ordered = [...targets.values()].sort((a, b) => risk(a) - risk(b))
    for (const t of ordered)
      await pointer(t).catch((err) => (t.q.reason = err.message.slice(0, 100)))
    if (cfg.pointerFirst) await keyboard()
    if (
      cfg.escape &&
      rows.some((r) => ['covered', 'disabled-or-inert', 'detached'].includes(r.reason))
    ) {
      recovered = true
      await page.keyboard.press('Escape')
      await page.mouse.move(1, 1)
      await sleep(300)
      // Discard stale handles. Re-resolve by the original semantic identity only.
      const refreshed = []
      for (const c of contexts) {
        if (c.f.isDetached()) continue
        c.inventory = await c.f.evaluate(measure, {
          bindings,
          offset: [0, 0],
          frame: c.frame,
          fullStyles: false,
        })
        c.all = await c.f.evaluateHandle(tree)
        refreshed.push(...c.inventory.rows)
      }
      const retry = reconcile(src, refreshed, requested)
      targets.clear()
      ordered.length = 0
      for (const [i, newRow] of retry.entries()) {
        const q = rows[i]
        if (!newRow.live) continue
        const [frame, id] = newRow.live.split(':').map(Number),
          scope = contexts.find((c) => c.frame === frame)
        const element = await scope.all.evaluateHandle((a, i) => a[i], id)
        const first = await element.evaluate(probe, false)
        if (!sameNode(q, first)) continue
        q.recoveredNode = newRow.live
        const t = { element, q, scope, first }
        targets.set(newRow.live, t)
        ordered.push(t)
      }
      ordered.sort((a, b) => risk(a) - risk(b))
      await keyboard()
      for (const t of ordered)
        if (
          ['covered', 'missed', 'outside', 'disabled-or-inert', 'detached', 'changed'].includes(
            t.q.reason,
          )
        )
          await pointer(t).catch((err) => (t.q.reason = err.message.slice(0, 100)))
    }
  } catch (e) {
    for (const q of rows) q.error = String(e.message).slice(0, 180)
  } finally {
    await page.close()
  }
  return rows
}

export async function reach(planFile, dir, input, out) {
  const cfg = (await import(pathToFileURL(path.resolve(planFile)))).default
  if (cfg.isolated !== true || typeof cfg.setup !== 'function')
    throw Error('Require an explicitly isolated trusted setup')
  const m = contract(dir)
  const lines = fs
    .readFileSync(input, 'utf8')
    .replace(/^\uFEFF/, '')
    .trimEnd()
    .split(/\r?\n/)
  if (lines.shift() !== 'side\tscene\tnode\tkind\treason\tseen\tunseen\tpath')
    throw Error('Wrong coverage schema')
  const requested = lines
    .map((line) => {
      const [side, scene, node, kind, reason, seen, unseen, p] = line.split('\t')
      if (!p || !/^\d+:\d+$/.test(node)) throw Error('Invalid control')
      return {
        side,
        scene,
        node,
        kind,
        original: reason,
        seen,
        needs: unseen.split(',').filter(Boolean),
        path: p,
      }
    })
    .filter((q) => q.needs.length)
  unique(
    requested.map((q) => json([q.side, q.scene, q.node])),
    'control',
  )
  if (!requested.length) throw Error('Empty request')
  const group = new Map()
  for (const q of requested) {
    const jobs = m.results.filter(
      (r) => r.scene === q.scene && r.side === q.side && r.state === 'default',
    )
    if (jobs.length !== 1 || jobs[0].status !== 'captured' || !cfg.sides[q.side])
      throw Error('Unbound state')
    const j = jobs[0]
    if (!group.has(j)) group.set(j, [])
    group.get(j).push(q)
  }
  const work = [...group.entries()]
  mkdir(out)
  write(path.join(out, 'plan.json'), {
    planHash: m.planHash,
    request: hash(fs.readFileSync(input)),
    adapter: hash(fs.readFileSync(planFile)),
    count: requested.length,
    jobs: work.map(([j, v]) => [j.serial, j.digest, v.length]),
  })
  const b = await dependency('playwright-core').chromium.launch({ headless: true, ...cfg.launch })
  const result = []
  let cursor = 0
  async function worker() {
    while (cursor < work.length) {
      const pos = cursor++,
        [j, v] = work[pos]
      const rows = await runScene(b, cfg, dir, out, j, v)
      write(path.join(out, j.serial + '.json.gz'), rows)
      result[pos] = rows
    }
  }
  try {
    if (b.version() !== m.browser) throw Error('Browser changed')
    await Promise.all(Array.from({ length: Math.min(8, cfg.jobs || 2) }, worker))
  } finally {
    await b.close()
  }
  const table = [
    [
      'side',
      'scene',
      'node',
      'target',
      'reason',
      'original',
      'needed',
      'direct',
      'afterRecovery',
      'remaining',
      'blocker',
      'name',
    ],
  ]
  const summary = { total: 0, complete: 0, recovered: 0, partial: 0, unverified: 0, errors: 0 }
  for (const q of result.flat()) {
    const direct = [],
      after = []
    for (const [k, v] of Object.entries(q.evidence)) {
      if (hash(fs.readFileSync(path.join(out, v.png))) !== v.hash) throw Error('Changed proof')
      const list = v.recovered ? after : direct
      list.push(k)
      if (k === 'keyboard' && v.active && v.keyboard) list.push('focus')
    }
    const missing = q.needs.filter((k) => !direct.includes(k))
    const status = q.error ? 'error' : q.reason || (!missing.length ? 'reached' : 'partial')
    summary.total++
    if (q.error) summary.errors++
    if (after.length) summary.recovered++
    if (!q.error && !missing.length) summary.complete++
    else if (direct.length) summary.partial++
    else summary.unverified++
    table.push([
      q.side,
      q.scene,
      q.node,
      q.live,
      status,
      q.original,
      q.needs,
      direct,
      after,
      missing,
      q.blocker,
      q.label,
    ])
  }
  if (summary.total !== requested.length) throw Error('Lost controls')
  tsv(path.join(out, 'controls.tsv'), table)
  write(path.join(out, 'summary.json'), summary)
  console.log(json(summary))
  return summary.complete === summary.total ? 0 : 2
}
