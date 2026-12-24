/** The switches of the reminders: the browser is asked only when the person turns one on. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryVault } from '../../core/vault/memoryVault'
import { useAppStore } from '../../state/store'
import { SettingsModal } from '../SettingsModal'
import { TaskSettings } from './TaskSettings'

const PRISTINE = useAppStore.getState()
const store = () => useAppStore.getState()
const box = (name: string): HTMLInputElement => screen.getByRole('checkbox', { name }) as HTMLInputElement
const SYSTEM = 'Also as system notifications'

function browser(permission: string, answer = permission): { asked: ReturnType<typeof vi.fn> } {
  const asked = vi.fn(async () => (Notification.permission = answer))
  const Notification = Object.assign(function () {}, { permission, requestPermission: asked })
  vi.stubGlobal('Notification', Notification)
  vi.stubGlobal('isSecureContext', true)
  return { asked }
}

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('TaskSettings', () => {
  it('reminds from the start, and can be turned off', () => {
    browser('default')
    render(<TaskSettings />)
    expect(box('Remind me of due tasks').checked).toBe(true)
    expect(box(SYSTEM).checked).toBe(false)
    expect(screen.getByText(/Nothing is shown while SpaceLink is closed\./)).toBeTruthy()
    fireEvent.click(box('Remind me of due tasks'))
    expect(store().settings.taskReminders).toBe(false)
    expect(box(SYSTEM).disabled).toBe(true)
  })

  it('asks the browser when notifications are turned on, and not before', async () => {
    const { asked } = browser('default', 'granted')
    render(<TaskSettings />)
    expect(asked).not.toHaveBeenCalled()
    fireEvent.click(box(SYSTEM))
    await waitFor(() => expect(box(SYSTEM).checked).toBe(true))
    expect(asked).toHaveBeenCalledTimes(1)
    expect(store().settings.taskNotifications).toBe(true)
  })

  it('is off, and says why, when the person says no or the browser cannot', async () => {
    browser('default', 'denied')
    render(<TaskSettings />)
    await act(async () => void fireEvent.click(box(SYSTEM)))
    expect(store().settings.taskNotifications).toBe(false)
    expect(box(SYSTEM).disabled).toBe(true)
    expect(screen.getByText('This browser cannot show notifications here.')).toBeTruthy()
    cleanup()
    vi.unstubAllGlobals()
    render(<TaskSettings />)
    expect(box(SYSTEM).disabled).toBe(true)
  })

  it('is off when the permission was taken back since', () => {
    browser('denied')
    store().updateSettings({ taskNotifications: true })
    render(<TaskSettings />)
    expect(box(SYSTEM).checked).toBe(false)
  })

  it('writes no note of the week until it is turned on, and says what is in it', () => {
    render(<TaskSettings />)
    const name = 'Write a review note every week'
    expect(box(name).checked).toBe(false)
    expect(screen.getByText(/It names those notes and quotes them, in a folder your AI apps may read\./)).toBeTruthy()
    fireEvent.click(box(name))
    expect(store().settings.weeklyReview).toBe(true)
  })

  it('says who else may read the note of the week, where the vault is on a server', async () => {
    const said = /Whoever may read that folder can read them there, also when they may not open the notes themselves\./
    await store().openVault(createMemoryVault({}, { name: 'Here' }))
    render(<TaskSettings />)
    expect(screen.queryByText(said)).toBeNull()
    cleanup()
    await store().openVault(Object.assign(createMemoryVault({}, { name: 'There' }), { kind: 'remote' as const }))
    render(<TaskSettings />)
    expect(screen.getAllByText(said)).toHaveLength(1)
  })

  it('has its section in the settings', async () => {
    render(<SettingsModal open onClose={() => {}} />)
    expect(await screen.findByRole('checkbox', { name: 'Remind me of due tasks' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Tasks and review' })).toBeTruthy()
  })
})
