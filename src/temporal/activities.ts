import { metrics, trace } from '@opentelemetry/api';

export const TASK_QUEUE = 'software-factory';

export interface DummyTaskInput {
  name: string;
}

export interface DummyTaskResult {
  taskName: string;
  message: string;
}

const taskRunCounter = metrics.getMeter('software-factory').createCounter('factory.dummy_task.runs', { description: 'Number of dummy Phase 1 tasks executed' });

export async function executeDummyTask(input: DummyTaskInput): Promise<DummyTaskResult> {
  const taskName = input.name.trim();
  if (taskName.length === 0) {
    throw new Error('Task name must not be empty');
  }

  trace.getActiveSpan()?.setAttributes({ 'factory.task.name': taskName, 'factory.phase': 'phase-1' });
  taskRunCounter.add(1, { 'factory.phase': 'phase-1' });

  return { taskName, message: `Factory Phase 1 task completed for ${taskName}` };
}
