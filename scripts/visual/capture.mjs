import { expandSweep, exercise } from './sweep.mjs'
import { trace } from './trace.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { dependency } from './deps.mjs'
import { measure } from './measure.mjs'
import { positions, markMotion } from './stability.mjs'
import { read, write, safe, unique, mkdir, hash, jsonHash } from './io.mjs'
const pause = (t) => new Promise((r) => setTimeout(r, t))
const select = (v, ctx) =>
  typeof v === 'object' &&
  v !== null &&
  !Array.isArray(v) &&
  ('reference' in v || 'implementation' in v)
    ? (v[ctx.side] ?? v[ctx.role])
    : v
function locator(page, step, ctx) {
  const spec = select(step.target, ctx)
  if (!spec) throw Error('Missing target')
  let scope = step.frame ? page.frameLocator(select(step.frame, ctx)) : page
  let el =
    typeof spec === 'string'
      ? scope.locator(spec)
      : spec.role
        ? scope.getByRole(spec.role, { name: spec.name, exact: true })
        : scope.getByText(spec.text, { exact: true })
  return step.nth != null ? el.nth(step.nth) : el
}
async function act(page, step, ctx) {
  if (typeof step === 'function') return step(page, ctx)
  const stepType = step.action
  if (stepType === 'wait') return pause(step.ms)
  if (stepType === 'reduced')
    return page.emulateMedia({ reducedMotion: step.value === false ? 'no-preference' : 'reduce' })
  if (stepType === 'key') return page.keyboard.press(step.key)
  if (stepType === 'release') return page.mouse.up()
  if (stepType === 'move') return page.mouse.move(step.x, step.y)
  const el = locator(page, step, ctx)
  if (stepType === 'visible') return el.waitFor({ state: 'visible' })
  if (stepType === 'hidden') return el.waitFor({ state: 'hidden' })
  if (stepType === 'click') return el.click()
  if (stepType === 'fill') return el.fill(step.value)
  if (stepType === 'scroll') return el.scrollIntoViewIfNeeded()
  if (stepType === 'hover') return el.hover()
  if (stepType === 'press') {
    await el.hover()
    await page.mouse.down()
    if (!(await el.evaluate((e) => e.matches(CSS.escape(e.localName) + ':active'))))
      throw Error('Press did not reach target')
    return
  }
  if (stepType === 'tab') {
    for (let i = 0; i < (step.max || 40); i++) {
      await page.keyboard.press(step.reverse ? 'Shift+Tab' : 'Tab')
      if (
        (await el.count()) === 1 &&
        (await el.evaluate(
          (e) => e === e.getRootNode().activeElement && e.matches(':focus-visible'),
        ))
      )
        return
    }
    throw Error('No keyboard focus on ' + JSON.stringify(step.target))
  }
  if (stepType === 'assert') {
    const ok = await el.evaluate((e, prop) => e.matches(prop), step.selector)
    if (!ok) throw Error('Assertion failed: ' + step.selector)
    return
  }
  throw Error('Unsupported action ' + stepType)
}
async function settle(page, ms) {
  for (const f of page.frames()) {
    if (
      !(await f.evaluate(() =>
        Promise.race([
          Promise.all([
            document.fonts.ready,
            ...[...document.images]
              .filter((i) => i.loading !== 'lazy' && !i.complete)
              .map((i) => i.decode().catch(() => {})),
          ]).then(() => true),
          new Promise((r) => setTimeout(() => r(false), 2500)),
        ]),
      ))
    )
      throw Error('Fonts or images not ready')
  }
  const until = Date.now() + ms
  let prev,
    stable = 0
  while (Date.now() < until) {
    const signatures = await Promise.all(
      page.frames().map((f) =>
        f.evaluate(() => {
          const running = document
            .getAnimations()
            .some(
              (a) =>
                a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime),
            )
          if (running) return null
          return JSON.stringify([
            document.body?.innerText,
            document.body?.scrollHeight,
            ...[
              ...document.querySelectorAll('button, input, [role], h1, h2, table, dialog, iframe'),
            ].map((e) => {
              const r = e.getBoundingClientRect()
              return [r.x, r.y, r.width, r.height]
            }),
          ])
        }),
      ),
    )
    const token = signatures.includes(null) ? null : JSON.stringify(signatures)
    stable = token && token === prev ? stable + 1 : 0
    if (stable >= 2) return true
    prev = token
    await pause(85)
  }
  return false
}
// Explore only opted-in targets. A release can activate a button, so it is never inferred.
function expand(sc) {
  const states = [...(sc.states || [{ id: 'default' }])]
  for (const item of sc.explore || []) {
    if (!item.target || !Array.isArray(item.states))
      throw Error('An exploration needs a target and states')
    const { target, nth, frame } = item
    for (const name of item.states) {
      const step = { target, nth, frame }
      let ops
      if (name === 'focus') ops = [{ ...step, action: 'tab', max: item.max }]
      else if (name === 'hover' || name === 'press') ops = [{ ...step, action: name }]
      else if (name === 'reduced') ops = [{ action: 'reduced' }, { ...step, action: 'visible' }]
      else if (name === 'disabled')
        ops = [{ ...step, action: 'assert', selector: ':disabled,[aria-disabled=true]' }]
      else if (name === 'selected')
        ops = [
          {
            ...step,
            action: 'assert',
            selector:
              ':checked,[aria-selected=true],[aria-checked=true],[aria-current]:not([aria-current=false])',
          },
        ]
      else throw Error('Unsupported exploration state: ' + name)
      states.push({ id: safe(item.id) + '-' + name, steps: [...(item.setup || []), ...ops] })
    }
  }
  states.push(...expandSweep(sc.sweep))
  return { ...sc, states }
}
function spec(plan) {
  const out = []
  for (const sc of plan.scenes) {
    safe(sc.id)
    const states = sc.states || [{ id: 'default' }]
    unique(
      states.map((s) => safe(s.id)),
      'state',
    )
    if (!states.some((s) => s.id === 'default')) throw Error('Every scene needs default')
    for (const state of states)
      out.push({
        scene: sc.id,
        state: state.id,
        viewport: state.viewport || sc.viewport || plan.viewport || { width: 1440, height: 900 },
        sweep: state.sweep,
        trace: state.trace ?? sc.trace,
        names: Object.keys({ ...sc.bind, ...state.bind }),
        actions: (state.sweep?.mode === 'keyboard' ? [{action:'tab'}] : state.steps || []).map((s) => (typeof s === 'function' ? 'hook' : s.action)),
        required: state.required ?? sc.required ?? [],
      })
  }
  unique(
    plan.scenes.map((s) => s.id),
    'scene',
  )
  if (!out.length) throw Error('Empty plan')
  return out
}
export async function captureOne(browser, plan, job, dir) {
  const { side, scene, state, viewport, serial } = job
  const sc = plan.scenes.find((s) => s.id === scene),
    phase = sc.states?.find((s) => s.id === state) || {}
  const cfg = plan.sides[side],
    ctx = { ...job, role: side === plan.reference ? 'reference' : 'implementation', config: cfg }
  const resources = [],
    events = [],
    warnings = [],
    frames = []
  const context = await browser.newContext({
    locale: plan.locale || 'en-US',
    timezoneId: plan.timezone || 'UTC',
    colorScheme: 'light',
    deviceScaleFactor: 1,
    ...plan.context,
    viewport,
    serviceWorkers: 'block',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(plan.timeout || 8000)
  const result = { serial, side, scene, state, viewport, status: 'blocked', warnings }
  const prefix = String(serial).padStart(5, '0')
  let sweep, readSweep
  const tasks = []
  page.on('response', (res) => {
    const type = res.request().resourceType()
    if (!['document', 'stylesheet', 'script', 'font'].includes(type)) return
    const u = new URL(res.url())
    if (!['file:', 'https:', 'http:'].includes(u.protocol)) return
    const row = { type, url: u.origin + u.pathname, status: res.status() }
    resources.push(row)
    tasks.push(
      res
        .body()
        .then((b) => (row.sha256 = hash(b)))
        .catch(() => (row.unreadable = true)),
    )
  })
  page.on('pageerror', (e) => warnings.push(e.message.slice(0, 180)))
  await page.exposeFunction('__visualAuditEvent', (e) => {
    if (events.length < 2000) events.push(e)
  })
  await page.addInitScript(() => {
    for (const type of [
      'click',
      'focusin',
      'change',
      'animationstart',
      'transitionstart',
      'animationend',
      'transitionend',
    ])
      document.addEventListener(
        type,
        (e) => {
          const el = e.target
          window.__visualAuditEvent({
            type,
            tag: el.tagName,
            id: el.id,
            time: performance.now(),
            property: e.propertyName || e.animationName,
            elapsed: e.elapsedTime,
            pseudo: e.pseudoElement,
          })
        },
        true,
      )
  })
  try {
    if (cfg.setup) await cfg.setup(page, ctx)
    const url = select(sc.url, ctx) || cfg.url
    if (url) await page.goto(url, { waitUntil: 'domcontentloaded' })
    if (plan.prepare) await plan.prepare(page, ctx)
    if (sc.prepare) await sc.prepare(page, ctx)
    for (const step of [...(sc.steps || []), ...(phase.steps || [])]) await act(page, step, ctx)
    readSweep = phase.sweep
      ? await exercise(page, phase.sweep, select(phase.sweep.target, ctx))
      : null
    let stable = false
    if (phase.atMs != null) {
      await pause(phase.atMs)
      result.sampledAtMs = phase.atMs
    } else stable = await settle(page, plan.settleTimeout || 1800)
    if (!stable && phase.atMs == null && plan.requireStatic) throw Error('Page still moving')
    result.stable = stable
    if (!stable && phase.atMs == null)
      warnings.push('Continuous or late changes; verify moving nodes separately')
    for (const assertion of [...(sc.expect || []), ...(phase.expect || [])])
      await act(page, assertion, ctx)
    const bindings = Object.fromEntries(
      Object.entries({ ...sc.bind, ...phase.bind }).map(([k, v]) => [safe(k), select(v, ctx)]),
    )
    const frameList = page.frames()
    for (const [i, f] of frameList.entries()) {
      let offset = [0, 0]
      if (i) {
        const el = await f.frameElement(),
          b = await el.boundingBox()
        if (!b || !b.width || !b.height) continue
        const border = await el.evaluate((e) => [e.clientLeft, e.clientTop])
        offset = [b.x + border[0], b.y + border[1]]
        const size = await f.evaluate(() => [innerWidth, innerHeight])
        if (
          Math.abs(size[0] + 2 * border[0] - b.width) > 1 ||
          Math.abs(size[1] + 2 * border[1] - b.height) > 1
        )
          warnings.push('Transformed frame; verify coordinates: ' + i)
      }
      const sample = phase.atMs == null && (!stable || plan.detectMotion !== false)
      const passes = []
      if (sample) {
        passes.push(await f.evaluate(positions))
        await pause(70)
        passes.push(await f.evaluate(positions))
        await pause(70)
      }
      const frame = await f.evaluate(measure, {
        bindings,
        offset,
        frame: i,
        fullStyles: plan.fullStyles !== false,
      })
      if (sample) {
        passes.push(await f.evaluate(positions))
        result.moving = (result.moving || 0) + markMotion(frame, passes)
        if (!stable && !frame.motionSamples.length) {
          const signatures = passes.map(jsonHash)
          frame.lateStable = new Set(signatures).size === 1
          frame.lateSamples = signatures
        }
      }
      frames.push(frame)
    }
    const counts = {}
    for (const f of frames)
      for (const [k, v] of Object.entries(f.targets)) counts[k] = (counts[k] || 0) + v
    const keyed = frames.flatMap((f) =>
      f.rows.flatMap((row) => row.aliases.filter((id) => id.includes('[key='))),
    )
    unique(keyed, 'bound row key')
    const required = select(phase.required ?? sc.required ?? [], ctx)
    for (const k of required) {
      const n = counts[k] || 0
      if (n === 0 || (n > 1 && !bindings[k]?.repeat))
        throw Error('Required anchor ' + k + ': ' + n + ' visible matches')
    }
    if (!frames.some((f) => f.rows.length)) throw Error('Empty inventory')
    await Promise.all(tasks)
    if (
      cfg.documentHash &&
      !resources.some((r) => r.type === 'document' && r.sha256 === cfg.documentHash)
    )
      throw Error('Document fingerprint mismatch')
    if (cfg.verify) await cfg.verify({ page, resources, frames, ctx })
    if (!stable && phase.atMs == null && !result.moving) {
      if (!frames.every((f) => f.lateStable))
        throw Error('Stability could not be established or localized')
      result.stable = true
      warnings.push('All frame-local samples converged after readiness timeout')
    }
    if (result.moving && plan.requireStatic) throw Error('Moving nodes detected')
    if (readSweep) sweep = await readSweep()
    result.status = 'captured'
  } catch (e) {
    result.error = String(e.message || e).slice(0, 350)
  }
  try {
    const png = await page.screenshot({ timeout: 6500, scale: 'css', caret: 'hide' })
    result.png = prefix + '.png'
    result.imageHash = hash(png)
    fs.writeFileSync(path.join(dir, result.png), png, { flag: 'wx' })
    const recipe = select(phase.trace ?? sc.trace, ctx)
    let samples
    if (recipe && result.status === 'captured') {
      try {
        samples = await trace(page, recipe, dir, prefix)
      } catch (error) {
        result.status = 'blocked'
        result.error = 'Trace: ' + String(error.message).slice(0, 300)
      }
    }
    if (sweep && result.status === 'captured') {
      try {
        if (jsonHash(await readSweep()) !== jsonHash(sweep))
          throw Error('State drift during screenshot')
      } catch (e) {
        result.status = 'blocked'
        result.error = e.message.slice(0, 200)
      }
    }
    const raw = { ...result, frames, events, resources, samples, sweep }
    result.raw = prefix + '.json.gz'
    write(path.join(dir, result.raw), raw)
    result.digest = hash(fs.readFileSync(path.join(dir, result.raw)))
  } finally {
    await context.close()
  }
  return result
}
export async function capture(file, dir, prior) {
  const full = path.resolve(file),
    url = pathToFileURL(full)
  const input = full.endsWith('.json') ? read(full) : (await import(url)).default
  const plan = { ...input, scenes: input.scenes.map(expand) }
  const scenes = spec(plan),
    sides = Object.keys(plan.sides)
  if (!sides.includes(plan.reference) || sides.length < 2)
    throw Error('Need reference and at least one implementation')
  const jobs = []
  for (const side of sides)
    for (const job of scenes) {
      const sc = plan.scenes.find((s) => s.id === job.scene)
      if (!sc.sides || sc.sides.includes(side))
        jobs.push({ ...job, side: safe(side), serial: jobs.length })
    }
  for (const s of scenes) {
    const present = jobs.filter((j) => j.scene === s.scene && j.state === s.state)
    if (!present.some((j) => j.side === plan.reference) || present.length < 2)
      throw Error('Missing side: ' + s.scene)
  }
  const sources = [
    full,
    ...(plan.inputs || []).map((f) => path.resolve(path.dirname(full), f)),
  ].map((f) => ({ name: path.basename(f), sha256: hash(fs.readFileSync(f)) }))
  const contract = {
    schema: 1,
    reference: plan.reference,
    sides,
    scenes,
    jobs,
    sources,
    context: plan.context,
    locale: plan.locale,
    timezone: plan.timezone,
  }
  let previous
  const engine = jsonHash(
    ['measure.mjs', 'stability.mjs', 'trace.mjs', 'capture.mjs', 'sweep.mjs'].map((name) =>
      hash(fs.readFileSync(new URL(name, import.meta.url))),
    ),
  )
  if (prior) {
    const { contract: loadContract } = await import('./compare.mjs')
    previous = loadContract(prior)
    if (previous.planHash !== jsonHash(contract) || previous.engine !== engine)
      throw Error('Recovery needs identical scene plan, inputs and measurement engine')
    for (const side of sides)
      if (!plan.sides[side].documentHash)
        throw Error('Recovery requires immutable source fingerprints on every side')
  }
  mkdir(dir)
  write(path.join(dir, 'plan.json'), contract)
  const api = dependency('playwright-core')
  const browser = await api.chromium.launch({ headless: true, ...plan.launch })
  const results = []
  let cursor = 0
  try {
    if (previous && previous.browser !== browser.version()) throw Error('Browser changed')
    async function worker() {
      while (cursor < jobs.length) {
        const job = jobs[cursor++]
        let r
        try {
          const old = previous?.results[job.serial]
          if (old?.status === 'captured') {
            const data = read(path.join(prior, safe(old.raw)), old.digest)
            if (
              data.serial !== job.serial ||
              data.imageHash !== old.imageHash ||
              !data.resources.some(
                (row) =>
                  row.type === 'document' && row.sha256 === plan.sides[job.side].documentHash,
              )
            )
              throw Error('Cached document version mismatch')
            const png = fs.readFileSync(path.join(prior, safe(old.png)))
            if (hash(png) !== old.imageHash) throw Error('Cached screenshot changed')
            fs.copyFileSync(
              path.join(prior, old.raw),
              path.join(dir, old.raw),
              fs.constants.COPYFILE_EXCL,
            )
            fs.writeFileSync(path.join(dir, old.png), png, { flag: 'wx' })
            for (const step of data.samples || []) {
              const image = fs.readFileSync(path.join(prior, safe(step.png)))
              if (hash(image) !== step.digest) throw Error('Cached trace changed')
              fs.writeFileSync(path.join(dir, step.png), image, { flag: 'wx' })
            }
            r = { ...old, reusedFrom: old.digest }
          } else r = await captureOne(browser, plan, job, dir)
        } catch (e) {
          r = { ...job, status: 'blocked', error: String(e.message).slice(0, 260) }
        }
        results[job.serial] = r
        write(path.join(dir, 'receipts', job.serial + '.json'), r)
        if (r.status !== 'captured') console.error(r.side, r.scene, r.state, r.error)
      }
    }
    await Promise.all(Array.from({ length: Math.min(12, Math.max(1, plan.jobs || 2)) }, worker))

    write(path.join(dir, 'manifest.json'), {
      ...contract,
      planHash: jsonHash(contract),
      browser: browser.version(),
      engine,
      captureEngine: hash(fs.readFileSync(new URL('capture.mjs', import.meta.url))),
      results,
    })
  } finally {
    await browser.close()
  }
  const blocked = results.filter((r) => r.status !== 'captured').length
  console.log(JSON.stringify({ planned: jobs.length, blocked }))
  return blocked || results.some((r) => r.moving) ? 2 : 0
}
