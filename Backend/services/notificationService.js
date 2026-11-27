"use strict";

const db = require("../config/db");

const LEADERSHIP_ROLES = Object.freeze(["ADMIN", "CHAIRPERSON", "SECRETARY", "TREASURER"]);

function positiveId(value, label = "ID") {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`${label} must be a positive integer.`);
  return id;
}

function cleanText(value, max, label) {
  const text = String(value || "").trim();
  if (!text || text.length > max) throw new Error(`${label} is required and must not exceed ${max} characters.`);
  return text;
}

async function createUserNotification(connection, input = {}) {
  const groupId = positiveId(input.groupId, "Company ID");
  const userId = positiveId(input.userId, "Recipient user ID");
  const key = cleanText(input.notificationKey, 180, "Notification key");
  const category = cleanText(input.category || "GENERAL", 32, "Notification category").toUpperCase();
  const eventType = cleanText(input.eventType || "GENERAL_UPDATE", 64, "Notification event type").toUpperCase();
  const priority = String(input.priority || "NORMAL").toUpperCase();
  if (!["CRITICAL", "HIGH", "NORMAL", "LOW"].includes(priority)) throw new Error("Notification priority is invalid.");
  const title = cleanText(input.title, 180, "Notification title");
  const message = cleanText(input.message, 1000, "Notification message");
  const targetTab = input.targetTab ? String(input.targetTab).trim().slice(0, 64) : null;
  const referenceType = input.referenceType ? String(input.referenceType).trim().slice(0, 64) : null;
  const referenceId = input.referenceId == null ? null : String(input.referenceId).slice(0, 80);

  // Resolve the recipient through the users table so a notification cannot be
  // written across company boundaries even if a caller supplies mismatched IDs.
  await connection.query(
    `INSERT IGNORE INTO user_notifications
      (group_id, user_id, notification_key, category, event_type, priority,
       title, message, target_tab, reference_type, reference_id)
     SELECT ?, u.id, ?, ?, ?, ?, ?, ?, ?, ?, ?
       FROM users u
      WHERE u.id = ? AND u.group_id = ?`,
    [groupId, key, category, eventType, priority, title, message, targetTab, referenceType, referenceId, userId, groupId],
  );
}

async function notifyUsers(connection, userIds, input = {}) {
  const ids = [...new Set((userIds || []).map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))];
  for (const userId of ids) {
    await createUserNotification(connection, { ...input, userId });
  }
  return ids.length;
}

async function notifyGroupRoles(connection, input = {}) {
  const groupId = positiveId(input.groupId, "Company ID");
  const roles = [...new Set((input.roles || LEADERSHIP_ROLES).map((role) => String(role).toUpperCase()).filter((role) => LEADERSHIP_ROLES.includes(role)))];
  if (!roles.length) return 0;
  const placeholders = roles.map(() => "?").join(",");
  const [rows] = await connection.query(
    `SELECT id FROM users
      WHERE group_id = ? AND role IN (${placeholders})
        AND COALESCE(is_active, 1) = 1
        AND COALESCE(approval_status, 'APPROVED') = 'APPROVED'
        AND email_verified_at IS NOT NULL`,
    [groupId, ...roles],
  );
  return notifyUsers(connection, rows.map((row) => row.id), { ...input, groupId });
}

async function notifyAllEligibleMembers(connection, input = {}) {
  const groupId = positiveId(input.groupId, "Company ID");
  const [rows] = await connection.query(
    `SELECT id FROM users
      WHERE group_id = ? AND COALESCE(is_active, 1) = 1
        AND COALESCE(approval_status, 'APPROVED') = 'APPROVED'
        AND email_verified_at IS NOT NULL`,
    [groupId],
  );
  return notifyUsers(connection, rows.map((row) => row.id), { ...input, groupId });
}

async function listUserNotifications({ groupId, userId, limit = 40, beforeId = null }) {
  const gid = positiveId(groupId, "Company ID");
  const uid = positiveId(userId, "User ID");
  const boundedLimit = Math.min(100, Math.max(1, Number(limit) || 40));
  const params = [gid, uid];
  let cursor = "";
  if (beforeId != null && beforeId !== "") {
    const cursorId = positiveId(beforeId, "Notification cursor");
    cursor = " AND id < ?";
    params.push(cursorId);
  }
  params.push(boundedLimit);
  const [rows] = await db.query(
    `SELECT id, category, event_type AS eventType, priority, title, message,
            target_tab AS targetTab, reference_type AS referenceType,
            reference_id AS referenceId, created_at AS createdAt, read_at AS readAt
       FROM user_notifications
      WHERE group_id = ? AND user_id = ? AND archived_at IS NULL${cursor}
      ORDER BY id DESC LIMIT ?`,
    params,
  );
  const [[countRow]] = await db.query(
    `SELECT COUNT(*) AS unreadCount FROM user_notifications
      WHERE group_id = ? AND user_id = ? AND read_at IS NULL AND archived_at IS NULL`,
    [gid, uid],
  );
  return {
    success: true,
    notifications: rows.map((row) => ({
      ...row,
      id: Number(row.id),
      referenceId: row.referenceId == null ? null : String(row.referenceId),
      isRead: row.readAt != null,
    })),
    unreadCount: Number(countRow?.unreadCount || 0),
    hasMore: rows.length === boundedLimit,
    nextCursor: rows.length ? Number(rows[rows.length - 1].id) : null,
    generatedAt: new Date().toISOString(),
    refreshAfterSeconds: 30,
  };
}

async function markNotificationRead({ groupId, userId, notificationId }) {
  const gid = positiveId(groupId, "Company ID");
  const uid = positiveId(userId, "User ID");
  const nid = positiveId(notificationId, "Notification ID");
  const [result] = await db.query(
    `UPDATE user_notifications SET read_at = COALESCE(read_at, UTC_TIMESTAMP())
      WHERE id = ? AND group_id = ? AND user_id = ? AND archived_at IS NULL`,
    [nid, gid, uid],
  );
  if (!result.affectedRows) {
    // Marking a notification read is idempotent across multiple devices/tabs.
    // A zero affected-row count can mean it was already read, not that it is absent.
    const [existingRows] = await db.query(
      `SELECT id FROM user_notifications
        WHERE id = ? AND group_id = ? AND user_id = ? AND archived_at IS NULL LIMIT 1`,
      [nid, gid, uid],
    );
    if (!existingRows.length) {
      const error = new Error("Notification not found.");
      error.statusCode = 404;
      throw error;
    }
  }
  return { success: true, id: nid };
}

async function markAllNotificationsRead({ groupId, userId }) {
  const gid = positiveId(groupId, "Company ID");
  const uid = positiveId(userId, "User ID");
  const [result] = await db.query(
    `UPDATE user_notifications SET read_at = UTC_TIMESTAMP()
      WHERE group_id = ? AND user_id = ? AND read_at IS NULL AND archived_at IS NULL`,
    [gid, uid],
  );
  return { success: true, markedRead: Number(result.affectedRows || 0) };
}

async function archiveNotification({ groupId, userId, notificationId }) {
  const gid = positiveId(groupId, "Company ID");
  const uid = positiveId(userId, "User ID");
  const nid = positiveId(notificationId, "Notification ID");
  const [result] = await db.query(
    `UPDATE user_notifications SET archived_at = UTC_TIMESTAMP()
      WHERE id = ? AND group_id = ? AND user_id = ? AND archived_at IS NULL`,
    [nid, gid, uid],
  );
  if (!result.affectedRows) {
    const error = new Error("Notification not found.");
    error.statusCode = 404;
    throw error;
  }
  return { success: true, id: nid };
}

module.exports = {
  LEADERSHIP_ROLES,
  createUserNotification,
  notifyUsers,
  notifyGroupRoles,
  notifyAllEligibleMembers,
  listUserNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  archiveNotification,
};
