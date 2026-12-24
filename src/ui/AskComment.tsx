/**
 * SpaceLink — a new comment: on the block the cursor is in, or on a card of a
 * canvas. What was typed stays for the next time when it is put away.
 */
import type { JSX, KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useEffect, useId, useState } from 'react'

import { nodesById } from '../core/canvas/geometry'
import { aboutWords, blockAt } from '../core/comments'
import type { CommentBlock } from '../core/comments'
import { personName, useAppStore } from '../state/store'
import type { CommentRequest } from './ask'
import { canvasAt } from './canvas/useCanvasDocument'
import { nameOf } from './canvas/words'
import { draftOf, forgetDraft, setDraft } from './CommentsPanelDrafts'
import { commentIn, commentOnCard, commentOnNote, newKey } from './CommentsPanelWork'
import { AllComments } from './CommentsPanelAll'
import { editorOf } from './editor/activeEditor'
import { Modal } from './Modal'
import type { OverlayProps } from './Overlays'
import '../styles/comments.css'

const store = () => useAppStore.getState()

interface Asked {
  /** The words it is about, as they are shown. */
  about: string
  /** For what is typed. */
  key: string
  isAnswer?: boolean
  send(text: string): Promise<boolean> | boolean
}

function askedOf(request: CommentRequest): Asked | null {
  const { path } = request
  const name = personName(store().adapter)
  if ('card' in request) {
    const node = nodesById(canvasAt(path)?.nodes ?? []).get(request.card)
    if (!node) return null
    const comment = commentIn(node)
    return {
      about: comment ? aboutWords(comment.entries.at(-1)!.text) : nameOf(node),
      key: newKey(node.id),
      isAnswer: comment !== null,
      send: (text) => commentOnCard(path, node.id, name, text),
    }
  }
  const state = editorOf(request.paneId)?.state
  if (!state) return null
  const { head } = state.selection.main
  const line = state.doc.lineAt(head)
  const block: CommentBlock | null = blockAt(state.doc.toString(), line.number, head - line.from)
  if (!block) return null
  return {
    about: block.words.replace(/:$/, '') || aboutWords(block.about),
    key: newKey(block.about, block.words),
    send: (text) => commentOnNote(path, block.line, block.about, name, text, block.words),
  }
}

/** Without a file and a place in it, every comment of the vault is asked for. */
export function AskComment({ detail, onClose }: OverlayProps): JSX.Element {
  return detail ? <AskOne request={detail as CommentRequest} onClose={onClose} /> : <AllComments onClose={onClose} />
}

function AskOne({ request, onClose }: { request: CommentRequest; onClose(): void }): JSX.Element | null {
  const { path } = request
  const [asked, setAsked] = useState(() => askedOf(request))
  const [text, setText] = useState(() => (asked ? draftOf(path, asked.key) : ''))
  const [sending, setSending] = useState(false)
  const [field, aboutId] = [useId(), useId()]
  useEffect(() => {
    if (asked) return
    store().pushToast('A comment cannot be put here. Put the cursor in a paragraph first.', 'error')
    onClose()
  }, [asked, onClose])
  if (!asked) return null

  const isReady = text.trim() !== '' && !sending
  const send = async (): Promise<void> => {
    if (!isReady) return
    setSending(true)
    const isThere = await asked.send(text)
    setSending(false)
    if (!isThere) {
      // What it is about may be other words by now: it is said, and what is sent next is about those.
      const next = askedOf(request)
      if (!next || next.key === asked.key) return
      forgetDraft(path, asked.key, text)
      setDraft(path, next.key, text)
      setAsked(next)
      return
    }
    forgetDraft(path, asked.key, text)
    onClose()
  }
  const title = asked.isAnswer ? 'What do you want to answer?' : 'What do you want to say?'
  return (
    <Modal
      open
      title={title}
      width={480}
      describedBy={aboutId}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" aria-disabled={!isReady} onClick={() => void send()}>
            {asked.isAnswer ? 'Answer' : 'Comment'}
          </button>
        </>
      }
    >
      <div className="comments-ask">
        <p id={aboutId} className="comments-ask-about">
          {asked.about || 'An empty card'}
        </p>
        <textarea
          id={field}
          className="input"
          aria-label={title}
          rows={4}
          autoFocus
          value={text}
          onChange={(event) => {
            setText(event.target.value)
            setDraft(path, asked.key, event.target.value)
          }}
          onKeyDown={(event: ReactKeyboardEvent) => {
            if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return
            event.preventDefault()
            void send()
          }}
        />
        <p className="comments-hint">To ask one AI app, begin with @ and its name.</p>
      </div>
    </Modal>
  )
}
