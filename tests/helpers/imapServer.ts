// Local IMAP server for tests (hoodiecrow-imap): one mailbox tree shared by all seed users,
// with INBOX, a \Junk spam folder and an "Updates" folder that stands in for a filter rule.
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
// eslint-disable-next-line @typescript-eslint/no-require-imports
const hoodiecrow = require('hoodiecrow-imap') as (options: Record<string, unknown>) => HoodiecrowServer

interface HoodiecrowServer {
  listen(port: number, host: string, cb: () => void): void
  close(cb?: () => void): void
  appendMessage(mailbox: string, flags: string[], internaldate: Date | false, raw: string): void
  address?: () => { port: number }
  server?: { address(): { port: number } }
}

export interface TestImap {
  port: number
  deliver(folder: 'INBOX' | 'Junk' | 'Updates', raw: string): void
  reset(): void
  close(): Promise<void>
}

const USERS = ['one@seed.test', 'two@seed.test', 'three@seed.test']
const storage = () => ({
  INBOX: {},
  '': { separator: '/', folders: { Junk: { 'special-use': '\\Junk' }, Sent: { 'special-use': '\\Sent' }, Updates: {} } }
})

let nextPort = 14300 + Math.floor(Math.random() * 500)

export async function startTestImap(): Promise<TestImap> {
  const port = nextPort++
  const make = () =>
    hoodiecrow({
      plugins: ['SPECIAL-USE', 'ID', 'ENABLE', 'UIDPLUS'],
      storage: storage(),
      users: Object.fromEntries(USERS.map((u) => [u, { password: 'seedpass' }]))
    })
  let server = make()
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r))
  return {
    port,
    deliver: (folder, raw) => server.appendMessage(folder, [], false, raw.replace(/\r?\n/g, '\r\n')),
    reset: () => {
      // Empty the folders by restarting on the same port.
      const old = server
      server = make()
      old.close()
      server.listen(port, '127.0.0.1', () => undefined)
    },
    close: () => new Promise<void>((r) => server.close(() => r()))
  }
}
