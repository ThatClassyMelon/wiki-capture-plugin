# Wiki Capture — OpenClaw Plugin

Auto-capture and auto-recall for OpenClaw wiki vaults.

**Two hooks, one plugin:**

| Hook | What it does |
|------|-------------|
| `agent_end` | Auto-captures substantive conversations to `~/llm-wiki/memory/.capture-YYYY-MM-DD.md` files |
| `before_prompt_build` | Injects active wiki priorities + recent activity into the agent's context before each reply |

**Capture thresholds:**
- `all` — capture every exchange (except pure noise)
- `substantive` — only conversations with decision/action keywords
- `minimal` — only explicit "remember" / "note" / "create" / "update" requests

**Installation:**
Copy to `~/.openclaw/extensions/wiki-capture/`, then enable in `openclaw.json`:

```json
{
  "plugins": {
    "entries": {
      "wiki-capture": {
        "enabled": true,
        "config": {
          "autoRecall": true,
          "autoCapture": true,
          "captureThreshold": "all"
        },
        "hooks": {
          "allowConversationAccess": true
        }
      }
    }
  }
}
```

**Pair with [llm-wiki skill](https://github.com/ThatClassyMelon/llm-wiki-skill)** for the complete persistent memory system — the plugin captures raw logs, the skill provides structure + workflows + maintenance.
