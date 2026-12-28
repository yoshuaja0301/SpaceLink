/**
 * SpaceLink — at the foot of the backlinks: where this note leads, and which
 * other notes it names without a link. The second is worked out only while its
 * section is open, and only once the typing rests.
 */
import type { JSX } from 'react'
import { useEffect, useMemo, useState } from 'react'

import { whyNot, whyNotMake } from '../core/vault/access'
import { indexNow, plainName, useAppStore } from '../state/store'
import type { Note, NotePath } from '../types'
import { Section, ShowMore, splitAt } from './BacklinksPanel'
import { Icon } from './Icon'
import { openAtLine } from './openAtLine'
import { linkMentions, namesOf, namesWithoutLink, outgoingLinks, shortestTarget } from './outgoing'
import type { NamedNote, OutgoingLink } from './outgoing'
import type { UnlinkedMention } from './BacklinksPanel'
import { useRested } from './useRested'

const COLLAPSE_KEY = 'spacelink.outgoingCollapsed'
const SHOWN = 50
const STEP = 200

type SectionId = 'links' | 'names'

function loadCollapsed(): SectionId[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(COLLAPSE_KEY) ?? '[]')
    return Array.isArray(stored) ? stored.filter((id): id is SectionId => id === 'links' || id === 'names') : []
  } catch {
    return []
  }
}

function NamesSection({ path, readOnly }: { path: NotePath; readOnly: string | null }): JSX.Element {
  const live = useAppStore((state) => state.notes)
  const notes = useRested(live, path)
  const [shown, setShown] = useState(SHOWN)
  useEffect(() => setShown(SHOWN), [path])

  const note = notes.get(path)
  const named = useMemo<NamedNote[]>(() => {
    if (!note) return []
    const { attachments } = useAppStore.getState()
    const index = indexNow()
    const linked = new Set(outgoingLinks(note, index, attachments).flatMap((link) => link.path ?? []))
    return namesWithoutLink(note, namesOf(notes), linked, index)
  }, [note, notes])

  const link = async (target: NotePath, mentions: readonly UnlinkedMention[]): Promise<void> => {
    const { changeNote, notes: now } = useAppStore.getState()
    const name = now.get(path)?.name ?? path
    const answer = await changeNote(
      path,
      (text) => linkMentions(text, mentions, shortestTarget(target, path, indexNow())) ?? { refused: `"${name}" has changed. Look again where the name is now.` },
    )
    if (answer === 'missing') useAppStore.getState().pushToast(`"${name}" is not there any more.`, 'error')
  }

  if (named.length === 0) {
    return (
      <div className="empty-state">
        <p>This note names no other note without a link.</p>
      </div>
    )
  }
  return (
    <>
      {named.slice(0, shown).map(({ path: target, mentions }) => {
        const title = titleOf(notes, target)
        return (
          <div className="backlink-group finding-named" key={target}>
            <div className="finding-line">
              <button
                type="button"
                className="nav-item"
                title={target}
                data-preview={target}
                data-preview-from={path}
                onClick={() => useAppStore.getState().openPath(target)}
              >
                <Icon name="file" size={13} />
                <span className="nav-item-title">{title}</span>
                <span className="tag-count">{mentions.length}</span>
              </button>
              {mentions.length > 1 && (
                <button
                  type="button"
                  className="btn btn-ghost finding-do"
                  aria-label={`Link all ${mentions.length} places that name ${title}`}
                  disabled={readOnly !== null}
                  title={readOnly ?? undefined}
                  onClick={() => void link(target, mentions)}
                >
                  Link all
                </button>
              )}
            </div>
            {mentions.slice(0, 20).map((mention) => {
              const parts = splitAt(mention.context, mention.contextStart, mention.text.length)
              return (
                <div className="finding-line" key={mention.start}>
                  <button type="button" className="backlink-context" title={`Line ${mention.line}`} onClick={() => openAtLine(path, mention.line)}>
                    {parts.before}
                    <mark className="backlink-match">{parts.match}</mark>
                    {parts.after}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost finding-do"
                    aria-label={`Link ${title} on line ${mention.line}`}
                    disabled={readOnly !== null}
                    title={readOnly ?? undefined}
                    onClick={() => void link(target, [mention])}
                  >
                    Link
                  </button>
                </div>
              )
            })}
          </div>
        )
      })}
      <ShowMore total={named.length} showing={shown} onClick={() => setShown(shown + STEP)} />
    </>
  )
}

const titleOf = (notes: ReadonlyMap<NotePath, Note>, path: NotePath): string => notes.get(path)?.parsed.title || plainName(path)

/** A name of a file that is no note cannot be made from here. */
const isNoteName = (target: string): boolean => /\.md$/i.test(target) || !/\.[a-z\d]{1,8}$/i.test(target)

const noteNamed = (target: string): NotePath => (/\.md$/i.test(target) ? target : `${target}.md`)

function LinkRow({ link, from, notes }: { link: OutgoingLink; from: NotePath; notes: ReadonlyMap<NotePath, Note> }): JSX.Element {
  const why = useAppStore(({ adapter }) => {
    if (link.path !== null) return null
    return adapter?.writable !== true ? 'This vault is read-only.' : whyNotMake(adapter, noteNamed(link.target))
  })
  const { path, target, times } = link
  const often = times > 1 && (
    <span className="tag-count" title={`${times} times`} aria-label={`${times} times`}>
      {times}
    </span>
  )
  if (path === null) {
    return (
      <div className="finding-line">
        <span className="nav-item finding-missing" title={`"${target}" is not in this vault`}>
          <Icon name="file" size={13} />
          <span className="nav-item-title">
            {target}
            <span className="finding-note finding-below">Not in this vault</span>
          </span>
          {often}
        </span>
        {isNoteName(target) && (
          <button
            type="button"
            className="btn btn-ghost finding-do"
            aria-label={`Create ${target}`}
            disabled={why !== null}
            title={why ?? undefined}
            onClick={() => void useAppStore.getState().openLink(target, from)}
          >
            Create
          </button>
        )}
      </div>
    )
  }
  return (
    <button
      type="button"
      className="nav-item"
      title={path}
      data-preview={path}
      data-preview-from={from}
      onClick={() => useAppStore.getState().openFile(path)}
    >
      <Icon name={/\.canvas$/i.test(path) ? 'canvas' : /\.base$/i.test(path) ? 'base' : 'file'} size={13} />
      <span className="nav-item-title">{titleOf(notes, path)}</span>
      {often}
    </button>
  )
}

export function OutgoingLinks({ path }: { path: NotePath }): JSX.Element {
  const notes = useAppStore((state) => state.notes)
  const index = useAppStore((state) => state.index)
  const attachments = useAppStore((state) => state.attachments)
  const readOnly = useAppStore(({ adapter }) => (adapter?.writable !== true ? 'This vault is read-only.' : whyNot(adapter, path)))
  const [collapsed, setCollapsed] = useState(loadCollapsed)
  const [shown, setShown] = useState(SHOWN)
  useEffect(() => setShown(SHOWN), [path])

  const note = notes.get(path)
  const links = useMemo(() => (note ? outgoingLinks(note, index, attachments) : []), [note, index, attachments])

  const toggle = (id: SectionId): void => {
    const next = collapsed.includes(id) ? collapsed.filter((one) => one !== id) : [...collapsed, id]
    setCollapsed(next)
    try {
      localStorage.setItem(COLLAPSE_KEY, JSON.stringify(next))
    } catch {
      /* private mode: the sections just open again next time */
    }
  }

  return (
    <div className="finding-links">
      <Section title="Links in this note" count={links.length} collapsed={collapsed.includes('links')} onToggle={() => toggle('links')}>
        {links.length === 0 ? (
          <div className="empty-state">
            <p>This note links to nothing in this vault.</p>
          </div>
        ) : (
          <>
            {links.slice(0, shown).map((link) => (
              <LinkRow key={link.path ?? `? ${link.target}`} link={link} from={path} notes={notes} />
            ))}
            <ShowMore total={links.length} showing={shown} onClick={() => setShown(shown + STEP)} />
          </>
        )}
      </Section>
      <Section
        title="Names of other notes without a link"
        collapsed={collapsed.includes('names')}
        onToggle={() => toggle('names')}
      >
        {!collapsed.includes('names') && <NamesSection path={path} readOnly={readOnly} />}
      </Section>
    </div>
  )
}

export default OutgoingLinks
