-- Mail Studio Pro licence server schema (MySQL 8).
-- Keys are never stored: only an HMAC of the key (key_hash) and its last 5 characters (key_hint).

CREATE TABLE IF NOT EXISTS licences (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  key_hash      CHAR(64)     NOT NULL UNIQUE,
  key_hint      VARCHAR(8)   NOT NULL,
  label         VARCHAR(120) NOT NULL,           -- customer / note shown in the admin page
  notes         VARCHAR(500) NULL,
  status        ENUM('active','deactivated') NOT NULL DEFAULT 'active',
  end_date      DATE         NULL,                -- optional: last day the key works
  pc_id         CHAR(64)     NULL,                -- the one PC this key is locked to (set at first login)
  pc_name       VARCHAR(120) NULL,
  bound_at      DATETIME     NULL,
  last_login_at DATETIME     NULL,
  last_seen_at  DATETIME     NULL,
  last_ip       VARCHAR(45)  NULL,
  app_version   VARCHAR(32)  NULL,
  logins        INT UNSIGNED NOT NULL DEFAULT 0,
  created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- What happened to each key: logins, refused logins, admin actions.
CREATE TABLE IF NOT EXISTS licence_events (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  licence_id  INT UNSIGNED NULL,
  kind        VARCHAR(32)  NOT NULL,
  ip          VARCHAR(45)  NULL,
  detail      VARCHAR(300) NULL,
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_events_licence (licence_id, created_at),
  CONSTRAINT fk_events_licence FOREIGN KEY (licence_id) REFERENCES licences(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Failed attempts per IP, for rate limiting (key guessing and admin password guessing).
CREATE TABLE IF NOT EXISTS failed_attempts (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ip          VARCHAR(45) NOT NULL,
  scope       VARCHAR(16) NOT NULL,             -- 'login' (app) or 'admin'
  created_at  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_attempts (ip, scope, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
