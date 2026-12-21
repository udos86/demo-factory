# AGENTS.md

## Project Context
This is a local **Demo Software Factory** built for learning and experimenting with event-driven, containerized coding agents.
For the full target architecture, design decisions, and 4-phase roadmap, see `docs/ARCHITECTURE.md`.

## Tech Stack & Runtime
- **Runtime:** Node.js 26+ (ESM `"type": "module"`, native TypeScript with no build step).
- **Testing:** `node:test` and `node:assert`.
- **Orchestration:** Temporal (`@temporalio/*`) for durable execution and inter-agent signaling.
- **Container Execution:** Abstracted via `ContainerRunner` (`dockerode` for fast local iteration, `@kubernetes/client-node` for ephemeral K8s Jobs).
- **Registry:** Declarative agent definitions in `registry/*.yaml`, strictly validated with `zod`.
- **Telemetry:** OpenTelemetry (`@opentelemetry/*`) -> local Grafana `otel-lgtm`.

## Architecture Rules (Strictly Enforced)
1. **No Heavy Agent Frameworks:** Do not introduce dependencies like LangChain, Mastra, or Vercel AI Harness SDK. Coding CLIs are invoked headless inside containers via our thin custom adapter layer (`src/harnesses/adapters.ts`).
2. **Ephemeral Containers:** Agent containers must be destroyed immediately after each task (no long-running agent containers).
3. **Isolated Worktrees:** Every issue workflow operates exclusively in its own Git worktree mounted into the container—never directly on `main`.
4. **Strict Layer Separation:**
   - `src/temporal/workflows.ts` must remain deterministic (no direct I/O, no `fs`, no network calls).
   - All side effects (Git, GitHub, container lifecycle) belong in `src/temporal/activities.ts`.

## Coding & Workflow Conventions
- Prefer simple, explicit code over premature abstraction.
- Prefer strategic implementations over tactical, short-term fixes.
- Prefer deep modules that hide complexity behind a simple interface.
- Prefer general purpose implementations over highly specific ones.
- Avoid complexity introduced by special cases with improbable runtime relevance.
- Avoid code that raises shotgun surgery.
- Do not add line breaks between function arguments.
- Follow strict **TDD (test-first)** for all core logic—registry loading/validation, harness adapters, worktree helpers, and Temporal workflows. For pure infrastructure config (`docker-compose.yml`, Dockerfiles, `otel.ts`), verify via smoke tests instead of mocked unit tests.
- Use **Conventional Commits** (`feat:`, `fix:`, `docs:`, `chore:`).
- Do not add new dependencies without a clear justification.
- Before working on a specific phase, review its scope and acceptance criteria in `docs/ARCHITECTURE.md`.