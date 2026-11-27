"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildActionItem, sortActionItems, summarizeActionItems } = require("../services/actionCenterRules");

test("action item validates required fields and supported states", () => {
  assert.throws(() => buildActionItem({ title: "Missing body" }), /requires an ID, title and message/);
  assert.throws(() => buildActionItem({ id: "x", title: "Bad state", message: "x", state: "UNKNOWN" }), /state is invalid/);
});

test("action items sort actions before waiting and updates, then by priority", () => {
  const items = [
    buildActionItem({ id: "update", state: "UPDATE", title: "Update", message: "x" }),
    buildActionItem({ id: "low", state: "ACTION", priority: "LOW", title: "Low", message: "x" }),
    buildActionItem({ id: "critical", state: "ACTION", priority: "CRITICAL", title: "Critical", message: "x" }),
    buildActionItem({ id: "waiting", state: "WAITING", title: "Waiting", message: "x" }),
    buildActionItem({ id: "upcoming", state: "UPCOMING", title: "Upcoming", message: "x" }),
  ];
  assert.deepEqual(sortActionItems(items).map((item) => item.id), ["critical", "low", "upcoming", "waiting", "update"]);
});

test("summary counts actionable and informational items separately", () => {
  const summary = summarizeActionItems([
    buildActionItem({ id: "a", state: "ACTION", title: "A", message: "x" }),
    buildActionItem({ id: "b", state: "ACTION", title: "B", message: "x" }),
    buildActionItem({ id: "c", state: "WAITING", title: "C", message: "x" }),
    buildActionItem({ id: "d", state: "UPCOMING", title: "D", message: "x" }),
    buildActionItem({ id: "e", state: "UPDATE", title: "E", message: "x" }),
  ]);
  assert.deepEqual(summary, { actionRequired: 2, waiting: 1, upcoming: 1, updates: 1, total: 5 });
});
