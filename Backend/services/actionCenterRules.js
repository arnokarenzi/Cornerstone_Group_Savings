"use strict";

const STATE_ORDER = Object.freeze({ ACTION: 0, UPCOMING: 1, WAITING: 2, UPDATE: 3 });
const PRIORITY_ORDER = Object.freeze({ CRITICAL: 0, HIGH: 1, NORMAL: 2, LOW: 3 });

function buildActionItem(input = {}) {
  const item = {
    id: String(input.id || "").trim(),
    state: String(input.state || "UPDATE").toUpperCase(),
    priority: String(input.priority || "NORMAL").toUpperCase(),
    category: String(input.category || "GENERAL").toUpperCase(),
    title: String(input.title || "").trim(),
    message: String(input.message || "").trim(),
    ctaLabel: String(input.ctaLabel || "Open").trim(),
    targetTab: String(input.targetTab || "overview").trim(),
    targetLeadershipTool: input.targetLeadershipTool ? String(input.targetLeadershipTool) : null,
    createdAt: input.createdAt || null,
    dueAt: input.dueAt || null,
    newUntil: input.newUntil || null,
    reference: input.reference == null ? null : String(input.reference),
  };

  if (!item.id || !item.title || !item.message) throw new Error("Action item requires an ID, title and message.");
  if (!Object.hasOwn(STATE_ORDER, item.state)) throw new Error("Action item state is invalid.");
  if (!Object.hasOwn(PRIORITY_ORDER, item.priority)) throw new Error("Action item priority is invalid.");
  return item;
}

function sortActionItems(items = []) {
  return [...items].sort((left, right) => {
    const stateDifference = STATE_ORDER[left.state] - STATE_ORDER[right.state];
    if (stateDifference) return stateDifference;
    const priorityDifference = PRIORITY_ORDER[left.priority] - PRIORITY_ORDER[right.priority];
    if (priorityDifference) return priorityDifference;
    const leftDue = left.dueAt ? new Date(left.dueAt).getTime() : Number.POSITIVE_INFINITY;
    const rightDue = right.dueAt ? new Date(right.dueAt).getTime() : Number.POSITIVE_INFINITY;
    if (leftDue !== rightDue) return leftDue - rightDue;
    const leftCreated = left.createdAt ? new Date(left.createdAt).getTime() : 0;
    const rightCreated = right.createdAt ? new Date(right.createdAt).getTime() : 0;
    return rightCreated - leftCreated;
  });
}

function summarizeActionItems(items = []) {
  return {
    actionRequired: items.filter((item) => item.state === "ACTION").length,
    waiting: items.filter((item) => item.state === "WAITING").length,
    upcoming: items.filter((item) => item.state === "UPCOMING").length,
    updates: items.filter((item) => item.state === "UPDATE").length,
    total: items.length,
  };
}

module.exports = { buildActionItem, sortActionItems, summarizeActionItems };
