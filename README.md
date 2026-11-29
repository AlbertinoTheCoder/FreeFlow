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

FreeFlow ships its **own** seed catalog (`packages/shared/catalog/providers.json`) — **87** OpenAI-compatible chat provider definitions (verified 2026-11-29). There is **no** runtime dependency on FreeLLMAPI Premium or any third-party live catalog feed.

| freeTierKind | Count | freeOnly default |
| --- | ---: | --- |
| `permanent` | 24 | Allowed |
| `community` | 32 | Allowed (community gateways — read each ToS) |
| `trial_credit` | 26 | Blocked until you turn freeOnly off |
| `paid` | 5 | Blocked until you turn freeOnly off |

Optional catalog refresh: `POST /api/catalog/sync` pulls FreeFlow’s GitHub raw catalog only (never `freellmapi.co`). Offline installs keep the bundled seed.

### Major permanent free providers (key links)

| Provider | Key console |
| --- | --- |
| Google Gemini | [aistudio.google.com/apikey](https://aistudio.google.com/apikey) |
| Groq | [console.groq.com/keys](https://console.groq.com/keys) |
| OpenRouter (`:free`) | [openrouter.ai/keys](https://openrouter.ai/keys) |
| NVIDIA NIM | [build.nvidia.com](https://build.nvidia.com/) |
| SambaNova | [cloud.sambanova.ai](https://cloud.sambanova.ai/) |
| Cohere (eval) | [dashboard.cohere.com/api-keys](https://dashboard.cohere.com/api-keys) |
| Cloudflare Workers AI | [API tokens](https://dash.cloudflare.com/profile/api-tokens) (+ Account ID) |
| OVHcloud AI Endpoints | Anonymous OK — [docs](https://www.ovhcloud.com/en/public-cloud/ai-endpoints/) |
| SiliconFlow / Z.AI Flash | Free model filters only |
| AI Horde / Kilo / Typhoon / SEA-LION / … | See **Add API Key** in the app |

### Community gateways

ElectronHub, Inferbase, Waterfall, Routeway, Requesty, FreeInference, and similar aggregators are labeled `community`. They can disappear or change ToS without notice — FreeFlow does not vouch for uptime or content policy.

### Trial / paid (blocked by freeOnly)

Cerebras, Fireworks, Hugging Face, Mistral, DeepInfra, Together, and other credit/prepaid endpoints stay in the registry so you can opt in deliberately.

GitHub Models is **retired** (2026-07-30) and not integrated. ACLIDE is omitted (Responses API only — not chat completions). Search/audio/OCR-only APIs are excluded from the chat catalog.

Limits are read from live APIs / response headers when available — FreeFlow does not invent fake quotas.

### Discovery, health, coding priority

- Model refresh stores context / tools / vision / rate-limit hints when upstream exposes them (plus seed hints).
- Models missing from N consecutive refreshes are marked **retired** and dropped from routing.
- Coding score boosts tool-capable, long-context, and known coding model ids for agentic fallbacks.
- Periodic health checks probe configured providers; overview shows healthy / latency.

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
