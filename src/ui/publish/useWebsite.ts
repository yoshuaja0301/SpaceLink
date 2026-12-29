/**
 * SpaceLink — looking a folder through, and making the zip of what was seen.
 *
 * Every step can be stopped, and a step that was stopped changes nothing any
 * more, however long the last file it waits for may take. There is no zip until
 * the last byte of it is there.
 */
import { useCallback, useEffect, useRef, useState } from 'react'

import { downloadBlob } from '../../core/download'
import type { SiteDiagram } from '../../core/diagram'
import type { PlanOptions } from '../../core/publish/plan'
import { loadMathDrawer } from '../../core/publish/math'
import type { MathDrawer } from '../../core/publish/math'
import { notesOf, planSite, tooLarge } from '../../core/publish/plan'
import type { SiteChoices } from '../../core/publish/plan'
import { siteFiles } from '../../core/publish/site'
import { zipOf } from '../../core/publish/zip'
import { sanitizeFileName, useAppStore } from '../../state/store'
import type { Chosen } from './choices'
import type { Seen } from './source'
import { appAddress, asideNow, isOutdated, isWithdrawn, makeReader, sourceNow } from './source'

const store = () => useAppStore.getState()

export interface Progress {
  what: 'notes' | 'files' | 'pages'
  done: number
  all: number
}

export interface Website {
  /** What was looked through last; while it is being looked through again, still that. */
  seen: Seen | null
  looking: Progress | null
  making: Progress | null
  /** Why there is no website now, in words for the person. */
  problem: string | null
  /** Whether looking through the folder once more may help with that. */
  canTry: boolean
  /** The zip that was made last. */
  made: { name: string; pages: number } | null
  /** Said after *Stop*. */
  stopped: boolean
  /** The notes or files are others by now than those that were looked through. */
  outdated: boolean
  /** Whether *Make the zip* does something now. */
  ready: boolean
  lookAgain(): void
  make(): void
  stop(): void
  /** From what was made back to the choices. */
  back(): void
}

/** Twenty times a second is more than anybody reads. */
const DRAW_EVERY = 50
/**
 * What a person cannot have read yet they cannot agree to: somebody who presses
 * the button while it is still off would otherwise pass over the list with the
 * press that comes a moment after it.
 */
const TO_SEE = 700

/** Nothing that passes: only another choice helps. */
class TooLarge extends Error {}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** Passes on what is told too often to be drawn each time; the last one always. */
function nowAndThen(tell: (progress: Progress) => void): (progress: Progress) => void {
  let last = 0
  return (progress) => {
    const now = Date.now()
    if (now - last < DRAW_EVERY && progress.done !== progress.all && progress.done !== 0) return
    last = now
    tell(progress)
  }
}

/** Formulas need a part of the app that is fetched. Without one no page would say what is wrong with it. */
async function drawerFor(texts: Iterable<string>): Promise<MathDrawer | null> {
  for (const text of texts) {
    if (!text.includes('$')) continue
    try {
      return await loadMathDrawer()
    } catch {
      throw new Error('The part that draws formulas could not be loaded. Check the connection and try again, or reload the app.')
    }
  }
  return null
}

const FENCE = /^[ \t>*+-]*(?:`{3,}|~{3,})[ \t]*([^\s`{]+)/gm

/** What draws a page beside the notes themselves, each part fetched only when a note needs it. */
async function drawersFor(texts: readonly string[]): Promise<Drawers> {
  const languages = new Set(texts.flatMap((text) => [...text.matchAll(FENCE)].map(([, name]) => name!.toLowerCase())))
  const math = await drawerFor(texts)
  const diagram = languages.delete('mermaid') ? { drawDiagram } : {}
  if (languages.size === 0) return { math, ...diagram }
  // Without one of them its code is plain, which is no reason to stop.
  const code = await import('../../core/code/colour').catch(() => null)
  await code?.loadLanguages(languages)
  return { math, ...diagram, ...(code && { colour: code.coloured }) }
}
type Drawers = Pick<PlanOptions, 'math' | 'colour' | 'drawDiagram'>

async function drawDiagram(text: string): Promise<SiteDiagram | null> {
  try {
    return await (await import('../../core/diagram')).drawForSite(text)
  } catch {
    throw new Error('The part that draws diagrams could not be loaded. Check the connection and try again, or reload the app.')
  }
}

export function useWebsite(chosen: Chosen): Website {
  const { folder, first, list, outside, words } = chosen
  const notes = useAppStore((state) => state.notes)
  const attachments = useAppStore((state) => state.attachments)
  const [reader] = useState(makeReader)
  const [round, setRound] = useState(0)
  const [seen, setSeen] = useState<(Seen & { drawers: Drawers }) | null>(null)
  const [looking, setLooking] = useState<Progress | null>({ what: 'notes', done: 0, all: 0 })
  const [settled, setSettled] = useState(false)
  const [making, setMaking] = useState<Progress | null>(null)
  const [failed, setFailed] = useState<unknown>(null)
  const [made, setMade] = useState<Website['made']>(null)
  const [stopped, setStopped] = useState(false)
  const work = useRef<AbortController | null>(null)

  // The name and the language stand on the pages, but change nothing of what is on the lists.
  const latest = useRef(chosen)
  useEffect(() => void (latest.current = chosen))

  useEffect(() => {
    const stop = new AbortController()
    const { signal } = stop
    const show = nowAndThen(setLooking)
    const look = async (): Promise<void> => {
      const source = sourceNow(reader)
      const choices: SiteChoices = {
        ...latest.current,
        ...{ folder, first, list, outside, words },
        aside: asideNow(),
        unsaved: new Set(store().dirty),
        app: appAddress(),
        breaks: store().settings.strictLineBreaks === false,
      }
      const { pages } = notesOf(source, choices)
      show({ what: 'notes', done: 0, all: pages.length })
      // Counted before each is drawn: that would take minutes only to say no.
      const tooMany = tooLarge({ pages: pages.map(({ path, name }) => ({ from: path, to: '', title: name })), files: [], size: 0 })
      if (tooMany !== null) throw new TooLarge(tooMany)
      const drawers = await drawersFor(pages.map(({ content }) => content))
      const plan = await planSite(source, choices, {
        ...drawers,
        signal,
        onNote: (done, all) => show({ what: done === all ? 'files' : 'notes', done, all }),
      })
      if (!signal.aborted) setSeen({ source, choices, plan, drawers })
    }
    setFailed(null)
    setSettled(false)
    setLooking({ what: 'notes', done: 0, all: 0 })
    let timer: ReturnType<typeof setTimeout> | undefined
    look()
      .catch((error: unknown) => {
        if (signal.aborted) return
        setSeen(null)
        setFailed(error)
      })
      .finally(() => {
        if (signal.aborted) return
        setLooking(null)
        timer = setTimeout(() => setSettled(true), TO_SEE)
      })
    return () => {
      stop.abort()
      clearTimeout(timer)
    }
  }, [reader, round, folder, first, list, outside, words])

  useEffect(() => () => work.current?.abort(), [])

  // Asked anew for each change of the vault, and not for each page that is drawn.
  const [outdated, setOutdated] = useState(false)
  useEffect(() => setOutdated(seen !== null && isOutdated(seen, { notes, attachments })), [seen, notes, attachments])

  const lookAgain = useCallback(() => {
    setMade(null)
    setStopped(false)
    setRound((count) => count + 1)
  }, [])

  const stop = useCallback(() => {
    if (!work.current) return
    work.current.abort()
    work.current = null
    setMaking(null)
    setStopped(true)
  }, [])

  // While it is looked through again, what the last time gave says nothing any more.
  const { unread = [] } = (looking === null ? seen?.plan : undefined) ?? {}
  const large = looking === null && seen !== null ? tooLarge(seen.plan) : null
  const problem =
    failed !== null
      ? reasonOf(failed)
      : unread.length > 0
        ? `Could not read ${unread.length === 1 ? '1 file' : `${unread.length} files`}. Check the connection and try again.`
        : large
  const isOld = outdated && looking === null && making === null
  const ready =
    seen !== null &&
    seen.plan.pages.length > 0 &&
    (settled || seen.plan.private.length === 0) &&
    looking === null &&
    making === null &&
    problem === null &&
    !outdated

  const make = (): void => {
    if (!ready || work.current) return
    if (isOutdated(seen, store())) return setOutdated(true)
    const { source, plan, drawers } = seen
    const { name, lang } = latest.current
    const vault = store().vaultEpoch
    const now = new AbortController()
    const { signal } = now
    work.current = now
    setStopped(false)
    setFailed(null)
    const show = nowAndThen((progress) => signal.aborted || setMaking(progress))
    setMaking({ what: 'pages', done: 0, all: plan.pages.length })

    const inOrder = async function* () {
      let files = 0
      const each = siteFiles(source, { ...seen.choices, name: name.trim(), lang }, plan, {
        ...drawers,
        signal,
        onPage: (done, all) =>
          show(done === all && plan.files.length > 0 ? { what: 'files', done: 0, all: plan.files.length } : { what: 'pages', done, all }),
      })
      for await (const file of each) {
        signal.throwIfAborted()
        if (file.name.startsWith('files/')) show({ what: 'files', done: (files += 1), all: plan.files.length })
        yield file
      }
    }
    const run = async (): Promise<void> => {
      const zip = await zipOf(inOrder())
      if (signal.aborted) return
      if (store().vaultEpoch !== vault) throw new Error('Another vault was opened, so no zip was made.')
      if (isWithdrawn(seen, store())) throw new Error('The notes have changed. Look through them once more.')
      const file = `${sanitizeFileName(name)}.zip`
      if (!downloadBlob(file, zip)) throw new Error('This browser does not let a file be saved here. Try it in another browser.')
      setMade({ name: file, pages: plan.pages.length })
    }
    run()
      .catch((error: unknown) => signal.aborted || setFailed(error))
      .finally(() => {
        if (signal.aborted) return
        work.current = null
        setMaking(null)
      })
  }

  return {
    seen,
    looking,
    making,
    problem,
    canTry: isOld || unread.length > 0 || (failed !== null && !(failed instanceof TooLarge)),
    made,
    stopped,
    outdated: isOld,
    ready,
    lookAgain,
    make,
    stop,
    back: useCallback(() => setMade(null), []),
  }
}
