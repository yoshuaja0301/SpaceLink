/**
 * SpaceLink — undo many changes at once: everything an AI did in a stretch of
 * time, or one group of the Changes tab.
 *
 * What will happen is shown first, note by note, and nothing is written before
 * the reader says so. The changes are then taken back one at a time, newest
 * first, each a change of its own in the history; it can be stopped after any.
 */
import type { JSX } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'

import { groupChanges, sameActor } from '../core/history/changes'
import type { ChangeGroup } from '../core/history/changes'
import { nameBefore, planCounts, undoPlan } from '../core/history/undo'
import type { UndoStep } from '../core/history/undo'
import { reasonOf, useAppStore } from '../state/store'
import type { Actor, ChangeEntry, VaultHistory } from '../types'
import { Modal } from './Modal'
import { count, isYou, nameOf, stretchOf } from './changeWords'
import { carriedSentence, carryOut, listAll, undoneProblem } from './undo'
import type { Carried } from './undo'
import type { UndoRequest } from './useHistory'

type Scope = 'session' | 'today' | 'week' | 'since'
const SCOPES: readonly { id: Scope; label: string }[] = [
  { id: 'session', label: 'This session' },
  { id: 'today', label: 'Today' },
  { id: 'week', label: 'Last 7 days' },
  { id: 'since', label: 'Since…' },
]
/** Notes listed in the preview. The counts are of all of them. */
const MOST_LISTED = 200
/** A change made while the preview is open belongs in it. */
const REFRESH_MS = 500

const startOfToday = (): number => new Date().setHours(0, 0, 0, 0)

/** `2026-12-23T09:30`, as the field for a time wants it: local, and without a zone. */
function fieldTime(time: number): string {
  const at = new Date(time)
  return new Date(time - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

/** What becomes of one file, in the order the steps are done. */
function willBe(steps: readonly UndoStep[]): string {
  const words = steps.map((step) => {
    if (step.problem) return undoneProblem[step.problem]
    if (step.action === 'create') return 'will be deleted'
    if (step.action === 'remove') return 'will be brought back'
    if (step.action === 'rename') {
      const back = nameBefore(step.newest, step.newest.path)
      return back === null ? 'gets its old name back' : `will be "${nameOf(back)}" again`
    }
    return `${count(step.ids.length, 'edit')} undone`
  })
  return [...new Set(words)].join(', ')
}

/* ---- which changes ------------------------------------------------------ */

type Found = { entries: ChangeEntry[]; all: ChangeEntry[] } | { error: string } | null

/** Everything since the oldest of `chosen`: from the renames in it a file is found under the name it has now. */
async function withLater(history: VaultHistory, chosen: ChangeEntry[]): Promise<Found> {
  const oldest = chosen.at(-1)
  return { entries: chosen, all: oldest ? await listAll(history, { since: oldest.time }) : [] }
}

async function ofGroup(history: VaultHistory, group: NonNullable<UndoRequest['group']>): Promise<Found> {
  const { kind, id } = group.actor
  const theirs = await listAll(history, { kind, actor: id, ...(group.session ? { session: group.session } : {}), ...(group.whole ? {} : { since: group.from }) })
  const same = theirs.filter((entry) => sameActor(entry.actor, group.actor))
  const wanted = new Set(group.ids)
  // The list on the screen may have ended in the middle of the group.
  const chosen = group.whole
    ? (groupChanges(same).find((other) => other.entries.some((entry) => wanted.has(entry.id)))?.entries ?? [])
    : same.filter((entry) => wanted.has(entry.id))
  return withLater(history, chosen)
}

/** Counts up when something is changed, for as long as `on`. */
function useNewsCount(history: VaultHistory, on: boolean): number {
  const [news, setNews] = useState(0)
  useEffect(() => {
    if (!on) return undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = history.watch(() => {
      clearTimeout(timer)
      timer = setTimeout(() => setNews((before) => before + 1), REFRESH_MS)
    })
    return () => {
      clearTimeout(timer)
      stop()
    }
  }, [history, on])
  return news
}

/** What `find` comes to, asked again when `key` changes; the last answer stays until the next one. */
function useFound(find: () => Promise<Found>, key: string): Found {
  const [found, setFound] = useState<Found>(null)
  const last = useRef(find)
  last.current = find
  useEffect(() => {
    let over = false
    void last
      .current()
      .catch((error: unknown) => ({ error: reasonOf(error, useAppStore.getState().adapter!, 'undo') }))
      .then((is) => void (over || setFound(is)))
    return () => {
      over = true
    }
  }, [key])
  return found
}

interface Ai {
  actor: Actor
  /** What it did in one go, newest first. */
  sessions: ChangeGroup[]
  entries: ChangeEntry[]
}

/** Every AI in the history, the one that did something last first. */
function aisIn(entries: readonly ChangeEntry[]): Ai[] {
  const ais: Ai[] = []
  for (const group of groupChanges(entries)) {
    const ai = ais.find((one) => sameActor(one.actor, group.actor))
    if (ai) ai.sessions.push(group)
    // Two sessions may run side by side: the order is that of the list, and not of the groups.
    else ais.push({ actor: group.actor, sessions: [group], entries: entries.filter((entry) => sameActor(entry.actor, group.actor)) })
  }
  return ais
}

/* ---- the dialog --------------------------------------------------------- */

export interface UndoDialogProps {
  request: UndoRequest
  onClose(): void
}

export function UndoDialog({ request, onClose }: UndoDialogProps): JSX.Element | null {
  const history = useAppStore((state) => state.adapter?.history)
  return history ? <Dialog history={history} group={request.group} onClose={onClose} /> : null
}

function Dialog({ history, group, onClose }: { history: VaultHistory; group: UndoRequest['group']; onClose(): void }): JSX.Element {
  const [running, setRunning] = useState<{ done: number; of: number; stopping: boolean } | null>(null)
  const [carried, setCarried] = useState<Carried | null>(null)
  const stopped = useRef(false)
  useEffect(
    () => () => {
      stopped.current = true
    },
    [],
  )
  const idle = running === null && carried === null
  const news = useNewsCount(history, idle)

  // Which AI, and since when.
  const ai = useFound(async () => (group ? { entries: [], all: [] } : { entries: await listAll(history, { kind: 'ai' }), all: [] }), `${news}`)
  const ais = useMemo(() => (ai && 'entries' in ai ? aisIn(ai.entries) : []), [ai])
  const [who, setWho] = useState<Actor | null>(null)
  const [scope, setScope] = useState<Scope>('session')
  const [since, setSince] = useState(() => fieldTime(startOfToday()))
  const chosenAi = ais.find((one) => who && sameActor(one.actor, who)) ?? ais[0]
  const session = chosenAi?.sessions[0]
  const picked = useMemo((): ChangeEntry[] => {
    if (!chosenAi || !session) return []
    if (scope === 'session') return session.entries
    const from = scope === 'today' ? startOfToday() : scope === 'week' ? Date.now() - 7 * 86_400_000 : new Date(since).getTime()
    return chosenAi.entries.filter((entry) => entry.time >= from)
  }, [chosenAi, session, scope, since])

  const key = group ? `group ${news}` : `${ai === null ? 'none' : news} ${picked[0]?.id ?? ''} ${picked.at(-1)?.id ?? ''} ${picked.length}`
  const found = useFound(async () => (group ? ofGroup(history, group) : ai === null ? null : 'error' in ai ? ai : withLater(history, picked)), key)
  const plan = useMemo(() => (found && 'entries' in found ? undoPlan(found.entries, found.all) : []), [found])
  const counts = planCounts(plan)
  const files = useMemo(() => {
    const byFile = new Map<number, UndoStep[]>()
    for (const step of plan) byFile.set(step.file, [...(byFile.get(step.file) ?? []), step])
    return [...byFile.values()]
  }, [plan])

  const run = async (): Promise<void> => {
    stopped.current = false
    // In changes, as the preview counted them, and not in steps.
    const through = (steps: number): number => plan.slice(0, steps).reduce((sum, step) => sum + step.ids.length, 0)
    setRunning({ done: 0, of: through(plan.length), stopping: false })
    const result = await carryOut(history, plan, {
      stopped: () => stopped.current,
      onStep: (done) => setRunning((now) => now && { ...now, done: through(done) }),
    })
    setCarried(result)
    setRunning(null)
  }
  const stop = (): void => {
    stopped.current = true
    setRunning((now) => now && { ...now, stopping: true })
  }

  const actor = group?.actor ?? chosenAi?.actor
  const title = !group
    ? 'Undo everything an AI did'
    : group.actor.kind === 'outside'
      ? 'Undo what was changed outside SpaceLink'
      : `Undo what ${isYou(group.actor) ? 'you' : group.actor.name} did`

  const footer = carried ? (
    <button type="button" className="btn btn-primary" onClick={onClose}>
      Close
    </button>
  ) : running ? (
    <button type="button" className="btn" disabled={running.stopping} onClick={stop}>
      Stop
    </button>
  ) : (
    <>
      <button type="button" className="btn" onClick={onClose}>
        Cancel
      </button>
      <button type="button" className="btn btn-primary" disabled={counts.changes === 0} onClick={() => void run()}>
        {counts.changes === 0 ? 'Undo' : `Undo ${count(counts.changes, 'change')}`}
      </button>
    </>
  )

  return (
    // Closed while it runs is stopped: what it came to is still told.
    <Modal open title={title} onClose={running ? stop : onClose} footer={footer} width={560}>
      {carried ? (
        <Ended carried={carried} onClose={onClose} />
      ) : running ? (
        <div className="undo-running">
          <p>{running.stopping ? 'Stopping…' : `Undoing changes: ${running.done.toLocaleString('en')} of ${running.of.toLocaleString('en')}`}</p>
          <progress value={running.done} max={running.of} aria-label="How far the undo is" />
          <p className="changes-note">What is undone already stays undone.</p>
        </div>
      ) : (
        <div className="undo-choose">
          {!group && ais.length > 0 && (
            <>
              <label className="undo-who">
                <span>AI</span>
                <select
                  className="select"
                  value={ais.indexOf(chosenAi!)}
                  onChange={(event) => setWho(ais[Number(event.target.value)]!.actor)}
                >
                  {ais.map((one, index) => (
                    <option key={index} value={index}>
                      {one.actor.name}
                    </option>
                  ))}
                </select>
              </label>
              <fieldset className="undo-scopes">
                <legend>What it did</legend>
                {SCOPES.map(({ id, label }) => (
                  <label key={id}>
                    <input type="radio" name="undo-scope" checked={scope === id} onChange={() => setScope(id)} />
                    <span>
                      {label}
                      {id === 'session' && session && <span className="changes-note"> {stretchOf(session.from, session.to)}</span>}
                    </span>
                  </label>
                ))}
                {scope === 'since' && (
                  <input
                    type="datetime-local"
                    className="input"
                    aria-label="Since when"
                    value={since}
                    max={fieldTime(Date.now())}
                    onChange={(event) => event.target.value !== '' && setSince(event.target.value)}
                  />
                )}
              </fieldset>
            </>
          )}
          {found === null ? (
            <p className="changes-note" role="status">
              Looking up the changes…
            </p>
          ) : 'error' in found ? (
            <p role="alert">The history could not be read: {found.error}</p>
          ) : !group && ais.length === 0 ? (
            <p>No AI has changed anything in this vault.</p>
          ) : plan.length === 0 ? (
            <p role="status">
              {found.entries.length === 0 && actor ? `${actor.name} changed nothing in that time.` : 'Nothing to undo: the notes are already as they were.'}
            </p>
          ) : (
            <>
              <p className="undo-sum" role="status">
                {counts.changes > 0 && `This undoes ${count(counts.changes, 'change')} to ${count(counts.notes, 'note')}. `}
                {counts.stuck > 0 && `${count(counts.stuck, 'change')} cannot be undone by ${counts.stuck === 1 ? 'itself' : 'themselves'}.`}
              </p>
              {counts.changes > 0 && <p className="changes-note">What was written in these notes since then is kept.</p>}
              <ul className="undo-files">
                {files.slice(0, MOST_LISTED).map((steps) => (
                  <li key={steps[0]!.file}>
                    <span className="undo-file" title={steps[0]!.path}>
                      {nameOf(steps[0]!.path)}
                    </span>
                    <span className="changes-note">{willBe(steps)}</span>
                  </li>
                ))}
                {files.length > MOST_LISTED && <li className="changes-note">and {count(files.length - MOST_LISTED, 'more note')}</li>}
              </ul>
            </>
          )}
        </div>
      )}
    </Modal>
  )
}

/** What it came to, and the way to each change that has to be looked at. */
function Ended({ carried, onClose }: { carried: Carried; onClose(): void }): JSX.Element {
  return (
    <div className="undo-ended" role="status">
      <p>{carriedSentence(carried)}</p>
      {carried.left.length > 0 && (
        <ul className="undo-files">
          {carried.left.slice(0, MOST_LISTED).map(({ step, path, why }) => (
            <li key={step.ids[0]}>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  onClose()
                  useAppStore.getState().openChanges({ entry: step.newest })
                }}
              >
                {nameOf(path)}
              </button>
              <span className="changes-note">{why}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export default UndoDialog
