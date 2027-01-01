/**
 * SpaceLink — the question that was asked last, and what came of it. The neurons
 * read `cited`, so this holds nothing else than the state: what finds and asks
 * is fetched with the first question.
 *
 * The question stays on this device. It leaves it only with a press: to the
 * server for an answer or for search by meaning, or into an AI app.
 */
import { create } from 'zustand'

import type { AnswerEnd, AnswerSentence, AnswerStart, CitedNote, Conversation, Found, FoundPassage, LeftOut, ModelWhy, NotePath } from '../types'

/** Where a question is: `found`, there are passages and nobody was asked for more; `stopped`, by the person. */
export type AskStep = 'looking' | 'asked' | 'answered' | 'found' | 'stopped' | 'failed'

/** The question on the screen, while something comes of it and after. */
export interface OpenQuestion {
  id: string
  question: string
  step: AskStep
  /** Null while the notes are looked through. */
  found: Found | null
  /** It says too little by itself, so the question before it was looked for as well. */
  isShort?: boolean
  /** Nobody was asked: it would have gone to this company, which was not named below the field when it was asked. */
  heldFrom?: string
  /** What the numbers of `start` and of the sources stand for: `sent[0]` is number 1. Empty without a model. */
  sent: FoundPassage[]
  /** Null until the server says that it asks. */
  start: AnswerStart | null
  sentences: AnswerSentence[]
  left: LeftOut[]
  /** Null until the answer is whole. */
  end: AnswerEnd | null
  /** Why there is no answer, in words to show; `why` when a model gave none. */
  failed: { error: string; why?: ModelWhy | 'limit'; until?: string } | null
  /** The note the answer was saved as. */
  saved?: NotePath
}

export interface AskState {
  /**
   * The notes the open answer rests on, one for each number on the screen and
   * in their order. It grows with every sentence that was checked. It is empty
   * from a new question on until its first sentence, when a model declined
   * after it had begun, and when the notes do not say. Without a model it holds
   * the passages that are shown.
   *
   * The neurons read this, and nothing else of what is here: neither the
   * question nor the answer is for them.
   */
  cited: readonly CitedNote[]
  /** The last question. Null before the first one, and in a conversation that was opened again until something is asked in it. */
  open: OpenQuestion | null
  /** The questions before that one; null: there are none yet. The open one joins them when the next one is asked. */
  conversation: Conversation | null
  /** What is kept on this device for this vault, the newest first. */
  kept: readonly Conversation[]
  /** The folder the questions are about; null: all notes. */
  folder: NotePath | null
  /** Whether only passages are wanted, though there is a model. */
  passagesOnly: boolean
  /** The folder conversations are kept in as notes; null: they are kept on this device alone. */
  notesIn: NotePath | null
}

export const NOTHING_ASKED: AskState = {
  cited: [],
  open: null,
  conversation: null,
  kept: [],
  folder: null,
  passagesOnly: false,
  notesIn: null,
}

export const useAsk = create<AskState>(() => NOTHING_ASKED)

/** What does the work. Where it cannot be fetched nothing comes of a question, and the tab says so itself. */
const work = (): Promise<typeof import('./asking')> => import('./asking')
const has = (does: (asking: typeof import('./asking')) => unknown): void => void work().then(does, () => {})

/** Ask, in the conversation that is open. What was going on is stopped. The promise is kept once this is over, however it ended. */
export async function ask(question: string): Promise<void> {
  await work().then((asking) => asking.ask(question), () => {})
}

/** The same from elsewhere in the app, where nobody sees the open conversation: it is no part of that one, nor about its folder. A new one is begun, about all notes. */
export async function askAnywhere(question: string): Promise<void> {
  await work().then(
    (asking) => {
      asking.newConversation()
      return asking.ask(question)
    },
    () => {},
  )
}

/** Stop what is going on. What came until then stays. */
export function stopAsking(): void {
  has((asking) => asking.stopAsking())
}

/** The question on the screen once more, from the beginning. `anyway`: a model is asked although nothing comes close. */
export async function askAgain(anyway = false): Promise<void> {
  await work().then((asking) => asking.askAgain(anyway), () => {})
}

/** Begin anew, about all notes or about a folder. */
export function newConversation(folder: NotePath | null = null): void {
  has((asking) => asking.newConversation(folder))
}

export function setPassagesOnly(only: boolean): void {
  has((asking) => asking.setPassagesOnly(only))
}

/** Keep conversations as notes in this folder from now on, or with null on this device alone. */
export function keepAsNotes(folder: NotePath | null): void {
  has((asking) => asking.keepAsNotes(folder))
}

/** What this browser keeps for the vault that is open. Nothing of another vault, or of another person, stays in here. */
export function loadConversations(): void {
  has((asking) => asking.loadConversations())
}

export function openConversation(id: string): void {
  has((asking) => asking.openConversation(id))
}

export function forgetConversation(id: string): void {
  has((asking) => asking.forgetConversation(id))
}

export function forgetAllConversations(): void {
  has((asking) => asking.forgetAllConversations())
}
