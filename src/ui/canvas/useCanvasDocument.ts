/**
 * SpaceLink — a canvas as the screen needs it: the file read into a model,
 * every change written back into the file's own text, and the steps to undo.
 *
 * The text is in the document (`state/documents.ts`), and it alone decides.
 * What is kept here belongs to one text: when the document holds another one,
 * because somebody else changed the canvas or it was edited as text, it is read
 * anew and the steps are gone. So undo can never take back what others did.
 *
 * Two panes on one canvas share all of it.
 */
import { useEffect } from 'react'

import { readCanvas, sameValue, writeCanvas } from '../../core/canvas/canvasFile'
import { nodesById } from '../../core/canvas/geometry'
import { mergeCanvas } from '../../core/canvas/merge'
import { NO_STEPS, recorded, redo, undo } from '../../core/canvas/ops'
import type { Steps } from '../../core/canvas/ops'
import type { CanvasModel, CanvasReadResult } from '../../core/canvas/types'
import { documentAt, openDocument, setDocumentText, useDocument } from '../../state/documents'
import type { TextDocument } from '../../state/documents'
import { useAppStore } from '../../state/store'
import type { NotePath } from '../../types'

interface Held {
  text: string
  read: CanvasReadResult
  steps: Steps
  /** The cards somebody else changed or made with this text. A new list each time. */
  elsewhere: readonly string[]
}

const held = new Map<NotePath, Held>()
const holders = new Map<NotePath, number>()
const NONE: readonly string[] = []

/** The model of `text`, with the very cards of the one before that are still the same. */
function readAgain(text: string, before: Held | undefined): Held {
  const read = readCanvas(text)
  if (!read.ok || !before?.read.ok) return { text, read, steps: NO_STEPS, elsewhere: NONE }
  const old = nodesById(before.read.model.nodes)
  const elsewhere: string[] = []
  const nodes = read.model.nodes.map((node) => {
    const was = old.get(node.id)
    if (was && sameValue(was, node)) return was
    elsewhere.push(node.id)
    return node
  })
  return { text, read: { ok: true, model: { ...read.model, nodes } }, steps: NO_STEPS, elsewhere }
}

/** The new names of canvases that got one while they were on the screen, until what was drawn under the old one is gone. */
const renamed = new Map<NotePath, NotePath>()
export const nameNow = (path: NotePath): NotePath => renamed.get(path) ?? path

/**
 * A text whose document is gone under one name and there under another belongs
 * to a canvas that was renamed. Its steps go along, and what is still written
 * by the view of the old name comes here.
 */
function takeAlong(path: NotePath, text: string): Held | undefined {
  for (const [from, was] of held) {
    if (from === path || was.text !== text || documentAt(from)) continue
    held.delete(from)
    renamed.set(from, path)
    return was
  }
  return undefined
}

function heldFor(path: NotePath, text: string): Held {
  let now = held.get(path) ?? takeAlong(path, text)
  if (now?.text !== text) now = readAgain(text, now)
  held.set(path, now)
  return now
}

/** The canvas at `path` as it is this moment; null when there is none that can be read. */
export function canvasAt(asked: NotePath): CanvasModel | null {
  const path = nameNow(asked)
  const doc = documentAt(path)
  if (doc?.status !== 'ready') return null
  const { read } = heldFor(path, doc.text)
  return read.ok ? read.model : null
}

/** Writes `next` in place of what is there. What cannot be written is said, and changes nothing. */
function put(path: NotePath, text: string, now: Held, next: CanvasModel, steps: Steps, typed = false): boolean {
  let written: string
  try {
    written = writeCanvas(next, text)
  } catch (error) {
    useAppStore.getState().pushToast(error instanceof Error ? error.message : String(error), 'error')
    return false
  }
  // Before the document says it has changed: whoever hears of that asks for the model.
  held.set(path, { text: written, read: { ok: true, model: next }, steps, elsewhere: now.elsewhere })
  setDocumentText(path, written, { typed })
  return true
}

function openToChange(path: NotePath, typed = false): { text: string; now: Held; model: CanvasModel } | null {
  const doc = documentAt(path)
  if (doc?.status !== 'ready' || (doc.readOnly && !typed)) return null
  const now = heldFor(path, doc.text)
  return now.read.ok ? { text: doc.text, now, model: now.read.model } : null
}

/**
 * Changes the canvas as it is now, which may not be as it was when the reader
 * began. Whether it is as asked afterwards. Changes with the same `tag` one
 * after the other are one step to undo. What was `typed` is taken as
 * well when the right to change the canvas went a moment later.
 */
export function changeCanvas(asked: NotePath, change: (model: CanvasModel) => CanvasModel, tag?: string, typed = false): boolean {
  const path = nameNow(asked)
  const open = openToChange(path, typed)
  if (!open) return false
  const next = change(open.model)
  if (next === open.model) return true
  return put(path, open.text, open.now, next, recorded(open.now.steps, open.model, next, tag), typed)
}

export function stepCanvas(path: NotePath, way: 'undo' | 'redo'): boolean {
  const open = openToChange(path)
  const step = open && (way === 'undo' ? undo : redo)(open.now.steps, open.model)
  return step ? put(path, open.text, open.now, step.model, step.steps) : false
}

export interface OpenCanvas {
  doc: TextDocument
  /** Null while the file is not there. */
  read: CanvasReadResult | null
  canUndo: boolean
  canRedo: boolean
  elsewhere: readonly string[]
}

export function useCanvasDocument(path: NotePath): OpenCanvas {
  const doc = useDocument(path)
  useEffect(() => {
    holders.set(path, (holders.get(path) ?? 0) + 1)
    const release = openDocument(path, mergeCanvas)
    return () => {
      release()
      const left = holders.get(path)! - 1
      holders.set(path, left)
      // Not at once: what was typed last is written while the view goes.
      setTimeout(() => {
        if (holders.get(path) !== 0) return
        holders.delete(path)
        held.delete(path)
        renamed.delete(path)
      }, 0)
    }
  }, [path])
  const now = doc.status === 'ready' ? heldFor(path, doc.text) : null
  return {
    doc,
    read: now?.read ?? null,
    canUndo: (now?.steps.past.length ?? 0) > 0,
    canRedo: (now?.steps.future.length ?? 0) > 0,
    elsewhere: now?.elsewhere ?? NONE,
  }
}
