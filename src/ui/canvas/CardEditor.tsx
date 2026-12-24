/**
 * SpaceLink — the fields of a canvas that are typed in: the text of a card, the
 * name of a group and the label of an arrow.
 *
 * What is typed is in the document at once, so closing the tab loses nothing.
 * Only a canvas with very many cards takes too long to write for that; there it
 * goes in when the typing rests, and at the latest a second after it began.
 */
import type { JSX, KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'

/** Writing one of this many cards takes about 15 ms. */
export const MANY_CARDS = 1000
const REST_MS = 300
const LATEST_MS = 1000

export interface CardEditorProps {
  /** The text in the canvas now. */
  value: string
  /** Puts `text` where `was` still is. What to do when it is not is up to whoever has the canvas. */
  onWrite(text: string, was: string): void
  onEnd(): void
  label: string
  /** How many cards there are. */
  cards: number
  /** One line: Enter ends it. */
  line?: boolean
}

export function CardEditor({ value, onWrite, onEnd, label, cards, line = false }: CardEditorProps): JSX.Element {
  const [draft, setDraft] = useState(value)
  /** The text of the canvas that the draft was typed on. */
  const base = useRef(value)
  const waiting = useRef<{ text: string; since: number; timer: ReturnType<typeof setTimeout> } | null>(null)
  const field = useRef<HTMLTextAreaElement & HTMLInputElement>(null)
  const write = useRef(onWrite)
  write.current = onWrite

  const flush = useCallback((): void => {
    const now = waiting.current
    if (!now) return
    clearTimeout(now.timer)
    waiting.current = null
    const was = base.current
    base.current = now.text
    write.current(now.text, was)
  }, [])

  // Somebody else changed it. What was typed here is in the canvas, or in the
  // copy that is made when two changed one card, so theirs is shown.
  useEffect(() => {
    if (waiting.current || value === base.current) return
    base.current = value
    setDraft(value)
  }, [value])

  useEffect(() => {
    // First, so that the app sees unsaved text when it is asked whether it may be closed.
    window.addEventListener('beforeunload', flush, true)
    window.addEventListener('pagehide', flush, true)
    document.addEventListener('visibilitychange', flush)
    return () => {
      window.removeEventListener('beforeunload', flush, true)
      window.removeEventListener('pagehide', flush, true)
      document.removeEventListener('visibilitychange', flush)
      flush()
    }
  }, [flush])

  useEffect(() => {
    const element = field.current!
    element.focus({ preventScroll: true })
    if (line) element.select()
    else element.setSelectionRange(element.value.length, element.value.length)
  }, [line])

  const onChange = (text: string): void => {
    setDraft(text)
    const since = waiting.current?.since ?? Date.now()
    if (waiting.current) clearTimeout(waiting.current.timer)
    const wait = Math.max(0, Math.min(REST_MS, since + LATEST_MS - Date.now()))
    waiting.current = { text, since, timer: setTimeout(flush, wait) }
    if (cards < MANY_CARDS) flush()
  }

  const onKeyDown = (event: ReactKeyboardEvent): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape' || (event.key === 'Enter' && (line || event.ctrlKey || event.metaKey))) {
      event.preventDefault()
      event.stopPropagation()
      flush()
      onEnd()
    }
  }
  const same = {
    ref: field,
    className: line ? 'canvas-line-input' : 'canvas-text-input',
    'aria-label': label,
    value: draft,
    onKeyDown,
    onBlur: flush,
  }
  return line ? (
    <input type="text" {...same} onChange={(event) => onChange(event.currentTarget.value)} />
  ) : (
    <textarea {...same} onChange={(event) => onChange(event.currentTarget.value)} />
  )
}
