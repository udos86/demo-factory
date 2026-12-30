import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { loadAgentDefinition, loadAgentRegistry, parseAgentDefinition } from './loader.ts';

describe('agent registry loader', () => {
  it('parses a valid agent definition YAML', () => {
    const yaml = `
name: implement
harness: codex-cli
model: o3-mini
envSecretRef: openai-key
timeoutSeconds: 600
systemInstructions: |
  You are a Senior TypeScript Developer.
`;

    const agent = parseAgentDefinition(yaml);

    assert.equal(agent.name, 'implement');
    assert.equal(agent.harness, 'codex-cli');
    assert.equal(agent.model, 'o3-mini');
    assert.equal(agent.envSecretRef, 'openai-key');
    assert.equal(agent.timeoutSeconds, 600);
    assert.equal(agent.systemInstructions, 'You are a Senior TypeScript Developer.');
  });

  it('loads the repository registry/implement.yaml file', async () => {
    const agent = await loadAgentDefinition(resolve('registry/implement.yaml'));

    assert.equal(agent.name, 'implement');
    assert.equal(agent.harness, 'codex-cli');
    assert.ok(agent.timeoutSeconds > 0);
    assert.ok(agent.systemInstructions.length > 0);
  });

  it('rejects unsupported harness types', () => {
    const yaml = `
name: implement
harness: unknown-cli
model: o3-mini
envSecretRef: openai-key
timeoutSeconds: 600
systemInstructions: Do the task.
`;

    assert.throws(() => parseAgentDefinition(yaml), /harness/i);
  });

  it('rejects non-positive or non-integer timeoutSeconds', () => {
    const zeroTimeout = `
name: implement
harness: codex-cli
model: o3-mini
envSecretRef: openai-key
timeoutSeconds: 0
systemInstructions: Do the task.
`;
    const floatTimeout = `
name: implement
harness: codex-cli
model: o3-mini
envSecretRef: openai-key
timeoutSeconds: 12.5
systemInstructions: Do the task.
`;

    assert.throws(() => parseAgentDefinition(zeroTimeout), /timeoutSeconds/i);
    assert.throws(() => parseAgentDefinition(floatTimeout), /timeoutSeconds/i);
  });

  it('rejects missing required fields', () => {
    const yaml = `
name: implement
harness: claude-code
`;

    assert.throws(() => parseAgentDefinition(yaml), /Invalid agent definition/i);
  });

  it('loads all YAML files from a registry directory and ignores non-YAML files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'demo-factory-registry-'));
    try {
      await writeFile(join(dir, 'implement.yaml'), 'name: implement\nharness: codex-cli\nmodel: o3-mini\nenvSecretRef: openai-key\ntimeoutSeconds: 600\nsystemInstructions: Implement.\n');
      await writeFile(join(dir, 'review.yml'), 'name: review\nharness: claude-code\nmodel: claude-sonnet-4-5\nenvSecretRef: anthropic-key\ntimeoutSeconds: 300\nsystemInstructions: Review.\n');
      await writeFile(join(dir, 'README.md'), '# Ignored');

      const registry = await loadAgentRegistry(dir);

      assert.equal(registry.size, 2);
      assert.equal(registry.get('implement')?.harness, 'codex-cli');
      assert.equal(registry.get('review')?.harness, 'claude-code');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('rejects duplicate agent names in a registry directory', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'demo-factory-registry-dup-'));
    try {
      const content = 'name: implement\nharness: codex-cli\nmodel: o3-mini\nenvSecretRef: openai-key\ntimeoutSeconds: 600\nsystemInstructions: Implement.\n';
      await writeFile(join(dir, 'a.yaml'), content);
      await writeFile(join(dir, 'b.yaml'), content);

      await assert.rejects(loadAgentRegistry(dir), /Duplicate agent name "implement"/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
