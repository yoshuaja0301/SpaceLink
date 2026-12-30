/**
 * The AI apps SpaceLink knows, and how to hand one of them a question. The same
 * apps, with the same ids, are in `crates/spacelink-memory/src/app.rs`.
 *
 * An app is opened with the text ready and not sent: whoever presses the
 * button sees it first. Only the question goes along, and no passage.
 */

/** As the server is told: `Actor.id`. */
export type AiAppId =
  | 'claude-code'
  | 'claude-desktop'
  | 'codex'
  | 'antigravity'
  | 'gemini-cli'
  | 'openclaw'
  | 'copilot'
  | 'cursor'

/** The apps that can be opened with a text, as the links of the desktop app name them. */
export type OpenedApp = 'claude-code' | 'claude' | 'codex'

export interface AiApp {
  id: AiAppId
  /** For people to read. */
  name: string
  /** Left out: there is no address that opens it with a text. */
  opens?: OpenedApp
}

export const AI_APPS: readonly AiApp[] = [
  { id: 'claude-code', name: 'Claude Code', opens: 'claude-code' },
  { id: 'claude-desktop', name: 'Claude', opens: 'claude' },
  { id: 'codex', name: 'ChatGPT Codex', opens: 'codex' },
  { id: 'antigravity', name: 'Gemini Antigravity' },
  { id: 'gemini-cli', name: 'Gemini' },
  { id: 'openclaw', name: 'OpenClaw' },
  { id: 'copilot', name: 'GitHub Copilot' },
  { id: 'cursor', name: 'Cursor' },
]

/** The longest question a link carries, in characters. */
export const LONGEST_QUESTION = 1000

/** A question as it is sent anywhere: on one line, and no longer than it may be. Empty when there is none. */
export function questionOf(text: string): string {
  return (
    text
      // Half a character is none, and cannot be sent.
      .replace(/\p{Cs}/gu, '')
      .replace(/[\s\p{Cc}]+/gu, ' ')
      .trim()
      .slice(0, LONGEST_QUESTION)
      .replace(/\p{Cs}$/u, '')
      .trimEnd()
  )
}

/** What the app is asked: the question, and that it is to answer from the notes, with its sources. */
export function askText(question: string): string {
  return (
    `${questionOf(question)} - Answer from my SpaceLink notes: use the tool recall with cite, ` +
    'put the source beside each sentence, and say so when the notes do not say.'
  )
}

/** Where each app takes a text. */
const OPENS: Readonly<Record<OpenedApp, string>> = {
  'claude-code': 'claude-cli://open?q=',
  claude: 'claude://claude.ai/new?q=',
  codex: 'codex://new?prompt=',
}

/**
 * The link that opens the app with that text. In the desktop app it is one of
 * its own (`spacelink-ask:`), and that one makes the text itself; in a browser
 * it is the address of the AI app.
 */
export function askLink(app: OpenedApp, question: string, inDesktopApp: boolean): string {
  return inDesktopApp
    ? `spacelink-ask:${app}?question=${encodeURIComponent(questionOf(question))}`
    : `${OPENS[app]}${encodeURIComponent(askText(question))}`
}
