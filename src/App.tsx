/**
 * SpaceLink — application shell.
 *
 * Owns first-run vault selection, global keyboard handling and the overall
 * layout: ribbon | sidebar | workspace | right sidebar, with the status bar
 * underneath and the palette / modals / toasts layered on top.
 */
import { useCallback, useEffect, useState } from 'react'

import type { VaultAdapter, VaultKind } from './types'

import { LAST_VAULT_KEY, atMost, useAppStore, wouldLoseText } from './state/store'
import { fetchPart } from './core/fetchPart'
import { createBrowserVault } from './core/vault/browserVault'
import { createDirectoryVault, restoreVaultHandle } from './core/vault/directoryVault'
import {
  forgetHandoffConnection,
  forgetRemoteConnection,
  handoffLeft,
  loadHandoffConnection,
  loadRemoteConnection,
  reconnectFailure,
  renameRemoteConnection,
  saveHandoffConnection,
  takeClientMarker,
  takeHandoffConnection,
} from './core/vault/remoteConnection'
import type { RemoteConnection } from './core/vault/remoteConnection'
import { createRemoteVault, letGo } from './core/vault/remoteVault'
import { DialogHost } from './ui/DialogHost'
import { Guard } from './ui/Guard'
import { Overlays } from './ui/Overlays'
import { Ribbon } from './ui/Ribbon'
import { RightSidebar, prefetchRightSidebar } from './ui/RightSidebar'
import { Sidebar } from './ui/Sidebar'
import { StatusBar } from './ui/StatusBar'
import { Toasts } from './ui/Toasts'
import { Workspace } from './ui/Workspace'
import { useCommands } from './ui/commands'
import { packs } from './ui/packs'
import { useHotkeys } from './ui/useHotkeys'
import { useTheme } from './ui/useTheme'
import { CommandPalette, SettingsModal, VaultPicker, usePrefetchHeavyViews } from './ui/lazy'
import { ownServer } from './ui/ownServer'
import { useNarrowLayout } from './ui/useNarrowLayout'

/** What runs behind the app for as long as a vault is open in it. */
const BACKGROUND = packs.flatMap((pack) => pack.background ?? [])

/** How long a first visit waits to hear whether a SpaceLink server gave the page. */
const ANSWER_MS = 1_500

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export function App(): React.JSX.Element {
  const adapter = useAppStore((s) => s.adapter)
  const progress = useAppStore((s) => s.loadingProgress)
  const sidebarPanel = useAppStore((s) => s.sidebarPanel)
  const sidebarWidth = useAppStore((s) => s.sidebarWidth)
  const rightSidebarOpen = useAppStore((s) => s.rightSidebarOpen)
  const rightSidebarWidth = useAppStore((s) => s.rightSidebarWidth)
  const fontSize = useAppStore((s) => s.settings.fontSize)
  const openVault = useAppStore((s) => s.openVault)
  const paletteOpen = useAppStore((s) => s.palette !== null)

  const [settingsOpen, setSettingsOpen] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  /** Open the picker on "Connect to a server": this PC uses another PC's notes. */
  const [connectFirst, setConnectFirst] = useState(false)
  /** The address of the server that gave this page, on a first visit to it. */
  const [firstServer, setFirstServer] = useState<string>()
  const [booting, setBooting] = useState(true)

  useTheme()
  useEffect(prefetchRightSidebar, [])
  usePrefetchHeavyViews()
  useNarrowLayout()
  const commands = useCommands()
  useHotkeys(commands, adapter !== null)

  // Startup: reopen whichever vault was open last. A reader who picked the
  // browser vault or a folder and then reloaded used to land back in the demo
  // with their notes apparently gone, so the kind is remembered and restored;
  // the demo is only the fallback when there is nothing to restore.
  useEffect(() => {
    let cancelled = false
    /**
     * Open a vault, or throw why not. The store reports a vault it could not
     * load rather than throwing it. Taken for opened, a server that went away
     * between saying hello and sending the notes left an empty screen, as on a
     * first run, with no word about it.
     */
    const opened = async (vault: VaultAdapter, options?: { remember?: boolean }): Promise<void> => {
      const failure = await openVault(vault, options)
      if (failure) throw failure
    }
    /**
     * Open the vault this device is paired with, or throw why not.
     *
     * Asked for without the name in the pairing: that is what the vault was
     * called when it was paired, and would go before what the server says now.
     */
    const openPaired = async (connection: RemoteConnection): Promise<void> => {
      const { url, token, email } = connection
      const vault = await createRemoteVault({ url, token, ...(email ? { email } : {}) })
      if (cancelled) return letGo(vault)
      await opened(vault)
      renameRemoteConnection(connection, vault.name)
    }
    /** What could not be opened, and why. Said once something else is: the reader is then looking at it. */
    const lost: string[] = []
    void (async () => {
      // Opened by the desktop app on this PC to use another PC's notes. Never
      // this PC's own vault, whatever this window showed before: the other
      // PC this device was paired with, or the form to connect to one.
      if (takeClientMarker(window.location, window.history)) {
        forgetHandoffConnection()
        // This PC's own server, which versions before the handoff had its own
        // place saved as the pairing.
        if (loadRemoteConnection()?.url === window.location.origin) forgetRemoteConnection()
        const connection = loadRemoteConnection()
        if (connection) {
          try {
            await openPaired(connection)
            return
          } catch (error) {
            lost.push(reconnectFailure(error))
          }
        }
        if (cancelled) return
        setConnectFirst(true)
        setPickerOpen(true)
        return
      }

      // Launched by something local that already knows the server and the
      // token — the macOS app does exactly this. It wins over whatever was
      // remembered: the host just told us where the vault is. A reload finds
      // it again in this session, never in the pairing the reader chose,
      // which it must neither replace nor stand in for. Nor does it go first
      // any more once the reader has opened another vault in this window; it is
      // then what to come back to when that one cannot be opened.
      const handoff =
        takeHandoffConnection(window.location, window.history) ?? loadHandoffConnection(window.location.origin)
      const left = handoffLeft()
      /** Resolves to whether there is nothing more to do. */
      const openHandoff = async (options?: { remember?: boolean }): Promise<boolean> => {
        if (!handoff) return false
        try {
          const vault = await createRemoteVault(handoff)
          if (cancelled) {
            letGo(vault)
            return true
          }
          saveHandoffConnection(handoff)
          await opened(vault, options)
          return true
        } catch (error) {
          // The host is gone or the token was refused. Fall through to whatever
          // this device was doing before rather than showing an empty window,
          // and say why it is not these notes that are shown.
          lost.push(`Could not open the notes of this PC. ${messageOf(error)}`)
          return false
        }
      }
      if (!left && (await openHandoff())) return
      if (cancelled) return

      let lastKind: VaultKind | null = null
      try {
        const raw = localStorage.getItem(LAST_VAULT_KEY)
        const parsed: unknown = raw ? JSON.parse(raw) : null
        const kind = (parsed as { kind?: unknown } | null)?.kind
        if (kind === 'browser' || kind === 'directory' || kind === 'demo' || kind === 'remote') lastKind = kind
      } catch {
        /* unreadable storage — start from the demo */
      }

      const noGrant =
        'Could not reopen your folder — the browser no longer has permission. Open it again from the status bar.'
      if (lastKind === 'directory' || lastKind === null) {
        try {
          const handle = await restoreVaultHandle()
          if (cancelled) return
          if (handle) {
            const failure = await openVault(createDirectoryVault(handle))
            if (!failure) return
            lost.push(`Could not reopen your folder. ${failure.message}`)
          }
          // A folder was remembered but could not be reopened — the browser
          // drops directory grants after a while. Say so rather than quietly
          // presenting the demo vault as if nothing happened.
          else if (lastKind === 'directory') lost.push(noGrant)
        } catch {
          if (lastKind === 'directory') lost.push(noGrant)
        }
      }

      if (lastKind === 'remote') {
        const connection = loadRemoteConnection()
        if (connection) {
          try {
            await openPaired(connection)
            return
          } catch (error) {
            // Fall through to a usable vault and say what happened. Which
            // sentence that is depends on the failure: a server that is away
            // comes back, and a credential that was refused does not.
            lost.push(reconnectFailure(error))
          }
        }
      }

      if (lastKind === 'browser') {
        try {
          const vault = await createBrowserVault()
          if (cancelled) return
          await opened(vault)
          return
        } catch (error) {
          // IndexedDB unavailable — fall through to the demo.
          lost.push(`Could not reopen the notes kept in this browser. ${messageOf(error)}`)
        }
      }

      if (cancelled) return
      // Nothing was ever opened here, or this device was signed out. At
      // somebody's own server their notes are what they came for, and the demo
      // in their place looked like them.
      if ((lastKind === null || lastKind === 'remote') && !handoff && lost.length === 0 && !loadRemoteConnection()) {
        const asked = ownServer()
        const isAnswered = await atMost(ANSWER_MS, asked)
        const address = isAnswered ? await asked : null
        // Fetched first, so that there is no empty app before it.
        if (address !== null) await VaultPicker.prefetch()
        if (cancelled) return
        if (address !== null) {
          setFirstServer(address)
          return
        }
      }
      // `remember: false`: this is a fallback, not a choice. The remembered
      // vault stays remembered, so restoring the grant is enough to get it back.
      // The demo is only a choice when the reader left the handoff for it.
      if (!(left && lastKind !== 'demo' && (await openHandoff({ remember: false })))) {
        if (cancelled) return
        // Its notes are fetched only here: whoever has notes of their own never needs them.
        const demo = await fetchPart(() => import('./core/vault/demoVault')).catch(() => null)
        if (cancelled) return
        // Without it there is no vault, and so the form to choose one. It offers the demo too, and fetches it then.
        if (demo) await openVault(demo.createDemoVault(), { remember: false })
        else lost.push('The demo could not be loaded. Check the connection and try again, or reload the app.')
      }
    })().finally(() => {
      if (cancelled) return
      for (const message of lost) useAppStore.getState().pushToast(message, 'error')
      setBooting(false)
    })
    return () => {
      cancelled = true
    }
  }, [openVault])

  // The status bar and settings modal ask for the vault picker through an event
  // so they do not need to know about App's local state.
  useEffect(() => {
    const open = (): void => setPickerOpen(true)
    const settings = (): void => setSettingsOpen(true)
    window.addEventListener('spacelink:open-vault-picker', open)
    window.addEventListener('spacelink:open-settings', settings)
    return () => {
      window.removeEventListener('spacelink:open-vault-picker', open)
      window.removeEventListener('spacelink:open-settings', settings)
    }
  }, [])

  // Never lose edits on unload: flush pending autosaves.
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      if (!wouldLoseText()) return
      void useAppStore.getState().saveAll()
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [])

  const closePicker = useCallback(() => {
    setPickerOpen(false)
    setConnectFirst(false)
    setFirstServer(undefined)
  }, [])

  if (booting && !adapter) {
    // A big vault takes a moment. Counting the notes as they land is the
    // difference between "it is working" and "it has hung".
    const pct = progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : null
    return (
      <div className="app app-booting">
        <div className="boot-splash">
          <div className="boot-logo" aria-hidden="true" />
          <p>{progress ? `Opening vault… ${progress.done.toLocaleString()} of ${progress.total.toLocaleString()} notes` : 'Opening vault…'}</p>
          {pct !== null && (
            <div
              className="boot-progress"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
              aria-label="Opening vault"
            >
              <div className="boot-progress-bar" style={{ width: `${pct}%` }} />
            </div>
          )}
        </div>
      </div>
    )
  }

  // Only the form to choose a vault is of use then, and nothing behind it.
  const isAway = adapter === null

  return (
    <div className="app" style={{ fontSize: `${fontSize}px` }}>
      <Guard quiet>
        <Ribbon onOpenSettings={() => setSettingsOpen(true)} />
      </Guard>

      {sidebarPanel !== null && (
        <div className="sidebar" inert={isAway} style={{ width: `${sidebarWidth}px` }}>
          <Guard of={sidebarPanel}>
            <Sidebar />
          </Guard>
        </div>
      )}

      <main className="workspace-area" inert={isAway}>
        <Guard>
          <Workspace />
        </Guard>
      </main>

      {rightSidebarOpen && (
        <div className="right-sidebar" inert={isAway} style={{ width: `${rightSidebarWidth}px` }}>
          <Guard>
            <RightSidebar />
          </Guard>
        </div>
      )}

      {/* Only ever visible under the narrow-width media query, where a sidebar
          floats over the note. Tapping the note is how you dismiss a drawer on
          a phone, and without this there is nothing to tap. */}
      {(sidebarPanel !== null || rightSidebarOpen) && (
        <button
          type="button"
          className="sidebar-scrim"
          aria-label="Close the sidebar"
          onClick={() => {
            const state = useAppStore.getState()
            if (state.rightSidebarOpen) state.toggleRightSidebar(false)
            else if (state.sidebarPanel !== null) state.setSidebarPanel(state.sidebarPanel)
          }}
        />
      )}

      <Guard quiet>
        <StatusBar />
      </Guard>

      {BACKGROUND.map((Background, index) => (
        <Guard key={index} quiet>
          <Background />
        </Guard>
      ))}

      <Guard
        quiet
        onError={(reason) => {
          useAppStore.getState().pushToast(`Could not open that. ${reason}`, 'error')
          useAppStore.getState().setPalette(null)
        }}
        of={paletteOpen}
      >
        <CommandPalette />
      </Guard>
      <Overlays />
      <Toasts />
      {/* Mounted only while it is open. It renders nothing when closed either
          way, but its hooks still ran — including one that walks every path in
          the vault to list the folders — so a closed dialog was doing work
          proportional to the vault on every keystroke. */}
      {settingsOpen && (
        <Guard
          quiet
          onError={(reason) => {
            useAppStore.getState().pushToast(`Could not show the settings. ${reason}`, 'error')
            setSettingsOpen(false)
          }}
        >
          <SettingsModal open onClose={() => setSettingsOpen(false)} />
        </Guard>
      )}

      {/* Kept while it opens a vault, too: what was typed in its form, and why
          the vault did not open, are in it. Closing it without choosing needs
          a vault to go back to. */}
      {(pickerOpen || !adapter) && (
        <Guard
          quiet={adapter !== null}
          onError={(reason) => {
            if (!useAppStore.getState().adapter) return
            useAppStore.getState().pushToast(`Could not show the vaults. ${reason}`, 'error')
            closePicker()
          }}
        >
          <VaultPicker onReady={closePicker} onClose={adapter ? closePicker : undefined} connect={connectFirst} server={pickerOpen ? undefined : firstServer} />
        </Guard>
      )}

      {/* Last, so that a question which comes up by itself, such as what to do
          with text that could not be saved, is on top of whatever is open. */}
      <DialogHost />
    </div>
  )
}

export default App
