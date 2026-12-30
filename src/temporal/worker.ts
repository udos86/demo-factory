/**
 * Temporal Worker entry point. Connects to Temporal, registers factory workflows/activities, and attaches OTEL instrumentation.
 */
import { fileURLToPath } from 'node:url';
import { loadClientConnectConfig } from '@temporalio/envconfig';
import { NativeConnection, Worker } from '@temporalio/worker';
import { startTelemetry } from '../telemetry/otel.ts';
import { TASK_QUEUE, createFactoryActivities } from './activities.ts';

/** Starts telemetry, connects the Temporal worker, and handles graceful shutdown signals. */
async function run(): Promise<void> {
  const telemetry = startTelemetry({ serviceName: 'demo-factory-worker' });
  const config = loadClientConnectConfig();
  const connection = await NativeConnection.connect(config.connectionOptions);

  try {
    const worker = await Worker.create({
      connection,
      namespace: config.namespace ?? 'default',
      taskQueue: TASK_QUEUE,
      workflowsPath: fileURLToPath(new URL('./workflows.ts', import.meta.url)),
      activities: createFactoryActivities(),
      plugins: [telemetry.temporalPlugin],
    });

    const shutdown = () => {
      worker.shutdown();
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);

    const address = config.connectionOptions.address ?? 'localhost:7233';
    console.log(`Temporal worker listening on task queue "${TASK_QUEUE}" (${address})`);
    await worker.run();
  } finally {
    await connection.close();
    await telemetry.shutdown();
  }
}

run().catch((error: unknown) => {
  console.error('Temporal worker failed:', error);
  process.exitCode = 1;
});
