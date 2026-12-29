import { randomUUID } from 'node:crypto';
import { Client, Connection } from '@temporalio/client';
import { loadClientConnectConfig } from '@temporalio/envconfig';
import { startTelemetry } from '../telemetry/otel.ts';
import { TASK_QUEUE } from './activities.ts';
import type { dummyWorkflow } from './workflows.ts';

async function run(): Promise<void> {
  const telemetry = startTelemetry({ serviceName: 'software-factory-client' });
  const config = loadClientConnectConfig();
  const connection = await Connection.connect(config.connectionOptions);

  try {
    const client = new Client({
      connection,
      namespace: config.namespace ?? 'default',
      plugins: [telemetry.temporalPlugin],
    });
    const taskName = process.argv[2] ?? 'phase-1-smoke-test';
    const workflowId = `dummy-workflow-${randomUUID()}`;

    const handle = await client.workflow.start<typeof dummyWorkflow>('dummyWorkflow', {
      taskQueue: TASK_QUEUE,
      workflowId,
      args: [{ name: taskName }],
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
