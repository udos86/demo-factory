/**
 * Shared contract for ephemeral container execution backends (Docker and Kubernetes).
 */
export const RUNNER_TYPES = { DOCKER: 'docker', KUBERNETES: 'k8s' } as const;

export type RunnerType = (typeof RUNNER_TYPES)[keyof typeof RUNNER_TYPES];

export interface ContainerMount {
  hostPath: string;
  containerPath: string;
  readOnly?: boolean;
}

export interface ContainerRunRequest {
  name: string;
  image: string;
  command: string[];
  env: Record<string, string>;
  workingDir: string;
  mounts: ContainerMount[];
  timeoutSeconds: number;
}

export interface ContainerRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

/** Runs a single ephemeral container to completion (or timeout) and always cleans it up afterward. */
export interface ContainerRunner {
  run(request: ContainerRunRequest): Promise<ContainerRunResult>;
}

/** Normalizes an arbitrary identifier into a DNS-safe lowercase container/Job name (max 63 chars). */
export function sanitizeContainerName(raw: string): string {
  const sanitized = raw.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63).replace(/-+$/g, '');
  if (sanitized.length === 0) {
    throw new Error(`Invalid container name "${raw}"`);
  }
  return sanitized;
}
