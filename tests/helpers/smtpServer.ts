import { SMTPServer, type SMTPServerSession } from 'smtp-server'
import type { AddressInfo } from 'node:net'

export interface CapturedMail {
  from: string
  to: string[]
  user: string
  raw: string
}

export interface TestSmtp {
  port: number
  messages: CapturedMail[]
  close: () => Promise<void>
}

export const TEST_USER = 'sender@example.test'
export const TEST_PASS = 'correct-horse'

type SmtpErr = Error & { responseCode: number }
const smtpError = (code: number, text: string): SmtpErr => Object.assign(new Error(text), { responseCode: code })

export interface TestSmtpOptions {
  secure?: boolean
  /** Always reject this recipient with 550 5.1.1. */
  rejectRecipient?: string
  /** Extra username → password pairs. */
  users?: Record<string, string>
  /** Return an error to reject MAIL FROM for this authenticated user (e.g. 421 throttling). */
  onMailFrom?: (user: string) => SmtpErr | null
  /** Return an error to reject a recipient (e.g. 451 greylisting). */
  onRcpt?: (address: string) => SmtpErr | null
  /** After receiving the data for these recipients, drop the connection without replying. */
  dropAfterData?: (recipients: string[]) => boolean
}

/**
 * Local SMTP server for tests: STARTTLS with smtp-server's built-in self-signed
 * certificate, AUTH PLAIN/LOGIN, and optional fault injection.
 */
export async function startTestSmtp(opts: TestSmtpOptions = {}): Promise<TestSmtp> {
  const messages: CapturedMail[] = []
  const users: Record<string, string> = { [TEST_USER]: TEST_PASS, ...(opts.users ?? {}) }
  const server: SMTPServer = new SMTPServer({
    secure: !!opts.secure,
    authMethods: ['PLAIN', 'LOGIN'],
    logger: false,
    onAuth(auth, _session, cb) {
      if (auth.username && users[auth.username] === auth.password) return cb(null, { user: auth.username })
      cb(smtpError(535, '5.7.8 Authentication credentials invalid'))
    },
    onMailFrom(_address, session, cb) {
      const err = opts.onMailFrom?.(String(session.user ?? ''))
      cb(err ?? undefined)
    },
    onRcptTo(address, _session, cb) {
      if (opts.rejectRecipient && address.address === opts.rejectRecipient) return cb(smtpError(550, '5.1.1 Recipient address rejected: user unknown'))
      const err = opts.onRcpt?.(address.address)
      cb(err ?? undefined)
    },
    onData(stream, session: SMTPServerSession, cb) {
      const chunks: Buffer[] = []
      stream.on('data', (c: Buffer) => chunks.push(c))
      stream.on('end', () => {
        const to = session.envelope.rcptTo.map((r) => r.address)
        messages.push({
          from: session.envelope.mailFrom ? session.envelope.mailFrom.address : '',
          to,
          user: String(session.user ?? ''),
          raw: Buffer.concat(chunks).toString('utf8')
        })
        if (opts.dropAfterData?.(to)) {
          // Simulate a lost connection after the server already has the message.
          const conns = (server as unknown as { connections: Set<{ session: SMTPServerSession; _socket: { destroy: () => void } }> }).connections
          for (const c of conns) if (c.session?.id === session.id) c._socket.destroy()
          return
        }
        cb()
      })
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const port = (server.server.address() as AddressInfo).port
  return { port, messages, close: () => new Promise<void>((r) => server.close(() => r())) }
}
