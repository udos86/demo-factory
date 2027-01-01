import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseHarnessUsage } from './usage.ts';

describe('parseHarnessUsage', () => {
  it('aggregates turn.completed token usage from codex-cli JSONL output', () => {
    const stdout = [
      'non-json diagnostic line',
      JSON.stringify({ type: 'thread.started', thread_id: 't1' }),
      JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 200, reasoning_tokens: 50 } }),
      JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 500, cached_input_tokens: 100, output_tokens: 100 } }),
    ].join('\n');

    const usage = parseHarnessUsage('codex-cli', stdout);

    assert.deepEqual(usage, {
      inputTokens: 1500,
      cachedInputTokens: 500,
      outputTokens: 300,
      reasoningTokens: 50,
      totalTokens: 1800,
      turns: 2,
      costUsd: 0,
    });
  });

  it('extracts usage, turns, and cost from claude-code JSON output', () => {
    const stdout = JSON.stringify({
      type: 'result',
      result: 'Done',
      num_turns: 3,
      total_cost_usd: 0.042,
      usage: { input_tokens: 2400, cache_read_input_tokens: 1200, output_tokens: 600 },
    });

    const usage = parseHarnessUsage('claude-code', stdout);

    assert.deepEqual(usage, {
      inputTokens: 2400,
      cachedInputTokens: 1200,
      outputTokens: 600,
      reasoningTokens: 0,
      totalTokens: 3000,
      turns: 3,
      costUsd: 0.042,
    });
  });

  it('extracts optional usage from copilot-cli JSON output and returns zeroed metrics when absent', () => {
    const withUsage = JSON.stringify({ result: 'ok', usage: { prompt_tokens: 800, completion_tokens: 150 } });
    assert.deepEqual(parseHarnessUsage('copilot-cli', withUsage), {
      inputTokens: 800,
      cachedInputTokens: 0,
      outputTokens: 150,
      reasoningTokens: 0,
      totalTokens: 950,
      turns: 0,
      costUsd: 0,
    });

    const zeroed = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0, totalTokens: 0, turns: 0, costUsd: 0 };
    assert.deepEqual(parseHarnessUsage('copilot-cli', JSON.stringify({ result: 'ok' })), zeroed);
    assert.deepEqual(parseHarnessUsage('codex-cli', 'plain text output without json'), zeroed);
  });
});
