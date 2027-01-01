/**
 * Side-effectful Temporal activities for worktree lifecycle, container execution, and OTEL telemetry.
 */
import { resolve } from 'node:path';
import { metrics, trace } from '@opentelemetry/api';
import { createWorktree, removeWorktree, type WorktreeHandle } from '../git/worktree.ts';
import { buildHarnessInvocation } from '../harnesses/adapters.ts';
import { parseHarnessUsage, type AgentUsageMetrics } from '../harnesses/usage.ts';
import { loadAgentRegistry } from '../registry/loader.ts';
import { DockerContainerRunner } from '../runner/docker-runner.ts';
import { RUNNER_TYPES, type ContainerRunResult, type ContainerRunner, type RunnerType } from '../runner/interface.ts';
import { KubernetesContainerRunner } from '../runner/k8s-runner.ts';

export const TASK_QUEUE = 'demo-factory';

export const ENV_VARS = {
  RUNNER: 'FACTORY_RUNNER',
  K8S_NAMESPACE: 'FACTORY_K8S_NAMESPACE',
  AGENT_IMAGE: 'FACTORY_AGENT_IMAGE',
  TARGET_REPO: 'FACTORY_TARGET_REPO',
  WORKSPACES_DIR: 'FACTORY_WORKSPACES_DIR',
} as const;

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
  usage: AgentUsageMetrics;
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
  defaultWorkspacesDir?: string;
  defaultImage?: string;
  env?: NodeJS.ProcessEnv;
}

const meter = metrics.getMeter('demo-factory');
const agentRunCounter = meter.createCounter('factory.agent.runs', { description: 'Number of containerized agent runs executed' });
const agentDurationHistogram = meter.createHistogram('factory.agent.duration_ms', { description: 'Duration of containerized agent runs in milliseconds', unit: 'ms' });
const agentTokensCounter = meter.createCounter('factory.agent.tokens', { description: 'Total LLM tokens consumed by agent runs' });
const agentTurnsHistogram = meter.createHistogram('factory.agent.turns', { description: 'Number of LLM turns per agent run' });
const agentCostCounter = meter.createCounter('factory.agent.cost_usd', { description: 'Estimated LLM cost in USD across agent runs', unit: 'USD' });

/** Records normalized token, turn, and cost metrics onto the active OTEL span and meter instruments. */
function recordAgentUsageTelemetry(usage: AgentUsageMetrics, baseAttributes: Record<string, string>): void {
  const tokenEntries: Array<[string, number]> = [
    ['input', usage.inputTokens],
    ['cached_input', usage.cachedInputTokens],
    ['output', usage.outputTokens],
    ['reasoning', usage.reasoningTokens],
  ];

  for (const [tokenType, count] of tokenEntries) {
    if (count > 0) {
      agentTokensCounter.add(count, { ...baseAttributes, 'factory.token.type': tokenType });
    }
  }
  if (usage.turns > 0) {
    agentTurnsHistogram.record(usage.turns, baseAttributes);
  }
  if (usage.costUsd > 0) {
    agentCostCounter.add(usage.costUsd, baseAttributes);
  }

  trace.getActiveSpan()?.setAttributes({
    'factory.usage.input_tokens': usage.inputTokens,
    'factory.usage.cached_input_tokens': usage.cachedInputTokens,
    'factory.usage.output_tokens': usage.outputTokens,
    'factory.usage.reasoning_tokens': usage.reasoningTokens,
    'factory.usage.total_tokens': usage.totalTokens,
    'factory.usage.turns': usage.turns,
    'factory.usage.cost_usd': usage.costUsd,
  });
}

/** Selects the container runner from `FACTORY_RUNNER` (`docker` or `k8s`), throwing on unsupported values. */
export function createContainerRunner(env: NodeJS.ProcessEnv = process.env): ContainerRunner {
  const mode = (env[ENV_VARS.RUNNER] ?? RUNNER_TYPES.DOCKER).trim().toLowerCase() as RunnerType;
  switch (mode) {
    case RUNNER_TYPES.DOCKER:
      return new DockerContainerRunner();
    case RUNNER_TYPES.KUBERNETES: {
      const namespace = env[ENV_VARS.K8S_NAMESPACE];
      return new KubernetesContainerRunner(namespace ? { namespace } : {});
    }
    default: {
      const supported = Object.values(RUNNER_TYPES).join(', ');
      throw new Error(`Unsupported ${ENV_VARS.RUNNER} value "${String(mode)}". Expected one of: ${supported}`);
    }
  }
}

/** Builds the Temporal activity bundle with optional dependency overrides for testing; lazily instantiates the container runner. */
export function createFactoryActivities(deps: FactoryActivityDeps = {}) {
  const env = deps.env ?? process.env;
  const registryDir = resolve(deps.registryDir ?? 'registry');
  const defaultRepoRoot = deps.defaultRepoRoot?.trim() || env[ENV_VARS.TARGET_REPO]?.trim();
  const defaultWorkspacesDir = deps.defaultWorkspacesDir?.trim() || env[ENV_VARS.WORKSPACES_DIR]?.trim();
  const defaultImage = deps.defaultImage ?? env[ENV_VARS.AGENT_IMAGE] ?? DEFAULT_AGENT_IMAGE;
  let cachedRunner = deps.runner;

  /** Lazily initializes and caches the configured container runner. */
  function getRunner(): ContainerRunner {
    cachedRunner ??= createContainerRunner(env);
    return cachedRunner;
  }

  /** Activity that creates an isolated Git worktree for a task and records span attributes. */
  async function prepareWorktree(input: PrepareWorktreeInput): Promise<WorktreeHandle> {
    const rawRepoRoot = input.repoRoot?.trim() || defaultRepoRoot;
    if (!rawRepoRoot) {
      throw new Error(`Target repository not configured: set ${ENV_VARS.TARGET_REPO} or pass repoRoot`);
    }

    const repoRoot = resolve(rawRepoRoot);
    const rawWorkspacesDir = input.workspacesDir?.trim() || defaultWorkspacesDir;
    const handle = await createWorktree({ repoRoot, taskId: input.taskId, ...(rawWorkspacesDir ? { workspacesDir: resolve(rawWorkspacesDir) } : {}) });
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

    const usage = parseHarnessUsage(agent.harness, result.stdout);
    const outcome: AgentRunOutcome = { ...result, agentName: agent.name, harness: agent.harness, model: agent.model, usage };
    const status = result.timedOut ? 'timeout' : result.exitCode === 0 ? 'success' : 'failure';
    const metricAttributes = { 'factory.agent.name': agent.name, 'factory.agent.harness': agent.harness, 'factory.agent.model': agent.model };

    trace.getActiveSpan()?.setAttributes({
      'factory.task.id': input.taskId,
      ...metricAttributes,
      'factory.container.exit_code': result.exitCode,
      'factory.container.timed_out': result.timedOut,
    });
    agentRunCounter.add(1, { ...metricAttributes, 'factory.run.status': status });
    agentDurationHistogram.record(result.durationMs, metricAttributes);
    recordAgentUsageTelemetry(usage, metricAttributes);

    return outcome;
  }

  return { prepareWorktree, cleanupWorktree, runAgentInContainer };
}

export type FactoryActivities = ReturnType<typeof createFactoryActivities>;
