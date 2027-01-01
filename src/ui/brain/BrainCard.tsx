/** SpaceLink — the note that is chosen among the neurons: what it is, who last changed it, and the ways to open it. */
import type { JSX } from 'react'
import { useEffect, useId, useRef, useState } from 'react'

import type { Brain } from '../../core/brain/places'
import { endOf } from '../../core/history/changes'
import { plainName, useAppStore } from '../../state/store'
import type { ChangeEntry, NotePath } from '../../types'
import { clockOf, count, dayOf, whoIn } from '../changeWords'
import { historyHere } from '../useHistory'
import { Icon } from '../Icon'

/** The notes at the other ends of its links, and the region it is in. */
export function placeOf(brain: Brain | null, path: NotePath): { links: number; region: string | null } {
  const at = brain?.paths.indexOf(path) ?? -1
  if (!brain || at === -1) return { links: 0, region: null }
  let links = 0
  for (const end of brain.links) if (end === at) links += 1
  return { links, region: brain.regions[brain.region[at]!]?.name ?? null }
}

/** `Kenapa Rust, Proyek SpaceLink, 28 links.`, or what a chosen folder is and which keys move it, for whoever cannot see the picture. */
export function asSpoken(brain: Brain | null, path: NotePath | null, folder: string | null = null): string {
  if (path === null) {
    const one = brain?.regions.find(({ key }) => key === folder)
    return one ? `${one.name}, ${count(one.count, 'note')}. Alt and the arrows move it.` : ''
  }
  const { links, region } = placeOf(brain, path)
  return `${[plainName(path), region, count(links, 'link')].filter(Boolean).join(', ')}.`
}

const whenWas = (time: number): string => {
  const day = dayOf(time)
  return day === 'today' || day === 'yesterday' ? `${day} ${clockOf(time)}` : day
}

/** `Last changed by Claude Code, today 14:02` */
export function lastWords(entry: Pick<ChangeEntry, 'action' | 'actor' | 'time' | 'until'>): string {
  const { action, actor } = entry
  const did = action === 'create' ? 'Created' : action === 'rename' ? 'Last renamed' : 'Last changed'
  const who = actor.kind === 'outside' ? 'outside SpaceLink' : `by ${whoIn(actor)}`
  return `${did} ${who}, ${whenWas(endOf(entry as ChangeEntry))}`
}

/** Who last changed a note. Asked again each time `news` is another one. */
function useLast(path: NotePath, news: unknown): string | null {
  const mtime = useAppStore((state) => state.notes.get(path)?.mtime ?? 0)
  const [last, setLast] = useState<{ path: NotePath; words: string } | null>(null)
  const history = useAppStore((state) => state.adapter?.history)
  useEffect(() => {
    let over = false
    void historyHere()
      ?.list({ path, limit: 1 })
      .then(({ entries }) => !over && entries[0] && setLast({ path, words: lastWords(entries[0]) }), () => {})
    return () => {
      over = true
    }
  }, [path, news, history])
  if (last?.path === path) return last.words
  return mtime > 0 ? `Last changed ${whenWas(mtime)}` : null
}

export interface BrainCardProps {
  path: NotePath
  brain: Brain | null
  /** The last that happened to it. */
  news: unknown
  /** Whether there is room for a pane beside this one. */
  hasSide: boolean
  onOpen(how: 'here' | 'new' | 'side'): void
  onClose(): void
}

export function BrainCard({ path, brain, news, hasSide, onOpen, onClose }: BrainCardProps): JSX.Element {
  const titleId = useId()
  const card = useRef<HTMLElement>(null)
  // Where there is so little room that it is below the picture, one is to see it all the same.
  useEffect(() => {
    // In braces: a browser may answer with a promise, which is no way to end this.
    card.current?.scrollIntoView?.({ block: 'nearest' })
  }, [path])
  const last = useLast(path, news)
  const { links } = placeOf(brain, path)
  const folder = path.slice(0, Math.max(0, path.lastIndexOf('/')))
  return (
    <section ref={card} className="brain-card brain-note" aria-labelledby={titleId}>
      <h2 id={titleId}>
        <button type="button" data-preview={path} onClick={(event) => onOpen(event.ctrlKey || event.metaKey ? 'new' : 'here')}>
          {plainName(path)}
        </button>
      </h2>
      <button type="button" className="brain-close" aria-label="Close" title="Close (Esc)" onClick={onClose}>
        <Icon name="close" size={14} />
      </button>
      <p>
        {folder === '' ? 'Not in a folder' : <bdi>{folder}</bdi>} · {count(links, 'link')}
      </p>
      {last !== null && <p>{last}</p>}
      <div className="brain-buttons">
        <button type="button" className="btn btn-primary" onClick={(event) => onOpen(event.ctrlKey || event.metaKey ? 'new' : 'here')}>
          Open
        </button>
        <button type="button" className="btn" onClick={() => onOpen(hasSide ? 'side' : 'new')}>
          {hasSide ? 'Open to the side' : 'Open in a new tab'}
        </button>
      </div>
    </section>
  )
}
