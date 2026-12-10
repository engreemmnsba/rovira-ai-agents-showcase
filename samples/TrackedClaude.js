// SAMPLE (Rovira AI agents): the only path from code to the Claude API.
// Each call is checked against the budget, sent with automatic prompt caching, and recorded
// under the agent that made it; retired model names fall back to a supported default.

import Anthropic from "@anthropic-ai/sdk";
import { isOutOfBudget, recordUsage } from "../core/TokenBudget.js";

/**
 * The only way code here should talk to Claude: every call is checked against
 * the monthly limit and recorded under the employee who made it.
 */
export const DEFAULT_MODEL = "claude-sonnet-5-5";

// Shut down by Anthropic. An old ANTHROPIC_MODEL in .env must not take Aya down.
const RETIRED = /^claude-(3|sonnet-4-5|sonnet-4-2025|opus-4-2025)/;

export function resolveModel(model = process.env.ANTHROPIC_MODEL) {
  if (!model) return DEFAULT_MODEL;
  if (!RETIRED.test(model)) return model;
  console.warn(`⚠️  Model "${model}" is retired — using ${DEFAULT_MODEL}.`);
  return DEFAULT_MODEL;
}

export function claudeFor(agentId, client = null) {
  return {
    messages: {
      async create(params) {
        if (await isOutOfBudget(agentId)) throw new Error("وصلنا حد التوكن لهالشهر.");
        client ??= new Anthropic();
        // Automatic prompt caching: repeated instructions, tools and earlier turns cost a tenth.
        const response = await client.messages.create({ cache_control: { type: "ephemeral" }, ...params, model: resolveModel(params.model) });
        await recordUsage(agentId, response.model || resolveModel(params.model), response.usage);
        return response;
      }
    }
  };
}

/**
 * Short drafting jobs: answer directly. Sonnet 5.5 thinks first by default and
 * "between_tools" is how it is switched off there; other models don't know it.
 */
export const directAnswer = () =>
  resolveModel().startsWith("claude-sonnet-5-5") ? { thinking: { type: "between_tools" }, output_config: { effort: "medium" } } : {};

/** Responses may start with other blocks, so never read content[0]. */
export function textOf(response) {
  const text = response.content.filter(b => b.type === "text").map(b => b.text).join("").trim();
  if (!text) throw new Error(`Claude returned no text (${response.stop_reason}).`);
  return text;
}
