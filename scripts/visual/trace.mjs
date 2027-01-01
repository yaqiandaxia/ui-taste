import path from 'node:path'
import fs from 'node:fs'
import { hash, safe, unique } from './io.mjs'

// Sample in the owning browsing context. Motion timestamps stay in that context's clock.
function begin({ targets, duration }) {
  const key = Symbol.for('ui.review.trace')
  const series = []
  const start = performance.now()
  const measure = () => {
    const frame = {}
    for (const [name, spec] of Object.entries(targets)) {
      const { css, pseudo } = typeof spec === 'string' ? { css: spec } : spec
      frame[name] = Array.from(document.querySelectorAll(css), (el) => {
        const s = getComputedStyle(el, pseudo)
        const m = new DOMMatrixReadOnly(s.transform === 'none' ? undefined : s.transform)
        const r = el.getBoundingClientRect()
        const left = pseudo ? r.x + parseFloat(s.left) + m.e : r.x
        const top = pseudo ? r.y + parseFloat(s.top) + m.f : r.y
        const width = pseudo ? parseFloat(s.width) : r.width,
          height = pseudo ? parseFloat(s.height) : r.height
        // A transformed ancestor can move the viewport box without moving the track.
        const localX = pseudo
          ? parseFloat(s.left) + m.e + width / 2
          : el.offsetLeft + m.e + el.offsetWidth / 2
        const localY = pseudo
          ? parseFloat(s.top) + m.f + height / 2
          : el.offsetTop + m.f + el.offsetHeight / 2
        return {
          localX,
          localY,
          x: left,
          y: top,
          cx: left + width / 2,
          cy: top + height / 2,
          width,
          height,
          scaleX: Math.hypot(m.a, m.b),
          scaleY: Math.hypot(m.c, m.d),
          angle: (Math.atan2(m.b, m.a) * 180) / Math.PI,
          opacity: Number(s.opacity),
          transform: s.transform,
          filter: s.filter,
          backdrop: s.backdropFilter,
          clip: s.clipPath,
          mask: s.maskImage,
          background: s.backgroundImage,
          shadow: s.boxShadow,
          transition: s.transition,
        }
      })
    }
    return frame
  }
  const token = { series, measure }
  globalThis[key] = token
  function sample() {
    if (globalThis[key] !== token) return
    const ms = performance.now() - start
    series.push({ ms, values: measure() })
    if (ms < duration) requestAnimationFrame(sample)
  }
  sample()
}
export async function trace(page, config, dir, prefix) {
  const { root, targets, steps } = config
  if (!root || !Object.keys(targets || {}).length || !steps?.length) throw Error('Empty trace plan')
  unique(
    steps.map((s) => safe(s.id)),
    'trace step',
  )
  const hosts = []
  for (const f of page.frames()) {
    const candidate = f.locator(root)
    if ((await candidate.count()) > 1) throw Error('Ambiguous trace root')
    if ((await candidate.count()) && (await candidate.isVisible())) hosts.push([f, candidate])
  }
  if (hosts.length !== 1) throw Error('Need one visible trace root')
  const [frame, anchor] = hosts[0]
  let held = false
  const out = []
  try {
    for (const [i, step] of steps.entries()) {
      const duration = step.ms ?? 500
      if (!Number.isFinite(duration) || duration < 0 || duration > 60000)
        throw Error('Invalid trace duration')
      const box = await anchor.boundingBox()
      if (!box) throw Error('Trace root lost')
      await frame.evaluate(begin, { targets, duration })
      if (step.move) await page.mouse.move(box.x + step.move[0], box.y + step.move[1])
      if (step.button === 'down') {
        await page.mouse.down()
        held = true
      } else if (step.button === 'up') {
        await page.mouse.up()
        held = false
      } else if (step.button) throw Error('Unsupported pointer action')
      await page.waitForTimeout(duration)
      const data = await frame.evaluate(() => {
        const key = Symbol.for('ui.review.trace'),
          o = globalThis[key]
        delete globalThis[key]
        return { series: o.series, end: o.measure() }
      })
      const png = prefix + '-trace-' + i + '.png'
      const bytes = await page.screenshot({ scale: 'css', caret: 'hide', timeout: 6500 })
      fs.writeFileSync(path.join(dir, png), bytes, { flag: 'wx' })
      out.push({ id: step.id, box, duration, png, digest: hash(bytes), ...data })
    }
  } finally {
    if (held) await page.mouse.up()
  }
  return out
}
