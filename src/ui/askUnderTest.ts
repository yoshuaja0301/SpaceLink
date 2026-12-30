/** A server with AI models that answers when a test says so, and what it answers with. Only tests read this. */
import { act } from '@testing-library/react'
import { vi } from 'vitest'

import { createMemoryVault } from '../core/vault/memoryVault'
import { useAppStore } from '../state/store'
import type { AnswerEvent, AnswerSentence, AskRequest, Connected, ModelConnection, ModelInfo, ModelsRefusal, ModelsState, ModelsUsed, NotePath, VaultModels } from '../types'

type Owned = Extract<ModelsState, { mayChange: true }>

export const CLAUDE: ModelConnection = { id: 'c-1', kind: 'claude', name: 'Claude', hasKey: true, added: '2026-12-26' }
export const OLLAMA: ModelConnection = { id: 'c-2', kind: 'own', name: 'Ollama', address: 'http://192.168.1.20:11434', hasKey: false, window: 8192, keptTo: false, added: '2026-12-26' }
export const BY_CLAUDE = { on: true, service: 'Claude', company: 'Anthropic', model: 'claude-opus-5-6', outside: true } as const
export const BY_OLLAMA = { on: true, service: 'Ollama', company: '', model: 'gemma4:e2b', outside: false } as const

export const model = (id: string, more: Partial<ModelInfo> = {}): ModelInfo => ({ id, name: id, looks: null, listens: null, outside: true, effort: false, ...more })

/** What its owner is told. */
export const owned = (more: Partial<Owned> = {}): Owned => ({
  mayChange: true,
  mayUse: true,
  limitReached: false,
  uses: { answer: { on: false }, look: { on: false }, listen: { on: false } },
  who: 'owner',
  keep: [],
  keepHidden: true,
  hidden: [],
  limit: 300_000,
  used: 0,
  hours: 3,
  heard: 0,
  a: 6500,
  connections: [],
  ...more,
})
export const answering = (more: Partial<Owned> = {}): Owned => owned({ uses: { answer: BY_CLAUDE, look: { on: false }, listen: { on: false } }, connections: [CLAUDE], ...more })
/** What anybody else is told. */
export const told = ({ mayUse = true, on = true } = {}): ModelsState => ({
  mayChange: false,
  mayUse,
  limitReached: false,
  uses: { answer: on ? BY_CLAUDE : { on: false }, look: { on: false }, listen: { on: false } },
})

export const refusal = (message: string, more: Partial<ModelsRefusal> = {}): ModelsRefusal => Object.assign(new Error(message), { status: 502, ...more })

interface Asked {
  what: AskRequest
  signal: AbortSignal | undefined
  /** Tells these events. The last of them ends it, when that is what it is. */
  says(...events: AnswerEvent[]): Promise<void>
  /** Ends it: broken with an error, or without a last event. */
  ends(error?: Error): Promise<void>
}

export class FakeModels implements VaultModels {
  asked: Asked[] = []
  used: VaultModels['used'] = vi.fn(async (): Promise<ModelsUsed> => ({ today: '2026-12-28', limit: 300_000, used: 0, running: 0, rows: [] }))
  connect = vi.fn(async (): Promise<Connected> => ({ connection: CLAUDE, models: [], usual: { answer: null, look: null, listen: null } }))
  change = vi.fn(async (): Promise<ModelsState> => this.says!)
  remove = vi.fn(async (): Promise<ModelsState> => this.says!)
  set = vi.fn(async (): Promise<ModelsState> => this.says!)
  listed: VaultModels['listed'] = vi.fn(async () => ({ models: [model('claude-opus-5-6')], usual: { answer: 'claude-opus-5-6', look: null, listen: null } }))
  attempt: VaultModels['attempt'] = vi.fn(async () => ({ ok: true as const, ms: 2140 }))
  state = vi.fn(async (): Promise<ModelsState | null> => {
    if (this.isAway) throw new Error('Could not reach http://notes.test.')
    return this.says
  })
  isAway = false
  private readonly listeners = new Set<() => void>()

  constructor(public says: ModelsState | null) {}

  ask: VaultModels['ask'] = (what, hear, signal) =>
    new Promise((done, fail) => {
      signal?.addEventListener('abort', () => fail(new DOMException('Stopped.', 'AbortError')))
      this.asked.push({
        what,
        signal,
        says: (...events) =>
          act(async () => {
            for (const event of events) hear(event)
            if (['end', 'failed'].includes(events.at(-1)!.kind)) done()
          }),
        ends: (error) => act(async () => (error ? fail(error) : done())),
      })
    })

  watch(tell: () => void): () => void {
    this.listeners.add(tell)
    return () => void this.listeners.delete(tell)
  }
  comeBack(): Promise<void> {
    return act(async () => {
      this.isAway = false
      for (const tell of this.listeners) tell()
    })
  }
}

/** Opens these notes, on a server with these models or without any. */
export async function openNotes(files: Record<NotePath, string>, models?: FakeModels): Promise<void> {
  const vault = createMemoryVault(files)
  await act(() => useAppStore.getState().openVault(Object.assign(vault, { hashOf: async (_path: NotePath, text: string) => `hash of ${text.length}`, ...(models && { models }) })))
  useAppStore.setState({ toasts: [] })
}

/* ---- what a model says -------------------------------------------------------- */

export const start = (sent: number[], more: Partial<Extract<AnswerEvent, { kind: 'start' }>> = {}): AnswerEvent => ({ kind: 'start', service: 'Claude', company: 'Anthropic', model: 'claude-opus-5-6', outside: true, sent, kept: [], gone: [], cut: [], closed: [], ...more })
export const sentence = (text: string, sources: [passage: number, quote: string, line?: number][], numbers: string[] = []): AnswerEvent & AnswerSentence => ({
  kind: 'sentence',
  text,
  sources: sources.map(([passage, quote, line = 1]) => ({ passage, quote, line, to: line + quote.split('\n').length - 1 })),
  numbers,
})
export const end = (more: Partial<Extract<AnswerEvent, { kind: 'end' }>> = {}): AnswerEvent => ({ kind: 'end', found: 'yes', missing: '', read: 900, written: 80, counted: true, ...more })
