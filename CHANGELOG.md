# Changelog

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
