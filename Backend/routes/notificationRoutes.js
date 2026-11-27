"use strict";

const express = require("express");
const router = express.Router();
const { verifyToken } = require("../middleware/auth");
const { sendRouteError } = require("../utils/routeErrors");
const {
  listUserNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  archiveNotification,
} = require("../services/notificationService");

router.get("/", verifyToken, async (req, res) => {
  try {
    const result = await listUserNotifications({
      groupId: req.user.groupId,
      userId: req.user.id,
      limit: req.query.limit,
      beforeId: req.query.beforeId,
    });
    return res.status(200).json(result);
  } catch (error) {
    return sendRouteError(res, error, { fallbackStatus: 500, fallbackMessage: "Notifications could not be loaded." });
  }
});

router.patch("/:notificationId/read", verifyToken, async (req, res) => {
  try {
    const result = await markNotificationRead({
      groupId: req.user.groupId,
      userId: req.user.id,
      notificationId: req.params.notificationId,
    });
    return res.status(200).json(result);
  } catch (error) {
    return sendRouteError(res, error, { fallbackStatus: 500, fallbackMessage: "Notification could not be marked as read." });
  }
});

router.post("/read-all", verifyToken, async (req, res) => {
  try {
    const result = await markAllNotificationsRead({ groupId: req.user.groupId, userId: req.user.id });
    return res.status(200).json(result);
  } catch (error) {
    return sendRouteError(res, error, { fallbackStatus: 500, fallbackMessage: "Notifications could not be marked as read." });
  }
});

router.delete("/:notificationId", verifyToken, async (req, res) => {
  try {
    const result = await archiveNotification({
      groupId: req.user.groupId,
      userId: req.user.id,
      notificationId: req.params.notificationId,
    });
    return res.status(200).json(result);
  } catch (error) {
    return sendRouteError(res, error, { fallbackStatus: 500, fallbackMessage: "Notification could not be archived." });
  }
});

module.exports = router;
