import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { defaultResource, resourceFromAttributes } from '@opentelemetry/resources';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';
import { OpenTelemetryPlugin, type OpenTelemetryPluginOptions } from '@temporalio/interceptors-opentelemetry';
import { TestWorkflowEnvironment } from '@temporalio/testing';
import { Worker } from '@temporalio/worker';
import { executeDummyTask } from './activities.ts';
import type { dummyWorkflow } from './workflows.ts';

describe('dummy Temporal activity', () => {
  it('completes a valid dummy task', async () => {
    const result = await executeDummyTask({ name: 'phase-1' });

    assert.deepEqual(result, { taskName: 'phase-1', message: 'Factory Phase 1 task completed for phase-1' });
  });

  it('rejects empty task names', async () => {
    await assert.rejects(executeDummyTask({ name: '   ' }), /Task name must not be empty/);
  });
});

describe('dummy Temporal workflow with OpenTelemetryPlugin', () => {
  let testEnv: TestWorkflowEnvironment;

  before(async () => {
    testEnv = await TestWorkflowEnvironment.createLocal();
  });

  after(async () => {
    await testEnv?.teardown();
  });

  it('executes dummyWorkflow and emits correlated workflow and activity spans', async () => {
    const exporter = new InMemorySpanExporter();
    const spanProcessor = new SimpleSpanProcessor({ exporter });
    const resource = defaultResource().merge(resourceFromAttributes({ 'service.name': 'software-factory-test' }));
    const sdk = new NodeSDK({ resource, spanProcessors: [spanProcessor] });
    sdk.start();

    const otelPlugin = new OpenTelemetryPlugin({
      resource: resource as unknown as OpenTelemetryPluginOptions['resource'],
      spanProcessor: spanProcessor as unknown as OpenTelemetryPluginOptions['spanProcessor'],
    });

    try {
      const taskQueue = 'test-software-factory';
      const worker = await Worker.create({
        connection: testEnv.nativeConnection,
        taskQueue,
        workflowsPath: fileURLToPath(new URL('./workflows.ts', import.meta.url)),
        activities: { executeDummyTask },
        plugins: [otelPlugin],
      });

      const result = await worker.runUntil(
        testEnv.client.workflow.execute<typeof dummyWorkflow>('dummyWorkflow', {
          taskQueue,
          workflowId: `test-dummy-workflow-${randomUUID()}`,
          args: [{ name: 'hello-factory' }],
        }),
      );

      assert.deepEqual(result, { taskName: 'hello-factory', message: 'Factory Phase 1 task completed for hello-factory' });

      const spans = exporter.getFinishedSpans();
      const activitySpan = spans.find((span) => span.name === 'RunActivity:executeDummyTask');
      assert.ok(activitySpan, `Expected RunActivity:executeDummyTask span, got: ${spans.map((s) => s.name).join(', ')}`);
      assert.equal(activitySpan.attributes['factory.task.name'], 'hello-factory');
      assert.equal(activitySpan.attributes['factory.phase'], 'phase-1');
    } finally {
      await sdk.shutdown();
    }
  });
});
