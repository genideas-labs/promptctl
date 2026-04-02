<!-- dokkaebi:generated -->
# CLAUDE.md — promptctl

Claude companion notes. Follow AGENTS.md and the human. Keep changes small. Read before editing.

## Project Snapshot
- Project: `promptctl`
- Language: TypeScript (`typescript`)
- Manifest: `package.json`
- Build tool: not detected
- Package manager: `npm`
- Test framework: `vitest`

## Project Map
- No package directories were detected yet.
- Keep new code inside the existing project tree.

## Entry Points
- `dev`: `bun run src/index.ts`

## Frameworks
- None detected

## Coding Conventions
- Preserve the repository's existing style and naming.
- Keep diffs small, targeted, and reviewable.
- Add or update tests with every behavior change.
- Reuse existing modules and utilities before adding abstractions.

Language-specific conventions:
- Strict mode: tsconfig `strict: true`
- Format/Lint: biome or eslint
- Package manager: bun (preferred) or pnpm
- Test: vitest
- Build: tsc / bun build

## Development Workflow
- Read existing files before editing them.
- Preserve human instructions unless explicitly asked to replace them.
- Use the smallest safe change that satisfies the task.
- Verify with targeted tests and lint before claiming completion.
- Refresh generated files only when the marker is present.

## Testing Checklist
- Test directory: `tests/`
- Test framework: `vitest`
- Run targeted tests first, then the broader suite.
- Cover new behavior with tests before handoff.
- Suggested checks: `bun test` or `vitest` and `tsc --noEmit`

## Helpful Commands
- `bun install`
- `bunx vitest --version`
- `vitest`
- `dokkaebi scan`
- `dokkaebi intake <requirements-file>`
- `dokkaebi reconcile`

## Update Policy
- Generated files include the `<!-- dokkaebi:generated -->` marker.
- Dokkaebi may refresh these files during `scan` when the marker is present.
- Remove the marker to opt out of future refreshes.
