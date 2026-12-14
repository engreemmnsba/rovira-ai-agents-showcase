// SAMPLE (Rovira AI agents): the AI wallet - per-agent cost tracking and a monthly USD cap.
// Every call is priced from usage (incl. cache reads/writes), stored per day and per agent,
// warns at 80%, stops non-essential agents at 100%; unknown models are priced high, never free.

import { db } from "../config/firebase.js";
import { sendTelegramMessage } from "../integrations/TelegramClient.js";

/**
 * The company's AI wallet. Every paid AI call is recorded here per employee,
 * in US dollars, and there is one monthly limit (TOKEN_MONTHLY_LIMIT_USD,
 * default 10). At 80% Reem gets a warning. At 100% the employees stop, except
 * the two she cannot be without: Aya with customers, and her own Telegram chat.
 *
 * These are our estimates from published prices; the provider's invoice is the
 * final number. An unknown model is counted at the highest price, never as free.
 */
const DEFAULT_LIMIT = 10;
const ESSENTIAL = new Set(["whatsapp-support", "telegram"]);

// US dollars per million tokens, from the providers' pricing pages (2026-12-08).
const PRICES = [
  [/^claude-sonnet-5-5/, { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }],
  [/^claude-sonnet-5/, { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 }],
  [/^claude-haiku-5-5/, { input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 }], // the >100k-token rate, so never under-counted
  [/^claude-opus-5-5/, { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }],
  [/^gpt-4o-transcribe/, { input: 2.5, output: 10, cacheRead: 2.5, cacheWrite: 0 }],
  [/^gpt-image-2/, { input: 8, output: 30, cacheRead: 2, cacheWrite: 0 }]
];
const UNKNOWN = { input: 15, output: 75, cacheRead: 15, cacheWrite: 20 };
const WEB_SEARCH_USD = 0.01;

export const priceOf = model => PRICES.find(([pattern]) => pattern.test(model))?.[1] ?? UNKNOWN;

export function costOf(model, usage = {}) {
  const p = priceOf(model);
  const n = key => Number(usage[key]) || 0;
  return (
    (n("input_tokens") * p.input + n("output_tokens") * p.output + n("cache_read_input_tokens") * p.cacheRead + n("cache_creation_input_tokens") * p.cacheWrite) / 1e6 +
    (Number(usage.server_tool_use?.web_search_requests) || 0) * WEB_SEARCH_USD
  );
}

export function monthlyLimit() {
  const value = Number(process.env.TOKEN_MONTHLY_LIMIT_USD);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_LIMIT;
}

const dayOf = date => date.toISOString().slice(0, 10);
let cache = null; // { month, promise → { usd, agents } } — one process, so memory stays right

async function loadMonth(month) {
  const snap = await db.collection("tokenUsage").where("month", "==", month).get();
  const total = { usd: 0, agents: {} };
  for (const doc of snap.docs) addInto(total, doc.data());
  return total;
}

function addInto(total, { usd = 0, agents = {} }) {
  total.usd += usd;
  for (const [id, a] of Object.entries(agents)) {
    const mine = (total.agents[id] ??= { usd: 0, calls: 0 });
    mine.usd += a.usd;
    mine.calls += a.calls;
  }
}

function currentMonth() {
  const month = dayOf(new Date()).slice(0, 7);
  if (cache?.month !== month) {
    const promise = loadMonth(month);
    cache = { month, promise };
    promise.catch(() => { if (cache?.promise === promise) cache = null; }); // try again next time
  }
  return cache.promise;
}

export function resetTokenCache() {
  cache = null;
}

export async function tokenSummary() {
  const { usd, agents } = await currentMonth();
  return { usd, limit: monthlyLimit(), agents: structuredClone(agents) };
}

/** True when this employee must stop until next month or a higher limit. */
export async function isOutOfBudget(agentId) {
  if (ESSENTIAL.has(agentId)) return false;
  try {
    return (await currentMonth()).usd >= monthlyLimit();
  } catch (error) {
    console.error("⚠️  Could not read token usage:", error.message);
    return false; // a database hiccup must not stop the company
  }
}

/** Never throws: the AI call already happened, so its answer must not be lost. */
export async function recordUsage(agentId, model, usage) {
  try {
    const usd = costOf(model, usage);
    const total = await currentMonth();
    const before = total.usd;
    const day = dayOf(new Date());
    const ref = db.collection("tokenUsage").doc(day);
    await db.runTransaction(async tx => {
      const doc = await tx.get(ref);
      const today = doc.exists ? doc.data() : { day, month: day.slice(0, 7), usd: 0, agents: {} };
      const agents = { ...today.agents };
      const mine = agents[agentId] || { usd: 0, calls: 0 };
      agents[agentId] = { usd: mine.usd + usd, calls: mine.calls + 1 };
      tx.set(ref, { ...today, usd: today.usd + usd, agents });
    });
    addInto(total, { usd, agents: { [agentId]: { usd, calls: 1 } } });
    await warnIfNeeded(before, total.usd);
  } catch (error) {
    console.error("⚠️  Could not record token usage:", error.message);
  }
}

async function warnIfNeeded(before, after) {
  const limit = monthlyLimit();
  for (const share of [1, 0.8]) {
    if (before < limit * share && after >= limit * share) {
      await sendTelegramMessage(
        share === 1
          ? `🛑 وصلنا حد التوكن لهالشهر: ${after.toFixed(2)}$ من ${limit}$. الموظفين وقفوا، وآية وأنا ضلينا شغالين. لرفع الحد: TOKEN_MONTHLY_LIMIT_USD بملف .env.`
          : `⚠️ صرفنا 80% من حد التوكن لهالشهر: ${after.toFixed(2)}$ من ${limit}$. التفاصيل: /tokens`
      );
      return;
    }
  }
}

export async function tokenReport() {
  const { usd, limit, agents } = await tokenSummary();
  const lines = Object.entries(agents)
    .sort((a, b) => b[1].usd - a[1].usd)
    .map(([id, a]) => `- ${id}: ${a.usd.toFixed(2)}$ (${a.calls} مرة)`);
  return `🪙 صرف هالشهر: ${usd.toFixed(2)}$ من ${limit}$ (تقدير)\n${lines.join("\n") || "لسا ما في صرف."}`;
}

/** Access tokens that stop working by themselves. Never reads the token. */
export function expiringConnections(now = Date.now()) {
  return [
    ["LinkedIn", "LINKEDIN_TOKEN_EXPIRES_AT", "node src/linkedin-auth.js"],
    ["Instagram", "INSTAGRAM_TOKEN_EXPIRES_AT", "node src/instagram-auth.js"]
  ]
    .filter(([, name]) => process.env[name])
    .map(([name, env, fix]) => {
      const raw = process.env[env];
      const at = /^\d+$/.test(raw) ? Number(raw) : Date.parse(raw);
      return { name, fix, days: Math.floor((at - now) / 86400000) };
    })
    .filter(c => Number.isFinite(c.days));
}
