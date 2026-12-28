/**
 * SpaceLink — doing what an address from outside asks for.
 *
 * Anybody can put such an address in a page or a mail. So one that opens or
 * searches is followed at once, and one that would write anything is shown in a
 * dialog first; a page has no other way in than these two.
 */
import { SAID, readAddress } from '../../core/appAddress'
import type { AppAddress } from '../../core/appAddress'
import { resolveLinkTarget } from '../../core/graph/index'
import { withoutHidden } from '../../core/clip/safeText'
import { slugifyHeading } from '../../core/markdown/parse'
import { mayMakeIn } from '../../core/vault/access'
import { fingerprint } from '../../core/vault/fingerprint'
import { accountKey, connectionOf, serverSays } from '../../core/vault/remoteVault'
import { dirname, formatDate, indexNow, joinPath, plainName, resolveFileTarget, useAppStore } from '../../state/store'
import type { NotePath } from '../../types'
import { searchFromLink } from '../appLinks'
import { askToSave, takeLookOff } from '../ask'
import { showBlock } from '../noteLinks'
import { openAtLine } from '../openAtLine'
import { SHARED, add, asked, drop, note, sortOut } from './queue'
import type { Asked } from './queue'

const store = () => useAppStore.getState()
const say = (message: string): void => store().pushToast(message)

/** A name somebody else has written, in a sentence of ours: not longer than a name is, and without the signs that turn text around. */
export function short(name: string): string {
  const plain = name.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
  return plain.length > 60 ? `${plain.slice(0, 59).replace(/[\ud800-\udbff]$/, '')}…` : plain
}

/* ---- who is here ---------------------------------------------------------- */

/**
 * Under which names the one who has opened this vault is known. None for a vault
 * on no server: it knows nobody, and everybody who uses this browser can open it.
 */
export function whoIsHere(): string[] {
  const { adapter } = store()
  const at = connectionOf(adapter)
  if (!at) return []
  if (at.email !== undefined) return [accountKey(at.email)]
  // Everybody with a key has the same vault at the same address. The server may not have said whose key it is.
  const { you } = serverSays(adapter)
  return [`${at.url} ${fingerprint(at.token)}`, ...(you ? [`${at.url} ${you.kind}:${you.id}`] : [])]
}

/* ---- the vault ------------------------------------------------------------ */

export function dailyPath(): NotePath {
  const { settings } = store()
  return joinPath(settings.dailyNoteFolder, `${formatDate(settings.dailyNoteFormat, new Date())}.md`)
}

/** The note `path` names, as a link in a note does. A name may have a `#` in it, which such a link has not. */
export function noteNamed(path: string): NotePath | null {
  const { notes } = store()
  const whole = [path, `${path}.md`].find((one) => notes.has(one))
  if (whole !== undefined) return whole
  const found = path.includes('#') ? null : resolveLinkTarget(path, '', indexNow())
  return found !== null && notes.has(found) ? found : null
}

/** The folders something can be made in, those above them too. */
export function foldersToMakeIn(): string[] {
  const { adapter, notes } = store()
  const folders = new Set<string>([''])
  for (const path of notes.keys()) {
    for (let folder = dirname(path); folder !== '' && !folders.has(folder); folder = dirname(folder)) folders.add(folder)
  }
  return [...folders].filter((folder) => mayMakeIn(adapter, folder)).sort((a, b) => a.localeCompare(b))
}

/* ---- what is followed at once --------------------------------------------- */

type Followed = Extract<AppAddress, { action: 'open' | 'search' | 'daily' }>

function open({ path, heading, block }: Extract<AppAddress, { action: 'open' }>): void {
  // Not `openLink`: that makes a note when there is none.
  const found = noteNamed(path)
  if (found === null) {
    const file = resolveFileTarget(path, '', store().attachments)
    if (file !== null) store().openFile(file)
    // The same for one that is hidden from this person: the app was never told of it.
    else say(`There is no "${short(plainName(path))}" in this vault.`)
    return
  }
  const { parsed, content } = store().notes.get(found)!
  const line = block
    ? content.split('\n').findIndex((one) => one.trimEnd().endsWith(`^${block}`)) + 1
    : heading
      ? (parsed.headings.find(({ slug }) => slug === slugifyHeading(heading))?.line ?? 0)
      : 0
  if (line > 0) openAtLine(found, line)
  else store().openPath(found)
  if (block && line > 0) showBlock(block)
}

function follow(address: Followed): void {
  if (address.action === 'open') open(address)
  else if (address.action === 'search') void searchFromLink(address.q)
  // It is there, so this opens it.
  else void store().openDailyNote()
}

async function isThereADaily(): Promise<boolean> {
  const path = dailyPath()
  const { adapter, notes } = store()
  return notes.has(path) || (await adapter?.exists(path).catch(() => false)) === true
}

/* ---- what a phone has shared ---------------------------------------------- */

export interface Shared {
  title: string
  text: string
  url: string
  /** It is not all of it. */
  cut?: boolean
}

/** `public/sw.js` writes them. */
const SHARED_CACHE = 'spacelink-shared'

interface Waits extends Shared {
  key: string
  at: number
}

/**
 * The texts that wait for the one who is here, the newest first. The worker does
 * not know who that is, so a text belongs to whoever opens a vault first after it
 * came: the app opens with it.
 */
async function waitingTexts(): Promise<Waits[]> {
  if (!globalThis.caches || !(await caches.has(SHARED_CACHE))) return []
  const cache = await caches.open(SHARED_CACHE)
  const here = whoIsHere()
  const found: Waits[] = []
  for (const { url: key } of await cache.keys()) {
    const kept = (await (await cache.match(key))?.json().catch(() => null)) as (Partial<Shared> & { whose?: string[] }) | null | undefined
    const part = (name: 'title' | 'text' | 'url'): string => {
      const value = kept?.[name]
      return typeof value === 'string' ? withoutHidden(value.replace(/\r\n?/g, '\n')).trim() : ''
    }
    const text: Waits = {
      key,
      at: Number(key.slice(key.lastIndexOf('/') + 1)),
      title: part('title').replace(/\s+/g, ' ').slice(0, 300),
      text: part('text'),
      url: part('url'),
      ...(kept?.cut === true && { cut: true }),
    }
    if (text.title + text.text + text.url === '') await cache.delete(key)
    else if (Array.isArray(kept?.whose)) {
      if (kept.whose.some((name) => here.includes(name))) found.push(text)
    } else {
      if (here.length > 0) await cache.put(key, new Response(JSON.stringify({ ...kept, whose: here })))
      found.push(text)
    }
  }
  return found.sort((a, b) => b.at - a.at)
}

/** The text a share is about, with the address in it found: Android writes it at the end of the text. */
async function readShared(item: Asked): Promise<{ key?: string; shared: Shared; more: number } | null> {
  const others = asked().filter((one) => one.id !== item.id).map((one) => one.shared)
  const waiting = (await waitingTexts()).filter(({ key }) => !others.includes(key))
  const found = waiting.find(({ key }) => item.shared === undefined || key === item.shared)
  if (found === undefined) {
    // It was answered in another window. What was changed in it here is not in there.
    return item.edits ? { shared: { title: '', text: '', url: '' }, more: waiting.length } : null
  }
  const { key, at: _, ...shared } = found
  const at = shared.url === '' ? /(?:^|\s)(https?:\/\/\S+)$/i.exec(shared.text) : null
  if (at) Object.assign(shared, { url: at[1]!, text: shared.text.slice(0, at.index).trim() })
  return { key, shared, more: waiting.length - 1 }
}

/** What the worker did not keep. Whoever shared it still has it. */
const NOT_KEPT = {
  empty: 'There was nothing to save.',
  full: 'Too many shared texts are waiting, so this one was not kept. Answer them, then share it once more.',
  failed: 'What you shared could not be kept. Share it once more.',
} as const

/** At the start: what was shared and never answered, and a share that no worker took. */
export async function lookForShared(): Promise<void> {
  const { origin, pathname, search } = window.location
  if (/\/share$/.test(pathname)) {
    window.history.replaceState(window.history.state, '', new URL(`.${search}`, origin + pathname).href)
    say('What you shared did not arrive. Share it once more.')
  }
  // Looked at now, also while one is being answered: they are for the one who is here now.
  await waitingTexts().catch(() => [])
  await next()
}

/* ---- one after the other -------------------------------------------------- */

export interface Shown {
  /** Each one that is shown has its own. */
  id: number
  item: Asked
  address: AppAddress
  /** `vault`: it is meant for another one. `daily`: today has no note yet. */
  ask: 'save' | 'vault' | 'daily'
  shared?: Shared
  /** So many more texts that a phone has shared wait. */
  more?: number
}

let showing: Shown | null = null
/** The one whose dialog is there: `showing` without it was asked for while nobody could draw it. */
let held: Shown | null = null
let isBusy = false
let count = 0

/** What the dialog is about. */
export const shown = (): Shown | null => showing

/** Called while the dialog is there. One that goes without an answer, with the whole app perhaps, can be asked for anew. */
export function hold(now: Shown): () => void {
  showing = held = now
  return () => {
    if (held === now) held = null
    if (showing === now) showing = null
  }
}

/** The app is drawn, or drawn anew after it broke. */
export function start(): Promise<void> {
  showing = held
  return next()
}

/** Follow it, ask about it, or say why not. Only then it leaves the list. */
async function take(item: Asked): Promise<void> {
  const { vaultEpoch, vaultName } = store()
  const address = readAddress(item.raw)
  const done = (then?: () => void): void => {
    drop(item.id)
    then?.()
  }
  if (address === null) return done(() => say(SAID.unreadable))
  if (address === 'unknown') return done(() => say(SAID.unknown))
  if (address.action === 'safe') return done(takeLookOff)

  let found: Awaited<ReturnType<typeof readShared>> = null
  if (address.action === 'shared') {
    found = await readShared(item)
    if (found === null) return done(() => say(NOT_KEPT.empty))
    if (found.key !== undefined) note(item.id, { shared: found.key })
  }

  const isElsewhere = 'vault' in address && address.vault !== undefined && address.vault !== vaultName && !item.agreed
  const isFollowed = address.action === 'open' || address.action === 'search' || address.action === 'daily'
  const isMissing = !isElsewhere && address.action === 'daily' && !(await isThereADaily())
  if (isFollowed && !isElsewhere && !isMissing) {
    // Another vault was opened while that was asked: it is looked at anew.
    if (store().vaultEpoch === vaultEpoch) done(() => follow(address))
    return
  }
  // Fetched before it is asked for: what cannot be loaded now is kept for later.
  await import('./SaveDialog')
  showing = {
    id: (count += 1),
    item: asked().find(({ id }) => id === item.id) ?? item,
    address,
    ask: isElsewhere ? 'vault' : isMissing ? 'daily' : 'save',
    ...(found && { shared: found.shared, more: found.more }),
  }
  askToSave({ raw: item.raw })
}

/** The first one that is for whoever is here. After the last, what a phone has shared and nobody has answered. */
async function first(): Promise<Asked | undefined> {
  const mine = (): Asked | undefined => asked().find(({ away }) => !away)
  if (!mine() && (await waitingTexts().catch(() => [])).length > 0 && !mine()) add(SHARED)
  return mine()
}

/** Whose they are. And what the worker did not keep is said at once, while whoever shared it knows what it was. */
function settle(): void {
  sortOut(whoIsHere())
  for (const { id, raw, away } of asked()) {
    const address = away || !raw.startsWith(SHARED) ? null : readAddress(raw)
    if (address === null || address === 'unknown' || address.action !== 'shared' || !address.not) continue
    drop(id)
    say(NOT_KEPT[address.not])
  }
}

/** Look at the first one, unless one is being looked at. */
export async function next(): Promise<void> {
  // Also while one is being looked at: another vault may be open by now.
  if (store().adapter) settle()
  if (isBusy) return
  isBusy = true
  try {
    while (!showing && store().adapter) {
      settle()
      const item = await first()
      if (!item || showing || !store().adapter) break
      await take(item)
    }
  } catch {
    store().pushToast('That could not be loaded. It is asked once more when you reload the page.', 'error')
  } finally {
    isBusy = false
  }
}

/** The dialog goes. `isDone`: with what it was about, and not to look at that again. */
export function leave(isDone: boolean): void {
  const item = showing?.item
  showing = null
  if (!isDone || !item) return void next()
  // Gone before the next one is looked for, or it would be the same again.
  const { shared } = item
  const isGone = shared === undefined ? null : caches.open(SHARED_CACHE).then((cache) => cache.delete(shared)).catch(() => {})
  drop(item.id)
  void Promise.resolve(isGone).then(next)
}

/* ---- saving --------------------------------------------------------------- */

const endsWith = (note: string, text: string): boolean => note.trimEnd().endsWith(text.trimEnd())

/** `text` at the end of a note, one empty line apart and as it is. `again`: not when it is there from the last time. */
export function addText(text: string, again: boolean): (note: string) => string | null {
  return (into) => {
    if (again && endsWith(into, text)) return null
    const before = into.trimEnd()
    return `${before === '' ? '' : `${before}\n\n`}${text.trimEnd()}\n`
  }
}

/** Make the note and open it. False when it was not made, which has been said: the text is then still in the dialog. */
export async function saveNew(path: NotePath, text: string): Promise<boolean> {
  const { vaultEpoch } = store()
  // As it is, and not through a template: a page could have `{{…}}` filled in.
  const made = await store().createNote(path, text, { typed: false })
  if (made === null) return false
  if (store().vaultEpoch !== vaultEpoch) return true
  store().openPath(made)
  const name = plainName(made)
  if (!store().dirty.has(made)) store().pushToast(`Saved "${name}".`, 'success')
  else say(`Made "${name}". It is not ${store().adapter?.kind === 'remote' ? 'on the server' : 'saved'} yet.`)
  return true
}

/** Add to a note, or to today's, and open it. */
export async function saveAdded(to: NotePath | 'today', text: string, again: boolean): Promise<boolean> {
  const { vaultEpoch } = store()
  let path = to
  if (to === 'today') {
    // It makes the note when there is none, with the template for it.
    await store().openDailyNote()
    path = dailyPath()
    if (store().vaultEpoch !== vaultEpoch || !store().notes.has(path)) return false
  }
  const before = store().notes.get(path)?.content
  const answer = await store().changeNote(path, addText(text, again))
  if (store().vaultEpoch !== vaultEpoch) return answer === 'saved'
  const name = plainName(path)
  if (answer === 'saved' || answer === 'unchanged') store().pushToast(`Added to "${name}".`, 'success')
  // It may be in the note all the same, and only wait to be sent: a second press would add it twice.
  else if (store().notes.get(path)?.content !== before && endsWith(store().notes.get(path)?.content ?? '', text)) say(`Added to "${name}". It is not saved yet.`)
  else {
    if (answer === 'missing') store().pushToast(`"${name}" is no longer there.`, 'error')
    return false
  }
  store().openPath(path)
  return true
}
