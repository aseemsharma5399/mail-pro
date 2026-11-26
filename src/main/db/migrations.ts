// Ordered schema migrations. Each entry upgrades the database by one version.
// Never edit a migration that has shipped — add a new one instead, so that
// existing user databases upgrade cleanly when a new installer is applied.

export interface Migration {
  version: number
  name: string
  sql: string
}

export const migrations: Migration[] = [
  {
    version: 1,
    name: 'initial schema',
    sql: `
      CREATE TABLE settings (
        key         TEXT PRIMARY KEY,
        value       TEXT NOT NULL,
        updated_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE contacts (
        id                  INTEGER PRIMARY KEY AUTOINCREMENT,
        email               TEXT NOT NULL COLLATE NOCASE UNIQUE,
        first_name          TEXT,
        last_name           TEXT,
        company             TEXT,
        phone               TEXT,
        country             TEXT,
        custom_fields       TEXT NOT NULL DEFAULT '{}',
        subscription_status TEXT NOT NULL DEFAULT 'subscribed'
                            CHECK (subscription_status IN ('subscribed','unsubscribed','bounced','complained','pending')),
        consent_source      TEXT,
        consent_date        TEXT,
        created_at          TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at          TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX idx_contacts_status ON contacts(subscription_status);

      CREATE TABLE contact_groups (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
        description TEXT,
        created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE contact_group_members (
        group_id   INTEGER NOT NULL REFERENCES contact_groups(id) ON DELETE CASCADE,
        contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
        added_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (group_id, contact_id)
      );
      CREATE INDEX idx_group_members_contact ON contact_group_members(contact_id);

      CREATE TABLE suppression_list (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        email      TEXT NOT NULL COLLATE NOCASE UNIQUE,
        reason     TEXT NOT NULL CHECK (reason IN ('unsubscribed','bounced','complained','manual')),
        source     TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE smtp_accounts (
        id                 INTEGER PRIMARY KEY AUTOINCREMENT,
        name               TEXT NOT NULL,
        provider           TEXT NOT NULL CHECK (provider IN ('gmail','outlook','icloud','custom')),
        sender_name        TEXT NOT NULL,
        sender_email       TEXT NOT NULL,
        host               TEXT NOT NULL,
        port               INTEGER NOT NULL,
        encryption         TEXT NOT NULL CHECK (encryption IN ('starttls','ssl','none')),
        username           TEXT NOT NULL,
        auth_method        TEXT NOT NULL DEFAULT 'password',
        secret_encrypted   TEXT,
        hourly_limit       INTEGER,
        daily_limit        INTEGER,
        weight             INTEGER NOT NULL DEFAULT 1,
        status             TEXT NOT NULL DEFAULT 'active'
                           CHECK (status IN ('active','disabled','paused','error')),
        last_error         TEXT,
        last_error_at      TEXT,
        created_at         TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at         TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE templates (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        name         TEXT NOT NULL,
        subject      TEXT,
        html         TEXT NOT NULL DEFAULT '',
        design_json  TEXT,
        created_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE campaigns (
        id                   INTEGER PRIMARY KEY AUTOINCREMENT,
        name                 TEXT NOT NULL,
        group_id             INTEGER REFERENCES contact_groups(id) ON DELETE SET NULL,
        template_id          INTEGER REFERENCES templates(id) ON DELETE SET NULL,
        subject              TEXT NOT NULL DEFAULT '',
        sender_name          TEXT,
        sender_email         TEXT,
        reply_to             TEXT,
        strategy             TEXT NOT NULL DEFAULT 'round_robin'
                             CHECK (strategy IN ('round_robin','weighted','manual','single')),
        strategy_config      TEXT NOT NULL DEFAULT '{}',
        rate_per_hour        INTEGER,
        scheduled_at         TEXT,
        status               TEXT NOT NULL DEFAULT 'draft'
                             CHECK (status IN ('draft','scheduled','running','paused','completed','cancelled','failed')),
        total_recipients     INTEGER NOT NULL DEFAULT 0,
        excluded_recipients  INTEGER NOT NULL DEFAULT 0,
        started_at           TEXT,
        completed_at         TEXT,
        created_at           TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at           TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX idx_campaigns_status ON campaigns(status);

      CREATE TABLE send_queue (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        campaign_id      INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        contact_id       INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
        recipient_email  TEXT NOT NULL COLLATE NOCASE,
        smtp_account_id  INTEGER REFERENCES smtp_accounts(id) ON DELETE SET NULL,
        status           TEXT NOT NULL DEFAULT 'pending'
                         CHECK (status IN ('pending','processing','accepted','failed','retryable','permanently_failed','cancelled')),
        attempts         INTEGER NOT NULL DEFAULT 0,
        last_error       TEXT,
        message_id       TEXT,
        next_attempt_at  TEXT,
        created_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (campaign_id, recipient_email)
      );
      CREATE INDEX idx_queue_status ON send_queue(status, next_attempt_at);
      CREATE INDEX idx_queue_campaign ON send_queue(campaign_id, status);

      -- One row per SMTP attempt. Source of truth for activity charts and
      -- per-account hourly/daily usage.
      CREATE TABLE send_history (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        queue_id         INTEGER REFERENCES send_queue(id) ON DELETE SET NULL,
        campaign_id      INTEGER REFERENCES campaigns(id) ON DELETE SET NULL,
        smtp_account_id  INTEGER REFERENCES smtp_accounts(id) ON DELETE SET NULL,
        recipient_email  TEXT NOT NULL,
        result           TEXT NOT NULL CHECK (result IN ('accepted','failed','bounced')),
        smtp_response    TEXT,
        error_code       TEXT,
        created_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX idx_history_created ON send_history(created_at);
      CREATE INDEX idx_history_account ON send_history(smtp_account_id, created_at);
      CREATE INDEX idx_history_campaign ON send_history(campaign_id);

      -- Local usage analytics. Never leaves the machine.
      CREATE TABLE analytics_events (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        event      TEXT NOT NULL,
        data       TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX idx_analytics_event ON analytics_events(event, created_at);
    `
  },
  {
    version: 2,
    name: 'smtp account details and events',
    sql: `
      ALTER TABLE smtp_accounts ADD COLUMN reply_to TEXT;
      ALTER TABLE smtp_accounts ADD COLUMN oauth_client_id TEXT;
      ALTER TABLE smtp_accounts ADD COLUMN oauth_token_url TEXT;
      ALTER TABLE smtp_accounts ADD COLUMN allow_self_signed INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE smtp_accounts ADD COLUMN last_tested_at TEXT;
      ALTER TABLE smtp_accounts ADD COLUMN last_test_ok INTEGER;

      -- Connection tests, test emails, errors and status changes per account.
      -- Successful test emails also count toward the account's hourly/daily usage.
      CREATE TABLE smtp_account_events (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id  INTEGER NOT NULL REFERENCES smtp_accounts(id) ON DELETE CASCADE,
        kind        TEXT NOT NULL CHECK (kind IN ('connection_test','test_email','error','status_change')),
        success     INTEGER NOT NULL,
        message     TEXT NOT NULL,
        recipient   TEXT,
        created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX idx_smtp_events_account ON smtp_account_events(account_id, created_at);
    `
  },
  {
    version: 3,
    name: 'contact management',
    sql: `
      -- Definitions for custom contact attributes (values live in contacts.custom_fields JSON).
      CREATE TABLE custom_field_defs (
        key         TEXT PRIMARY KEY,
        label       TEXT NOT NULL,
        created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      -- Lower-cased search text (name, email, company, phone, country) kept by the app.
      ALTER TABLE contacts ADD COLUMN search_text TEXT NOT NULL DEFAULT '';
      UPDATE contacts SET search_text = lower(
        email || ' ' || COALESCE(first_name, '') || ' ' || COALESCE(last_name, '') || ' ' ||
        COALESCE(company, '') || ' ' || COALESCE(phone, '') || ' ' || COALESCE(country, ''));

      CREATE INDEX idx_contacts_created ON contacts(created_at);
      CREATE INDEX idx_contacts_name ON contacts(last_name COLLATE NOCASE, first_name COLLATE NOCASE);
      CREATE INDEX idx_contacts_company ON contacts(company COLLATE NOCASE);
      CREATE INDEX idx_suppression_reason ON suppression_list(reason);

      -- Import history for diagnostics and reports.
      CREATE TABLE contact_imports (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        file_name     TEXT NOT NULL,
        total_rows    INTEGER NOT NULL,
        created       INTEGER NOT NULL,
        updated       INTEGER NOT NULL,
        skipped       INTEGER NOT NULL,
        invalid       INTEGER NOT NULL,
        group_id      INTEGER REFERENCES contact_groups(id) ON DELETE SET NULL,
        consent_source TEXT,
        duration_ms   INTEGER NOT NULL,
        created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `
  },
  {
    version: 4,
    name: 'email templates',
    sql: `
      -- 'designer' templates are edited visually (MJML source + editor project data);
      -- 'html' templates are raw HTML edited as code. html always holds the final email HTML.
      ALTER TABLE templates ADD COLUMN editor_type TEXT NOT NULL DEFAULT 'html'
        CHECK (editor_type IN ('designer', 'html'));
      ALTER TABLE templates ADD COLUMN mjml TEXT;
      ALTER TABLE templates ADD COLUMN preheader TEXT;
      ALTER TABLE templates ADD COLUMN thumbnail TEXT;
      CREATE INDEX idx_templates_updated ON templates(updated_at);

      -- Images uploaded in the designer, stored under userData/assets/<file_name>.
      CREATE TABLE template_assets (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        file_name      TEXT NOT NULL UNIQUE,
        original_name  TEXT NOT NULL,
        mime           TEXT NOT NULL,
        size_bytes     INTEGER NOT NULL,
        created_at     TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `
  },
  {
    version: 5,
    name: 'campaign wizard',
    sql: `
      ALTER TABLE campaigns ADD COLUMN preheader TEXT;
      ALTER TABLE campaigns ADD COLUMN wizard_step INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE campaigns ADD COLUMN test_sent_at TEXT;
      ALTER TABLE campaigns ADD COLUMN test_recipient TEXT;
      ALTER TABLE campaigns ADD COLUMN launched_at TEXT;
      -- Frozen at launch so later template/settings edits never change a queued campaign.
      ALTER TABLE campaigns ADD COLUMN template_name TEXT;
      ALTER TABLE campaigns ADD COLUMN html_snapshot TEXT;
      ALTER TABLE campaigns ADD COLUMN send_settings TEXT;
      CREATE INDEX idx_queue_campaign_contact ON send_queue(campaign_id, contact_id);
    `
  },
  {
    version: 6,
    name: 'sending engine',
    sql: `
      -- Temporary provider throttling: the account is skipped until this time.
      ALTER TABLE smtp_accounts ADD COLUMN cooldown_until TEXT;
      -- Why a campaign is waiting or paused (shown in the UI).
      ALTER TABLE campaigns ADD COLUMN status_note TEXT;
      -- 1 = the SMTP result was ambiguous (may have been delivered); never retried automatically.
      ALTER TABLE send_queue ADD COLUMN needs_review INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX idx_queue_status_updated ON send_queue(status, updated_at);
    `
  },
  {
    version: 7,
    name: 'report performance',
    sql: `
      -- Per-recipient report exports look up each message's attempts.
      CREATE INDEX idx_history_queue ON send_history(queue_id, result);
    `
  },
  {
    version: 8,
    name: 'inbox placement testing',
    sql: `
      -- Test mailboxes the user owns. The app sends each campaign to them too and checks over IMAP
      -- whether the message landed in the inbox or in spam.
      CREATE TABLE seed_mailboxes (
        id                 INTEGER PRIMARY KEY AUTOINCREMENT,
        name               TEXT NOT NULL,
        provider           TEXT NOT NULL CHECK (provider IN ('gmail','outlook','yahoo','icloud','custom')),
        email              TEXT NOT NULL COLLATE NOCASE UNIQUE,
        imap_host          TEXT NOT NULL,
        imap_port          INTEGER NOT NULL,
        imap_security      TEXT NOT NULL CHECK (imap_security IN ('ssl','starttls','none')),
        username           TEXT NOT NULL,
        secret_encrypted   TEXT,
        allow_self_signed  INTEGER NOT NULL DEFAULT 0,
        enabled            INTEGER NOT NULL DEFAULT 1,
        last_check_at      TEXT,
        last_check_ok      INTEGER,
        last_error         TEXT,
        created_at         TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );

      -- One row per test copy: one per seed mailbox and sending account of a campaign.
      CREATE TABLE placement_checks (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        campaign_id      INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
        seed_id          INTEGER REFERENCES seed_mailboxes(id) ON DELETE SET NULL,
        seed_email       TEXT NOT NULL,
        seed_provider    TEXT,
        smtp_account_id  INTEGER REFERENCES smtp_accounts(id) ON DELETE SET NULL,
        message_id       TEXT,
        status           TEXT NOT NULL DEFAULT 'queued'
                         CHECK (status IN ('queued','sent','inbox','spam','other','not_found','send_failed','check_failed')),
        folder           TEXT,
        sent_at          TEXT,
        checked_at       TEXT,
        next_check_at    TEXT,
        checks           INTEGER NOT NULL DEFAULT 0,
        detail           TEXT,
        created_at       TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX idx_placement_campaign ON placement_checks(campaign_id);
      CREATE INDEX idx_placement_status ON placement_checks(status, next_check_at);
      CREATE INDEX idx_placement_sent ON placement_checks(sent_at);

      ALTER TABLE campaigns ADD COLUMN inbox_test INTEGER NOT NULL DEFAULT 1;
    `
  },
  {
    version: 9,
    name: 'repeat inbox tests',
    sql: `
      -- Repeat the inbox test after every N real emails per account (0 = only at the start). Fixed at launch.
      ALTER TABLE campaigns ADD COLUMN inbox_retest_every INTEGER NOT NULL DEFAULT 0;
      -- Round 1 is the test at each account's first email; round k follows (k-1) x N emails.
      ALTER TABLE placement_checks ADD COLUMN round INTEGER NOT NULL DEFAULT 1;
      -- Real emails the account had sent in this campaign when the round was queued.
      ALTER TABLE placement_checks ADD COLUMN after_sent INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX idx_placement_round ON placement_checks(campaign_id, smtp_account_id, round);
    `
  },
  {
    version: 10,
    name: 'inbox test spam action',
    sql: `
      -- An alert is always raised when an account lands in spam in 2 inbox tests in a row or
      -- 100 sending attempts in a row fail. 'alert': the user decides; 'remove_account': the
      -- account is also taken out of this campaign automatically.
      ALTER TABLE campaigns ADD COLUMN inbox_spam_action TEXT NOT NULL DEFAULT 'alert'
        CHECK (inbox_spam_action IN ('alert','remove_account'));
      -- Spam alerts and account removals for this campaign (JSON list), shown in the report.
      ALTER TABLE campaigns ADD COLUMN inbox_actions TEXT;
    `
  }
]
