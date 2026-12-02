import test from 'node:test'
import assert from 'node:assert/strict'
import { diffDatabases, escapeCell, renderFittingReport, renderReport } from '../scripts/diff-report.mjs'

const oldDb = {
  models: {
    keep: { b: 'Acme', m: 'Keep' },
    gone: { b: 'Acme', m: 'Gone' },
    moved: { b: 'Acme', m: 'Moved' },
    spec: { b: 'Acme', m: 'Spec' },
    renamed: { b: 'Acme', m: 'OLD_NAME' }
  },
  codenames: { keep: { b: 'Acme', m: 'Keep' } }
}
const newDb = {
  models: {
    keep: { b: 'Acme', m: 'Keep' },
    moved: { b: 'Other', m: 'Moved' },
    spec: { b: 'Acme', m: 'Spec', d: '2024-01-01', c: { name: 'Chip', cores: 8, freq: 2 }, y: { ram: 4096, rom: 64 } },
    renamed: { b: 'Acme', m: 'New name', a: 1 },
    fresh: { b: 'Acme', m: 'Fresh | `device`' }
  },
  codenames: { keep: { b: 'Acme', m: 'Keep' } }
}

test('diffDatabases tells added, removed and changed keys apart', () => {
  const { models, codenames } = diffDatabases(oldDb, newDb)
  assert.deepEqual(models.added.map((e) => e.key), ['fresh'])
  assert.deepEqual(models.removed.map((e) => e.key), ['gone'])
  assert.deepEqual(models.changed.map((e) => [e.key, e.fields]), [
    ['moved', ['b']],
    ['spec', ['c', 'd', 'y']],
    ['renamed', ['a', 'm']]
  ])
  assert.equal(models.oldCount, 5)
  assert.equal(models.newCount, 5)
  assert.deepEqual([codenames.added, codenames.removed, codenames.changed], [[], [], []])
})

test('the report groups the changes and keeps device names from breaking markdown', () => {
  const report = renderReport(diffDatabases(oldDb, newDb))
  assert.match(report, /\| models \| 5 \| 5 \| 1 \| 1 \| 3 \|/)
  assert.match(report, /<summary>Brand reassigned \(1\)<\/summary>[\s\S]*brand: Acme → Other/)
  assert.match(report, /<summary>Specs added \(1\)<\/summary>[\s\S]*chipset: — → Chip \(8 cores, 2 GHz\)/)
  assert.match(report, /<summary>Name changed \(1\)<\/summary>[\s\S]*name: OLD&#95;NAME → New name/)
  assert.doesNotMatch(report, /Fresh \| /)
  assert.match(report, /Fresh &#124; &#96;device&#96;/)
  assert.equal(escapeCell('a\nb<c>'), 'a b&#60;c&#62;')
})

test('an identical database yields a report saying nothing changed', () => {
  assert.match(renderReport(diffDatabases(newDb, newDb)), /No entries were added, removed or changed/)
})

test('a mass removal is flagged as a likely broken source', () => {
  const report = renderReport(diffDatabases(oldDb, { models: { keep: oldDb.models.keep }, codenames: oldDb.codenames }))
  assert.match(report, /\[!WARNING\][\s\S]*models\*\* lost 4 of 5 keys/)
})

test('long lists are cut so the pull request body stays under its size limit', () => {
  const models = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`key${i}`, { b: 'Acme', m: `Device number ${i}` }]))
  const diff = diffDatabases({ models: {}, codenames: {} }, { models, codenames: {} })
  const report = renderFittingReport(diff, 5000)
  assert.ok(report.length <= 5000)
  assert.match(report, /\| models \| 0 \| 5000 \| 5000 \| 0 \| 0 \|/)
  assert.ok(renderReport(diff, { maxRows: Infinity }).includes('`key4999`'))
})
