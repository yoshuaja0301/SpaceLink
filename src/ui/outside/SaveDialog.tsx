/**
 * SpaceLink — the dialog in which something from outside the app is looked at
 * before it is saved. Whoever sent it may mean harm, and may have chosen the
 * moment: so it shows all that will be written as plain text, says which vault
 * that goes to, and does nothing for a moment after it has appeared.
 */
import type { ClipboardEvent, JSX, KeyboardEvent, ReactNode } from 'react'
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'

import { SAID } from '../../core/appAddress'
import { clipOf } from '../../core/clip/htmlToMarkdown'
import { clipAddition, clipName, clipNote, sourceOf } from '../../core/clip/note'
import { escapeLineStart, textWithLinks } from '../../core/clip/safeText'
import { isDenied, mayMakeIn, whyNot, whyNotMake } from '../../core/vault/access'
import { loadVaultList } from '../../core/vaultLists'
import { dirname, formatDate, joinPath, plainName, sanitizeFileName, useAppStore } from '../../state/store'
import type { NotePath } from '../../types'
import { Chooser } from '../Chooser'
import { copyText } from '../copyText'
import { Modal } from '../Modal'
import type { OverlayProps } from '../Overlays'
import { dailyPath, foldersToMakeIn, hold, leave, noteNamed, saveAdded, saveNew, short, shown, whoIsHere } from './act'
import type { Shared, Shown } from './act'
import { SHARED, asked, isAnothers, note, onAsked } from './queue'
import type { Edits } from './queue'
import '../../styles/outside.css'

const store = () => useAppStore.getState()

/** How long the buttons are dead: the second half of a double click on a page that opened this under it. */
const DEAD_MS = 700
/** How long after the last key what is typed is kept for a reload. */
const KEEP_MS = 500

/** Whether a button may be pressed with it, or the dialog closed. */
function isPress(event: Event): boolean {
  if (!(event instanceof KeyboardEvent)) return true
  return event.key === 'Enter' || event.key === 'Escape' || (event.key === ' ' && event.target instanceof HTMLButtonElement)
}

/**
 * Whether the buttons work: a moment after this is seen in a window that has the
 * focus, and again after each return to it. A page can have somebody click as
 * fast as they can, so each press in that moment starts it anew.
 */
function useAwake(atOnce = false): { awake: boolean; wasAwake: boolean } {
  const [awake, setAwake] = useState(atOnce)
  const [wasAwake, setWasAwake] = useState(atOnce)
  useEffect(() => {
    if (atOnce) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let frame = 0
    let isDead = true
    const wait = (): void => {
      clearTimeout(timer)
      cancelAnimationFrame(frame)
    }
    const start = (): void => {
      wait()
      // From when it is on the screen, which a slow computer reaches long after
      // this runs: the second frame comes when the first has been drawn.
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          timer = setTimeout(() => {
            isDead = false
            setAwake(true)
            setWasAwake(true)
          }, DEAD_MS)
        })
      })
    }
    const stop = (): void => {
      wait()
      isDead = true
      setAwake(false)
    }
    const onPress = (event: Event): void => {
      if (isDead && document.hasFocus() && isPress(event)) start()
    }
    if (document.hasFocus()) start()
    window.addEventListener('focus', start)
    window.addEventListener('blur', stop)
    window.addEventListener('pointerdown', onPress, true)
    window.addEventListener('keydown', onPress, true)
    return () => {
      wait()
      window.removeEventListener('focus', start)
      window.removeEventListener('blur', stop)
      window.removeEventListener('pointerdown', onPress, true)
      window.removeEventListener('keydown', onPress, true)
    }
  }, [atOnce])
  return { awake, wasAwake }
}

/** Whether nothing else lies over the app. A dialog that came under another one would be awake before it is seen. */
function useAlone(): boolean {
  const [isAlone, setAlone] = useState(() => !document.querySelector('[aria-modal="true"]'))
  useEffect(() => {
    if (isAlone) return
    const timer = setInterval(() => {
      if (!document.querySelector('[aria-modal="true"]')) setAlone(true)
    }, 100)
    return () => clearInterval(timer)
  }, [isAlone])
  return isAlone
}

/** Whether the vault picker was asked for and lies there now: this waits behind it. */
function usePicker(id: number): { isOpen: boolean; open(): void } {
  const [isOpen, setOpen] = useState(false)
  useEffect(() => {
    if (!isOpen) return
    const timer = setInterval(() => {
      if (document.querySelector('.vault-picker')) return
      // From now on it is for whoever is here.
      note(id, { whose: undefined })
      setOpen(false)
    }, 200)
    return () => clearInterval(timer)
  }, [isOpen, id])
  return {
    isOpen,
    open: () => {
      // The one it is for takes it along, perhaps to a vault where they have another name.
      note(id, { whose: [] })
      setOpen(true)
      window.dispatchEvent(new CustomEvent('spacelink:open-vault-picker'))
    },
  }
}

/** The height a phone's keyboard leaves, which no unit of CSS knows. */
function useRoomLeft(): void {
  useEffect(() => {
    const view = window.visualViewport
    if (!view) return
    const { style } = document.documentElement
    const measure = (): void => {
      style.setProperty('--outside-height', `${Math.floor(view.height)}px`)
      style.setProperty('--outside-top', `${Math.floor(view.offsetTop)}px`)
    }
    measure()
    view.addEventListener('resize', measure)
    view.addEventListener('scroll', measure)
    return () => {
      view.removeEventListener('resize', measure)
      view.removeEventListener('scroll', measure)
      style.removeProperty('--outside-height')
      style.removeProperty('--outside-top')
    }
  }, [])
}

/** A button that is dead for a moment is not greyed: it would only flicker. */
function Press({ dead, off, className = '', onPress, children }: { dead: boolean; off?: boolean; className?: string; onPress(): void; children: ReactNode }): JSX.Element {
  return (
    <button
      type="button"
      className={`btn ${className}${dead && !off ? ' outside-dead' : ''}`}
      // Not `disabled`, which takes the focus away while it has it.
      aria-disabled={dead || off || undefined}
      onClick={() => {
        if (!dead && !off) onPress()
      }}
    >
      {children}
    </button>
  )
}

/* ---- one question --------------------------------------------------------- */

function Question({ title, text, yes, no = 'Cancel', why, isOwn, onYes, onNo, children }: {
  title: string
  text: string
  yes: string
  no?: string
  /** Why it cannot be done. */
  why?: string | null
  /** It follows from what the person has just done, and throws something away. */
  isOwn?: boolean
  onYes(): void
  onNo(): void
  children?: ReactNode
}): JSX.Element {
  const { awake, wasAwake } = useAwake(isOwn)
  const id = useId()
  return (
    <div data-own-keys>
      <Modal
        open
        title={title}
        describedBy={id}
        width={440}
        onClose={() => {
          if (wasAwake) onNo()
        }}
        footer={
          <>
            {children}
            <Press dead={!wasAwake} className="btn-ghost" onPress={onNo}>{no}</Press>
            <Press dead={!awake} off={Boolean(why)} className={isOwn ? 'btn-danger' : 'btn-primary'} onPress={onYes}>{yes}</Press>
          </>
        }
      >
        <p className="outside-intro" id={id}>{text}</p>
        {why && <p className="outside-why" role="status">{why}</p>}
      </Modal>
    </div>
  )
}

/** It is meant for a vault of another name. */
function OtherVault({ now, wanted, onClose }: { now: Shown; wanted: string; onClose(): void }): JSX.Element | null {
  const vaultName = useAppStore((state) => state.vaultName)
  const [first] = useState(vaultName)
  const picker = usePicker(now.item.id)
  const again = (): void => {
    onClose()
    leave(false)
  }
  useEffect(() => {
    // Another vault is open by now: perhaps the one it is for.
    if (!picker.isOpen && vaultName !== first) again()
  })
  if (picker.isOpen) return null
  return (
    <Question
      title={now.address.action === 'new' || now.address.action === 'add' ? 'Save to your notes' : 'A link for another vault'}
      text={`This link is for the vault "${short(wanted)}". You are in "${vaultName}".`}
      yes="Go on here"
      onYes={() => {
        note(now.item.id, { agreed: true })
        again()
      }}
      onNo={() => {
        onClose()
        leave(true)
      }}
    >
      <button type="button" className="btn outside-left" onClick={picker.open}>Open vault…</button>
    </Question>
  )
}

/** Making today's note is writing, so it is not done because of a link alone. */
function NoDaily({ onClose }: { onClose(): void }): JSX.Element {
  const adapter = useAppStore((state) => state.adapter)
  const end = (): void => {
    onClose()
    leave(true)
  }
  return (
    <Question
      title="Today's note"
      text="There is no note for today yet."
      why={whyNotMake(adapter, dailyPath())}
      yes="Make it"
      onYes={() => {
        end()
        void store().openDailyNote()
      }}
      onNo={end}
    />
  )
}

/* ---- what is saved -------------------------------------------------------- */

interface Start {
  title: string
  intro: string
  /** A page of the web, or something shared with an address: where it came from is written into the note. */
  isPage: boolean
  /** The empty dialog of "Save from the web": the person asked for it, and pastes into it. */
  isOwn: boolean
  /** The title and the address as they came. */
  name: string
  url: string
  html: string
  /** Said above the text: it is not all of it. */
  cut: string | null
  edits: Edits
}

const today = (): string => formatDate('YYYY-MM-DD', new Date())
const hostOf = (source: string): string => (source === '' ? '' : new URL(source).host)

/** Text of a page, or pasted without its looks, so that nothing in it means anything here. */
const plain = (text: string): string => text.split('\n').map((line) => escapeLineStart(textWithLinks(line.trim()))).join('\n')

/** A name out of the first line that has words. */
function nameFrom(text: string): string {
  const line = text.split('\n').find((one) => /[\p{L}\p{N}]/u.test(one)) ?? ''
  return sanitizeFileName(line.replace(/^[\s>#*+-]+|^\s*\d+[.)]\s/g, '')).slice(0, 60).replace(/^[\s.]+|[\ud800-\udbff]$/g, '').trim()
}

function startOf(address: Shown['address'], shared: Shared | undefined): Start {
  const nothing = 'Nothing is saved until you press Save.'
  const edits: Edits = { how: 'new', name: '', today: false, text: '', url: '', pictures: false }
  const start: Start = {
    title: 'Save to your notes',
    intro: `A link outside SpaceLink asks for this. ${nothing}`,
    isPage: false,
    isOwn: false,
    name: '',
    url: '',
    html: '',
    cut: null,
    edits,
  }
  if (address.action === 'add') {
    return { ...start, cut: address.cut ? SAID.cut : null, edits: { ...edits, how: 'add', today: address.to === 'daily', text: address.text, name: nameFrom(address.text) } }
  }
  if (address.action === 'new') {
    const name = sanitizeFileName((address.name ?? '').replace(/\.md$/i, ''))
    return { ...start, cut: address.cut ? SAID.cut : null, edits: { ...edits, text: address.text, name: address.name ? name : nameFrom(address.text) } }
  }
  if (address.action === 'clip') {
    const { title, html = '', text = '', cut } = address
    const url = sourceOf(address.url)
    const isOwn = title === '' && url === '' && html === '' && text === '' && !cut
    const clip = clipOf(html, { title, url, pictures: 'links' })
    const from = url !== '' ? `From ${short(hostOf(url))}.` : isOwn ? 'Paste the text of a page here.' : 'From a page of the web.'
    return {
      ...start,
      title: 'Save this page',
      intro: `${from} ${nothing}`,
      isPage: true,
      isOwn,
      name: title,
      url,
      html,
      cut: cut && html === '' && text === ''
        ? 'The text was too long for a link. If it was copied, paste it here.'
        : cut || clip.cut
          ? 'The page held more text than fits. This is the first part of it.'
          : null,
      edits: { ...edits, text: html === '' ? plain(text) : clip.markdown, name: title === '' ? '' : clipName(title, today(), sanitizeFileName) },
    }
  }
  const { title = '', text = '', url = '', cut } = shared ?? {}
  const source = sourceOf(url)
  return {
    ...start,
    intro: `From the share sheet of this phone. ${nothing}`,
    isPage: source !== '',
    name: title,
    url: source,
    cut: cut ? 'This was more text than fits. This is the first part of it.' : null,
    // An address that is none of the web is a text like any other.
    edits: { ...edits, text: source === '' ? [text, url].filter(Boolean).join('\n\n') : text, name: title === '' ? nameFrom(text) : clipName(title, today(), sanitizeFileName) },
  }
}

const NAMES = { new: 'New note', add: 'Add to a note' } as const

function Save({ now, onClose }: { now: Shown; onClose(): void }): JSX.Element | null {
  const { address } = now
  const start = useMemo(() => startOf(address, now.shared), [address, now.shared])
  const [edits, setEdits] = useState<Edits>(now.item.edits ?? start.edits)
  const [saving, setSaving] = useState(false)
  const [asks, setAsks] = useState<'which' | 'throw' | null>(null)
  const [copied, setCopied] = useState(false)
  /** Said once, about something that was pasted. */
  const [pasted, setPasted] = useState<string | null>(null)
  const { awake, wasAwake } = useAwake()
  const picker = usePicker(now.item.id)
  useRoomLeft()
  const ids = useId()
  const area = useRef<HTMLTextAreaElement>(null)

  const adapter = useAppStore((state) => state.adapter)
  const notes = useAppStore((state) => state.notes)
  const vaultName = useAppStore((state) => state.vaultName)
  const newNoteFolder = useAppStore((state) => state.settings.newNoteFolder)
  const listsOf = useAppStore((state) => state.listsOf)
  const isMore = useSyncExternalStore(onAsked, asked).some(({ id, raw, away }) => id !== now.item.id && !away && raw !== SHARED)

  /* What is typed is kept for a reload, a moment after the last key and when the page goes. */
  const latest = useRef(edits)
  latest.current = edits
  const isKept = useRef(true)
  const keep = useRef(() => {
    if (!isKept.current && shown()?.id === now.id) note(now.item.id, { edits: latest.current })
    isKept.current = true
  }).current
  useEffect(() => {
    if (isKept.current) return
    const timer = setTimeout(keep, KEEP_MS)
    return () => clearTimeout(timer)
  }, [edits, keep])
  useEffect(() => {
    window.addEventListener('pagehide', keep)
    return () => {
      window.removeEventListener('pagehide', keep)
      keep()
    }
  }, [keep])
  const edit = (more: Partial<Edits>): void => {
    isKept.current = false
    setCopied(false)
    setEdits((before) => ({ ...before, ...more }))
  }

  /* Where it goes. What the address asks for stands until something else is chosen. */
  const folders = useMemo(() => foldersToMakeIn(), [adapter, notes])
  const fallback = (start.isPage ? loadVaultList('clips', listsOf)[0] : undefined) ?? newNoteFolder
  const wished =
    edits.folder ?? (address.action === 'new' && address.folder ? address.folder.split('/').filter(Boolean).map(sanitizeFileName).join('/') : fallback)
  const isRefused = !mayMakeIn(adapter, wished)
  const folder = !isRefused ? wished : ([newNoteFolder, ...folders].find((one) => mayMakeIn(adapter, one)) ?? wished)
  const asksFor = address.action === 'add' && address.to !== 'daily' ? address.to.path : null
  // The note it named when it was first looked at. Were that one deleted or renamed
  // meanwhile, the name could lead to another note of the same name elsewhere.
  const vaultEpoch = useAppStore((state) => state.vaultEpoch)
  const named = useRef<{ in: number; path: NotePath } | null>(null)
  const chosen = useMemo(() => {
    if (edits.path !== undefined) return edits.path
    if (asksFor === null) return null
    const path = named.current?.in === vaultEpoch ? named.current.path : noteNamed(asksFor)
    if (path !== null) named.current = { in: vaultEpoch, path }
    return path
  }, [edits.path, asksFor, notes, vaultEpoch])
  const target = chosen !== null && notes.has(chosen) ? chosen : null

  const isNew = edits.how === 'new'
  const isReadOnly = adapter !== null && (adapter.kind === 'demo' || !adapter.writable)
  const isEmpty = edits.text.trim() === ''
  const path = joinPath(folder, `${sanitizeFileName(edits.name.trim() === '' ? (start.isPage ? `Clip ${today()}` : nameFrom(edits.text)) : edits.name).replace(/^[\s.]+/, '') || 'Untitled'}.md`)
  const why = isReadOnly
    ? `${adapter.kind === 'demo' ? 'Open your own vault first.' : 'This vault is read-only. Open another one first.'} The text stays here until you close this window.`
    : isNew
      ? whyNotMake(adapter, path)
      : edits.today
        ? whyNotMake(adapter, dailyPath())
        : target !== null
          ? whyNot(adapter, target)
          : chosen !== null
            ? `"${short(plainName(chosen))}" is no longer in this vault. Choose another note.`
            : asksFor !== null
              ? `There is no "${short(plainName(asksFor))}" in this vault. Choose another note.`
              : null
  const isOff =
    why !== null || saving || adapter === null || (!isNew && !edits.today && target === null) || (isEmpty && (!isNew || (edits.name.trim() === '' && start.url === '')))

  const text = (): string => {
    const markdown = edits.text.trim() === '' ? '' : edits.text.replace(/\s+$/, '')
    if (!start.isPage) return isNew ? edits.text : markdown
    const source = start.url || sourceOf(edits.url)
    return isNew ? clipNote({ markdown }, source, today()) : clipAddition({ title: start.name, markdown }, source)
  }

  const end = (): void => {
    if (shown()?.id !== now.id) return
    onClose()
    leave(true)
  }
  const save = async (): Promise<void> => {
    if (!awake || isOff) return
    setSaving(true)
    const again = edits.tried ?? false
    edit({ tried: true })
    // Before it is sent: whoever reloads while the server is silent must not add it twice.
    note(now.item.id, { edits: { ...edits, tried: true } })
    const isSaved = await (isNew ? saveNew(path, text()) : saveAdded(edits.today ? 'today' : target!, text(), again)).catch(() => {
      store().pushToast('That could not be saved. The text is still here.', 'error')
      return false
    })
    setSaving(false)
    if (isSaved) end()
  }
  const close = (): void => {
    if (!wasAwake || saving) return
    if (edits.text !== start.edits.text && !canSwap && !isEmpty) setAsks('throw')
    else end()
  }
  const copy = async (): Promise<void> => {
    if (await copyText(edits.text)) return setCopied(true)
    area.current?.focus()
    area.current?.select()
    store().pushToast('The browser does not allow this. The text is selected: copy it yourself.')
  }

  const pictures = useMemo(() => {
    if (start.html === '') return null
    const as = (how: 'links' | 'shown') => clipOf(start.html, { title: start.name, url: start.url, pictures: how })
    const links = as('links')
    return links.pictures === 0 ? null : { count: links.pictures, links: links.markdown, shown: as('shown').markdown }
  }, [start])
  /** Only a text nobody has changed can be made anew. */
  const canSwap = pictures !== null && edits.text === (edits.pictures ? pictures.shown : pictures.links)

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    if (!start.isPage || saving) return
    // Pasted without its looks, there is no HTML to be had. It is a page's text all the same.
    const html = event.clipboardData.getData('text/html')
    const clip = html === '' ? null : clipOf(html, { title: '', url: start.url || sourceOf(edits.url), pictures: 'links' })
    const words = clip?.markdown || plain(event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n'))
    if (words.trim() === '') return
    event.preventDefault()
    setPasted(clip?.cut ? 'That was more text than fits. This is the first part of it.' : null)
    const field = event.currentTarget
    // As if it was typed, so that it can be undone. That takes long for a long text.
    if (words.length < 20_000 && document.execCommand?.('insertText', false, words)) return
    field.setRangeText(words, field.selectionStart, field.selectionEnd, 'end')
    edit({ text: field.value })
  }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing) return
    event.preventDefault()
    if (!event.repeat) void save()
  }

  if (picker.isOpen || adapter === null) return null
  const words = edits.text.match(/\S+/g)?.length ?? 0
  const notices = [
    why,
    isNew && isRefused && why === null ? whyNotMake(adapter, joinPath(wished, '\u2026.md')) : null,
    start.cut,
    pasted,
    isMore ? 'Another link is waiting.' : null,
    now.more ? (now.more === 1 ? 'Another shared text is waiting.' : `${now.more} more shared texts are waiting.`) : null,
    saving ? 'Saving…' : null,
    copied ? 'Copied.' : null,
  ].filter((one) => one !== null)

  return (
    <>
      <div data-own-keys onKeyDown={onKeyDown}>
        <Modal
          open
          title={start.title}
          describedBy={`${ids}intro`}
          width={600}
          onClose={close}
          footer={
            <>
              {isReadOnly && <button type="button" className="btn outside-left" onClick={picker.open}>Open vault…</button>}
              <Press dead={!wasAwake} off={isEmpty} onPress={() => void copy()}>Copy text</Press>
              <Press dead={!wasAwake || saving} onPress={close}>Cancel</Press>
              <Press dead={!awake} off={isOff} className="btn-primary" onPress={() => void save()}>Save</Press>
            </>
          }
        >
          <div className="outside-save">
            <p className="outside-intro" id={`${ids}intro`}>{start.intro}</p>
            <div className="outside-how" role="radiogroup" aria-label="Where to save it">
              {(['new', 'add'] as const).map((how) => (
                <label key={how}>
                  <input type="radio" name={`${ids}how`} checked={edits.how === how} disabled={saving} onChange={() => edit({ how })} />
                  {NAMES[how]}
                </label>
              ))}
            </div>
            <div className="outside-fields">
              {isNew ? (
                <>
                  <label htmlFor={`${ids}name`}>Name</label>
                  <input
                    id={`${ids}name`}
                    className="input"
                    value={edits.name}
                    maxLength={200}
                    placeholder={start.isPage ? `Clip ${today()}` : 'Untitled'}
                    autoComplete="off"
                    spellCheck={false}
                    readOnly={saving}
                    onChange={(event) => edit({ name: event.target.value })}
                  />
                  <label htmlFor={`${ids}folder`}>Folder</label>
                  <select id={`${ids}folder`} className="select" value={folder} disabled={saving} onChange={(event) => edit({ folder: event.target.value })}>
                    {!folders.includes(folder) && <option value={folder}>{folder} (new)</option>}
                    {folders.map((one) => <option key={one} value={one}>{one === '' ? 'Vault root' : one}</option>)}
                  </select>
                </>
              ) : (
                <>
                  <span id={`${ids}note`}>Note</span>
                  <div className="outside-note">
                    <button
                      type="button"
                      id={`${ids}which`}
                      className="btn outside-which"
                      aria-labelledby={`${ids}note ${ids}which`}
                      disabled={saving}
                      onClick={() => setAsks('which')}
                    >
                      <span>{edits.today || target === null ? 'Choose a note…' : plainName(target)}</span>
                      {!edits.today && target !== null && dirname(target) !== '' && <small>{dirname(target)}</small>}
                    </button>
                    <button type="button" className="btn" aria-pressed={edits.today} disabled={saving} onClick={() => edit({ today: !edits.today })}>
                      Today's note
                    </button>
                  </div>
                </>
              )}
              {start.isOwn && (
                <>
                  <label htmlFor={`${ids}url`}>Address of the page</label>
                  <input
                    id={`${ids}url`}
                    className="input"
                    type="url"
                    inputMode="url"
                    value={edits.url}
                    maxLength={2000}
                    placeholder="https://"
                    autoComplete="off"
                    readOnly={saving}
                    onChange={(event) => edit({ url: event.target.value })}
                  />
                </>
              )}
              <span>Vault</span>
              <span className="outside-vault">{vaultName}</span>
            </div>
            <div className="outside-notices" role="status">
              {notices.map((one) => <p key={one}>{one}</p>)}
            </div>
            <label className="outside-label" htmlFor={`${ids}text`}>Text</label>
            <textarea
              id={`${ids}text`}
              ref={area}
              className="input outside-text"
              value={edits.text}
              readOnly={saving}
              // Nobody else opened this one, so its field may have the focus.
              autoFocus={start.isOwn}
              aria-describedby={`${ids}words`}
              onPaste={onPaste}
              onChange={(event) => edit({ text: event.target.value })}
            />
            <div className="outside-words" id={`${ids}words`}>{words === 1 ? '1 word' : `${words.toLocaleString('en')} words`}</div>
            {pictures && (
              <label className="outside-pictures">
                <input
                  type="checkbox"
                  checked={edits.pictures}
                  disabled={!canSwap || saving}
                  onChange={(event) => edit({ pictures: event.target.checked, text: event.target.checked ? pictures.shown : pictures.links })}
                />
                <span>
                  {pictures.count === 1 ? 'Show the picture of the page' : `Show the ${pictures.count} pictures of the page`}
                  <small>
                    {canSwap
                      ? `SpaceLink would then ask that website for ${pictures.count === 1 ? 'it' : 'them'} each time you read the note.`
                      : 'You have changed the text, so this can no longer be switched.'}
                  </small>
                </span>
              </label>
            )}
          </div>
        </Modal>
      </div>
      {asks === 'throw' && (
        <Question title="Throw this text away?" text="What you have changed in it is lost." yes="Throw away" no="Keep" isOwn onYes={end} onNo={() => setAsks(null)} />
      )}
      {asks === 'which' && (
        <div className="outside-over" data-own-keys>
          <Chooser
            title="Add to a note"
            placeholder="Find a note"
            notes={new Map([...notes].filter(([one]) => !isDenied(adapter, one)))}
            empty="There is no note you can add to."
            actions={[
              {
                label: 'Choose',
                keys: 'Enter',
                run: (choice: NotePath) => {
                  edit({ path: choice, today: false })
                  setAsks(null)
                },
              },
            ]}
            onClose={() => setAsks(null)}
          />
        </div>
      )}
    </>
  )
}

export function SaveDialog({ onClose }: OverlayProps): JSX.Element | null {
  const now = shown()
  useEffect(() => (now === null ? undefined : hold(now)), [now])
  const isAlone = useAlone()
  // Somebody else has signed in: it waits until the one it was shown to is back.
  const adapter = useAppStore((state) => state.adapter)
  const item = asked().find(({ id }) => id === now?.item.id)
  const isAway = item !== undefined && adapter !== null && isAnothers(item, whoIsHere())
  useEffect(() => {
    if (!isAway) return
    onClose()
    leave(false)
  }, [isAway])
  if (now === null || !isAlone || isAway) return null
  if (now.ask === 'daily') return <NoDaily key={now.id} onClose={onClose} />
  const wanted = 'vault' in now.address ? now.address.vault : undefined
  if (now.ask === 'vault') return <OtherVault key={now.id} now={now} wanted={wanted ?? ''} onClose={onClose} />
  return <Save key={now.id} now={now} onClose={onClose} />
}

export default SaveDialog
