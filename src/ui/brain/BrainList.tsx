/**
 * SpaceLink — the neurons as a list: the same facts as ordinary text, for a
 * screen reader and for whoever would rather read. It is made of the same
 * happenings as the lights, so it cannot say something else.
 */
import type { JSX, KeyboardEvent, MouseEvent, ReactNode } from 'react'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'

import { colourOf } from '../../core/brain/colours'
import type { Look } from '../../core/brain/colours'
import { straight } from '../../core/brain/known'
import type { Happening } from '../../core/brain/lights'
import type { Brain } from '../../core/brain/places'
import { said, saidOfMany } from '../../core/brain/words'
import { displayName } from '../../core/vault/paths'
import { useAppStore } from '../../state/store'
import type { CitedNote, NotePath, Proposal } from '../../types'
import { clockOf, count, dayOf } from '../changeWords'
import { suggested, whyNotMine } from '../suggestions'
import { useWaiting } from '../waiting'
import { notesOf } from './BrainSources'
import { Today, rowsOf } from './HereNow'
import { KEPT, linesOf } from './useBrain'
import type { Facts } from './useBrain'

export type OpenNote = (path: NotePath, how: 'here' | 'new') => void

/** So many notes of a folder are shown at once. */
const NOTES = 200

/** Text that can be pressed: a button would not break in a line as the words around it do. */
function Pressed({ onPress, children, ...rest }: { onPress(event: MouseEvent | KeyboardEvent): void; children: ReactNode; title?: string; 'data-preview'?: string }): JSX.Element {
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
    event.preventDefault()
    onPress(event)
  }
  return (
    <span role="link" tabIndex={0} className="brain-link" onClick={onPress} onKeyDown={onKeyDown} {...rest}>
      {children}
    </span>
  )
}

const NoteLink = ({ path, onOpen, children }: { path: NotePath; onOpen: OpenNote; children: ReactNode }): JSX.Element => (
  <Pressed data-preview={path} title={path} onPress={(event) => onOpen(path, event.ctrlKey || event.metaKey ? 'new' : 'here')}>
    {children}
  </Pressed>
)

/** A sentence about a note, whose names lead to the notes that are still there. Each name stands for itself, whichever way it is written. */
export function Sentence({ one, onOpen }: { one: Happening; onOpen: OpenNote }): JSX.Element {
  const notes = useAppStore((state) => state.notes)
  const words = said(one)
  const parts: ReactNode[] = []
  let from = 0
  let leads = false
  // One that only moved has one name, and that is where it is now.
  const paths = one.to !== undefined && displayName(one.to) === displayName(one.note) && !notes.has(one.note) ? [one.to] : [one.note, one.to]
  for (const path of paths) {
    if (path === undefined) continue
    const name = straight(displayName(path))
    // Where the name itself has quotes in it, it stands between other ones.
    const at = words.indexOf(name.includes('"') ? `“${name}”` : `"${name}"`, from)
    if (at === -1) continue
    leads ||= notes.has(path)
    parts.push(words.slice(from, at + 1), <bdi key={path}>{notes.has(path) ? <NoteLink path={path} onOpen={onOpen} children={name} /> : name}</bdi>)
    from = at + 1 + name.length
  }
  parts.push(words.slice(from))
  // A long name is cut in the sentence, and one that only moved is not said twice.
  const now = one.word === 'renamed' ? one.to! : one.note
  if (!leads && notes.has(now)) parts.push(' ', <NoteLink key={now} path={now} onOpen={onOpen} children="Show the note" />)
  return <>{parts.map((part, place) => (typeof part === 'string' ? <Fragment key={place}>{part}</Fragment> : part))}</>
}

/** One line for each of `lines`, and how many more there are. */
function Happened({ lines, left, look, onOpen }: { lines: readonly Happening[][]; left: number; look: Look; onOpen: OpenNote }): JSX.Element {
  return (
    <ul className="brain-happened">
      {lines.map((group) => {
        const one = group[0]!
        return (
          <li key={`${one.at} ${one.word} ${one.note} ${one.to ?? ''} ${one.who?.key ?? ''}`} style={{ '--who': colourOf(one.who, look) } as React.CSSProperties}>
            <time dateTime={new Date(one.at).toISOString()}>{clockOf(one.at)}</time>
            <span>{group.length === 1 ? <Sentence one={one} onOpen={onOpen} /> : saidOfMany([...group].reverse())}</span>
          </li>
        )
      })}
      {left > 0 && (
        <li className="brain-left">
          <Pressed onPress={() => useAppStore.getState().openChanges()}>{left.toLocaleString('en')} more in Changes</Pressed>
        </li>
      )}
    </ul>
  )
}

function Notes({ paths, onOpen }: { paths: readonly NotePath[]; onOpen: OpenNote }): JSX.Element {
  const [shown, setShown] = useState(NOTES)
  const list = useRef<HTMLUListElement>(null)
  // The button may be gone with the last of them: the keys go on at the first that is new.
  useEffect(() => {
    if (shown > NOTES) list.current?.children[shown - NOTES]?.querySelector<HTMLElement>('[role="link"]')?.focus()
  }, [shown])
  return (
    <>
      <ul ref={list}>
        {paths.slice(0, shown).map((path) => (
          <li key={path}>
            <NoteLink path={path} onOpen={onOpen}>
              <bdi>{displayName(path)}</bdi>
            </NoteLink>
          </li>
        ))}
      </ul>
      {paths.length > shown && (
        <button type="button" className="btn" onClick={() => setShown(shown + NOTES)}>
          Show {Math.min(NOTES, paths.length - shown).toLocaleString('en')} more
        </button>
      )}
    </>
  )
}

function Folder({ brain, place, isOpen, onOpen }: { brain: Brain; place: number; isOpen: boolean; onOpen: OpenNote }): JSX.Element {
  const { name, count: many } = brain.regions[place]!
  const holder = useRef<HTMLDetailsElement>(null)
  const [open, setOpen] = useState(isOpen)
  useEffect(() => {
    if (!isOpen) return
    setOpen(true)
    holder.current?.querySelector('summary')?.focus()
    holder.current?.scrollIntoView?.({ block: 'start' })
  }, [isOpen])
  const paths = useMemo(
    () => (open ? brain.paths.filter((_, at) => brain.region[at] === place).sort((a, b) => displayName(a).localeCompare(displayName(b))) : []),
    [open, brain, place],
  )
  return (
    <details ref={holder} open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <bdi>{name}</bdi> <small>{count(many, 'note')}</small>
      </summary>
      {open && <Notes paths={paths} onOpen={onOpen} />}
    </details>
  )
}

const openSuggestion = ({ id }: Proposal): void => useAppStore.getState().openChanges({ waiting: true, proposal: id })

export interface BrainListProps {
  facts: Facts
  look: Look
  now: number
  /** The region to open: that of the small folders, when its name was pressed in the picture. */
  region: string | null
  /** The notes that are lit because an answer rests on them. */
  sources: readonly CitedNote[]
  /** While something is searched for: the notes found, and nothing else. */
  found: { paths: readonly NotePath[]; words: string } | null
  onOpen: OpenNote
}

export function BrainList({ facts, look, now, region, sources, found, onOpen }: BrainListProps): JSX.Element {
  const { brain, lately, left, earlier, past } = facts
  const { list } = useWaiting()
  const mine = list.filter((proposal) => whyNotMine(proposal) === undefined)
  const rows = rowsOf(facts, now)
  const day = earlier[0] && dayOf(earlier[0].at, now)
  const before = useMemo(() => linesOf(earlier), [earlier])
  const total = useAppStore((state) => state.notes.size)
  const order = useMemo(() => brain?.regions.map((_, place) => place).sort((a, b) => brain.regions[a]!.name.localeCompare(brain.regions[b]!.name)) ?? [], [brain])
  if (found !== null) {
    return (
      <div className="brain-list" tabIndex={-1}>
        <div>
          <h2>Found</h2>
          <p>{found.words}</p>
          <Notes paths={found.paths} onOpen={onOpen} />
        </div>
      </div>
    )
  }
  return (
    <div className="brain-list" tabIndex={-1}>
      <div>
        <p className="brain-sum">
          {count(total, 'note')}
          {brain !== null && `, ${count(brain.links.length / 2, 'link')}`}
        </p>
        {sources.length > 0 && (
          <section>
            <h2>Sources</h2>
            <p>What is shown in Ask comes from here:</p>
            <ul>
              {notesOf(sources).map(({ path, name, words }) => (
                <li key={path}>
                  {words}: <NoteLink path={path} onOpen={onOpen} children={<bdi>{name}</bdi>} />
                </li>
              ))}
            </ul>
          </section>
        )}
        {past !== 'none' && (
          <section>
            <h2>Today</h2>
            {past === 'asked' ? <p>Asking the server…</p> : rows.length > 0 ? <Today rows={rows} look={look} onNote={(path) => onOpen(path, 'here')} /> : <p>Nothing has changed yet.</p>}
          </section>
        )}
        {mine.length > 0 && (
          <section>
            <h2>Waiting for you</h2>
            <ul>
              {mine.map((proposal) => (
                <li key={proposal.id}>
                  <Pressed onPress={() => openSuggestion(proposal)}>{suggested(proposal)}</Pressed>
                </li>
              ))}
            </ul>
          </section>
        )}
        <section>
          <h2>What happened</h2>
          {lately.length > 0 ? <Happened lines={linesOf(lately)} left={left} look={look} onOpen={onOpen} /> : <p>Nothing since this was opened.</p>}
          {past === 'failed' && <p>What happened before could not be read.</p>}
          {day !== undefined && (
            <>
              <h3>{day === 'today' ? 'Earlier today' : day === 'yesterday' ? 'Yesterday' : `On ${day}`}</h3>
              <Happened lines={before.slice(0, KEPT)} left={Math.max(0, before.length - KEPT)} look={look} onOpen={onOpen} />
            </>
          )}
        </section>
        {brain !== null && order.length > 0 && (
          <section>
            <h2>Folders</h2>
            {order.map((place) => (
              <Folder key={brain.regions[place]!.name} brain={brain} place={place} isOpen={brain.regions[place]!.name === region} onOpen={onOpen} />
            ))}
          </section>
        )}
      </div>
    </div>
  )
}
