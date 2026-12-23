/**
 * SpaceLink — a view as cards: a picture if there is one, a title, and a line
 * for each other property.
 *
 * With the keyboard it is one stop of the Tab key; the arrows go from card to
 * card as they stand on the screen.
 */
import type { JSX, KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'

import type { BaseChange } from '../../../core/bases/types'
import type { NotePath } from '../../../types'
import { ContextMenu } from '../../ContextMenu'
import { Icon } from '../../Icon'
import { useContextMenu } from '../../useContextMenu'
import type { ContextMenuItem } from '../../useContextMenu'
import { groupId } from '../layoutProps'
import type { LayoutProps } from '../layoutProps'
import { isArrow, nearest } from './nearest'
import { BATCH, Card, CardPicture, More, PropertySelect, isMenuKey, usePictures } from './parts'
import { CARD_SIZE, cardSizeIn, pictureLook, propertiesIn, pictureOf } from './shown'

/** Height by width. A file made elsewhere may hold any other number, and keeps it. */
const SHAPES: readonly { name: string; shape: number }[] = [
  { name: 'Wide', shape: 0.56 },
  { name: 'Square', shape: 1 },
  { name: 'Tall', shape: 1.35 },
]

export const openItems = (path: NotePath, open: LayoutProps['open']): ContextMenuItem[] => [
  { id: 'open', label: 'Open', icon: 'file', onSelect: () => open(path) },
  { id: 'open-tab', label: 'Open in a new tab', icon: 'plus', onSelect: () => open(path, { newTab: true }) },
]

function Settings({ model, view, viewIndex, result, label, change }: LayoutProps): JSX.Element {
  const [open, setOpen] = useState(false)
  const id = useId()
  const { extra } = view
  const look = pictureLook(extra)
  const size = cardSizeIn(extra)
  const properties = useMemo(() => (open ? propertiesIn(model, result, (value) => pictureOf(value) !== null) : []), [open, model, result])
  const set = (key: string, value: unknown): void => {
    const changes: BaseChange[] = [{ kind: 'view', index: viewIndex, key, value }]
    change(changes)
  }
  /** While the handle is held. Written once it is let go, and not a hundred times on the way. */
  const [sliding, setSliding] = useState<number | null>(null)
  const slid = (): void => {
    if (sliding !== null && sliding !== size) set('cardSize', sliding === CARD_SIZE ? undefined : sliding)
    setSliding(null)
  }
  return (
    <div className="base-settings">
      <button type="button" className="btn btn-ghost" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <Icon name="settings" size={14} />
        Card settings
      </button>
      {open && (
        <div id={id} className="base-settings-fields">
          <PropertySelect name="Picture" none="None" value={look?.property ?? null} properties={properties} label={label} onChoose={(property) => set('image', property ?? undefined)} />
          {look && (
            <>
              <label>
                <span>Fit</span>
                <select className="select" value={look.whole ? 'contain' : 'cover'} onChange={(event) => set('imageFit', event.target.value === 'contain' ? 'contain' : undefined)}>
                  <option value="cover">Fill the space</option>
                  <option value="contain">Show all of it</option>
                </select>
              </label>
              <label>
                <span>Shape</span>
                <select className="select" value={look.shape} onChange={(event) => set('imageAspectRatio', Number(event.target.value) === 1 ? undefined : Number(event.target.value))}>
                  {SHAPES.map(({ name, shape }) => (
                    <option key={name} value={shape}>
                      {name}
                    </option>
                  ))}
                  {SHAPES.every(({ shape }) => shape !== look.shape) && <option value={look.shape}>As in the file ({look.shape})</option>}
                </select>
              </label>
            </>
          )}
          <label>
            <span>Size</span>
            <input
              type="range"
              min={120}
              max={480}
              step={20}
              value={sliding ?? size}
              aria-valuetext={`${sliding ?? size} pixels wide`}
              onChange={(event) => setSliding(Number(event.target.value))}
              onPointerUp={slid}
              onKeyUp={slid}
              onBlur={slid}
            />
          </label>
        </div>
      )}
    </div>
  )
}

export function CardsLayout(props: LayoutProps): JSX.Element {
  const { view, result, collapsed, toggleGroup, open, label } = props
  const root = useRef<HTMLDivElement | null>(null)
  const ids = useId()
  const pictures = usePictures()
  const look = pictureLook(view.extra)
  const { menu, open: openMenu, close: closeMenu } = useContextMenu()

  const [counts, setCounts] = useState<Readonly<Record<string, number>>>({})
  const more = (id: string): void => setCounts((now) => ({ ...now, [id]: (now[id] ?? BATCH) + BATCH }))
  const grouped = view.groupBy !== undefined
  const groups = result.groups.map((group) => {
    const id = groupId(group)
    const folded = grouped && collapsed.has(id)
    const rows = folded ? [] : group.rows.slice(0, counts[id] ?? BATCH)
    return { id, group, folded, rows, hidden: folded ? 0 : group.rows.length - rows.length }
  })

  const [last, setLast] = useState<NotePath | null>(null)
  const drawn = groups.flatMap(({ rows }) => rows)
  const active = (drawn.find(({ path }) => path === last) ?? drawn[0])?.path

  const cards = (): HTMLElement[] => [...(root.current?.querySelectorAll<HTMLElement>('[data-card]') ?? [])]
  const focusCard = (card: HTMLElement | undefined): void => card?.querySelector<HTMLElement>('.base-card-title')?.focus()
  /** `ArrowDown` on the last card that is drawn: goes on once there are more. */
  const [onward, setOnward] = useState<number | null>(null)
  useEffect(() => {
    if (onward === null) return
    focusCard(cards()[onward])
    setOnward(null)
  }, [onward])

  const showMenu = (path: NotePath, at: { clientX: number; clientY: number }): void => {
    setLast(path)
    openMenu(at, openItems(path, open))
  }

  const onKeyDown = (event: ReactKeyboardEvent): void => {
    const card = (event.target as HTMLElement).closest<HTMLElement>('[data-card]')
    if (!card || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    const all = cards()
    const at = all.indexOf(card)
    let to = -1
    if (isArrow(event.key)) {
      to = nearest(
        all.map((one) => one.getBoundingClientRect()),
        at,
        event.key,
      )
      const waiting = groups.find(({ hidden }) => hidden > 0)
      if (to < 0 && waiting && (event.key === 'ArrowDown' || event.key === 'ArrowRight')) {
        more(waiting.id)
        setOnward(at + 1)
      }
    } else if (event.key === 'Home') to = 0
    else if (event.key === 'End') to = all.length - 1
    else if (isMenuKey(event)) {
      const box = card.querySelector('.base-card-more')!.getBoundingClientRect()
      showMenu(card.dataset.card!, { clientX: box.left, clientY: box.bottom })
    } else return
    event.preventDefault()
    event.stopPropagation()
    if (to >= 0) focusCard(all[to])
  }

  return (
    <div
      ref={root}
      className="base-cards"
      onKeyDown={onKeyDown}
      onFocus={(event) => {
        const path = event.target.closest<HTMLElement>('[data-card]')?.dataset.card
        if (path !== undefined) setLast(path)
      }}
    >
      <Settings {...props} />
      {groups.map(({ id, group, folded, rows, hidden }) => {
        const name = group.label || 'None'
        const list = (
          <>
            {!folded && (
              // Not `auto-fill` in the style sheet: the width is in the file.
              <ul role="list" className="base-card-grid" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${cardSizeIn(view.extra)}px), 1fr))` }}>
                {rows.map((row) => (
                  <Card
                    key={row.path}
                    row={row}
                    order={view.order}
                    label={label}
                    active={row.path === active}
                    picture={look && <CardPicture row={row} look={look} pictures={pictures} active={row.path === active} />}
                    onOpen={(event) => open(row.path, { newTab: event.ctrlKey || event.metaKey })}
                    onMenu={(at) => showMenu(row.path, at)}
                  />
                ))}
              </ul>
            )}
            <More hidden={hidden} onMore={() => more(id)} />
          </>
        )
        if (!grouped) return <div key={id}>{list}</div>
        return (
          <section key={id} aria-labelledby={`${ids}${id}`}>
            <h2 id={`${ids}${id}`}>
              <button type="button" className="base-group" aria-expanded={!folded} onClick={() => toggleGroup(id)}>
                <Icon name={folded ? 'chevron-right' : 'chevron-down'} size={14} />
                {name} <span className="base-count">{group.rows.length.toLocaleString('en')}</span>
              </button>
            </h2>
            {list}
          </section>
        )
      })}
      <ContextMenu menu={menu} onClose={closeMenu} label="Actions for the file" />
    </div>
  )
}
