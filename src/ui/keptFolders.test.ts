/** The folders that are never sent to a service, when one of them gets another name or place. */
import { beforeEach, describe, expect, it } from 'vitest'

import { useAppStore } from '../state/store'
import { FakeModels, answering, openNotes, refusal, told } from './askUnderTest'
import { moveFolder, moveInto } from './files/folders'
import { alsoKept, heldForNothing } from './keptFolders'

const PRISTINE = useAppStore.getState()
const said = () => useAppStore.getState().toasts.map(({ message }) => message)
const has = (path: string): boolean => useAppStore.getState().notes.has(path)

async function open(keep: string[], models = new FakeModels(answering({ keep }))): Promise<FakeModels> {
  await openNotes({ 'Work/Budget.md': '350 a month', 'Work/Pay/Plan.md': 'b', 'Diary/A.md': 'c' }, models)
  return models
}

beforeEach(() => {
  localStorage.clear()
  useAppStore.setState(PRISTINE, true)
})

describe('a folder that is never sent to a service', () => {
  it.each([
    ['with another name', ['Work'], 'Work', 'Office', ['Office']],
    ['in another folder', ['Work'], 'Work', 'Old/Work', ['Old/Work']],
    ['that is in the one that moves', ['work/pay', 'Work/Budget.md'], 'Work', 'Office', ['Office/pay', 'Office/Budget.md']],
    ['that this one was in', ['Work'], 'Work/Pay', 'Pay', ['Pay']],
    ['that it stays in', ['Work'], 'Work/Pay', 'Work/Wages', []],
    ['that it is put into', ['Work', 'Vault'], 'Work', 'Vault/Work', []],
    ['whose name the list has in other letters', ['STRASSE/Alt', 'Work.'], 'Straße', 'Weg', ['Weg/Alt']],
    ['with nothing to do with it', ['Workshop', 'Diary'], 'Work', 'Office', []],
  ])('%s is on the list under that as well', (_, keep, from, to, also) => {
    expect(alsoKept(keep, from, to)).toEqual(also)
  })

  it('holds something back wherever the server finds one for the name', () => {
    const paths = ['Health.md', 'Straße/A.md', 'Work/Plan.md']
    expect(heldForNothing(['Health', 'STRASSE', 'Work.', 'work/plan.md', 'Wor', 'Plan'], paths)).toEqual(['Wor', 'Plan'])
  })

  it('is on it before the first of its files has moved, and that is said', async () => {
    const models = await open(['Work'])
    models.set.mockImplementation(async () => {
      expect(has('Work/Budget.md')).toBe(true)
      return answering({ keep: ['Work', 'Office'] })
    })
    expect(await moveFolder('Work', 'Office')).toBe(true)
    expect(models.set).toHaveBeenCalledWith({ keepAdd: ['Office'] })
    expect(has('Office/Budget.md')).toBe(true)
    expect(said()).toContain('Never sent to a service either, as before the move: "Office"')
  })

  it('is so where only an AI app may not see it, unless the owner lets such folders go', async () => {
    const models = await open([], new FakeModels(answering({ keep: ['Diary'], hidden: ['Work/Pay'], keepHidden: true })))
    expect(await moveFolder('Work', 'Office')).toBe(true)
    expect(models.set).toHaveBeenCalledWith({ keepAdd: ['Office/Pay'] })
    expect(said()).toContain('Never sent to a service either, as before the move: "Office/Pay"')
    const lets = await open([], new FakeModels(answering({ hidden: ['Work/Pay'], keepHidden: false })))
    expect(await moveFolder('Work', 'Office')).toBe(true)
    expect(lets.set).not.toHaveBeenCalled()
  })

  it('is so where it is dragged too', async () => {
    const models = await open(['Work'])
    expect(await moveInto('Work/Pay', '', true)).toBe(true)
    expect(models.set).toHaveBeenCalledWith({ keepAdd: ['Pay'] })
  })

  it('is moved all the same where the server does not take the list, which is said', async () => {
    const models = await open(['Work'])
    models.set.mockRejectedValue(refusal('No.'))
    expect(await moveFolder('Work', 'Office')).toBe(true)
    expect(said()).toContain('The server did not put "Office" on its list of folders that are never sent. Look at it under Settings, AI models.')
  })

  it('is nothing to somebody who does not decide it, or whose server is away', async () => {
    const theirs = await open([], new FakeModels(told()))
    expect(await moveFolder('Work', 'Office')).toBe(true)
    expect(theirs.set).not.toHaveBeenCalled()
    const away = new FakeModels(answering({ keep: ['Work'] }))
    away.isAway = true
    await open([], away)
    expect(await moveFolder('Work', 'Office')).toBe(true)
    expect(away.set).not.toHaveBeenCalled()
  })
})
