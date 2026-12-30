// @ts-check
/**
 * Server configuration and the access token.
 *
 * The token is the only thing standing between the internet and the user's
 * notes once a tunnel is running, so it is 256 bits of CSPRNG output, compared
 * in constant time, and stored outside the vault — a token that lived inside
 * the synced folder would travel to every device it was meant to protect.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, link, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { LEVELS } from './access.mjs'
import { notARule, RuleError } from './keys.mjs'

/**
 * Where the token and the accounts live.
 *
 * `~/.spacelink` now, `~/.spacefore` before the app was renamed. The old folder
 * is used when it is the only one there, because the alternative is silent: a
 * server that started against a fresh directory would mint a new token and find
 * no accounts, and every paired device would be turned away with nothing
 * explaining why. Once `~/.spacelink` exists it wins, so nothing is ever read
 * from two places at once.
 */
function configDirectory() {
  const current = join(homedir(), '.spacelink')
  const previous = join(homedir(), '.spacefore')
  if (existsSync(current)) return current
  return existsSync(previous) ? previous : current
}

const CONFIG_DIRECTORY = configDirectory()
const CONFIG_FILE = join(CONFIG_DIRECTORY, 'server.json')
/** Accounts and their sessions. Beside the token, and just as private. */
const ACCOUNTS_FILE = join(CONFIG_DIRECTORY, 'accounts.json')
/** Where the language model for search by meaning lives, once somebody turned that on. */
const MEANING_DIRECTORY = join(CONFIG_DIRECTORY, 'meaning')

export function generateToken() {
  return randomBytes(32).toString('base64url')
}

/**
 * Compare two tokens without leaking their contents through timing.
 * @param {string} a
 * @param {string} b
 */
export function tokensMatch(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  // timingSafeEqual throws on a length mismatch, which would itself leak the
  // length; hash-free padding keeps the comparison uniform.
  if (left.length !== right.length) {
    timingSafeEqual(left, left)
    return false
  }
  return timingSafeEqual(left, right)
}

/** A stored token shorter than this is replaced, and a shorter `--token` is warned about. */
export const MIN_TOKEN_LENGTH = 32

/**
 * Load the stored token, creating one on first run.
 * @returns {Promise<{ token: string, created: boolean, file: string }>}
 */
export async function loadOrCreateToken() {
  try {
    const raw = await readFile(CONFIG_FILE, 'utf8')
    const parsed = JSON.parse(raw)
    if (typeof parsed?.token === 'string' && parsed.token.length >= MIN_TOKEN_LENGTH) {
      // The token is the whole of the vault's access, and this file is read on
      // every start and rewritten on none — so a file left readable by every
      // account on the machine, by an older build or by whatever copied it
      // here, stayed that way for as long as it was valid. Measured: 644 in,
      // 644 out, token kept. Tightened on the way past, which costs nothing
      // when it is already right.
      await tightenMode(CONFIG_FILE)
      return { token: parsed.token, created: false, file: CONFIG_FILE }
    }
  } catch {
    // No config yet, or an unreadable one: fall through and write a fresh token.
  }
  const token = generateToken()
  await mkdir(CONFIG_DIRECTORY, { recursive: true, mode: 0o700 })
  // Through a temporary file and a rename, for two reasons. A power cut in the
  // middle of a plain write would leave half a file, and half a file is a
  // fresh token on the next start and every paired device sent to copy it
  // again. And `mode` on a write applies only to a file being created: a
  // fresh token written over a file that already existed, readable by all,
  // kept that file's mode — measured, 644 — while the rename always lands the
  // new file with its own.
  const temporary = `${CONFIG_FILE}.${randomBytes(6).toString('hex')}.tmp`
  await writeFile(temporary, `${JSON.stringify({ token }, null, 2)}\n`, { mode: 0o600 })
  await rename(temporary, CONFIG_FILE)
  return { token, created: true, file: CONFIG_FILE }
}

/**
 * Which PC this is, in the names of the history files it writes: eight hex
 * digits, kept in a file `device` in `folder`. A vault in a synced folder is
 * changed by several, and each writes only its own files.
 *
 * Null when it cannot be kept, and a name is then made for this process alone:
 * no reason not to start. Only SpaceLink's own folder is made for it; a folder
 * somebody named may be on a drive that is away.
 * @param {string} [folder]
 * @returns {Promise<string | null>}
 */
export async function loadOrCreateDevice(folder = CONFIG_DIRECTORY) {
  const file = join(folder, 'device')
  const kept = async () => {
    const text = (await readFile(file, 'utf8').catch(() => '')).trim()
    return /^[0-9a-f]{8}$/.test(text) ? text : null
  }
  const device = await kept()
  if (device) return device
  const made = randomBytes(4).toString('hex')
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`
  try {
    if (folder === CONFIG_DIRECTORY) await mkdir(folder, { recursive: true, mode: 0o700 })
    await writeFile(temporary, `${made}\n`, { mode: 0o600 })
    // A link is never made over what is there: of two servers started at once
    // one gives the PC its name, and the other reads it.
    const first = await link(temporary, file).then(
      () => true,
      () => false,
    )
    if (first) return made
    const other = await kept()
    if (other) return other
    // Something else is in it, or this disk knows no links.
    await rename(temporary, file)
    return (await kept()) ?? made
  } catch {
    return null
  } finally {
    await rm(temporary, { force: true }).catch(() => {})
  }
}

/**
 * Make `file` readable by its owner only, when it is not already.
 *
 * Exported because the accounts file needs exactly this and needs it for the
 * same reason: it is written 0600 and read on every start, so one that arrived
 * some other way — restored from a backup, unpacked from an archive that did
 * not carry modes, copied under a different umask — kept the mode it arrived
 * with for as long as nobody wrote to it. Measured on `accounts.json`, which
 * holds every password hash and every session id: 644 in, served, 644 still.
 *
 * A file that is not there, or not ours to change, is not an error. Refusing
 * to start over a mode would be worse than the mode.
 *
 * @param {string} file
 */
export async function tightenMode(file) {
  const info = await stat(file)
  if ((info.mode & 0o077) !== 0) await chmod(file, 0o600)
}

/**
 * One `--access`: `<folder>=<what>`, or `<what>` alone for everything that is
 * not named. Split at the last `=`, since a folder may have one in its name.
 * @param {string} typed
 * @returns {import('./access.mjs').Rule}
 */
function ruleFrom(typed) {
  const at = typed.lastIndexOf('=')
  const access = typed.slice(at + 1).trim()
  const names = typed.slice(0, Math.max(at, 0)).trim().split(/[\\/]+/).filter((name) => name !== '')
  const known = LEVELS.some((level) => level === access)
  // `..`, or a name with nothing in it that Windows sees, is no folder.
  if (!known || names.some((name) => /^[. ]*$/.test(name))) throw notARule(typed)
  return { folder: names.join('/'), access }
}

/**
 * Parse the command line.
 *
 * The shape comes from the literal below and is not written out a second time
 * here. It was: an `@returns` listing nine fields while the function returned
 * fourteen, and the five it had fallen behind on were exactly the account
 * options — `--accounts`, `--add-account`, `--set-password`, `--list-accounts`,
 * `--password`. Every use of them was a type error nobody could see, because
 * nothing typechecked this folder. A second copy of a shape is a second thing
 * to keep true; the fields below say what they are, one at a time.
 *
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  const options = {
    vault: '',
    /**
     * Whether a folder was actually named, as opposed to the default below.
     *
     * Serving `./vault` when nobody said otherwise is a convenience. Writing
     * `./vault` into an account record is not: it is a folder the person never
     * chose, remembered permanently, and different depending on where they
     * happened to be standing when they typed the command.
     */
    vaultChosen: false,
    port: 4899,
    host: '127.0.0.1',
    /** @type {string | null} */
    token: null,
    /** @type {string | null} */
    accounts: null,
    /**
     * Account management, from the terminal and only from the terminal: there
     * is deliberately no sign-up endpoint for these to duplicate.
     * @type {string | null}
     */
    addAccount: null,
    /** @type {string | null} */
    setPassword: null,
    /** @type {string | null} */
    setVault: null,
    /** @type {string | null} */
    removeAccount: null,
    listAccounts: false,
    /** @type {string | null} */
    password: null,
    /**
     * Keys and rules, from the terminal like the accounts.
     * @type {string | null}
     */
    addAi: null,
    /** @type {string | null} */
    addPerson: null,
    /** @type {string | null} */
    setAccess: null,
    /** @type {string | null} */
    removeKey: null,
    listKeys: false,
    /** What every `--access` said. @type {import('./access.mjs').Rule[]} */
    access: [],
    /** @type {string | null} */
    keys: null,
    /**
     * Where the web app's built files are. Left out, the `dist` folder beside
     * `server/` is served, which is where `npm run build` puts it. Named for a
     * launcher that keeps the two apart — the tests point it at a folder that
     * is not there, so every server they start answers the same way whether it
     * is this one or another build of it.
     * @type {string | null}
     */
    dist: null,
    /** How long old versions are kept, and how much room they may take. */
    historyDays: 90,
    historySize: 1000,
    /** Get the language model for search by meaning, or delete it, and stop. */
    getMeaning: false,
    removeMeaning: false,
    /** Say which AI models are connected, or disconnect them all, and stop. */
    models: false,
    removeModels: false,
    /** @type {string | null} */
    tlsCert: null,
    /** @type {string | null} */
    tlsKey: null,
    printReady: false,
    help: false,
  }

  for (let i = 0; i < argv.length; i += 1) {
    const argument = argv[i]
    const value = () => {
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) throw new Error(`${argument} needs a value.`)
      i += 1
      return next
    }
    /** @param {number} least @param {number} most */
    const wholeNumber = (least, most) => {
      const typed = value()
      const number = /^\d{1,9}$/.test(typed) ? Number(typed) : -1
      if (number < least || number > most) {
        throw new Error(`${argument} must be a number from ${least} to ${most}, not "${typed}".`)
      }
      return number
    }
    switch (argument) {
      case '--vault':
        options.vault = value()
        break
      case '--port':
        options.port = Number(value())
        break
      case '--host':
        options.host = value()
        break
      case '--token':
        options.token = value()
        break
      case '--accounts':
        options.accounts = value()
        break
      case '--add-account':
        options.addAccount = value()
        break
      case '--set-password':
        options.setPassword = value()
        break
      case '--set-vault':
        options.setVault = value()
        break
      case '--remove-account':
        options.removeAccount = value()
        break
      case '--list-accounts':
        options.listAccounts = true
        break
      case '--password':
        options.password = value()
        break
      case '--add-ai':
        options.addAi = value()
        break
      case '--add-person':
        options.addPerson = value()
        break
      case '--set-access':
        options.setAccess = value()
        break
      case '--remove-key':
        options.removeKey = value()
        break
      case '--list-keys':
        options.listKeys = true
        break
      case '--access':
        options.access.push(ruleFrom(value()))
        break
      case '--keys':
        options.keys = value()
        break
      case '--dist':
        options.dist = value()
        break
      case '--history-days':
        options.historyDays = wholeNumber(1, 3650)
        break
      case '--history-size':
        options.historySize = wholeNumber(10, 100_000)
        break
      case '--get-meaning':
        options.getMeaning = true
        break
      case '--remove-meaning':
        options.removeMeaning = true
        break
      case '--models':
        options.models = true
        break
      case '--remove-models':
        options.removeModels = true
        break
      case '--tls-cert':
        options.tlsCert = value()
        break
      case '--tls-key':
        options.tlsKey = value()
        break
      case '--print-ready':
        options.printReady = true
        break
      case '--help':
      case '-h':
        options.help = true
        break
      default:
        if (argument.startsWith('--')) throw new Error(`Unknown option ${argument}.`)
        if (!options.vault) options.vault = argument
    }
  }

  // Port 0 asks the operating system for a free one. That is what a wrapper
  // launching this server wants: it cannot know which ports are already taken,
  // and it reads the real one back from the ready line.
  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) {
    throw new Error(`--port must be a number between 0 and 65535, not "${options.port}".`)
  }
  if ((options.tlsCert === null) !== (options.tlsKey === null)) {
    throw new Error('--tls-cert and --tls-key must be given together.')
  }
  if (options.token !== null) {
    // Trimmed, because the token is copied out of a terminal and a copy brings
    // a newline or a space with it more often than not. The server compares it
    // byte for byte, so that stray character is the difference between the
    // token that was handed out and the one being checked against.
    options.token = options.token.trim()
    // And a token with nothing in it is refused rather than used. `--token
    // "$SPACELINK_TOKEN"` with the variable unset is an empty string, not a
    // missing option: the server took it, found it falsy, quietly fell back to
    // the token in ~/.spacelink/server.json, and announced a token nobody had
    // asked for — while every device was configured with the one that was
    // meant to be passed.
    if (options.token === '') {
      throw new Error('--token was given nothing. Leave it out to use the stored token, or pass the token itself.')
    }
  }
  if (options.access.length > 0 && options.addAi === null && options.addPerson === null && options.setAccess === null) {
    // Passed over, a folder somebody meant to hide would be open to all.
    throw new RuleError('--access goes with --add-ai, --add-person or --set-access.')
  }
  if (options.dist !== null) options.dist = resolve(options.dist)
  options.vaultChosen = options.vault !== ''
  options.vault = options.vault ? resolve(options.vault) : resolve(process.cwd(), 'vault')
  return options
}

export const HELP = `
SpaceLink sync server — one vault, one owner, any number of devices.

  node server/index.mjs --vault ~/Notes [options]

Options
  --vault <dir>     Folder of Markdown files to serve. Created if missing.
  --port <number>   Port to listen on (default 4899). 0 asks the system for a
                    free one, which it then reports on the ready line below.
  --host <address>  Address to bind (default 127.0.0.1 — loopback only).
                    Use 0.0.0.0 to reach it from other devices on your network.
  --token <value>   Access token. Defaults to one stored in ~/.spacelink/server.json.
                    Surrounding whitespace is trimmed; an empty value is
                    refused rather than quietly falling back to the stored one.
  --dist <dir>      The built web app to serve (default: the dist folder beside
                    server/, which npm run build fills).
  --tls-cert <file> Certificate for HTTPS. Usually unnecessary: a tunnel
  --tls-key <file>  (Tailscale, Cloudflare) terminates TLS for you.
  --print-ready     Print one line of JSON on stdout once the server is
                    listening: {"spacelink":"ready","url":…,"port":…,"token":…,
                    "vault":…}. For a program launching this server — the macOS
                    app does — so it does not have to read the banner meant for
                    people.
  -h, --help        Show this.

Accounts — sign in from any device instead of pasting a token
  --add-account <email>   Make an account and ask for a password. The account
                          gets --vault as its folder of notes. Made here and
                          only here: the server has no sign-up page.
  --set-password <email>  Change a password. Every device signed in on that
                          account is signed out.
  --set-vault <email>     Point an account at another folder: the one named with
                          --vault. The password and the signed-in devices stay.
  --remove-account <email>
                          Remove an account and sign its devices out. The notes
                          stay where they are.
  --list-accounts         Show the accounts, where their notes live, and which
                          devices are signed in.
  --password <value>      Supply the password instead of being asked, for a
                          script. It will be visible in your shell history;
                          piping it in, one line per prompt, is not.
  --accounts <file>       Where accounts live (default ~/.spacelink/accounts.json).
                          An empty value (--accounts "") turns accounts off:
                          the server is reached with the access token alone.

Keys and rules — let an AI or a person in with only what they need
  --add-ai <name>         Make a key for an AI. It opens --vault. The key is shown once.
                          Without --access it may read everything, change Memory, and
                          suggest changes to the rest.
  --add-person <name>     Make a key for a person, who uses it as an access token.
  --access <folder>=<what>
                          What a key, an account or an app may do in a folder: none, read,
                          propose (AIs only) or write. Without <folder>= it counts for
                          everything not named. May be given more than once.
  --set-access <who>      Replace the rules of a key, an account (by email) or an app
                          with the ones given by --access.
  --remove-key <name>     Take a key away. Whoever used it is cut off within seconds.
  --list-keys             Show the keys, the apps and what each may do.
  --keys <file>           Where keys live (default keys.json beside the accounts file).
                          An empty value turns keys off.

History — every change is kept, with who made it and the text before
  --history-days <n>      How long old versions are kept, 1 to 3650 (default 90).
  --history-size <MB>     How much space they may take, 10 to 100000 (default 1000).

Search by meaning — find notes by what they say, also across languages
  --get-meaning           Fetch the language model (76 MB, once, from
                          huggingface.co) and stop. No note is ever sent.
  --remove-meaning        Delete it again.

AI models — answers from the notes, with a model you connect under Settings
  --models                List the connected models. Keys are never shown.
  --remove-models         Disconnect all of them and delete their keys.

See docs/SERVER.md for reaching it from other devices, and for keeping it
running in the background on a Mac.
`.trimStart()

export { ACCOUNTS_FILE, CONFIG_FILE, MEANING_DIRECTORY, dirname }
