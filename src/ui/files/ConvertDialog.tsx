/**
 * SpaceLink — "Convert formatting from other apps": what was found, by kind and
 * by note, each with a tick that is off until somebody sets it.
 */
import type { JSX } from 'react'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'

import { KINDS } from '../../core/convert/convert'
import type { Found, Kind } from '../../core/convert/convert'
import { whyNot } from '../../core/vault/access'
import { basename, dirname, useAppStore } from '../../state/store'
import type { NotePath } from '../../types'
import type { ConvertRequest } from '../ask'
import { Modal } from '../Modal'
import type { OverlayProps } from '../Overlays'
import { convertNotes, look, undoConversion, useConversion } from './convertNotes'
import type { Findings } from './convertNotes'
import '../../styles/files.css'

const LABELS: Record<Kind, { label: string; hint: string }> = {
  properties: { label: 'Old property names', hint: 'alias, tag and cssclass become aliases, tags and cssclasses, each with a list.' },
  marks: { label: 'Marked text', hint: '^^text^^ and ::text:: become ==text==.' },
  tags: { label: 'Tags of several words', hint: '#[[two words]] and #two words# become #two-words.' },
  todo: { label: 'To-dos', hint: '{{[[TODO]]}} becomes a task: - [ ].' },
  names: { label: 'Links with only a number', hint: '[[202612240900]] gets the whole name of the only note that begins with it.' },
}

/** Notes shown for a kind, and changes shown for a note. Those that are not are converted as well, and that is said. */
const MOST_NOTES = 200
const MOST_CHANGES = 4

type Ticks = ReadonlyMap<Kind, ReadonlySet<NotePath>>

const counted = (count: number, what: string): string => `${count.toLocaleString('en')} ${what}${count === 1 ? '' : 's'}`

function Tick({ checked, some = false, ...rest }: { checked: boolean; some?: boolean; disabled?: boolean; onChange(): void; 'aria-describedby'?: string }): JSX.Element {
  const box = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (box.current) box.current.indeterminate = some
  }, [some])
  return <input ref={box} type="checkbox" checked={checked} {...rest} />
}

function NoteRow({ path, changes, ticked, why, onTick }: { path: NotePath; changes: readonly Found[]; ticked: boolean; why: string | null; onTick(): void }): JSX.Element {
  const id = useId()
  return (
    <li className="files-note">
      <label className="files-tick">
        <Tick checked={ticked} disabled={why !== null} onChange={onTick} aria-describedby={id} />
        <span>{basename(path)}</span>
      </label>
      <div id={id}>
        <p className="files-where">{why ?? dirname(path)}</p>
        <ul className="files-changes">
          {changes.slice(0, MOST_CHANGES).map(({ line, before, after }, index) => (
            <li key={index}>
              <span className="files-line">Line {line}</span> <del>{before}</del> <span aria-hidden="true">→</span> <ins>{after}</ins>
            </li>
          ))}
          {changes.length > MOST_CHANGES && <li>and {(changes.length - MOST_CHANGES).toLocaleString('en')} more</li>}
        </ul>
      </div>
    </li>
  )
}

interface KindProps {
  kind: Kind
  notes: ReadonlyMap<NotePath, readonly Found[]>
  ticked: ReadonlySet<NotePath>
  whyFixed(path: NotePath): string | null
  onTicked(next: ReadonlySet<NotePath>): void
}

function KindSection({ kind, notes, ticked, whyFixed, onTicked }: KindProps): JSX.Element {
  const [isOpen, setOpen] = useState(false)
  const id = useId()
  const { label, hint } = LABELS[kind]
  const free = [...notes.keys()].filter((path) => whyFixed(path) === null)
  const isAll = free.length > 0 && ticked.size === free.length
  const toggle = (path: NotePath): void => {
    const next = new Set(ticked)
    if (!next.delete(path)) next.add(path)
    onTicked(next)
  }
  return (
    <section className="files-kind">
      <div className="files-kind-head">
        <label className="files-tick">
          <Tick
            checked={isAll}
            some={ticked.size > 0 && !isAll}
            disabled={free.length === 0}
            aria-describedby={`${id}-hint`}
            onChange={() => {
              onTicked(new Set(isAll ? [] : free))
              // What is ticked is to be seen.
              if (!isAll) setOpen(true)
            }}
          />
          <span>{label}</span>
        </label>
        <button type="button" className="btn btn-ghost" aria-expanded={isOpen} aria-controls={`${id}-notes`} aria-label={`${isOpen ? 'Hide' : 'Show'} ${counted(notes.size, 'note')}: ${label}`} onClick={() => setOpen(!isOpen)}>
          {isOpen ? 'Hide' : 'Show'} {counted(notes.size, 'note')}
        </button>
      </div>
      <p className="files-hint" id={`${id}-hint`}>
        {hint}
      </p>
      <ul className="files-notes" id={`${id}-notes`} hidden={!isOpen} aria-label={label}>
        {isOpen &&
          [...notes].slice(0, MOST_NOTES).map(([path, changes]) => (
            <NoteRow key={path} path={path} changes={changes} ticked={ticked.has(path)} why={whyFixed(path)} onTick={() => toggle(path)} />
          ))}
        {isOpen && notes.size > MOST_NOTES && <li>and {counted(notes.size - MOST_NOTES, 'more note')}, which the tick above is for as well</li>}
      </ul>
    </section>
  )
}

export default function ConvertDialog({ detail, onClose }: OverlayProps): JSX.Element {
  const { folder } = detail as ConvertRequest
  const adapter = useAppStore((s) => s.adapter)
  const accessEpoch = useAppStore((s) => s.accessEpoch)
  const last = useConversion()
  const [findings, setFindings] = useState<Findings | null>(null)
  const [looked, setLooked] = useState({ at: 0, all: 0 })
  const [ticks, setTicks] = useState<Ticks>(new Map())
  const isWorking = last?.state === 'working'

  // Again after each change: what is shown is what is there.
  useEffect(() => {
    if (isWorking) return
    let isStopped = false
    setFindings(null)
    setTicks(new Map())
    void look(folder, (at, all) => setLooked({ at, all }), () => isStopped).then((found) => {
      if (!isStopped && found !== null) setFindings(found)
    })
    return () => {
      isStopped = true
    }
  }, [folder, isWorking])

  const whyFixed = useCallback((path: NotePath): string | null => (void accessEpoch, whyNot(adapter, path)), [adapter, accessEpoch])
  const choice = useMemo(() => {
    const all = new Map<NotePath, Set<Kind>>()
    for (const [kind, paths] of ticks) for (const path of paths) if (whyFixed(path) === null) all.set(path, (all.get(path) ?? new Set()).add(kind))
    return all
  }, [ticks, whyFixed])

  const work = isWorking ? { ...last, said: `Changing ${last.at.toLocaleString('en')} of ${counted(last.all, 'note')}` } : findings === null ? { said: 'Looking through the notes', ...looked } : null
  return (
    <Modal
      open
      title={folder === '' ? 'Convert formatting from other apps' : `Convert formatting in "${folder}"`}
      width={680}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
          <button type="button" className="btn btn-primary" disabled={choice.size === 0 || work !== null} onClick={() => findings && void convertNotes(choice, findings)}>
            {choice.size === 0 ? 'Convert' : `Convert ${counted(choice.size, 'note')}`}
          </button>
        </>
      }
    >
      <div className="files-convert">
        {last !== null && last.state !== 'working' && (
          <div className="files-last">
            <p role="status">{last.said}</p>
            {last.canUndo && (
              <button type="button" className="btn" onClick={() => void undoConversion()}>
                Undo
              </button>
            )}
          </div>
        )}
        {work !== null ? (
          <label className="files-work">
            <span>{work.said}</span>
            <progress max={Math.max(work.all, 1)} value={work.at} />
          </label>
        ) : findings!.size === 0 ? (
          <p>Nothing to convert.</p>
        ) : (
          <>
            <p>Tick what is to be converted, and look at what changes. Code, maths and addresses stay as they are.</p>
            {KINDS.filter((kind) => findings!.has(kind)).map((kind) => (
              <KindSection
                key={kind}
                kind={kind}
                notes={findings!.get(kind)!}
                ticked={ticks.get(kind) ?? new Set()}
                whyFixed={whyFixed}
                onTicked={(next) => setTicks((now) => new Map(now).set(kind, next))}
              />
            ))}
          </>
        )}
      </div>
    </Modal>
  )
}
