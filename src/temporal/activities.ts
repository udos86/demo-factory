/**
 * Side-effectful Temporal activities for worktree lifecycle, container execution, and OTEL telemetry.
 */
import { resolve } from 'node:path';
import { metrics, trace } from '@opentelemetry/api';
import { createWorktree, removeWorktree, type WorktreeHandle } from '../git/worktree.ts';
import { buildHarnessInvocation } from '../harnesses/adapters.ts';
import { loadAgentRegistry } from '../registry/loader.ts';
import { DockerContainerRunner } from '../runner/docker-runner.ts';
import type { ContainerRunResult, ContainerRunner } from '../runner/interface.ts';
import { KubernetesContainerRunner } from '../runner/k8s-runner.ts';

export const TASK_QUEUE = 'demo-factory';

const DEFAULT_AGENT_IMAGE = 'demo-factory-agent:latest';
const CONTAINER_WORKSPACE_DIR = '/workspace';

export interface ImplementTaskInput {
  taskId: string;
  taskPrompt: string;
  agentName?: string;
  repoRoot?: string;
  workspacesDir?: string;
  cleanupWorktree?: boolean;
}

export interface PrepareWorktreeInput {
  taskId: string;
  repoRoot?: string;
  workspacesDir?: string;
}

export interface RunAgentInContainerInput {
  agentName: string;
  taskId: string;
  taskPrompt: string;
  worktreePath: string;
}

export interface AgentRunOutcome extends ContainerRunResult {
  agentName: string;
  harness: string;
  model: string;
}

export interface ImplementTaskResult {
  taskId: string;
  branch: string;
  worktreePath: string;
  agentRun: AgentRunOutcome;
}

export interface FactoryActivityDeps {
  runner?: ContainerRunner;
  registryDir?: string;
  defaultRepoRoot?: string;
  defaultImage?: string;
  env?: NodeJS.ProcessEnv;
}

const meter = metrics.getMeter('demo-factory');
const agentRunCounter = meter.createCounter('factory.agent.runs', { description: 'Number of containerized agent runs executed' });
const agentDurationHistogram = meter.createHistogram('factory.agent.duration_ms', { description: 'Duration of containerized agent runs in milliseconds', unit: 'ms' });

/** Selects `KubernetesContainerRunner` when `FACTORY_RUNNER=k8s|kubernetes`, otherwise defaults to `DockerContainerRunner`. */
export function createContainerRunner(env: NodeJS.ProcessEnv = process.env): ContainerRunner {
  const mode = (env['FACTORY_RUNNER'] ?? 'docker').toLowerCase();
  if (mode === 'k8s' || mode === 'kubernetes') {
    const namespace = env['FACTORY_K8S_NAMESPACE'];
    return new KubernetesContainerRunner(namespace ? { namespace } : {});
  }
  return new DockerContainerRunner();
}

/** Builds the Temporal activity bundle with optional dependency overrides for testing; lazily instantiates the container runner. */
export function createFactoryActivities(deps: FactoryActivityDeps = {}) {
  const registryDir = resolve(deps.registryDir ?? 'registry');
  const defaultRepoRoot = resolve(deps.defaultRepoRoot ?? process.cwd());
  const defaultImage = deps.defaultImage ?? deps.env?.['FACTORY_AGENT_IMAGE'] ?? process.env['FACTORY_AGENT_IMAGE'] ?? DEFAULT_AGENT_IMAGE;
  const env = deps.env ?? process.env;
  let cachedRunner = deps.runner;

  /** Lazily initializes and caches the configured container runner. */
  function getRunner(): ContainerRunner {
    cachedRunner ??= createContainerRunner(env);
    return cachedRunner;
  }

  /** Activity that creates an isolated Git worktree for a task and records span attributes. */
  async function prepareWorktree(input: PrepareWorktreeInput): Promise<WorktreeHandle> {
    const repoRoot = input.repoRoot ? resolve(input.repoRoot) : defaultRepoRoot;
    const handle = await createWorktree({ repoRoot, taskId: input.taskId, ...(input.workspacesDir ? { workspacesDir: input.workspacesDir } : {}) });
    trace.getActiveSpan()?.setAttributes({ 'factory.task.id': input.taskId, 'factory.worktree.branch': handle.branch, 'factory.worktree.path': handle.path });
    return handle;
  }

  /** Activity that removes a task's Git worktree and optionally its branch. */
  async function cleanupWorktree(handle: WorktreeHandle, deleteBranch = false): Promise<void> {
    await removeWorktree(handle, { deleteBranch });
  }

  /** Activity that loads the agent definition, runs its CLI in an ephemeral container, and records OTEL telemetry. */
  async function runAgentInContainer(input: RunAgentInContainerInput): Promise<AgentRunOutcome> {
    const registry = await loadAgentRegistry(registryDir);
    const agent = registry.get(input.agentName);
    if (!agent) {
      throw new Error(`Unknown agent "${input.agentName}" in registry (${registryDir})`);
    }

    const invocation = buildHarnessInvocation(agent, input.taskPrompt, { env });
    const result = await getRunner().run({
      name: `agent-${agent.name}-${input.taskId}`,
      image: agent.image ?? defaultImage,
      command: invocation.command,
      env: invocation.env,
      workingDir: CONTAINER_WORKSPACE_DIR,
      mounts: [{ hostPath: input.worktreePath, containerPath: CONTAINER_WORKSPACE_DIR }],
      timeoutSeconds: agent.timeoutSeconds,
    });

    const outcome: AgentRunOutcome = { ...result, agentName: agent.name, harness: agent.harness, model: agent.model };
    const status = result.timedOut ? 'timeout' : result.exitCode === 0 ? 'success' : 'failure';

    trace.getActiveSpan()?.setAttributes({
      'factory.task.id': input.taskId,
      'factory.agent.name': agent.name,
      'factory.agent.harness': agent.harness,
      'factory.agent.model': agent.model,
      'factory.container.exit_code': result.exitCode,
      'factory.container.timed_out': result.timedOut,
    });
    agentRunCounter.add(1, { 'factory.agent.name': agent.name, 'factory.agent.harness': agent.harness, 'factory.run.status': status });
    agentDurationHistogram.record(result.durationMs, { 'factory.agent.name': agent.name, 'factory.agent.harness': agent.harness });

    return outcome;
  }

  return { prepareWorktree, cleanupWorktree, runAgentInContainer };
}

export type FactoryActivities = ReturnType<typeof createFactoryActivities>;
