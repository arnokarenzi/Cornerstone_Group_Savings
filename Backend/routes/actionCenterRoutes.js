"use strict";

const express = require("express");
const router = express.Router();
const { verifyToken } = require("../middleware/auth");
const { sendRouteError } = require("../utils/routeErrors");
const { getActionCenter } = require("../services/actionCenterService");

router.get("/action-center", verifyToken, async (req, res) => {
  try {
    const result = await getActionCenter({
      groupId: req.user.groupId,
      userId: req.user.id,
      role: req.user.role,
    });
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json(result);
  } catch (error) {
    return sendRouteError(res, error, {
      fallbackStatus: 500,
      fallbackMessage: "Your action centre could not be loaded.",
    });
  }
});

module.exports = router;
