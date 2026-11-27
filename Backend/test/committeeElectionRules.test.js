"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  ELECTED_OFFICES,
  COMMITTEE_TERM_MONTHS,
  BALLOT_TYPE,
  VOTE_RULE,
  LEGACY_VOTE_RULE,
  NOMINATION_DAYS,
  VOTING_DAYS,
  RUNOFF_DAYS,
  assertOfficeRole,
  decideElectionRound,
  isEligibleCandidateRole,
} = require("../services/committeeElectionRules");
const { majorityThreshold } = require("../services/constitutionRules");

test("committee election uses the three selected offices and a 12-month private-ballot policy", () => {
  assert.deepEqual(ELECTED_OFFICES, ["CHAIRPERSON", "SECRETARY", "TREASURER"]);
  assert.equal(COMMITTEE_TERM_MONTHS, 12);
  assert.equal(BALLOT_TYPE, "PRIVATE");
  assert.equal(VOTE_RULE, "MOST_VOTES");
  assert.equal(LEGACY_VOTE_RULE, "ABSOLUTE_MAJORITY");
  assert.equal(NOMINATION_DAYS, 7);
  assert.equal(VOTING_DAYS, 7);
  assert.equal(RUNOFF_DAYS, 7);
});

test("only Chairperson, Secretary and Treasurer are elected offices", () => {
  assert.equal(assertOfficeRole("chairperson"), "CHAIRPERSON");
  assert.equal(assertOfficeRole("SECRETARY"), "SECRETARY");
  assert.equal(assertOfficeRole("treasurer"), "TREASURER");
  assert.throws(() => assertOfficeRole("ADMIN"), /Administrator is not an elected committee office/);
  assert.throws(() => assertOfficeRole("MEMBER"), /Choose Chairperson/);
});

test("plurality rule elects the candidate with most votes even below 50% of eligible members", () => {
  const result = decideElectionRound({
    eligibleVoters: 40,
    candidates: [{ id: 1, userId: 101 }, { id: 2, userId: 102 }, { id: 3, userId: 103 }],
    votes: [{ candidateId: 1, votes: 12 }, { candidateId: 2, votes: 8 }, { candidateId: 3, votes: 5 }],
    roundNumber: 1,
  });
  assert.equal(result.status, "ELECTED");
  assert.equal(result.rule, "MOST_VOTES");
  assert.equal(result.winner.userId, 101);
  assert.equal(result.highestVotes, 12);
  assert.equal(result.totalVotes, 25);
  assert.equal(result.abstentions, 15);
  assert.equal(result.requiredVotes, null);
});

test("non-voters are abstentions and do not count against any candidate", () => {
  const result = decideElectionRound({
    eligibleVoters: 100,
    candidates: [{ id: 1, userId: 101 }, { id: 2, userId: 102 }],
    votes: [{ candidateId: 1, votes: 1 }, { candidateId: 2, votes: 0 }],
    roundNumber: 1,
  });
  assert.equal(result.status, "ELECTED");
  assert.equal(result.winner.userId, 101);
  assert.equal(result.totalVotes, 1);
  assert.equal(result.abstentions, 99);
});

test("a tie for the highest vote count opens a runoff only among tied leaders", () => {
  const result = decideElectionRound({
    eligibleVoters: 20,
    candidates: [{ id: 1, userId: 101 }, { id: 2, userId: 102 }, { id: 3, userId: 103 }, { id: 4, userId: 104 }],
    votes: [{ candidateId: 1, votes: 7 }, { candidateId: 2, votes: 7 }, { candidateId: 3, votes: 4 }, { candidateId: 4, votes: 1 }],
    roundNumber: 1,
  });
  assert.equal(result.status, "RUNOFF_OPEN");
  assert.deepEqual(result.finalists.map((candidate) => candidate.candidateId), [1, 2]);
  assert.equal(result.requiredVotes, null);
});

test("a tied runoff produces no winner and requires a new election", () => {
  const result = decideElectionRound({
    eligibleVoters: 20,
    candidates: [{ id: 1, userId: 101 }, { id: 2, userId: 102 }],
    votes: [{ candidateId: 1, votes: 6 }, { candidateId: 2, votes: 6 }],
    roundNumber: 2,
  });
  assert.equal(result.status, "NO_WINNER");
  assert.equal(result.reason, "TIED_TOP_VOTES");
  assert.equal(result.winner, null);
});

test("no ballots cast means no winner, while not voting is not an eligibility failure", () => {
  const result = decideElectionRound({
    eligibleVoters: 12,
    candidates: [{ id: 1, userId: 101 }, { id: 2, userId: 102 }],
    votes: [],
    roundNumber: 1,
  });
  assert.equal(result.status, "NO_WINNER");
  assert.equal(result.reason, "NO_BALLOTS_CAST");
  assert.equal(result.abstentions, 12);
});

test("historical absolute-majority elections retain their original decision rule", () => {
  assert.equal(majorityThreshold(10), 6);
  const result = decideElectionRound({
    rule: LEGACY_VOTE_RULE,
    eligibleVoters: 10,
    candidates: [{ id: 1, userId: 101 }, { id: 2, userId: 102 }],
    votes: [{ candidateId: 1, votes: 5 }, { candidateId: 2, votes: 4 }],
    roundNumber: 1,
  });
  assert.equal(result.status, "RUNOFF_OPEN");
  assert.equal(result.requiredVotes, 6);
});

test("candidate eligibility prevents an administrator or a different office holder from running", () => {
  assert.equal(isEligibleCandidateRole("MEMBER", "CHAIRPERSON"), true);
  assert.equal(isEligibleCandidateRole("CHAIRPERSON", "CHAIRPERSON"), true);
  assert.equal(isEligibleCandidateRole("SECRETARY", "CHAIRPERSON"), false);
  assert.equal(isEligibleCandidateRole("ADMIN", "TREASURER"), false);
});

test("private ballot schema contains no voter identity, participation ID or cast timestamp", () => {
  const migrationPath = path.join(__dirname, "../migrations/2026-11-27-phase10-democratic-committee-elections.sql");
  const sql = fs.readFileSync(migrationPath, "utf8");
  const ballotTable = sql.match(/CREATE TABLE committee_election_ballots \(([\s\S]*?)\) ENGINE=/i)?.[1];
  assert.ok(ballotTable, "private ballot table should be present in the migration");
  assert.doesNotMatch(ballotTable, /voter_user_id|participation_id|cast_at/i);
  assert.match(ballotTable, /ballot_id CHAR\(64\)/i);
  const participationTable = sql.match(/CREATE TABLE committee_election_voter_participation \(([\s\S]*?)\) ENGINE=/i)?.[1];
  assert.ok(participationTable);
  assert.match(participationTable, /voter_user_id INT/i);
  assert.doesNotMatch(participationTable, /candidate_id/i);
});

test("election freezes the eligible voter roll separately from anonymous ballots", () => {
  const migrationPath = path.join(__dirname, "../migrations/2026-11-27-phase10-democratic-committee-elections.sql");
  const sql = fs.readFileSync(migrationPath, "utf8");
  const rollTable = sql.match(/CREATE TABLE committee_election_eligible_voters \(([\s\S]*?)\) ENGINE=/i)?.[1];
  assert.ok(rollTable, "frozen eligible voter roll should be present");
  assert.match(rollTable, /election_id BIGINT/i);
  assert.match(rollTable, /voter_user_id INT/i);
  assert.doesNotMatch(rollTable, /candidate_id|ballot_id/i);
  const servicePath = path.join(__dirname, "../services/committeeElectionService.js");
  const service = fs.readFileSync(servicePath, "utf8");
  assert.match(service, /INSERT INTO committee_election_eligible_voters/i);
  assert.match(service, /assertElectionVoter/);
  const ballotTable = sql.match(/CREATE TABLE committee_election_ballots \(([\s\S]*?)\) ENGINE=/i)?.[1];
  assert.ok(ballotTable);
  assert.doesNotMatch(ballotTable, /voter_user_id|participation_id|cast_at/i);
});

test("candidates who lose eligibility are marked disqualified", () => {
  const servicePath = path.join(__dirname, "../services/committeeElectionService.js");
  const service = fs.readFileSync(servicePath, "utf8");
  assert.match(service, /disqualifyIneligibleCandidates/);
  assert.match(service, /u\.email_verified_at IS NULL/);
});
