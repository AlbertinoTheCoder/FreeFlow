#!/usr/bin/env node
import { getDb } from "./db/schema.js";
import {
  setupClaudeCode,
  restoreClaudeSettings,
  testClaudeConnection,
  launchClaudeCode,
  claudeIntegrationStatus,
  gatewayOrigin,
} from "./services/claude-code.js";
import { getGatewayKey } from "./security/auth.js";

getDb();

const [cmd, ...rest] = process.argv.slice(2);

function flag(name: string): string | undefined {
  const idx = rest.indexOf(name);
  if (idx === -1) return undefined;
  return rest[idx + 1];
}

function has(name: string): boolean {
  return rest.includes(name);
}

async function main(): Promise<void> {
  switch (cmd) {
    case "setup-claude": {
      const result = setupClaudeCode({
        url: flag("--url") ?? gatewayOrigin(),
        dryRun: has("--dry-run"),
      });
      console.log(JSON.stringify(result, null, 2));
      break;
    }
    case "restore-claude": {
      console.log(JSON.stringify(restoreClaudeSettings(), null, 2));
      break;
    }
    case "test-claude": {
      console.log(JSON.stringify(await testClaudeConnection(flag("--url")), null, 2));
      break;
    }
    case "launch-claude": {
      console.log(JSON.stringify(launchClaudeCode(flag("--cwd")), null, 2));
      break;
    }
    case "claude-status": {
      console.log(JSON.stringify(claudeIntegrationStatus(), null, 2));
      break;
    }
    case "print-key": {
      console.log(getGatewayKey());
      break;
    }
    default:
      console.log(`FreeFlow CLI

Commands:
  setup-claude [--url URL] [--dry-run]   Write ~/.claude/settings.json for FreeFlow
  restore-claude                         Restore previous Claude settings backup
  test-claude [--url URL]                POST /v1/messages ping
  launch-claude [--cwd DIR]              Start Claude Code with FreeFlow env
  claude-status                          Show integration status
  print-key                              Print unified FreeFlow API key

Claude Code env (manual):
  ANTHROPIC_BASE_URL=${gatewayOrigin()}
  ANTHROPIC_AUTH_TOKEN=<freeflow-key>
  CLAUDE_CODE_AUTO_MODE_SERVER=0
`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
