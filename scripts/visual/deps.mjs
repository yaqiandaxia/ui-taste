import { createRequire } from 'node:module'
import { resolve } from 'node:path'
export function dependency(name) {
  const local = createRequire(import.meta.url),
    project = createRequire(resolve('package.json'))
  for (const from of [local, project]) {
    try {
      return from(name)
    } catch (e) {
      if (e.code !== 'MODULE_NOT_FOUND') throw e
    }
  }
  throw Error(
    'Missing ' +
      name +
      '. Install the dependencies in scripts/visual or run from your project with the same dependencies.',
  )
}
