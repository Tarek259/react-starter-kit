/**
 * DealState machine — TypeScript parity port of
 * AI Sales/prototype/deal_state.py.
 *
 * Model output is a proposal: every transition and side effect is validated
 * here at the action boundary. Consent is bound to an exact quote version +
 * fingerprint; expired/superseded consent fails closed. Time and TTL bounds
 * are injected by the caller (server clock / policy), never invented here.
 */

export type Stage =
  | "DISCOVERY"
  | "RECOMMENDING"
  | "DECISION"
  | "AWAITING_CONSENT"
  | "ACTION_PENDING"
  | "CART_CONFIRMED";

export type DealCode =
  | "OK"
  | "TENANT_MISMATCH"
  | "HANDOFF_REQUIRED"
  | "INVALID_TRANSITION"
  | "CART_ALREADY_CONFIRMED"
  | "INVALID_INPUT"
  | "INVALID_BOUND"
  | "STALE_QUOTE"
  | "CONSENT_NOT_REQUESTABLE"
  | "CONSENT_REQUIRED"
  | "TOOL_UNCERTAIN";

export interface DealResult {
  status: "success" | "error";
  code: DealCode;
  summary: string;
  next_actions: string[];
}

export interface Quote {
  fingerprint: string;
  expires_at: number;
}
export interface Consent {
  quote_version: number;
  fingerprint: string;
  at: number;
}
export interface DealState {
  tenant_id: string;
  session_id: string;
  stage: Stage;
  quote_version: number;
  quote: Quote | null;
  consent: Consent | null;
  handoff_paused: boolean;
  pending_action_key: string | null;
  action_result: unknown;
}

const ADVANCE: Partial<Record<Stage, Set<Stage>>> = {
  DISCOVERY: new Set(["RECOMMENDING", "DECISION"]),
  RECOMMENDING: new Set(["DECISION", "RECOMMENDING"]),
  DECISION: new Set(["AWAITING_CONSENT", "RECOMMENDING", "DISCOVERY"]),
  AWAITING_CONSENT: new Set(["DECISION", "RECOMMENDING", "DISCOVERY"]),
  ACTION_PENDING: new Set(),
  CART_CONFIRMED: new Set(),
};

function identifier(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 512;
}

function validInt(value: unknown, minimum: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= minimum;
}

function result(
  status: DealResult["status"],
  code: DealCode,
  summary: string,
  next_actions: string[],
): DealResult {
  return { status, code, summary, next_actions };
}

function deny(code: DealCode, summary: string, next_actions: string[]): DealResult {
  return result("error", code, summary, next_actions);
}

export function newDeal(tenantId: unknown, sessionId: unknown): DealState {
  if (!identifier(tenantId) || !identifier(sessionId)) {
    throw new Error("tenant_id and session_id must be nonempty identifiers");
  }
  return {
    tenant_id: tenantId,
    session_id: sessionId,
    stage: "DISCOVERY",
    quote_version: 0,
    quote: null,
    consent: null,
    handoff_paused: false,
    pending_action_key: null,
    action_result: null,
  };
}

function tenantOk(state: unknown, tenantId: unknown): state is DealState {
  return (
    typeof state === "object" &&
    state !== null &&
    identifier(tenantId) &&
    (state as DealState).tenant_id === tenantId
  );
}

export function advance(state: DealState, tenantId: string, toStage: Stage): DealResult {
  if (!tenantOk(state, tenantId)) {
    return deny("TENANT_MISMATCH", "Tenant mismatch.", ["abort", "re-derive tenant server-side"]);
  }
  if (state.handoff_paused) {
    return deny("HANDOFF_REQUIRED", "Handoff paused: human owns this conversation.", [
      "wait for human resume",
    ]);
  }
  if (!ADVANCE[state.stage]?.has(toStage)) {
    return deny(
      "INVALID_TRANSITION",
      `Cannot move ${state.stage} -> ${toStage} here.`,
      ["use issue_quote for consent stage", "use execute_action to confirm"],
    );
  }
  state.stage = toStage;
  if (toStage !== "AWAITING_CONSENT") {
    state.quote = null;
    state.consent = null;
  }
  return result("success", "OK", `Stage is now ${toStage}.`, []);
}

export function reviseNeeds(state: DealState, tenantId: string): DealResult {
  if (!tenantOk(state, tenantId)) {
    return deny("TENANT_MISMATCH", "Tenant mismatch.", ["abort"]);
  }
  if (state.stage === "CART_CONFIRMED") {
    return deny("CART_ALREADY_CONFIRMED", "Confirmed cart cannot be revised in this session.", [
      "stop",
      "start a new session for a new purchase",
    ]);
  }
  if (state.handoff_paused) {
    return deny("HANDOFF_REQUIRED", "Handoff paused: human owns this conversation.", [
      "wait for human resume",
    ]);
  }
  state.stage = "DISCOVERY";
  state.quote = null;
  state.consent = null;
  return result("success", "OK", "Needs revised; quote and consent cleared.", [
    "rediscover needs",
  ]);
}

export function issueQuote(
  state: DealState,
  tenantId: string,
  args: { fingerprint: string; now: number; ttlSeconds: number },
): DealResult {
  const { fingerprint, now, ttlSeconds } = args;
  if (!tenantOk(state, tenantId)) {
    return deny("TENANT_MISMATCH", "Tenant mismatch.", ["abort"]);
  }
  if (state.handoff_paused) {
    return deny("HANDOFF_REQUIRED", "Handoff paused: human owns this conversation.", [
      "wait for human resume",
    ]);
  }
  if (state.stage === "CART_CONFIRMED") {
    return deny("CART_ALREADY_CONFIRMED", "Cart already confirmed in this session.", [
      "stop",
      "start a new session",
    ]);
  }
  if (!identifier(fingerprint)) {
    return deny("INVALID_INPUT", "Quote fingerprint is required.", ["recompute quote"]);
  }
  if (!validInt(now, 0) || !validInt(ttlSeconds, 1)) {
    return deny("INVALID_BOUND", "now/ttl_seconds must be positive injected bounds.", [
      "supply server clock and policy TTL; unbounded config is rejected",
    ]);
  }
  state.quote_version += 1;
  state.quote = { fingerprint, expires_at: now + ttlSeconds };
  state.consent = null;
  state.stage = "AWAITING_CONSENT";
  return result("success", "OK", `Quote v${state.quote_version} issued.`, [
    "record explicit consent",
  ]);
}

function quoteFresh(
  state: DealState,
  quoteVersion: number,
  fingerprint: string,
  now: number,
): DealCode | null {
  const quote = state.quote;
  if (!quote) return "STALE_QUOTE";
  if (quoteVersion !== state.quote_version || fingerprint !== quote.fingerprint) {
    return "STALE_QUOTE";
  }
  if (!validInt(now, 0) || now >= quote.expires_at) return "STALE_QUOTE";
  return null;
}

export function recordConsent(
  state: DealState,
  tenantId: string,
  args: { quoteVersion: number; fingerprint: string; now: number },
): DealResult {
  const { quoteVersion, fingerprint, now } = args;
  if (!tenantOk(state, tenantId)) {
    return deny("TENANT_MISMATCH", "Tenant mismatch.", ["abort"]);
  }
  if (state.handoff_paused) {
    return deny("HANDOFF_REQUIRED", "Handoff paused: human owns this conversation.", [
      "wait for human resume",
    ]);
  }
  if (state.stage !== "AWAITING_CONSENT") {
    return deny("CONSENT_NOT_REQUESTABLE", "No quote is awaiting consent.", [
      "issue a quote first",
    ]);
  }
  const stale = quoteFresh(state, quoteVersion, fingerprint, now);
  if (stale) {
    return deny(stale, "Quote is superseded or expired; consent not recorded.", [
      "re-issue quote",
      "ask for fresh consent",
    ]);
  }
  state.consent = { quote_version: quoteVersion, fingerprint, at: now };
  return result("success", "OK", "Consent bound to current quote.", [
    "execute_action with the same quote",
  ]);
}

export function executeAction(
  state: DealState,
  tenantId: string,
  args: {
    actionKey: string;
    quoteVersion: number;
    fingerprint: string;
    now: number;
    executor: () => unknown;
  },
): DealResult {
  const { actionKey, quoteVersion, fingerprint, now, executor } = args;
  if (!tenantOk(state, tenantId)) {
    return deny("TENANT_MISMATCH", "Tenant mismatch; action blocked before side effect.", [
      "abort",
    ]);
  }
  if (state.handoff_paused) {
    return deny("HANDOFF_REQUIRED", "Handoff paused: human owns this conversation.", [
      "wait for human resume",
    ]);
  }
  if (state.action_result !== null && state.pending_action_key === actionKey) {
    return result(
      "success",
      "OK",
      "Already executed; returning stored result (idempotent replay).",
      [],
    );
  }
  if (!identifier(actionKey) || typeof executor !== "function") {
    return deny("INVALID_INPUT", "action_key and executor are required.", ["fix caller"]);
  }
  if (state.stage === "CART_CONFIRMED") {
    return deny("CART_ALREADY_CONFIRMED", "Cart already confirmed in this session.", [
      "stop",
      "start a new session",
    ]);
  }
  if (state.stage !== "AWAITING_CONSENT" || state.consent === null) {
    return deny("CONSENT_REQUIRED", "No explicit consent for the current quote.", [
      "issue quote",
      "record explicit consent",
    ]);
  }
  const stale = quoteFresh(state, quoteVersion, fingerprint, now);
  if (stale) {
    return deny(stale, "Quote superseded or expired; action blocked.", [
      "re-issue quote",
      "ask for fresh consent",
    ]);
  }
  const consent = state.consent;
  if (consent.quote_version !== quoteVersion || consent.fingerprint !== fingerprint) {
    return deny("CONSENT_REQUIRED", "Consent does not cover this quote version.", [
      "record consent for the current quote",
    ]);
  }
  state.pending_action_key = actionKey;
  let outcome: unknown;
  try {
    outcome = executor();
  } catch {
    return deny(
      "TOOL_UNCERTAIN",
      "Executor failed or timed out ambiguously; cart NOT confirmed.",
      ["reconcile cart state via connector read", "retry only after reconciliation"],
    );
  }
  state.action_result = outcome;
  state.stage = "CART_CONFIRMED";
  return result("success", "OK", "Action executed and confirmed.", []);
}

export function pauseHandoff(state: DealState, tenantId: string): DealResult {
  if (!tenantOk(state, tenantId)) {
    return deny("TENANT_MISMATCH", "Tenant mismatch.", ["abort"]);
  }
  state.handoff_paused = true;
  return result("success", "OK", "Auto-replies paused; human owns the conversation.", [
    "human reviews summary",
    "resume_handoff to re-enable",
  ]);
}

export function resumeHandoff(
  state: DealState,
  tenantId: string,
  byHuman: unknown,
): DealResult {
  if (!tenantOk(state, tenantId)) {
    return deny("TENANT_MISMATCH", "Tenant mismatch.", ["abort"]);
  }
  if (byHuman !== true) {
    return deny("HANDOFF_REQUIRED", "Only a human can resume this conversation.", [
      "wait for human",
    ]);
  }
  state.handoff_paused = false;
  return result("success", "OK", "Conversation resumed by human.", []);
}

export function mayRespond(state: unknown): boolean {
  return (
    typeof state === "object" &&
    state !== null &&
    (state as DealState).handoff_paused === false &&
    (state as DealState).stage !== "CART_CONFIRMED"
  );
}
