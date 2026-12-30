import { APPROX, CITIES, COLORS, CURRENCY, INTENTS, ITEMS, NEGATIONS, SIZES } from "./intent-vocabulary.ts";

export interface IntentDto {
  intent: string;
  constraints: {
    item_types: string[];
    colors_included: string[];
    colors_excluded: string[];
    sizes: string[];
    budget_egp: number | null;
    city: string | null;
    missing_fields: string[];
  };
  ambiguous_flags: string[];
  requires_clarification: boolean;
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x660))
    .replace(/[إأآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/ـ/g, "");
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function cityFor(token: string): string | null {
  const candidates = [token];
  if (token.startsWith("لل")) candidates.push("ال" + token.slice(2));
  if (token.startsWith("ل")) candidates.push(token.slice(1), "ال" + token.slice(1));
  if (token.startsWith("ال")) candidates.push(token.slice(2));
  return candidates.map((candidate) => Object.hasOwn(CITIES, candidate) ? CITIES[candidate] : null).find(Boolean) ?? null;
}

export function extractIntent(text: unknown): IntentDto {
  const tokens: string[] = typeof text === "string" ? normalize(text).match(/[\p{L}\p{N}_]+/gu) ?? [] : [];
  const intent = INTENTS.find(([, cues]) => tokens.some((token) => cues.has(token)))?.[0] ?? "unknown";
  const included: string[] = [];
  const excluded: string[] = [];
  const flags: string[] = [];
  const budgets: number[] = [];
  let negation = 0;
  for (const [index, token] of tokens.entries()) {
    if (NEGATIONS.has(token) || (tokens[index - 1] === "من" && token === "غير")) {
      negation = 3;
      continue;
    }
    const color = Object.hasOwn(COLORS, token) ? COLORS[token] : undefined;
    if (color) {
      (negation > 0 ? excluded : included).push(color);
      negation = 0;
    } else if (negation > 0) negation--;
    if (!/^[0-9]+$/.test(token)) continue;
    const following = tokens.slice(index + 1, index + 3);
    const approximate = tokens.slice(Math.max(0, index - 2), index).some((word) => APPROX.has(word));
    if (following.some((word) => CURRENCY.has(word)) || (["search", "buy"].includes(intent) && approximate)) {
      const amount = Number(token);
      if (Number.isSafeInteger(amount)) budgets.push(amount);
      if (approximate) flags.push("APPROXIMATE_BUDGET");
    }
  }
  if (budgets.length > 1) flags.push("MULTIPLE_BUDGETS");
  const itemTypes = unique(tokens.flatMap((token) => Object.hasOwn(ITEMS, token) ? [ITEMS[token]] : []));
  const sizes = tokens.includes("مقاس") ? unique(tokens.flatMap((token) => Object.hasOwn(SIZES, token) ? [SIZES[token]] : [])) : [];
  const budget = budgets[0] ?? null;
  const missing: string[] = [];
  if (["search", "buy", "compare", "price_question", "unknown"].includes(intent)) {
    if (budget === null) missing.push("budget_egp");
    if (!itemTypes.length) missing.push("item_type");
  }
  return {
    intent,
    constraints: {
      item_types: itemTypes, colors_included: unique(included), colors_excluded: unique(excluded),
      sizes, budget_egp: budget, city: tokens.map(cityFor).find(Boolean) ?? null, missing_fields: missing,
    },
    ambiguous_flags: unique(flags),
    requires_clarification: missing.length > 0 || intent === "unknown",
  };
}

export function validateIntent(dto: unknown): { status: "success" | "error"; code: string } {
  const error = (code: string) => ({ status: "error" as const, code });
  if (!dto || typeof dto !== "object" || Array.isArray(dto)) return error("INVALID_DTO");
  const value = dto as Record<string, unknown>;
  if (value.intent !== "unknown" && !INTENTS.some(([name]) => name === value.intent)) return error("INVALID_INTENT");
  if (!value.constraints || typeof value.constraints !== "object" || Array.isArray(value.constraints)) return error("INVALID_DTO");
  const constraints = value.constraints as Record<string, unknown>;
  const budget = constraints.budget_egp;
  if (budget != null && (typeof budget !== "number" || !Number.isSafeInteger(budget) || budget < 0)) return error("INVALID_BUDGET");
  for (const field of ["item_types", "colors_included", "colors_excluded", "sizes", "missing_fields"]) {
    const list = constraints[field];
    if (!Array.isArray(list) || !list.every((entry) => typeof entry === "string")) return error("INVALID_DTO");
  }
  if (constraints.city != null && typeof constraints.city !== "string") return error("INVALID_DTO");
  return { status: "success", code: "OK" };
}
