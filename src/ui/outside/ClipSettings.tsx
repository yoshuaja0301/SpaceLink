/** SpaceLink — the settings for saving pages from the web: the bookmark for a browser, and the folder they go to. */
import type { JSX } from 'react'
import { useId, useMemo, useState } from 'react'

import { appBookmarklet } from '../../core/clip/appBookmarklet'
import { bookmarkletFor } from '../../core/clip/bookmarklet'
import { mayMakeIn } from '../../core/vault/access'
import { loadVaultList, saveVaultList } from '../../core/vaultLists'
import { useAppStore } from '../../state/store'
import { copyText } from '../copyText'
import { Row } from '../settings/parts'
import { foldersToMakeIn } from './act'
import '../../styles/outside.css'

/** A phone's browser that can put an app into the share sheet says so with this; no other sign of it exists. */
const canInstall = (): boolean => 'onbeforeinstallprompt' in window
const isTouched = (): boolean => window.matchMedia?.('(pointer: coarse)').matches ?? false

export function ClipSettings(): JSX.Element {
  const adapter = useAppStore((state) => state.adapter)
  const notes = useAppStore((state) => state.notes)
  const listsOf = useAppStore((state) => state.listsOf)
  const pushToast = useAppStore((state) => state.pushToast)
  const askText = useAppStore((state) => state.askText)
  const [chosen, setChosen] = useState<{ of: typeof listsOf; folder: string } | null>(null)
  const id = useId()

  // The desktop app is at no address another browser could sign in to.
  const isApp = 'isTauri' in window
  const code = useMemo(() => (isApp ? appBookmarklet() : bookmarkletFor(window.location.origin + window.location.pathname)), [isApp])
  const folders = useMemo(() => foldersToMakeIn(), [adapter, notes])
  const kept = chosen?.of === listsOf ? chosen.folder : loadVaultList('clips', listsOf)[0]

  const copy = async (): Promise<void> => {
    if (await copyText(code)) pushToast('Copied. Make a bookmark and paste this as its address.', 'success')
    else await askText('Copy this for the bookmark', code, { confirmLabel: 'Done', inputLabel: 'Address of the bookmark' })
  }

  return (
    <>
      <Row
        label="Bookmark for your browser"
        group="Bookmark for your browser"
        description="Drag this to your bookmarks bar. On a page you want to keep, select what matters and click it. With nothing selected it takes the whole article."
      >
        <a
          className="btn outside-bookmark"
          // Not `href`: what is drawn here may not hold such an address, and this one is ours.
          ref={(link) => link?.setAttribute('href', code)}
          onClick={(event) => {
            event.preventDefault()
            pushToast('Drag this to your bookmarks bar.')
          }}
        >
          Save to SpaceLink
        </a>
      </Row>
      <Row label="No bookmarks bar?" group="No bookmarks bar?" description="Make a bookmark and paste this as its address.">
        <button type="button" className="btn outside-copy" onClick={() => void copy()}>Copy it instead</button>
      </Row>
      <p className="outside-settings-text">
        {isApp
          ? 'It opens SpaceLink on this computer with the text you have selected. '
          : 'The page you use it on can see the address of this server, nothing else. '}
        Some websites do not allow this. Then copy the text and use "Save from the web" in the command palette.
      </p>
      {isTouched() && (
        <p className="outside-settings-text">
          {canInstall()
            ? 'Install SpaceLink on this phone, and other apps have it in their share sheet.'
            : 'Your browser cannot offer SpaceLink in its share sheet. Copy the text and use "Save from the web".'}
        </p>
      )}
      <Row label="Folder for saved pages" description="Where a page goes when you do not choose another folder." htmlFor={id}>
        <select
          id={id}
          className="select"
          value={kept !== undefined && mayMakeIn(adapter, kept) ? kept : '\0'}
          onChange={(event) => {
            const folder = event.target.value
            saveVaultList('clips', listsOf, folder === '\0' ? [] : [folder])
            setChosen({ of: listsOf, folder })
          }}
        >
          <option value={'\0'}>Same as new notes</option>
          {kept !== undefined && kept !== '\0' && mayMakeIn(adapter, kept) && !folders.includes(kept) && <option value={kept}>{kept}</option>}
          {folders.map((one) => <option key={one} value={one}>{one === '' ? 'Vault root' : one}</option>)}
        </select>
      </Row>
    </>
  )
}

export default ClipSettings
