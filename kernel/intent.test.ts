import assert from "node:assert/strict";
import test from "node:test";
import { extractIntent, validateIntent } from "./intent.ts";

test("Egyptian negation and budget", () => {
  const dto = extractIntent("عايز قميص أبيض مش أسود في حدود 500 جنيه");
  assert.equal(dto.intent, "search");
  assert.deepEqual(dto.constraints.colors_included, ["أبيض"]);
  assert.deepEqual(dto.constraints.colors_excluded, ["أسود"]);
  assert.equal(dto.constraints.budget_egp, 500);
  assert.equal(validateIntent(dto).status, "success");
});
test("Arabizi and Arabic digits", () => {
  assert.equal(extractIntent("awez tshirt abyad mesh aswed b 600 geneh").constraints.budget_egp, 600);
  assert.equal(extractIntent("بدور على بنطلون في حدود ٧٥٠ جنيه").constraints.budget_egp, 750);
});
test("size city and missing fields", () => {
  const dto = extractIntent("عايز فستان مقاس L التوصيل للقاهرة");
  assert.deepEqual(dto.constraints.sizes, ["L"]);
  assert.equal(dto.constraints.city, "Cairo");
  assert.equal(dto.requires_clarification, true);
  assert.equal(extractIntent(null).intent, "unknown");
});
test("intent priority and validation", () => {
  assert.equal(extractIntent("كلمني حد من الموظفين").intent, "handoff");
  assert.equal(extractIntent("تمام هاخد ده ضيفه للسلة").intent, "buy");
  const dto = extractIntent("عايز قميص");
  assert.equal(validateIntent({ ...dto, constraints: { ...dto.constraints, budget_egp: "500" } }).code, "INVALID_BUDGET");
});
