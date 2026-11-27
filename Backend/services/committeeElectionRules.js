"use strict";

const { majorityThreshold } = require("./constitutionRules");

const ELECTED_OFFICES = Object.freeze(["CHAIRPERSON", "SECRETARY", "TREASURER"]);
const COMMITTEE_TERM_MONTHS = 12;
const BALLOT_TYPE = "PRIVATE";
const MAJORITY_RULE = "ABSOLUTE_MAJORITY";
const NOMINATION_DAYS = 7;
const VOTING_DAYS = 7;
const RUNOFF_DAYS = 7;

function assertOfficeRole(value) {
  const role = String(value || "").trim().toUpperCase();
  if (!ELECTED_OFFICES.includes(role)) {
    const error = new Error("Choose Chairperson, Secretary or Treasurer. Administrator is not an elected committee office.");
    error.statusCode = 400;
    throw error;
  }
  return role;
}

/**
 * Decide an election round using the same absolute-majority threshold as the
 * Constitution. A first-round non-winner proceeds to a runoff of the top two;
 * candidates tied at the cutoff are all retained rather than arbitrarily
 * excluding a tied candidate. A runoff without an absolute majority has no
 * winner and requires a fresh election.
 */
function decideElectionRound({ eligibleVoters, candidates = [], votes = [], roundNumber = 1 }) {
  const requiredVotes = majorityThreshold(Number(eligibleVoters));
  const normalized = candidates.map((candidate) => {
    const candidateId = Number(candidate.id ?? candidate.candidateId ?? candidate.candidate_id);
    const countRow = votes.find((row) => Number(row.candidateId ?? row.candidate_id ?? row.id) === candidateId);
    return {
      candidateId,
      userId: Number(candidate.userId ?? candidate.candidateUserId ?? candidate.candidate_user_id),
      fullName: String(candidate.fullName ?? candidate.full_name ?? "Candidate"),
      votes: Number(countRow?.votes ?? countRow?.voteCount ?? 0),
    };
  }).filter((candidate) => Number.isSafeInteger(candidate.candidateId) && candidate.candidateId > 0);

  const totalVotes = normalized.reduce((sum, candidate) => sum + candidate.votes, 0);
  const winner = normalized.find((candidate) => candidate.votes >= requiredVotes);
  if (winner) {
    return { status: "ELECTED", requiredVotes, totalVotes, winner, finalists: [] };
  }

  if (Number(roundNumber) === 1 && normalized.length >= 2) {
    const sorted = [...normalized].sort((a, b) => b.votes - a.votes || a.candidateId - b.candidateId);
    const cutoff = sorted[1].votes;
    const finalists = sorted.filter((candidate, index) => index < 2 || candidate.votes === cutoff);
    return { status: "RUNOFF_OPEN", requiredVotes, totalVotes, winner: null, finalists };
  }

  return { status: "NO_WINNER", requiredVotes, totalVotes, winner: null, finalists: [] };
}

function isEligibleCandidateRole(role, officeRole) {
  const normalizedRole = String(role || "").trim().toUpperCase();
  return normalizedRole === "MEMBER" || normalizedRole === officeRole;
}

module.exports = {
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
};
