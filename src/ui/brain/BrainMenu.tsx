/** SpaceLink — the few choices of a view, behind the button with the three dots. */
import type { JSX, KeyboardEvent } from 'react'
import { useEffect, useId, useRef, useState } from 'react'

import { isTab } from '../focus'
import { Icon } from '../Icon'

export interface Choice {
  id: string
  label: string
  /** A few words below it. */
  hint?: string
  /** A switch that is on or off. Without it, it does something once. */
  on?: boolean
  /** Why it does nothing now. */
  off?: string
  run(): void
}

interface Props {
  choices: readonly Choice[]
  /** What the names of its classes begin with. */
  look?: string
  /** What they are the choices of. */
  label?: string
}

export function BrainMenu({ choices, look = 'brain', label = 'Living brain' }: Props): JSX.Element {
  const [open, setOpen] = useState(false)
  const holder = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const id = useId()

  const rows = (): HTMLElement[] => [...(menu.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])]
  const close = (): void => {
    setOpen(false)
    button.current?.focus()
  }

  useEffect(() => {
    if (!open) return undefined
    rows()[0]?.focus()
    const pressed = (event: Event): void => {
      if (event.target instanceof Node && !holder.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', pressed, true)
    return () => document.removeEventListener('pointerdown', pressed, true)
  }, [open])

  const onKeyDown = (event: KeyboardEvent): void => {
    if (isTab(event)) return setOpen(false)
    const all = rows()
    const at = all.indexOf(document.activeElement as HTMLElement)
    const to = { ArrowDown: (at + 1) % all.length, ArrowUp: (at - 1 + all.length) % all.length, Home: 0, End: all.length - 1 }[event.key]
    // None of these keys means something to the view while the menu is open.
    event.stopPropagation()
    if (event.key === 'Escape') close()
    else if (to !== undefined) all[to]?.focus()
    else return
    event.preventDefault()
  }

  const choose = ({ on, off, run }: Choice): void => {
    if (off !== undefined) return
    run()
    // A switch stays in sight: one sees at once what it does.
    if (on === undefined) close()
  }

  return (
    <div ref={holder} className={`${look}-more-holder`}>
      <button
        ref={button}
        type="button"
        className={`${look}-button`}
        aria-label="More choices"
        title="More choices"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        <Icon name="more" size={16} />
      </button>
      {open && (
        <div ref={menu} id={id} role="menu" aria-label={label} className={`${look}-menu`} onKeyDown={onKeyDown}>
          {choices.map((choice) => (
            <button
              key={choice.id}
              type="button"
              tabIndex={-1}
              role={choice.on === undefined ? 'menuitem' : 'menuitemcheckbox'}
              aria-checked={choice.on}
              aria-disabled={choice.off !== undefined}
              title={choice.off}
              onClick={() => choose(choice)}
            >
              <span aria-hidden="true" className={`${look}-check`}>
                {choice.on && <Icon name="check" size={14} />}
              </span>
              <span>
                {choice.label}
                {choice.hint !== undefined && <small>{choice.hint}</small>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
