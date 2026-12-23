/**
 * SpaceLink — what cards, board and calendar are put together from: the lines
 * and the picture of a card, "Show more", and the question for a property.
 */
import type { JSX, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'

import type { BaseRow, PropertyId } from '../../../core/bases/types'
import { useAppStore } from '../../../state/store'
import { Icon } from '../../Icon'
import type { IconName } from '../../Icon'
import { useRenderContext } from '../../useRenderContext'
import type { LayoutProps } from '../layoutProps'
import { BasePicture } from '../webPictures'
import { linesOf, pictureOf, titleOf, valueFor } from './shown'
import type { PictureLook } from './shown'

/** Cards drawn at a time. The rest comes when the end of them comes into sight. */
export const BATCH = 60

/** The end of a list that has more. A button, so that it can be reached without scrolling. */
export function More({ hidden, onMore }: { hidden: number; onMore(): void }): JSX.Element | null {
  const button = useRef<HTMLButtonElement | null>(null)
  const latest = useRef(onMore)
  latest.current = onMore
  useEffect(() => {
    if (hidden <= 0 || !button.current || typeof IntersectionObserver !== 'function') return undefined
    const observer = new IntersectionObserver((seen) => seen.some((one) => one.isIntersecting) && latest.current(), {
      rootMargin: '400px',
    })
    observer.observe(button.current)
    return () => observer.disconnect()
  }, [hidden])
  if (hidden <= 0) return null
  return (
    <button ref={button} type="button" className="btn base-more" onClick={onMore}>
      Show more ({hidden.toLocaleString('en')})
    </button>
  )
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1).toLowerCase()

export interface Pictures {
  /** The address of a file; null while it is fetched, or when there is none. */
  addressOf(target: string, from: string): string | null
  /** The names of the files in the vault: one that is there has its room kept while it is fetched. */
  names: ReadonlySet<string>
}

export function usePictures(): Pictures {
  const { resolveAsset } = useRenderContext('')
  const files = useAppStore((state) => state.attachments)
  const names = useMemo(() => new Set(files.map((file) => nameOf(file.path))), [files])
  // The context hears of a file that has come from its first effect on. A view that is fetched
  // is drawn up to 300 ms before that, and a file asked for then could come unheard.
  const [heard, setHeard] = useState(false)
  useEffect(() => setHeard(true), [])
  return useMemo(() => ({ addressOf: (target, from) => (heard ? (resolveAsset?.(target, from) ?? null) : null), names }), [heard, resolveAsset, names])
}

/** Nothing at all, and no empty box, when there is no picture. */
export function CardPicture({ row, look, pictures, active }: { row: BaseRow; look: PictureLook; pictures: Pictures; active: boolean }): JSX.Element | null {
  const picture = pictureOf(valueFor(row, look.property))
  const url = picture?.kind === 'address' ? picture.url : picture?.kind === 'file' ? pictures.addressOf(picture.target, row.path) : null
  const [broken, setBroken] = useState<string | null>(null)
  if (!picture) return null
  const style = { aspectRatio: `1 / ${look.shape}` }
  if (picture.kind === 'color') return <div className="base-picture" style={{ ...style, backgroundColor: picture.color }} />
  if (url === null ? picture.kind === 'address' || !pictures.names.has(nameOf(picture.target)) : broken === url) return null
  return (
    <div className={look.whole ? 'base-picture is-whole' : 'base-picture'} style={style}>
      {url !== null && <BasePicture url={url} property={look.property} tabIndex={active ? 0 : -1} onError={() => setBroken(url)} />}
    </div>
  )
}

export interface CardProps {
  row: BaseRow
  order: readonly PropertyId[]
  label: LayoutProps['label']
  /** Whether the Tab key stops here. */
  active: boolean
  /** What `useDrag` is told when it is taken; without it the card is fixed. */
  drag?: string
  /** Why it is fixed. */
  fixed?: string
  picture?: ReactNode
  onOpen(event: ReactMouseEvent): void
  onMenu(at: { clientX: number; clientY: number }): void
}

export function Card({ row, order, label, active, drag, fixed, picture, onOpen, onMenu }: CardProps): JSX.Element {
  const title = titleOf(row, order)
  const tabIndex = active ? 0 : -1
  return (
    <li
      className="base-card"
      data-card={row.path}
      data-drag={drag}
      title={fixed}
      onContextMenu={(event) => {
        event.preventDefault()
        onMenu(event)
      }}
    >
      {picture}
      <div className="base-card-top">
        <button type="button" className="base-card-title" tabIndex={tabIndex} onClick={onOpen}>
          {title}
        </button>
        <button
          type="button"
          className="btn btn-ghost base-card-more"
          data-no-drag=""
          tabIndex={tabIndex}
          aria-label={`More actions for "${title}"`}
          aria-haspopup="menu"
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect()
            onMenu({ clientX: box.left, clientY: box.bottom })
          }}
        >
          <Icon name="more" size={16} />
        </button>
      </div>
      <Lines row={row} order={order} label={label} />
    </li>
  )
}

export function Lines({ row, order, label }: Pick<CardProps, 'row' | 'order' | 'label'>): JSX.Element | null {
  const lines = linesOf(row, order)
  if (lines.length === 0) return null
  return (
    <dl className="base-lines">
      {lines.map(({ property, text, wrong }) => (
        <div key={property}>
          <dt>{label(property)}: </dt>
          <dd title={wrong} className={wrong === undefined ? undefined : 'is-wrong'}>
            {text}
          </dd>
        </div>
      ))}
    </dl>
  )
}

/** The key that opens the menu of a card, as on the task board. */
export const isMenuKey = (event: ReactKeyboardEvent): boolean => event.key === '.' && !event.ctrlKey && !event.metaKey && !event.altKey

/** A view that cannot be drawn before it knows a property. */
export function ChooseProperty(props: {
  question: string
  icon: IconName
  properties: readonly PropertyId[]
  label: LayoutProps['label']
  onChoose(property: PropertyId): void
}): JSX.Element {
  const { question, icon, properties, label, onChoose } = props
  return (
    <div className="base-choose" role="group" aria-label={question}>
      <Icon name={icon} size={28} />
      <p>{question}</p>
      <ul role="list">
        {properties.map((property) => (
          <li key={property}>
            <button type="button" className="btn" onClick={() => onChoose(property)}>
              {label(property)}
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** A property in the settings of a layout. The one in the file is offered too when no note of this view has it. */
export function PropertySelect(props: {
  name: string
  value: PropertyId | null
  properties: readonly PropertyId[]
  label: LayoutProps['label']
  /** The words for no property; without them there has to be one. */
  none?: string
  onChoose(property: PropertyId | null): void
}): JSX.Element {
  const { name, value, properties, label, none, onChoose } = props
  const all = value === null || properties.includes(value) ? properties : [value, ...properties]
  return (
    <label>
      <span>{name}</span>
      <select className="select" value={value ?? ''} onChange={(event) => onChoose(event.target.value || null)}>
        {none !== undefined && <option value="">{none}</option>}
        {all.map((property) => (
          <option key={property} value={property}>
            {label(property)}
          </option>
        ))}
      </select>
    </label>
  )
}

/** What a layout says of itself: heard, not seen. The card has moved, that is enough for the eye. */
export function useSpoken(): [JSX.Element, (text: string) => void] {
  const [said, setSaid] = useState({ text: '', nth: 0 })
  const say = useRef((text: string) => setSaid(({ nth }) => ({ text, nth: nth + 1 })))
  return [
    <p key="spoken" className="base-spoken" role="status">
      <span key={said.nth}>{said.text}</span>
    </p>,
    say.current,
  ]
}
