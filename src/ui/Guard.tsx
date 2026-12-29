/**
 * SpaceLink — keeps one part of the app from taking the rest along.
 *
 * React removes everything when a component throws and nothing above it
 * catches that: the whole window went blank, and with it the question before
 * a reload, over one view that could not be drawn or fetched. Around each part
 * there is one of these. What was typed is in the store, not in the views.
 */
import type { ReactNode } from 'react'
import { Component } from 'react'

interface GuardProps {
  children: ReactNode
  /** Another value means other content: it gets its own chance. */
  of?: unknown
  /** Draw nothing in its place: a part that is small, or that nobody asked for. */
  quiet?: boolean
  onError?(message: string): void
}

/** What browsers say of a part of the app that could not be fetched, each in its own words. */
const NOT_FETCHED = /dynamically imported module|importing a module script|unable to preload/i

const LOST = 'This part of the app could not be loaded. Check the connection and try again, or reload the app if it was just updated.'

function reasonFor(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return NOT_FETCHED.test(message) ? LOST : message
}

export class Guard extends Component<GuardProps, { reason: string | null }> {
  override state: { reason: string | null } = { reason: null }

  static getDerivedStateFromError(error: unknown): { reason: string } {
    return { reason: reasonFor(error) }
  }

  override componentDidCatch(error: unknown): void {
    this.props.onError?.(reasonFor(error))
  }

  override componentDidUpdate(before: GuardProps): void {
    if (this.state.reason !== null && before.of !== this.props.of) this.setState({ reason: null })
  }

  override render(): ReactNode {
    const { reason } = this.state
    if (reason === null) return this.props.children
    if (this.props.quiet) return null
    return (
      <div className="file-message" role="alert">
        <h2>This could not be shown</h2>
        <p>{reason}</p>
        <p>Your text is safe, and the rest of the app works.</p>
        <button type="button" className="btn" onClick={() => this.setState({ reason: null })}>
          Try again
        </button>
        {/* Some browsers do not ask twice for a part that did not come, until the page is there anew. */}
        {reason === LOST && (
          <button type="button" className="btn" onClick={() => location.reload()}>
            Reload the app
          </button>
        )}
      </div>
    )
  }
}
