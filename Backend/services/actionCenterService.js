"use strict";

const db = require("../config/db");
const { parseSettings } = require("./constitutionRules");
const { getVirtualPaymentWindowStatus, DEFAULT_TIME_ZONE } = require("./virtualPaymentWindow");
const { getTodayIsoInTimeZone, addCalendarDays, PAYMENT_POLICY_TIME_ZONE } = require("./loanDefaultPolicy");
const { buildActionItem, sortActionItems, summarizeActionItems } = require("./actionCenterRules");

const LEADERSHIP_ROLES = new Set(["ADMIN", "CHAIRPERSON", "SECRETARY", "TREASURER"]);
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_ITEMS_PER_SOURCE = 8;

function positiveId(value, label) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) throw new Error(`${label} must be a positive integer.`);
  return number;
}

function dateOnly(value) {
  if (!value) return null;
  if (value instanceof Date) return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
  const text = String(value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

function daysBetween(fromDate, toDate) {
  return Math.round((new Date(`${toDate}T00:00:00.000Z`).getTime() - new Date(`${fromDate}T00:00:00.000Z`).getTime()) / DAY_MS);
}

function money(value) {
  return Number(value || 0).toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function add(items, item) {
  items.push(buildActionItem(item));
}

async function getElectionActionData(groupId, userId) {
  // Read-only queries only. The Committee Elections dashboard has a separate
  // command path that advances expired stages; this notification GET must never
  // mutate election state or take election-wide locks while members are polling.
  const [eventRows] = await db.query(
    `SELECT id, status, nomination_closes_at
       FROM committee_elections WHERE group_id = ? ORDER BY id DESC LIMIT 1`,
    [groupId],
  );
  const electionRow = eventRows[0] || null;
  let election = null;
  let races = [];
  let myPendingNominations = [];

  if (electionRow) {
    election = {
      id: Number(electionRow.id),
      status: electionRow.status,
      nominationClosesAt: electionRow.nomination_closes_at,
    };

    const [raceRows] = await db.query(
      `SELECT id, office_role, status, round_number, voting_closes_at
         FROM committee_election_races
        WHERE election_id = ? AND group_id = ?
        ORDER BY FIELD(office_role, 'CHAIRPERSON', 'SECRETARY', 'TREASURER')`,
      [electionRow.id, groupId],
    );
    const [participationRows] = await db.query(
      `SELECT race_id, round_number
         FROM committee_election_voter_participation
        WHERE election_id = ? AND group_id = ? AND voter_user_id = ?`,
      [electionRow.id, groupId, userId],
    );
    const participation = new Set(
      participationRows.map((row) => `${Number(row.race_id)}:${Number(row.round_number)}`),
    );
    races = raceRows.map((race) => ({
      id: Number(race.id),
      officeRole: race.office_role,
      status: race.status,
      roundNumber: Number(race.round_number),
      votingClosesAt: race.voting_closes_at,
      userHasVoted: participation.has(`${Number(race.id)}:${Number(race.round_number)}`),
    }));

    const [pendingRows] = await db.query(
      `SELECT c.id, r.office_role, c.nominated_at, u.full_name AS nominated_by_name
         FROM committee_election_candidates c
         JOIN committee_election_races r ON r.id = c.race_id
         JOIN users u ON u.id = c.nominated_by_user_id
        WHERE c.election_id = ? AND c.group_id = ?
          AND c.candidate_user_id = ? AND c.status = 'PENDING_ACCEPTANCE'
        ORDER BY c.nominated_at`,
      [electionRow.id, groupId, userId],
    );
    myPendingNominations = pendingRows.map((row) => ({
      id: Number(row.id),
      officeRole: row.office_role,
      nominatedAt: row.nominated_at,
      nominatedByName: row.nominated_by_name,
    }));
  }

  const [officeRows] = await db.query(
    `SELECT u.id, u.full_name, u.role, t.term_start_at, t.term_end_at,
            t.status AS term_status
       FROM users u
       LEFT JOIN committee_office_terms t
         ON t.user_id = u.id AND t.group_id = u.group_id AND t.office_role = u.role
        AND t.status IN ('ACTIVE','EXPIRED_PENDING_HANDOVER')
      WHERE u.group_id = ? AND u.role IN ('CHAIRPERSON','SECRETARY','TREASURER')
        AND COALESCE(u.is_active, 1) = 1
        AND COALESCE(u.approval_status, 'APPROVED') = 'APPROVED'
      ORDER BY FIELD(u.role,'CHAIRPERSON','SECRETARY','TREASURER')`,
    [groupId],
  );
  const currentCommittee = officeRows.map((row) => ({
    id: Number(row.id),
    fullName: row.full_name,
    role: row.role,
    termStartAt: row.term_start_at,
    termEndAt: row.term_end_at,
    termStatus: row.term_status,
  }));

  return { election, races, myPendingNominations, currentCommittee };
}

async function getActionCenter({ groupId, userId, role }) {
  const gid = positiveId(groupId, "Company ID");
  const uid = positiveId(userId, "User ID");
  const normalizedRole = String(role || "MEMBER").toUpperCase();
  const isLeader = LEADERSHIP_ROLES.has(normalizedRole);
  const items = [];
  const today = getTodayIsoInTimeZone(new Date(), PAYMENT_POLICY_TIME_ZONE);
  const todayPlusSeven = addCalendarDays(today, 7);

  const [groupRows] = await db.query("SELECT settings FROM `groups` WHERE id = ? LIMIT 1", [gid]);
  if (!groupRows.length) throw new Error("Company not found.");
  const settings = parseSettings(groupRows[0].settings);

  const [cycleRows] = await db.query(
    `SELECT id, cycle_number, start_date, end_date, status
       FROM cycles WHERE group_id = ? AND status IN ('ACTIVE','CLOSING')
      ORDER BY CASE status WHEN 'ACTIVE' THEN 0 ELSE 1 END, cycle_number DESC LIMIT 1`,
    [gid],
  );
  const activeCycle = cycleRows[0] || null;
  const cycleId = activeCycle ? Number(activeCycle.id) : null;

  // Constitution tasks are derived from the currently pending proposal and the
  // caller's own vote record. Individual votes are never exposed in this feed.
  const [currentConstitutionRows] = await db.query(
    `SELECT id, version_number, approval_method
       FROM group_constitutions WHERE group_id = ? AND status = 'CURRENT'
      ORDER BY version_number DESC LIMIT 1`, [gid],
  );
  const currentConstitution = currentConstitutionRows[0] || null;
  const [pendingConstitutionRows] = await db.query(
    `SELECT id, version_number, proposal_reason, submitted_at
       FROM group_constitutions WHERE group_id = ? AND status = 'PENDING'
      ORDER BY version_number DESC LIMIT 1`, [gid],
  );
  const pendingConstitution = pendingConstitutionRows[0] || null;
  if (pendingConstitution) {
    const [voteRows] = await db.query(
      "SELECT id FROM constitution_votes WHERE constitution_id = ? AND voter_user_id = ? LIMIT 1",
      [pendingConstitution.id, uid],
    );
    if (!voteRows.length) {
      add(items, {
        id: `constitution-vote-${pendingConstitution.id}`,
        state: "ACTION", priority: "HIGH", category: "GOVERNANCE",
        title: `Vote on Constitution v${pendingConstitution.version_number}`,
        message: "A constitutional proposal is awaiting member approval. Review the proposed rules and cast your vote.",
        ctaLabel: "Review and vote", targetTab: "constitution", createdAt: pendingConstitution.submitted_at,
        reference: pendingConstitution.id,
      });
    } else {
      add(items, {
        id: `constitution-wait-${pendingConstitution.id}`,
        state: "WAITING", priority: "LOW", category: "GOVERNANCE",
        title: `Your vote on Constitution v${pendingConstitution.version_number} is recorded`,
        message: "The proposal remains open while the eligible members complete their votes.",
        ctaLabel: "View proposal", targetTab: "constitution", createdAt: pendingConstitution.submitted_at,
        reference: pendingConstitution.id,
      });
    }
  } else if (currentConstitution?.approval_method === "LEGACY_IMPORTED") {
    add(items, {
      id: `constitution-ratification-${currentConstitution.id}`,
      state: isLeader ? "ACTION" : "UPDATE",
      priority: isLeader ? "HIGH" : "LOW", category: "GOVERNANCE",
      title: "Constitution ratification is outstanding",
      message: isLeader
        ? "The imported rules are not yet member-ratified. Submit the current rules for a member vote before relying on them as formally approved rules."
        : "The company is using imported interim rules. Leadership must submit them for a member vote.",
      ctaLabel: isLeader ? "Submit for member vote" : "View Constitution",
      targetTab: "constitution", reference: currentConstitution.id,
    });
  }

  // Election service advances due stages transactionally and returns only the
  // signed-in member's participation state, never the identity behind a ballot.
  try {
    const electionData = await getElectionActionData(gid, uid);
    const election = electionData.election;
    for (const nomination of electionData.myPendingNominations || []) {
      add(items, {
        id: `election-nomination-${nomination.id}`,
        state: "ACTION", priority: "HIGH", category: "ELECTION",
        title: `Respond to your ${nomination.officeRole.toLowerCase()} nomination`,
        message: `${nomination.nominatedByName} nominated you. Accept or decline before nominations close.`,
        ctaLabel: "Respond to nomination", targetTab: "elections", createdAt: nomination.nominatedAt,
        reference: nomination.id,
      });
    }
    if (election) {
      for (const race of electionData.races || []) {
        if (["VOTING_OPEN", "RUNOFF_OPEN"].includes(race.status) && !race.userHasVoted) {
          add(items, {
            id: `election-vote-${race.id}-${race.roundNumber}`,
            state: "ACTION", priority: "CRITICAL", category: "ELECTION",
            title: `${race.status === "RUNOFF_OPEN" ? "Runoff vote" : "Vote"}: ${race.officeRole.toLowerCase()}`,
            message: `Cast your private ballot for ${race.officeRole.toLowerCase()}. Voting closes ${dateOnly(race.votingClosesAt) || "at the published deadline"}.`,
            ctaLabel: "Cast private ballot", targetTab: "elections", dueAt: race.votingClosesAt,
            reference: race.id,
          });
        } else if (race.status === "NOMINATIONS_OPEN") {
          add(items, {
            id: `election-nominations-${race.id}`,
            state: "UPCOMING", priority: "NORMAL", category: "ELECTION",
            title: `Nominations open: ${race.officeRole.toLowerCase()}`,
            message: "Review eligible members and nominate someone, or nominate yourself, if you are willing to serve.",
            ctaLabel: "View nominations", targetTab: "elections", dueAt: election.nominationClosesAt,
            reference: race.id,
          });
        }
      }
    }
    const completedOrNoElection = !election || ["COMPLETED", "CANCELLED"].includes(election.status);
    const committee = electionData.currentCommittee || [];
    const currentOffices = new Set(committee.map((office) => String(office.role || "").toUpperCase()));
    const missingOffice = ["CHAIRPERSON", "SECRETARY", "TREASURER"].some((office) => !currentOffices.has(office));
    const termNeedsRenewal = committee.some((office) => {
      if (office.termStatus === "LEGACY_TERM_NOT_RECORDED" || !office.termEndAt) return true;
      const endDate = dateOnly(office.termEndAt);
      return endDate ? endDate <= addCalendarDays(today, 30) : true;
    });
    if (completedOrNoElection && (missingOffice || termNeedsRenewal) && isLeader && currentConstitution?.approval_method === "MEMBER_VOTE") {
      add(items, {
        id: "election-start-next",
        state: "ACTION", priority: "NORMAL", category: "ELECTION",
        title: "Start a committee election",
        message: "There is no active election and one or more elected offices need an election or renewal. An authorized officer can open nominations for Chairperson, Secretary and Treasurer.",
        ctaLabel: "Start election", targetTab: "elections",
      });
    }
  } catch (error) {
    console.error("[action-center-election-load-failed]", String(error.code || error.message || "UNKNOWN"));
    add(items, {
      id: "election-status-unavailable", state: "UPDATE", priority: "LOW", category: "ELECTION",
      title: "Election status could not be refreshed",
      message: "Open Committee Elections to refresh the current election status.",
      ctaLabel: "Open elections", targetTab: "elections",
    });
  }

  // Membership approval is not tied to a financial cycle. Leadership must
  // still see verified applicants when no cycle is currently active.
  if (isLeader) {
    const [pendingMembers] = await db.query(
      `SELECT id, full_name, created_at FROM users
        WHERE group_id = ? AND COALESCE(is_active, 1) = 1
          AND approval_status = 'PENDING' AND email_verified_at IS NOT NULL
        ORDER BY created_at ASC LIMIT ?`, [gid, MAX_ITEMS_PER_SOURCE],
    );
    for (const applicant of pendingMembers) {
      add(items, {
        id: `member-review-${applicant.id}`, state: "ACTION", priority: "HIGH", category: "MEMBERSHIP",
        title: `Review membership application: ${applicant.full_name}`,
        message: "This applicant has verified their email and is waiting for an authorized committee decision.",
        ctaLabel: "Review application", targetTab: "management", targetLeadershipTool: "operations",
        createdAt: applicant.created_at, reference: applicant.id,
      });
    }
  }

  if (activeCycle) {
    // Contribution windows follow constitutional/group settings, not a hard-coded
    // interval. The same helper used by the payment workflow computes the dates.
    try {
      const windowStatus = getVirtualPaymentWindowStatus({
        cycleStartDate: activeCycle.start_date,
        intervalDays: Number(settings.meetingIntervalDays ?? 14),
        windowDays: Number(settings.virtualMeetingWindowDays ?? 3),
        timeZone: String(settings.paymentWindowTimeZone || DEFAULT_TIME_ZONE),
      });
      if (windowStatus.isOpen) {
        add(items, {
          id: `payment-window-${windowStatus.windowNumber}`,
          state: "ACTION", priority: "HIGH", category: "CONTRIBUTION",
          title: "Savings contribution window is open",
          message: `You can submit share purchases until ${windowStatus.windowEndDate}. Only the scheduled contribution window accepts share purchases.`,
          ctaLabel: "Make a contribution", targetTab: "passbook", dueAt: `${windowStatus.windowEndDate}T23:59:59`,
        });
      } else if (windowStatus.daysUntilNextWindow <= 7) {
        add(items, {
          id: `next-payment-window-${windowStatus.nextOpenDate}`,
          state: "UPCOMING", priority: "NORMAL", category: "CONTRIBUTION",
          title: "Next savings contribution window is approaching",
          message: `The next scheduled share-purchase window opens on ${windowStatus.nextOpenDate} and remains open for ${windowStatus.windowDays} day(s).`,
          ctaLabel: "View payment details", targetTab: "passbook", dueAt: `${windowStatus.nextOpenDate}T00:00:00`,
        });
      }
    } catch (error) {
      console.error("[action-center-payment-window-failed]", String(error.code || error.message || "UNKNOWN"));
    }

    if (isLeader) {
      const [loanRequests] = await db.query(
        `SELECT a.id, a.requested_principal, a.created_at, u.full_name
           FROM loan_applications a JOIN users u ON u.id = a.member_id
          WHERE a.group_id = ? AND a.cycle_id = ? AND a.status = 'REQUESTED'
            AND a.member_id <> ?
          ORDER BY a.created_at ASC LIMIT ?`, [gid, cycleId, uid, MAX_ITEMS_PER_SOURCE],
      );
      for (const request of loanRequests) {
        add(items, {
          id: `loan-review-${request.id}`, state: "ACTION", priority: "HIGH", category: "LOAN",
          title: `Review loan application from ${request.full_name}`,
          message: `Requested principal: ${money(request.requested_principal)} RWF. The application is not a loan until it is approved and disbursed.`,
          ctaLabel: "Review application", targetTab: "management", targetLeadershipTool: "finance-applications",
          createdAt: request.created_at, reference: request.id,
        });
      }

      const [approvedLoans] = await db.query(
        `SELECT a.id, a.requested_principal, a.updated_at, u.full_name
           FROM loan_applications a JOIN users u ON u.id = a.member_id
          WHERE a.group_id = ? AND a.cycle_id = ? AND a.status = 'APPROVED'
            AND a.member_id <> ?
          ORDER BY a.updated_at ASC LIMIT ?`, [gid, cycleId, uid, MAX_ITEMS_PER_SOURCE],
      );
      for (const request of approvedLoans) {
        add(items, {
          id: `loan-disburse-${request.id}`, state: "ACTION", priority: "CRITICAL", category: "LOAN",
          title: `Disburse approved loan for ${request.full_name}`,
          message: `The request for ${money(request.requested_principal)} RWF has been approved but is not yet a loan. Record actual disbursement only when funds are handed over.`,
          ctaLabel: "Record disbursement", targetTab: "management", targetLeadershipTool: "finance-applications",
          createdAt: request.updated_at, reference: request.id,
        });
      }

      const [paymentRequests] = await db.query(
        `SELECT p.id, p.purpose, p.amount, p.created_at, m.full_name
           FROM member_payment_submissions p JOIN users m ON m.id = p.member_id
          WHERE p.group_id = ? AND p.cycle_id = ? AND p.intended_recipient_user_id = ?
            AND p.status = 'REQUESTED'
          ORDER BY p.created_at ASC LIMIT ?`, [gid, cycleId, uid, MAX_ITEMS_PER_SOURCE],
      );
      for (const request of paymentRequests) {
        add(items, {
          id: `payment-confirm-${request.id}`, state: "ACTION", priority: "HIGH", category: "PAYMENT",
          title: `Confirm payment from ${request.full_name}`,
          message: `${request.purpose.replaceAll("_", " ")}: ${money(request.amount)} RWF. Confirm only after you have actually received the payment.`,
          ctaLabel: "Review payment", targetTab: "management", targetLeadershipTool: "finance-applications",
          createdAt: request.created_at, reference: request.id,
        });
      }

      const [withdrawalRequests] = await db.query(
        `SELECT r.id, r.requested_amount, r.status, r.created_at, r.updated_at, u.full_name
           FROM withdrawal_requests r JOIN users u ON u.id = r.member_id
          WHERE r.group_id = ? AND r.cycle_id = ?
            AND r.status IN ('REQUESTED','APPROVED')
            AND r.member_id <> ? AND r.requested_by <> ?
          ORDER BY CASE r.status WHEN 'REQUESTED' THEN 0 ELSE 1 END, r.created_at ASC LIMIT ?`,
        [gid, cycleId, uid, uid, MAX_ITEMS_PER_SOURCE],
      );
      for (const request of withdrawalRequests) {
        add(items, {
          id: `withdrawal-${request.id}`, state: "ACTION", priority: request.status === "REQUESTED" ? "HIGH" : "NORMAL", category: "WITHDRAWAL",
          title: request.status === "REQUESTED" ? `Review withdrawal request from ${request.full_name}` : `Record approved withdrawal payout for ${request.full_name}`,
          message: `${money(request.requested_amount)} RWF. ${request.status === "APPROVED" ? "Record payout only after cash is handed over and issue the receipt." : "Review the request and record a reason for your decision."}`,
          ctaLabel: request.status === "APPROVED" ? "Record payout" : "Review request",
          targetTab: "management", targetLeadershipTool: "financial-requests", createdAt: request.created_at, reference: request.id,
        });
      }

      const [restructuringRequests] = await db.query(
        `SELECT r.id, r.loan_id, r.requested_due_date, r.created_at, m.full_name
           FROM loan_restructuring_requests r JOIN users m ON m.id = r.member_id
          WHERE r.group_id = ? AND r.cycle_id = ? AND r.status = 'REQUESTED'
            AND r.member_id <> ? AND r.requested_by <> ?
          ORDER BY r.created_at ASC LIMIT ?`, [gid, cycleId, uid, uid, MAX_ITEMS_PER_SOURCE],
      );
      for (const request of restructuringRequests) {
        add(items, {
          id: `restructuring-${request.id}`, state: "ACTION", priority: "NORMAL", category: "LOAN",
          title: `Review restructuring request from ${request.full_name}`,
          message: `Loan #${request.loan_id}; requested due date ${dateOnly(request.requested_due_date)}. A restructuring changes the due date only; it does not forgive principal or charges.`,
          ctaLabel: "Review request", targetTab: "management", targetLeadershipTool: "financial-requests",
          createdAt: request.created_at, reference: request.id,
        });
      }

      if (activeCycle.status === "CLOSING") {
        add(items, {
          id: `cycle-closing-${activeCycle.id}`, state: "ACTION", priority: "CRITICAL", category: "CYCLE",
          title: `Complete cycle ${activeCycle.cycle_number} closing`,
          message: "The cycle is in share-out closing. Review blockers, record member payouts and complete the witnessed final cash count.",
          ctaLabel: "Open cycle closing", targetTab: "cycle-management", reference: activeCycle.id,
        });
      }
    }

    // Member-specific waiting states and recent outcomes.
    const [myLoanApplications] = await db.query(
      `SELECT id, requested_principal, status, decision_notes, created_at, updated_at
         FROM loan_applications
        WHERE group_id = ? AND cycle_id = ? AND member_id = ?
          AND (status IN ('REQUESTED','APPROVED') OR (status IN ('REJECTED','DISBURSED') AND updated_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 14 DAY)))
        ORDER BY updated_at DESC LIMIT ?`, [gid, cycleId, uid, MAX_ITEMS_PER_SOURCE],
    );
    for (const application of myLoanApplications) {
      if (application.status === "REQUESTED") {
        add(items, {
          id: `my-loan-request-${application.id}`, state: "WAITING", priority: "LOW", category: "LOAN",
          title: `Loan application #${application.id} is awaiting review`,
          message: `Your request for ${money(application.requested_principal)} RWF is with the committee. An application is not a loan until approved and actually disbursed.`,
          ctaLabel: "View application", targetTab: "passbook", createdAt: application.created_at, reference: application.id,
        });
      } else if (application.status === "APPROVED") {
        add(items, {
          id: `my-loan-approved-${application.id}`, state: "WAITING", priority: "NORMAL", category: "LOAN",
          title: `Loan application #${application.id} is approved`,
          message: "The committee must still record actual disbursement before this becomes a loan.",
          ctaLabel: "View application", targetTab: "passbook", createdAt: application.updated_at, reference: application.id,
        });
      } else {
        add(items, {
          id: `my-loan-update-${application.id}`, state: "UPDATE", priority: "NORMAL", category: "LOAN",
          title: application.status === "DISBURSED" ? `Loan application #${application.id} was disbursed` : `Loan application #${application.id} was not approved`,
          message: application.decision_notes || (application.status === "DISBURSED" ? "The approved funds have been recorded as a loan." : "Review the application status before submitting another request."),
          ctaLabel: "View application", targetTab: "passbook", createdAt: application.updated_at, reference: application.id,
        });
      }
    }

    const [myPayments] = await db.query(
      `SELECT id, purpose, amount, status, decision_notes, receipt_id, created_at, updated_at
         FROM member_payment_submissions
        WHERE group_id = ? AND cycle_id = ? AND member_id = ?
          AND (status = 'REQUESTED' OR (status IN ('APPROVED','REJECTED') AND updated_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 14 DAY)))
        ORDER BY updated_at DESC LIMIT ?`, [gid, cycleId, uid, MAX_ITEMS_PER_SOURCE],
    );
    for (const payment of myPayments) {
      if (payment.status === "REQUESTED") {
        add(items, {
          id: `my-payment-wait-${payment.id}`, state: "WAITING", priority: "LOW", category: "PAYMENT",
          title: `Your ${payment.purpose.replaceAll("_", " ").toLowerCase()} submission is awaiting confirmation`,
          message: `${money(payment.amount)} RWF. Your balance changes only after the designated receiving committee member confirms actual receipt.`,
          ctaLabel: "View submission", targetTab: "passbook", createdAt: payment.created_at, reference: payment.id,
        });
      } else if (payment.status === "APPROVED") {
        add(items, {
          id: `my-payment-approved-${payment.id}`, state: "UPDATE", priority: "LOW", category: "PAYMENT",
          title: "Your payment was confirmed",
          message: payment.receipt_id ? `Your payment was posted and receipt #${payment.receipt_id} was issued.` : "Your payment was confirmed and posted.",
          ctaLabel: "Open passbook", targetTab: "passbook", createdAt: payment.updated_at, reference: payment.id,
        });
      } else {
        add(items, {
          id: `my-payment-rejected-${payment.id}`, state: "ACTION", priority: "HIGH", category: "PAYMENT",
          title: "Your payment submission needs attention",
          message: payment.decision_notes || "The committee did not confirm this submission. Review the reason before submitting again.",
          ctaLabel: "Review submission", targetTab: "passbook", createdAt: payment.updated_at, reference: payment.id,
        });
      }
    }

    const [myWithdrawals] = await db.query(
      `SELECT id, requested_amount, status, decision_notes, created_at, updated_at
         FROM withdrawal_requests
        WHERE group_id = ? AND cycle_id = ? AND member_id = ?
          AND (status IN ('REQUESTED','APPROVED') OR (status IN ('REJECTED','PAID') AND updated_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 14 DAY)))
        ORDER BY updated_at DESC LIMIT ?`, [gid, cycleId, uid, MAX_ITEMS_PER_SOURCE],
    );
    for (const request of myWithdrawals) {
      if (request.status === "REQUESTED" || request.status === "APPROVED") {
        add(items, {
          id: `my-withdrawal-${request.id}`, state: "WAITING", priority: "LOW", category: "WITHDRAWAL",
          title: request.status === "REQUESTED" ? "Your withdrawal request is awaiting a decision" : "Your withdrawal is approved and awaiting payout",
          message: `${money(request.requested_amount)} RWF. ${request.status === "APPROVED" ? "The committee must record the cash payout and receipt." : "The committee will review the request."}`,
          ctaLabel: "View request", targetTab: "passbook", createdAt: request.created_at, reference: request.id,
        });
      } else {
        add(items, {
          id: `my-withdrawal-update-${request.id}`, state: "UPDATE", priority: "NORMAL", category: "WITHDRAWAL",
          title: request.status === "PAID" ? "Your withdrawal was paid" : "Your withdrawal request was rejected",
          message: request.decision_notes || (request.status === "PAID" ? "The payout and receipt have been recorded." : "Review the committee decision."),
          ctaLabel: "View request", targetTab: "passbook", createdAt: request.updated_at, reference: request.id,
        });
      }
    }

    const [myRestructurings] = await db.query(
      `SELECT id, loan_id, requested_due_date, status, decision_notes, created_at, updated_at
         FROM loan_restructuring_requests
        WHERE group_id = ? AND cycle_id = ? AND member_id = ?
          AND (status = 'REQUESTED' OR (status IN ('APPROVED','REJECTED') AND updated_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 14 DAY)))
        ORDER BY updated_at DESC LIMIT ?`, [gid, cycleId, uid, MAX_ITEMS_PER_SOURCE],
    );
    for (const request of myRestructurings) {
      if (request.status === "REQUESTED") {
        add(items, {
          id: `my-restructure-wait-${request.id}`, state: "WAITING", priority: "LOW", category: "LOAN",
          title: `Loan #${request.loan_id} restructuring is awaiting review`,
          message: `You requested a due date of ${dateOnly(request.requested_due_date)}. The current due date remains in force until approval.`,
          ctaLabel: "View request", targetTab: "passbook", createdAt: request.created_at, reference: request.id,
        });
      } else {
        add(items, {
          id: `my-restructure-update-${request.id}`, state: "UPDATE", priority: "NORMAL", category: "LOAN",
          title: request.status === "APPROVED" ? `Loan #${request.loan_id} restructuring approved` : `Loan #${request.loan_id} restructuring rejected`,
          message: request.decision_notes || (request.status === "APPROVED" ? `The approved due date is ${dateOnly(request.requested_due_date)}.` : "Review the committee's decision."),
          ctaLabel: "View request", targetTab: "passbook", createdAt: request.updated_at, reference: request.id,
        });
      }
    }

    const [dueLoans] = await db.query(
      `SELECT id, due_date, balance_remaining, status
         FROM loans
        WHERE group_id = ? AND cycle_id = ? AND member_id = ?
          AND status IN ('ACTIVE','DEFAULTED') AND balance_remaining > 0.009 AND due_date IS NOT NULL
          AND due_date <= ?
        ORDER BY due_date ASC LIMIT ?`, [gid, cycleId, uid, todayPlusSeven, MAX_ITEMS_PER_SOURCE],
    );
    for (const loan of dueLoans) {
      const dueDate = dateOnly(loan.due_date);
      const remainingDays = daysBetween(today, dueDate);
      add(items, {
        id: `loan-due-${loan.id}`, state: "ACTION", priority: remainingDays < 0 ? "CRITICAL" : remainingDays <= 3 ? "HIGH" : "NORMAL", category: "LOAN",
        title: remainingDays < 0 ? `Loan #${loan.id} is overdue` : remainingDays === 0 ? `Loan #${loan.id} is due today` : `Loan #${loan.id} is due in ${remainingDays} day(s)`,
        message: `Outstanding balance: ${money(loan.balance_remaining)} RWF. Contractual due date: ${dueDate}. Review your repayment options in the member finance section.`,
        ctaLabel: "Review loan", targetTab: "passbook", dueAt: dueDate, reference: loan.id,
      });
    }

    const [myFines] = await db.query(
      `SELECT id, fine_label, reason, (amount - amount_paid) AS outstanding_amount, created_at
         FROM fine_assessments
        WHERE group_id = ? AND cycle_id = ? AND member_id = ?
          AND status IN ('OUTSTANDING','PARTIALLY_PAID') AND amount > amount_paid
        ORDER BY created_at ASC LIMIT ?`, [gid, cycleId, uid, MAX_ITEMS_PER_SOURCE],
    );
    for (const fine of myFines) {
      add(items, {
        id: `fine-outstanding-${fine.id}`, state: "ACTION", priority: "NORMAL", category: "FINE",
        title: `Outstanding fine: ${fine.fine_label}`,
        message: `${fine.reason}. Remaining amount: ${money(fine.outstanding_amount)} RWF.`,
        ctaLabel: "Review fine and payment", targetTab: "passbook", createdAt: fine.created_at, reference: fine.id,
      });
    }
  }

  const sortedItems = sortActionItems(items).slice(0, 60);
  return {
    success: true,
    generatedAt: new Date().toISOString(),
    currentCycle: activeCycle ? { id: cycleId, cycleNumber: Number(activeCycle.cycle_number), status: activeCycle.status } : null,
    items: sortedItems,
    summary: summarizeActionItems(sortedItems),
    refreshAfterSeconds: 60,
  };
}

module.exports = { getActionCenter };
