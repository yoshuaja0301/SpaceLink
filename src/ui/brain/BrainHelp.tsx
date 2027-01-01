/** SpaceLink — what the lights mean, and how one moves the neurons, in a few short sentences. */
import type { JSX } from 'react'
import { useEffect, useId, useRef, useState } from 'react'

import { WAITS, colourOf } from '../../core/brain/colours'
import type { Look } from '../../core/brain/colours'
import { YOU } from '../../core/brain/lights'
import type { Who } from '../../core/brain/lights'
import { Icon } from '../Icon'

/** What it looks like, and what it says. */
const LIGHTS: readonly { mark: string; words: string }[] = [
  { mark: 'glow', words: 'A neuron lights up, a square opens around it and light runs along its links: the note was changed. One that grows was created.' },
  { mark: 'link', words: 'A link is drawn and stays lit for a moment: two notes were linked.' },
  { mark: 'fade', words: 'A neuron fades: the note was deleted. One that glides away was renamed or moved.' },
  { mark: 'waits', words: 'An amber square that stays: an AI app suggested a change, and it waits for you.' },
  { mark: 'took', words: 'A square in another colour that stays: somebody is at work on that task. It closes when the task is finished.' },
  { mark: 'here', words: 'Four corners with a name beside them: who was at that note last, and what they did.' },
  { mark: 'source', words: 'A square with a number beside it, while all else is dim: an answer in Ask rests on this note.' },
]

const WHO: readonly Who[] = [
  { key: YOU, kind: 'person', name: 'You' },
  { key: 'ai:claude-code', kind: 'ai', name: 'Claude' },
  { key: 'ai:codex', kind: 'ai', name: 'ChatGPT' },
  { key: 'ai:gemini-cli', kind: 'ai', name: 'Gemini' },
  { key: 'outside', kind: 'outside', name: 'Outside SpaceLink' },
]

/** `wasAsked`: it did not open by itself. If it did, it has only its first sentences. */
export function BrainHelp({ look, isTouch, wasAsked, onClose }: { look: Look; isTouch: boolean; wasAsked: boolean; onClose(): void }): JSX.Element {
  const titleId = useId()
  const card = useRef<HTMLElement>(null)
  const [isShort, setShort] = useState(!wasAsked)
  useEffect(() => {
    if (wasAsked) card.current?.focus()
  }, [wasAsked])
  return (
    <section
      ref={card}
      className={`brain-card brain-help${isShort ? ' is-short' : ''}`}
      // Nobody asked for it, so the picture makes room for it, as for what always stands there.
      data-stays={wasAsked ? undefined : ''}
      role="dialog"
      aria-labelledby={titleId}
      tabIndex={-1}
      style={{ '--waits': WAITS[look], '--who': colourOf(WHO[0]!, look) } as React.CSSProperties}
    >
      <h2 id={titleId}>What do the lights mean?</h2>
      <button type="button" className="brain-close" aria-label="Close" title="Close (Esc)" onClick={onClose}>
        <Icon name="close" size={14} />
      </button>
      <p>The slow glow along the arms means nothing. A coloured light is something that happened.</p>
      {isShort && (
        <button
          type="button"
          className="btn brain-all"
          onClick={() => {
            setShort(false)
            card.current?.focus()
          }}
        >
          More
        </button>
      )}
      <p>Each note is a neuron, and each folder a large one with its notes at the ends of its arms. The lines between them are the links.</p>
      <ul>
        {LIGHTS.map(({ mark, words }) => (
          <li key={mark}>
            <i className={`is-${mark}`} aria-hidden="true" />
            {words}
          </li>
        ))}
      </ul>
      <p>Each app and each person has a colour of their own:</p>
      <p className="brain-colours">
        {WHO.map((who) => (
          <span key={who.key} style={{ '--who': colourOf(who, look) } as React.CSSProperties}>
            {who.name}
          </span>
        ))}
      </p>
      <p>
        What an AI app only reads makes no light. Drag beside the neurons to turn them, {isTouch ? 'use two fingers' : 'scroll'} to come nearer, press one to see its note.
      </p>
      <p>
        You can take hold of them, too: {isTouch ? 'hold one for a moment, and pull' : 'take one and pull'}. A note swings back, and a folder stays where you put it, on this device.{' '}
        {!isTouch && 'With the right button you shift all of them. '}Moving neurons changes nothing in your notes.
        {!isTouch && (
          <>
            {' '}
            With keys: arrows turn them, <kbd>n</kbd> and <kbd>p</kbd> go from note to note, <kbd>Enter</kbd> opens one, <kbd>f</kbd> goes to its folder, <kbd>Alt</kbd> and arrows move that, <kbd>0</kbd> shows all of them, <kbd>l</kbd> is the list.
          </>
        )}
      </p>
    </section>
  )
}
