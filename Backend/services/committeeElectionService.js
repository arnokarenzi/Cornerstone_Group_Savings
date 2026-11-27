"use strict";

const crypto = require("node:crypto");
const db = require("../config/db");
const { majorityThreshold } = require("./constitutionRules");
const { writeAuditEvent } = require("./auditService");
const {
  ELECTED_OFFICES,
  COMMITTEE_TERM_MONTHS,
  BALLOT_TYPE,
  VOTE_RULE,
  NOMINATION_DAYS,
  VOTING_DAYS,
  RUNOFF_DAYS,
  assertOfficeRole,
  decideElectionRound,
  isEligibleCandidateRole,
} = require("./committeeElectionRules");
const { createUserNotification, notifyUsers, notifyAllEligibleMembers } = require("./notificationService");

const ACTIVE_ELECTION_STATUSES = ["NOMINATIONS_OPEN", "VOTING_OPEN", "RUNOFF_OPEN", "HANDOVER_PENDING"];
const LEADERSHIP_ROLES = ["ADMIN", ...ELECTED_OFFICES];

function httpError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function positiveId(value, label = "ID") {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw httpError(`${label} must be a positive integer.`);
  return parsed;
}

function auditMeta(req) {
  return {
    ipAddress: req?.ip || req?.socket?.remoteAddress || null,
    userAgent: req?.userAgent || req?.get?.("user-agent") || null,
  };
}

async function logElectionAudit(connection, { groupId, actorUserId, action, entityType = "COMMITTEE_ELECTION", entityId, beforeData = null, afterData = null, req }) {
  await writeAuditEvent(connection, {
    groupId,
    actorUserId,
    action,
    entityType,
    entityId,
    beforeData,
    afterData,
    ...auditMeta(req),
  });
}

async function assertEligibleVoter(connection, groupId, userId, lock = false) {
  const [rows] = await connection.query(
    `SELECT id, full_name, email, role
       FROM users
      WHERE id = ? AND group_id = ?
        AND COALESCE(is_active, 1) = 1
        AND COALESCE(approval_status, 'APPROVED') = 'APPROVED'
        AND email_verified_at IS NOT NULL
      LIMIT 1${lock ? " FOR UPDATE" : ""}`,
    [userId, groupId],
  );
  if (!rows.length) throw httpError("Only active, approved, email-verified members of CORNESTONE may participate in committee elections.", 403);
  return rows[0];
}

async function getEligibleVoterCount(connection, groupId) {
  const [[row]] = await connection.query(
    `SELECT COUNT(*) AS total
       FROM users
      WHERE group_id = ?
        AND COALESCE(is_active, 1) = 1
        AND COALESCE(approval_status, 'APPROVED') = 'APPROVED'
        AND email_verified_at IS NOT NULL`,
    [groupId],
  );
  return Number(row?.total || 0);
}

async function assertElectionVoter(connection, groupId, electionId, userId) {
  await assertEligibleVoter(connection, groupId, userId, true);
  const [snapshotRows] = await connection.query(
    `SELECT voter_user_id
       FROM committee_election_eligible_voters
      WHERE election_id = ? AND group_id = ? AND voter_user_id = ?
      LIMIT 1`,
    [electionId, groupId, userId],
  );
  if (!snapshotRows.length) {
    throw httpError("You were not on the eligible member roll when this election's voting period opened.", 403);
  }
}

async function expireDueTerms(connection, groupId) {
  const [terms] = await connection.query(
    `SELECT id, office_role, user_id
       FROM committee_office_terms
      WHERE group_id = ?
        AND status IN ('ACTIVE','EXPIRED_PENDING_HANDOVER')
        AND term_end_at <= UTC_TIMESTAMP()
      FOR UPDATE`,
    [groupId],
  );

  for (const term of terms) {
    const [[pending]] = await connection.query(
      `SELECT COUNT(*) AS total
         FROM member_payment_submissions
        WHERE group_id = ? AND intended_recipient_user_id = ? AND status = 'REQUESTED'`,
      [groupId, term.user_id],
    );
    if (Number(pending?.total || 0) > 0) {
      await connection.query(
        "UPDATE committee_office_terms SET status = 'EXPIRED_PENDING_HANDOVER' WHERE id = ?",
        [term.id],
      );
      continue;
    }

    await connection.query(
      `UPDATE users
          SET role = 'MEMBER', token_version = token_version + 1
        WHERE id = ? AND group_id = ? AND role = ?`,
      [term.user_id, groupId, term.office_role],
    );
    await connection.query(
      `UPDATE committee_office_terms
          SET status = 'ENDED', ended_at = COALESCE(ended_at, UTC_TIMESTAMP())
        WHERE id = ?`,
      [term.id],
    );
    await logElectionAudit(connection, {
      groupId,
      actorUserId: null,
      action: "COMMITTEE_TERM_EXPIRED",
      entityId: term.id,
      afterData: { officeRole: term.office_role, userId: Number(term.user_id), automatic: true },
    });
  }
}

async function disqualifyIneligibleCandidates(connection, electionId) {
  await connection.query(
    `UPDATE committee_election_candidates c
       JOIN committee_election_races r ON r.id = c.race_id
       JOIN users u ON u.id = c.candidate_user_id
        SET c.status = 'DISQUALIFIED', c.responded_at = UTC_TIMESTAMP()
      WHERE c.election_id = ? AND c.status = 'ACCEPTED'
        AND (
          COALESCE(u.is_active, 1) <> 1
          OR COALESCE(u.approval_status, 'APPROVED') <> 'APPROVED'
          OR u.email_verified_at IS NULL
          OR u.role NOT IN ('MEMBER', r.office_role)
        )`,
    [electionId],
  );
}

async function setRaceNoWinner(connection, raceId, reason) {
  await connection.query(
    `UPDATE committee_election_races
        SET status = 'NO_WINNER', winner_user_id = NULL, completed_at = UTC_TIMESTAMP()
      WHERE id = ?`,
    [raceId],
  );
  if (reason) {
    await connection.query(
      `UPDATE committee_election_races SET completed_at = UTC_TIMESTAMP() WHERE id = ?`,
      [raceId],
    );
  }
}

async function attemptAssignWinner(connection, { groupId, electionId, race }) {
  // The ballot count resolves to a candidate's user ID. The race stores that
  // elected user, while the private ballot table never stores voter identity.
  let winner = null;
  if (race.winner_user_id) {
    const [rows] = await connection.query(
      `SELECT c.id AS candidate_id, c.candidate_user_id, u.full_name, u.email,
              u.role, u.is_active, u.approval_status, u.email_verified_at
         FROM committee_election_candidates c
         JOIN users u ON u.id = c.candidate_user_id
        WHERE c.election_id = ? AND c.race_id = ?
          AND c.candidate_user_id = ? AND c.status = 'ACCEPTED'
        LIMIT 1 FOR UPDATE`,
      [electionId, race.id, race.winner_user_id],
    );
    winner = rows[0] || null;
  }
  if (!winner) return false;

  const officeRole = String(race.office_role).toUpperCase();
  if (Number(winner.is_active) !== 1 || String(winner.approval_status).toUpperCase() !== "APPROVED" || !winner.email_verified_at || !isEligibleCandidateRole(winner.role, officeRole)) {
    await setRaceNoWinner(connection, race.id, "The elected candidate is no longer eligible.");
    return true;
  }

  const [outgoingHolders] = await connection.query(
    `SELECT id, full_name, email, role
       FROM users
      WHERE group_id = ? AND role = ? AND id <> ?
      FOR UPDATE`,
    [groupId, officeRole, winner.candidate_user_id],
  );

  for (const outgoing of outgoingHolders) {
    const [[pending]] = await connection.query(
      `SELECT COUNT(*) AS total
         FROM member_payment_submissions
        WHERE group_id = ? AND intended_recipient_user_id = ? AND status = 'REQUESTED'`,
      [groupId, outgoing.id],
    );
    if (Number(pending?.total || 0) > 0) {
      await connection.query(
        `UPDATE committee_election_races
            SET status = 'HANDOVER_PENDING', winner_user_id = ?, completed_at = NULL
          WHERE id = ?`,
        [winner.candidate_user_id, race.id],
      );
      return false;
    }
  }

  for (const outgoing of outgoingHolders) {
    await connection.query(
      `UPDATE users SET role = 'MEMBER', token_version = token_version + 1
        WHERE id = ? AND group_id = ? AND role = ?`,
      [outgoing.id, groupId, officeRole],
    );
    await logElectionAudit(connection, {
      groupId,
      actorUserId: null,
      action: "COMMITTEE_OFFICE_TRANSFERRED",
      entityId: race.id,
      beforeData: { userId: Number(outgoing.id), role: officeRole },
      afterData: { userId: Number(winner.candidate_user_id), role: officeRole, electionId },
    });
  }

  await connection.query(
    `UPDATE committee_office_terms
        SET status = 'ENDED', ended_at = COALESCE(ended_at, UTC_TIMESTAMP())
      WHERE group_id = ? AND office_role = ? AND status IN ('ACTIVE','EXPIRED_PENDING_HANDOVER')`,
    [groupId, officeRole],
  );

  await connection.query(
    `UPDATE users
        SET role = ?, token_version = token_version + 1
      WHERE id = ? AND group_id = ? AND role IN ('MEMBER', ?)` ,
    [officeRole, winner.candidate_user_id, groupId, officeRole],
  );
  await connection.query(
    `INSERT INTO committee_office_terms
      (group_id, office_role, user_id, election_id, race_id, term_start_at, term_end_at, status)
     VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(), DATE_ADD(UTC_TIMESTAMP(), INTERVAL 12 MONTH), 'ACTIVE')`,
    [groupId, officeRole, winner.candidate_user_id, electionId, race.id],
  );
  await connection.query(
    `UPDATE committee_election_races
        SET status = 'ELECTED', winner_user_id = ?, completed_at = UTC_TIMESTAMP()
      WHERE id = ?`,
    [winner.candidate_user_id, race.id],
  );
  await createUserNotification(connection, {
    groupId, userId: Number(winner.candidate_user_id),
    notificationKey: `committee-election:${Number(electionId)}:${officeRole}:elected:${Number(winner.candidate_user_id)}`,
    category: "ELECTION", eventType: "COMMITTEE_OFFICE_ELECTED", priority: "HIGH",
    title: `You were elected ${officeRole.toLowerCase()}`,
    message: `Members elected you as ${officeRole.toLowerCase()}. Your 12-month term has started. Sign out and sign in again to refresh your committee dashboard access.`,
    targetTab: "elections", referenceType: "COMMITTEE_ELECTION", referenceId: electionId,
  });
  await notifyAllEligibleMembers(connection, {
    groupId, notificationKey: `committee-election:${Number(electionId)}:${officeRole}:result`,
    category: "ELECTION", eventType: "COMMITTEE_ELECTION_RESULT", priority: "NORMAL",
    title: `${officeRole.toLowerCase()} election result is published`,
    message: `${winner.full_name} received the highest number of valid votes and has been elected ${officeRole.toLowerCase()}. Non-voters were treated as abstentions.`,
    targetTab: "elections", referenceType: "COMMITTEE_ELECTION", referenceId: electionId,
  });
  await logElectionAudit(connection, {
    groupId,
    actorUserId: null,
    action: "COMMITTEE_ELECTED_ROLE_ASSIGNED",
    entityId: race.id,
    afterData: {
      electionId,
      officeRole,
      winnerUserId: Number(winner.candidate_user_id),
      termMonths: COMMITTEE_TERM_MONTHS,
      privateBallot: true,
      tokenVersionIncremented: true,
    },
  });
  return true;
}

async function resolveRaceRound(connection, election, race) {
  const roundNumber = Number(race.round_number || 1);
  const finalistFilter = roundNumber === 2 ? " AND is_runoff_finalist = 1" : "";
  const [candidateRows] = await connection.query(
    `SELECT id, candidate_user_id, full_name_placeholder
       FROM (
         SELECT c.id, c.candidate_user_id, u.full_name AS full_name_placeholder
           FROM committee_election_candidates c
           JOIN users u ON u.id = c.candidate_user_id
          WHERE c.race_id = ? AND c.status = 'ACCEPTED'${finalistFilter}
       ) AS accepted_candidates
      ORDER BY id`,
    [race.id],
  );
  if (!candidateRows.length) {
    await setRaceNoWinner(connection, race.id, "No accepted candidates.");
    return;
  }
  const [voteRows] = await connection.query(
    `SELECT candidate_id, COUNT(*) AS votes
       FROM committee_election_ballots
      WHERE race_id = ? AND round_number = ?
      GROUP BY candidate_id`,
    [race.id, roundNumber],
  );
  const decision = decideElectionRound({
    eligibleVoters: Number(race.eligible_voter_count),
    candidates: candidateRows.map((row) => ({ id: Number(row.id), userId: Number(row.candidate_user_id), fullName: row.full_name_placeholder })),
    votes: voteRows.map((row) => ({ candidateId: Number(row.candidate_id), votes: Number(row.votes) })),
    roundNumber,
    rule: election.majority_rule || VOTE_RULE,
  });

  if (decision.status === "ELECTED") {
    await connection.query(
      `UPDATE committee_election_races SET winner_user_id = ? WHERE id = ?`,
      [decision.winner.userId, race.id],
    );
    const currentRace = { ...race, winner_user_id: decision.winner.userId };
    await attemptAssignWinner(connection, { groupId: Number(election.group_id), electionId: Number(election.id), race: currentRace });
    return;
  }

  if (decision.status === "RUNOFF_OPEN") {
    const finalistIds = decision.finalists.map((candidate) => candidate.candidateId);
    await connection.query("UPDATE committee_election_candidates SET is_runoff_finalist = 0 WHERE race_id = ?", [race.id]);
    const placeholders = finalistIds.map(() => "?").join(",");
    await connection.query(
      `UPDATE committee_election_candidates SET is_runoff_finalist = 1 WHERE race_id = ? AND id IN (${placeholders})`,
      [race.id, ...finalistIds],
    );
    await connection.query(
      `UPDATE committee_election_races
          SET status = 'RUNOFF_OPEN', round_number = 2,
              voting_closes_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 7 DAY)
        WHERE id = ?`,
      [race.id],
    );
    await notifyAllEligibleMembers(connection, {
      groupId: Number(election.group_id),
      notificationKey: `committee-election:${Number(election.id)}:${String(race.office_role)}:tie-runoff`,
      category: "ELECTION", eventType: "COMMITTEE_ELECTION_TIE_RUNOFF", priority: "HIGH",
      title: `A tie requires a runoff for ${String(race.office_role).toLowerCase()}`,
      message: "The first round had a tie for the highest number of votes. A private runoff is now open among the tied candidates. Voting is voluntary; non-voters remain abstentions.",
      targetTab: "elections", referenceType: "COMMITTEE_ELECTION", referenceId: election.id,
    });
    const [voterRows] = await connection.query(
      "SELECT voter_user_id FROM committee_election_eligible_voters WHERE election_id = ? AND group_id = ?",
      [election.id, election.group_id],
    );
    await notifyUsers(connection, voterRows.map((row) => row.voter_user_id), {
      groupId: Number(election.group_id),
      notificationKey: `committee-election:${Number(election.id)}:${Number(race.id)}:round:2:ballot`,
      category: "ELECTION", eventType: "COMMITTEE_ELECTION_RUNOFF_VOTING_OPEN", priority: "CRITICAL",
      title: `Runoff voting is open for ${String(race.office_role).toLowerCase()}`,
      message: "A tie-break runoff is open. Cast a private ballot if you wish to participate; choosing not to vote is an abstention.",
      targetTab: "elections", referenceType: "COMMITTEE_ELECTION", referenceId: election.id,
    });
    return;
  }

  await setRaceNoWinner(connection, race.id, decision.reason === "TIED_TOP_VOTES" ? "The runoff ended in a tie for the highest number of votes." : "No valid ballots were cast.");
  await notifyAllEligibleMembers(connection, {
    groupId: Number(election.group_id), notificationKey: `committee-election:${Number(election.id)}:${String(race.office_role)}:no-winner:round:${roundNumber}`,
    category: "ELECTION", eventType: "COMMITTEE_ELECTION_NO_WINNER", priority: "HIGH",
    title: `No ${String(race.office_role).toLowerCase()} was appointed`,
    message: decision.reason === "TIED_TOP_VOTES"
      ? "The runoff remained tied for the highest number of votes. No appointment was made; a new election is required."
      : "No valid ballots were cast in this round. No appointment was made; a new election is required.",
    targetTab: "elections", referenceType: "COMMITTEE_ELECTION", referenceId: election.id,
  });
}

async function recalculateElectionStatus(connection, electionId) {
  const [raceRows] = await connection.query(
    "SELECT status FROM committee_election_races WHERE election_id = ?",
    [electionId],
  );
  const statuses = raceRows.map((row) => String(row.status));
  let status = "COMPLETED";
  if (statuses.includes("NOMINATIONS_OPEN")) status = "NOMINATIONS_OPEN";
  else if (statuses.includes("VOTING_OPEN")) status = "VOTING_OPEN";
  else if (statuses.includes("RUNOFF_OPEN")) status = "RUNOFF_OPEN";
  else if (statuses.includes("HANDOVER_PENDING")) status = "HANDOVER_PENDING";
  const completed = status === "COMPLETED";
  await connection.query(
    `UPDATE committee_elections
        SET status = ?, completed_at = ${completed ? "COALESCE(completed_at, UTC_TIMESTAMP())" : "NULL"}
      WHERE id = ?`,
    [status, electionId],
  );
  return status;
}

async function advanceElectionInTransaction(connection, groupId) {
  await expireDueTerms(connection, groupId);
  const [eventRows] = await connection.query(
    `SELECT * FROM committee_elections
      WHERE group_id = ? AND status IN ('NOMINATIONS_OPEN','VOTING_OPEN','RUNOFF_OPEN','HANDOVER_PENDING')
      ORDER BY id DESC LIMIT 1 FOR UPDATE`,
    [groupId],
  );
  if (!eventRows.length) return null;
  let election = eventRows[0];

  if (String(election.status) === "NOMINATIONS_OPEN") {
    const [[dueRow]] = await connection.query(
      "SELECT nomination_closes_at <= UTC_TIMESTAMP() AS due FROM committee_elections WHERE id = ?",
      [election.id],
    );
    if (Number(dueRow?.due) === 1) {
      // Freeze the eligible voter roll when nominations close. This roll controls
      // who may participate; non-voters are abstentions and are not counted
      // against candidates under the MOST_VOTES rule.
      await connection.query(
        `INSERT INTO committee_election_eligible_voters (election_id, group_id, voter_user_id)
         SELECT ?, ?, id FROM users
          WHERE group_id = ?
            AND COALESCE(is_active, 1) = 1
            AND COALESCE(approval_status, 'APPROVED') = 'APPROVED'
            AND email_verified_at IS NOT NULL`,
        [election.id, groupId, groupId],
      );
      const [[snapshotCountRow]] = await connection.query(
        "SELECT COUNT(*) AS total FROM committee_election_eligible_voters WHERE election_id = ? AND group_id = ?",
        [election.id, groupId],
      );
      const snapshotEligibleVoters = Number(snapshotCountRow?.total || 0);
      const [voterRollRows] = await connection.query(
        "SELECT voter_user_id FROM committee_election_eligible_voters WHERE election_id = ? AND group_id = ?",
        [election.id, groupId],
      );
      await disqualifyIneligibleCandidates(connection, Number(election.id));
      const [races] = await connection.query(
        "SELECT * FROM committee_election_races WHERE election_id = ? FOR UPDATE",
        [election.id],
      );
      for (const race of races) {
        const [[candidateCount]] = await connection.query(
          `SELECT COUNT(*) AS total FROM committee_election_candidates
            WHERE race_id = ? AND status = 'ACCEPTED'`,
          [race.id],
        );
        if (!snapshotEligibleVoters || Number(candidateCount?.total || 0) === 0) {
          await setRaceNoWinner(connection, race.id, "No eligible voters or accepted candidates.");
          continue;
        }
        await connection.query(
          `UPDATE committee_election_races
              SET status = 'VOTING_OPEN', round_number = 1,
                  eligible_voter_count = ?, votes_required = ?,
                  voting_closes_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 7 DAY)
            WHERE id = ?`,
          [snapshotEligibleVoters, (String(election.majority_rule).toUpperCase() === VOTE_RULE ? 0 : majorityThreshold(snapshotEligibleVoters)), race.id],
        );
        await notifyUsers(connection, voterRollRows.map((row) => row.voter_user_id), {
          groupId: Number(groupId),
          notificationKey: `committee-election:${Number(election.id)}:${Number(race.id)}:round:1:ballot`,
          category: "ELECTION", eventType: "COMMITTEE_ELECTION_VOTING_OPEN", priority: "CRITICAL",
          title: `Voting is open for ${String(race.office_role).toLowerCase()}`,
          message: "Cast a private ballot for your preferred candidate. Voting is voluntary; members who do not vote are recorded as abstentions and are not counted against any candidate.",
          targetTab: "elections", referenceType: "COMMITTEE_ELECTION", referenceId: election.id,
        });
      }
    }
  }

  if (["VOTING_OPEN", "RUNOFF_OPEN"].includes(String(election.status))) {
    await disqualifyIneligibleCandidates(connection, Number(election.id));
  }

  const [dueRaces] = await connection.query(
    `SELECT * FROM committee_election_races
      WHERE election_id = ? AND status IN ('VOTING_OPEN','RUNOFF_OPEN')
        AND voting_closes_at <= UTC_TIMESTAMP()
      FOR UPDATE`,
    [election.id],
  );
  for (const race of dueRaces) {
    await resolveRaceRound(connection, election, race);
  }

  const [handoverRaces] = await connection.query(
    `SELECT * FROM committee_election_races
      WHERE election_id = ? AND status = 'HANDOVER_PENDING'
      FOR UPDATE`,
    [election.id],
  );
  for (const race of handoverRaces) {
    await attemptAssignWinner(connection, { groupId, electionId: Number(election.id), race });
  }

  await recalculateElectionStatus(connection, Number(election.id));
  const [freshRows] = await connection.query("SELECT * FROM committee_elections WHERE id = ?", [election.id]);
  election = freshRows[0] || election;
  return election;
}

async function createElection({ groupId, actorUserId, req }) {
  const group = positiveId(groupId, "Company ID");
  const actor = positiveId(actorUserId, "User ID");
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [groupRows] = await connection.query("SELECT id FROM `groups` WHERE id = ? FOR UPDATE", [group]);
    if (!groupRows.length) throw httpError("Company not found.", 404);

    const [constitutionRows] = await connection.query(
      `SELECT id, approval_method FROM group_constitutions
        WHERE group_id = ? AND status = 'CURRENT'
        ORDER BY version_number DESC LIMIT 1 FOR UPDATE`,
      [group],
    );
    if (!constitutionRows.length || String(constitutionRows[0].approval_method).toUpperCase() !== "MEMBER_VOTE") {
      throw httpError("The current Constitution & Rules must first be approved by member vote before committee elections can begin.", 409);
    }

    const [activeRows] = await connection.query(
      `SELECT id FROM committee_elections
        WHERE group_id = ? AND status IN ('NOMINATIONS_OPEN','VOTING_OPEN','RUNOFF_OPEN','HANDOVER_PENDING')
        ORDER BY id DESC LIMIT 1 FOR UPDATE`,
      [group],
    );
    if (activeRows.length) throw httpError("A committee election is already in progress for this company.", 409);

    const eligibleVoters = await getEligibleVoterCount(connection, group);
    if (eligibleVoters < 1) throw httpError("At least one active, approved, email-verified member is required to start an election.", 409);

    const [insertResult] = await connection.query(
      `INSERT INTO committee_elections
        (group_id, status, term_months, ballot_type, majority_rule, nomination_closes_at,
         voting_days, runoff_days, created_by)
       VALUES (?, 'NOMINATIONS_OPEN', ?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 7 DAY), ?, ?, ?)`,
      [group, COMMITTEE_TERM_MONTHS, BALLOT_TYPE, VOTE_RULE, VOTING_DAYS, RUNOFF_DAYS, actor],
    );
    const electionId = Number(insertResult.insertId);
    for (const officeRole of ELECTED_OFFICES) {
      await connection.query(
        `INSERT INTO committee_election_races (election_id, group_id, office_role, status)
         VALUES (?, ?, ?, 'NOMINATIONS_OPEN')`,
        [electionId, group, officeRole],
      );
    }
    await notifyAllEligibleMembers(connection, {
      groupId: group, notificationKey: `committee-election:${electionId}:nominations-open`,
      category: "ELECTION", eventType: "COMMITTEE_ELECTION_NOMINATIONS_OPEN", priority: "HIGH",
      title: "Committee nominations are open",
      message: "Nominations are open for Chairperson, Secretary and Treasurer for seven days. You may nominate an eligible member or yourself; a nominee must accept if nominated by someone else.",
      targetTab: "elections", referenceType: "COMMITTEE_ELECTION", referenceId: electionId,
    });
    await logElectionAudit(connection, {
      groupId: group,
      actorUserId: actor,
      action: "COMMITTEE_ELECTION_CREATED",
      entityId: electionId,
      afterData: {
        offices: ELECTED_OFFICES,
        termMonths: COMMITTEE_TERM_MONTHS,
        ballotType: BALLOT_TYPE,
        majorityRule: VOTE_RULE,
        nominationDays: NOMINATION_DAYS,
        votingDays: VOTING_DAYS,
        runoffDays: RUNOFF_DAYS,
        eligibleVotersAtCreation: eligibleVoters,
      },
      req,
    });
    await connection.commit();
    return { id: electionId, status: "NOMINATIONS_OPEN", termMonths: COMMITTEE_TERM_MONTHS, ballotType: BALLOT_TYPE, majorityRule: VOTE_RULE, nominationDays: NOMINATION_DAYS };
  } catch (error) {
    await connection.rollback().catch(() => {});
    throw error;
  } finally {
    connection.release();
  }
}

async function nominateCandidate({ groupId, electionId, actorUserId, officeRole: rawOfficeRole, candidateUserId, req }) {
  const group = positiveId(groupId, "Company ID");
  const election = positiveId(electionId, "Election ID");
  const actor = positiveId(actorUserId, "User ID");
  const candidate = positiveId(candidateUserId, "Candidate ID");
  const officeRole = assertOfficeRole(rawOfficeRole);
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query("SELECT id FROM `groups` WHERE id = ? FOR UPDATE", [group]);
    await advanceElectionInTransaction(connection, group);
    const [eventRows] = await connection.query(
      "SELECT * FROM committee_elections WHERE id = ? AND group_id = ? FOR UPDATE",
      [election, group],
    );
    if (!eventRows.length) throw httpError("Election not found.", 404);
    if (eventRows[0].status !== "NOMINATIONS_OPEN") throw httpError("The nomination period is closed.", 409);
    const [raceRows] = await connection.query(
      "SELECT id FROM committee_election_races WHERE election_id = ? AND group_id = ? AND office_role = ? AND status = 'NOMINATIONS_OPEN' FOR UPDATE",
      [election, group, officeRole],
    );
    if (!raceRows.length) throw httpError("Nominations are not open for this office.", 409);

    await assertEligibleVoter(connection, group, actor, true);
    const [candidateRows] = await connection.query(
      `SELECT id, full_name, role FROM users
        WHERE id = ? AND group_id = ? AND COALESCE(is_active, 1) = 1
          AND COALESCE(approval_status, 'APPROVED') = 'APPROVED'
          AND email_verified_at IS NOT NULL
        LIMIT 1 FOR UPDATE`,
      [candidate, group],
    );
    if (!candidateRows.length || !isEligibleCandidateRole(candidateRows[0].role, officeRole)) {
      throw httpError("Candidates must be active, approved, email-verified members who do not already hold another elected office.", 409);
    }
    const [otherNominations] = await connection.query(
      `SELECT id, race_id FROM committee_election_candidates
        WHERE election_id = ? AND candidate_user_id = ?
          AND status IN ('PENDING_ACCEPTANCE','ACCEPTED')
        LIMIT 1 FOR UPDATE`,
      [election, candidate],
    );
    if (otherNominations.length) {
      if (Number(otherNominations[0].race_id) === Number(raceRows[0].id)) throw httpError("This member has already been nominated for this office.", 409);
      throw httpError("A member may be nominated for only one committee office in an election.", 409);
    }

    const status = candidate === actor ? "ACCEPTED" : "PENDING_ACCEPTANCE";
    const [insertResult] = await connection.query(
      `INSERT INTO committee_election_candidates
        (election_id, race_id, group_id, candidate_user_id, nominated_by_user_id, status, responded_at)
       VALUES (?, ?, ?, ?, ?, ?, ${status === "ACCEPTED" ? "UTC_TIMESTAMP()" : "NULL"})`,
      [election, raceRows[0].id, group, candidate, actor, status],
    );
    if (candidate !== actor) {
      await createUserNotification(connection, {
        groupId: group, userId: candidate, notificationKey: `committee-election:${election}:nomination:${Number(insertResult.insertId)}:accept`,
        category: "ELECTION", eventType: "COMMITTEE_NOMINATION_ACCEPTANCE_REQUIRED", priority: "HIGH",
        title: `You were nominated for ${officeRole.toLowerCase()}`,
        message: "A member nominated you for an elected committee position. Accept or decline the nomination before nominations close.",
        targetTab: "elections", referenceType: "COMMITTEE_ELECTION_CANDIDATE", referenceId: insertResult.insertId,
      });
    }
    await logElectionAudit(connection, {
      groupId: group,
      actorUserId: actor,
      action: "COMMITTEE_CANDIDATE_NOMINATED",
      entityId: insertResult.insertId,
      afterData: { electionId: election, officeRole, candidateUserId: candidate, status },
      req,
    });
    await connection.commit();
    return { id: Number(insertResult.insertId), officeRole, candidateUserId: candidate, status, message: status === "ACCEPTED" ? "Your self-nomination has been recorded." : "Nomination sent. The candidate must accept before the nomination period closes." };
  } catch (error) {
    await connection.rollback().catch(() => {});
    if (error.code === "ER_DUP_ENTRY") throw httpError("This member has already been nominated for this office.", 409);
    throw error;
  } finally {
    connection.release();
  }
}

async function respondToNomination({ groupId, electionId, candidateId, userId, decision, req }) {
  const group = positiveId(groupId, "Company ID");
  const election = positiveId(electionId, "Election ID");
  const nomination = positiveId(candidateId, "Nomination ID");
  const actor = positiveId(userId, "User ID");
  const normalizedDecision = String(decision || "").trim().toUpperCase();
  if (!["ACCEPT", "DECLINE", "WITHDRAW"].includes(normalizedDecision)) throw httpError("Choose ACCEPT, DECLINE or WITHDRAW.");
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query("SELECT id FROM `groups` WHERE id = ? FOR UPDATE", [group]);
    await advanceElectionInTransaction(connection, group);
    const [rows] = await connection.query(
      `SELECT c.*, r.office_role, r.status AS race_status, e.status AS election_status
         FROM committee_election_candidates c
         JOIN committee_election_races r ON r.id = c.race_id
         JOIN committee_elections e ON e.id = c.election_id
        WHERE c.id = ? AND c.election_id = ? AND c.group_id = ? AND c.candidate_user_id = ?
        LIMIT 1 FOR UPDATE`,
      [nomination, election, group, actor],
    );
    if (!rows.length) throw httpError("This nomination does not belong to your account.", 404);
    const row = rows[0];
    if (row.election_status !== "NOMINATIONS_OPEN" || row.race_status !== "NOMINATIONS_OPEN") throw httpError("The nomination period is closed.", 409);
    if (normalizedDecision === "ACCEPT" && row.status !== "PENDING_ACCEPTANCE") throw httpError("This nomination is no longer awaiting acceptance.", 409);
    if (normalizedDecision === "DECLINE" && row.status !== "PENDING_ACCEPTANCE") throw httpError("Only a pending nomination can be declined.", 409);
    if (normalizedDecision === "WITHDRAW" && row.status !== "ACCEPTED") throw httpError("Only an accepted nomination can be withdrawn.", 409);
    if (normalizedDecision === "ACCEPT") {
      const [eligible] = await connection.query(
        `SELECT role FROM users WHERE id = ? AND group_id = ? AND is_active = 1
          AND approval_status = 'APPROVED' AND email_verified_at IS NOT NULL FOR UPDATE`,
        [actor, group],
      );
      if (!eligible.length || !isEligibleCandidateRole(eligible[0].role, row.office_role)) throw httpError("You are no longer eligible to stand for this office.", 409);
      const [other] = await connection.query(
        `SELECT id FROM committee_election_candidates
          WHERE election_id = ? AND candidate_user_id = ? AND id <> ?
            AND status IN ('PENDING_ACCEPTANCE','ACCEPTED') LIMIT 1 FOR UPDATE`,
        [election, actor, nomination],
      );
      if (other.length) throw httpError("You already have an active nomination for another committee office.", 409);
    }
    const nextStatus = { ACCEPT: "ACCEPTED", DECLINE: "DECLINED", WITHDRAW: "WITHDRAWN" }[normalizedDecision];
    await connection.query(
      "UPDATE committee_election_candidates SET status = ?, responded_at = UTC_TIMESTAMP() WHERE id = ?",
      [nextStatus, nomination],
    );
    if (Number(row.nominated_by_user_id) !== actor) {
      await createUserNotification(connection, {
        groupId: group,
        userId: Number(row.nominated_by_user_id),
        notificationKey: `committee-election:${election}:nomination:${nomination}:response:${nextStatus}`,
        category: "ELECTION",
        eventType: `COMMITTEE_NOMINATION_${nextStatus}`,
        priority: "NORMAL",
        title: nextStatus === "ACCEPTED" ? "Your committee nomination was accepted" : nextStatus === "DECLINED" ? "Your committee nomination was declined" : "A candidate withdrew a nomination",
        message: nextStatus === "ACCEPTED"
          ? `The nominated candidate accepted the ${String(row.office_role).toLowerCase()} nomination.`
          : nextStatus === "DECLINED"
            ? `The nominated candidate declined the ${String(row.office_role).toLowerCase()} nomination.`
            : `The candidate withdrew from the ${String(row.office_role).toLowerCase()} nomination.`,
        targetTab: "elections",
        referenceType: "COMMITTEE_ELECTION_CANDIDATE",
        referenceId: nomination,
      });
    }
    await logElectionAudit(connection, {
      groupId: group,
      actorUserId: actor,
      action: `COMMITTEE_CANDIDATE_${nextStatus}`,
      entityId: nomination,
      afterData: { electionId: election, officeRole: row.office_role },
      req,
    });
    await connection.commit();
    return { status: nextStatus, message: nextStatus === "ACCEPTED" ? "You have accepted the nomination." : nextStatus === "DECLINED" ? "You declined the nomination." : "You withdrew your nomination." };
  } catch (error) {
    await connection.rollback().catch(() => {});
    throw error;
  } finally {
    connection.release();
  }
}

async function castPrivateBallot({ groupId, electionId, raceId, voterUserId, candidateId, roundNumber, req }) {
  const group = positiveId(groupId, "Company ID");
  const election = positiveId(electionId, "Election ID");
  const race = positiveId(raceId, "Race ID");
  const voter = positiveId(voterUserId, "Voter ID");
  const candidate = positiveId(candidateId, "Candidate ID");
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query("SELECT id FROM `groups` WHERE id = ? FOR UPDATE", [group]);
    await advanceElectionInTransaction(connection, group);
    const [raceRows] = await connection.query(
      `SELECT r.*, e.status AS election_status
         FROM committee_election_races r
         JOIN committee_elections e ON e.id = r.election_id
        WHERE r.id = ? AND r.election_id = ? AND r.group_id = ?
        LIMIT 1 FOR UPDATE`,
      [race, election, group],
    );
    if (!raceRows.length) throw httpError("Election office not found.", 404);
    const currentRace = raceRows[0];
    if (!["VOTING_OPEN", "RUNOFF_OPEN"].includes(currentRace.status)) throw httpError("Voting is not open for this office.", 409);
    if (Number(roundNumber) !== Number(currentRace.round_number)) {
      throw httpError("The election round changed before your ballot was submitted. Refresh the election page and review the current candidates.", 409);
    }
    const [dueRows] = await connection.query(
      "SELECT voting_closes_at > UTC_TIMESTAMP() AS still_open FROM committee_election_races WHERE id = ?",
      [race],
    );
    if (!Number(dueRows[0]?.still_open)) throw httpError("The voting period has closed.", 409);
    await assertElectionVoter(connection, group, election, voter);

    const finalistClause = Number(currentRace.round_number) === 2 ? " AND is_runoff_finalist = 1" : "";
    const [candidateRows] = await connection.query(
      `SELECT id FROM committee_election_candidates
        WHERE id = ? AND race_id = ? AND election_id = ? AND group_id = ?
          AND status = 'ACCEPTED'${finalistClause}
        LIMIT 1 FOR UPDATE`,
      [candidate, race, election, group],
    );
    if (!candidateRows.length) throw httpError("Choose an eligible candidate for this election round.", 400);

    await connection.query(
      `INSERT INTO committee_election_voter_participation
        (election_id, race_id, group_id, round_number, voter_user_id)
       VALUES (?, ?, ?, ?, ?)`,
      [election, race, group, currentRace.round_number, voter],
    );
    // Deliberately do not write voter_user_id to the ballot table.
    await connection.query(
      `INSERT INTO committee_election_ballots
        (ballot_id, election_id, race_id, group_id, round_number, candidate_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [crypto.randomBytes(32).toString("hex"), election, race, group, currentRace.round_number, candidate],
    );
    await createUserNotification(connection, {
      groupId: group,
      userId: voter,
      notificationKey: `committee-election:${election}:${race}:round:${Number(currentRace.round_number)}:ballot-receipt:${voter}`,
      category: "ELECTION",
      eventType: "COMMITTEE_ELECTION_BALLOT_RECEIVED",
      priority: "LOW",
      title: `Your ${String(currentRace.office_role).toLowerCase()} ballot was recorded`,
      message: "Your private ballot has been received. Your candidate choice remains secret and is not stored against your account.",
      targetTab: "elections",
      referenceType: "COMMITTEE_ELECTION",
      referenceId: election,
    });
    await logElectionAudit(connection, {
      groupId: group,
      actorUserId: voter,
      action: "COMMITTEE_ELECTION_BALLOT_CAST",
      entityId: race,
      afterData: { electionId: election, officeRole: currentRace.office_role, roundNumber: Number(currentRace.round_number), private: true },
      req,
    });
    await connection.commit();
    return { success: true, message: "Your private ballot has been recorded. Your selection cannot be viewed by other members." };
  } catch (error) {
    await connection.rollback().catch(() => {});
    if (error.code === "ER_DUP_ENTRY") throw httpError("You have already voted in this office and round.", 409);
    throw error;
  } finally {
    connection.release();
  }
}

async function getElectionDashboard({ groupId, userId }) {
  const group = positiveId(groupId, "Company ID");
  const user = positiveId(userId, "User ID");
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [groupRows] = await connection.query("SELECT id FROM `groups` WHERE id = ? FOR UPDATE", [group]);
    if (!groupRows.length) throw httpError("Company not found.", 404);
    await advanceElectionInTransaction(connection, group);

    const [eventRows] = await connection.query(
      "SELECT * FROM committee_elections WHERE group_id = ? ORDER BY id DESC LIMIT 1",
      [group],
    );
    const election = eventRows[0] || null;
    let races = [];
    let myPendingNominations = [];
    let eligibleMembers = [];

    if (election) {
      const [raceRows] = await connection.query(
        "SELECT * FROM committee_election_races WHERE election_id = ? ORDER BY FIELD(office_role,'CHAIRPERSON','SECRETARY','TREASURER')",
        [election.id],
      );
      for (const race of raceRows) {
        const [candidateRows] = await connection.query(
          `SELECT c.id, c.candidate_user_id, c.nominated_by_user_id, c.status,
                  c.is_runoff_finalist, c.nominated_at, c.responded_at,
                  u.full_name, u.role
             FROM committee_election_candidates c
             JOIN users u ON u.id = c.candidate_user_id
            WHERE c.race_id = ?
            ORDER BY u.full_name`,
          [race.id],
        );
        const [participationRows] = await connection.query(
          `SELECT id FROM committee_election_voter_participation
            WHERE race_id = ? AND round_number = ? AND voter_user_id = ? LIMIT 1`,
          [race.id, race.round_number, user],
        );
        let results = [];
        const resultsPublished = ["ELECTED", "NO_WINNER", "HANDOVER_PENDING"].includes(String(race.status));
        if (resultsPublished) {
          const [resultRows] = await connection.query(
            `SELECT b.round_number, b.candidate_id, c.candidate_user_id,
                    u.full_name, COUNT(*) AS votes
               FROM committee_election_ballots b
               JOIN committee_election_candidates c ON c.id = b.candidate_id
               JOIN users u ON u.id = c.candidate_user_id
              WHERE b.race_id = ?
              GROUP BY b.round_number, b.candidate_id, c.candidate_user_id, u.full_name
              ORDER BY b.round_number, votes DESC, u.full_name`,
            [race.id],
          );
          results = resultRows.map((row) => ({
            roundNumber: Number(row.round_number),
            candidateId: Number(row.candidate_id),
            userId: Number(row.candidate_user_id),
            fullName: row.full_name,
            votes: Number(row.votes),
          }));
        }
        let roundTurnout = [];
        if (resultsPublished) {
          const [turnoutRows] = await connection.query(
            `SELECT round_number, COUNT(*) AS votes_cast
               FROM committee_election_ballots
              WHERE race_id = ?
              GROUP BY round_number
              ORDER BY round_number`,
            [race.id],
          );
          roundTurnout = turnoutRows.map((row) => ({
            roundNumber: Number(row.round_number),
            votesCast: Number(row.votes_cast || 0),
            eligibleVoters: Number(race.eligible_voter_count || 0),
            abstentions: Math.max(0, Number(race.eligible_voter_count || 0) - Number(row.votes_cast || 0)),
          }));
        }
        races.push({
          id: Number(race.id),
          officeRole: race.office_role,
          status: race.status,
          roundNumber: Number(race.round_number),
          eligibleVoterCount: Number(race.eligible_voter_count),
          votesRequired: Number(race.votes_required),
          votingRule: election.majority_rule || VOTE_RULE,
          roundTurnout,
          votingClosesAt: race.voting_closes_at,
          winnerUserId: race.winner_user_id == null ? null : Number(race.winner_user_id),
          userHasVoted: participationRows.length > 0,
          candidates: candidateRows.map((row) => ({
            id: Number(row.id),
            userId: Number(row.candidate_user_id),
            nominatedByUserId: Number(row.nominated_by_user_id),
            fullName: row.full_name,
            currentRole: row.role,
            status: row.status,
            isRunoffFinalist: Number(row.is_runoff_finalist) === 1,
            isCurrentUser: Number(row.candidate_user_id) === user,
          })),
          resultsPublished,
          results,
        });
      }
      const [pendingRows] = await connection.query(
        `SELECT c.id, c.election_id, r.office_role, u.full_name AS nominated_by_name, c.nominated_at
           FROM committee_election_candidates c
           JOIN committee_election_races r ON r.id = c.race_id
           JOIN users u ON u.id = c.nominated_by_user_id
          WHERE c.election_id = ? AND c.candidate_user_id = ? AND c.status = 'PENDING_ACCEPTANCE'
          ORDER BY c.nominated_at`,
        [election.id, user],
      );
      myPendingNominations = pendingRows.map((row) => ({
        id: Number(row.id), electionId: Number(row.election_id), officeRole: row.office_role,
        nominatedByName: row.nominated_by_name, nominatedAt: row.nominated_at,
      }));
      if (election.status === "NOMINATIONS_OPEN") {
        const [memberRows] = await connection.query(
          `SELECT id, full_name, role FROM users
            WHERE group_id = ? AND COALESCE(is_active, 1) = 1
              AND COALESCE(approval_status, 'APPROVED') = 'APPROVED'
              AND email_verified_at IS NOT NULL AND role <> 'ADMIN'
            ORDER BY full_name`,
          [group],
        );
        eligibleMembers = memberRows.map((row) => ({ id: Number(row.id), fullName: row.full_name, role: row.role }));
      }
    }

    const [officeRows] = await connection.query(
      `SELECT u.id, u.full_name, u.role, t.term_start_at, t.term_end_at, t.status AS term_status
         FROM users u
         LEFT JOIN committee_office_terms t
           ON t.user_id = u.id AND t.group_id = u.group_id AND t.office_role = u.role
          AND t.status IN ('ACTIVE','EXPIRED_PENDING_HANDOVER')
        WHERE u.group_id = ? AND u.role IN ('CHAIRPERSON','SECRETARY','TREASURER')
          AND u.is_active = 1 AND u.approval_status = 'APPROVED'
        ORDER BY FIELD(u.role,'CHAIRPERSON','SECRETARY','TREASURER')`,
      [group],
    );

    await connection.commit();
    return {
      success: true,
      election: election ? {
        id: Number(election.id),
        status: election.status,
        termMonths: Number(election.term_months),
        ballotType: election.ballot_type,
        majorityRule: election.majority_rule,
        nominationClosesAt: election.nomination_closes_at,
        createdAt: election.created_at,
        completedAt: election.completed_at,
      } : null,
      races,
      myPendingNominations,
      eligibleMembers,
      currentCommittee: officeRows.map((row) => ({
        id: Number(row.id), fullName: row.full_name, role: row.role,
        termStartAt: row.term_start_at, termEndAt: row.term_end_at, termStatus: row.term_status || "LEGACY_TERM_NOT_RECORDED",
      })),
      policy: {
        offices: ELECTED_OFFICES,
        termMonths: COMMITTEE_TERM_MONTHS,
        ballotType: BALLOT_TYPE,
        majorityRule: VOTE_RULE,
        nominationDays: NOMINATION_DAYS,
        votingDays: VOTING_DAYS,
        runoffDays: RUNOFF_DAYS,
      },
    };
  } catch (error) {
    await connection.rollback().catch(() => {});
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = {
  createElection,
  nominateCandidate,
  respondToNomination,
  castPrivateBallot,
  getElectionDashboard,
  advanceElectionInTransaction,
  expireDueTerms,
};
