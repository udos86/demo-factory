/**
 * Loads and validates declarative agent definitions from `registry/*.yaml` using Zod.
 */
import { readdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';

/** Supported headless coding CLI harnesses selectable in agent YAML files. */
export const HARNESS_TYPES = ['codex-cli', 'copilot-cli', 'claude-code'] as const;

export type HarnessType = (typeof HARNESS_TYPES)[number];

const nonEmptyTrimmedString = z.string().trim().min(1);

export const agentDefinitionSchema = z.object({
  name: nonEmptyTrimmedString.regex(/^[a-z0-9-]+$/, 'Agent name must be lowercase alphanumeric with hyphens'),
  harness: z.enum(HARNESS_TYPES),
  model: nonEmptyTrimmedString,
  envSecretRef: nonEmptyTrimmedString,
  timeoutSeconds: z.number().int().positive(),
  systemInstructions: nonEmptyTrimmedString,
  image: nonEmptyTrimmedString.optional(),
});

export type AgentDefinition = z.infer<typeof agentDefinitionSchema>;

/** Parses raw YAML text into a validated `AgentDefinition`, throwing with field-level details on failure. */
export function parseAgentDefinition(rawYaml: string, sourceLabel = 'inline'): AgentDefinition {
  let parsed: unknown;
  try {
    parsed = parse(rawYaml);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to parse YAML (${sourceLabel}): ${message}`, { cause: error });
  }

  const result = agentDefinitionSchema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`).join('; ');
    throw new Error(`Invalid agent definition (${sourceLabel}): ${issues}`);
  }

  return result.data;
}

/** Reads and validates a single agent YAML file from disk. */
export async function loadAgentDefinition(filePath: string): Promise<AgentDefinition> {
  const rawYaml = await readFile(filePath, 'utf8');
  return parseAgentDefinition(rawYaml, filePath);
}

/** Loads all `.yaml`/`.yml` files in `registryDir` keyed by agent name; throws on duplicate names. */
export async function loadAgentRegistry(registryDir: string): Promise<Map<string, AgentDefinition>> {
  const entries = await readdir(registryDir, { withFileTypes: true });
  const yamlFiles = entries.filter((entry) => entry.isFile() && ['.yaml', '.yml'].includes(extname(entry.name).toLowerCase())).sort((a, b) => a.name.localeCompare(b.name));

  const registry = new Map<string, AgentDefinition>();
  for (const entry of yamlFiles) {
    const definition = await loadAgentDefinition(join(registryDir, entry.name));
    if (registry.has(definition.name)) {
      throw new Error(`Duplicate agent name "${definition.name}" in ${entry.name}`);
    }
    registry.set(definition.name, definition);
  }

  return registry;
}
