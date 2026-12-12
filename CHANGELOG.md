# Changelog

## 0.1.1 — 2026-12-12

- Limit output tokens using model metadata, estimated remaining context and Groq free-tier budgets. Exclude speech, embedding and safety models from chat routes and prioritize tool-capable models.
- Preserve tool-call history and try eligible fallbacks before starting the downstream stream. Return specific upstream errors and honor rate-limit cooldowns.
- Use Claude Code simple mode for Groq-only free routing. It retains Bash, file reading and editing while reducing input overhead.
- Bundle missing gateway dependencies and report startup failures earlier. The desktop app no longer terminates unrelated processes on its port.
- Expand provider discovery and apply thin, dark scrollbars across the dashboard.

## 0.1.0 — 2026-03-29

### Added

- Local OpenAI-compatible gateway (`/v1/chat/completions`, `/v1/models`)
- Anthropic Messages shim for Claude Code (`/v1/messages`, streaming, tools, `count_tokens`)
- Provider adapters: Gemini, Groq, OpenRouter, Cerebras, Mistral, Hugging Face, NVIDIA NIM, custom
- freeOnly routing, cooldowns, fallback, encrypted key storage (Windows DPAPI when available)
- React dashboard with Add API Key flow, integrations hub, logs, settings
- Electron desktop shell (system tray, single-instance lock, managed gateway)
- Agent helpers for Claude Code (verified protocol), plus Codex / OpenCode / Gemini CLI / Cursor setup stubs

### Notes

- GitHub Models is retired upstream and is not integrated
- Non–Claude Code agents are not marked verified until live tests pass on a given machine
- Windows portable `FreeFlow.exe` builds are unsigned by default (SmartScreen may warn)
