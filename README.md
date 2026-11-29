<p align="center">
  <img src="docs/assets/freeflow-banner.jpg" alt="FreeFlow banner" width="100%" />
</p>

<p align="center">
  <strong>FreeFlow</strong> — local AI API gateway that stacks legitimate free provider allowances into one endpoint for coding agents.
</p>

<p align="center">
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-3ddc97?style=flat-square" /></a>
  <a href=".github/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/badge/CI-Windows%20%2B%20Gitleaks-1f8f63?style=flat-square" /></a>
  <a href="#security--privacy"><img alt="Localhost" src="https://img.shields.io/badge/bind-127.0.0.1-0e141c?style=flat-square" /></a>
  <a href="#freeonly"><img alt="freeOnly" src="https://img.shields.io/badge/freeOnly-default%20on-3ddc97?style=flat-square" /></a>
</p>

---

## What FreeFlow is

FreeFlow is a **local-first** desktop app + API gateway. You add your own free-tier API keys (Gemini, Groq, OpenRouter, …). FreeFlow routes chat/tool requests across those providers with failover, cooldowns, and usage logging.

It does **not**:

- sell or invent free premium model access
- bypass provider quotas or authentication
- send telemetry or require an account

```
Coding agent (Claude Code, etc.)
        │  Anthropic Messages or OpenAI /v1
        ▼
 FreeFlow gateway (127.0.0.1)
        │  encrypted keys · freeOnly · fallback
        ├─ Groq
        ├─ Gemini
        ├─ OpenRouter (:free)
        └─ …
```

## Download (Windows)

1. Grab `FreeFlow.exe` from [Releases](https://github.com/AlbertinoTheCoder/FreeFlow/releases) when published.
2. Verify the SHA-256 in `SHA256SUMS.txt`.
3. Launch FreeFlow — the gateway starts automatically; the UI is the desktop app.
4. Click **Add API Key**, connect a free provider, then set up a coding agent.

### Code signing / SmartScreen

Portable builds are **not digitally signed** unless a release note says otherwise. Windows SmartScreen may warn on first launch. Prefer verifying the published SHA-256.

### Requirements for end users

- Windows 10/11 x64
- **No** Node.js, Python, or Docker required for the desktop build
- WebView/Chromium ships with the Electron shell

## Development install

```powershell
git clone https://github.com/AlbertinoTheCoder/FreeFlow.git
cd FreeFlow
npm install
npm run build
npm test
npm run dev
```

Desktop (dev):

```powershell
npm run dev:desktop
```

Gateway default: `http://127.0.0.1:8787`

## Supported providers

### Free-capable (allowed with freeOnly on)

| Provider | Notes |
| --- | --- |
| Google Gemini | Free tier per project/model |
| Groq | Free plan RPM/RPD/TPM/TPD |
| OpenRouter | `:free` / `openrouter/free` only |
| NVIDIA NIM | Free hosted endpoints (eval) |
| SambaNova | Free while no payment method linked |
| Cohere | Trial keys (eval only, not production) |
| Cloudflare Workers AI | 10k Neurons/day — needs Account ID + API token |
| OVHcloud AI Endpoints | Anonymous 2 RPM/IP/model (no key) |
| SiliconFlow | Free model filter only |
| Z.AI (GLM) | `*flash*` $0 models only |
| Custom OpenAI-compatible | Local Ollama / LM Studio / vLLM etc. |

### Available but blocked by freeOnly by default

Cerebras, Mistral, Hugging Face, Fireworks (trial/prepaid) — enable only if you accept possible charges.

GitHub Models is **retired** (2026-07-30) and not integrated.

Limits are read from live APIs / response headers — FreeFlow does not hardcode fake quotas.

## Coding agents

| Agent | Protocol | Status |
| --- | --- | --- |
| **Claude Code** | Anthropic `POST /v1/messages` | Protocol implemented + setup/test/launch |
| Codex CLI | OpenAI-compatible `/v1` | Setup helpers; verify live before relying on it |
| OpenCode | OpenAI-compatible `/v1` | Setup helpers; verify live |
| Gemini CLI | Varies | Manual instructions; may not proxy |
| Cursor | Custom OpenAI base URL | Manual instructions; depends on Cursor version |

Claude Code setup:

```powershell
$env:ANTHROPIC_BASE_URL = "http://127.0.0.1:8787"
$env:ANTHROPIC_AUTH_TOKEN = "<freeflow gateway key>"
$env:CLAUDE_CODE_AUTO_MODE_SERVER = "0"
claude
```

Or use **Integrations → Claude Code → Setup** in the app.

## Getting API keys

Use each provider’s official console (linked from **Add API Key**):

- Gemini → [Google AI Studio](https://aistudio.google.com/apikey)
- Groq → [console.groq.com/keys](https://console.groq.com/keys)
- OpenRouter → [openrouter.ai/keys](https://openrouter.ai/keys)
- NVIDIA → [build.nvidia.com](https://build.nvidia.com/)

## Security & privacy

- Localhost bind by default
- Gateway authentication required for `/v1`
- Provider keys encrypted at rest (AES-256-GCM; Windows DPAPI for master key when available)
- Secrets redacted from logs
- No telemetry
- `freeOnly` defaults **on**

## Troubleshooting

| Symptom | Check |
| --- | --- |
| 503 / no routable models | Add a free-capable key and refresh models |
| Claude Code auth errors | Bare origin (no `/v1`), correct gateway key, `CLAUDE_CODE_AUTO_MODE_SERVER=0` |
| Port in use | Quit other FreeFlow instances (single-instance lock + tray) |
| Paid surprise | Ensure freeOnly is on; OpenRouter fallbacks must stay on `:free` models |

## Known limitations

- Desktop builds need CI/release packaging before a public `FreeFlow.exe` is available
- Live agentic Claude Code tests require at least one provider key
- Unsigned Windows binaries may trigger SmartScreen
- Some “free” upstreams still require account verification or trial cards (documented per provider)

## FAQ

**Is this unlimited GPT/Claude?**  
No. It only routes through free allowances you already have.

**Does FreeFlow store my keys in the cloud?**  
No. Keys stay on your machine, encrypted.

**Can I expose it to the internet?**  
Not recommended. Designed for localhost single-user use.

## License

MIT — see [LICENSE](LICENSE).
