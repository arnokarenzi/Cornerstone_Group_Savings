import { useCallback, useEffect, useMemo, useState } from "react";
import API from "../services/api";

const OFFICES = [
  ["CHAIRPERSON", "Chairperson"],
  ["SECRETARY", "Secretary"],
  ["TREASURER", "Treasurer"],
];
const LEADERSHIP_ROLES = new Set(["ADMIN", "CHAIRPERSON", "SECRETARY", "TREASURER"]);
const label = (value) => ({
  CHAIRPERSON: "Chairperson",
  SECRETARY: "Secretary",
  TREASURER: "Treasurer",
  MEMBER: "Member",
  ADMIN: "Administrator",
}[String(value || "").toUpperCase()] || value || "—");
const dateTime = (value) => value ? new Date(value).toLocaleString() : "Not scheduled";
const isActiveElection = (status) => ["NOMINATIONS_OPEN", "VOTING_OPEN", "RUNOFF_OPEN", "HANDOVER_PENDING"].includes(String(status || ""));

function StatusPill({ status }) {
  const tone = {
    NOMINATIONS_OPEN: "bg-sky-100 text-sky-800",
    VOTING_OPEN: "bg-emerald-100 text-emerald-800",
    RUNOFF_OPEN: "bg-amber-100 text-amber-800",
    HANDOVER_PENDING: "bg-orange-100 text-orange-800",
    ELECTED: "bg-emerald-100 text-emerald-800",
    NO_WINNER: "bg-rose-100 text-rose-800",
    COMPLETED: "bg-slate-100 text-slate-700",
    CANCELLED: "bg-slate-100 text-slate-700",
  }[String(status || "")] || "bg-slate-100 text-slate-700";
  return <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-bold ${tone}`}>{String(status || "UNKNOWN").replaceAll("_", " ")}</span>;
}

export default function CommitteeElections({ user }) {
  const [snapshot, setSnapshot] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState({ type: "", text: "" });
  const [officeRole, setOfficeRole] = useState("CHAIRPERSON");
  const [candidateUserId, setCandidateUserId] = useState(String(user?.id || ""));
  const [selectedVotes, setSelectedVotes] = useState({});
  const isLeader = LEADERSHIP_ROLES.has(String(user?.role || "").toUpperCase());
  const election = snapshot?.election || null;
  const active = isActiveElection(election?.status);
  const votingRule = String(election?.majorityRule || snapshot?.policy?.majorityRule || "MOST_VOTES").toUpperCase();
  const usesPlurality = votingRule === "MOST_VOTES";

  const load = useCallback(async () => {
    try {
      const response = await API.get("/committee-elections");
      setSnapshot(response.data || null);
      setMessage((current) => current.type === "error" ? current : { type: "", text: "" });
    } catch (error) {
      setMessage({ type: "error", text: error.response?.data?.message || "Committee elections could not be loaded." });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Start the request in the effect, then update React state only from the
    // asynchronous promise callbacks. This avoids calling a state-updating
    // function directly from the effect body.
    let isCurrent = true;

    API.get("/committee-elections")
      .then((response) => {
        if (!isCurrent) return;
        setSnapshot(response.data || null);
        setMessage((current) => current.type === "error" ? current : { type: "", text: "" });
      })
      .catch((error) => {
        if (!isCurrent) return;
        setMessage({
          type: "error",
          text: error.response?.data?.message || "Committee elections could not be loaded.",
        });
      })
      .finally(() => {
        if (isCurrent) setLoading(false);
      });

    return () => {
      isCurrent = false;
    };
  }, []);

  const refresh = () => {
    setLoading(true);
    void load();
  };

  const eligibleForOffice = useMemo(() => {
    const members = snapshot?.eligibleMembers || [];
    return members.filter((member) => member.role === "MEMBER" || member.role === officeRole);
  }, [snapshot?.eligibleMembers, officeRole]);

  const runAction = async (action, successMessage) => {
    setBusy(true);
    setMessage({ type: "", text: "" });
    try {
      await action();
      setMessage({ type: "success", text: successMessage });
      await load();
    } catch (error) {
      setMessage({ type: "error", text: error.response?.data?.message || error.message || "The election action could not be completed." });
    } finally {
      setBusy(false);
    }
  };

  const startElection = () => {
    if (!window.confirm("Start a CORNESTONE committee election? Nominations will remain open for seven days. Members will privately elect the Chairperson, Secretary and Treasurer. Voting is voluntary; the candidate with the most valid votes cast wins, and non-voters are abstentions. A tie for the highest votes leads to a runoff. Each elected officer serves a 12-month term.")) return;
    void runAction(
      () => API.post("/committee-elections", {}),
      "Committee election created. Nominations are now open for seven days.",
    );
  };

  const submitNomination = (event) => {
    event.preventDefault();
    if (!election?.id || !candidateUserId) return;
    void runAction(
      () => API.post(`/committee-elections/${election.id}/nominations`, {
        officeRole,
        candidateUserId: Number(candidateUserId),
      }),
      Number(candidateUserId) === Number(user?.id)
        ? "Your self-nomination has been recorded."
        : "Nomination submitted. The candidate must accept it before nominations close.",
    );
  };

  const respondToNomination = (nominationId, decision) => {
    if (!election?.id) return;
    void runAction(
      () => API.post(`/committee-elections/${election.id}/nominations/${nominationId}/respond`, { decision }),
      decision === "ACCEPT" ? "You accepted the committee nomination." : decision === "DECLINE" ? "You declined the committee nomination." : "You withdrew your nomination.",
    );
  };

  const castVote = (race) => {
    const candidateId = selectedVotes[race.id];
    if (!candidateId || !election?.id) {
      setMessage({ type: "error", text: "Select a candidate before submitting your private ballot." });
      return;
    }
    if (!window.confirm(`Submit your private ballot for ${label(race.officeRole)}? You cannot change your vote after submission.`)) return;
    void runAction(
      () => API.post(`/committee-elections/${election.id}/races/${race.id}/vote`, { candidateId: Number(candidateId), roundNumber: Number(race.roundNumber) }),
      "Your private ballot has been recorded. Your selection is not visible to other members.",
    );
  };

  if (loading && !snapshot) {
    return <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-500">Loading committee elections…</div>;
  }

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold text-slate-900">Committee Elections &amp; Governance</h2>
            <p className="mt-1 max-w-3xl text-sm text-slate-600">
              {usesPlurality
                ? "Members privately elect the Chairperson, Secretary and Treasurer. Voting is voluntary: the candidate with the most valid votes cast wins, even without 50%. Members who do not vote are abstentions. A tie for the highest votes leads to a runoff. Elected officers serve 12-month terms."
                : "This election uses the absolute-majority rule that was in force when it began. Its original voter eligibility and voting threshold remain unchanged. Elected officers serve 12-month terms."}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={refresh} disabled={loading || busy} className="rounded-lg border border-slate-300 px-3 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
              {loading ? "Refreshing…" : "Refresh"}
            </button>
            {isLeader && !active && (
              <button type="button" onClick={startElection} disabled={busy} className="rounded-lg bg-emerald-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-900 disabled:opacity-50">
                {busy ? "Starting…" : "Start committee election"}
              </button>
            )}
          </div>
        </div>
        {message.text && <div role={message.type === "error" ? "alert" : "status"} className={`mt-4 rounded-xl p-3 text-sm ${message.type === "error" ? "bg-rose-50 text-rose-800" : "bg-emerald-50 text-emerald-800"}`}>{message.text}</div>}
        <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Elected offices</p><p className="mt-1 text-sm font-bold text-slate-900">3 positions</p></div>
          <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Committee term</p><p className="mt-1 text-sm font-bold text-slate-900">12 months</p></div>
          <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Ballot</p><p className="mt-1 text-sm font-bold text-slate-900">Private</p></div>
          <div className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-500">Voting rule</p><p className="mt-1 text-sm font-bold text-slate-900">{usesPlurality ? "Most votes cast" : "Absolute majority (legacy election)"}</p></div>
        </div>
      </section>

      {snapshot?.currentCommittee?.length > 0 && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h3 className="font-bold text-slate-900">Current elected committee</h3>
          <div className="mt-3 grid gap-3 md:grid-cols-3">
            {OFFICES.map(([role, title]) => {
              const holder = snapshot.currentCommittee.find((member) => member.role === role);
              return <div key={role} className="rounded-xl border border-slate-200 p-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</p>
                <p className="mt-1 font-semibold text-slate-900">{holder?.fullName || "Position vacant"}</p>
                {holder?.termEndAt && <p className="mt-1 text-xs text-slate-500">Term ends {dateTime(holder.termEndAt)}</p>}
                {holder?.termStatus === "EXPIRED_PENDING_HANDOVER" && <p className="mt-1 text-xs text-amber-700">Term ended; outstanding payment confirmations must be completed before handover.</p>}
              </div>;
            })}
          </div>
        </section>
      )}

      {!election && (
        <section className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-600 shadow-sm">
          <h3 className="font-bold text-slate-900">No committee election has been created yet.</h3>
          <p className="mt-1">{isLeader ? "An administrator or current committee officer can start the first election after the current Constitution & Rules has been approved by member vote." : "The election organizer will announce the nomination period here when an election is opened."}</p>
        </section>
      )}

      {election && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Election #{election.id}</p>
              <h3 className="mt-1 text-lg font-bold text-slate-900">Committee election</h3>
              <p className="mt-1 text-xs text-slate-500">Created {dateTime(election.createdAt)} · 12-month term · private ballots</p>
            </div>
            <StatusPill status={election.status}/>
          </div>

          {election.status === "NOMINATIONS_OPEN" && (
            <div className="rounded-xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-900">
              Nominations are open until <strong>{dateTime(election.nominationClosesAt)}</strong>. Members may nominate an eligible member for one office. A person nominated by someone else must accept before the nomination period closes.
            </div>
          )}
          {election.status === "VOTING_OPEN" && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
              Voting is open. Each eligible member may cast one private ballot for each office. {usesPlurality ? "Participation is voluntary: only valid ballots cast count, non-voters abstain, and the candidate with the most votes wins. There is no turnout or 50% threshold." : "This earlier election uses its original absolute-majority rule."} Results remain hidden until the voting period closes.
            </div>
          )}
          {election.status === "RUNOFF_OPEN" && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              {usesPlurality
                ? "One or more offices had a tie for the highest number of valid votes in the first round. A private runoff is open only among the tied leading candidates. Voting remains voluntary; non-voters abstain."
                : "One or more offices require a runoff under the absolute-majority rule that was in force when this earlier election began. Only the finalist candidates shown for each runoff may receive votes."}
            </div>
          )}
          {election.status === "HANDOVER_PENDING" && (
            <div className="rounded-xl border border-orange-200 bg-orange-50 p-4 text-sm text-orange-900">
              The votes have identified one or more winners, but the role transfer is waiting for outstanding payment confirmations assigned to an outgoing officer to be completed. The system will apply the elected roles after the handover is clear.
            </div>
          )}
          {election.status === "COMPLETED" && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
              This election is complete. Any office without a successful result remains vacant until a new election is held.
            </div>
          )}

          {snapshot.myPendingNominations?.length > 0 && (
            <section className="rounded-2xl border border-amber-200 bg-white p-5 shadow-sm">
              <h3 className="font-bold text-slate-900">Nominations awaiting your response</h3>
              <div className="mt-3 space-y-3">
                {snapshot.myPendingNominations.map((nomination) => (
                  <div key={nomination.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-amber-50 p-3">
                    <p className="text-sm text-slate-800">{nomination.nominatedByName} nominated you for <strong>{label(nomination.officeRole)}</strong>.</p>
                    <div className="flex gap-2">
                      <button type="button" disabled={busy} onClick={() => respondToNomination(nomination.id, "ACCEPT")} className="rounded-lg bg-emerald-800 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">Accept</button>
                      <button type="button" disabled={busy} onClick={() => respondToNomination(nomination.id, "DECLINE")} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 disabled:opacity-50">Decline</button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {election.status === "NOMINATIONS_OPEN" && (
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <h3 className="font-bold text-slate-900">Submit a nomination</h3>
              <form onSubmit={submitNomination} className="mt-3 grid gap-3 md:grid-cols-[1fr_1.5fr_auto]">
                <label className="text-sm font-medium text-slate-700">Office
                  <select value={officeRole} onChange={(event) => { setOfficeRole(event.target.value); setCandidateUserId(String(user?.id || "")); }} disabled={busy} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2">
                    {OFFICES.map(([role, title]) => <option key={role} value={role}>{title}</option>)}
                  </select>
                </label>
                <label className="text-sm font-medium text-slate-700">Candidate
                  <select value={candidateUserId} onChange={(event) => setCandidateUserId(event.target.value)} disabled={busy} required className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2">
                    <option value="">Select an eligible member</option>
                    {eligibleForOffice.map((member) => <option key={member.id} value={member.id}>{member.fullName}{Number(member.id) === Number(user?.id) ? " (you)" : ""}</option>)}
                  </select>
                </label>
                <div className="flex items-end"><button type="submit" disabled={busy || !candidateUserId} className="w-full rounded-lg bg-sky-800 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">Submit nomination</button></div>
              </form>
              <p className="mt-2 text-xs text-slate-500">Self-nominations are accepted immediately. If you nominate another person, they must accept before the nomination period closes. Each candidate may stand for only one elected office in this election.</p>
            </section>
          )}

          <div className="grid gap-4 lg:grid-cols-3">
            {(snapshot.races || []).map((race) => {
              const visibleCandidates = race.status === "RUNOFF_OPEN"
                ? race.candidates.filter((candidate) => candidate.isRunoffFinalist && candidate.status === "ACCEPTED")
                : race.candidates.filter((candidate) => candidate.status === "ACCEPTED");
              const hasBallot = ["VOTING_OPEN", "RUNOFF_OPEN"].includes(race.status);
              const roundResults = race.results || [];
              return (
                <article key={race.id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                  <div className="flex items-start justify-between gap-2">
                    <div><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Elected office</p><h4 className="mt-1 text-lg font-bold text-slate-900">{label(race.officeRole)}</h4></div>
                    <StatusPill status={race.status}/>
                  </div>
                  {race.status === "NOMINATIONS_OPEN" && (
                    <div className="mt-4 space-y-2">
                      <p className="text-xs font-semibold text-slate-600">Candidates</p>
                      {race.candidates.length === 0 && <p className="text-sm text-slate-500">No nominations yet.</p>}
                      {race.candidates.map((candidate) => <div key={candidate.id} className="rounded-lg bg-slate-50 px-3 py-2 text-sm"><span className="font-medium text-slate-900">{candidate.fullName}</span><span className="ml-2 text-xs text-slate-500">{candidate.status === "ACCEPTED" ? "Accepted" : candidate.status === "PENDING_ACCEPTANCE" ? "Awaiting acceptance" : candidate.status === "DISQUALIFIED" ? "No longer eligible" : candidate.status === "DISQUALIFIED" ? "No longer eligible" : candidate.status}</span></div>)}
                    </div>
                  )}
                  {hasBallot && (
                    <div className="mt-4 space-y-3">
                      <p className="text-xs text-slate-600">
                        Round {race.roundNumber} · {race.eligibleVoterCount} eligible voters · {race.votingRule === "ABSOLUTE_MAJORITY"
                          ? `${race.votesRequired} votes required under this election's original absolute-majority rule.`
                          : "Voting is voluntary. Only valid ballots cast count; non-voters are abstentions. The candidate with the most votes wins. There is no minimum turnout or 50% threshold."}
                      </p>
                      {race.userHasVoted ? (
                        <div className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">Your private ballot has been recorded for this round. Your selection is not visible to other members.</div>
                      ) : (
                        <>
                          <div className="space-y-2">
                            {visibleCandidates.map((candidate) => (
                              <label key={candidate.id} className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 p-2.5 text-sm hover:bg-slate-50">
                                <input type="radio" name={`race-${race.id}`} value={candidate.id} checked={String(selectedVotes[race.id] || "") === String(candidate.id)} onChange={() => setSelectedVotes((current) => ({ ...current, [race.id]: String(candidate.id) }))}/>
                                <span className="font-medium text-slate-900">{candidate.fullName}</span>
                              </label>
                            ))}
                          </div>
                          <button type="button" onClick={() => castVote(race)} disabled={busy || visibleCandidates.length === 0 || !selectedVotes[race.id]} className="w-full rounded-lg bg-emerald-800 px-3 py-2.5 text-sm font-semibold text-white disabled:opacity-50">Submit private ballot</button>
                        </>
                      )}
                      <p className="text-xs text-slate-500">Voting closes {dateTime(race.votingClosesAt)}.</p>
                    </div>
                  )}
                  {race.resultsPublished && (
                    <div className="mt-4 space-y-3">
                      <div className="rounded-lg bg-slate-50 p-3">
                        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Result</p>
                        {race.status === "ELECTED" && <p className="mt-1 font-bold text-emerald-800">{race.candidates.find((candidate) => candidate.userId === race.winnerUserId)?.fullName || "Elected candidate"}</p>}
                        {race.status === "HANDOVER_PENDING" && <p className="mt-1 font-semibold text-orange-800">Winner confirmed; role transfer awaiting outgoing payment handover.</p>}
                        {race.status === "NO_WINNER" && <p className="mt-1 font-semibold text-rose-800">{race.votingRule === "ABSOLUTE_MAJORITY" ? "No candidate achieved the required absolute majority under this earlier election's rule." : "No appointment was made because no valid ballots were cast or the runoff remained tied for the highest votes."} Any existing office holder remains in place until a successful election or an approved interim arrangement; a new election is needed to fill an unoccupied office.</p>}
                      </div>
                      {[1, 2].map((round) => {
                        const rows = roundResults.filter((result) => result.roundNumber === round);
                        const turnout = (race.roundTurnout || []).find((entry) => entry.roundNumber === round);
                        if (!rows.length && !turnout) return null;
                        return (
                          <div key={round}>
                            <p className="mb-1 text-xs font-semibold text-slate-600">Round {round} aggregate results</p>
                            {rows.map((result) => <div key={`${round}-${result.candidateId}`} className="flex justify-between gap-2 py-1 text-sm"><span>{result.fullName}</span><strong>{result.votes} {result.votes === 1 ? "vote" : "votes"}</strong></div>)}
                            {turnout && <p className="mt-2 rounded-lg bg-slate-50 p-2 text-xs text-slate-600">{turnout.votesCast} valid votes cast · {turnout.abstentions} abstentions · {turnout.eligibleVoters} eligible members. Non-voters were not counted for or against any candidate.</p>}
                          </div>
                        );
                      })}
                      <p className="text-xs text-slate-500">Only aggregate counts are published. Individual ballot choices are never linked to voter identities.</p>
                    </div>
                  )}
                  {race.status === "HANDOVER_PENDING" && !race.resultsPublished && <p className="mt-3 text-sm text-orange-800">Role transfer is awaiting completion of outstanding payment confirmations.</p>}
                  {race.status === "NO_WINNER" && !race.resultsPublished && <p className="mt-3 text-sm text-rose-700">No appointment was made. A new election is required to fill this office.</p>}
                  {race.status === "ELECTED" && <p className="mt-3 text-sm text-emerald-800">The elected officer receives committee access after signing in again.</p>}
                </article>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
