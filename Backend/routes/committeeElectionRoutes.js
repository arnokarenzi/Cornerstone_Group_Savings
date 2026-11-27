"use strict";

const express = require("express");
const router = express.Router();
const { verifyToken, requireRole } = require("../middleware/auth");
const { sendRouteError } = require("../utils/routeErrors");
const {
  createElection,
  nominateCandidate,
  respondToNomination,
  castPrivateBallot,
  getElectionDashboard,
} = require("../services/committeeElectionService");

const ELECTION_MANAGERS = ["ADMIN", "CHAIRPERSON", "SECRETARY", "TREASURER"];
const requestMeta = (req) => ({ ip: req.ip, userAgent: req.get("user-agent") });

router.get("/", verifyToken, async (req, res) => {
  try {
    const result = await getElectionDashboard({ groupId: req.user.groupId, userId: req.user.id });
    return res.status(200).json(result);
  } catch (error) {
    return sendRouteError(res, error, { fallbackStatus: 500, fallbackMessage: "Committee elections could not be loaded." });
  }
});

// An existing leader may schedule an election, but cannot choose or appoint
// the winners. All three offices are decided by member ballots.
router.post("/", verifyToken, requireRole(ELECTION_MANAGERS), async (req, res) => {
  try {
    const election = await createElection({
      groupId: req.user.groupId,
      actorUserId: req.user.id,
      req: requestMeta(req),
    });
    return res.status(201).json({ success: true, message: "Committee election created. Nominations are open for seven days.", election });
  } catch (error) {
    return sendRouteError(res, error, { fallbackStatus: 500, fallbackMessage: "The committee election could not be created." });
  }
});

router.post("/:electionId/nominations", verifyToken, async (req, res) => {
  try {
    const nomination = await nominateCandidate({
      groupId: req.user.groupId,
      electionId: req.params.electionId,
      actorUserId: req.user.id,
      officeRole: req.body?.officeRole,
      candidateUserId: req.body?.candidateUserId,
      req: requestMeta(req),
    });
    return res.status(201).json({ success: true, ...nomination });
  } catch (error) {
    return sendRouteError(res, error, { fallbackStatus: 500, fallbackMessage: "The candidate nomination could not be recorded." });
  }
});

router.post("/:electionId/nominations/:candidateId/respond", verifyToken, async (req, res) => {
  try {
    const result = await respondToNomination({
      groupId: req.user.groupId,
      electionId: req.params.electionId,
      candidateId: req.params.candidateId,
      userId: req.user.id,
      decision: req.body?.decision,
      req: requestMeta(req),
    });
    return res.status(200).json({ success: true, ...result });
  } catch (error) {
    return sendRouteError(res, error, { fallbackStatus: 500, fallbackMessage: "The nomination response could not be saved." });
  }
});

router.post("/:electionId/races/:raceId/vote", verifyToken, async (req, res) => {
  try {
    const result = await castPrivateBallot({
      groupId: req.user.groupId,
      electionId: req.params.electionId,
      raceId: req.params.raceId,
      voterUserId: req.user.id,
      candidateId: req.body?.candidateId,
      roundNumber: req.body?.roundNumber,
      req: requestMeta(req),
    });
    return res.status(200).json(result);
  } catch (error) {
    return sendRouteError(res, error, { fallbackStatus: 500, fallbackMessage: "Your ballot could not be recorded." });
  }
});

module.exports = router;
