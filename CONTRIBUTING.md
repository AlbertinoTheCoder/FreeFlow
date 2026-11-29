# Contributing to FreeFlow

Thanks for helping. Keep changes focused and testable.

## Development

```powershell
npm install
npm run build
npm test
npm run dev
```

Desktop shell:

```powershell
npm run build
npm run dev:desktop
```

## Branching

- `main` — stable, releasable
- `feat/*`, `fix/*` — unfinished work

Use clear commits that explain **why**.

## Rules

- Prefer real provider integrations over mocks
- Never invent quotas or usage numbers
- Do not claim coding-agent compatibility without a live test
- Do not commit `.data/`, keys, local settings, or personal paths
- Keep `freeOnly` default on

## Pull requests

1. Run `npm test` and `npm run typecheck`
2. Describe what you verified manually
3. Note any remaining limitations honestly
