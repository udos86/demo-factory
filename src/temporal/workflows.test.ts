import assert from 'node:assert/strict';
import { execFile as execFileCallback } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { defaultResource, resourceFromAttributes } from '@opentelemetry/resources';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';
import { OpenTelemetryPlugin, type OpenTelemetryPluginOptions } from '@temporalio/interceptors-opentelemetry';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker } from '@temporalio/worker';
import type { ContainerRunRequest, ContainerRunner } from '../runner/interface.ts';
import { createFactoryActivities } from './activities.ts';
import type { implementTaskWorkflow } from './workflows.ts';

const execFile = promisify(execFileCallback);

async function initTempRepo(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'demo-factory-wf-repo-'));
  await execFile('git', ['init', '-b', 'main'], { cwd: dir });
  await execFile('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  await execFile('git', ['config', 'user.name', 'Test User'], { cwd: dir });
  await writeFile(join(dir, 'README.md'), '# Temp Repo\n');
  await execFile('git', ['add', 'README.md'], { cwd: dir });
  await execFile('git', ['commit', '-m', 'chore: initial'], { cwd: dir });
  return dir;
}

describe('implementTaskWorkflow with OpenTelemetryPlugin', () => {
  let testEnv: TestWorkflowEnvironment;

  before(async () => {
    testEnv = await TestWorkflowEnvironment.createLocal();
  });

  after(async () => {
    await testEnv?.teardown();
  });

  it('runs the configured registry agent in an isolated worktree, emits correlated spans, and cleans up when requested', async () => {
    const repoRoot = await initTempRepo();
    const workspacesDir = await mkdtemp(join(tmpdir(), 'demo-factory-wf-ws-'));
    let capturedRequest: ContainerRunRequest | undefined;

    const fakeRunner: ContainerRunner = {
      run: async (request) => {
        capturedRequest = request;
        const stdout = JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1200, cached_input_tokens: 300, output_tokens: 250 } });
        return { exitCode: 0, stdout, stderr: '', timedOut: false, durationMs: 42 };
      },
    };

    const exporter = new InMemorySpanExporter();
    const spanProcessor = new SimpleSpanProcessor({ exporter });
    const resource = defaultResource().merge(resourceFromAttributes({ 'service.name': 'demo-factory-test' }));
    const sdk = new NodeSDK({ resource, spanProcessors: [spanProcessor] });
    sdk.start();

    const otelPlugin = new OpenTelemetryPlugin({
      resource: resource as unknown as OpenTelemetryPluginOptions['resource'],
      spanProcessor: spanProcessor as unknown as OpenTelemetryPluginOptions['spanProcessor'],
    });

    try {
      const taskQueue = 'test-demo-factory-implement';
      const worker = await Worker.create({
        connection: testEnv.nativeConnection,
        taskQueue,
        workflowsPath: fileURLToPath(new URL('./workflows.ts', import.meta.url)),
        activities: createFactoryActivities({ runner: fakeRunner, registryDir: resolve('registry'), env: { OPENAI_API_KEY: 'sk-test-wf' } }),
        plugins: [otelPlugin],
      });

      const result = await worker.runUntil(
        testEnv.client.workflow.execute<typeof implementTaskWorkflow>('implementTaskWorkflow', {
          taskQueue,
          workflowId: `test-implement-${randomUUID()}`,
          args: [{ taskId: 'issue-99', taskPrompt: 'Add unit tests', repoRoot, workspacesDir, cleanupWorktree: true }],
        }),
      );

      assert.equal(result.taskId, 'issue-99');
      assert.equal(result.branch, 'feat/issue-99');
      assert.equal(result.agentRun.agentName, 'implement');
      assert.equal(result.agentRun.harness, 'codex-cli');
      assert.equal(result.agentRun.exitCode, 0);
      assert.deepEqual(result.agentRun.usage, { inputTokens: 1200, cachedInputTokens: 300, outputTokens: 250, reasoningTokens: 0, totalTokens: 1450, turns: 1, costUsd: 0 });
      assert.equal(capturedRequest?.mounts[0]?.hostPath, join(workspacesDir, 'issue-99'));
      assert.equal(capturedRequest?.mounts[0]?.containerPath, '/workspace');
      assert.deepEqual(capturedRequest?.env, { OPENAI_API_KEY: 'sk-test-wf' });
      await assert.rejects(access(join(workspacesDir, 'issue-99')));

      const spans = exporter.getFinishedSpans();
      const workflowSpan = spans.find((span) => span.name === 'RunWorkflow:implementTaskWorkflow');
      const runAgentSpan = spans.find((span) => span.name === 'RunActivity:runAgentInContainer');
      assert.ok(workflowSpan, `Expected RunWorkflow:implementTaskWorkflow span, got: ${spans.map((s) => s.name).join(', ')}`);
      assert.ok(runAgentSpan, `Expected RunActivity:runAgentInContainer span, got: ${spans.map((s) => s.name).join(', ')}`);
      assert.equal(runAgentSpan.spanContext().traceId, workflowSpan.spanContext().traceId);
      assert.equal(runAgentSpan.attributes['factory.task.id'], 'issue-99');
      assert.equal(runAgentSpan.attributes['factory.agent.name'], 'implement');
      assert.equal(runAgentSpan.attributes['factory.agent.harness'], 'codex-cli');
      assert.equal(runAgentSpan.attributes['factory.container.exit_code'], 0);
      assert.equal(runAgentSpan.attributes['factory.usage.input_tokens'], 1200);
      assert.equal(runAgentSpan.attributes['factory.usage.output_tokens'], 250);
      assert.equal(runAgentSpan.attributes['factory.usage.total_tokens'], 1450);
      assert.equal(runAgentSpan.attributes['factory.usage.turns'], 1);
    } finally {
      await sdk.shutdown();
      await rm(repoRoot, { recursive: true, force: true });
      await rm(workspacesDir, { recursive: true, force: true });
    }
  });
});
