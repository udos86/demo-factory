/**
 * Thin adapter translating an `AgentDefinition` into a headless CLI command and provider secret env vars.
 */
import type { AgentDefinition, HarnessType } from '../registry/loader.ts';

export interface HarnessInvocation {
  command: string[];
  env: Record<string, string>;
}

export interface HarnessBuildOptions {
  env?: NodeJS.ProcessEnv;
}

interface HarnessSpec {
  envVar: string;
  buildCommand: (model: string, prompt: string) => string[];
}

const HARNESS_SPECS: Record<HarnessType, HarnessSpec> = {
  'codex-cli': {
    envVar: 'OPENAI_API_KEY',
    buildCommand: (model, prompt) => ['codex', 'exec', '--json', '--model', model, '--full-auto', prompt],
  },
  'claude-code': {
    envVar: 'ANTHROPIC_API_KEY',
    buildCommand: (model, prompt) => ['claude', '-p', prompt, '--output-format', 'json', '--model', model, '--dangerously-skip-permissions'],
  },
  'copilot-cli': {
    envVar: 'GITHUB_TOKEN',
    buildCommand: (model, prompt) => ['copilot', '--model', model, '-p', prompt, '--output-format', 'json', '--allow-all-tools'],
  },
};

/** Converts a kebab/slug secret ref (e.g. `openai-key`) into an `UPPER_SNAKE_CASE` env var name. */
function normalizeSecretRefToEnvVar(secretRef: string): string {
  return secretRef.trim().replace(/[^a-zA-Z0-9]+/g, '_').toUpperCase();
}

/** Looks up the secret by normalized ref name first, then falls back to the harness's standard env var. */
function resolveSecretValue(secretRef: string, standardEnvVar: string, env: NodeJS.ProcessEnv): string {
  const refEnvVar = normalizeSecretRefToEnvVar(secretRef);
  const candidates = [refEnvVar, standardEnvVar];

  for (const key of candidates) {
    const value = env[key]?.trim();
    if (value && value.length > 0) {
      return value;
    }
  }

  throw new Error(`Missing secret for ref "${secretRef}": set ${refEnvVar} or ${standardEnvVar}`);
}

/**
 * Builds the container command and env map for an agent run.
 * Resolves `envSecretRef` from `options.env` (normalized to UPPER_SNAKE_CASE) before falling back to the harness's standard API key var.
 */
export function buildHarnessInvocation(agent: AgentDefinition, taskPrompt: string, options: HarnessBuildOptions = {}): HarnessInvocation {
  const trimmedTask = taskPrompt.trim();
  if (trimmedTask.length === 0) {
    throw new Error('Task prompt must not be empty');
  }

  const spec = HARNESS_SPECS[agent.harness];
  const envSource = options.env ?? process.env;
  const secretValue = resolveSecretValue(agent.envSecretRef, spec.envVar, envSource);
  const combinedPrompt = `${agent.systemInstructions}\n\nTask:\n${trimmedTask}`;

  return {
    command: spec.buildCommand(agent.model, combinedPrompt),
    env: { [spec.envVar]: secretValue },
  };
}
