<p align="center">
  <img src="docs/assets/freeflow-banner.jpg" alt="FreeFlow banner" width="100%" />
</p>

<p align="center">
  <strong>FreeFlow</strong> brings your providers’ free API allowances together behind one local endpoint for coding agents.
</p>

<p align="center">
  <a href="https://github.com/AlbertinoTheCoder/FreeFlow/releases/latest/download/FreeFlow.exe"><img src="https://img.shields.io/badge/Download_for_Windows-FreeFlow.exe-3ddc97?style=for-the-badge&amp;labelColor=121a24" alt="Download for Windows — FreeFlow.exe" height="44" /></a>
</p>

<p align="center">
  <a href="https://github.com/AlbertinoTheCoder/FreeFlow/releases/latest"><img alt="Latest version" src="https://img.shields.io/github/v/release/AlbertinoTheCoder/FreeFlow?label=version&amp;style=flat-square&amp;color=3ddc97" /></a>
  <a href="https://github.com/AlbertinoTheCoder/FreeFlow/releases/latest"><img alt="Release date" src="https://img.shields.io/github/release-date/AlbertinoTheCoder/FreeFlow?label=released&amp;style=flat-square&amp;color=1f8f63" /></a>
  <a href="https://github.com/AlbertinoTheCoder/FreeFlow/releases"><img alt="Total release asset downloads" src="https://img.shields.io/github/downloads/AlbertinoTheCoder/FreeFlow/total?label=downloads&amp;style=flat-square&amp;color=3ddc97" /></a>
  <a href="LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-3ddc97?style=flat-square" /></a>
  <a href="#freeonly"><img alt="freeOnly defaults to on" src="https://img.shields.io/badge/freeOnly-default%20on-3ddc97?style=flat-square" /></a>
</p>

<p align="center">
  Windows 10/11 x64 · Portable · <a href="https://github.com/AlbertinoTheCoder/FreeFlow/releases/latest">Release notes</a> · <a href="https://github.com/AlbertinoTheCoder/FreeFlow/releases/latest/download/SHA256SUMS.txt">SHA-256 checksums</a>
</p>

FreeFlow runs on your PC. Connect a provider, then point Claude Code or another compatible client at `http://127.0.0.1:8787`. The gateway accepts Anthropic Messages and OpenAI-compatible chat completions. It can try another eligible model when a provider hits a limit.

**You supply the API access.** FreeFlow cannot unlock paid models, bypass quotas, or turn a free allowance into unlimited usage. Using Claude Code through FreeFlow sends requests to the providers you connect. A Claude model name in the client does not guarantee a Claude model upstream.

## Quick start

### 1. Run FreeFlow

Download [FreeFlow.exe](https://github.com/AlbertinoTheCoder/FreeFlow/releases/latest/download/FreeFlow.exe) and [SHA256SUMS.txt](https://github.com/AlbertinoTheCoder/FreeFlow/releases/latest/download/SHA256SUMS.txt) to the same folder. The portable app needs no separate Node.js, Python, or Docker installation.

The v0.1.1 executable is unsigned, so Windows SmartScreen may display a warning. In PowerShell, open the download folder and compare the two hashes before running it.

```powershell
(Get-FileHash .\FreeFlow.exe -Algorithm SHA256).Hash
Get-Content .\SHA256SUMS.txt
```

If the hashes differ, stop and download both files again from the [same release](https://github.com/AlbertinoTheCoder/FreeFlow/releases/latest). Otherwise, open **FreeFlow.exe** and wait for **Gateway online**. Closing the window keeps the gateway running in the system tray.

### 2. Connect a provider

1. Create a key in your provider’s console, for example [Groq](https://console.groq.com/keys), [Google AI Studio](https://aistudio.google.com/apikey), or [OpenRouter](https://openrouter.ai/keys). Check your account’s billing and quota settings first.
2. Select **+ Add API Key**, choose the matching provider, paste the key, and select **Connect**. Leave the default endpoint in place for a built-in provider.
3. Check **Providers** for the connection and **Models** for discovered models. For coding, choose a chat model that supports tools. Speech and embedding models cannot handle a coding conversation.
4. Keep **Settings → freeOnly mode** enabled. With OpenRouter, look for models ending in `:free`.

### 3. Launch Claude Code

Install Claude Code separately and confirm `claude --version` works in PowerShell.

1. Open **Claude Code → One-click setup**. FreeFlow backs up existing Claude Code settings and configures `~/.claude/settings.json` with its local URL and gateway token.
2. Select **Test connection**. A successful response verifies the message route. Tool support depends on the selected model.
3. Select **Launch Claude Code**, or open PowerShell in your project and run `claude`. Start a fresh session so it picks up the new settings.
4. Try **“Use Read to open README.md and tell me its first heading.”** Follow up with **“Repeat that heading without reading the file again.”** Check **Request log** to see which model answered.

To undo setup, choose **Restore previous config**. For manual configuration, use the commands on the **Claude Code** page. The base URL is `http://127.0.0.1:8787` without `/v1`. Use the FreeFlow gateway token for `ANTHROPIC_AUTH_TOKEN` and keep your provider key in FreeFlow.

## Desktop screenshots

These screenshots show FreeFlow on Windows. Key previews and the local settings path are hidden.

| Connect a provider | Set up Claude Code |
| --- | --- |
| [![Add API Key dialog](docs/assets/connect.png)](docs/assets/connect.png) | [![Claude Code connection status and setup controls](docs/assets/claude-code.png)](docs/assets/claude-code.png) |

## freeOnly

`freeOnly` is enabled by default. It filters routes using provider and model information. Your provider determines eligibility, actual usage, and charges. Check its dashboard for account-specific limits. Community gateways can change their terms or availability.

A request can exceed a minute’s token allowance even if it fits the model’s context window. System instructions, tool definitions, conversation history, and output all consume tokens. Adding a second provider gives FreeFlow another possible route with its own limits. It does not increase the first provider’s quota.

### Providers and other clients

Use **Add API Key** to see the providers available in your build. The [source catalog](packages/shared/catalog/providers.json) lists provider endpoints, key consoles, and model hints for the current checkout. The release may have a smaller list.

FreeFlow also offers setup help under **Integrations**. For clients that accept an OpenAI-compatible base URL, use `http://127.0.0.1:8787/v1` and the local gateway key. Check that the client supports chat completions and the tool calls you need.

## What's new in v0.1.1

[FreeFlow v0.1.1](https://github.com/AlbertinoTheCoder/FreeFlow/releases/tag/v0.1.1) improves Claude Code routing, Windows startup, and dashboard scrolling. The download badge counts all release assets, including checksum files.

- FreeFlow checks model output limits and estimates remaining context for every route. It filters out speech, embedding, and safety models, prioritizes tool-capable models, and preserves tool results across turns.
- Streaming can fall back before the first response reaches the client. The gateway reports upstream errors and honors rate-limit cooldowns.
- With Groq as the only routable provider and `freeOnly` on, Claude Code setup and launch use simple mode to reduce prompt overhead. This keeps Bash, file reading, and editing. If upgrading, quit the previous tray instance, open v0.1.1, and repeat **One-click setup** to update your settings.
- The portable app bundles the gateway dependencies and reports early startup failures. The dashboard uses dark, rounded scrollbars in nested panes and on both axes.

### Verification

- Claude Code streamed a live Groq response, read a file through a tool call, and recalled its contents in a resumed conversation. A simulated first-model failure fell back to a live GPT-OSS 20B response.
- Routing tests covered output caps, estimated remaining context, incompatible model filtering, HTTP 400/401/429 errors, and rate-limit cooldowns. All 29 automated tests passed.
- The rebuilt portable app started from its desktop shortcut. All seven dashboard tabs were checked at three widths for horizontal overflow. Nested scrollbars were checked on both axes.

The live workflow used Groq and Claude Code. Other providers and agent integrations need their own end-to-end checks.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Gateway stays offline | Quit FreeFlow from the tray, close older FreeFlow development instances, and reopen one copy. Check [local health](http://127.0.0.1:8787/health). |
| No routable models | Confirm that your key is enabled and at least one chat model qualifies under `freeOnly`. |
| Claude Code reports an authentication error | Run **One-click setup** again, check the bare gateway URL, and restart Claude Code. |
| A small prompt hits a token limit | Start a new session. For Groq, try `$env:CLAUDE_CODE_SIMPLE = "1"` in PowerShell before running `claude`. This reduces the prompt and tool set. |
| Rate limited | Wait for the provider’s retry interval. Check [Groq’s limits](https://console.groq.com/docs/rate-limits) or your provider dashboard before retrying. |
| A 529 or overload message keeps returning | Check **Request log** for upstream errors. If you upgraded, quit older tray instances and confirm that local health reports version `0.1.1`. |

## Security & privacy

FreeFlow binds to localhost by default and authenticates requests to `/v1`. Provider keys are encrypted at rest. The configured upstream receives your requests, which can include code and tool results. Review its data policy before sharing sensitive projects. Keep the gateway local and never publish your keys, settings file, or unredacted logs.

## Developer installation

Use Node.js 24 and npm for the built-in SQLite support used by the gateway. These commands build the current repository checkout.

```powershell
git clone https://github.com/AlbertinoTheCoder/FreeFlow.git
cd FreeFlow
npm ci
npm run build
npm test
npm run dev:desktop
```

For gateway-only development, run `npm run dev` instead of `npm run dev:desktop`. Run `npm run typecheck` to check all workspaces or `npm run dist:win` to package the portable Windows executable. Quit the installed app first to free port 8787.

## License

[MIT](LICENSE)
