/**
 * SpaceLink — the settings for the keyboard: every command, its keys on this
 * device, and the field that takes other ones.
 */
import type { JSX, KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react'

import { saveShortcut, useShortcuts } from '../../core/shortcuts'
import type { Command } from '../../types'
import { SECTIONS, useCommandSpecs, withKeys } from '../commands'
import { isTab } from '../focus'
import { formatShortcut, isMacPlatform } from '../useHotkeys'
import type { Problem, Where } from './rules'
import { isFixed, isSame, pressed, problemWith, remarkOn } from './rules'
import '../../styles/look.css'

const HOW = 'Press the new keys. Esc leaves it as it is, Backspace takes it away.'
const NOT_KEPT = 'This browser could not keep that. Nothing was changed.'

/** The command that is being given keys, and what came of the last press. */
interface Asking {
  id: string
  /** What was pressed, or the preset that is wanted back. */
  keys?: string
  problem?: Problem
}

const plain = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ').trim()

export function ShortcutSettings(): JSX.Element {
  const [findId, hintId, rowId] = [useId(), useId(), useId()]
  const specs = useCommandSpecs()
  const own = useShortcuts()
  const commands = useMemo(() => withKeys(specs, own), [specs, own])
  const [find, setFind] = useState('')
  const [asking, setAsking] = useState<Asking | null>(null)
  const [said, setSaid] = useState('')
  const list = useRef<HTMLDivElement | null>(null)
  const field = useRef<HTMLInputElement | null>(null)
  /** The command whose button gets the focus back. */
  const back = useRef<string | null>(null)
  const mac = isMacPlatform()
  const where: Where = 'isTauri' in window ? 'desktop' : 'browser'

  const askedFor = asking?.id
  useEffect(() => {
    if (askedFor !== undefined) return field.current?.focus()
    if (back.current === null) return
    const wanted = back.current
    back.current = null
    ;[...(list.current?.querySelectorAll<HTMLElement>('[data-change]') ?? [])].find((one) => one.dataset.change === wanted)?.focus()
  }, [askedFor])

  // What came of the press stands below the field, and there may be no room for it on a phone.
  useEffect(() => {
    if (asking) field.current?.closest('.keys-ask')?.scrollIntoView?.({ block: 'nearest' })
  }, [asking])

  const ask = (command: Command, rest: Omit<Asking, 'id'> = {}): void => {
    setAsking({ id: command.id, ...rest })
    setSaid(rest.problem?.why ?? 'Waiting for keys.')
  }
  const end = (id: string, words: string): void => {
    back.current = id
    setAsking(null)
    setSaid(words)
  }

  /** `keys`: null for the preset, '' for none. `from`: the command that loses them. */
  const give = (command: Command, keys: string | null, from?: Command): void => {
    const before = from && Object.hasOwn(own, from.id) ? own[from.id]! : null
    const kept = (!from || saveShortcut(from.id, '')) && saveShortcut(command.id, keys)
    if (!kept) {
      if (from) saveShortcut(from.id, before)
      return ask(command, { problem: { why: NOT_KEPT } })
    }
    const now = keys ?? presetOf(command.id)
    end(command.id, now ? `"${command.title}" has ${formatShortcut(now)} now.` : `"${command.title}" has no keys now.`)
  }
  const presetOf = (id: string): string | undefined => specs.find((spec) => spec.id === id)?.shortcut

  const want = (command: Command, keys: string): void => {
    const preset = presetOf(command.id)
    const isPreset = preset !== undefined && isSame(preset, keys)
    const problem = problemWith(keys, command.id, commands, where, mac)
    // What it came with it may have back, also where most browsers keep it.
    if (problem && !(isPreset && !problem.usedBy)) return ask(command, { keys, problem })
    give(command, isPreset ? null : keys)
  }

  const press = (event: ReactKeyboardEvent, command: Command): void => {
    // The key that opened this may still be down.
    if (event.repeat || event.nativeEvent.isComposing) return event.preventDefault()
    const bare = !event.ctrlKey && !event.metaKey && !event.altKey
    // To the buttons beside it.
    if (isTab(event) && bare) return
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Backspace' && bare && !event.shiftKey) return give(command, '')
    const press = pressed(event.nativeEvent, where, mac)
    if (press === null) return
    if ('why' in press) ask(command, { problem: press })
    else want(command, press.keys)
  }

  const wanted = plain(find)
  const shown = commands.filter(
    (command) => wanted === '' || plain(command.title).includes(wanted) || plain(command.shortcut ?? '').includes(wanted),
  )

  const askRow = (command: Command): JSX.Element => {
    const problem = asking?.problem
    const { usedBy } = problem ?? {}
    return (
      <tr>
        <td className="keys-ask-cell" colSpan={3}>
          <div
            className="keys-ask"
            // Its keys run nothing in the app, and Escape ends this and not the settings.
            data-own-keys="escape"
            role="group"
            aria-label={`Keys for "${command.title}"`}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return
              event.preventDefault()
              event.stopPropagation()
              end(command.id, 'Nothing was changed.')
            }}
          >
            <div className="keys-ask-line">
              <input
                ref={field}
                className="input"
                readOnly
                value={asking?.keys ? formatShortcut(asking.keys) : ''}
                placeholder="Waiting for keys…"
                aria-label={`New keys for "${command.title}"`}
                aria-describedby={hintId}
                onKeyDown={(event) => event.key !== 'Escape' && press(event, command)}
              />
              {usedBy && asking?.keys && (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    const preset = presetOf(command.id)
                    give(command, preset !== undefined && isSame(preset, asking.keys!) ? null : asking.keys!, usedBy)
                  }}
                >
                  Use it here instead
                </button>
              )}
              <button type="button" className="btn" onClick={() => end(command.id, 'Nothing was changed.')}>
                Cancel
              </button>
            </div>
            {problem && <p className="look-note is-refused">{problem.why}</p>}
            <p className="look-note" id={hintId}>
              {HOW}
            </p>
          </div>
        </td>
      </tr>
    )
  }

  const row = (command: Command): JSX.Element => {
    const remark = remarkOn(command, where, mac)
    const [titleId, remarkId] = [`${rowId}t${command.id}`, `${rowId}r${command.id}`]
    return (
      <Fragment key={command.id}>
        <tr className="keys-row">
          <th scope="row" aria-labelledby={titleId}>
            <span id={titleId}>{command.title}</span>
            {remark !== null && (
              <span className="keys-remark" id={remarkId}>
                {remark}
              </span>
            )}
          </th>
          <td className="keys-now">{command.shortcut ? <kbd>{command.shortcut}</kbd> : <span className="keys-without">No keys</span>}</td>
          <td className="keys-do">
            {!isFixed(command.id) && (
              <button
                type="button"
                className="btn"
                data-change={command.id}
                aria-label={`Change the keys of "${command.title}"`}
                aria-describedby={remark === null ? undefined : remarkId}
                onClick={() => ask(command)}
              >
                Change
              </button>
            )}
            {Object.hasOwn(own, command.id) && !isFixed(command.id) && (
              <button
                type="button"
                className="btn"
                aria-label={`Reset the keys of "${command.title}"`}
                onClick={() => {
                  const preset = presetOf(command.id)
                  if (preset === undefined) give(command, null)
                  else want(command, preset)
                }}
              >
                Reset
              </button>
            )}
          </td>
        </tr>
        {asking?.id === command.id && askRow(command)}
      </Fragment>
    )
  }

  return (
    <>
      <div className="keys-find">
        <label htmlFor={findId}>Find a command</label>
        <input
          id={findId}
          className="input"
          type="search"
          value={find}
          placeholder="Its name, or its keys"
          onChange={(event) => setFind(event.target.value)}
        />
        <span className="keys-find-count" role="status">
          {wanted === '' ? '' : `${shown.length} found`}
        </span>
      </div>
      <div className="keys-list" ref={list} tabIndex={0} role="region" aria-label="All commands and their keys">
        <table className="keys-table">
          <caption>What the keys do on this device</caption>
          {SECTIONS.map((section) => {
            const rows = shown.filter((command) => command.section === section)
            if (rows.length === 0) return null
            return (
              <tbody key={section}>
                <tr>
                  <th className="keys-section" scope="rowgroup" colSpan={3}>
                    {section}
                  </th>
                </tr>
                {rows.map(row)}
              </tbody>
            )
          })}
        </table>
        {shown.length === 0 && <p className="look-note keys-none">No command has this name or these keys.</p>}
      </div>
      <p className="keys-spoken" role="status">
        {said}
      </p>
    </>
  )
}

export default ShortcutSettings
