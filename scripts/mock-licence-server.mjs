// Local stand-in for the licence server (development and tests only). Same API as
// server/licence: POST /api/v1/login and /api/v1/check, Ed25519-signed sessions.
//   node scripts/mock-licence-server.mjs [port]
// Prints PUBLIC_KEY=<hex> and TEST_KEY=<key>. Start the app with:
//   MSP_LICENSING=on MSP_LICENCE_URL=http://127.0.0.1:<port> MSP_LICENCE_PUBKEY=<hex>
// Test controls: POST /test/deactivate, /test/activate, /test/reset-pc, /test/end?date=YYYY-MM-DD
import { createServer } from 'node:http'
import { createHmac, generateKeyPairSync, sign } from 'node:crypto'

const port = Number(process.argv[2] ?? 8787)
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const PUBLIC_HEX = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex')
const norm = (k) => {
  let s = String(k).replace(/[\s-]+/g, '').toUpperCase()
  if (s.startsWith('MSP')) s = s.slice(3)
  return s
}
const hash = (k) => createHmac('sha256', 'mock').update(norm(k)).digest('hex')
const b64url = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const TEST_KEY = 'MSP-TESTK-EY234-56789-ABCDE'
const lic = { id: 1, hash: hash(TEST_KEY), label: 'Test customer', status: 'active', end: null, pc: null, pcName: null }

const today = () => new Date().toISOString().slice(0, 10)
const state = () => (lic.status !== 'active' ? 'deactivated' : lic.end && today() > lic.end ? 'expired' : 'active')
const send = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

createServer((req, res) => {
  let raw = ''
  req.on('data', (c) => (raw += c))
  req.on('end', () => {
    const url = new URL(req.url, 'http://x')
    let body = {}
    try {
      body = JSON.parse(raw || '{}')
    } catch {
      // ignore
    }
    if (url.pathname === '/api/v1/login') {
      if (hash(body.key ?? '') !== lic.hash) return send(res, 401, { ok: false, error: 'invalid_key', message: 'This licence key is not valid. Check it and try again.' })
      const s = state()
      if (s !== 'active') return send(res, 403, { ok: false, error: s, message: s === 'expired' ? `This licence key expired on ${lic.end}.` : 'This licence key has been deactivated. Contact your supplier.' })
      if (lic.pc && lic.pc !== body.pc_id) return send(res, 409, { ok: false, error: 'other_pc', message: `This licence key is already in use on another PC (${lic.pcName}).` })
      lic.pc = body.pc_id
      lic.pcName = body.pc_name
      const iat = Math.floor(Date.now() / 1000)
      const payload = b64url(Buffer.from(JSON.stringify({ v: 1, lid: lic.id, pc: lic.pc, iat, exp: iat + 86400, end: lic.end, label: lic.label })))
      console.log(`login ok from ${body.pc_name}`)
      return send(res, 200, { ok: true, session: `${payload}.${b64url(sign(null, Buffer.from(payload), privateKey))}`, label: lic.label, end_date: lic.end })
    }
    if (url.pathname === '/api/v1/check') {
      const s = state()
      console.log(`check -> ${s}`)
      return send(res, 200, s === 'active' ? { ok: true, status: 'active' } : { ok: false, status: s, message: `This licence key is ${s}.` })
    }
    if (url.pathname === '/test/deactivate') lic.status = 'deactivated'
    else if (url.pathname === '/test/activate') lic.status = 'active'
    else if (url.pathname === '/test/reset-pc') lic.pc = null
    else if (url.pathname === '/test/end') lic.end = url.searchParams.get('date') || null
    else return send(res, 404, { ok: false })
    console.log(`${url.pathname} -> status ${lic.status}, end ${lic.end}`)
    send(res, 200, { ok: true, status: lic.status })
  })
}).listen(port, '127.0.0.1', () => {
  console.log(`PUBLIC_KEY=${PUBLIC_HEX}`)
  console.log(`TEST_KEY=${TEST_KEY}`)
  console.log(`Mock licence server on http://127.0.0.1:${port}`)
})
