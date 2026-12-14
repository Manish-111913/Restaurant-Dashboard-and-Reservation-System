import crypto from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import type { Forecast } from './forecast.js';

/**
 * Optional AI briefing: Claude turns the local forecast into a short staffing and prep
 * briefing for the manager. Only AGGREGATED numbers are sent (counts, percentages,
 * sales totals, item names). No guest names, emails, phone numbers or bill ids.
 */
export interface BriefingInput {
  restaurant: string;
  currency: string;
  window: Forecast['window'];
  trend: Forecast['trend'];
  cancellationRatePercent: number;
  activeTables: number;
  activeWaiters: number;
  thresholdPercent: number;
  services: Array<{
    date: string;
    weekday: string;
    shift: string;
    onBooks: number;
    expectedParties: number;
    expectedCovers: number;
    utilizationPercent: number;
    level: string;
    waitersNeeded: number;
    confidence: string;
  }>;
  totals: Forecast['totals'];
  topItems: Forecast['topItems'];
  ruleBasedSuggestions: string[];
}

export function briefingInput(f: Forecast, currency: string): BriefingInput {
  return {
    restaurant: 'Saffron Table',
    currency,
    window: f.window,
    trend: f.trend,
    cancellationRatePercent: f.cancellationRatePercent,
    activeTables: f.activeTables,
    activeWaiters: f.activeWaiters,
    thresholdPercent: f.thresholdPercent,
    services: f.slots.map((s) => ({
      date: s.date,
      weekday: s.weekday,
      shift: s.shift,
      onBooks: s.onBooks,
      expectedParties: s.expectedParties,
      expectedCovers: s.expectedCovers,
      utilizationPercent: s.utilizationPercent,
      level: s.level,
      waitersNeeded: s.waitersNeeded,
      confidence: s.confidence,
    })),
    totals: f.totals,
    topItems: f.topItems,
    ruleBasedSuggestions: f.recommendations.map((r) => `${r.title}: ${r.detail}`),
  };
}

export const hashInput = (input: BriefingInput) => crypto.createHash('sha256').update(JSON.stringify(input)).digest('hex');

const SYSTEM = `You are the operations analyst for a single restaurant. You receive a JSON forecast produced by the
restaurant's own statistical model for the coming week. Write a briefing for the restaurant manager.

Rules:
- Use only the numbers in the JSON. Do not invent data, events, weather or holidays.
- Lead with the two or three services that need action, then staffing, then kitchen prep, then one line on risk
  (cancellations, low-confidence days).
- Be concrete: name the day and service, the expected parties, and the action.
- Plain text with short "- " bullet lines under three headings: "Watch", "Staffing", "Prep". At most 180 words.`;

export class BriefingRefusedError extends Error {}

/** Calls Claude. The SDK reads ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN from the environment. */
export async function generateBriefing(input: BriefingInput, model: string, client = new Anthropic()): Promise<string> {
  const response = await client.beta.messages.create({
    model,
    max_tokens: 16000,
    // Server-side fallback: if a safety classifier declines, the API retries on a fallback model.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low' },
    system: SYSTEM,
    messages: [{ role: 'user', content: `Forecast JSON:\n${JSON.stringify(input)}` }],
  });
  if (response.stop_reason === 'refusal') throw new BriefingRefusedError('The model declined to write this briefing.');
  const text = response.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .trim();
  if (!text) throw new Error('The model returned no text.');
  return text;
}
