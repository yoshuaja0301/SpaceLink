import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { FakeModels, answering, owned, refusal } from './askUnderTest'
import { askModels, learnModels, modelsState, openModelSettings, refusalOf, takeWanted, useAskedModels } from './useModels'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('what a server says of its models', () => {
  it('is asked once for everybody who shows it, and is not known before', async () => {
    const models = new FakeModels(answering())
    const one = renderHook(() => useAskedModels(models))
    const two = renderHook(() => useAskedModels(models))
    expect(one.result.current).toBeUndefined()
    await waitFor(() => expect(one.result.current).toBe(models.says))
    expect(two.result.current).toBe(models.says)
    expect(models.state).toHaveBeenCalledTimes(1)
  })

  it('holds while the server is away, and is asked again when it is back', async () => {
    const models = new FakeModels(answering())
    const { result } = renderHook(() => useAskedModels(models))
    await waitFor(() => expect(result.current).toBe(models.says))
    models.isAway = true
    await expect(askModels(models)).resolves.toBe(false)
    expect(result.current).toBe(models.says)
    models.says = owned()
    await models.comeBack()
    await waitFor(() => expect(result.current).toEqual(owned()))
  })

  it('is asked again when the app comes to the front, but not each time', async () => {
    const models = new FakeModels(answering())
    renderHook(() => useAskedModels(models))
    await waitFor(() => expect(modelsState(models)).toBeDefined())
    act(() => void window.dispatchEvent(new Event('focus')))
    expect(models.state).toHaveBeenCalledTimes(1)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000)
    act(() => void window.dispatchEvent(new Event('focus')))
    await waitFor(() => expect(models.state).toHaveBeenCalledTimes(2))
  })

  it('is what a change gave back, and not what was on its way before that', async () => {
    const models = new FakeModels(owned())
    const late = askModels(models)
    learnModels(models, answering())
    await late
    expect(modelsState(models)!.uses.answer.on).toBe(true)
  })
})

it('tells what a server said no to from a server that is away', () => {
  expect(refusalOf(refusal('The key is not accepted.', { why: 'key' }))).toMatchObject({ message: 'The key is not accepted.', why: 'key' })
  expect(refusalOf(new Error('Could not reach it.'))).toBeNull()
  expect(refusalOf('no')).toBeNull()
})

it('opens the settings, which are told once that it was for this', () => {
  const opened = vi.fn()
  window.addEventListener('spacelink:open-settings', opened, { once: true })
  openModelSettings()
  expect(opened).toHaveBeenCalled()
  expect([takeWanted(), takeWanted()]).toEqual([true, false])
})
