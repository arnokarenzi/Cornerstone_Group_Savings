-- CORNESTONE Phase 10: democratic committee elections.
-- Apply ONCE to an existing CORNESTONE database using the TiDB cluster
-- administrative account. The normal cornestone_app account needs only the
-- database-level SELECT/INSERT/UPDATE/DELETE privileges already granted.
--
-- Rules selected for this implementation:
--   * Elected offices: CHAIRPERSON, SECRETARY, TREASURER
--   * Term: 12 months
--   * Ballot: private (voter participation is stored separately from ballots)
--   * Winner: absolute majority of all active, approved, email-verified members
--   * First-round non-winner: top two (including ties at the cutoff) proceed to runoff
--
-- This migration is additive. It does not alter users.role or financial tables.

CREATE TABLE committee_elections (
  id BIGINT NOT NULL AUTO_INCREMENT,
  group_id INT NOT NULL,
  status ENUM('NOMINATIONS_OPEN','VOTING_OPEN','RUNOFF_OPEN','HANDOVER_PENDING','COMPLETED','CANCELLED') NOT NULL DEFAULT 'NOMINATIONS_OPEN',
  term_months TINYINT UNSIGNED NOT NULL DEFAULT 12,
  ballot_type ENUM('PRIVATE') NOT NULL DEFAULT 'PRIVATE',
  majority_rule ENUM('ABSOLUTE_MAJORITY') NOT NULL DEFAULT 'ABSOLUTE_MAJORITY',
  nomination_closes_at DATETIME NOT NULL,
  voting_days TINYINT UNSIGNED NOT NULL DEFAULT 7,
  runoff_days TINYINT UNSIGNED NOT NULL DEFAULT 7,
  created_by INT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at DATETIME NULL,
  PRIMARY KEY (id),
  KEY idx_committee_elections_group_status (group_id, status, id),
  KEY idx_committee_elections_created_by (created_by),
  CONSTRAINT fk_committee_elections_group FOREIGN KEY (group_id) REFERENCES `groups`(id) ON DELETE CASCADE,
  CONSTRAINT fk_committee_elections_created_by FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Freeze the eligible voter roll when the nomination period closes. This
-- prevents a member who joins or is approved after voting opens from voting in
-- an election whose absolute-majority denominator was already fixed. This
-- table records eligibility only; it does not record ballot choices.
CREATE TABLE committee_election_eligible_voters (
  election_id BIGINT NOT NULL,
  group_id INT NOT NULL,
  voter_user_id INT NOT NULL,
  PRIMARY KEY (election_id, voter_user_id),
  KEY idx_committee_eligible_voters_group (group_id, election_id),
  KEY idx_committee_eligible_voters_user (voter_user_id),
  CONSTRAINT fk_committee_eligible_voters_election FOREIGN KEY (election_id) REFERENCES committee_elections(id) ON DELETE CASCADE,
  CONSTRAINT fk_committee_eligible_voters_group FOREIGN KEY (group_id) REFERENCES `groups`(id) ON DELETE CASCADE,
  CONSTRAINT fk_committee_eligible_voters_user FOREIGN KEY (voter_user_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE committee_election_races (
  id BIGINT NOT NULL AUTO_INCREMENT,
  election_id BIGINT NOT NULL,
  group_id INT NOT NULL,
  office_role ENUM('CHAIRPERSON','SECRETARY','TREASURER') NOT NULL,
  status ENUM('NOMINATIONS_OPEN','VOTING_OPEN','RUNOFF_OPEN','HANDOVER_PENDING','ELECTED','NO_WINNER','CANCELLED') NOT NULL DEFAULT 'NOMINATIONS_OPEN',
  round_number TINYINT UNSIGNED NOT NULL DEFAULT 1,
  eligible_voter_count INT UNSIGNED NOT NULL DEFAULT 0,
  votes_required INT UNSIGNED NOT NULL DEFAULT 0,
  voting_closes_at DATETIME NULL,
  winner_user_id INT NULL,
  completed_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_committee_election_office (election_id, office_role),
  KEY idx_committee_election_races_group_status (group_id, status, election_id),
  KEY idx_committee_election_races_winner (winner_user_id),
  CONSTRAINT fk_committee_election_races_election FOREIGN KEY (election_id) REFERENCES committee_elections(id) ON DELETE CASCADE,
  CONSTRAINT fk_committee_election_races_group FOREIGN KEY (group_id) REFERENCES `groups`(id) ON DELETE CASCADE,
  CONSTRAINT fk_committee_election_races_winner FOREIGN KEY (winner_user_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE committee_election_candidates (
  id BIGINT NOT NULL AUTO_INCREMENT,
  election_id BIGINT NOT NULL,
  race_id BIGINT NOT NULL,
  group_id INT NOT NULL,
  candidate_user_id INT NOT NULL,
  nominated_by_user_id INT NOT NULL,
  status ENUM('PENDING_ACCEPTANCE','ACCEPTED','DECLINED','WITHDRAWN','DISQUALIFIED') NOT NULL DEFAULT 'PENDING_ACCEPTANCE',
  is_runoff_finalist TINYINT(1) NOT NULL DEFAULT 0,
  nominated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  responded_at DATETIME NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_committee_candidate_per_race (race_id, candidate_user_id),
  KEY idx_committee_candidates_election_status (election_id, status),
  KEY idx_committee_candidates_group_user (group_id, candidate_user_id),
  KEY idx_committee_candidates_candidate_user (candidate_user_id),
  KEY idx_committee_candidates_nominator (nominated_by_user_id),
  CONSTRAINT fk_committee_candidates_election FOREIGN KEY (election_id) REFERENCES committee_elections(id) ON DELETE CASCADE,
  CONSTRAINT fk_committee_candidates_race FOREIGN KEY (race_id) REFERENCES committee_election_races(id) ON DELETE CASCADE,
  CONSTRAINT fk_committee_candidates_group FOREIGN KEY (group_id) REFERENCES `groups`(id) ON DELETE CASCADE,
  CONSTRAINT fk_committee_candidates_user FOREIGN KEY (candidate_user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_committee_candidates_nominator FOREIGN KEY (nominated_by_user_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- This table records that a member has voted in a race and round. It does not
-- contain the candidate selected, so it cannot be joined to the private ballot.
CREATE TABLE committee_election_voter_participation (
  election_id BIGINT NOT NULL,
  race_id BIGINT NOT NULL,
  group_id INT NOT NULL,
  round_number TINYINT UNSIGNED NOT NULL,
  voter_user_id INT NOT NULL,
  cast_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (race_id, round_number, voter_user_id),
  KEY idx_committee_participation_election (election_id, group_id),
  KEY idx_committee_participation_voter (voter_user_id),
  CONSTRAINT fk_committee_participation_election FOREIGN KEY (election_id) REFERENCES committee_elections(id) ON DELETE CASCADE,
  CONSTRAINT fk_committee_participation_race FOREIGN KEY (race_id) REFERENCES committee_election_races(id) ON DELETE CASCADE,
  CONSTRAINT fk_committee_participation_group FOREIGN KEY (group_id) REFERENCES `groups`(id) ON DELETE CASCADE,
  CONSTRAINT fk_committee_participation_voter FOREIGN KEY (voter_user_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- Private ballot records deliberately do NOT store voter_user_id or a
-- participation-row ID. The application reveals only aggregated results.
CREATE TABLE committee_election_ballots (
  ballot_id CHAR(64) NOT NULL,
  election_id BIGINT NOT NULL,
  race_id BIGINT NOT NULL,
  group_id INT NOT NULL,
  round_number TINYINT UNSIGNED NOT NULL,
  candidate_id BIGINT NOT NULL,
  PRIMARY KEY (ballot_id),
  KEY idx_committee_ballots_race_round_candidate (race_id, round_number, candidate_id),
  KEY idx_committee_ballots_election (election_id, group_id),
  KEY idx_committee_ballots_candidate (candidate_id),
  CONSTRAINT fk_committee_ballots_election FOREIGN KEY (election_id) REFERENCES committee_elections(id) ON DELETE CASCADE,
  CONSTRAINT fk_committee_ballots_race FOREIGN KEY (race_id) REFERENCES committee_election_races(id) ON DELETE CASCADE,
  CONSTRAINT fk_committee_ballots_group FOREIGN KEY (group_id) REFERENCES `groups`(id) ON DELETE CASCADE,
  CONSTRAINT fk_committee_ballots_candidate FOREIGN KEY (candidate_id) REFERENCES committee_election_candidates(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

CREATE TABLE committee_office_terms (
  id BIGINT NOT NULL AUTO_INCREMENT,
  group_id INT NOT NULL,
  office_role ENUM('CHAIRPERSON','SECRETARY','TREASURER') NOT NULL,
  user_id INT NOT NULL,
  election_id BIGINT NOT NULL,
  race_id BIGINT NOT NULL,
  term_start_at DATETIME NOT NULL,
  term_end_at DATETIME NOT NULL,
  ended_at DATETIME NULL,
  status ENUM('ACTIVE','ENDED','EXPIRED_PENDING_HANDOVER','VACATED') NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_committee_office_term_race (race_id),
  KEY idx_committee_office_terms_current (group_id, office_role, status),
  KEY idx_committee_office_terms_user (group_id, user_id, status),
  KEY idx_committee_office_terms_election (election_id),
  KEY idx_committee_office_terms_expiry (status, term_end_at),
  CONSTRAINT fk_committee_office_terms_group FOREIGN KEY (group_id) REFERENCES `groups`(id) ON DELETE CASCADE,
  CONSTRAINT fk_committee_office_terms_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_committee_office_terms_election FOREIGN KEY (election_id) REFERENCES committee_elections(id) ON DELETE RESTRICT,
  CONSTRAINT fk_committee_office_terms_race FOREIGN KEY (race_id) REFERENCES committee_election_races(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
