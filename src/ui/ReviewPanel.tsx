/**
 * SpaceLink — the review: what the guardian found in the notes, and what was
 * decided about it.
 *
 * Nothing here deletes or merges a note. What is dismissed is a line in
 * `Review.md`, so it is gone on every device, and comes back when that line
 * does. All of it can be done with the keyboard: arrows go from one finding to
 * the next, Enter opens the place, D dismisses.
 */
import type { JSX, KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'

import { dismiss, groupsOf, NEW_REVIEW, reviewPath, showAgain } from '../core/guardian'
import type { Finding, Judged, Place, Report } from '../core/guardian'
import { linkTo } from '../core/guardian/reviewNote'
import { toPlainText } from '../core/markdown/parse'
import type { TextEdit } from '../core/tasks'
import { isDenied, whyNot, whyNotMake } from '../core/vault/access'
import { makeOnce, taskFolder, useAppStore } from '../state/store'
import type { NotePath } from '../types'
import { count, nameOf } from './changeWords'
import { copyText } from './copyText'
import { Icon } from './Icon'
import { openAtLine } from './openAtLine'
import { READ_THERE } from './readThere'
import { useReview } from './reviewState'
import { showTask } from './showTask'
import { changeIt, momentWords } from './taskWords'
import { useNow, useWakeAt } from './useBoard'
import { lookAgain, useGuardian } from './useGuardian'
import { isNarrowViewport } from './useNarrowLayout'

const REQUEST = 'Check my notes for contradictions.'
const JUST_NOW = 60_000

const store = () => useAppStore.getState()

/** The review stays where it is, to come back to. */
const openPlace = ({ path, line, quote }: Place): void => {
  if (quote === '') store().openPath(path, { newTab: true })
  else openAtLine(path, line, { newTab: true })
}

/** Two notes side by side, or the first where there is no room for two. */
function openBoth([first, second]: readonly Place[]): void {
  // A phone shows one pane: the other note is the tab beside it.
  if (second && isNarrowViewport()) store().openPath(second.path, { newTab: true })
  store().openPath(first!.path, { newTab: true })
  if (!second || isNarrowViewport()) return
  const { panes, activePaneId, splitPane, setActivePane } = store()
  const beside = panes.find(({ id }) => id !== activePaneId)
  if (beside) {
    setActivePane(beside.id)
    store().openPath(second.path, { newTab: true })
    return
  }
  // The new pane begins with a copy of the tab, which becomes the other note.
  splitPane()
  store().openPath(second.path)
}

/** A task about a finding: what is to be done, and where that is said. */
function taskOf({ rule, text, places }: Finding): { title: string; description: string } {
  const isAbout = rule === 'still-open' || rule === 'past-date'
  const title = (isAbout ? toPlainText(places[0]?.quote ?? '').trim() : '') || text
  const from = places.map(({ path, quote }) => `From ${linkTo(path)}${quote === '' ? '' : `:\n> ${quote}`}`)
  return { title, description: [...(title === text ? [] : [text]), ...from].join('\n\n') }
}

/** Writes `edit` into the review note, which is made when there is none. False when it was not, which has been said. */
async function settle({ review, folder }: Report, edit: TextEdit): Promise<boolean> {
  const { changeNote, pushToast, notes } = store()
  const path = review !== null && notes.has(review) ? review : reviewPath(folder)
  if (!notes.has(path)) {
    const first = edit(NEW_REVIEW)
    if (typeof first !== 'string') return first === null
    const outcome = await makeOnce(path, first)
    if (outcome === 'made') return true
    if (outcome !== 'there') {
      pushToast('The review note could not be made. Try again in a moment.', 'error')
      return false
    }
    // Another device has just made it.
  }
  const outcome = await changeNote(path, edit)
  if (outcome === 'missing') pushToast(`"${nameOf(path)}" is not there any more. Try again in a moment.`, 'error')
  return outcome === 'saved' || outcome === 'unchanged'
}

/** What was done last, with a way back. */
interface Said {
  nth: number
  text: string
  /** The note it names: when that goes, so does this. */
  about?: NotePath
  label?: string
  run?(): void
}

export function ReviewPanel(): JSX.Element {
  // Another vault, another review.
  const epoch = useAppStore((state) => state.vaultEpoch)
  return <Review key={epoch} />
}

function Review(): JSX.Element {
  useGuardian(true)
  const { report, at, failed } = useReview()
  const adapter = useAppStore((state) => state.adapter)
  useAppStore((state) => state.accessEpoch)
  const now = Math.max(useNow(), at)
  useWakeAt(at + JUST_NOW)
  const root = useRef<HTMLDivElement>(null)

  /** What is dealt with, for as long as the last look does not know it. */
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set())
  const busy = useRef(new Set<string>())
  /** The tasks that were made of a finding which could not be dismissed then: not made twice. */
  const made = useRef(new Map<string, NotePath>())
  const [said, setSaid] = useState<Said | null>(null)
  const say = (text: string, more: Omit<Said, 'nth' | 'text'> = {}): void =>
    setSaid((before) => ({ nth: (before?.nth ?? 0) + 1, text, ...more }))

  const notes = useAppStore((state) => state.notes)
  const { groups, fine } = useMemo(() => {
    // Nothing is said of a note from the moment it was deleted, or hidden from this person, and not only after the next look.
    const isThere = ({ places, names = [] }: Finding): boolean =>
      places.every(({ path }) => notes.has(path)) && names.every((path) => notes.has(path))
    return {
      groups: groupsOf((report?.findings ?? []).filter((one) => !gone.has(one.id) && isThere(one))),
      fine: (report?.judgedFine ?? []).filter(({ paths, finding }) => paths.every((path) => notes.has(path)) && (!finding || isThere(finding))),
    }
  }, [report, gone, notes])
  const shown = groups.flatMap(({ findings }) => findings)

  /* ---- what may be done --------------------------------------------------- */

  const mine = adapter?.writable === true
  const settling = report?.review ?? reviewPath(report?.folder ?? '')
  const noReview = !mine
    ? 'This vault is read-only.'
    : report?.review != null
      ? isDenied(adapter, settling) ? `You can read "${nameOf(settling)}" but not change it.` : null
      : whyNotMake(adapter, settling)
  const noTask = !mine
    ? 'This vault is read-only.'
    : (noReview ?? whyNotMake(adapter, `${report ? taskFolder(store().notes) : 'Tasks'}/\u2026.md`))

  /* ---- the focus ------------------------------------------------------------ */

  const [last, setLast] = useState<string | null>(null)
  const active = shown.some(({ id }) => id === last) ? last : (shown[0]?.id ?? null)
  const focusOn = (id: string | undefined): boolean => {
    const button = id === undefined ? null : root.current?.querySelector<HTMLElement>(`[data-finding="${id}"] .review-text`)
    button?.focus()
    return button != null
  }
  const [move, setMove] = useState<{ to: string | undefined } | null>(null)
  useEffect(() => {
    if (!move) return
    // Whoever went on to something else meanwhile stays there.
    const now = document.activeElement
    if (now && now !== document.body && !root.current?.contains(now)) return
    if (!focusOn(move.to)) root.current?.querySelector<HTMLElement>('h1')?.focus()
  }, [move])

  /* ---- what is done ----------------------------------------------------------- */

  /** Does something about a finding, which is gone from the list then. */
  const deal = async (finding: Finding, work: () => Promise<boolean>, done: () => void): Promise<void> => {
    const { id } = finding
    if (busy.current.has(id)) return
    busy.current.add(id)
    const row = shown.findIndex((one) => one.id === id)
    try {
      // "Dismissed." is about the one before, and would be read as about this one.
      if (!(await work())) return setSaid(null)
      const hadFocus = root.current?.querySelector(`[data-finding="${id}"]`)?.contains(document.activeElement) === true
      setGone((all) => new Set(all).add(id))
      done()
      if (hadFocus) setMove({ to: (shown[row + 1] ?? shown[row - 1])?.id })
      await lookAgain()
      setGone((all) => new Set([...all].filter((one) => one !== id)))
    } finally {
      busy.current.delete(id)
    }
  }
  const undo = async (id: string, sentence: string): Promise<void> => {
    const { report } = useReview.getState()
    if (report === null || !(await settle(report, showAgain(id)))) return
    say(sentence)
    await lookAgain()
    setLast(id)
    setMove({ to: id })
  }
  const dismissIt = (finding: Finding): Promise<void> =>
    deal(
      finding,
      () => settle(report!, dismiss(finding, Date.now())),
      () => say('Dismissed.', { label: 'Undo', run: () => void undo(finding.id, 'It is back in the list.') }),
    )
  const makeTask = (finding: Finding): Promise<void> => {
    let path = made.current.get(finding.id)
    return deal(
      finding,
      async () => {
        if (path === undefined || !store().notes.has(path)) path = (await store().createTask(taskOf(finding))) ?? undefined
        if (path === undefined) return false
        made.current.set(finding.id, path)
        return settle(report!, dismiss(finding, Date.now()))
      },
      () => say(`"${nameOf(path!)}" is on the board.`, { about: path!, label: 'Show on the board', run: () => showTask(path!) }),
    )
  }
  const fixIt = (finding: Finding): Promise<void> => {
    const { path } = finding.places[0]!
    return deal(
      finding,
      () => changeIt(path, nameOf(path), finding.fix!.edit),
      () => say(finding.rule === 'overdue-box' ? 'Ticked.' : `"${nameOf(path)}" is changed.`, { about: path }),
    )
  }
  const copyRequest = async (): Promise<void> => {
    if (await copyText(REQUEST)) say('Copied. Give it to your AI app.')
    else say(`It could not be copied. Say this to your AI app: "${REQUEST}"`)
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return
    const id = (event.target as HTMLElement).closest<HTMLElement>('[data-finding]')?.dataset.finding
    const row = shown.findIndex((one) => one.id === id)
    if (row < 0) return
    const rows: Record<string, number> = { ArrowDown: row + 1, ArrowUp: row - 1, Home: 0, End: shown.length - 1 }
    const next = rows[event.key]
    if (next !== undefined) {
      event.preventDefault()
      focusOn(shown[next]?.id)
    } else if (event.key.toLowerCase() === 'd' && noReview === null) {
      event.preventDefault()
      void dismissIt(shown[row]!)
    }
  }

  /* ---- the screen --------------------------------------------------------------- */

  const checked = report && `Checked ${count(report.checked, 'note')} ${now - at < JUST_NOW ? 'just now' : `at ${momentWords(at, now)}`}.`
  const hasByAi = report?.findings.some(({ by }) => by !== null) === true

  return (
    <div
      ref={root}
      className="review-panel"
      onKeyDown={onKeyDown}
      onFocus={(event) => {
        const id = event.target.closest<HTMLElement>('[data-finding]')?.dataset.finding
        if (id !== undefined) setLast(id)
      }}
    >
      <div className="review-page">
        <header className="review-head">
          <h1 tabIndex={-1}>Review</h1>
          {report && shown.length > 0 && <p>{checked}</p>}
        </header>
        {failed !== null && (
          <div className="review-failed" role="alert">
            <p>The notes could not be looked at. {failed}</p>
            <button type="button" className="btn" onClick={() => void lookAgain()}>
              Try again
            </button>
          </div>
        )}
        {report === null && failed === null && (
          <p className="empty-state" role="status">
            Looking at your notes…
          </p>
        )}
        {report && noReview !== null && shown.length > 0 && <p className="review-note">{noReview} Nothing can be dismissed here.</p>}
        {report && noReview === null && shown.length > 0 && adapter?.kind === 'remote' && (
          <p className="review-note">
            Dismissing a finding or making a task writes the names of these notes, and lines from them,{' '}
            {report.folder === '' ? 'into the top folder of this vault' : `into the folder "${report.folder}"`}. {READ_THERE}
          </p>
        )}
        {report && !hasByAi && (
          <div className="review-hint">
            <p>
              SpaceLink finds only what can be told without understanding the text. For contradictions, ask a connected AI app: “{REQUEST}”
            </p>
            <button type="button" className="btn" onClick={() => void copyRequest()}>
              Copy the request
            </button>
          </div>
        )}
        {report && shown.length === 0 && <p className="empty-state">Nothing to look at. {checked}</p>}

        {groups.map(({ title, count: all, findings, more }, nth) => (
          <section key={title} className="review-group" aria-labelledby={`review-group-${nth}`}>
            <h2 id={`review-group-${nth}`}>
              {title} <span className="review-count">{all.toLocaleString('en')}</span>
            </h2>
            <ul role="list">
              {findings.map((finding) => (
                <Item
                  key={finding.id}
                  finding={finding}
                  isActive={finding.id === active}
                  noReview={noReview}
                  noTask={noTask}
                  noFix={fixRefusal(mine, finding)}
                  onDismiss={() => void dismissIt(finding)}
                  onTask={() => void makeTask(finding)}
                  onFix={() => void fixIt(finding)}
                />
              ))}
            </ul>
            {more.map((rest) => (
              <p key={rest.rule} className="review-more">
                … and {rest.count.toLocaleString('en')} more {MORE[rest.rule] ?? 'of these'}.
              </p>
            ))}
          </section>
        ))}

        {fine.length > 0 && (
          <Fine judged={fine} refusal={noReview} onShow={(id) => void undo(id, 'It is back in the list.')} />
        )}
      </div>
      <div className="review-said" role="status">
        {said && (said.about === undefined || notes.has(said.about)) && (
          <p key={said.nth}>
            <span>{said.text}</span>
            {said.run && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setSaid(null)
                  said.run!()
                }}
              >
                {said.label}
              </button>
            )}
            <button type="button" className="btn btn-ghost" aria-label="Close this message" onClick={() => setSaid(null)}>
              <Icon name="close" size={12} />
            </button>
          </p>
        )}
      </div>
    </div>
  )
}

/** Two rules in one group, each cut by itself. */
const MORE: Partial<Record<Finding['rule'], string>> = {
  'past-date': 'dates',
  'overdue-box': 'checkboxes',
  'conflict-copy': 'conflict copies',
  duplicate: 'duplicates',
}

function fixRefusal(isWritable: boolean, { fix, places }: Finding): string | null {
  if (!fix) return null
  return isWritable ? whyNot(store().adapter, places[0]!.path) : 'This vault is read-only.'
}

interface ItemProps {
  finding: Finding
  /** The one the Tab key stops at. */
  isActive: boolean
  /** Why it cannot be dismissed, made a task of, or put right; null when it can. */
  noReview: string | null
  noTask: string | null
  noFix: string | null
  onDismiss(): void
  onTask(): void
  onFix(): void
}

function Item({ finding, isActive, noReview, noTask, noFix, onDismiss, onTask, onFix }: ItemProps): JSX.Element {
  const { id, rule, by, text, places, fix } = finding
  const tabIndex = isActive ? 0 : -1
  const button = (label: string, run: () => void, refusal: string | null = null): JSX.Element => (
    <button type="button" className="btn" tabIndex={tabIndex} disabled={refusal !== null} title={refusal ?? undefined} onClick={run}>
      {label}
    </button>
  )
  const isTask = rule === 'still-open' || rule === 'past-date' || rule === 'contradiction' || rule === 'outdated'
  return (
    <li className="review-item" data-finding={id}>
      <button type="button" className="review-text" tabIndex={tabIndex} onClick={() => places[0] && openPlace(places[0])}>
        {text}
      </button>
      {by !== null && (
        <p className="review-by">
          {rule === 'outdated' ? 'Out of date' : 'A contradiction'}, says {by}
        </p>
      )}
      {places.length > 0 && (
        <ul className="review-places" role="list">
          {places.map((place) => (
            <li key={`${place.path} ${place.line}`}>
              <button type="button" tabIndex={tabIndex} title={place.path} onClick={() => openPlace(place)}>
                <b>{nameOf(place.path)}</b>{' '}
                {place.quote !== '' && !text.includes(place.quote) && <span>{place.quote}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="review-buttons">
        {fix && button(fix.label, onFix, noFix)}
        {isTask && button('Make a task', onTask, noTask)}
        {(rule === 'conflict-copy' || rule === 'duplicate') && places.length > 1 && button('Open both', () => openBoth(places))}
        {rule === 'stuck-task' && button('Show on the board', () => showTask(places[0]!.path))}
        {button('Dismiss', onDismiss, noReview)}
      </div>
    </li>
  )
}

/** What an AI app settled by itself: folded, but never out of reach. */
function Fine({ judged, refusal, onShow }: { judged: readonly Judged[]; refusal: string | null; onShow(id: string): void }): JSX.Element {
  return (
    <details className="review-fine">
      <summary>
        Judged fine by AIs <span className="review-count">{judged.length.toLocaleString('en')}</span>
      </summary>
      <ul role="list">
        {judged.slice(0, 200).map(({ id, by, why, finding, notes }) => (
          <li key={id}>
            <p>
              {finding?.text ?? (notes.length > 0 ? `About ${notes.map((name) => `"${name}"`).join(' and ')}.` : 'About notes it did not name.')}{' '}
              <span>{why === '' ? `Judged by ${by}.` : `Judged by ${by}: ${why}`}</span>
            </p>
            <button type="button" className="btn" disabled={refusal !== null} title={refusal ?? undefined} onClick={() => onShow(id)}>
              Show again
            </button>
          </li>
        ))}
      </ul>
    </details>
  )
}

export default ReviewPanel
