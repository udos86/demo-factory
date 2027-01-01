# Demo Software Factory – Architecture & Learning Roadmap

## 1. Vision & Target Architecture
The **Demo Software Factory** is a local, distributed system where specialized coding agents (e.g., Plan, Implement, Review) autonomously process tasks sourced from GitHub Issues.

**Core Pillars:**
- **Declarative Agent Registry:** All agents (system instructions, harness, model, timeouts, secret references) are defined centrally as YAML files.
- **Ephemeral Containers:** Each agent run spawns a fresh, isolated container with access to the target repository via filesystem mount (Git worktree) and is torn down immediately upon completion.
- **Single-Node Kubernetes:** Agent containers are managed as short-lived Kubernetes Jobs (abstracted behind a `ContainerRunner` interface so local `dockerode` can be used for rapid prototyping).
- **Durable Execution & Events (Temporal):** Workflows survive crashes, handle retries/timeouts, and coordinate agents via signals (e.g., implementation complete -> trigger review -> loop back to implementer on feedback).
- **Observability (OpenTelemetry & Grafana):** The factory is a living system. Traces, runtimes, success rates, and active jobs stream via OTEL into a local Grafana instance (`otel-lgtm`).
- **GitHub Integration:** GitHub Issues (polled via a Temporal Schedule for the `factory:ready` label) serve as the entry channel; workflow outputs land in a local Git worktree or a Pull Request.

---

## 2. Key Architectural Decisions

### Custom Harness Adapter Instead of a Heavy SDK
Coding agents (e.g., Copilot CLI, Claude Code, Codex CLI, Antigravity CLI) run **headless** inside containers. Rather than adopting a heavy agent or harness framework, a thin `HarnessAdapter` (`src/harnesses/adapters.ts`) translates the declarative registry config directly into the appropriate CLI command and required environment variables (`OPENAI_API_KEY`, `GEMINI_API_KEY`, `GITHUB_TOKEN`).

Example `registry/implement.yaml`:
```yaml
name: implement
harness: codex-cli # Swappable: copilot-cli | claude-code | antigravity-cli
model: o3-mini
envSecretRef: openai-key
timeoutSeconds: 600
systemInstructions: |
  You are a Senior TypeScript Developer. Resolve the given GitHub Issue inside the mounted worktree.
```

### ContainerRunner Abstraction (`dockerode` -> Kubernetes)
To start locally with minimal friction while maintaining a clean path to Kubernetes, a `ContainerRunner` interface encapsulates starting, monitoring, and cleaning up containers:
- `docker-runner.ts` (`dockerode`): Fast local onboarding directly against the Docker socket.
- `k8s-runner.ts` (`@kubernetes/client-node`): Creates ephemeral Kubernetes Jobs with `ttlSecondsAfterFinished: 0` and `activeDeadlineSeconds`.

### Worktree & Cost Guardrails
- **Git Worktrees:** Each issue gets a dedicated worktree (`git worktree add ../workspaces/issue-<id> -b feat/issue-<id>`) mounted into the agent container.
- **Hard Timeouts:** Every container run enforces a strict timeout to prevent infinite loops and runaway token spend.

### Multi-Model Planning & Review (Fan-Out / Fan-In)
To reduce single-model blind spots without causing endless debate loops, planning and code review use a bounded **Fan-Out / Fan-In** pattern orchestrated via `Promise.all()` in Temporal:
1. **Fan-Out (Parallel):** Two agents using different models/harnesses (e.g., `architect-claude.yaml` and `architect-openai.yaml`) mount the worktree **read-only** and independently produce a plan.
2. **Fan-In (Synthesizer):** A third agent compares both plans, resolves contradictions, and produces a unified plan. The plan is posted as a comment on the GitHub Issue (never committed to Git history) and passed to the Implementer via prompt or a read-only mount outside the repo (e.g. `/run/plan.md`).
3. **Optional Human-in-the-Loop:** If the Synthesizer flags a major conflict, the Temporal workflow pauses and waits for a manual signal.
4. **Dual Review:** The same parallel pattern applies to code review before opening a PR.

---

## 3. General Project Layout

```text
demo-factory/
├── AGENTS.md
├── package.json
├── tsconfig.json
├── docs/
│   └── ARCHITECTURE.md
├── registry/                      # Agent definitions
│   ├── plan.yaml
│   ├── implement.yaml
│   └── review.yaml
├── infra/
│   ├── docker-compose.yml         # Temporal Server + UI + Grafana (otel-lgtm)
│   ├── k8s/                       # Single-node K8s RBAC & namespace
│   └── Dockerfile.agent           # Base image with Git + installed coding CLIs
└── src/
    ├── telemetry/
    │   └── otel.ts                # OpenTelemetry SDK setup (traces & metrics -> Grafana)
    ├── registry/
    │   └── loader.ts              # Loads & validates YAML files with Zod
    ├── harnesses/
    │   └── adapters.ts            # Maps harness type -> CLI command + env vars
    ├── runner/
    │   ├── interface.ts           # Shared ContainerRunner interface
    │   ├── docker-runner.ts       # dockerode implementation
    │   └── k8s-runner.ts          # @kubernetes/client-node implementation
    ├── git/
    │   ├── worktree.ts            # Creates & cleans up local Git worktrees per issue
    │   └── github.ts              # Polls issues & opens Pull Requests
    └── temporal/
        ├── workflows.ts           # Durable workflows (Implement -> Signal -> Review -> PR)
        ├── activities.ts          # Invokes runner, Git, and GitHub operations
        ├── worker.ts              # Starts the Temporal Worker (entry point)
        └── client.ts              # Temporal Client CLI (start workflows, send signals, manage schedules)
```

---

## 4. Core Dependencies

| Area | Packages | Purpose |
| :--- | :--- | :--- |
| **Durable Execution** | `@temporalio/client`, `@temporalio/worker`, `@temporalio/workflow`, `@temporalio/activity`, `@temporalio/envconfig`, `@temporalio/testing` (dev) | Workflows, retries, signals, schedules, env config, and ephemeral test server (`TestWorkflowEnvironment`) |
| **Containers & K8s** | `@kubernetes/client-node`, `dockerode` | Spawn & manage ephemeral K8s Jobs / Docker containers |
| **Registry** | `yaml`, `zod` | Parse & validate declarative agent YAML |
| **GitHub** | `@octokit/rest` | Poll issues, manage labels, open PRs |
| **Telemetry** | `@opentelemetry/sdk-node`, `@opentelemetry/exporter-trace-otlp-http`, `@opentelemetry/exporter-metrics-otlp-http`, `@temporalio/interceptors-opentelemetry` | Export traces & metrics to Grafana with automatic Temporal trace propagation |

---

## 5. Learning & Implementation Roadmap

### Phase 1: Infrastructure Baseline & Observability
- Set up `infra/docker-compose.yml` with Temporal (Server + Web UI) and Grafana `otel-lgtm`.
- Implement a minimal `src/telemetry/otel.ts` and run a dummy Temporal workflow.
- **Goal:** First successful workflow execution visible in Temporal UI and first trace visible in Grafana.

### Phase 2: Registry, Worktree & First Container Runner
- Implement `registry/implement.yaml` + Zod loader (`src/registry/loader.ts`).
- Define the `ContainerRunner` interface; implement `docker-runner.ts` first, then `k8s-runner.ts` (single-node K8s).
- Create a local Git worktree, mount it into the container, and execute a real coding CLI via `src/harnesses/adapters.ts`.
- Parse structured JSON/JSONL CLI output in `src/harnesses/usage.ts` into normalized usage metrics (`inputTokens`, `cachedInputTokens`, `outputTokens`, `reasoningTokens`, `turns`, `costUsd`) and emit them as OTEL metrics & span attributes.
- **Goal:** A declaratively defined agent completes an isolated task in a worktree, its container is cleanly removed afterward, and token/turn/cost telemetry is recorded.

### Phase 3: Multi-Agent Workflow & Signaling
- Add `registry/review.yaml`.
- Extend the Temporal workflow: Implementer runs -> signals completion -> Reviewer inspects the same worktree -> loops back to Implementer on requested changes, or finishes on approval.
- Capture harness-agnostic efficiency signals—post-run Git diff stats (`git diff --numstat`: files touched, lines added/removed) and review-loop iteration counts per task.
- **Goal:** Dynamic coordination between at least two agents, including a retry/feedback loop.
- Add `registry/plan-*.yaml` and `registry/review-*.yaml` for parallel multi-model planning (Fan-Out / Fan-In) and dual code review.

### Phase 4: GitHub Intake, PR Output & Factory Dashboard
- Wire up GitHub issue polling (Temporal Schedule watching `factory:ready`) and automated PR creation via `@octokit/rest`.
- Mount a lightweight harness hook collector (e.g. `/run/agent-events.jsonl`) and/or propagate native CLI OTEL (`OTEL_EXPORTER_OTLP_ENDPOINT` + `TRACEPARENT`) for per-tool-call efficiency diagnostics (failed commands, retries, thrashing).
- Build a "Factory Health" dashboard in Grafana (runtime, tokens, cost, diff size, review loops, tool-call efficiency, success/failure rate, active jobs).
- **Goal:** End-to-end flow from GitHub Issue to Pull Request with live efficiency metrics in Grafana.