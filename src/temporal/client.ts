/**
 * Temporal Client CLI entry point for triggering `implementTaskWorkflow` (`npm run client -- <taskId> <taskPrompt>`).
 */
import { randomUUID } from 'node:crypto';
import { Client, Connection } from '@temporalio/client';
import { loadClientConnectConfig } from '@temporalio/envconfig';
import { startTelemetry } from '../telemetry/otel.ts';
import { TASK_QUEUE } from './activities.ts';
import type { implementTaskWorkflow } from './workflows.ts';

/** Parses CLI arguments, starts `implementTaskWorkflow`, and prints the workflow result. */
async function run(): Promise<void> {
  const [taskId, ...promptParts] = process.argv.slice(2);
  const taskPrompt = promptParts.join(' ').trim();
  if (!taskId || taskPrompt.length === 0) {
    throw new Error('Usage: npm run client -- <taskId> <taskPrompt>');
  }

  const telemetry = startTelemetry({ serviceName: 'demo-factory-client' });
  const config = loadClientConnectConfig();
  const connection = await Connection.connect(config.connectionOptions);

  try {
    const client = new Client({
      connection,
      namespace: config.namespace ?? 'default',
      plugins: [telemetry.temporalPlugin],
    });

    const workflowId = `implement-${taskId}-${randomUUID()}`;
    const handle = await client.workflow.start<typeof implementTaskWorkflow>('implementTaskWorkflow', {
      taskQueue: TASK_QUEUE,
      workflowId,
      args: [{ taskId, taskPrompt }],
    });
    console.log(`Started workflow ${handle.workflowId}`);
    const result = await handle.result();
    console.log(`Workflow ${workflowId} completed:`, result);
  } finally {
    await connection.close();
    await telemetry.shutdown();
  }
}

run().catch((error: unknown) => {
  console.error('Failed to trigger workflow:', error);
  process.exitCode = 1;
});
