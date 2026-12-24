/**
 * SpaceLink — what is asked of a server's history and of the suggestions that
 * wait there. Fetched when somebody first looks: most readers never do, and
 * everybody waits for what is in the first download.
 */
import type { ChangeEntry, ChangeQuery, NotePath, Proposal, ProposalQuery, VaultHistory } from '../../types'
import { canonicalPath } from './paths'

/** What the vault's connection does for these. */
export interface Asking {
  request(path: string, init: RequestInit & { carries?: number }): Promise<Response>
  /** Something long, with its pieces as they come; see `receive` in `remoteVault.ts`. */
  receive(path: string): Promise<{ response: Response; pieces: AsyncGenerator<Uint8Array> }>
  textOf(pieces: AsyncGenerator<Uint8Array>): Promise<string>
  /** The server's own words out of a refusal, as the error to throw. */
  saidNo(body: string, otherwise: string): Error
}

export type HistoryCalls = Required<
  Pick<VaultHistory, 'list' | 'text' | 'present' | 'forget' | 'proposals' | 'proposalText' | 'settle'>
>

export function historyCalls({ request, receive, textOf, saidNo }: Asking): HistoryCalls {
  /** Ask for something of the history, as JSON. A refusal is thrown in the server's words. */
  async function ask<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await request(path, { ...init, carries: 0 })
    const body = await response.text()
    if (!response.ok) throw saidNo(body, `The server could not read the history (${response.status}).`)
    return JSON.parse(body) as T
  }
  const tell = <T>(path: string, what: object): Promise<T> =>
    ask<T>(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(what) })

  /**
   * The bytes at `path` and the hash the server gives them, or why there are none.
   * As long as they keep coming they are waited for: how many there are is not
   * known, and a picture on a slow line takes its time.
   */
  async function bytesAt(path: string): Promise<{ data: Blob; hash: string } | { status: number; error: Error }> {
    const { response, pieces } = await receive(path)
    if (!response.ok) {
      const error = saidNo(await textOf(pieces), `The server could not send that version (${response.status}).`)
      return { status: response.status, error }
    }
    const parts: BlobPart[] = []
    for await (const piece of pieces) parts.push(piece as Uint8Array<ArrayBuffer>)
    const type = response.headers.get('content-type') ?? ''
    return { data: new Blob(parts, { type }), hash: response.headers.get('etag')?.replace(/^"|"$/g, '') ?? '' }
  }
  const textAt = async (of: string, id: string, side: string): Promise<Blob> => {
    const found = await bytesAt(`/api/${of}/text?id=${encodeURIComponent(id)}&side=${side}`)
    if ('error' in found) throw found.error
    return found.data
  }
  const asked = (query: ChangeQuery | ProposalQuery): URLSearchParams => {
    const search = new URLSearchParams()
    const path = query.path === undefined ? undefined : canonicalPath(query.path)
    for (const [name, value] of Object.entries({ ...query, path })) if (value !== undefined) search.set(name, String(value))
    return search
  }

  return {
    async list(query: ChangeQuery = {}) {
      const page = await ask<{ entries: ChangeEntry[]; next?: string | null }>(`/api/history?${asked(query)}`)
      return { entries: page.entries, next: page.next ?? null }
    },
    text: (id, side) => textAt('history', id, side),
    async present(path: NotePath) {
      const found = await bytesAt(`/api/file?path=${encodeURIComponent(canonicalPath(path))}`)
      if (!('error' in found)) return found
      if (found.status === 404) return null
      throw found.error
    },
    async forget(path: NotePath) {
      return (await tell<{ forgotten: number }>('/api/history/forget', { path: canonicalPath(path) })).forgotten
    },
    async proposals(query: ProposalQuery = {}) {
      const page = await ask<{ proposals: Proposal[]; next?: string | null; waiting: number }>(`/api/proposals?${asked(query)}`)
      return { proposals: page.proposals, next: page.next ?? null, waiting: page.waiting }
    },
    proposalText: (id, side) => textAt('proposals', id, side),
    async settle(id, result, reason) {
      await tell('/api/proposals/settle', { id, result, ...(reason ? { reason } : {}) })
    },
  }
}
