# Komfy: project conventions

Mobile app (Expo, React Native, TypeScript) for a ComfyUI server reached
over Tailscale, plus the server-side nodes and supervisor it needs. Read
`ROADMAP.md` for the current state, the next steps and the frozen decisions,
and the README for the structure and the setup.

These instructions serve every coding agent. `CLAUDE.md` only imports this
file: edit here.

## Start here

- `docs/` holds the maintainer's local notes (git-ignored, absent from a fresh
  clone, skipped by `rg`). If `docs/README.md` exists, read it first: ongoing
  efforts, their status, and the shared memory.
- Skills live in `.agents/skills/`, linked from `.claude/skills/`: `comfy`
  (start or diagnose the server), `add-workflow`, `i18n`, `update-docs`,
  `loop` (adversarial review), `branch-name`, `conventional-commit`.
- Two read-only helpers, `challenger` and `comfy-server`, are described in
  `.claude/agents/*.md`; `.codex/agents/*.toml` points to the same text.

## Checks

```bash
npm run typecheck
npm run lint          # 0 warning allowed
npm test
npm run test:server   # when server/ changed: ruff + pytest
```

CI runs them on every pull request to `develop`, where they are all green.

## Git: the maintainer approves, then the agent writes

**The agent may branch and commit, but only after the maintainer has
approved the exact names.**

- **Propose before writing.** Announce the branch name, the commit
  message(s) and which files land in each, then wait for an explicit go:
  no silent commit, even when the task looks "finished and verified".
- Branches and commits follow Conventional Commits, `type/kebab-summary`
  and `type(scope): description`: see the `branch-name` and
  `conventional-commit` skills, which produce those names.
- A commit message is its subject line and nothing else: no body, no
  footer, no trailer.
- Work never lands directly on `develop` or `main`: branch first.
- A push follows the same rule as a commit: announce the exact refs, wait
  for the go, then push. An approval is never transitive: a go on a commit
  is not a go on a push, and a go on one push does not cover the next.
- Still reserved to the maintainer, with or without approval: `git tag` and
  any history rewriting (`rebase`, `commit --amend`, `reset --hard`,
  force-push).
- `git status` / `git diff` / `git log` (read-only) remain allowed.

## Pointers

- Real ComfyUI API responses: `docs/api-notes.md`, source of truth for the
  TS types in `src/api/types.ts`. It is a **local, git-ignored** file (all of
  `docs/` is, except the architecture diagram published in the README), so it
  may not be present in a fresh clone. Either way the rule stands: never code
  the client on assumptions. With the notes out of reach, check a live server
  (`GET /object_info`, `/history`, `/system_stats`) before adding a shape.
- Style guide: tokens centralized in `src/theme/tokens.ts`, no hardcoded
  styles in screens.
- i18n: UI strings live in `src/i18n/en.ts` and `fr.ts` (default English);
  workflow manifests hold i18n keys resolved with t() by the screens.
- Security: network access via Tailscale only, never expose the ComfyUI
  port to the internet (details in the README §Security).
