import { beforeEach, describe, expect, it } from 'vitest'
import { createHmac, generateKeyPairSync, sign } from 'node:crypto'
import { LoginGate, LicenceError, normalizeKey, type GateStore } from '../src/main/licensing/loginGate'

// A stand-in for the PHP licence server: same routes, same answers, Ed25519-signed sessions.
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const PUBLIC_HEX = (publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('hex')
const PEPPER = 'pepper'
const hash = (k: string) => createHmac('sha256', PEPPER).update(normalizeKey(k)).digest('hex')
const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

interface Lic {
  id: number
  hash: string
  label: string
  status: 'active' | 'deactivated'
  end: string | null
  pc: string | null
}

const KEY = 'MSP-ABCDE-FGHJK-LMNPQ-RSTUV'
const KEY2 = 'MSP-22222-33333-44444-55555'
let licences: Lic[]
let online: boolean
let clock: number
let signWith = privateKey

function serverSession(l: Lic, pc: string) {
  const iat = Math.floor(clock / 1000)
  const body = b64url(Buffer.from(JSON.stringify({ v: 1, lid: l.id, pc, iat, exp: iat + 86400, end: l.end, label: l.label })))
  return `${body}.${b64url(sign(null, Buffer.from(body), signWith))}`
}

const reply = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })

const fakeFetch = (async (url: string, init?: RequestInit) => {
  if (!online) throw new TypeError('fetch failed')
  const body = JSON.parse(String(init?.body ?? '{}'))
  const today = new Date(clock).toISOString().slice(0, 10)
  const state = (l: Lic) => (l.status !== 'active' ? 'deactivated' : l.end && today > l.end ? 'expired' : 'active')
  if (url.endsWith('/api/v1/login')) {
    const l = licences.find((x) => x.hash === hash(body.key))
    if (!l) return reply(401, { ok: false, error: 'invalid_key', message: 'This licence key is not valid.' })
    const s = state(l)
    if (s !== 'active') return reply(403, { ok: false, error: s, message: `This licence key is ${s}.` })
    if (l.pc && l.pc !== body.pc_id) return reply(409, { ok: false, error: 'other_pc', message: 'This licence key is already in use on another PC.' })
    l.pc = body.pc_id
    return reply(200, { ok: true, session: serverSession(l, body.pc_id), label: l.label, end_date: l.end })
  }
  if (url.endsWith('/api/v1/check')) {
    const [b] = String(body.session).split('.')
    const p = JSON.parse(Buffer.from(b.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString())
    const l = licences.find((x) => x.id === p.lid)
    if (!l) return reply(200, { ok: false, status: 'deactivated' })
    if (l.pc !== p.pc) return reply(200, { ok: false, status: 'other_pc' })
    const s = state(l)
    return reply(200, s === 'active' ? { ok: true, status: 'active' } : { ok: false, status: s, message: `This licence key is ${s}.` })
  }
  return reply(404, {})
}) as unknown as typeof fetch

function memStore(): GateStore & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return { data, get: (k) => data.get(k) ?? null, set: (k, v) => void data.set(k, v) }
}

const PC_A = 'a'.repeat(64)
const PC_B = 'b'.repeat(64)
const gate = (store = memStore(), pcId = PC_A) =>
  new LoginGate({ url: 'https://licence.test', publicKeyHex: PUBLIC_HEX, pcId, pcName: pcId === PC_A ? 'OFFICE-PC' : 'HOME-PC', appVersion: '0.1.0', store, now: () => clock, fetchImpl: fakeFetch })
const HOUR = 3600_000

beforeEach(() => {
  licences = [
    { id: 1, hash: hash(KEY), label: 'Rahul Traders', status: 'active', end: null, pc: null },
    { id: 2, hash: hash(KEY2), label: 'Second', status: 'active', end: null, pc: null }
  ]
  online = true
  clock = Date.UTC(2026, 10, 26, 10, 0, 0)
  signWith = privateKey
})

describe('licence key login', () => {
  it('is locked until signed in; the key unlocks it for 24 hours and locks it to this PC', async () => {
    const g = gate()
    expect(g.status()).toMatchObject({ locked: true, reason: 'sign_in', sendingAllowed: false })
    const s = await g.login(' msp-abcde fghjk-lmnpq-rstuv ') // typing variations still match
    expect(s).toMatchObject({ locked: false, label: 'Rahul Traders', sendingAllowed: true })
    expect(licences[0].pc).toBe(PC_A)
    clock += 23 * HOUR
    expect(g.status().locked).toBe(false)
    clock += 2 * HOUR // 25 hours: sign in again
    expect(g.status()).toMatchObject({ locked: true, reason: 'session_ended', sendingAllowed: true })
    expect((await g.login(KEY)).locked).toBe(false)
  })

  it('refuses the same key on a second PC', async () => {
    await gate(memStore(), PC_A).login(KEY)
    await expect(gate(memStore(), PC_B).login(KEY)).rejects.toMatchObject({ code: 'other_pc' })
  })

  it('refuses unknown, deactivated and expired keys with clear messages', async () => {
    await expect(gate().login(KEY.replace('A', 'Z'))).rejects.toMatchObject({ code: 'invalid_key' })
    await expect(gate().login('hello')).rejects.toBeInstanceOf(LicenceError)
    licences[0].status = 'deactivated'
    await expect(gate().login(KEY)).rejects.toMatchObject({ code: 'deactivated' })
    licences[0].status = 'active'
    licences[0].end = '2026-11-25'
    await expect(gate().login(KEY)).rejects.toMatchObject({ code: 'expired' })
  })

  it('deactivation locks a signed-in app at its next check and stops sending', async () => {
    const g = gate()
    await g.login(KEY)
    expect((await g.check()).locked).toBe(false)
    licences[0].status = 'deactivated'
    const s = await g.check()
    expect(s).toMatchObject({ locked: true, reason: 'deactivated', sendingAllowed: false })
    // Re-activated by the supplier: signing in works again.
    licences[0].status = 'active'
    expect((await g.login(KEY)).locked).toBe(false)
  })

  it('the heartbeat also runs after the 24 hours, so a deactivated key stops background sending', async () => {
    const g = gate()
    await g.login(KEY)
    clock += 30 * HOUR
    expect(g.status()).toMatchObject({ locked: true, reason: 'session_ended', sendingAllowed: true })
    licences[0].status = 'deactivated'
    expect(await g.check()).toMatchObject({ reason: 'deactivated', sendingAllowed: false })
  })

  it('a reset or moved key signs out the old PC', async () => {
    const g = gate()
    await g.login(KEY)
    licences[0].pc = null // supplier pressed "Reset PC"
    await gate(memStore(), PC_B).login(KEY) // used on another PC
    expect(await g.check()).toMatchObject({ locked: true, reason: 'other_pc' })
  })

  it('an end date stops the app locally even without a check', async () => {
    licences[0].end = '2026-11-27'
    const g = gate()
    await g.login(KEY)
    clock += 2 * 24 * HOUR // 28 Nov
    expect(g.status()).toMatchObject({ locked: true, reason: 'expired', sendingAllowed: false })
  })

  it('server unreachable: one extra 24 hours on the last good sign-in, same key only', async () => {
    const g = gate()
    await g.login(KEY)
    clock += 25 * HOUR
    online = false
    await expect(g.login(KEY2)).rejects.toMatchObject({ code: 'offline' }) // a different key is not accepted offline
    const s = await g.login(KEY)
    expect(s).toMatchObject({ locked: false, offline: true })
    clock += 22 * HOUR // 47 h after sign-in: still within 24 h after the session ended
    expect(g.status().locked).toBe(false)
    clock += 2 * HOUR // past the allowance
    expect(g.status().locked).toBe(true)
    await expect(g.login(KEY)).rejects.toMatchObject({ code: 'offline' })
    online = true
    expect((await g.login(KEY)).locked).toBe(false)
  })

  it('never signed in and offline: cannot get in', async () => {
    online = false
    await expect(gate().login(KEY)).rejects.toMatchObject({ code: 'offline' })
  })

  it('network failures during checks change nothing', async () => {
    const g = gate()
    await g.login(KEY)
    online = false
    expect((await g.check()).locked).toBe(false)
  })

  it('rejects forged or edited sessions and sessions copied to another PC', async () => {
    const store = memStore()
    const g = gate(store)
    await g.login(KEY)
    // Edit the expiry inside the stored session: the signature no longer matches.
    const [body, sig] = store.data.get('licence_session')!.split('.')
    const p = JSON.parse(Buffer.from(body, 'base64').toString())
    p.exp += 365 * 86400
    store.set('licence_session', `${b64url(Buffer.from(JSON.stringify(p)))}.${sig}`)
    expect(g.status()).toMatchObject({ locked: true, reason: 'sign_in' })
    // A session signed by someone else's key is refused at sign-in.
    signWith = generateKeyPairSync('ed25519').privateKey
    await expect(gate(memStore()).login(KEY)).rejects.toMatchObject({ code: 'bad_session' })
    // The app's data copied to another PC (e.g. a restored backup): the session is not valid there.
    signWith = privateKey
    const shared = memStore()
    await gate(shared, PC_A).login(KEY)
    expect(gate(shared, PC_B).status()).toMatchObject({ locked: true, reason: 'sign_in' })
  })

  it('"Lock" signs out immediately; the key is never stored on the PC', async () => {
    const store = memStore()
    const g = gate(store)
    await g.login(KEY)
    expect([...store.data.values()].join('|')).not.toContain('ABCDE')
    expect(g.signOut().locked).toBe(true)
  })
})

describe('closing the app signs out', () => {
  /** Simulates closing and reopening the app (or a crash / power cut): same data on disk, new process. */
  function reopen(store: GateStore) {
    const g = gate(store)
    g.newAppSession()
    return g
  }

  it('asks for the key again after the app is closed and reopened, even within the 24 hours', async () => {
    const store = memStore()
    await gate(store).login(KEY)
    clock += 10 * 60_000 // 10 minutes later
    const g = reopen(store)
    expect(g.status()).toMatchObject({ locked: true, reason: 'sign_in', sendingAllowed: false })
    expect((await g.login(KEY)).locked).toBe(false)
    expect(g.status().sendingAllowed).toBe(true)
  })

  it('a reopen with nothing signed in before simply shows the sign-in', () => {
    const g = reopen(memStore())
    expect(g.status()).toMatchObject({ locked: true, reason: 'sign_in' })
  })

  it('server down when reopening: the same key still works within the offline allowance', async () => {
    const store = memStore()
    await gate(store).login(KEY)
    clock += 2 * HOUR
    online = false
    const g = reopen(store)
    expect(g.status().locked).toBe(true)
    await expect(g.login(KEY2)).rejects.toMatchObject({ code: 'offline' })
    expect(await g.login(KEY)).toMatchObject({ locked: false, sendingAllowed: true })
    clock += 47 * HOUR // 49 h after the first sign-in: past the 24 hours plus the offline day
    expect(g.status().locked).toBe(true)
  })

  it('a key deactivated while the app was closed is refused at the next sign-in', async () => {
    const store = memStore()
    await gate(store).login(KEY)
    licences[0].status = 'deactivated'
    const g = reopen(store)
    await expect(g.login(KEY)).rejects.toMatchObject({ code: 'deactivated' })
    expect(g.status()).toMatchObject({ locked: true, reason: 'deactivated', sendingAllowed: false })
  })
})
