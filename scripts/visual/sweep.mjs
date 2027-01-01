// Every state is a separate capture job. Input is opt-in, never inferred from the DOM.
import { safe } from './io.mjs'
export function expandSweep(items = []) {
  return items.flatMap((item) => {
    const { id, target, sample } = item
    safe(id)
    if (!target) throw Error('Missing sweep locator')
    const modes = ['idle', 'hover', 'focus']
    if (item.keyboard) modes.push('keyboard')
    if (sample !== undefined) {
      if (typeof sample !== 'string' || !sample.trim()) throw Error('Invalid sweep input')
      modes.push('input', 'clear')
    }
    return modes.map((mode) => ({ id: safe(id + '-' + mode), sweep: { id, mode, target, sample } }))
  })
}
export async function exercise(page, spec, selector) {
  const matches = page.locator(selector).filter({ visible: true })
  await matches.first().waitFor()
  if ((await matches.count()) !== 1) throw Error('Expected one visible target: ' + spec.id)
  const handle = await matches.elementHandle()
  await handle.scrollIntoViewIfNeeded()
  const box = await handle.boundingBox()
  if (!box) throw Error('Missing control bounds')
  const viewport = page.viewportSize()
  const outside = [
    [1, 1],
    [viewport.width - 2, 1],
    [1, viewport.height - 2],
    [viewport.width - 2, viewport.height - 2],
  ].find(([x, y]) => x < box.x || y < box.y || x >= box.x + box.width || y >= box.y + box.height)
  if (!outside) throw Error('Cannot isolate hover')
  await page.mouse.move(...outside)
  const { mode, sample } = spec
  if (mode === 'hover') await handle.hover()
  else if (mode === 'keyboard') {
    // Start from actual page focus. Never focus the node being tested directly.
    let reached = false
    for (let i = 0; i < 120; i++) {
      await page.keyboard.press('Tab')
      if (
        await handle.evaluate(
          (el) =>
            el === el.getRootNode().activeElement &&
            el.matches(':focus-visible') &&
            el.ownerDocument.hasFocus(),
        )
      ) {
        reached = true
        break
      }
    }
    if (!reached) throw Error('Tab did not reach ' + spec.id)
    await handle.scrollIntoViewIfNeeded()
    await page.mouse.move(...outside)
  } else if (mode !== 'idle') {
    await handle.focus()
    if (mode === 'input' || mode === 'clear') {
      if (
        !(await handle.evaluate(
          (el) =>
            el.matches('textarea,input:is(:not([type]),[type=text],[type=search])') &&
            !el.readOnly &&
            !el.disabled,
        ))
      )
        throw Error('Unsupported or inactive field')
      await handle.fill(sample)
      if ((await handle.inputValue()) !== sample) throw Error('Input not reached')
      if (mode === 'clear') await handle.fill('')
    }
  }
  return async () => {
    if (
      (await matches.count()) !== 1 ||
      !(await matches.evaluate((el, original) => el === original, handle))
    )
      throw Error('Sweep target replaced')
    return handle.evaluate((el, { id, mode, sample }) => {
      const hovered = el.matches(CSS.escape(el.localName) + ':hover'),
        focused = el.matches(':focus')
      if (
        !el.isConnected ||
        hovered !== (mode === 'hover') ||
        focused !== ['input', 'clear', 'focus', 'keyboard'].includes(mode) ||
        (mode === 'keyboard' &&
          (!el.matches(':focus-visible') ||
            el !== el.getRootNode().activeElement ||
            !el.ownerDocument.hasFocus()))
      )
        throw Error('Wrong interactive state: ' + mode)
      if ((mode === 'input' && el.value !== sample) || (mode === 'clear' && el.value !== ''))
        throw Error('Field value changed')
      const r = el.getBoundingClientRect()
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      if (!hit || !el.contains(hit)) throw Error('Occluded control')
      const describe = (node) => {
        const c = getComputedStyle(node),
          b = node.getBoundingClientRect()
        return {
          x: b.x,
          y: b.y,
          width: b.width,
          height: b.height,
          color: c.color,
          background: c.backgroundColor,
          border: c.border,
          borderRadius: c.borderRadius,
          boxShadow: c.boxShadow,
          padding: c.padding,
          outline: c.outline,
          outlineOffset: c.outlineOffset,
          transition: c.transition,
          transform: c.transform,
          font: c.font,
          letterSpacing: c.letterSpacing,
          opacity: c.opacity,
        }
      }
      const painted = (node) => {
        const c = getComputedStyle(node)
        return c.borderWidth.split(' ').some((x) => parseFloat(x) > 0) || c.boxShadow !== 'none'
      }
      let owner = el
      if (el.matches('input,textarea,select') && !painted(el)) {
        for (let p = el.parentElement; p && p.matches('div,span,label'); p = p.parentElement) {
          if ([...p.querySelectorAll('input:not([type=hidden]),textarea,select')].length !== 1)
            break
          if (painted(p)) {
            owner = p
            break
          }
        }
      }
      const values = {}
      for (const [part, node] of [
        ['element', el],
        ['frame', owner],
      ]) {
        for (const [k, v] of Object.entries(describe(node))) values[part + '.' + k] = v
      }
      if (el.hasAttribute('placeholder')) {
        const c = getComputedStyle(el, '::placeholder')
        values['placeholder.color'] = c.color
        values['placeholder.opacity'] = c.opacity
        values['placeholder.shown'] = el.matches(':placeholder-shown')
      }
      values['state.hover'] = hovered
      values['state.focus'] = focused
      values['state.focusVisible'] = el.matches(':focus-visible')
      return { id, mode, values, element: el.localName, frame: owner.localName }
    }, spec)
  }
}
