// Seeds a TEST profile database with known rows so dashboard queries can be
// checked against expected numbers. Run with Electron's Node runtime:
//   ELECTRON_RUN_AS_NODE=1 electron scripts/seed-test-data.cjs <path-to-mailstudio.db>
// Never point this at your real profile.
const { DatabaseSync } = require('node:sqlite')
const path = process.argv[2]
if (!path || !/test/i.test(path)) {
  console.error('Refusing: pass a database path inside a folder whose name contains "test".')
  process.exit(1)
}
const db = new DatabaseSync(path)
db.exec('PRAGMA foreign_keys = ON')
db.exec('BEGIN')
const c = db.prepare("INSERT INTO contacts (email, first_name) VALUES (?, ?)")
for (let i = 1; i <= 25; i++) c.run(`user${i}@example.test`, `User${i}`)
db.prepare("INSERT INTO contact_groups (name) VALUES ('Newsletter'), ('Customers')").run()
db.prepare(`INSERT INTO smtp_accounts (name, provider, sender_name, sender_email, host, port, encryption, username, daily_limit, status)
  VALUES ('Gmail – Sales','gmail','Sales','s@example.test','smtp.gmail.com',587,'starttls','s@example.test',500,'active'),
         ('Outlook – Support','outlook','Support','o@example.test','smtp-mail.outlook.com',587,'starttls','o@example.test',300,'disabled')`).run()
db.prepare(`INSERT INTO campaigns (name, subject, status, total_recipients) VALUES ('Spring launch','Hi','completed',10), ('Weekly digest','Hi','running',15)`).run()
const q = db.prepare("INSERT INTO send_queue (campaign_id, recipient_email, smtp_account_id, status, attempts) VALUES (?,?,?,?,1)")
const h = db.prepare("INSERT INTO send_history (queue_id, campaign_id, smtp_account_id, recipient_email, result, created_at) VALUES (?,?,?,?,?, datetime('now', ?))")
// Campaign 1: 8 accepted, 2 failed (acct 1). Campaign 2: 6 accepted, 1 perm-failed, 8 pending (acct 2).
const plan = [
  ...Array(8).fill([1, 1, 'accepted']), ...Array(2).fill([1, 1, 'failed']),
  ...Array(6).fill([2, 2, 'accepted']), [2, 2, 'permanently_failed'], ...Array(8).fill([2, null, 'pending'])
]
plan.forEach(([camp, acct, status], i) => {
  const email = `user${i + 1}@example.test`
  const r = q.run(camp, email, acct, status)
  if (status !== 'pending') {
    const result = status === 'accepted' ? 'accepted' : 'failed'
    h.run(r.lastInsertRowid, camp, acct, email, result, `-${i % 5} days`)
  }
})
// One known bounce reported later.
h.run(null, 1, 1, 'user3@example.test', 'bounced', '-40 days')
db.exec('COMMIT')
console.log('Seeded. Expected: contacts 25, groups 2, accounts 2 (1 active), active campaigns 1,',
  'processed 17, accepted 14, failed 3, bounced 1, queue pending 8')
