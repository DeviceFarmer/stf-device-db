// Human-readable summary of what changed between two builds of dist/devices.json.
// dist/devices.json is minified to a single line, so its git diff cannot be reviewed.
//
//   node scripts/diff-report.mjs [--full] <old.json> <new.json> [report.md]
//
// --full lists every entry (for the workflow run summary, which allows 1 MiB);
// without it the report is cut to fit the 65536 characters of a pull request body.
//
// The report is deterministic (no network, no AI) and goes into the pull request body.
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const SECTIONS = ['models', 'codenames']
const FIELD_LABELS = {
  b: 'brand',
  m: 'name',
  a: 'ambiguous',
  d: 'release date',
  c: 'chipset',
  y: 'memory',
  i: 'image'
}
// GitHub rejects a pull request body longer than 65536 characters.
const DEFAULT_MAX_CHARS = 60000
const DEFAULT_MAX_ROWS = 60
// A rebuild losing this share of the keys most likely means a broken source, not removed devices.
const REMOVAL_WARNING_RATIO = 0.05

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

export function diffSection(oldSection = {}, newSection = {}) {
  const added = []
  const removed = []
  const changed = []
  for (const key of Object.keys(newSection)) {
    if (!(key in oldSection)) added.push({ key, entry: newSection[key] })
  }
  for (const key of Object.keys(oldSection)) {
    if (!(key in newSection)) {
      removed.push({ key, entry: oldSection[key] })
    } else if (!same(oldSection[key], newSection[key])) {
      const before = oldSection[key]
      const after = newSection[key]
      const fields = Object.keys({ ...before, ...after }).filter((f) => !same(before[f], after[f]))
      changed.push({ key, before, after, fields: fields.sort() })
    }
  }
  return { oldCount: Object.keys(oldSection).length, newCount: Object.keys(newSection).length, added, removed, changed }
}

export function diffDatabases(oldDb, newDb) {
  return Object.fromEntries(SECTIONS.map((s) => [s, diffSection(oldDb[s], newDb[s])]))
}

// Characters that would break a table cell or inject markup when a device name is rendered.
export function escapeCell(value) {
  return String(value ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\\`|<>&*_[\]]/g, (c) => `&#${c.charCodeAt(0)};`)
    .trim()
}

const code = (value) => '`' + String(value).replace(/[`\r\n]+/g, "'") + '`'

function describe(entry) {
  const parts = [entry.b, entry.m].filter(Boolean).map(escapeCell)
  return parts.join(' ') || '—'
}

function chip(entry) {
  return entry.c ? `${escapeCell(entry.c.name)} (${entry.c.cores ?? '?'} cores, ${entry.c.freq ?? '?'} GHz)` : ''
}

function memory(entry) {
  return entry.y ? `${entry.y.ram ?? '?'} MB RAM, ${entry.y.rom ?? '?'} GB ROM` : ''
}

function formatField(field, entry) {
  if (!(field in entry)) return '—'
  if (field === 'c') return chip(entry)
  if (field === 'y') return memory(entry)
  if (field === 'a') return entry.a ? 'yes' : 'no'
  return escapeCell(entry[field])
}

function describeChange({ before, after, fields }) {
  // The ambiguity flag flips as a side effect of other edits, so it only gets its own say when alone.
  const shown = fields.length > 1 ? fields.filter((f) => f !== 'a') : fields
  return shown
    .map((f) => `${FIELD_LABELS[f] ?? f}: ${formatField(f, before)} → ${formatField(f, after)}`)
    .join('; ')
}

function topBrands(entries, limit = 10) {
  const counts = new Map()
  for (const { entry } of entries) {
    const brand = entry.b || '(none)'
    counts.set(brand, (counts.get(brand) ?? 0) + 1)
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([brand, n]) => `${escapeCell(brand)} (${n})`)
    .join(', ')
}

function fieldCounts(changed) {
  const counts = new Map()
  for (const { fields } of changed) {
    for (const f of fields) counts.set(f, (counts.get(f) ?? 0) + 1)
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([f, n]) => `${FIELD_LABELS[f] ?? f} (${n})`)
    .join(', ')
}

// Splits changed entries into the kinds a reviewer cares about, most suspicious first.
function classifyChanges(changed) {
  const kinds = {
    brand: [],
    name: [],
    specsAdded: [],
    specsChanged: [],
    flags: []
  }
  for (const c of changed) {
    const f = new Set(c.fields)
    if (f.has('b')) kinds.brand.push(c)
    else if (f.has('m')) kinds.name.push(c)
    else if (['c', 'y', 'd'].some((x) => f.has(x))) {
      const gained = ['c', 'y', 'd'].every((x) => !(x in c.before) || !f.has(x))
      ;(gained ? kinds.specsAdded : kinds.specsChanged).push(c)
    } else kinds.flags.push(c)
  }
  return kinds
}

function details(summary, rows, { maxRows, label }) {
  if (rows.length === 0) return []
  const shown = rows.slice(0, maxRows)
  const lines = ['', '<details>', `<summary>${summary} (${rows.length})</summary>`, '', ...shown.map((r) => `- ${r}`)]
  if (rows.length > shown.length) {
    lines.push(`- … and ${rows.length - shown.length} more ${label ?? 'entries'}, see the workflow run summary`)
  }
  lines.push('', '</details>')
  return lines
}

export function renderReport(diff, { maxRows = DEFAULT_MAX_ROWS } = {}) {
  const lines = []
  const warnings = []
  for (const [section, d] of Object.entries(diff)) {
    if (d.oldCount > 0 && d.removed.length / d.oldCount > REMOVAL_WARNING_RATIO) {
      warnings.push(
        `**${section}** lost ${d.removed.length} of ${d.oldCount} keys (${((d.removed.length / d.oldCount) * 100).toFixed(1)}%). ` +
          'This is more than expected from a monthly update: check that every data source was reachable.'
      )
    }
  }
  if (warnings.length) lines.push(...warnings.map((w) => `> [!WARNING]\n> ${w}`), '')

  lines.push('| | Before | After | Added | Removed | Changed |', '|---|---:|---:|---:|---:|---:|')
  for (const [section, d] of Object.entries(diff)) {
    lines.push(`| ${section} | ${d.oldCount} | ${d.newCount} | ${d.added.length} | ${d.removed.length} | ${d.changed.length} |`)
  }

  for (const [section, d] of Object.entries(diff)) {
    if (!d.added.length && !d.removed.length && !d.changed.length) continue
    lines.push('', `## ${section}`)
    if (d.added.length) lines.push('', `**Added** ${d.added.length}, top brands: ${topBrands(d.added)}`)
    if (d.changed.length) lines.push('', `**Changed fields:** ${fieldCounts(d.changed)}`)

    // Removals first: they are the most likely sign of a regression.
    lines.push(
      ...details('Removed', d.removed.map(({ key, entry }) => `${code(key)} ${describe(entry)}`), { maxRows })
    )
    const kinds = classifyChanges(d.changed)
    const row = (c) => `${code(c.key)} ${describeChange(c)}`
    lines.push(...details('Brand reassigned', kinds.brand.map(row), { maxRows }))
    lines.push(...details('Name changed', kinds.name.map(row), { maxRows }))
    lines.push(...details('Specs added', kinds.specsAdded.map(row), { maxRows }))
    lines.push(...details('Specs changed', kinds.specsChanged.map(row), { maxRows }))
    lines.push(...details('Other changes', kinds.flags.map(row), { maxRows }))
    lines.push(
      ...details('Added', d.added.map(({ key, entry }) => `${code(key)} ${describe(entry)}`), { maxRows })
    )
  }

  if (Object.values(diff).every((d) => !d.added.length && !d.removed.length && !d.changed.length)) {
    lines.push('', 'No entries were added, removed or changed.')
  }
  lines.push(
    '',
    '_`ambiguous` marks a model name shared by several distinct devices. Generated by `scripts/diff-report.mjs`; long lists are cut to ' +
      `${maxRows === Infinity ? 'all' : maxRows} rows._`
  )
  return lines.join('\n') + '\n'
}

// Renders with fewer rows per list until the report fits the size limit.
export function renderFittingReport(diff, maxChars = DEFAULT_MAX_CHARS) {
  for (const maxRows of [DEFAULT_MAX_ROWS, 30, 15, 5, 0]) {
    const report = renderReport(diff, { maxRows })
    if (report.length <= maxChars) return report
  }
  return renderReport(diff, { maxRows: 0 }).slice(0, maxChars)
}

const isMain = process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const args = process.argv.slice(2)
  const full = args.includes('--full')
  const [oldPath, newPath, outPath] = args.filter((a) => a !== '--full')
  if (!oldPath || !newPath) {
    console.error('usage: node scripts/diff-report.mjs [--full] <old.json> <new.json> [report.md]')
    process.exit(2)
  }
  const diff = diffDatabases(JSON.parse(fs.readFileSync(oldPath, 'utf8')), JSON.parse(fs.readFileSync(newPath, 'utf8')))
  const report = full ? renderReport(diff, { maxRows: Infinity }) : renderFittingReport(diff)
  if (outPath) fs.writeFileSync(outPath, report)
  else process.stdout.write(report)
}
