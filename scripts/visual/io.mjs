import fs from 'node:fs'
import path from 'node:path'
import { gzipSync, gunzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
export const hash = (v) => createHash('sha256').update(v).digest('hex')
export const jsonHash = (v) => hash(JSON.stringify(v))
export const safe = (s) => {
  if (
    typeof s !== 'string' ||
    !s.length ||
    s.length > 160 ||
    /[\\/\0]/.test(s) ||
    s === '.' ||
    s === '..'
  )
    throw Error('Invalid identifier ' + s)
  return s
}
export function write(p, o) {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  let data = JSON.stringify(o)
  fs.writeFileSync(p, p.endsWith('.gz') ? gzipSync(data, { level: 2 }) : data, { flag: 'wx' })
}
export function read(p, digest) {
  const b = fs.readFileSync(p)
  if (digest && hash(b) !== digest) throw Error('Changed evidence: ' + p)
  return JSON.parse(p.endsWith('.gz') ? gunzipSync(b) : b)
}
export function unique(arr, name) {
  if (new Set(arr).size !== arr.length) throw Error('Duplicate ' + name)
}
export function mkdir(p) {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.mkdirSync(p)
}
export function tsv(p, rows) {
  fs.writeFileSync(
    p,
    '\ufeff' +
      rows
        .map((r) =>
          r
            .map((v) => {
              const x = typeof v === 'string' ? v : (JSON.stringify(v) ?? '')
              return (/^[=+@-]/.test(x) ? "'" : '') + x.replace(/[\t\r\n]/g, ' ')
            })
            .join('\t'),
        )
        .join('\n'),
    { flag: 'wx' },
  )
}
