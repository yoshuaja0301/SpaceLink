/**
 * SpaceLink — the notes an answer rests on, by their numbers, beside the brain
 * in which they are lit. It knows neither the question nor the answer.
 */
import type { JSX } from 'react'

import { straight } from '../../core/brain/known'
import { displayName } from '../../core/vault/paths'
import type { CitedNote, NotePath } from '../../types'
import { Icon } from '../Icon'

/** Each note once, with all its numbers: another passage of it is no other place in the brain. */
export function notesOf(cited: readonly CitedNote[]): { path: NotePath; name: string; numbers: number[]; words: string }[] {
  const notes = new Map<NotePath, number[]>()
  for (const { path, number } of cited) notes.set(path, [...(notes.get(path) ?? []), number])
  return [...notes].map(([path, numbers]) => ({
    path,
    name: straight(displayName(path)),
    numbers,
    words: `${numbers.length > 1 ? 'Sources' : 'Source'} ${numbers.length > 1 ? `${numbers.slice(0, -1).join(', ')} and ` : ''}${numbers.at(-1)}`,
  }))
}

export function BrainSources({ cited, onNote, onClose }: { cited: readonly CitedNote[]; onNote(path: NotePath): void; onClose(): void }): JSX.Element {
  return (
    <section className="brain-card brain-sources" aria-label="Sources, lit in the brain">
      <p aria-hidden="true">Sources, lit in the brain</p>
      <button type="button" className="brain-close" aria-label="Put out the lights of the sources" title="Put out these lights (Esc)" onClick={onClose}>
        <Icon name="close" size={14} />
      </button>
      <ol>
        {notesOf(cited).map(({ path, name, numbers, words }) => (
          <li key={path}>
            <button type="button" data-preview={path} aria-label={`${words}, ${name}`} title="Turn the brain to this note" onClick={() => onNote(path)}>
              <b>{numbers.join(', ')}</b>
              <bdi>{name}</bdi>
            </button>
          </li>
        ))}
      </ol>
    </section>
  )
}
