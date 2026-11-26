"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("Phase 8 keeps payment-purpose pairing in CHECK via generated reference flags", () => {
  const migrationPath = path.join(
    __dirname,
    "..",
    "migrations",
    "2026-10-25-phase8-member-finance-workflows.sql",
  );
  const sql = fs.readFileSync(migrationPath, "utf8");
  const start = sql.indexOf("CONSTRAINT chk_member_payment_purpose CHECK");
  assert.notEqual(start, -1, "purpose CHECK constraint should exist");
  const end = sql.indexOf(") ENGINE=InnoDB", start);
  assert.notEqual(end, -1, "member payment table should terminate after the CHECK constraint");
  const purposeCheck = sql.slice(start, end);

  // The CHECK must not directly refer to FK columns participating in
  // referential actions. It must use the stored generated flags instead.
  for (const foreignKeyColumn of ["loan_id", "fine_assessment_id", "meeting_id"]) {
    assert.doesNotMatch(
      purposeCheck,
      new RegExp(`\\b${foreignKeyColumn}\\b`, "i"),
      `purpose CHECK must not directly reference ${foreignKeyColumn}`,
    );
  }

  assert.match(sql, /loan_reference_present TINYINT GENERATED ALWAYS AS \(loan_id IS NOT NULL\) STORED/i);
  assert.match(sql, /fine_reference_present TINYINT GENERATED ALWAYS AS \(fine_assessment_id IS NOT NULL\) STORED/i);
  assert.match(purposeCheck, /loan_reference_present\s*=\s*0/i);
  assert.match(purposeCheck, /loan_reference_present\s*=\s*1/i);
  assert.match(purposeCheck, /fine_reference_present\s*=\s*0/i);
  assert.match(purposeCheck, /fine_reference_present\s*=\s*1/i);

  // All original foreign keys remain in place.
  assert.match(sql, /CONSTRAINT fk_member_payment_loan FOREIGN KEY \(loan_id\) REFERENCES loans\(id\) ON DELETE RESTRICT/i);
  assert.match(sql, /CONSTRAINT fk_member_payment_fine FOREIGN KEY \(fine_assessment_id\) REFERENCES fine_assessments\(id\) ON DELETE RESTRICT/i);
  assert.match(sql, /CONSTRAINT fk_member_payment_meeting FOREIGN KEY \(meeting_id\) REFERENCES meetings\(id\) ON DELETE SET NULL/i);
});
