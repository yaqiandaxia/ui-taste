#!/usr/bin/env node
import { resolveNodes } from './resolve.mjs'
import { structure } from './structure.mjs'
import { channels } from './channels.mjs'
import { mapSources } from './source-map.mjs'
import { attribute } from './attribute.mjs'
import { report } from './report.mjs'
import { strict } from './strict.mjs'
import path from 'node:path'
import { capture } from './capture.mjs'
import { compare, regression, contract } from './compare.mjs'
import { safe } from './io.mjs'
const [command, ...args] = process.argv.slice(2)
const help =
  'reach ADAPTER RUN COVERAGE OUT | resolve RUN OUT SIDE [SUBSET] | structure CONFIG OUT | channels RUN OUT SIDE [both|visual|structure] | source CONFIG OUT | capture PLAN RUN | recover PLAN PRIOR NEW | compare RUN OUT SIDE | attribute REPORT OUT [DECISIONS] | report RUN SIDE OUT | strict RUN OUT SIDE | regress BEFORE AFTER OUT | run PLAN RUN | verify PLAN RUN'
async function main() {
  if (command === '--help' || command === 'help') {
    console.log(help)
    return 0
  }
  if (command === 'reach' && args.length === 4) {
    const { reach } = await import('./reach.mjs')
    return reach(...args)
  }
  if (command === 'resolve' && [3, 4].includes(args.length)) return resolveNodes(...args)
  if (command === 'verify' && args.length === 2) {
    const code = await capture(...args),
      dir = args[1],
      m = contract(dir)
    const results = {}
    for (const side of m.sides.filter((s) => s !== m.reference)) {
      const id = safe(side)
      results[id] = {
        comparison: compare(dir, path.join(dir, 'reports', id), side),
        channels: channels(dir, path.join(dir, 'channels', id), side),
      }
    }
    return Math.max(code, ...Object.values(results).map((r) => r.channels))
  }
  if (command === 'channels' && [3, 4].includes(args.length)) return channels(...args)
  if (command === 'structure' && args.length === 2) return structure(...args)
  if (command === 'source' && args.length === 2) return mapSources(...args)
  if (command === 'capture' && args.length === 2) return capture(...args)
  if (command === 'recover' && args.length === 3) return capture(args[0], args[2], args[1])
  if (command === 'strict' && args.length === 3) {
    strict(...args)
    return 0
  }
  if (command === 'attribute' && [2, 3].includes(args.length)) return attribute(...args)
  if (command === 'report' && args.length === 3) return report(...args)
  if (command === 'compare' && args.length === 3) return compare(...args)
  if (command === 'regress' && args.length === 3) return regression(...args)
  if (command === 'run' && args.length === 2) {
    let code = await capture(...args)
    const dir = args[1],
      m = contract(dir)
    for (const side of m.sides.filter((s) => s !== m.reference))
      code = Math.max(code, compare(dir, path.join(dir, 'reports', safe(side)), side))
    return code
  }
  throw Error(help)
}
try {
  process.exitCode = await main()
} catch (e) {
  console.error(e.stack)
  process.exitCode = 3
}
