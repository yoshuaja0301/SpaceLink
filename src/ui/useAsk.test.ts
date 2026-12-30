/** What the shell and the brain may use of asking before anything of it is fetched. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { NOTHING_ASKED, ask, askAnywhere, forgetAllConversations, loadConversations, newConversation, setPassagesOnly, stopAsking, useAsk } from './useAsk'

const asking = vi.hoisted(() => ({ fetched: 0, said: [] as string[] }))
vi.mock('./asking', () => {
  asking.fetched++
  const say = (what: string) => (...words: unknown[]) => {
    asking.said.push([what, ...words].join(' '))
  }
  return Object.fromEntries(['ask', 'askAgain', 'forgetAllConversations', 'loadConversations', 'newConversation', 'setPassagesOnly', 'stopAsking'].map((name) => [name, say(name)]))
})

beforeEach(() => {
  asking.said = []
  useAsk.setState(NOTHING_ASKED, true)
})

describe('asking', () => {
  // First, as what is fetched once stays.
  it('is fetched with the first question, and not to know that there is none', async () => {
    expect(useAsk.getState()).toEqual(NOTHING_ASKED)
    expect(asking.fetched).toBe(0)
    await ask('Where is the garden?')
    expect(asking.fetched).toBe(1)
    expect(asking.said).toEqual(['ask Where is the garden?'])
  })

  // Nobody sees there which conversation is open, and which question would go along.
  it('from elsewhere begins a new conversation, about all notes', async () => {
    await askAnywhere('Where?')
    expect(asking.said).toEqual(['newConversation', 'ask Where?'])
  })

  it('hands on what is pressed', async () => {
    const presses: [() => void, string][] = [
      [() => newConversation('Work'), 'newConversation Work'],
      [() => setPassagesOnly(true), 'setPassagesOnly true'],
      [stopAsking, 'stopAsking'],
      [loadConversations, 'loadConversations'],
      [forgetAllConversations, 'forgetAllConversations'],
    ]
    // One by one: of several at once the test tool fetches only the first from the stand-in above.
    for (const [press, said] of presses) {
      press()
      await vi.waitFor(() => expect(asking.said.at(-1)).toBe(said))
    }
    expect(asking.said).toHaveLength(presses.length)
  })

  it('that cannot be fetched breaks nothing, neither with a question nor with a press', async () => {
    vi.resetModules()
    let tried = 0
    vi.doMock('./asking', () => {
      tried++
      throw new Error('There is no connection.')
    })
    const offline = await import('./useAsk')
    await expect(offline.ask('Where?')).resolves.toBeUndefined()
    await expect(offline.askAnywhere('Where?')).resolves.toBeUndefined()
    offline.stopAsking()
    await vi.waitFor(() => expect(tried).toBe(3))
    expect(offline.useAsk.getState()).toEqual(offline.NOTHING_ASKED)
  })
})
