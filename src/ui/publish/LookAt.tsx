/**
 * SpaceLink — what a person has to see before a folder becomes a website: first
 * the notes that its pages name and that stay behind, then the rest.
 */
import { useId, useRef, useState } from 'react'
import type { JSX, ReactNode, Ref } from 'react'

import type { PrivateLink, SiteChoices, SitePlan } from '../../core/publish/plan'
import { baseName } from '../../core/vault/paths'
import type { NotePath } from '../../types'
import { counted, inside, linkedNotPublished } from './words'

/** As many as one takes in at a glance. The rest is one press away, and said to be there. */
const AT_ONCE = 20
/** From here on there is a field to look for a name in. */
const TO_SEARCH = 12

/** A list that shows its first entries, and the others when asked to. */
function Entries<Item>({
  items,
  draw,
  keyOf,
  label,
}: {
  items: readonly Item[]
  draw(item: Item): ReactNode
  keyOf(item: Item): string
  label: string
}): JSX.Element {
  const [all, setAll] = useState(false)
  const list = useRef<HTMLUListElement>(null)
  // Three more are shown rather than a button that hides three.
  const shown = all || items.length <= AT_ONCE + 3 ? items : items.slice(0, AT_ONCE)
  const showAll = (): void => {
    setAll(true)
    // The button is gone then, and whoever pressed it reads on where it stood.
    requestAnimationFrame(() => (list.current?.children[AT_ONCE] as HTMLElement | undefined)?.focus())
  }
  return (
    <>
      <ul className="website-list" aria-label={label} ref={list}>
        {shown.map((item) => (
          <li key={keyOf(item)} tabIndex={-1}>
            {draw(item)}
          </li>
        ))}
      </ul>
      {shown.length < items.length && (
        <button type="button" className="btn website-more-names" onClick={showAll}>
          Show the other {(items.length - shown.length).toLocaleString('en')}
        </button>
      )}
    </>
  )
}

const quoted = (path: NotePath): string => `"${baseName(path).replace(/\.md$/i, '')}"`

/** `linked from "Start" and 2 more`, which opens when there are more. */
function From({ from, folder }: { from: readonly NotePath[]; folder: string }): JSX.Element {
  if (from.length === 1) return <div className="website-from">linked from {quoted(from[0]!)}</div>
  return (
    <details className="website-from">
      <summary>
        linked from {quoted(from[0]!)} and {(from.length - 1).toLocaleString('en')} more
      </summary>
      <ul>
        {from.map((path) => (
          <li key={path}>{inside(path, folder)}</li>
        ))}
      </ul>
    </details>
  )
}

interface LinkedProps {
  plan: SitePlan
  folder: string
  words: SiteChoices['words']
  /** Off while it is made: the words are on the pages by then. */
  isFixed: boolean
  onWords(words: SiteChoices['words']): void
  heading: Ref<HTMLElement>
}

/**
 * The heart of it. The names of these notes would be read by strangers, and
 * nobody remembers each link in a folder. Those that are in the vault come
 * first: a name that leads nowhere is often only a note not written yet, and
 * there may be hundreds of them.
 */
export function Linked({ plan, folder, words, isFixed, onWords, heading }: LinkedProps): JSX.Element {
  const id = useId()
  const [search, setSearch] = useState('')
  const links = plan.private
  const wanted = search.trim().toLowerCase()
  const found =
    wanted === ''
      ? links
      : links.filter(({ label, target, from }) => [label, target ?? '', ...from].some((text) => text.toLowerCase().includes(wanted)))
  const optedOut = new Set(plan.optedOut)
  const groups: [title: string, links: PrivateLink[]][] = [
    ['In your vault, but not on this website', found.filter(({ target }) => target !== null)],
    ['Not in your vault, or not yours to see', found.filter(({ target, isFile }) => target === null && !isFile)],
    ['Files that are not in your vault, or not yours to see', found.filter(({ isFile }) => isFile)],
  ]
  return (
    <details className="website-linked" open>
      <summary ref={heading}>
        <strong>{linkedNotPublished(links)}</strong>
      </summary>
      <p>
        {words === 'keep'
          ? 'What is in these notes stays private. But the words of each link, often the name of the note, can be read by everybody. So can an address that stays as typed.'
          : 'What is in these notes stays private, and each link to one and each address of one says "not published". A name that is typed without a link stays, and so does an address that is marked so.'}
      </p>
      <fieldset className="website-words" disabled={isFixed}>
        <legend>The words of these links</legend>
        {(
          [
            ['keep', 'Keep the words'],
            ['hide', 'Write "not published" instead'],
          ] as const
        ).map(([value, text]) => (
          <label key={value}>
            <input type="radio" name={id} checked={words === value} onChange={() => onWords(value)} />
            {text}
          </label>
        ))}
      </fieldset>
      {links.length > TO_SEARCH && (
        <div className="website-search">
          <input
            type="search"
            className="input"
            aria-label="Find a name in this list"
            placeholder="Find a name in this list"
            value={search}
            autoComplete="off"
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
          <span role="status">
            {wanted === '' ? '' : `${found.length.toLocaleString('en')} of ${links.length.toLocaleString('en')}`}
          </span>
        </div>
      )}
      {groups.map(
        ([title, some]) =>
          some.length > 0 && (
            <section key={title}>
              <h4>
                {title} <span>{some.length.toLocaleString('en')}</span>
              </h4>
              <Entries
                items={some}
                label={title}
                keyOf={({ target, label, isFile }) => target ?? `${isFile ? 'file' : ''} ${label}`}
                draw={({ target, label, from, stays }) => (
                  <>
                    <span className="website-name">{label}</span>
                    {target !== null && (
                      <span className="website-where">
                        {inside(target, '')}
                        {optedOut.has(target) && ', which says publish: false'}
                      </span>
                    )}
                    {stays && <span className="website-where">stays as typed: {stays.join(', ')}</span>}
                    <From from={from} folder={folder} />
                  </>
                )}
              />
            </section>
          ),
      )}
      {wanted !== '' && found.length === 0 && <p>No name in this list has that in it.</p>}
    </details>
  )
}

interface RestProps {
  plan: SitePlan
  choices: SiteChoices
  /** Notes that stay out as they are templates, memory or bookmarks. */
  aside: readonly NotePath[]
}

/** The other things to know, each a line that opens to a list of names. */
export function Rest({ plan, choices, aside }: RestProps): JSX.Element {
  const { outside, optedOut, photos, unsaved, unsafe, tables, canvases } = plan
  const { folder } = choices
  const is = (some: readonly unknown[], one: string, many: string): string => (some.length === 1 ? one : many)
  const lines: [paths: readonly NotePath[], title: string, about: string][] = [
    [
      photos,
      `${counted(photos.length, 'photo')} may tell where ${is(photos, 'it was', 'they were')} taken`,
      'SpaceLink does not take this out. Remove it in your photo app, or leave the photos out.',
    ],
    choices.outside
      ? [
          outside,
          `${counted(outside.length, 'file')} from outside this folder ${is(outside, 'goes', 'go')} along`,
          'Pages of this website show or link them. Take off the tick above to leave them out.',
        ]
      : [
          outside,
          `${counted(outside.length, 'file')} from outside this folder ${is(outside, 'stays', 'stay')} out`,
          'Pages of this website show or link them. Their places stay empty there, unless you tick above to take them along.',
        ],
    [
      optedOut,
      `${counted(optedOut.length, 'note')} left out, because ${is(optedOut, 'it says', 'they say')} publish: false`,
      'Take that property out of a note to publish it.',
    ],
    [
      aside,
      `${counted(aside.length, 'note')} left out: templates, the memory of the AIs or your bookmarks`,
      'They are only published when you choose the folder they are in.',
    ],
    [
      unsaved,
      `${counted(unsaved.length, 'note')} ${is(unsaved, 'holds', 'hold')} text that is not saved yet. It goes along.`,
      'The website has what you see in the app now.',
    ],
    [
      unsafe,
      `${counted(unsafe.length, 'file')} left out, because a browser would run ${is(unsafe, 'it', 'them')}`,
      'Pages, scripts and style sheets could do things on your website that you did not mean. So could drawings with such parts in them.',
    ],
    [
      tables,
      `${counted(tables.length, 'page')} ${is(tables, 'shows', 'show')} a table that is not part of this website`,
      'Tables of your notes and their properties stay out. A line in brackets says so in their place. Tables typed in a note go along.',
    ],
    [
      canvases,
      `${counted(canvases.length, 'page')} ${is(canvases, 'shows', 'show')} a canvas that is not part of this website`,
      'A line in brackets says so in its place.',
    ],
  ]
  return (
    <>
      {lines.map(
        ([paths, title, text]) =>
          paths.length > 0 && (
            <details key={text} className="website-line">
              <summary>{title}</summary>
              <p>{text}</p>
              <Entries items={paths} label={title} keyOf={(path) => path} draw={(path) => inside(path, folder)} />
            </details>
          ),
      )}
    </>
  )
}
