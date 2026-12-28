/**
 * SpaceLink — what AIs have suggested and nobody has decided on yet, grouped as
 * changes are: by who made them in one sitting.
 */
import type { JSX } from 'react'
import { memo, useEffect, useMemo, useRef, useState } from 'react'

import { groupChanges } from '../core/history/changes'
import type { ChangeGroup } from '../core/history/changes'
import { useAppStore } from '../state/store'
import type { ChangeEntry, Proposal, VaultHistory } from '../types'
import { LineCounts, Who } from './ChangeRow'
import { formatAbsoluteTime } from './NoteInfo'
import { RejectDialog, copy } from './ProposalView'
import { useCounts } from './changeList'
import { clockOf, count, dayOf, nameOf, stretchOf, whoOf } from './changeWords'
import { acceptAll, asEntry, keepOwnText, ownTexts, rejectAll, settledSentence, textsOfSuggestions, wantsTo, whyNotMine } from './suggestions'
import type { Running, Settled } from './suggestions'
import { drop, lookAgain } from './waiting'
import type { Waiting } from './waiting'

/** Rows of a group drawn at first. */
const ROWS = 50

const Row = memo(function Row({
  texts,
  proposal,
  open,
  onOpen,
}: {
  texts: Pick<VaultHistory, 'text'>
  proposal: Proposal
  open: boolean
  onOpen(proposal: Proposal): void
}): JSX.Element {
  const { id, path, time, action } = proposal
  const entry = useMemo(() => asEntry(proposal), [proposal])
  const counts = useCounts(texts, entry, true)
  const folder = path.slice(0, Math.max(0, path.lastIndexOf('/')))
  const day = dayOf(time)
  return (
    <div className={`change-row${open ? ' is-open' : ''}`} role="listitem">
      <button type="button" className="change-open" data-change={id} aria-current={open || undefined} onClick={() => onOpen(proposal)}>
        <span className="change-line">
          <span className="change-file" title={path}>
            {nameOf(path)}
            {folder !== '' && <span className="change-folder">{folder}</span>}
          </span>
          <time className="change-when" title={formatAbsoluteTime(time)}>
            {day === 'today' ? clockOf(time) : `${day} ${clockOf(time)}`}
          </time>
        </span>
        <span className="change-line change-what">
          <span className={action === 'remove' ? 'change-gone' : undefined}>{wantsTo(proposal)}</span>
          {counts && (
            <>
              <span aria-hidden="true">·</span>
              <LineCounts counts={counts} />
            </>
          )}
        </span>
      </button>
    </div>
  )
})

function Group({
  history,
  about,
  texts,
  group,
  proposals,
  open,
  onOpen,
}: {
  history: VaultHistory
  /** Whose they are, and of which sitting. */
  about: string
  texts: Pick<VaultHistory, 'text'>
  group: ChangeGroup
  proposals: readonly Proposal[]
  open: string | null
  onOpen(proposal: Proposal): void
}): JSX.Element {
  const [rows, setRows] = useState(ROWS)
  /** Those the reader is asked about. One that comes while they write why is none of them. */
  const [rejecting, setRejecting] = useState<readonly Proposal[] | null>(null)
  const [running, setRunning] = useState<{ done: number; of: number } | null>(null)
  const stopped = useRef(false)
  useEffect(() => {
    stopped.current = false
    // What was done until then is done, and is said.
    return () => {
      stopped.current = true
    }
  }, [])
  // Which are the reader's to decide on depends on the rules.
  useAppStore((state) => state.accessEpoch)
  const mine = proposals.filter((proposal) => whyNotMine(proposal) === undefined)

  const run = async (did: 'Accepted' | 'Rejected', of: number, work: (options: Running) => Promise<Settled>): Promise<Settled> => {
    stopped.current = false
    setRunning({ done: 0, of })
    const settled = await work({ stopped: () => stopped.current, onStep: (done) => setRunning({ done, of }), onSettled: drop })
    setRunning(null)
    const failed = settled.left.length > 0 || settled.message !== undefined
    useAppStore.getState().pushToast(settledSentence(did, settled), settled.done === 0 && failed ? 'error' : failed ? 'info' : 'success')
    void lookAgain()
    return settled
  }

  const said = `${stretchOf(group.from, group.to)} · ${count(proposals.length, 'suggestion')}`
  return (
    <section className="change-group" aria-label={`${whoOf(group.actor)} · ${said}`}>
      <header>
        <h3>
          <Who actor={group.actor} />
          <span className="change-group-when">
            {' · '}
            {said}
          </span>
        </h3>
        {running ? (
          <div className="change-running">
            <progress max={running.of} value={running.done} aria-label="Suggestions decided on" />
            <button type="button" className="btn btn-ghost" onClick={() => (stopped.current = true)}>
              Stop
            </button>
          </div>
        ) : (
          mine.length > 0 && (
            <>
              <button type="button" className="btn btn-ghost" onClick={() => void run('Accepted', mine.length, (options) => acceptAll(history, mine, options))}>
                Accept all
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => setRejecting(mine)}>
                Reject all…
              </button>
            </>
          )
        )}
      </header>
      <div role="list" aria-label="Suggestions">
        {proposals.slice(0, rows).map((proposal) => (
          <Row key={proposal.id} texts={texts} proposal={proposal} open={proposal.id === open} onOpen={onOpen} />
        ))}
      </div>
      {proposals.length > rows && (
        <button type="button" className="btn btn-ghost changes-older" onClick={() => setRows(Infinity)}>
          Show {count(proposals.length - rows, 'more suggestion')} by {whoOf(group.actor)}
        </button>
      )}
      {rejecting && (
        <RejectDialog
          about={about}
          title={`Reject ${count(rejecting.length, 'suggestion')} by ${whoOf(group.actor)}?`}
          yes="Reject all"
          onReject={async (reason) => {
            const settled = await run('Rejected', rejecting.length, (options) => rejectAll(history, rejecting, reason, options))
            return settled.message
          }}
          onClose={() => setRejecting(null)}
        />
      )}
    </section>
  )
}

/** A text of the reader's own for a suggestion that is not there any more. */
function LeftOver({ waiting }: { waiting: Waiting }): JSX.Element | null {
  const [, redraw] = useState(0)
  if (waiting.loading || waiting.error) return null
  const left = Object.entries(ownTexts()).filter(([id]) => !waiting.list.some((proposal) => proposal.id === id))
  if (left.length === 0) return null
  return (
    <section className="history-off" aria-label="Texts you typed">
      {left.map(([id, { path, text }]) => (
        <div key={id}>
          <p>What you typed for "{nameOf(path)}" is still here. The suggestion it was for is decided on.</p>
          <textarea className="input change-own is-left" aria-label={`What you typed for "${nameOf(path)}"`} readOnly value={text} />
          <div className="change-buttons">
            <button type="button" className="btn" onClick={() => void copy(text)}>
              Copy your text
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                keepOwnText(id, null)
                redraw((times) => times + 1)
              }}
            >
              Throw it away
            </button>
          </div>
        </div>
      ))}
    </section>
  )
}

export function WaitingList({
  history,
  waiting,
  open,
  onOpen,
}: {
  history: VaultHistory
  waiting: Waiting
  open: string | null
  onOpen(proposal: Proposal): void
}): JSX.Element {
  const { list, loading, error } = waiting
  const texts = useMemo(() => textsOfSuggestions(history), [history])
  const groups = useMemo(() => {
    const byId = new Map(list.map((proposal) => [proposal.id, proposal]))
    const times = new Map<string, number>()
    return groupChanges(list.map(asEntry)).map((group) => {
      // Not the group's own key, which is that of its oldest entry: that one is the first to be
      // decided on, and what runs through the group would be cut off with it.
      const whose = JSON.stringify([group.actor.kind, group.actor.via, group.actor.id, group.session])
      const nth = times.get(whose) ?? 0
      times.set(whose, nth + 1)
      return { key: `${whose} ${nth}`, group, proposals: group.entries.map((entry: ChangeEntry) => byId.get(entry.id)!) }
    })
  }, [list])
  return (
    <>
      {error && (
        <p className="changes-note" role="alert">
          {error}{' '}
          <button type="button" className="btn" onClick={() => void lookAgain()}>
            Try again
          </button>
        </p>
      )}
      <LeftOver waiting={waiting} />
      {list.length === 0 && !error && (
        <p className="empty-state" role="status">
          {loading ? 'Loading what waits…' : 'Nothing is waiting for you.'}
        </p>
      )}
      {groups.map(({ key, group, proposals }) => (
        <Group key={key} about={key} history={history} texts={texts} group={group} proposals={proposals} open={open} onOpen={onOpen} />
      ))}
    </>
  )
}
