/**
 * SpaceLink — the Changes tab: everything that happened to the vault, by whom,
 * and one change of it opened beside the list.
 *
 * Changes are grouped by who made them in one sitting, because that is how the
 * reader thinks of it: "what Claude did this morning". Where there is no room
 * for both, the opened change takes the place of the list.
 */
import type { JSX, KeyboardEvent as ReactKeyboardEvent } from 'react'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { groupChanges, sameActor } from '../core/history/changes'
import type { ChangeGroup } from '../core/history/changes'
import { useAppStore } from '../state/store'
import type { Actor, ChangeEntry, ChangeQuery, Proposal, VaultHistory } from '../types'
import { ChangeDetail } from './ChangeDetail'
import { ChangeRow, Who } from './ChangeRow'
import { HistoryOff, OlderPc } from './HistoryPanel'
import { ProposalView } from './ProposalView'
import { WaitingList } from './WaitingList'
import { isDeletion, useChangeList, whyNot } from './changeList'
import { count, nameOf, stretchOf, whoOf } from './changeWords'
import { sayUndone, undoChange } from './undo'
import { askToUndo, useHistoryState } from './useHistory'
import { followWaiting, useWaiting } from './waiting'

type Part = 'waiting' | 'all'
type Filter = 'everyone' | 'ai' | 'person' | 'outside' | 'deleted'
const FILTERS: readonly { id: Filter; label: string }[] = [
  { id: 'everyone', label: 'Everyone' },
  { id: 'ai', label: 'AIs' },
  { id: 'person', label: 'People' },
  { id: 'outside', label: 'Outside' },
  { id: 'deleted', label: 'Deleted' },
]
const NOTHING: Record<Filter, string> = {
  everyone: 'No changes yet. Changes made from now on are listed here.',
  ai: 'No AI has changed anything yet.',
  person: 'Nobody has changed anything yet.',
  outside: 'Nothing was changed outside SpaceLink.',
  deleted: 'No deleted notes.',
}

/** Rows of a group drawn at first. An AI may change thousands of notes in one go. */
const ROWS = 50
const MORE_ROWS = 500

const actorKey = (actor: Actor): string => JSON.stringify([actor.kind, actor.via, actor.id])

/** Everybody who is in one of the lists, in the order they were met. */
function useNames(entries: readonly ChangeEntry[]): Actor[] {
  const names = useRef(new Map<string, Actor>())
  return useMemo(() => {
    for (const { actor } of entries) {
      const key = actorKey(actor)
      if (!names.current.has(key)) names.current = new Map(names.current).set(key, actor)
    }
    return [...names.current.values()]
  }, [entries])
}

interface GroupProps {
  history: VaultHistory
  group: ChangeGroup
  /** Nothing is left out of it, but what was not fetched yet. */
  whole: boolean
  /** The entry that is open, when it is one of these. */
  open: string | null
  onOpen(entry: ChangeEntry): void
  onUndo(entry: ChangeEntry): Promise<void>
}

const Group = memo(
  function Group({ history, group, whole, open, onOpen, onUndo }: GroupProps): JSX.Element {
    const [rows, setRows] = useState(ROWS)
    // What can be undone of it depends on the rules.
    useAppStore((state) => state.accessEpoch)
    const left = group.entries.length - rows
    const title = `${whoOf(group.actor)} · ${stretchOf(group.from, group.to)} · ${count(group.notes, 'note')}`
    return (
      <section className="change-group" aria-label={title}>
        <header>
          <h3>
            <Who actor={group.actor} />
            <span className="change-group-when">
              {' · '}
              {stretchOf(group.from, group.to)} · {count(group.notes, 'note')}
            </span>
          </h3>
          {group.entries.some((entry) => whyNot(entry) === undefined) && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() =>
                askToUndo({
                  group: { actor: group.actor, session: group.session, from: group.from, ids: group.entries.map((entry) => entry.id), whole },
                })
              }
            >
              Undo all of this…
            </button>
          )}
        </header>
        <div role="list" aria-label="Changes">
          {group.entries.slice(0, rows).map((entry) => (
            <ChangeRow key={entry.id} history={history} entry={entry} lead="file" open={entry.id === open} onOpen={onOpen} onUndo={onUndo} />
          ))}
        </div>
        {left > 0 && (
          <button type="button" className="btn btn-ghost changes-older" onClick={() => setRows(rows + MORE_ROWS)}>
            Show {count(Math.min(left, MORE_ROWS), 'more change')} by {whoOf(group.actor)}
          </button>
        )}
      </section>
    )
  },
  // The groups are made anew with every page; most hold what they held.
  (a, b) =>
    a.history === b.history &&
    a.whole === b.whole &&
    a.open === b.open &&
    a.group.to === b.group.to &&
    a.group.entries.length === b.group.entries.length &&
    a.group.entries.every((entry, index) => entry === b.group.entries[index]),
)

export function ChangesView(): JSX.Element {
  const history = useAppStore((state) => state.adapter?.history ?? null)
  // Another vault, another list: nothing of the one before may stay.
  const epoch = useAppStore((state) => state.vaultEpoch)
  if (!history) {
    return (
      <div className="changes-view">
        <p className="empty-state">This vault keeps no history. A vault on a SpaceLink server does.</p>
      </div>
    )
  }
  return <Changes key={epoch} history={history} />
}

function Changes({ history }: { history: VaultHistory }): JSX.Element {
  const focus = useAppStore((state) => state.changesFocus)
  const state = useHistoryState()
  const [filter, setFilter] = useState<Filter>(focus?.filter ?? 'everyone')
  const [name, setName] = useState<Actor | null>(null)
  const [path, setPath] = useState(focus?.path)
  const [opened, setOpened] = useState<{ entry: ChangeEntry; undo: boolean; seq: number } | null>(
    focus?.entry ? { entry: focus.entry, undo: focus.undo === true, seq: focus.seq } : null,
  )
  /** Null: a server that keeps no suggestions has the one part. */
  const suggestions = history.proposals === undefined ? null : history
  const waiting = useWaiting()
  const [part, setPart] = useState<Part>(() => {
    const elsewhere = focus !== null && !focus.waiting && focus.proposal === undefined
    // What needs the reader comes first, unless something else was asked for.
    return suggestions && !elsewhere && (focus !== null || useAppStore.getState().waitingCount > 0) ? 'waiting' : 'all'
  })
  const [suggestion, setSuggestion] = useState<Proposal | null>(null)
  /** The id of one that is to be opened as soon as the list has it. */
  const [wanted, setWanted] = useState(focus?.proposal)
  const root = useRef<HTMLDivElement | null>(null)
  const list = useRef<HTMLDivElement | null>(null)

  // Asked for again while the tab is open. Read once: the tab may be shown again later.
  useEffect(() => {
    if (!focus) return
    if (suggestions && (focus.waiting || focus.proposal !== undefined)) {
      setPart('waiting')
      setSuggestion(null)
      setWanted(focus.proposal)
    } else if (focus.entry) {
      setPart('all')
      setOpened({ entry: focus.entry, undo: focus.undo === true, seq: focus.seq })
    } else {
      setPart('all')
      setFilter(focus.filter ?? 'everyone')
      setName(null)
      setPath(focus.path)
      setOpened(null)
    }
    useAppStore.setState((now) => (now.changesFocus === focus ? { changesFocus: null } : {}))
  }, [focus])

  // Asked anew when the tab is opened: what another computer put in the folder made no event.
  useEffect(() => (suggestions ? followWaiting(suggestions) : undefined), [suggestions])
  useEffect(() => {
    if (wanted === undefined || waiting.loading) return
    setWanted(undefined)
    const found = waiting.list.find((proposal) => proposal.id === wanted)
    if (found) setSuggestion(found)
    else useAppStore.getState().pushToast('That suggestion is not waiting any more.', 'info')
  }, [wanted, waiting])

  const kind = filter === 'ai' || filter === 'person' || filter === 'outside' ? filter : undefined
  const query: ChangeQuery = {
    ...(path === undefined ? {} : { path }),
    ...(name ? { kind: name.kind, actor: name.id } : kind ? { kind } : {}),
  }
  const changes = useChangeList(part === 'all' ? history : null, query, filter === 'deleted' ? isDeletion : undefined)
  const { entries } = changes
  const groups = useMemo(() => groupChanges(entries), [entries])
  const names = useNames(entries).filter((actor) => (kind === undefined || actor.kind === kind) && actor.kind !== 'outside')

  // As the list has it now: it may be undone since, or have a newer text.
  const current = opened && (entries.find((entry) => entry.id === opened.entry.id) ?? opened.entry)

  const open = useCallback((entry: ChangeEntry) => setOpened({ entry, undo: false, seq: 0 }), [])
  const undo = useCallback(
    async (entry: ChangeEntry): Promise<void> => {
      const outcome = await undoChange(history, entry)
      if (outcome.is === 'undone' || outcome.is === 'nothing' || outcome.is === 'stuck') sayUndone(entry, outcome)
      // It is asked beside the difference, by the same undo made there.
      else setOpened((now) => ({ entry, undo: true, seq: (now?.seq ?? 0) + 1 }))
    },
    [history],
  )

  const rowsHere = (): HTMLElement[] => [...(list.current?.querySelectorAll<HTMLElement>('[data-change]') ?? [])]
  /** Close what is open, and go on at its row, or at the one that takes its place. */
  const back = (settled = false): void => {
    const id = part === 'waiting' ? suggestion?.id : opened?.entry.id
    const ids = rowsHere().map((element) => element.dataset.change)
    const place = ids.indexOf(id)
    const next = settled && place !== -1 ? (ids[place + 1] ?? ids[place - 1]) : id
    if (part === 'waiting') setSuggestion(null)
    else setOpened(null)
    // Once the list is there again: on a phone it was not.
    requestAnimationFrame(() => {
      // What the reader opened meanwhile, the palette above all, keeps the keyboard.
      const at = document.activeElement
      if (at && at !== document.body && !root.current?.contains(at)) return
      const rows = rowsHere()
      const row = rows.find((element) => element.dataset.change === next) ?? rows[0]
      ;(row ?? list.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]'))?.focus()
    })
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape' && (part === 'waiting' ? suggestion : opened)) {
      event.preventDefault()
      event.stopPropagation()
      back()
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const row = (event.target as HTMLElement).closest('.change-row')?.querySelector<HTMLElement>('[data-change]')
    if (!row || !list.current?.contains(row)) return
    const rows = rowsHere()
    const next = rows[rows.indexOf(row) + (event.key === 'ArrowDown' ? 1 : -1)]
    if (!next) return
    event.preventDefault()
    next.focus()
  }

  // Older ones come by themselves as the end of the list comes near.
  const end = useRef<HTMLButtonElement | null>(null)
  const older = useRef(changes.older)
  older.current = changes.older
  const olderWaits = changes.more && !changes.loading && !changes.error
  useEffect(() => {
    if (!olderWaits || !end.current || typeof IntersectionObserver !== 'function') return undefined
    const observer = new IntersectionObserver((seen) => seen.some((one) => one.isIntersecting) && older.current(), {
      root: list.current,
      rootMargin: '600px',
    })
    observer.observe(end.current)
    return () => observer.disconnect()
  }, [olderWaits, entries])

  const all = (
    <>
      <div className="changes-bar">
        <div className="changes-filters" role="group" aria-label="Whose changes">
          {FILTERS.map(({ id, label }) => (
            <button
              type="button"
              key={id}
              className="changes-filter"
              aria-pressed={filter === id}
              onClick={() => {
                setFilter(id)
                if (name && id !== 'everyone' && id !== name.kind) setName(null)
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <select
          className="select"
          aria-label="Name"
          value={name ? actorKey(name) : ''}
          onChange={(event) => setName(names.find((actor) => actorKey(actor) === event.target.value) ?? null)}
        >
          <option value="">All names</option>
          {(name && !names.some((actor) => sameActor(actor, name)) ? [name, ...names] : names).map((actor) => (
            <option key={actorKey(actor)} value={actorKey(actor)}>
              {whoOf(actor)}
            </option>
          ))}
        </select>
      </div>
      {path !== undefined && (
        <p className="changes-only">
          Only "{nameOf(path)}"{' '}
          <button type="button" className="btn" onClick={() => setPath(undefined)}>
            Show all notes
          </button>
        </p>
      )}
      {state && !state.working && <HistoryOff problem={state.problem} />}
      {state?.older && <OlderPc />}
      {changes.error && (
        <p className="changes-note" role="alert">
          {changes.error}{' '}
          <button type="button" className="btn" onClick={changes.again}>
            Try again
          </button>
        </p>
      )}
      {entries.length === 0 && !changes.error && (
        <p className="empty-state" role="status">
          {changes.loading ? 'Loading the changes…' : state?.working === false ? 'No changes.' : NOTHING[filter]}
        </p>
      )}
      {groups.map((group) => (
        <Group
          key={group.key}
          history={history}
          group={group}
          whole={path === undefined && filter !== 'deleted'}
          open={current && group.entries.some((entry) => entry.id === current.id) ? current.id : null}
          onOpen={open}
          onUndo={undo}
        />
      ))}
      {changes.more && (
        <button ref={end} type="button" className="btn changes-older" disabled={changes.loading} onClick={changes.older}>
          {changes.loading ? 'Loading…' : 'Show older changes'}
        </button>
      )}
      {!changes.more && entries.length > 0 && state && <p className="changes-note">Older versions are kept for {count(state.days, 'day')}.</p>}
    </>
  )

  const showing = part === 'waiting' ? suggestion !== null : current !== null
  const parts: readonly { id: Part; label: string }[] = [
    // All that wait are in the list, also those somebody else has to decide on.
    { id: 'waiting', label: waiting.list.length > 0 ? `Waiting (${waiting.list.length})` : 'Waiting' },
    { id: 'all', label: 'All changes' },
  ]
  return (
    <div ref={root} className={`changes-view${showing ? ' has-detail' : ''}`} onKeyDown={onKeyDown}>
      <div className="changes-columns">
        <div className="changes-list" ref={list}>
          {suggestions && (
            <div className="changes-parts" role="tablist" aria-label="Changes">
              {parts.map(({ id, label }) => (
                <button
                  type="button"
                  key={id}
                  role="tab"
                  id={`changes-tab-${id}`}
                  aria-selected={part === id}
                  aria-controls="changes-part"
                  tabIndex={part === id ? 0 : -1}
                  className="changes-part"
                  onClick={() => setPart(id)}
                  onKeyDown={(event) => {
                    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                    event.preventDefault()
                    const other = part === 'all' ? 'waiting' : 'all'
                    setPart(other)
                    document.getElementById(`changes-tab-${other}`)?.focus()
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          <div className="changes-body" id="changes-part" {...(suggestions ? { role: 'tabpanel', 'aria-labelledby': `changes-tab-${part}` } : {})}>
            {part === 'waiting' && suggestions ? (
              <>
                {state && !state.working && <HistoryOff problem={state.problem} />}
                <WaitingList history={suggestions} waiting={waiting} open={suggestion?.id ?? null} onOpen={setSuggestion} />
              </>
            ) : (
              all
            )}
          </div>
        </div>
        <div className="changes-detail">
          {part === 'waiting' ? (
            suggestion ? (
              <ProposalView
                key={suggestion.id}
                history={history}
                proposal={suggestion}
                waits={waiting.loading || waiting.list.some((proposal) => proposal.id === suggestion.id)}
                onBack={() => back()}
                onDone={() => back(true)}
              />
            ) : (
              waiting.list.length > 0 && <p className="empty-state">Choose a suggestion to see what it would change.</p>
            )
          ) : current ? (
            <ChangeDetail key={`${current.id} ${opened!.seq}`} history={history} entry={current} undoNow={opened!.undo} onBack={() => back()} />
          ) : (
            <p className="empty-state">Choose a change to see what it did.</p>
          )}
        </div>
      </div>
    </div>
  )
}

export default ChangesView
