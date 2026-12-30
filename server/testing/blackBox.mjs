// @ts-check
/**
 * `npm run test:server-black-box`: the tests that talk to the server, run
 * against a server program instead of the server built in the test process.
 *
 * The program is whatever `SPACELINK_SERVER_CMD` names — another build of the
 * server, say `SPACELINK_SERVER_CMD=/path/to/spacelink-server`. Left unset, it
 * is this repository's own `node server/index.mjs`, run as a program: that is
 * the reference the other build has to match, and the check that the harness
 * itself drives a program correctly. Anything after `--` goes to vitest.
 */
import { spawn } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { NODE_ENTRY } from './serverUnderTest.mjs'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const FILES = [
  'server/server.test.mjs',
  'server/history.test.mjs',
  'server/access.test.mjs',
  'server/accessRandom.test.mjs',
  'server/proposals.test.mjs',
  'server/meaning.test.mjs',
  'server/models.test.mjs',
  'server/framing.test.mjs',
  'server/unread.test.mjs',
  'src/core/vault/remoteVault.test.ts',
]

if (!process.env.SPACELINK_SERVER_CMD?.trim()) {
  process.env.SPACELINK_SERVER_CMD = JSON.stringify([process.execPath, NODE_ENTRY])
}
process.stdout.write(`Server under test: ${process.env.SPACELINK_SERVER_CMD}\n`)

const vitest = spawn(process.execPath, [join(REPO, 'node_modules', 'vitest', 'vitest.mjs'), 'run', ...FILES, ...process.argv.slice(2)], {
  cwd: REPO,
  stdio: 'inherit',
})
vitest.once('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
