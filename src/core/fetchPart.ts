/**
 * Fetches a part of the app, and can do so again after it failed.
 *
 * Browsers from before autumn 2026 remember a part that could not be fetched for
 * as long as the page is open: `import()` then fails at once, without asking the
 * network. Under another address they do ask. Safari does not say which address
 * it was, so there only a reload helps.
 */

/** Where a browser's words name the script, as in "Failed to fetch dynamically imported module: https://…/part.js". */
const ADDRESS = /https?:\/\/[^\s?#]+\.js(?=$|[\s?#])/

let times = 0

export async function fetchPart<Part>(
  load: () => Promise<Part>,
  from: (address: string) => Promise<unknown> = (address) => import(/* @vite-ignore */ address),
): Promise<Part> {
  try {
    return await load()
  } catch (error) {
    const address = ADDRESS.exec(error instanceof Error ? error.message : String(error))?.[0]
    if (address === undefined) throw error
    times += 1
    return (await from(`${address}?again=${times}`)) as Part
  }
}
