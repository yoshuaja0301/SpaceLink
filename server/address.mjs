// @ts-check
/**
 * Where an address leads: to this computer and the network at home, out into the
 * world, or to somewhere no request of this server has any business.
 *
 * Whoever connects to an address somebody typed asks here first, and then connects
 * to the very number that was judged. A name can lead elsewhere a moment later.
 * `crates/spacelink-server/src/common/address.rs` is the same in Rust, and
 * `testing/fixtures/addresses.json` is what both are held to.
 */
import { lookup } from 'node:dns/promises'
import { isIPv4, isIPv6 } from 'node:net'

/** @typedef {'own' | 'outside' | 'never'} Where */
/** How a name is looked up: every number it leads to. @typedef {(name: string) => Promise<string[]>} Lookup */

/** @param {string} ip */
const numberOf = (ip) => ip.split('.').reduce((sum, part) => sum * 256 + Number(part), 0)

/** @param {string[]} networks such as `10.0.0.0/8` @returns {(ip: number) => boolean} */
const within = (...networks) => {
  const ranges = networks.map((network) => {
    const [first, bits] = network.split('/')
    const from = numberOf(first)
    return { from, to: from + 2 ** (32 - Number(bits)) }
  })
  return (ip) => ranges.some(({ from, to }) => ip >= from && ip < to)
}

const isHome = within(
  '127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16',
  '100.64.0.0/10', // Tailscale
)
/** Where some hosting companies hand a server its secrets, although the number looks like any other. */
const isSecret = within('100.100.100.200/32', '168.63.129.16/32')
const isNowhere = within(
  '0.0.0.0/8',
  '169.254.0.0/16', // one cable only, and where most of those companies have their secrets
  '192.0.0.0/24', '192.0.2.0/24', '198.51.100.0/24', '203.0.113.0/24', '198.18.0.0/15',
  '224.0.0.0/4', '240.0.0.0/4',
)

/** The eight numbers of an address of the new kind. @param {string} ip one that `isIPv6` takes */
function wordsOf(ip) {
  // The last two can be written as an old address.
  const text = ip.replace(/\d+\.\d+\.\d+\.\d+$/, (old) => {
    const number = numberOf(old)
    return `${Math.floor(number / 65536).toString(16)}:${(number % 65536).toString(16)}`
  })
  const [head, tail] = text.split('::').map((half) => (half === '' ? [] : half.split(':')))
  const words = tail ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head
  return words.map((word) => parseInt(word, 16))
}

/** The old address inside one of the new kind (`::ffff:192.168.1.20`), or null. @param {number[]} words */
function oldInside(words) {
  if (words[5] !== 0xffff || words.slice(0, 5).some((word) => word !== 0)) return null
  return [words[6] >> 8, words[6] & 255, words[7] >> 8, words[7] & 255].join('.')
}

/**
 * An address in the one way it is written down, so two spellings of it are the
 * same text. What is no address stays as it is.
 * @param {string} ip
 */
export function writtenIp(ip) {
  if (!isIPv6(ip) || ip.includes('%')) return ip
  const words = wordsOf(ip)
  const old = oldInside(words)
  if (old !== null) return old
  // The longest row of noughts is left out, and of two as long the first.
  let from = 0
  let longest = 1
  for (let at = 0; at < 8; at += 1) {
    let end = at
    while (end < 8 && words[end] === 0) end += 1
    if (end - at > longest) [from, longest] = [at, end - at]
  }
  const text = words.map((word) => word.toString(16))
  if (longest === 1) return text.join(':')
  return `${text.slice(0, from).join(':')}::${text.slice(from + longest).join(':')}`
}

/**
 * Whether that is at home, out in the world, or nowhere anybody should be sent.
 * @param {string} ip what cannot be read as one is `never`
 * @returns {Where}
 */
export function whereTo(ip) {
  if (isIPv4(ip)) {
    const number = numberOf(ip)
    // Before the networks at home: one of these is inside Tailscale's.
    if (isSecret(number)) return 'never'
    if (isHome(number)) return 'own'
    return isNowhere(number) ? 'never' : 'outside'
  }
  if (!isIPv6(ip) || ip.includes('%')) return 'never'
  const words = wordsOf(ip)
  const old = oldInside(words)
  if (old !== null) return whereTo(old)
  const written = writtenIp(ip)
  if (written === '::1') return 'own'
  if (written === 'fd00:ec2::254' || written === 'fd20:ce::254') return 'never' // secrets again
  if ((words[0] & 0xfe00) === 0xfc00) return 'own'
  // Only this part of the new addresses is given to anybody.
  if ((words[0] & 0xe000) !== 0x2000) return 'never'
  // Old bridges, behind which there is an old address nobody has judged, and examples.
  if (words[0] === 0x2001 && (words[1] < 0x200 || words[1] === 0xdb8)) return 'never'
  if (words[0] === 0x2002 || (words[0] === 0x3fff && words[1] < 0x1000)) return 'never'
  return 'outside'
}

/** Whether that is the computer this runs on. @param {string} ip */
export function onThisComputer(ip) {
  const written = writtenIp(ip)
  return written === '::1' || (isIPv4(written) && written.startsWith('127.'))
}

/** @type {Lookup} */
const ask = async (name) => (await lookup(name, { all: true, order: 'verbatim' })).map(({ address }) => address)

/**
 * Where a name leads now, in the order the system gives, each number once.
 * A name nobody knows leads nowhere.
 * @param {string} name or an address, which leads to itself
 * @param {Lookup} [lookUp]
 * @returns {Promise<{ ip: string, where: Where }[]>}
 */
export async function lookedUp(name, lookUp = ask) {
  const found = isIPv4(name) || isIPv6(name) ? [name] : await lookUp(name).catch(() => [])
  return [...new Set(found.map(writtenIp))].map((ip) => ({ ip, where: whereTo(ip) }))
}

/** `form`: it is not written like an address. `place`: it is one, and not at home. @typedef {'form' | 'place'} Say */

/**
 * The address of a program on one's own PC, as somebody typed it.
 *
 * Held to its form before anything reads it as an address: most readers take
 * `2130706433`, `0177.0.0.1` and a line break in the middle for something, and
 * nobody types those on purpose.
 * @param {unknown} typed
 * @returns {{ kept: string, host: string, port: number } | { kept: null, say: Say }}
 */
export function typedAddress(typed) {
  /** @param {Say} say @returns {{ kept: null, say: Say }} */
  const refused = (say) => ({ kept: null, say })
  if (typeof typed !== 'string') return refused('form')
  const parts = /^(https?):\/\/(?:\[([0-9a-f:.]+)\]|([a-z0-9._-]+))(?::(\d{1,5}))?(?:\/|\/v1\/?)?$/.exec(typed.trim().toLowerCase())
  if (!parts) return refused('form')
  const [, scheme, inBrackets, name, digits] = parts
  const usual = scheme === 'http' ? 80 : 443
  const port = digits === undefined ? usual : Number(digits)
  if (port < 1 || port > 65535) return refused('form')
  if (inBrackets !== undefined ? !isIPv6(inBrackets) : !isIPv4(name) && !isName(name)) return refused('form')
  const host = writtenIp(inBrackets ?? name)
  if ((isIPv4(host) || isIPv6(host)) && whereTo(host) !== 'own') return refused('place')
  const shown = isIPv6(host) ? `[${host}]` : host
  return { kept: `${scheme}://${shown}${port === usual ? '' : `:${port}`}`, host, port }
}

/** @param {string} name small letters, figures, points and lines */
function isName(name) {
  const parts = name.split('.')
  if (name.length > 253 || parts.some((part) => !/^(?!-)[a-z0-9_-]{1,63}(?<!-)$/.test(part))) return false
  // A name that ends in a number is an address to whoever looks it up.
  return !/^(?:\d+|0x[0-9a-f]*)$/.test(parts[parts.length - 1])
}
