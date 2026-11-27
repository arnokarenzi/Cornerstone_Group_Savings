"use strict";

const { majorityThreshold } = require("./constitutionRules");

const ELECTED_OFFICES = Object.freeze(["CHAIRPERSON", "SECRETARY", "TREASURER"]);
const COMMITTEE_TERM_MONTHS = 12;
const BALLOT_TYPE = "PRIVATE";
const VOTE_RULE = "MOST_VOTES";
const LEGACY_VOTE_RULE = "ABSOLUTE_MAJORITY";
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

function normalizeCandidates(candidates = [], votes = []) {
  return candidates.map((candidate) => {
    const candidateId = Number(candidate.id ?? candidate.candidateId ?? candidate.candidate_id);
    const countRow = votes.find((row) => Number(row.candidateId ?? row.candidate_id ?? row.id) === candidateId);
    return {
      candidateId,
      userId: Number(candidate.userId ?? candidate.candidateUserId ?? candidate.candidate_user_id),
      fullName: String(candidate.fullName ?? candidate.full_name ?? "Candidate"),
      votes: Number(countRow?.votes ?? countRow?.voteCount ?? 0),
    };
  }).filter((candidate) => Number.isSafeInteger(candidate.candidateId) && candidate.candidateId > 0)
    .map((candidate) => ({ ...candidate, votes: Number.isSafeInteger(candidate.votes) && candidate.votes > 0 ? candidate.votes : 0 }));
}

/**
 * Resolve an election round. New elections use MOST_VOTES: only ballots cast
 * count; non-voters are abstentions and do not increase any candidate's total.
 * A unique highest vote-getter wins without a 50% threshold or turnout quorum.
 * A tie for the highest count triggers a tie-only runoff. A tied runoff or a
 * round with no ballots has no winner. Historical ABSOLUTE_MAJORITY elections
 * retain their previous rule for compatibility.
 */
function decideElectionRound({ eligibleVoters, candidates = [], votes = [], roundNumber = 1, rule = VOTE_RULE }) {
  const eligibleCount = Math.max(0, Number(eligibleVoters) || 0);
  const normalized = normalizeCandidates(candidates, votes);
  const totalVotes = normalized.reduce((sum, candidate) => sum + candidate.votes, 0);
  const abstentions = Math.max(0, eligibleCount - totalVotes);
  const normalizedRule = String(rule || VOTE_RULE).toUpperCase();

  if (normalizedRule === LEGACY_VOTE_RULE) {
    const requiredVotes = majorityThreshold(eligibleCount);
    const winner = normalized.find((candidate) => candidate.votes >= requiredVotes);
    if (winner) return { status: "ELECTED", rule: LEGACY_VOTE_RULE, requiredVotes, totalVotes, abstentions, highestVotes: winner.votes, winner, finalists: [] };
    if (Number(roundNumber) === 1 && normalized.length >= 2) {
      const sorted = [...normalized].sort((a, b) => b.votes - a.votes || a.candidateId - b.candidateId);
      const cutoff = sorted[1].votes;
      const finalists = sorted.filter((candidate, index) => index < 2 || candidate.votes === cutoff);
      return { status: "RUNOFF_OPEN", rule: LEGACY_VOTE_RULE, requiredVotes, totalVotes, abstentions, highestVotes: sorted[0]?.votes || 0, winner: null, finalists };
    }
    return { status: "NO_WINNER", rule: LEGACY_VOTE_RULE, requiredVotes, totalVotes, abstentions, highestVotes: Math.max(0, ...normalized.map((candidate) => candidate.votes)), winner: null, finalists: [], reason: "NO_ABSOLUTE_MAJORITY" };
  }

  if (normalizedRule !== VOTE_RULE) throw new Error("Unsupported committee election voting rule.");
  if (!normalized.length || totalVotes === 0) {
    return { status: "NO_WINNER", rule: VOTE_RULE, requiredVotes: null, totalVotes, abstentions, highestVotes: 0, winner: null, finalists: [], reason: "NO_BALLOTS_CAST" };
  }

  const highestVotes = Math.max(...normalized.map((candidate) => candidate.votes));
  const leaders = normalized.filter((candidate) => candidate.votes === highestVotes);
  if (leaders.length === 1) {
    return { status: "ELECTED", rule: VOTE_RULE, requiredVotes: null, totalVotes, abstentions, highestVotes, winner: leaders[0], finalists: [] };
  }

  if (Number(roundNumber) === 1) {
    return { status: "RUNOFF_OPEN", rule: VOTE_RULE, requiredVotes: null, totalVotes, abstentions, highestVotes, winner: null, finalists: leaders };
  }

  return { status: "NO_WINNER", rule: VOTE_RULE, requiredVotes: null, totalVotes, abstentions, highestVotes, winner: null, finalists: [], reason: "TIED_TOP_VOTES" };
}

function isEligibleCandidateRole(role, officeRole) {
  const normalizedRole = String(role || "").trim().toUpperCase();
  return normalizedRole === "MEMBER" || normalizedRole === officeRole;
}

module.exports = {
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
};
