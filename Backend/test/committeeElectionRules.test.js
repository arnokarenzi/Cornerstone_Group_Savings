"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  ELECTED_OFFICES,
  COMMITTEE_TERM_MONTHS,
  BALLOT_TYPE,
  MAJORITY_RULE,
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
  assert.equal(MAJORITY_RULE, "ABSOLUTE_MAJORITY");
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

test("committee election threshold matches the Constitution absolute-majority helper", () => {
  assert.equal(majorityThreshold(5), 3);
  assert.equal(majorityThreshold(10), 6);
  assert.equal(decideElectionRound({
    eligibleVoters: 10,
    candidates: [{ id: 1, userId: 101 }, { id: 2, userId: 102 }],
    votes: [{ candidateId: 1, votes: 6 }, { candidateId: 2, votes: 4 }],
    roundNumber: 1,
  }).winner.userId, 101);
});

test("a candidate without an absolute majority proceeds to a first-round runoff", () => {
  const result = decideElectionRound({
    eligibleVoters: 10,
    candidates: [{ id: 1, userId: 101 }, { id: 2, userId: 102 }, { id: 3, userId: 103 }],
    votes: [{ candidateId: 1, votes: 4 }, { candidateId: 2, votes: 3 }, { candidateId: 3, votes: 3 }],
    roundNumber: 1,
  });
  assert.equal(result.status, "RUNOFF_OPEN");
  assert.equal(result.requiredVotes, 6);
  assert.deepEqual(result.finalists.map((candidate) => candidate.candidateId), [1, 2, 3]);
});

test("all candidates tied at the runoff cutoff are retained", () => {
  const result = decideElectionRound({
    eligibleVoters: 10,
    candidates: [{ id: 1, userId: 101 }, { id: 2, userId: 102 }, { id: 3, userId: 103 }, { id: 4, userId: 104 }],
    votes: [{ candidateId: 1, votes: 5 }, { candidateId: 2, votes: 2 }, { candidateId: 3, votes: 2 }, { candidateId: 4, votes: 1 }],
    roundNumber: 1,
  });
  assert.equal(result.status, "RUNOFF_OPEN");
  assert.deepEqual(result.finalists.map((candidate) => candidate.candidateId), [1, 2, 3]);
});

test("a runoff also requires an absolute majority and can finish with no winner", () => {
  const result = decideElectionRound({
    eligibleVoters: 10,
    candidates: [{ id: 1, userId: 101 }, { id: 2, userId: 102 }],
    votes: [{ candidateId: 1, votes: 5 }, { candidateId: 2, votes: 5 }],
    roundNumber: 2,
  });
  assert.equal(result.status, "NO_WINNER");
  assert.equal(result.requiredVotes, 6);
  assert.equal(result.winner, null);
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


test("candidates who lose eligibility are marked disqualified in the migration", () => {
  const migrationPath = path.join(__dirname, "../migrations/2026-11-27-phase10-democratic-committee-elections.sql");
  const sql = fs.readFileSync(migrationPath, "utf8");
  assert.match(sql, /'DISQUALIFIED'/i);
  const servicePath = path.join(__dirname, "../services/committeeElectionService.js");
  const service = fs.readFileSync(servicePath, "utf8");
  assert.match(service, /disqualifyIneligibleCandidates/);
  assert.match(service, /u\.email_verified_at IS NULL/);
});
