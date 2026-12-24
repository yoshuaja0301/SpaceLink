/**
 * SpaceLink — the bridge between the store and the markdown renderer.
 *
 * `renderMarkdown` is a pure, *synchronous* function: it asks the
 * `RenderContext` for a link target, an embedded note's text or an asset URL
 * and expects an answer immediately. The store can answer the first two from
 * memory, but an attachment lives behind the async `VaultAdapter`, so this
 * module keeps a small module-level cache of object URLs:
 *
 *   - a hit returns the URL synchronously,
 *   - a miss returns `null`, kicks off the read and, when it lands, notifies
 *     every mounted hook so the component re-renders and asks again.
 *
 * The cache is module-level on purpose — it is keyed by vault *and* path, so
 * two panes showing the same image share one object URL, switching tabs does
 * not re-read the file, and `img/logo.png` in one vault is never served for
 * `img/logo.png` in the next one. It is bounded; the URL of an evicted entry —
 * or of a vault that is no longer open — is revoked so the blob can be
 * collected.
 */
import { useEffect, useMemo, useReducer, useRef } from 'react'

import type { Note, NotePath, VaultAdapter, VaultFile, VaultIndex } from '../types'
import type { RenderContext } from '../core/markdown/render'
import { onMathReady } from '../core/markdown/render'
import { resolveLinkTarget } from '../core/graph/index'
import { extensionOf, mimeTypeOf } from '../core/vault/paths'
import { useAppStore } from '../state/store'
import { keyOf, nameOfKey } from './fileKeys'

/* ------------------------------------------------------------------ *
 * Path helpers
 * ------------------------------------------------------------------ */

/** Anything with an explicit scheme (`https:`, `data:`, `blob:`) or `//host`. */
const HAS_SCHEME = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i

/** Collapse `.`/`..` segments and duplicate slashes into a clean POSIX path. */
function normalizePath(path: string): string {
  const parts: string[] = []
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      parts.pop()
      continue
    }
    parts.push(segment)
  }
  return parts.join('/')
}

function dirOf(path: string): string {
  const i = path.lastIndexOf('/')
  return i === -1 ? '' : path.slice(0, i)
}

function fileOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

/* ------------------------------------------------------------------ *
 * Attachment lookup
 * ------------------------------------------------------------------ */

interface AttachmentIndex {
  /** lowercased full path -> real path. */
  byPath: Map<string, NotePath>
  /** lowercased file name (extension included) -> real paths. */
  byName: Map<string, NotePath[]>
}

export function buildAttachmentIndex(files: VaultFile[]): AttachmentIndex {
  const byPath = new Map<string, NotePath>()
  const byName = new Map<string, NotePath[]>()
  for (const file of files) {
    const path = normalizePath(file.path)
    byPath.set(path.toLowerCase(), file.path)
    const name = fileOf(path).toLowerCase()
    const bucket = byName.get(name)
    if (bucket) bucket.push(file.path)
    else byName.set(name, [file.path])
  }
  return { byPath, byName }
}

/**
 * Obsidian-style attachment resolution: exact vault path, then the path read
 * relative to the linking note, then a plain file-name match anywhere in the
 * vault (nearest folder wins, ties broken on the shortest path).
 */
export function resolveAttachment(
  target: string,
  fromPath: NotePath,
  attachments: AttachmentIndex,
): NotePath | null {
  const clean = normalizePath(target.trim().replace(/\\/g, '/'))
  if (!clean) return null

  const exact = attachments.byPath.get(clean.toLowerCase())
  if (exact) return exact

  const relative = attachments.byPath.get(normalizePath(`${dirOf(fromPath)}/${clean}`).toLowerCase())
  if (relative) return relative

  const candidates = attachments.byName.get(fileOf(clean).toLowerCase())
  if (!candidates || candidates.length === 0) return null
  if (candidates.length === 1) return candidates[0]!

  const suffix = `/${clean.toLowerCase()}`
  const home = dirOf(fromPath).toLowerCase()
  const ranked = [...candidates].sort((a, b) => {
    // A candidate whose tail matches what was written beats a bare name match.
    const tail = Number(b.toLowerCase().endsWith(suffix)) - Number(a.toLowerCase().endsWith(suffix))
    if (tail !== 0) return tail
    const near = Number(dirOf(b).toLowerCase() === home) - Number(dirOf(a).toLowerCase() === home)
    if (near !== 0) return near
    return a.length - b.length || a.localeCompare(b)
  })
  return ranked[0]!
}

/* ------------------------------------------------------------------ *
 * Asset cache
 * ------------------------------------------------------------------ */

/** Plenty for any realistic note, small enough to bound blob memory. */
export const MAX_CACHED_ASSETS = 256

/** `<vault id>\0<path>` -> `blob:`/`data:` URL. Insertion ordered, so the first key is the oldest. */
const assetCache = new Map<string, string>()
/** Reads in progress, so a re-render does not queue the same file twice. */
const inFlight = new Set<string>()
/**
 * Files the adapter could not hand us. Not retried on every render —
 * `resolveAsset` runs on each one — but once the attachment listing changes:
 * a file added or changed on another device, or the vault reloaded. A read
 * that failed once on a flaky link otherwise left a broken image until the
 * page itself was reloaded.
 */
const unavailable = new Set<string>()
/** The listing `unavailable` was last cleared for. */
let unavailableSince: VaultFile[] | null = null

/** Forget which reads failed, once per new attachment listing. */
function noticeListing(attachments: VaultFile[]): void {
  if (attachments === unavailableSince) return
  unavailableSince = attachments
  unavailable.clear()
}
/** Mounted hooks waiting to be told that the cache changed. */
const listeners = new Set<() => void>()

/**
 * One id per adapter *instance*, so a different vault — and reopening the same
 * folder, which `reloadVault` does — gets its own keyspace instead of inheriting
 * whatever the previous vault cached under the same path.
 */
const vaultIds = new WeakMap<VaultAdapter, number>()
let nextVaultId = 0
/** Key prefix of the vault currently on screen. `\0` alone means "no vault". */
let activePrefix = '\u0000'

function vaultPrefix(adapter: VaultAdapter | null): string {
  if (!adapter) return '\u0000'
  let id = vaultIds.get(adapter)
  if (id === undefined) {
    nextVaultId += 1
    id = nextVaultId
    vaultIds.set(adapter, id)
  }
  return `${id}\u0000`
}

/**
 * Point the cache at `adapter` and throw away what the vault before it left
 * behind, revoking its object URLs. Idempotent, so every mounted hook can call
 * it while its context is being rebuilt.
 */
function activateVault(adapter: VaultAdapter | null): string {
  const prefix = vaultPrefix(adapter)
  if (prefix === activePrefix) return prefix
  activePrefix = prefix
  for (const [key, url] of [...assetCache]) {
    if (key.startsWith(prefix)) continue
    assetCache.delete(key)
    revokeAsset(url)
  }
  for (const key of [...unavailable]) {
    if (!key.startsWith(prefix)) unavailable.delete(key)
  }
  return prefix
}

function canCreateObjectURL(): boolean {
  return typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
}

function revokeAsset(url: string): void {
  // Only object URLs hold a reference; `data:` URLs are plain strings.
  if (!url.startsWith('blob:')) return
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url)
  }
}

/**
 * The asset keys each mounted hook resolved in its latest render. Eviction
 * never takes one of these: the note is on screen and its `<img>` is pointing
 * at the URL, and revoking it would leave a broken picture in view. What is
 * over the bound and pinned stays until the note that pins it goes.
 */
const pinned = new Map<symbol, ReadonlySet<string>>()

function isPinned(key: string): boolean {
  for (const keys of pinned.values()) if (keys.has(key)) return true
  return false
}

function cacheAsset(key: string, url: string): void {
  const previous = assetCache.get(key)
  if (previous && previous !== url) revokeAsset(previous)
  assetCache.set(key, url)
  let over = assetCache.size - MAX_CACHED_ASSETS
  // Oldest first: a Map iterates in insertion order, and a hit re-inserts.
  for (const [candidate, cached] of [...assetCache]) {
    if (over <= 0) break
    if (candidate === key || isPinned(candidate)) continue
    assetCache.delete(candidate)
    revokeAsset(cached)
    over -= 1
  }
}

/**
 * Turn the bytes of a picture into something usable in `<img src>`.
 *
 * The type is the one its name says, and never the one it came with: a page of
 * HTML called `cat.png` would run at the address of the app once somebody chose
 * "Open image in new tab". An SVG may hold a script by right. In an `<img>` it
 * is never run, but in a tab of its own it would be, with the saved sign-in in
 * reach; so an SVG is given as a data URL, which has no part in the app wherever
 * it is opened. So is every picture where there are no object URLs, as in jsdom
 * and older embedded webviews.
 */
export async function pictureUrl(blob: Blob, path: NotePath): Promise<string> {
  const picture = new Blob([blob], { type: mimeTypeOf(path) })
  if (extensionOf(path) !== 'svg' && canCreateObjectURL()) return URL.createObjectURL(picture)
  if (typeof FileReader !== 'function') throw new Error('no way to address a blob here')
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error ?? new Error('could not read attachment'))
    reader.readAsDataURL(picture)
  })
}

function notifyAssetListeners(): void {
  // Copy first: a listener may unsubscribe while we iterate.
  for (const listener of [...listeners]) listener()
}

/** Fire-and-forget read. Safe to call during render — nothing happens synchronously. */
function loadAsset(adapter: VaultAdapter, key: string, path: NotePath): void {
  if (assetCache.has(key) || inFlight.has(key) || unavailable.has(key)) return
  inFlight.add(key)
  void (async () => {
    try {
      const blob = await adapter.readBinary(path)
      const url = await pictureUrl(blob, path)
      // The vault can be swapped while the read is in flight; that URL now
      // belongs to a vault nobody is looking at, so it is revoked, not kept.
      if (key.startsWith(activePrefix)) cacheAsset(key, url)
      else revokeAsset(url)
    } catch {
      unavailable.add(key)
    } finally {
      inFlight.delete(key)
      notifyAssetListeners()
    }
  })()
}

/* ------------------------------------------------------------------ *
 * Hook
 * ------------------------------------------------------------------ */

/** Deepest `![[Note]]` nesting the renderer follows. Mirrors `MAX_EMBED_DEPTH` in render.ts. */
const MAX_EMBED_DEPTH = 3

/**
 * The text of every note this one transcludes, transitively. `getEmbedContent`
 * is the only thing the context reads out of the notes map, so *this* — not the
 * map's identity, which `setNoteContent` replaces on every keystroke anywhere
 * in the vault — is what the context has to be memoised on. Typing in an
 * unrelated note leaves it byte for byte the same, and the previews of notes
 * that did not change are not re-rendered.
 */
function embedSignature(
  currentPath: NotePath,
  notes: Map<NotePath, Note>,
  index: VaultIndex,
): string {
  const parts: string[] = []
  const seen = new Set<NotePath>([currentPath])
  let frontier: NotePath[] = [currentPath]
  for (let depth = 0; depth < MAX_EMBED_DEPTH && frontier.length > 0; depth += 1) {
    const next: NotePath[] = []
    for (const from of frontier) {
      const source = notes.get(from)
      if (!source) continue
      for (const link of source.parsed.links) {
        // An `![[image.png]]` embed resolves to no note, so it drops out here.
        if (!link.embed || !link.target) continue
        const target = resolveLinkTarget(link.target, from, index)
        if (!target || seen.has(target)) continue
        seen.add(target)
        const embedded = notes.get(target)
        if (!embedded) continue
        parts.push(target, embedded.content)
        next.push(target)
      }
    }
    frontier = next
  }
  return parts.join('\u0000')
}

/**
 * The `RenderContext` for a note, memoised on everything the renderer can
 * observe: the note being rendered, the link index, the text of the notes it
 * transcludes, the attachment list and the asset cache generation. A new object
 * identity is exactly the signal a consumer needs to re-render.
 */
export function useRenderContext(currentPath: NotePath): RenderContext {
  const index = useAppStore((state) => state.index)
  const attachments = useAppStore((state) => state.attachments)
  const adapter = useAppStore((state) => state.adapter)
  const embeds = useAppStore((state) => embedSignature(currentPath, state.notes, state.index))

  // Bumped when a pending asset read finishes, which re-runs the memo below
  // and hands the consumer a fresh context that now resolves the asset.
  const [assetTick, bumpAssetTick] = useReducer((n: number) => n + 1, 0)

  /** What the latest render asked for and was not there. */
  const waiting = useRef<Set<string>>(new Set())
  useEffect(() => {
    listeners.add(bumpAssetTick)
    // A view that is fetched first is drawn up to 300 ms before this runs, and a quick read has ended by then.
    if ([...waiting.current].some((key) => !inFlight.has(key))) bumpAssetTick()
    return () => {
      listeners.delete(bumpAssetTick)
    }
  }, [])

  // The same idea for mathematics: KaTeX is fetched the first time a note
  // actually contains a `$…$`, and its arrival has to reach the preview that
  // rendered the TeX as text a moment ago.
  useEffect(() => onMathReady(bumpAssetTick), [])

  const attachmentIndex = useMemo(() => buildAttachmentIndex(attachments), [attachments])
  /**
   * Each attachment's version as the listing knows it. Part of the cache key,
   * so a file changed under the same path — a screenshot edited on the host,
   * a new file taking a deleted one's name — is fetched again rather than the
   * old picture being shown for good.
   */
  const versions = useMemo(
    () => new Map(attachments.map((file) => [file.path, `${file.size}:${file.mtime}`])),
    [attachments],
  )

  // What this note's latest render asked for, published after every render so
  // eviction can leave it alone, and withdrawn when the note goes.
  /** The files its links lead to, by a key that stays when they get another name. */
  const led = useRef(new Map<string, string>())
  const pinId = useMemo(() => Symbol('render-context'), [])
  const used = useRef<Set<string>>(new Set())
  useEffect(() => {
    pinned.set(pinId, used.current)
  })
  useEffect(() => () => void pinned.delete(pinId), [pinId])

  return useMemo<RenderContext>(() => {
    // `assetTick` and `embeds` are never read here: they exist so that a
    // finished asset read, or an edit to a transcluded note, produces a brand
    // new context object, which is what makes the consumer re-render and ask
    // again.
    void assetTick
    void embeds
    const prefix = activateVault(adapter)
    noticeListing(attachments)
    const asked = new Set<string>()
    used.current = asked
    const missing = new Set<string>()
    waiting.current = missing
    return {
      currentPath,
      resolveLink: (target, fromPath) => resolveLinkTarget(target, fromPath, index),
      // Read live rather than closing over the map: `embeds` above already
      // decides when a transclusion has actually changed.
      getEmbedContent: (path) => useAppStore.getState().notes.get(path)?.content ?? null,
      resolveFile: (target, fromPath) => {
        // `C# notes.pdf` before the `C` that a heading would be in. A name
        // without an extension is a note's: a click on it makes one.
        for (const path of [target, target.split('#', 1)[0]!]) {
          const file = extensionOf(path) === '' ? null : resolveAttachment(path, fromPath, attachmentIndex)
          if (!file) continue
          led.current.set(target, keyOf(file))
          return file
        }
        // Renamed on another device, which tells the note a moment later. What
        // somebody types in it here goes on until then.
        const now = nameOfKey(led.current.get(target) ?? '')
        return versions.has(now) && document.activeElement?.closest('.live-embed-body') ? now : null
      },
      resolveAsset: (target, fromPath) => {
        const raw = target.trim()
        if (!raw) return null
        // Already a URL (remote image, inline data URI): hand it straight over.
        if (HAS_SCHEME.test(raw)) return raw

        const path = resolveAttachment(raw, fromPath, attachmentIndex)
        if (!path) return null

        const key = `${prefix}${path}\u0000${versions.get(path) ?? ''}`
        asked.add(key)
        const cached = assetCache.get(key)
        if (cached) {
          // Touched: back to the end of the line. Eviction takes from the
          // front, so what a note on screen keeps asking for is what stays,
          // and a note left behind is what goes — not the other way round,
          // which revoked the URL of an image still in view.
          assetCache.delete(key)
          assetCache.set(key, cached)
          return cached
        }
        missing.add(key)
        if (adapter) loadAsset(adapter, key, path)
        return null
      },
      depth: 0,
    }
  }, [currentPath, index, embeds, attachmentIndex, versions, attachments, adapter, assetTick])
}
