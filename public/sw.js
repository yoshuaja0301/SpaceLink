/**
 * Service worker for SpaceLink.
 *
 * Deliberately small, because a service worker that guesses wrong is worse than
 * none: it can serve a stale app forever, or hand back yesterday's note as if
 * it were today's. Three rules only:
 *
 *   1. `/api/` is never touched. Notes always come from the server, so a device
 *      can never show content the vault no longer has.
 *   2. Built assets are content-hashed, so they are safe to keep forever.
 *      Everything else — the app shell above all — is fetched fresh, with the
 *      cached copy used only when the network genuinely fails.
 *   3. What a phone shares with the app arrives as a form. It is kept here for
 *      the app to ask about, and no server is told.
 *
 * Caching only what it intercepts is not enough to be usable offline, though.
 * A worker is not in charge of the page that installs it — that page has
 * already fetched everything by the time `clients.claim()` lands — so on a
 * first visit this cached precisely nothing, and the app needed three visits
 * before it survived losing the network. It now fills the cache during
 * `install` instead, from a list the build writes below.
 */

/** Written by `build/precache.mjs` at build time; see the note above. */
const PRECACHE = self.__SPACELINK_PRECACHE__ ?? ['./']

/*
 * Named after the bytes it holds, so `activate` retires the previous build
 * exactly and there is no version anybody has to remember to bump. A build
 * without the plugin gets 'dev' and behaves as it always did.
 */
const CACHE = `spacelink-${self.__SPACELINK_BUILD__ ?? 'dev'}`

/** What was shared and is not answered yet. It belongs to no build. `src/ui/outside/act.ts` reads it. */
const SHARED = 'spacelink-shared'
/** Any website can send such a text, so there is an end to it. */
const MOST_SHARED = 20
const MOST_CHARACTERS = 100_000

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE)
      // One at a time and best-effort: `cache.addAll` is all-or-nothing, and a
      // single missing font would otherwise cost the whole offline app. Also
      // `reload`, so installing cannot bless a stale copy out of the HTTP
      // cache. What is really being promised here is checked in e2e/12.
      const results = await Promise.allSettled(
        PRECACHE.map((url) => cache.add(new Request(url, { cache: 'reload' }))),
      )
      const failed = results.filter((result) => result.status === 'rejected').length
      if (failed) console.warn(`SpaceLink: ${failed} of ${PRECACHE.length} files did not precache`)

      // Take over as soon as this worker is ready rather than waiting for every
      // tab to close, so a fix is never one reload away from arriving.
      await self.skipWaiting()
    })(),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name !== CACHE && name !== SHARED) await caches.delete(name)
      }
      await self.clients.claim()
    })(),
  )
})

/*
 * Every lookup ignores `Vary`, and it has to.
 *
 * Vite tags its entry script and stylesheet `crossorigin`, so the page asks for
 * them with an `Origin` header — while a precache request, built here from a
 * bare URL, has none. Any server that answers `Vary: Origin` (Vite's own
 * preview does, and so do most CDNs) therefore makes the browser treat those as
 * different entries, and every precached asset misses. The app then serves its
 * shell from cache offline and cannot load a line of itself.
 *
 * This cache is keyed by URL on purpose — hashed assets are immutable and the
 * shell has one form — so `Vary` has nothing to tell us.
 */
const BY_URL = { ignoreVary: true }

/** The share before this one: two at once would take the same key, and one would be gone. */
let before = Promise.resolve()

/**
 * Keep the text of a form for the app. Answers what the app says about it when
 * it was not kept: whoever shared it still has it, and one that waits here may
 * be nowhere else. So a new one never pushes out an old one.
 */
async function keepShared(request) {
  const form = await request.formData()
  let cut = false
  const part = (name) => {
    const value = form.get(name)
    if (typeof value !== 'string') return ''
    if (value.length <= MOST_CHARACTERS) return value
    cut = true
    // Never half of a character.
    return value.slice(0, MOST_CHARACTERS).replace(/[\uD800-\uDBFF]$/, '')
  }
  const shared = { title: part('title'), text: part('text'), url: part('url'), ...(cut && { cut }) }
  if (`${shared.title}${shared.text}${shared.url}`.trim() === '') return 'empty'
  const cache = await caches.open(SHARED)
  const taken = (await cache.keys()).map(({ url }) => Number(url.slice(url.lastIndexOf('/') + 1)))
  if (taken.length >= MOST_SHARED) return 'full'
  const at = Math.max(Date.now(), ...taken.map((one) => one + 1))
  await cache.put(new URL(`./shared-text/${at}`, self.registration.scope).href, new Response(JSON.stringify({ ...shared, at })))
  return null
}

/** Keep it, and show the app. Any website can send such a form, so it ends in the dialog that asks, as a link does. */
async function takeShared(request) {
  // Not a form, or no room on the phone.
  const kept = before.then(() => keepShared(request)).catch(() => 'failed')
  before = kept
  const not = await kept
  return Response.redirect(new URL(`./#/shared${not === null ? '' : `?not=${not}`}`, self.registration.scope).href, 303)
}

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method === 'POST' && request.url === new URL('./share', self.registration.scope).href) {
    event.respondWith(takeShared(request))
    return
  }
  if (request.method !== 'GET') return

  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  // The vault, and anything that could carry a token, stays off the cache.
  if (url.pathname.startsWith('/api/')) return

  const isHashedAsset = url.pathname.startsWith('/assets/')

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE)

      if (isHashedAsset) {
        const hit = await cache.match(request, BY_URL)
        if (hit) return hit
        const response = await fetch(request)
        if (response.ok) void cache.put(request, response.clone())
        return response
      }

      // Everything else: the network is the truth, the cache is the safety net.
      try {
        const response = await fetch(request)
        if (response.ok) void cache.put(request, response.clone())
        return response
      } catch (error) {
        const hit = await cache.match(request, BY_URL)
        if (hit) return hit
        if (request.mode === 'navigate') {
          const shell = await cache.match('./', BY_URL)
          if (shell) return shell
        }
        throw error
      }
    })(),
  )
})

/*
 * Chrome on Android shows a notification through this worker only, and a tap on
 * it does nothing but close it unless something is done here. The page itself
 * still shows the reminder, with its button, so it only has to be brought up.
 */
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(
    (async () => {
      const { scope } = self.registration
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const pages = windows.filter((page) => page.url.startsWith(scope))
      const page = pages.find((one) => one.visibilityState === 'visible') ?? pages[0]
      try {
        if (page) return await page.focus()
      } catch {
        // The browser would not bring that one up: another is better than none.
      }
      return self.clients.openWindow(scope)
    })(),
  )
})
