/** SpaceLink — the look somebody agreed to: the text itself, and which file it came from. */
import { useEffect, useMemo, useState } from 'react'

import { useAppStore } from '../../state/store'
import type { NotePath, VaultFile } from '../../types'
import { LOOK_STORED, lookKeys, sayStored, storedLook } from '../packs/look'

export interface AgreedLook {
  path: NotePath
  css: string
  /** The changed text of the file that was told of already, as `mark` writes it. */
  told?: string
}

/** Null for nothing, and for what cannot be read: it can be written by hand. */
export function readAgreed(raw: string | null): AgreedLook | null {
  try {
    const stored = JSON.parse(raw ?? 'null') as Partial<AgreedLook> | null
    if (typeof stored?.path !== 'string' || typeof stored.css !== 'string') return null
    return { path: stored.path, css: stored.css, ...(typeof stored.told === 'string' ? { told: stored.told } : {}) }
  } catch {
    return null
  }
}

/** Keep it for the open vault. False when this browser has no room for it: then nothing has changed. */
export function storeLook(raw: string, chosen = true): boolean {
  const before = storedLook()
  const put = (text: string | null): void => {
    for (const key of lookKeys()) {
      // Of two long texts the first may leave no room for the second.
      localStorage.removeItem(key)
      if (text !== null) localStorage.setItem(key, text)
    }
  }
  try {
    put(raw)
  } catch {
    try {
      put(before)
    } catch {
      // Storage is refused here: there was none.
    }
    return false
  }
  sayStored(chosen)
  return true
}

/** The look agreed to for the open vault, also when another window changes it. */
export function useAgreed(): AgreedLook | null {
  useAppStore((state) => state.listsOf)
  const [, look] = useState(0)
  useEffect(() => {
    const again = (): void => look((count) => count + 1)
    window.addEventListener(LOOK_STORED, again)
    window.addEventListener('storage', again)
    return () => {
      window.removeEventListener(LOOK_STORED, again)
      window.removeEventListener('storage', again)
    }
  }, [])
  const raw = storedLook()
  return useMemo(() => readAgreed(raw), [raw])
}

/** A short sign for a text. It only says whether somebody was told of this one before. */
export function mark(text: string): string {
  let sum = 0x811c9dc5
  for (let at = 0; at < text.length; at += 1) sum = Math.imul(sum ^ text.charCodeAt(at), 0x01000193)
  return `${text.length}-${(sum >>> 0).toString(36)}`
}

export const isCss = (file: VaultFile): boolean => file.extension === 'css'

/** What a file is called in a sentence. */
export const nameOf = (path: NotePath): string => path.slice(path.lastIndexOf('/') + 1)

/** The text the vault has at `path` now. Throws why it could not be read. */
export async function readCss(path: NotePath): Promise<string> {
  const { adapter } = useAppStore.getState()
  if (!adapter) throw new Error('No vault is open.')
  // As bytes: `read` is for notes, and the vault remembers what it gave of those.
  return (await adapter.readBinary(path)).text()
}

/**
 * The text of the file as it is now, read again whenever the vault says that it
 * changed. Null until it is known, and when it is not there or out of reach.
 */
export function useCssOf(path: NotePath | null): string | null {
  const file = useAppStore((state) => state.attachments.find((one) => one.path === path))
  const adapter = useAppStore((state) => state.adapter)
  const [read, setRead] = useState<{ of: NotePath; text: string } | null>(null)
  useEffect(() => {
    if (!file) return setRead(null)
    let over = false
    readCss(file.path).then(
      (text) => over || setRead({ of: file.path, text }),
      () => undefined,
    )
    return () => {
      over = true
    }
  }, [file, adapter])
  return read !== null && read.of === path ? read.text : null
}
