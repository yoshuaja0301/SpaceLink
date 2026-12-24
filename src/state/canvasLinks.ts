/**
 * SpaceLink — where the cards of all canvases lead.
 *
 * It is no part of the link index of the notes, which is made anew while
 * somebody types: it is fetched and read when a list of links or the graph asks
 * for it, and only while one of them is on the screen. A canvas is read again
 * when its file is another one than before, or the document that is open of it.
 */
import { useEffect, useMemo } from 'react'
import { create } from 'zustand'

import { readCanvas } from '../core/canvas/canvasFile'
import { linksOfCanvas } from '../core/canvas/links'
import type { CanvasLink } from '../core/canvas/links'
import { MOST_BYTES } from '../core/canvas/types'
import type { CanvasModel } from '../core/canvas/types'
import { resolveLinkTarget } from '../core/graph/index'
import type { NotePath, VaultFile, VaultIndex } from '../types'
import { documentAt, onDocuments } from './documents'
import { fileName, resolveFileTarget, useAppStore } from './store'

export type { CanvasLink } from '../core/canvas/links'

export interface CanvasLinks {
  /** In the order of the canvases, and in each in that of its cards. */
  links: readonly CanvasLink[]
  /** `reading` until every canvas has been looked through once. */
  state: 'reading' | 'ready'
  /** Canvases that are too large, or beyond what is looked through. */
  left: number
  /** Canvases that could not be read. They are tried again when there is something new, or somebody asks anew. */
  failed: number
}

/** What is looked through: beyond this the wait and the memory are more than the answer is worth. */
const MOST_CANVASES = 500
const MOST_IN_ALL = 10 * MOST_BYTES
const AT_ONCE = 4
/** A card that is being moved, or files that come one by one, are waited for. In ms. */
const REST_MS = 250

const isCanvas = (path: NotePath): boolean => /\.canvas$/i.test(path)

const NOTHING: CanvasLinks = { links: [], state: 'reading', left: 0, failed: 0 }
const useLinks = create<CanvasLinks & { epoch: number }>(() => ({ ...NOTHING, epoch: -1 }))

/** The canvases that are looked through, and how many are not. */
function within(files: readonly VaultFile[]): { canvases: VaultFile[]; left: number } {
  const all = files.filter(({ path }) => isCanvas(path))
  let room = MOST_IN_ALL
  const canvases: VaultFile[] = []
  for (const file of all) {
    if (canvases.length >= MOST_CANVASES || file.size > MOST_BYTES || file.size > room) continue
    room -= file.size
    canvases.push(file)
  }
  return { canvases, left: all.length - canvases.length }
}

/** The text of a canvas as it is on the screen, with what is not saved yet; else undefined. */
function openText(path: NotePath): string | undefined {
  const doc = documentAt(path)
  return doc?.status === 'ready' ? doc.text : undefined
}

async function inTurns<T>(items: readonly T[], run: (item: T) => Promise<void>): Promise<void> {
  const waiting = [...items]
  const worker = async (): Promise<void> => {
    for (let item = waiting.shift(); item !== undefined; item = waiting.shift()) await run(item)
  }
  await Promise.all(Array.from({ length: AT_ONCE }, worker))
}

/** Whether `test` is true for a canvas of this vault. For a question that is asked once, so nothing is kept. */
export async function anyCanvas(test: (model: CanvasModel) => boolean): Promise<boolean> {
  const { adapter, attachments, vaultEpoch } = useAppStore.getState()
  let found = false
  await inTurns(within(attachments).canvases, async ({ path }) => {
    if (found || useAppStore.getState().vaultEpoch !== vaultEpoch) return
    const text = openText(path) ?? (await adapter!.read(path).catch(() => ''))
    const read = readCanvas(text)
    found ||= read.ok && test(read.model)
  })
  return found
}

/* ------------------------------------------------------------------ *
 * Keeping up
 * ------------------------------------------------------------------ */

interface Entry {
  /** Its size and time, by which another file is known. */
  mark: string
  /** What was read, if that was an open document. The file is read once that is closed. */
  text?: string
  links: readonly CanvasLink[]
}

const entries = new Map<NotePath, Entry>()
/** Everyone who shows links now. */
let readers = 0
let timer: ReturnType<typeof setTimeout> | undefined
/** The round that is going on, and whether something happened meanwhile. */
let round: Promise<void> | null = null
let isStale = false
let offs: (() => void)[] = []

const markOf = ({ size, mtime }: VaultFile): string => `${size}:${mtime}`

const linksIn = (path: NotePath, text: string): readonly CanvasLink[] => {
  const read = readCanvas(text)
  return read.ok ? linksOfCanvas(path, read.model) : []
}

async function readAll(): Promise<void> {
  const { adapter, attachments, vaultEpoch } = useAppStore.getState()
  if (useLinks.getState().epoch !== vaultEpoch) {
    entries.clear()
    useLinks.setState({ ...NOTHING, epoch: vaultEpoch })
  }
  const { canvases, left } = within(attachments)
  let isChanged = false
  const there = new Set(canvases.map(({ path }) => path))
  for (const path of entries.keys()) if (!there.has(path)) isChanged = entries.delete(path)

  let failed = 0
  await inTurns(canvases, async (file) => {
    const { path } = file
    const mark = markOf(file)
    const known = entries.get(path)
    const open = openText(path)
    if (known?.mark === mark && open === known.text) return
    let text = open
    try {
      text ??= await adapter!.read(path)
    } catch {
      // Out of reach: what is known of it stays.
      failed += 1
      return
    }
    if (useAppStore.getState().vaultEpoch !== vaultEpoch) return
    entries.set(path, { mark, links: linksIn(path, text), ...(open !== undefined && { text: open }) })
    isChanged = true
  })
  if (useAppStore.getState().vaultEpoch !== vaultEpoch) return
  const now = useLinks.getState()
  if (!isChanged && now.state === 'ready' && now.left === left && now.failed === failed) return
  const links = isChanged || now.state !== 'ready' ? canvases.flatMap(({ path }) => entries.get(path)?.links ?? []) : now.links
  useLinks.setState({ links, state: 'ready', left, failed })
}

/** One round at a time; what happens during one is seen in the next. */
function look(): void {
  isStale = true
  round ??= (async () => {
    while (isStale && readers > 0) {
      isStale = false
      await readAll()
    }
    round = null
  })()
}

function soon(): void {
  clearTimeout(timer)
  timer = setTimeout(look, REST_MS)
}

/** Look while somebody reads. What the notes do is not listened to: typing in one costs a comparison. */
function follow(): () => void {
  readers += 1
  if (readers > 1) return leave
  look()
  offs = [
    useAppStore.subscribe((now, before) => {
      if (now.vaultEpoch !== before.vaultEpoch) look()
      else if (now.attachments !== before.attachments) soon()
    }),
    onDocuments((now, before) => {
      const isOther = (path: NotePath): boolean => isCanvas(path) && now.documents.get(path)?.text !== before.documents.get(path)?.text
      if ([...now.documents.keys(), ...before.documents.keys()].some(isOther)) soon()
    }),
  ]
  return leave
}

function leave(): void {
  readers -= 1
  if (readers > 0) return
  clearTimeout(timer)
  for (const off of offs.splice(0)) off()
}

/** The links of all canvases. They are read when this is first used, and kept up while it is; not while `on` is false. */
export function useCanvasLinks(on = true): CanvasLinks {
  useEffect(() => (on ? follow() : undefined), [on])
  const all = useLinks()
  const epoch = useAppStore((state) => state.vaultEpoch)
  const attachments = useAppStore((state) => state.attachments)
  return useMemo(() => {
    // In another vault nothing is left of the last one, which may be another person's.
    if (!on || all.epoch !== epoch) return NOTHING
    // A canvas that went, or was hidden from this person, goes at once.
    const there = new Set(attachments.map(({ path }) => path))
    return all.links.every(({ canvas }) => there.has(canvas)) ? all : { ...all, links: all.links.filter(({ canvas }) => there.has(canvas)) }
  }, [all, on, epoch, attachments])
}

/* ------------------------------------------------------------------ *
 * Where they lead
 * ------------------------------------------------------------------ */

type Files = readonly { path: NotePath }[]

/** What a card leads to, as the notes and files are now, or null. A card can show a file that is not there; that is told too. */
export function endOfLink({ kind, target, canvas }: CanvasLink, index: VaultIndex, files: Files): NotePath | null {
  if (kind === 'file') return target
  return resolveLinkTarget(target, canvas, index) ?? resolveFileTarget(target, canvas, files)
}

/** The links that lead to the note or file at `path`. */
export function leadTo(links: readonly CanvasLink[], path: NotePath, index: VaultIndex, attachments: Files): CanvasLink[] {
  const named = fileName(path).toLowerCase()
  // Only those of that name can be meant, and a vault can have thousands of others.
  const files = attachments.filter((file) => fileName(file.path).toLowerCase() === named)
  return links.filter((link) => endOfLink(link, index, files) === path)
}
