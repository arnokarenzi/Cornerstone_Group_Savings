-- CORNESTONE: persistent in-app notifications and plurality committee elections.
-- Apply once to the live CORNESTONE database before deploying the matching code.
-- Existing election rows retain ABSOLUTE_MAJORITY. Newly created elections use MOST_VOTES.

ALTER TABLE committee_elections
  MODIFY COLUMN majority_rule ENUM('ABSOLUTE_MAJORITY','MOST_VOTES')
  NOT NULL DEFAULT 'MOST_VOTES';

CREATE TABLE IF NOT EXISTS user_notifications (
  id BIGINT NOT NULL AUTO_INCREMENT,
  group_id INT NOT NULL,
  user_id INT NOT NULL,
  notification_key VARCHAR(180) NOT NULL,
  category VARCHAR(32) NOT NULL DEFAULT 'GENERAL',
  event_type VARCHAR(64) NOT NULL,
  priority ENUM('CRITICAL','HIGH','NORMAL','LOW') NOT NULL DEFAULT 'NORMAL',
  title VARCHAR(180) NOT NULL,
  message VARCHAR(1000) NOT NULL,
  target_tab VARCHAR(64) NULL,
  reference_type VARCHAR(64) NULL,
  reference_id VARCHAR(80) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  read_at DATETIME NULL,
  archived_at DATETIME NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_user_notifications_dedupe (group_id, user_id, notification_key),
  KEY idx_user_notifications_inbox (group_id, user_id, created_at, id),
  KEY idx_user_notifications_unread (group_id, user_id, read_at, archived_at, created_at),
  CONSTRAINT fk_user_notifications_group FOREIGN KEY (group_id) REFERENCES `groups`(id) ON DELETE CASCADE,
  CONSTRAINT fk_user_notifications_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
