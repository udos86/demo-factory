import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AgentDefinition } from '../registry/loader.ts';
import { buildHarnessInvocation } from './adapters.ts';

function makeAgent(overrides: Partial<AgentDefinition> = {}): AgentDefinition {
  return {
    name: 'implement',
    harness: 'codex-cli',
    model: 'o3-mini',
    envSecretRef: 'openai-key',
    timeoutSeconds: 600,
    systemInstructions: 'You are a Senior TypeScript Developer.',
    ...overrides,
  };
}

describe('harness adapters', () => {
  it('builds codex-cli invocation with --json and OPENAI_API_KEY', () => {
    const agent = makeAgent({ harness: 'codex-cli', model: 'o3-mini', envSecretRef: 'openai-key' });
    const invocation = buildHarnessInvocation(agent, 'Add health check endpoint', { env: { OPENAI_API_KEY: 'sk-test-123' } });

    assert.equal(invocation.command[0], 'codex');
    assert.ok(invocation.command.includes('--json'));
    assert.ok(invocation.command.includes('--model'));
    assert.ok(invocation.command.includes('o3-mini'));
    assert.ok(invocation.command.some((arg) => arg.includes('You are a Senior TypeScript Developer.') && arg.includes('Add health check endpoint')));
    assert.deepEqual(invocation.env, { OPENAI_API_KEY: 'sk-test-123' });
  });

  it('builds claude-code invocation with --output-format json and ANTHROPIC_API_KEY', () => {
    const agent = makeAgent({ harness: 'claude-code', model: 'claude-sonnet-4-5', envSecretRef: 'anthropic-key' });
    const invocation = buildHarnessInvocation(agent, 'Fix null pointer', { env: { ANTHROPIC_KEY: 'sk-ant-456' } });

    assert.equal(invocation.command[0], 'claude');
    assert.ok(invocation.command.includes('--output-format'));
    assert.ok(invocation.command.includes('json'));
    assert.ok(invocation.command.includes('--model'));
    assert.ok(invocation.command.includes('claude-sonnet-4-5'));
    assert.deepEqual(invocation.env, { ANTHROPIC_API_KEY: 'sk-ant-456' });
  });

  it('builds copilot-cli invocation with --output-format json and GITHUB_TOKEN', () => {
    const agent = makeAgent({ harness: 'copilot-cli', model: 'gpt-5', envSecretRef: 'github-token' });
    const invocation = buildHarnessInvocation(agent, 'Refactor parser', { env: { GITHUB_TOKEN: 'ghp_abc' } });

    assert.equal(invocation.command[0], 'copilot');
    assert.ok(invocation.command.includes('--output-format'));
    assert.ok(invocation.command.includes('json'));
    assert.ok(invocation.command.includes('gpt-5'));
    assert.deepEqual(invocation.env, { GITHUB_TOKEN: 'ghp_abc' });
  });

  it('throws when required secret cannot be resolved', () => {
    const agent = makeAgent({ harness: 'codex-cli', envSecretRef: 'openai-key' });

    assert.throws(() => buildHarnessInvocation(agent, 'Do work', { env: {} }), /openai-key.*OPENAI_API_KEY/);
  });

  it('throws when task prompt is empty', () => {
    const agent = makeAgent();

    assert.throws(() => buildHarnessInvocation(agent, '   ', { env: { OPENAI_API_KEY: 'sk-test' } }), /Task prompt must not be empty/);
  });
});
