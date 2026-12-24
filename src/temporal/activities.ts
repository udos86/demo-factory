import { SpanStatusCode, metrics, trace, type Tracer } from '@opentelemetry/api';

export const TASK_QUEUE = 'software-factory';

export interface DummyTaskInput {
  name: string;
}

export interface DummyTaskResult {
  taskName: string;
  message: string;
}

const taskRunCounter = metrics.getMeter('software-factory').createCounter('factory.dummy_task.runs', { description: 'Number of dummy Phase 1 tasks executed' });

export async function executeDummyTask(input: DummyTaskInput, tracer: Tracer = trace.getTracer('software-factory')): Promise<DummyTaskResult> {
  return tracer.startActiveSpan('factory.dummy_task', async (span) => {
    try {
      const taskName = input.name.trim();
      if (taskName.length === 0) {
        throw new Error('Task name must not be empty');
      }

      span.setAttributes({ 'factory.task.name': taskName, 'factory.phase': 'phase-1' });
      taskRunCounter.add(1, { 'factory.phase': 'phase-1' });

      const result: DummyTaskResult = { taskName, message: `Factory Phase 1 task completed for ${taskName}` };
      span.setStatus({ code: SpanStatusCode.OK });
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      span.recordException(error instanceof Error ? error : new Error(message));
      span.setStatus({ code: SpanStatusCode.ERROR, message });
      throw error;
    } finally {
      span.end();
    }
  });
}
