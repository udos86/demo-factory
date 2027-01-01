/**
 * Parses structured JSON/JSONL stdout from headless coding CLIs into normalized token, turn, and cost metrics.
 */
import type { HarnessType } from '../registry/loader.ts';

export interface AgentUsageMetrics {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  turns: number;
  costUsd: number;
}

type UsageParser = (stdout: string) => AgentUsageMetrics;

/** Creates a zero-initialized `AgentUsageMetrics` object. */
function emptyUsage(): AgentUsageMetrics {
  return { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0, totalTokens: 0, turns: 0, costUsd: 0 };
}

/** Reads a finite non-negative number from an unknown record field, defaulting to `0`. */
function readNumber(record: Record<string, unknown>, ...keys: string[]): number {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      return value;
    }
  }
  return 0;
}

/** Safely parses a JSON object from a single line or document, returning undefined on non-object/invalid JSON. */
function tryParseJsonObject(raw: string): Record<string, unknown> | undefined {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** Extracts JSON objects from either a single JSON document or newline-delimited JSONL stdout. */
function parseJsonObjects(stdout: string): Record<string, unknown>[] {
  const whole = tryParseJsonObject(stdout);
  if (whole) {
    return [whole];
  }

  const objects: Record<string, unknown>[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const parsed = tryParseJsonObject(line);
    if (parsed) {
      objects.push(parsed);
    }
  }
  return objects;
}

/** Extracts a nested `usage` record if present on a JSON payload. */
function getUsageRecord(payload: Record<string, unknown>): Record<string, unknown> | undefined {
  const raw = payload['usage'];
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : undefined;
}

/** Aggregates token counts and turn count across `codex exec --json` JSONL `turn.completed` events. */
function parseCodexUsage(stdout: string): AgentUsageMetrics {
  const usage = emptyUsage();

  for (const event of parseJsonObjects(stdout)) {
    if (event['type'] !== 'turn.completed') {
      continue;
    }
    const usageObj = getUsageRecord(event);
    if (!usageObj) {
      continue;
    }
    usage.inputTokens += readNumber(usageObj, 'input_tokens');
    usage.cachedInputTokens += readNumber(usageObj, 'cached_input_tokens');
    usage.outputTokens += readNumber(usageObj, 'output_tokens');
    usage.reasoningTokens += readNumber(usageObj, 'reasoning_tokens');
    usage.turns += 1;
  }

  usage.totalTokens = usage.inputTokens + usage.outputTokens;
  return usage;
}

/** Extracts token usage, turn count, and cost from `claude -p --output-format json` or `copilot --output-format json`. */
function parseSummaryJsonUsage(stdout: string): AgentUsageMetrics {
  const objects = parseJsonObjects(stdout);

  for (let i = objects.length - 1; i >= 0; i -= 1) {
    const payload = objects[i];
    if (!payload) {
      continue;
    }
    const usageObj = getUsageRecord(payload);
    const inputTokens = usageObj ? readNumber(usageObj, 'input_tokens', 'prompt_tokens') : 0;
    const cachedInputTokens = usageObj ? readNumber(usageObj, 'cache_read_input_tokens', 'cached_input_tokens') : 0;
    const outputTokens = usageObj ? readNumber(usageObj, 'output_tokens', 'completion_tokens') : 0;
    const reasoningTokens = usageObj ? readNumber(usageObj, 'reasoning_tokens') : 0;
    const turns = readNumber(payload, 'num_turns', 'turns');
    const costUsd = readNumber(payload, 'total_cost_usd', 'cost_usd');
    const totalTokens = inputTokens + outputTokens;

    if (totalTokens > 0 || cachedInputTokens > 0 || reasoningTokens > 0 || turns > 0 || costUsd > 0) {
      return { inputTokens, cachedInputTokens, outputTokens, reasoningTokens, totalTokens, turns, costUsd };
    }
  }

  return emptyUsage();
}

const USAGE_PARSERS: Record<HarnessType, UsageParser> = {
  'codex-cli': parseCodexUsage,
  'claude-code': parseSummaryJsonUsage,
  'copilot-cli': parseSummaryJsonUsage,
};

/** Parses normalized token, turn, and cost metrics from a harness's structured stdout (zeroed when unavailable). */
export function parseHarnessUsage(harness: HarnessType, stdout: string): AgentUsageMetrics {
  return USAGE_PARSERS[harness](stdout);
}
