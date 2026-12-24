/**
 * Where links lead, asked of the app itself. The desktop app brings in the notes
 * of an Obsidian folder with rules of its own for that, written in Rust
 * (crates/spacelink-import). Both are held to `cases.json` there: this file runs
 * it through the app's functions, `src/resolve.rs` and `tests/cases.rs` through
 * the others.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { expect, it } from 'vitest'

import { readCanvas } from '../../src/core/canvas/canvasFile'
import { linksInText } from '../../src/core/canvas/links'
import { buildIndex, leadOf } from '../../src/core/graph'
import { parseNote } from '../../src/core/markdown/parse'

const read = (name) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), 'utf8')
const cases = JSON.parse(read('../../crates/spacelink-import/cases.json'))

const isNote = (path) => /\.md$/i.test(path)
const isPicture = (target) => /[^/]\.(?:png|jpe?g|gif|svg|webp|bmp|ico|avif)$/i.test(target)

/** The app with these files open: what a link finds. */
function open(files) {
  const notes = new Map()
  for (const [path, content] of Object.entries(files)) {
    if (!isNote(path)) continue
    const name = path.slice(path.lastIndexOf('/') + 1)
    notes.set(path, { path, name: name.slice(0, -3), content, parsed: parseNote(content, name), mtime: 0, lineEnding: '\n' })
  }
  const index = buildIndex(notes)
  const others = Object.keys(files).flatMap((path) => (isNote(path) ? [] : [{ path }]))
  return {
    notes,
    any: (target, from) => leadOf(target, from, index, others),
    picture: (target, from) => leadOf(target, from, index, others, true),
  }
}

/** Every link of a file as it is written, with where it leads, in the order they stand. */
function leads(app, path, content) {
  const wiki = ({ target, embed, start }) =>
    target === '' ? [] : [[start, target, (embed && isPicture(target) ? app.picture : app.any)(target, path)]]
  if (/\.canvas$/.test(path)) {
    return readCanvas(content).model.nodes.flatMap((card) => {
      if (card.type === 'text') return linksInText(card.text).flatMap(wiki).map((link) => link.slice(1))
      const file = card.type === 'file' ? card.file : card.background
      return [[file, Object.hasOwn(app.files, file) ? file : null]]
    })
  }
  if (!isNote(path)) return []
  const { parsed } = app.notes.get(path)
  const plain = (url) => decodeURIComponent(url.split('#')[0])
  // The app keeps no list of the pictures in a text: `![words](address)`.
  const pictures = [...content.matchAll(/!\[[^\]]*\]\((?:<([^>]*)>|([^)\s]*))/g)].map((found) => {
    const target = plain(found[1] ?? found[2])
    return [found.index, target, app.picture(target, path)]
  })
  const urls = parsed.markdownLinks.flatMap(({ internal, url, start }) => (internal ? [[start, plain(url), app.any(plain(url), path)]] : []))
  return [...parsed.links.flatMap(wiki), ...urls, ...pictures].sort((a, b) => a[0] - b[0]).map((link) => link.slice(1))
}

const vault = (files) => Object.assign(open(files), { files })
const every = (app) => Object.fromEntries(Object.entries(app.files).map(([path, content]) => [path, leads(app, path, content)]).filter(([, links]) => links.length > 0))

/** `BLESS=<folder>` writes what came out there, for a look at it after a change. */
const bless = (name, value) => process.env.BLESS && writeFileSync(`${process.env.BLESS}/${name}.json`, JSON.stringify(value))

it('follows single links as the cases say', () => {
  const files = Object.fromEntries(
    Object.entries(cases.follow.files).map(([path, aliases]) => [path, aliases.length > 0 ? `---\naliases: ${JSON.stringify(aliases)}\n---\n` : '']),
  )
  const app = open(files)
  const led = cases.follow.links.map(([target, from, wanted]) => [target, from, wanted, app[wanted](target, from)])
  bless('follow', led)
  expect(led).toEqual(cases.follow.links)
})

it('finds in the new notes what the links led to before', () => {
  const now = every(vault({ ...cases.here, ...cases.after }))
  bless('leads', now)
  expect(now).toEqual(cases.leads)
})

it('finds in the notes from before what they always found', () => {
  const before = every(vault(cases.here))
  const now = every(vault({ ...cases.here, ...cases.after }))
  for (const [path, links] of Object.entries(before)) {
    links.forEach(([target, to], nth) => {
      // The report names the ones that led nowhere and find something now.
      if (to === null && now[path][nth][1] !== null) expect(cases.after['Imported/Obsidian 2026-12-24/Import report.md']).toContain(`\`${target}\` in \`${path}\` leads to`)
      else expect([path, ...now[path][nth]]).toEqual([path, target, to])
    })
  }
})
