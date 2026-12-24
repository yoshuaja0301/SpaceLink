/** SpaceLink — one card of a canvas, or one group. */
import type { CSSProperties, JSX } from 'react'
import { memo, useRef } from 'react'

import { boxOf } from '../../core/canvas/geometry'
import type { Box } from '../../core/canvas/geometry'
import { addressOf, colorOf, kindOf, textIn } from '../../core/canvas/types'
import type { CanvasNode } from '../../core/canvas/types'
import { mediaKindOf } from '../../core/mediaKinds'
import { useAppStore } from '../../state/store'
import { FileContent } from '../FileContent'
import { keyOf, nameOfKey } from '../fileKeys'
import { Guard } from '../Guard'
import { fetched } from '../lazy'
import { useRenderContext } from '../useRenderContext'
import { CanvasEmbed } from './CanvasEmbed'
import { CardEditor } from './CardEditor'
import { CardNote, CardText, toggled } from './CardText'
import { useCardHost } from './host'
import { foreignKind, isNoteCard, labelOf, nameOf } from './words'
import type { Arrows } from './words'

const BaseEmbed = fetched('base', async () => ({ default: (await import('../bases/BaseView')).BaseEmbed }))

/** A colour of the format as a class, one in hex as a value. `colorOf` has let nothing else through. */
export function colorProps(color: string | null): { className: string; style?: CSSProperties } {
  if (color === null) return { className: '' }
  if (color.startsWith('#')) return { className: ' has-color', style: { '--canvas-color': color } as CSSProperties }
  return { className: ` has-color is-color-${color}` }
}

export const placeStyle = ({ x, y, width, height }: Box): CSSProperties => ({
  transform: `translate(${x}px, ${y}px)`,
  width,
  height,
})

export interface CardProps {
  node: CanvasNode
  domId: string
  arrows: Arrows | undefined
  chosen: boolean
  editing: boolean
  /** Too small to read: its name is enough. */
  far: boolean
  /** Somebody else has just changed it. */
  elsewhere: boolean
  canChange: boolean
  /** How many cards there are, for whoever types in this one. */
  cards: number
  onText(id: string, key: 'text' | 'label', text: string, was: string): void
  onEnd(): void
}

const Missing = ({ path }: { path: string }): JSX.Element => (
  <p className="canvas-faint canvas-say">{path === '' ? 'This card names no file.' : `${path} is not in this vault.`}</p>
)

/**
 * The file to show in the card. When it gets another name on another device the
 * card is told a moment later, and what somebody types in it goes on until then.
 */
function useFileOf(node: CanvasNode): string {
  const asked = textIn(node, 'file')
  const first = useRef({ asked, key: keyOf(asked) })
  if (first.current.asked !== asked) first.current = { asked, key: keyOf(asked) }
  const now = nameOfKey(first.current.key)
  if (now === asked) return asked
  return document.activeElement?.closest<HTMLElement>('[data-node]')?.dataset.node === node.id ? now : asked
}

function FileCard({ node }: { node: CanvasNode }): JSX.Element {
  const path = useFileOf(node)
  const subpath = textIn(node, 'subpath').replace(/^#/, '')
  const { path: canvas } = useCardHost()
  const file = useAppStore((state) => state.attachments.find((entry) => entry.path === path))
  if (isNoteCard(node)) return <CardNote path={path} part={textIn(node, 'subpath')} missing={<Missing path={path} />} />
  if (!file) return <Missing path={path} />
  if (/\.base$/i.test(path)) return <BaseEmbed path={path} self={canvas} {...(subpath ? { viewName: subpath } : {})} />
  if (/\.canvas$/i.test(path)) return <CanvasEmbed path={path} />
  const kind = mediaKindOf(path)
  if (kind === null) return <p className="canvas-faint canvas-say">SpaceLink cannot show this kind of file.</p>
  return <FileContent file={file} kind={kind} embedded {...(subpath ? { subpath } : {})} />
}

function LinkCard({ node }: { node: CanvasNode }): JSX.Element {
  const address = addressOf(node)
  if (address === null) return <p className="canvas-faint canvas-say">{textIn(node, 'url') || 'This card has no address.'}</p>
  return (
    <div className="canvas-link">
      <strong>{nameOf(node)}</strong>
      <span className="canvas-faint">{address}</span>
      {/* The page itself is never shown here: it would know that somebody looks. */}
      <a className="btn" href={address} target="_blank" rel="noopener noreferrer">
        Open
      </a>
    </div>
  )
}

/** A picture of the vault behind a group. An address of the web is not asked for. */
function Background({ node }: { node: CanvasNode }): JSX.Element | null {
  const path = textIn(node, 'background')
  const { resolveAsset } = useRenderContext(path)
  const isHere = useAppStore((state) => state.attachments.some((entry) => entry.path === path))
  const url = isHere && mediaKindOf(path) === 'picture' ? resolveAsset?.(path, path) : null
  if (!url) return null
  const how = textIn(node, 'backgroundStyle')
  return <img className={how === 'ratio' ? 'canvas-background is-whole' : 'canvas-background'} src={url} alt="" draggable={false} />
}

function Content({ node, chosen, editing, canChange, cards, onText, onEnd }: CardProps): JSX.Element {
  const { id } = node
  const kind = kindOf(node)
  if (kind === 'text') {
    const text = textIn(node, 'text')
    if (editing) {
      return <CardEditor value={text} cards={cards} label="Text of the card" onWrite={(next, was) => onText(id, 'text', next, was)} onEnd={onEnd} />
    }
    return (
      <div className="canvas-scroll">
        {text.trim() === '' ? (
          <p className="canvas-faint">Empty card</p>
        ) : (
          <CardText text={text} onTask={canChange ? (line) => onText(id, 'text', toggled(text, line), text) : undefined} />
        )}
      </div>
    )
  }
  if (kind === 'unknown') return <p className="canvas-faint canvas-say">{foreignKind(node)}</p>
  if (kind === 'link') return <LinkCard node={node} />
  const media = isNoteCard(node) ? null : mediaKindOf(textIn(node, 'file'))
  return (
    <>
      <div className="canvas-card-title">{nameOf(node)}</div>
      {/* A frame and a player keep the pointer to themselves, so a card is chosen before it is used. */}
      <div className={`canvas-scroll${media ? ` is-media is-${media}` : ''}`} inert={!chosen && (media === 'pdf' || media === 'video')}>
        <Guard of={textIn(node, 'file')}>
          <FileCard node={node} />
        </Guard>
      </div>
    </>
  )
}

export const CanvasCard = memo(function CanvasCard(props: CardProps): JSX.Element {
  const { node, domId, arrows, chosen, editing, far, elsewhere } = props
  const kind = kindOf(node)
  const color = colorProps(colorOf(node))
  return (
    <div
      id={domId}
      className={`canvas-card is-${kind}${color.className}${chosen ? ' is-chosen' : ''}${editing ? ' is-editing' : ''}${elsewhere ? ' is-elsewhere' : ''}`}
      style={{ ...placeStyle(boxOf(node)), ...color.style }}
      role="group"
      aria-label={labelOf(node, arrows)}
      data-node={node.id}
    >
      {far && !editing ? <div className="canvas-far">{nameOf(node)}</div> : <Content {...props} />}
    </div>
  )
})

export const CanvasGroup = memo(function CanvasGroup(props: CardProps): JSX.Element {
  const { node, domId, arrows, chosen, editing, far, elsewhere, cards, onText, onEnd } = props
  const color = colorProps(colorOf(node))
  const label = textIn(node, 'label')
  return (
    <div
      id={domId}
      className={`canvas-group${color.className}${chosen ? ' is-chosen' : ''}${elsewhere ? ' is-elsewhere' : ''}`}
      style={{ ...placeStyle(boxOf(node)), ...color.style }}
      role="group"
      aria-label={labelOf(node, arrows)}
      data-group={node.id}
    >
      {textIn(node, 'background') !== '' && <Background node={node} />}
      <div className={far && !editing ? 'canvas-group-label canvas-far' : 'canvas-group-label'} data-node={node.id}>
        {editing ? (
          <CardEditor line value={label} cards={cards} label="Name of the group" onWrite={(next, was) => onText(node.id, 'label', next, was)} onEnd={onEnd} />
        ) : (
          label || (chosen ? 'Group' : '')
        )}
      </div>
    </div>
  )
})
