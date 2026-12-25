/**
 * SpaceLink — whether a SpaceLink server gave this page. That server is then the
 * one meant: its address is known, and nobody has to type it.
 */

/** The address of that server, or null. Never in the desktop app, which is its own server: there another PC is meant. */
export async function ownServer(): Promise<string | null> {
  if ('isTauri' in window) return null
  try {
    const answer = await fetch(`${location.origin}/api/health`)
    const { service } = (await answer.json()) as { service?: string }
    return service === 'spacelink' ? location.origin : null
  } catch {
    return null
  }
}
