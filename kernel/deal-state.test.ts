import assert from "node:assert/strict";
import { test } from "node:test";

import {
  advance,
  executeAction,
  issueQuote,
  mayRespond,
  newDeal,
  pauseHandoff,
  recordConsent,
  resumeHandoff,
  reviseNeeds,
  type DealState,
} from "./deal-state.ts";

const TENANT = "mavin";
const OTHER = "other-store";

function readyDeal(): DealState {
  const state = newDeal(TENANT, "s1");
  assert.equal(advance(state, TENANT, "RECOMMENDING").status, "success");
  assert.equal(advance(state, TENANT, "DECISION").status, "success");
  assert.equal(
    issueQuote(state, TENANT, { fingerprint: "fp1", now: 100, ttlSeconds: 60 }).status,
    "success",
  );
  assert.equal(
    recordConsent(state, TENANT, { quoteVersion: 1, fingerprint: "fp1", now: 110 }).status,
    "success",
  );
  return state;
}

test("action without consent blocked and executor not called", () => {
  const state = newDeal(TENANT, "s1");
  const calls: number[] = [];
  const r = executeAction(state, TENANT, {
    actionKey: "k1", quoteVersion: 0, fingerprint: "fp", now: 1,
    executor: () => { calls.push(1); },
  });
  assert.equal(r.code, "CONSENT_REQUIRED");
  assert.deepEqual(calls, []);
  assert.notEqual(state.stage, "CART_CONFIRMED");
});

test("happy path executes once", () => {
  const state = readyDeal();
  const calls: number[] = [];
  const r = executeAction(state, TENANT, {
    actionKey: "k1", quoteVersion: 1, fingerprint: "fp1", now: 120,
    executor: () => { calls.push(1); return { cart_id: "c1" }; },
  });
  assert.equal(r.status, "success");
  assert.equal(state.stage, "CART_CONFIRMED");
  assert.equal(calls.length, 1);
});

test("idempotent replay does not reexecute", () => {
  const state = readyDeal();
  const calls: number[] = [];
  const executor = () => { calls.push(1); return { cart_id: "c1" }; };
  executeAction(state, TENANT, {
    actionKey: "k1", quoteVersion: 1, fingerprint: "fp1", now: 120, executor,
  });
  const replay = executeAction(state, TENANT, {
    actionKey: "k1", quoteVersion: 1, fingerprint: "fp1", now: 121, executor,
  });
  assert.equal(replay.status, "success");
  assert.match(replay.summary, /idempotent/);
  assert.equal(calls.length, 1);
});

test("new key after confirm blocked", () => {
  const state = readyDeal();
  executeAction(state, TENANT, {
    actionKey: "k1", quoteVersion: 1, fingerprint: "fp1", now: 120,
    executor: () => ({ cart_id: "c1" }),
  });
  const r = executeAction(state, TENANT, {
    actionKey: "k2", quoteVersion: 1, fingerprint: "fp1", now: 121,
    executor: () => ({ cart_id: "c2" }),
  });
  assert.equal(r.code, "CART_ALREADY_CONFIRMED");
});

test("expired quote blocks action", () => {
  const state = readyDeal();
  const r = executeAction(state, TENANT, {
    actionKey: "k1", quoteVersion: 1, fingerprint: "fp1", now: 160,
    executor: () => assert.fail("executor must not run"),
  });
  assert.equal(r.code, "STALE_QUOTE");
});

test("reissued quote invalidates old consent", () => {
  const state = readyDeal();
  issueQuote(state, TENANT, { fingerprint: "fp2", now: 115, ttlSeconds: 60 });
  assert.equal(state.consent, null);
  const r = executeAction(state, TENANT, {
    actionKey: "k1", quoteVersion: 1, fingerprint: "fp1", now: 120,
    executor: () => ({ x: 1 }),
  });
  assert.equal(r.code, "CONSENT_REQUIRED");
});

test("consent for wrong fingerprint rejected", () => {
  const state = newDeal(TENANT, "s1");
  advance(state, TENANT, "DECISION");
  issueQuote(state, TENANT, { fingerprint: "fp1", now: 100, ttlSeconds: 60 });
  const r = recordConsent(state, TENANT, {
    quoteVersion: 1, fingerprint: "other", now: 110,
  });
  assert.equal(r.code, "STALE_QUOTE");
  assert.equal(state.consent, null);
});

test("advance cannot skip to confirmed", () => {
  const state = newDeal(TENANT, "s1");
  const r = advance(state, TENANT, "CART_CONFIRMED");
  assert.equal(r.code, "INVALID_TRANSITION");
  assert.equal(state.stage, "DISCOVERY");
});

test("tenant mismatch blocked everywhere", () => {
  const state = readyDeal();
  const calls: number[] = [];
  const r = executeAction(state, OTHER, {
    actionKey: "k1", quoteVersion: 1, fingerprint: "fp1", now: 120,
    executor: () => { calls.push(1); },
  });
  assert.equal(r.code, "TENANT_MISMATCH");
  assert.deepEqual(calls, []);
});

test("handoff pauses respond and action until human resumes", () => {
  const state = readyDeal();
  pauseHandoff(state, TENANT);
  assert.equal(mayRespond(state), false);
  const calls: number[] = [];
  const blocked = executeAction(state, TENANT, {
    actionKey: "k1", quoteVersion: 1, fingerprint: "fp1", now: 120,
    executor: () => { calls.push(1); },
  });
  assert.equal(blocked.code, "HANDOFF_REQUIRED");
  assert.deepEqual(calls, []);
  assert.equal(resumeHandoff(state, TENANT, false).code, "HANDOFF_REQUIRED");
  assert.equal(resumeHandoff(state, TENANT, true).status, "success");
  assert.equal(mayRespond(state), true);
});

test("executor failure never confirms", () => {
  const state = readyDeal();
  const r = executeAction(state, TENANT, {
    actionKey: "k1", quoteVersion: 1, fingerprint: "fp1", now: 120,
    executor: () => { throw new Error("ambiguous timeout"); },
  });
  assert.equal(r.code, "TOOL_UNCERTAIN");
  assert.equal(state.stage, "AWAITING_CONSENT");
  assert.equal(state.action_result, null);
});

test("revise needs clears quote but not after confirm", () => {
  const state = readyDeal();
  assert.equal(reviseNeeds(state, TENANT).status, "success");
  assert.equal(state.stage, "DISCOVERY");
  assert.equal(state.quote, null);
  assert.equal(state.consent, null);

  const confirmed = readyDeal();
  executeAction(confirmed, TENANT, {
    actionKey: "k1", quoteVersion: 1, fingerprint: "fp1", now: 120,
    executor: () => ({ cart_id: "c1" }),
  });
  assert.equal(reviseNeeds(confirmed, TENANT).code, "CART_ALREADY_CONFIRMED");
});

test("unbounded ttl rejected", () => {
  const state = newDeal(TENANT, "s1");
  advance(state, TENANT, "DECISION");
  const r = issueQuote(state, TENANT, { fingerprint: "fp1", now: 100, ttlSeconds: 0 });
  assert.equal(r.code, "INVALID_BOUND");
});
