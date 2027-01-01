/**
 * SpaceLink — *Neurons*, over the whole tab: the notes as a network of nerve
 * cells that one can turn and pull, and every change as a light where it
 * happened. The picture itself is in `scene.ts`; this is what stands around it.
 */
import type { JSX, KeyboardEvent, RefObject } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { paneBeside, whyNotSplit } from '../../core/panes'
import { whyNotMake } from '../../core/vault/access'
import { displayName } from '../../core/vault/paths'
import { folderOfNewNotes, useAppStore } from '../../state/store'
import type { NotePath, Tab } from '../../types'
import { clockOf, count, dayOf } from '../changeWords'
import { focusIsInsideModal, mayTakeFocusOnMount } from '../focus'
import { NOTHING_FOLDED, foldedPanels, setFoldedPanels } from '../foldedPanels'
import { Guard } from '../Guard'
import { Icon } from '../Icon'
import { fetched } from '../lazy'
import { openBeside } from '../openBeside'
import { askAnywhere, useAsk } from '../useAsk'
import { useNow, useWakeAt } from '../useBoard'
import { formatShortcut } from '../useHotkeys'
import { useMedia } from '../useMedia'
import { isNarrowViewport } from '../useNarrowLayout'
import { resolveTheme } from '../useTheme'
import { BrainCard, asSpoken } from './BrainCard'
import { BrainMenu } from './BrainMenu'
import { fetchFlat, openScene } from './scene'
import type { Scene } from './scene'
import { helpIsNew, helpWasSeen, noteOf, useBrain, useChoices } from './useBrain'
import '../../styles/brain.css'
import './ask.css'

/** Fetched once the neurons are on the screen, so that the picture does not wait for it. */
const BrainList = fetched(null, async () => ({ default: (await import('./BrainList')).BrainList }))
const BrainHelp = fetched(null, async () => ({ default: (await import('./BrainHelp')).BrainHelp }))
const HereNow = fetched(null, async () => ({ default: (await import('./HereNow')).HereNow }))
const BrainSources = fetched(null, async () => ({ default: (await import('./BrainSources')).BrainSources }))

/** A note that is to be shown, until it is: the view may be opened only for it. */
let asked: NotePath | null = null
const askedHere = new Set<() => void>()
export function showNote(path: NotePath): void {
  asked = path
  for (const look of askedHere) look()
}

/** What happened today is not played again within this time. */
const AGAIN_MS = 60 * 60_000
/** The picture turns to what was found once nothing was typed for so long. */
const TURN_MS = 350
/** The first time it is looked at for so long before it is explained. */
const SEEN_MS = 4_000
/** Below this charge nothing is played by itself. */
const LOW = 0.2
/** With less room than this the panels beside the picture make way: the right one, and in a window narrower than `BOTH` the left one too. */
const ROOM = 480
const BOTH = 900

/**
 * Folds the panels that leave the picture too little room, and brings them back
 * when it is left. One that is opened or closed by hand meanwhile stays so.
 */
function useRoom(holder: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const root = holder.current
    if (!root || typeof ResizeObserver === 'undefined') return undefined
    const store = () => useAppStore.getState()
    const byHand = { left: false, right: false }
    let isMine = false
    /** Another tab with this view may have folded them. */
    let didFold = false
    const quietly = (does: () => void): void => {
      didFold = isMine = true
      does()
      isMine = false
    }
    const stop = useAppStore.subscribe((now, before) => {
      if (isMine) return
      if (now.sidebarPanel !== before.sidebarPanel) {
        byHand.left = true
        setFoldedPanels({ left: null })
      }
      if (now.rightSidebarOpen !== before.rightSidebarOpen) {
        byHand.right = true
        setFoldedPanels({ right: false })
      }
    })
    // The pane may become narrow later as well, as a tablet does that is turned.
    const watch = new ResizeObserver(() => {
      const { width } = root.getBoundingClientRect()
      const { panes, sidebarPanel: left, rightSidebarOpen: right, setSidebarPanel, toggleRightSidebar } = store()
      // Panes side by side share the room anyhow, and on a phone the panels lie over it.
      if (width === 0 || width >= ROOM || panes.length > 1 || isNarrowViewport()) return
      if (right && !byHand.right) {
        setFoldedPanels({ right })
        quietly(() => toggleRightSidebar(false))
      }
      if (left !== null && !byHand.left && window.innerWidth < BOTH) {
        setFoldedPanels({ left })
        quietly(() => setSidebarPanel(left))
      }
    })
    watch.observe(root)
    return () => {
      stop()
      watch.disconnect()
      if (!didFold) return
      const folded = foldedPanels()
      setFoldedPanels(NOTHING_FOLDED)
      if (isNarrowViewport()) return
      const { sidebarPanel, setSidebarPanel, toggleRightSidebar } = store()
      if (folded.right) toggleRightSidebar(true)
      if (folded.left !== null && sidebarPanel === null) setSidebarPanel(folded.left)
    }
  }, [holder])
}

const batteryIsLow = async (): Promise<boolean> => {
  const ask = (navigator as { getBattery?(): Promise<{ charging: boolean; level: number }> }).getBattery
  const battery = await ask?.call(navigator).catch(() => undefined)
  return battery !== undefined && !battery.charging && battery.level < LOW
}

/** Without capitals and accents: `Méthode` is found by `methode`. */
const plain = (text: string): string => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()

/** Notes with every word of `query` in their name, those that begin with it first. */
export function foundIn(paths: readonly NotePath[], query: string): NotePath[] {
  const words = plain(query).split(/\s+/).filter(Boolean)
  if (words.length === 0) return []
  const found: { path: NotePath; name: string }[] = []
  for (const path of paths) {
    const name = plain(displayName(path))
    if (words.every((word) => name.includes(word))) found.push({ path, name })
  }
  const rank = (name: string): number => (name.startsWith(words[0]!) ? 0 : 1)
  return found.sort((a, b) => rank(a.name) - rank(b.name) || a.name.length - b.name.length || (a.name < b.name ? -1 : 1)).map(({ path }) => path)
}

const NONE: readonly never[] = []

/** One neuron with a chip in it, until the others are there. */
const Outline = (): JSX.Element => (
  <svg className="brain-outline" viewBox="0 0 240 180" aria-hidden="true">
    <path d="M121 62c17-1 29 11 28 28-1 16-13 27-29 27-17-1-28-12-28-29 1-15 12-25 29-26Z" />
    <path d="M122 62c0-17 5-24 16-40M130 38l-13-15M149 85c17-3 27-8 45-25M178 73l24 5M143 108c12 11 17 23 19 48M157 131l25 9M100 110c-14 6-24 13-37 31M76 124l-25-5M96 74c-11-11-22-17-44-21M71 60 58 36" />
    <path className="is-chip" d="M110 79h22v22h-22zM115 79v-5M121 79v-5M127 79v-5M115 101v5M121 101v5M127 101v5M110 84h-5M110 90h-5M110 96h-5M132 84h5M132 90h5M132 96h5" />
  </svg>
)

export default function BrainView({ paneId }: { tab?: Tab; paneId?: string }): JSX.Element {
  const { facts, feed } = useBrain()
  const [choices, choose] = useChoices()
  const theme = useAppStore((state) => state.settings.theme)
  useMedia('(prefers-color-scheme: dark)')
  const look = resolveTheme(theme)
  const calm = useMedia('(prefers-reduced-motion: reduce)')
  const isTouch = useMedia('(pointer: coarse)')
  const still = choices.still ?? calm
  const turns = !still && (choices.turn ?? !calm)

  const notes = useAppStore((state) => state.notes)
  const loading = useAppStore((state) => state.loading)
  const mayMake = useAppStore((state) => state.adapter !== null && whyNotMake(state.adapter, `${folderOfNewNotes(state)}/Untitled.md`.replace(/^\//, '')) === null)
  const { brain } = facts

  const now = useNow()
  const midnight = new Date(now)
  useWakeAt(midnight.setHours(24, 0, 0, 0))

  /* ---- the picture ---- */

  const holder = useRef<HTMLElement>(null)
  const picture = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLInputElement>(null)
  useRoom(holder)
  const [scene, setScene] = useState<Scene | null>(null)
  /** From where one looked before the list took the place of the picture. */
  const aim = useRef<ReturnType<Scene['aim']> | null>(null)
  /** Nothing can be drawn here: the list has to do. */
  const [blind, setBlind] = useState(false)
  const list = choices.list || blind || facts.broken
  const [region, setRegion] = useState<string | null>(null)
  const [chosen, setChosen] = useState<NotePath | null>(null)
  /** Or a folder, by the key of its region. */
  const [folder, setFolder] = useState<string | null>(null)

  const open = useCallback(
    (path: NotePath, how: 'here' | 'new' | 'side'): void => {
      const { openPath, panes, activePaneId, setActivePane } = useAppStore.getState()
      const at = paneId ?? activePaneId
      if (how !== 'side') return openPath(path, { paneId: at, newTab: how === 'new' })
      const beside = paneBeside(panes, at, 'right') ?? paneBeside(panes, at, 'left')
      if (beside) return openPath(path, { paneId: beside.id })
      setActivePane(at)
      useAppStore.getState().splitPane()
      useAppStore.getState().openPath(path)
    },
    [paneId],
  )
  const hasSide = useAppStore(({ panes, activePaneId }) => !isNarrowViewport() && (panes.length > 1 || whyNotSplit(panes, paneId ?? activePaneId, 'right') === null))

  useEffect(() => {
    const root = picture.current
    if (!feed || !root || list) return undefined
    let over = false
    let made: Scene | null = null
    const begin = async (): Promise<void> => {
      made = await openScene(root, aim.current)
      if (over) return made?.stop()
      if (made === null) return setBlind(true)
      made.onChoose = (path, how) => {
        if (path !== null && how !== 'no') return open(path, how)
        setChosen(path)
        setFolder(made!.folder())
      }
      made.onOthers = () => {
        setRegion('Other folders')
        choose({ list: true })
      }
      setScene(made)
    }
    begin().catch((error: unknown) => {
      console.error(error)
      if (!over) setBlind(true)
    })
    return () => {
      over = true
      feed.attach(null)
      if (made) aim.current = made.aim()
      made?.stop()
      setScene(null)
    }
  }, [feed, list, open, choose])
  // How it is to look comes before what it is to show, so that nothing is drawn twice.
  useEffect(() => scene?.setLook(look), [scene, look])
  useEffect(() => scene?.setStill(still), [scene, still])
  useEffect(() => scene?.setTurn(turns), [scene, turns])
  useEffect(() => {
    if (scene) feed?.attach(scene)
  }, [scene, feed])

  /* ---- one note ---- */

  const renamed = useAppStore((state) => state.renamed)
  useEffect(() => {
    if (chosen === null || notes.has(chosen)) return
    setChosen(renamed?.from === chosen && notes.has(renamed.to) ? renamed.to : null)
  }, [chosen, notes, renamed])
  // The network may be made anew after the note was asked for.
  useEffect(() => scene?.choose(chosen, folder), [scene, chosen, folder, brain])
  useEffect(() => {
    if (!brain) return
    for (const part of [BrainList, BrainHelp, BrainSources]) void part.prefetch()
    // A card can be taken away at any time, and then there is something to see at once.
    void fetchFlat().catch(() => {})
  }, [brain])

  /** A note to turn to as soon as it is in the picture. */
  const [wanted, setWanted] = useState<NotePath | null>(null)
  const turnTo = useCallback((path: NotePath): void => {
    if (!useAppStore.getState().notes.has(path)) return
    setChosen(path)
    setFolder(null)
    setWanted(path)
  }, [])
  useEffect(() => {
    if (wanted === null || !scene || !brain?.paths.includes(wanted)) return
    scene.turnTo(wanted)
    setWanted(null)
  }, [wanted, scene, brain])
  useEffect(() => {
    const look = (): void => {
      // The other pane may show the neurons as well.
      if (asked === null || (paneId !== undefined && useAppStore.getState().activePaneId !== paneId)) return
      const path = asked
      asked = null
      // Where a note is can only be seen in the picture.
      choose({ list: false })
      turnTo(path)
    }
    look()
    askedHere.add(look)
    return () => void askedHere.delete(look)
  }, [choose, turnTo, paneId])
  const spokenNote = useMemo(() => asSpoken(brain, chosen, folder), [chosen, folder, brain])
  const news = facts.lately.find((one) => noteOf(one) === chosen)

  /* ---- the search ---- */

  const [query, setQuery] = useState('')
  const isSearching = query.trim() !== ''
  // Where no network can be made the notes themselves are looked through. With one, what is typed into a note is no reason to look again.
  const found = useMemo(() => (isSearching ? foundIn(brain?.paths ?? [...notes.keys()], query) : NONE), [isSearching, query, brain, brain ? null : notes])
  const foundWords = !isSearching ? '' : found.length === 0 ? 'No note has this in its name. Ask your notes instead.' : `${count(found.length, 'note')}. Enter opens "${displayName(found[0]!)}".`
  useEffect(() => scene?.find(found), [scene, found])
  const turnedFor = useRef('')
  useEffect(() => {
    // A note that comes or goes meanwhile is no reason to turn again.
    if (!isSearching) turnedFor.current = ''
    if (!scene || !brain || found.length === 0 || turnedFor.current === query) return undefined
    const timer = setTimeout(() => {
      turnedFor.current = query
      // To the region that has most of them.
      const places = new Map(brain.paths.map((path, at) => [path, brain.region[at]!]))
      const many = new Map<number, number>()
      for (const path of found) many.set(places.get(path)!, (many.get(places.get(path)!) ?? 0) + 1)
      const most = [...many].sort((a, b) => b[1] - a[1])[0]![0]
      scene.turnTo(found.find((path) => places.get(path) === most)!)
    }, TURN_MS)
    return () => clearTimeout(timer)
  }, [scene, brain, found, query, isSearching])

  /** Ask is where answers are drawn: it comes beside the neurons, and what an answer rests on is lit here. */
  const askThis = (): void => {
    if (!isSearching) return
    if (paneId !== undefined) useAppStore.getState().setActivePane(paneId)
    openBeside('ask')
    setQuery('')
    void askAnywhere(query)
  }
  const cited = useAsk((state) => state.cited)
  /** The first source of the answer whose lights were put out. More of it may still come. */
  const [putOut, setPutOut] = useState<unknown>(null)
  const sources = cited[0] === putOut ? NONE : cited
  useEffect(() => scene?.sources(sources), [scene, sources])

  /* ---- help, today ---- */

  /** `soon` and then `new`: it comes by itself, the first time on this device. */
  const [help, setHelp] = useState<'no' | 'soon' | 'new' | 'asked'>(() => (helpIsNew() ? 'soon' : 'no'))
  const isHelp = help === 'new' || help === 'asked'
  // Not over a picture that is only just appearing, and not over what the reader is at.
  const isLookedAt = scene !== null && brain !== null && chosen === null && !isSearching
  useEffect(() => {
    if (help !== 'soon' || !isLookedAt) return undefined
    // The same view in the other pane may have said it meanwhile.
    const timer = setTimeout(() => setHelp(helpIsNew() ? 'new' : 'no'), SEEN_MS)
    return () => clearTimeout(timer)
  }, [help, isLookedAt])
  useEffect(() => {
    if (isHelp) helpWasSeen()
  }, [isHelp])
  // It came by itself, so the keys may still be elsewhere, and Escape is meant for it all the same.
  useEffect(() => {
    if (help !== 'new') return undefined
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || focusIsInsideModal()) return
      event.preventDefault()
      setHelp('no')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [help])
  const helpButton = useRef<HTMLButtonElement>(null)
  const closeHelp = (): void => {
    setHelp('no')
    if (help === 'asked') helpButton.current?.focus()
  }

  /** Whether today has had its turn since the tab was opened. */
  const begun = useRef(false)
  const { played } = choices
  useEffect(() => {
    if (begun.current || !feed || !scene || !brain || facts.past !== 'here' || help !== 'no') return
    begun.current = true
    // The clock may have been put back since: then it was not within the hour either.
    const since = Date.now() - played
    if ((since >= 0 && since < AGAIN_MS) || facts.earlier.length === 0) return
    choose({ played: Date.now() })
    feed.sayToday()
    if (still) return
    void batteryIsLow().then((low) => {
      // Something real may have happened while the battery was asked.
      if (!low && document.visibilityState !== 'hidden' && feed.facts().lately.length === 0) feed.play()
    })
  }, [feed, scene, brain, facts.past, facts.earlier, help, played, still, choose])
  const playToday = (): void => {
    if (facts.playing) feed?.stopPlaying()
    else feed?.play()
  }

  /* ---- keys ---- */

  const toggleList = (): void => {
    if (blind || facts.broken) return
    setRegion(null)
    choose({ list: !choices.list })
  }
  const isActive = useAppStore(({ activePaneId }) => paneId === undefined || paneId === activePaneId)
  const giveKeys = useCallback((): void => {
    holder.current?.querySelector<HTMLElement>(list ? '.brain-list' : '.brain-picture [tabindex="0"]')?.focus({ preventScroll: true })
  }, [list])
  // The picture and the list take turns, and whoever looks at one has the keys there.
  const wasList = useRef<boolean | null>(null)
  useEffect(() => {
    if (wasList.current === list || (!list && !scene)) return
    const isFirst = wasList.current === null
    wasList.current = list
    if (!mayTakeFocusOnMount()) return
    // It comes a moment after it was asked for: whoever began to write elsewhere goes on writing.
    if (isFirst && (!isActive || document.activeElement?.closest('input, textarea, [contenteditable="true"]'))) return
    giveKeys()
  }, [list, scene, isActive, giveKeys])
  // A button that goes with what it stood in, as each `Close` does, takes the keys along: they go on in the picture, or in the list.
  const hadKeys = useRef<Element | null>(null)
  useEffect(() => {
    const at = document.activeElement
    if (hadKeys.current?.isConnected === false && (at === null || at === document.body)) giveKeys()
  })
  const onKeyDown = (event: KeyboardEvent): void => {
    const mod = event.ctrlKey || event.metaKey
    const target = event.target as HTMLElement
    const does = ((): (() => void) | undefined => {
      if (event.nativeEvent.isComposing || event.altKey) return undefined
      if (mod) return !event.shiftKey && event.key.toLowerCase() === 'f' ? () => field.current?.focus() : undefined
      if (event.key === 'Escape') {
        if (isHelp) return closeHelp
        if (chosen !== null) return () => setChosen(null)
        if (folder !== null) return () => setFolder(null)
        if (query !== '') return () => setQuery('')
        return sources.length > 0 ? () => setPutOut(cited[0]) : undefined
      }
      if (target.closest('input, textarea, select')) return undefined
      if (event.key === '/') return () => field.current?.focus()
      if (event.key.toLowerCase() === 'l') return toggleList
      // On a button it presses that.
      return event.key === ' ' && !list && !target.closest('button, a, summary') ? playToday : undefined
    })()
    if (!does) return
    event.preventDefault()
    event.stopPropagation()
    does()
  }

  /* ---- what is on the screen ---- */

  const isEmpty = notes.size === 0 && !loading
  const isComing = !isEmpty && !list && (scene === null || brain === null)
  const canPlay = !list && facts.last !== null
  const day = facts.away === null ? '' : dayOf(facts.away, now)
  const awayWords = facts.away === null ? '' : `Not connected since ${day === 'today' ? '' : `${day} `}${clockOf(facts.away)}.`
  // In the list nobody needs to be told how to get there.
  const spoken = list && facts.spoken.endsWith('Press l for the list.') ? '' : facts.spoken

  return (
    <section ref={holder} className={`brain${list ? ' is-list' : ''}${facts.away !== null ? ' is-away' : ''}`} aria-label="Neurons" onKeyDown={onKeyDown} onFocus={(event) => void (hadKeys.current = event.target)}>
      <div className="brain-top">
        {!isEmpty && (
          <form
            className="brain-card brain-find"
            role="search"
            onSubmit={(event) => {
              event.preventDefault()
              if (found[0] !== undefined) open(found[0], 'here')
            }}
          >
            <Icon name="search" size={15} />
            <input
              ref={field}
              type="search"
              aria-label="Find a note, or ask"
              placeholder="Find a note, or ask"
              value={query}
              spellCheck={false}
              autoComplete="off"
              enterKeyHint="go"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing) return
                event.preventDefault()
                askThis()
              }}
            />
            {isSearching && (
              <button type="button" className="brain-ask" title={`Ask your notes (${formatShortcut('Mod+Enter')})`} onClick={askThis}>
                <Icon name="ask" size={14} /> Ask
              </button>
            )}
          </form>
        )}
        {isSearching && !list && <p className="brain-card brain-found">{foundWords}</p>}
        {facts.away !== null && <p className="brain-card brain-away">{awayWords}</p>}
        {!list && !isSearching && sources.length > 0 && (
          <Guard quiet>
            <BrainSources cited={sources} onNote={turnTo} onClose={() => setPutOut(cited[0])} />
          </Guard>
        )}
      </div>

      {!list && <div ref={picture} className="brain-picture" />}
      {isComing && (
        <div className="brain-coming">
          <Outline />
          <p>Putting your notes in their places…</p>
        </div>
      )}
      {isEmpty && (
        <div className="brain-coming">
          <Outline />
          <p>There are no notes yet. The first one becomes the first neuron.</p>
          {mayMake && (
            <button type="button" className="btn btn-primary" onClick={() => void useAppStore.getState().createNoteFromTitle('Untitled')}>
              New note
            </button>
          )}
        </div>
      )}

      {list && !isEmpty && <BrainList facts={facts} look={look} now={now} region={region} sources={sources} found={isSearching ? { paths: found, words: foundWords } : null} onOpen={open} />}

      {!list && !isEmpty && (
        <div className="brain-over">
          <HereNow facts={facts} look={look} now={now} onNote={turnTo} />
          <div className="brain-below">
            {facts.missed > 0 && facts.line === null && (
              <div className="brain-card brain-line">
                <p>While you were away: {count(facts.missed, 'change')}</p>
                <button type="button" className="btn" onClick={() => feed?.playMissed()}>
                  {facts.missed === 1 ? 'Show it' : 'Show them'}
                </button>
                <button type="button" className="brain-close" aria-label="Not now" title="Not now" onClick={() => feed?.forgetMissed()}>
                  <Icon name="close" size={14} />
                </button>
              </div>
            )}
            {facts.line !== null && (
              <div className="brain-card brain-line">
                <p>{facts.line}</p>
                {facts.playing && (
                  <button type="button" className="btn" onClick={() => feed?.stopPlaying()}>
                    Stop
                  </button>
                )}
              </div>
            )}
          </div>
          {chosen !== null && <BrainCard path={chosen} brain={brain} news={news} hasSide={hasSide} onOpen={(how) => open(chosen, how)} onClose={() => setChosen(null)} />}
        </div>
      )}

      <div className="brain-tools" role="group" aria-label="View">
        {!list && (
          <button type="button" className="brain-button" aria-label="All neurons" title="All neurons (0)" onClick={() => scene?.whole()}>
            <Icon name="brain" size={16} />
          </button>
        )}
        {!blind && !facts.broken && (
          <button type="button" className="brain-button" aria-label={list ? 'Show the neurons' : 'Show as a list'} title={`${list ? 'Show the neurons' : 'Show as a list'} (l)`} onClick={toggleList}>
            <Icon name={list ? 'brain' : 'menu'} size={16} />
          </button>
        )}
        <button
          ref={helpButton}
          type="button"
          className="brain-button"
          aria-label="What do the lights mean?"
          title="What do the lights mean?"
          aria-expanded={isHelp}
          onClick={() => (isHelp ? closeHelp() : setHelp('asked'))}
        >
          <span aria-hidden="true">?</span>
        </button>
        <BrainMenu
          choices={[
            ...(facts.moved ? [{ id: 'back', label: 'Put the folders back', hint: 'Each to its own place', run: () => feed?.freeFolders() }] : []),
            { id: 'turn', label: 'Sway a little when at rest', on: turns, ...(still && { off: 'Nothing moves while it is held still.' }), run: () => choose({ turn: !turns }) },
            { id: 'still', label: 'Hold still', hint: 'No movement at all; lights only', on: still, run: () => choose({ still: !still }) },
            { id: 'say', label: 'Say what happens', hint: 'For screen readers', on: choices.say, run: () => choose({ say: !choices.say }) },
            {
              id: 'play',
              label: facts.last !== null && new Date(facts.last).toDateString() !== new Date(now).toDateString() ? 'Play the last day again' : 'Play today again',
              ...(!canPlay && { off: list ? 'It is played in the picture, and not in the list.' : 'There is nothing to play.' }),
              run: () => void feed?.play(),
            },
          ]}
        />
      </div>

      {isHelp && (
        <Guard quiet>
          <BrainHelp look={look} isTouch={isTouch} wasAsked={help === 'asked'} onClose={closeHelp} />
        </Guard>
      )}

      <p role="status" className="brain-spoken">
        {choices.say ? spoken : ''}
      </p>
      <p aria-live="polite" className="brain-spoken">
        {isSearching ? foundWords : spokenNote}
      </p>
      <p aria-live="polite" className="brain-spoken">
        {awayWords}
      </p>
    </section>
  )
}
