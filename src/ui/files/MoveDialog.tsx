/**
 * SpaceLink — "Move to": every folder in a list with a filter, as in the quick
 * switcher, and a new one from what is typed. Where nothing may be put, the
 * folder is shown and says why.
 */
import type { JSX, KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'

import { fuzzyMatch, highlight } from '../../core/search/fuzzy'
import { whyNotMake } from '../../core/vault/access'
import { isMarkdown } from '../../core/vault/paths'
import { basename, dirname, fileName, joinPath, sanitizeFileName, useAppStore } from '../../state/store'
import type { MatchRange, NotePath, VaultAdapter } from '../../types'
import type { MoveRequest } from '../ask'
import { isTab } from '../focus'
import type { OverlayProps } from '../Overlays'
import { ANY_NOTE, canGoInto, isInside, moveInto, useEmptyFolders } from './folders'
import '../../styles/files.css'

interface Row {
  folder: string
  name: string
  ranges: MatchRange[]
  /** Why it cannot go there. */
  barred: string | null
  isNew?: true
}

const MOST = 200
const PAGE = 8
const STOPS = 'input, button'

const store = () => useAppStore.getState()

function foldersOf(paths: Iterable<string>): string[] {
  const all = new Set<string>()
  for (const path of paths) {
    for (let folder = dirname(path); folder !== '' && !all.has(folder); folder = dirname(folder)) all.add(folder)
  }
  return [...all].sort((a, b) => a.localeCompare(b))
}

/** What is typed as a folder: `Trip / Days` is `Trip/Days`. Null when it is no name for one. */
function folderIn(typed: string): string | null {
  const parts = typed.split('/').map((part) => part.trim()).filter((part) => part !== '')
  return parts.length === 0 || parts.some((part) => part.startsWith('.')) ? null : parts.map(sanitizeFileName).join('/')
}

/** With the folders it begins with as they are written here: `trip/New` beside `Trip` would be a second one. */
function asHere(folder: string, folders: readonly string[]): string {
  for (let start = folder; start !== ''; start = dirname(start)) {
    if (folders.includes(start)) return folder
    const there = folders.find((one) => one.toLowerCase() === start.toLowerCase())
    if (there !== undefined) return there + folder.slice(start.length)
  }
  return folder
}

function whyNotInto({ path, isFolder }: MoveRequest, folder: string, adapter: VaultAdapter | null): string | null {
  if (!canGoInto(path, folder, isFolder)) return 'It is here now.'
  const to = joinPath(folder, fileName(path))
  return whyNotMake(adapter, isFolder ? joinPath(to, ANY_NOTE) : to, isFolder || isMarkdown(path) ? 'notes' : 'files')
}

function rowsFor(query: string, request: MoveRequest, folders: readonly string[], adapter: VaultAdapter | null): Row[] {
  const row = (folder: string, name: string, ranges: MatchRange[] = []): Row => ({ folder, name, ranges, barred: whyNotInto(request, folder, adapter) })
  const typed = query.trim()
  if (typed === '') return [row('', 'Top folder'), ...folders.map((folder) => row(folder, fileName(folder)))].slice(0, MOST)

  const found = folders.flatMap((folder) => {
    const match = fuzzyMatch(typed, folder)
    return match ? [{ folder, match }] : []
  })
  found.sort((a, b) => b.match.score - a.match.score)
  const rows = found.slice(0, MOST).map(({ folder, match }) => {
    const start = folder.lastIndexOf('/') + 1
    return row(folder, folder.slice(start), match.ranges.flatMap(([from, to]): MatchRange[] => (to <= start ? [] : [[Math.max(0, from - start), to - start]])))
  })
  const wanted = folderIn(query)
  const made = wanted && asHere(wanted, folders)
  if (made && !folders.some((folder) => folder.toLowerCase() === made.toLowerCase())) {
    // Beside itself or in itself: a folder that is moved is no place for it.
    const isOwn = request.isFolder && `${made}/`.toLowerCase().startsWith(`${request.path}/`.toLowerCase())
    if (!isOwn) rows.push({ ...row(made, `New folder "${made}"`), isNew: true })
  }
  return rows
}

/** The row in the list of files that shows `path`, or the folder it is in; the list itself without one. */
function focusRowOf(path: string): void {
  const rows = [...document.querySelectorAll<HTMLElement>('[role="treeitem"][data-path]')]
  for (let at = path; at !== ''; at = dirname(at)) {
    const row = rows.find((one) => one.dataset.path === at)
    if (row) return row.focus()
  }
  rows[0]?.focus()
}

export default function MoveDialog({ detail, onClose }: OverlayProps): JSX.Element {
  const request = detail as MoveRequest
  const { path, isFolder } = request
  const notes = useAppStore((s) => s.notes)
  const attachments = useAppStore((s) => s.attachments)
  const adapter = useAppStore((s) => s.adapter)
  const accessEpoch = useAppStore((s) => s.accessEpoch)
  const empty = useEmptyFolders((s) => s.folders)
  const [query, setQuery] = useState('')
  /** Null until a key has moved it: the first that it can go to. */
  const [selected, setSelected] = useState<number | null>(null)
  const [isMoving, setMoving] = useState(false)
  const ids = useId()
  const dialog = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  /** Where it went, for the focus. */
  const moved = useRef<NotePath | null>(null)

  const folders = useMemo(() => {
    const all = foldersOf([...notes.keys(), ...attachments.map((file) => file.path), ...empty.map((folder) => `${folder}/x`)])
    return isFolder ? all.filter((folder) => folder !== path && !isInside(folder, path)) : all
  }, [notes, attachments, empty, isFolder, path])
  const rows = useMemo(
    () => (void accessEpoch, rowsFor(query, { path, isFolder }, folders, adapter)),
    [query, path, isFolder, folders, adapter, accessEpoch],
  )
  const first = Math.max(0, rows.findIndex((row) => row.barred === null))
  const at = Math.min(selected ?? first, rows.length - 1)
  const name = isMarkdown(path) && !isFolder ? basename(path) : fileName(path)
  const title = `Move "${name}" to`

  useEffect(() => {
    const before = document.activeElement
    field.current?.focus()
    return () => {
      if (moved.current !== null) focusRowOf(moved.current)
      else if (before instanceof HTMLElement && before.isConnected) before.focus()
    }
  }, [])

  useEffect(() => {
    // jsdom has no scrollIntoView.
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [at, rows])

  const move = async (row: Row | undefined): Promise<void> => {
    if (!row || row.barred !== null || isMoving) return
    setMoving(true)
    const isThere = await moveInto(path, row.folder, isFolder).catch(() => false)
    setMoving(false)
    if (!isThere) return
    moved.current = joinPath(row.folder, fileName(path))
    store().pushToast(`Moved "${name}" to ${row.folder === '' ? 'the top folder' : `"${row.folder}"`}.`, 'success')
    onClose()
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    // Enter that ends a word written with an input method is not for the list.
    if (event.nativeEvent.isComposing) return
    const go = (to: number): void => setSelected(Math.max(0, Math.min(rows.length - 1, to)))
    if (event.key === 'Escape') onClose()
    else if (isTab(event)) {
      const stops = [...(dialog.current?.querySelectorAll<HTMLElement>(STOPS) ?? [])]
      const next = stops.indexOf(document.activeElement as HTMLElement) + (event.shiftKey ? -1 : 1)
      stops[(next + stops.length) % stops.length]?.focus()
    } else if (event.target !== field.current) return
    else if (event.key === 'ArrowDown') go((at + 1) % Math.max(1, rows.length))
    else if (event.key === 'ArrowUp') go((at + rows.length - 1) % Math.max(1, rows.length))
    else if (event.key === 'PageDown') go(at + PAGE)
    else if (event.key === 'PageUp') go(at - PAGE)
    else if (event.key === 'Enter') void move(rows[at])
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  const count = rows.filter((row) => !row.isNew).length
  const status = isMoving ? 'Moving…' : count === 0 ? 'No folder with that name' : `${count} folder${count === 1 ? '' : 's'}`
  return (
    <div
      className="palette-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="palette chooser files-move" role="dialog" aria-modal="true" aria-label={title} ref={dialog} onKeyDown={onKeyDown}>
        <div className="chooser-title" aria-hidden="true">
          {title}
        </div>
        <input
          ref={field}
          className="palette-input"
          type="text"
          role="combobox"
          aria-expanded={rows.length > 0}
          aria-controls={`${ids}-list`}
          aria-autocomplete="list"
          aria-label="Find a folder, or type a new one"
          aria-activedescendant={at >= 0 ? `${ids}-${at}` : undefined}
          placeholder="Find a folder, or type a new one"
          value={query}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => {
            setQuery(event.target.value)
            setSelected(null)
          }}
        />
        <div className="palette-section" role="status" aria-live="polite">
          {status}
        </div>
        <ul className="palette-list" id={`${ids}-list`} role="listbox" aria-label="Folders" ref={list}>
          {rows.map((row, index) => (
            <li
              key={row.isNew ? '\n' : row.folder}
              id={`${ids}-${index}`}
              role="option"
              aria-selected={index === at}
              aria-disabled={row.barred !== null}
              className={`palette-item${index === at ? ' is-selected' : ''}${row.barred === null ? '' : ' files-barred'}`}
              // The field keeps the keys.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setSelected(index)
                void move(row)
              }}
            >
              <span className="palette-item-title" dangerouslySetInnerHTML={{ __html: highlight(row.name, row.ranges) }} />
              <span className="palette-item-subtitle">{row.barred ?? (row.isNew ? '' : dirname(row.folder))}</span>
            </li>
          ))}
        </ul>
        <div className="chooser-foot">
          <button
            type="button"
            className="btn btn-ghost"
            // Not `disabled`: that takes the focus away while it has it.
            aria-disabled={rows[at] === undefined || rows[at].barred !== null || isMoving}
            onClick={() => void move(rows[at])}
          >
            Move here
            <kbd className="palette-shortcut" aria-hidden="true">Enter</kbd>
          </button>
          <button type="button" className="btn btn-ghost chooser-cancel" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}
