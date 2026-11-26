// Local SMTP catcher for development: nothing leaves your PC.
//   node scripts/local-smtp-server.mjs [port] [outDir]
// Defaults: port 2525, STARTTLS with a self-signed certificate,
// username "test@localhost.test", password "testpass".
// Each received message is written to outDir as an .eml file.
//
// In Mail Studio Pro, add a Custom SMTP account: host 127.0.0.1, port 2525,
// STARTTLS, those credentials, and tick "Allow self-signed certificates".
//
// Inbox placement lab (optional): MSP_LAB_IMAP_PORT=1143 also starts a local IMAP server
// holding test mailboxes (MSP_LAB_SEEDS="one@seed.test,two@seed.test", password "seedpass",
// security "None"). Messages to those addresses are filed in INBOX, or in Junk when the
// sending login is listed in MSP_LAB_JUNK_FROM="second@localhost.test", or dropped when it
// is listed in MSP_LAB_DROP_FROM. This simulates providers filtering per sending account.
import { SMTPServer } from 'smtp-server'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const port = Number(process.argv[2] ?? 2525)
const outDir = resolve(process.argv[3] ?? 'local-mail')
const USER = process.env.MSP_SMTP_USER ?? 'test@localhost.test'
const PASS = process.env.MSP_SMTP_PASS ?? 'testpass'
// Extra logins: MSP_SMTP_USERS="user2@x:pass2,user3@x:pass3"
const USERS = Object.fromEntries([[USER, PASS], ...(process.env.MSP_SMTP_USERS ?? '').split(',').filter(Boolean).map((p) => p.split(':'))])
// Addresses to reject as non-existent (550 5.1.1): MSP_SMTP_REJECT="a@x,b@x"
const list = (v) => new Set((v ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))
const REJECT = list(process.env.MSP_SMTP_REJECT)
mkdirSync(outDir, { recursive: true })
let count = 0

// ---- optional IMAP lab ----
const LAB_PORT = Number(process.env.MSP_LAB_IMAP_PORT ?? 0)
const SEEDS = list(process.env.MSP_LAB_SEEDS ?? 'one@seed.test,two@seed.test,three@seed.test')
const JUNK_FROM = list(process.env.MSP_LAB_JUNK_FROM)
const DROP_FROM = list(process.env.MSP_LAB_DROP_FROM)
// Reputation drop mid-campaign: MSP_LAB_JUNK_AFTER="login:N" files that login's test copies in Junk once it has sent N emails.
const JUNK_AFTER = Object.fromEntries((process.env.MSP_LAB_JUNK_AFTER ?? '').split(',').filter(Boolean).map((p) => { const [u, n] = p.split(':'); return [u.trim().toLowerCase(), Number(n)] }))
const sentBy = {}
let imap = null
if (LAB_PORT) {
  const { default: hoodiecrow } = await import('hoodiecrow-imap')
  imap = hoodiecrow({
    plugins: ['SPECIAL-USE', 'ID', 'ENABLE', 'UIDPLUS'],
    storage: { INBOX: {}, '': { separator: '/', folders: { Junk: { 'special-use': '\\Junk' }, Sent: { 'special-use': '\\Sent' } } } },
    users: Object.fromEntries([...SEEDS].map((u) => [u, { password: 'seedpass' }]))
  })
  imap.listen(LAB_PORT, '127.0.0.1', () => console.log(`Inbox lab IMAP on 127.0.0.1:${LAB_PORT} for ${[...SEEDS].join(', ')} (password seedpass)`))
}

const server = new SMTPServer({
  authMethods: ['PLAIN', 'LOGIN'],
  logger: false,
  onAuth(auth, _s, cb) {
    if (USERS[auth.username] && USERS[auth.username] === auth.password) return cb(null, { user: auth.username })
    const err = new Error('5.7.8 Authentication credentials invalid')
    err.responseCode = 535
    console.log(`AUTH rejected for ${auth.username}`)
    cb(err)
  },
  onRcptTo(address, _s, cb) {
    if (REJECT.has(address.address.toLowerCase())) {
      const err = new Error('5.1.1 Recipient address rejected: user unknown')
      err.responseCode = 550
      return cb(err)
    }
    cb()
  },
  onData(stream, session, cb) {
    const chunks = []
    stream.on('data', (c) => chunks.push(c))
    stream.on('end', () => {
      count++
      const raw = Buffer.concat(chunks)
      const file = join(outDir, `${Date.now()}-${count}.eml`)
      writeFileSync(file, raw)
      const to = session.envelope.rcptTo.map((r) => r.address.toLowerCase())
      console.log(`Received #${count} from ${session.envelope.mailFrom?.address} to ${to.join(', ')} → ${file}`)
      const login = String(session.user ?? '').toLowerCase()
      sentBy[login] = (sentBy[login] ?? 0) + 1
      if (imap && to.some((a) => SEEDS.has(a))) {
        if (!DROP_FROM.has(login)) {
          const folder = JUNK_FROM.has(login) || (JUNK_AFTER[login] && sentBy[login] > JUNK_AFTER[login]) ? 'Junk' : 'INBOX'
          imap.appendMessage(folder, [], false, raw.toString('binary'))
          console.log(`  → test mailbox ${folder} (${login} has sent ${sentBy[login]})`)
        } else console.log('  → test copy dropped (lab rule)')
      }
      cb()
    })
  }
})

server.listen(port, '127.0.0.1', () => {
  console.log(`Local SMTP server listening on 127.0.0.1:${port} (STARTTLS, self-signed). Saving to ${outDir}`)
})
