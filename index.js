import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import fs from "node:fs";
import path from "node:path";

function formatDate() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatTimestamp() {
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

function debugLog(...args) {
  try {
    fs.appendFileSync("/tmp/wiki-capture-debug.log", new Date().toISOString() + " " + args.join(" ") + "\n");
  } catch (e) {
    try {
      fs.appendFileSync("/tmp/wiki-capture-debug-err.log", e.message + "\n");
    } catch {}
  }
}

function resolveWorkspaceMemoryDir() {
  const home = process.env.HOME || "/root";
  const candidates = [
    path.join(home, "llm-wiki", "memory"),
    path.join(home, ".openclaw", "workspace", "main", "memory"),
    path.join(home, ".openclaw", "workspace", "memory"),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) return dir;
  }
  // Default: create it
  const dir = candidates[0];
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  return dir;
}

function resolveWikiRoot() {
  const home = process.env.HOME || "/root";
  const llmWiki = path.join(home, "llm-wiki", "wiki");
  if (fs.existsSync(path.join(llmWiki, "index.md"))) return llmWiki;
  return null;
}

function getPrioritiesSummary(wikiRoot) {
  if (!wikiRoot) return null;
  const prioPath = path.join(wikiRoot, "priorities.md");
  try {
    const content = fs.readFileSync(prioPath, "utf-8");
    const active = [];
    const lines = content.split("\n");
    let inActive = false;
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith("## Active")) { inActive = true; continue; }
      if (trimmed.startsWith("## ") && !trimmed.startsWith("## Active")) { inActive = false; continue; }
      if (inActive && (trimmed.startsWith("- [ ]") || trimmed.startsWith("- [x]"))) active.push(trimmed.replace(/- \[.\]\s*/, "").trim());
    }
    if (active.length === 0) return null;
    return active;
  } catch {
    return null;
  }
}

/** True if text is pure noise — single-word replies, acknowledgements */
function isTrivial(text) {
  if (!text || text.trim().length === 0) return true;
  const msg = text.trim().toLowerCase();
  const trivialPatterns = [
    /^(ok|okay|k|ty|thanks|thx|👍|👀|nice|lol|lmao|yeah|yep|yes|no|nope|nah|sure|got it|understood|k cool|bet|done|gotcha|word|facts|bet|fr|frfr)$/i,
    /^hear?tbeat_ok$/i,
    /^no_reply$/i,
    /^\W{1,5}$/,          // just punctuation/emoji
  ];
  for (const p of trivialPatterns) { if (p.test(msg)) return true; }
  // Single word under 4 chars non-alpha? Probably noise
  if (msg.split(/\s+/).length === 1 && msg.length <= 4) return true;
  return false;
}

function isSubstantive(text) {
  if (!text) return false;
  const msg = text.toLowerCase();
  const markers = [
    "remember", "create", "update", "delete", "change", "decision", "decided",
    "install", "configure", "setup", "build", "made", "priorit", "important",
    "wiki", "page", "entity", "concept", "project", "fix", "fixed", "bug",
    "feature", "merge", "commit", "deploy", "migrate", "upgrade", "switch",
    "cron", "plugin", "hook", "schema", "config", "agent", "skill", "new",
    "stop", "start", "restart", "remove", "add", "let's", "should", "need",
    "want", "going to", "going to",
  ];
  for (const m of markers) { if (msg.includes(m)) return true; }
  return false;
}

/** Extract plain text from content that may be a string or content-block array */
function extractContentText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter(b => b.type === "text")
      .map(b => b.text || "")
      .join(" ");
  }
  if (content && typeof content === "object" && content.text) {
    return content.text;
  }
  return "";
}

function extractBrief(text, maxLen = 200) {
  if (!text) return "";
  const lines = text.split("\n").filter(l => l.trim().length > 0);
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length > 15 && trimmed.length <= maxLen) return trimmed;
  }
  return (lines[0] || "").slice(0, maxLen);
}

export default definePluginEntry({
  id: "wiki-capture",
  name: "Wiki Capture",
  description: "Auto-captures durable facts to .capture staging and injects wiki context before replies",
  register(api) {
    api.on("before_prompt_build", async (_event, _ctx) => {
      try {
        debugLog("before_prompt_build FIRED");
        const cfg = api.pluginConfig;
        debugLog("  cfg:", JSON.stringify(cfg));
        if (cfg?.enabled === false || cfg?.autoRecall === false) {
          debugLog("  SKIP: disabled or autoRecall off");
          return;
        }
        const root = resolveWikiRoot();
        debugLog("  wikiRoot:", String(root));
        const priorities = getPrioritiesSummary(root);
        debugLog("  priorities:", JSON.stringify(priorities));

        if (priorities && priorities.length > 0) {
          const lines = ["[Wiki Priorities]"];
          for (const item of priorities) lines.push(`  → ${item}`);
          debugLog("  returning priority context");
          return { prependContext: lines.join("\n") };
        }

        // Fallback: inject recent wiki log activity
        const logPath = root ? path.join(root, "log.md") : null;
        if (logPath) {
          try {
            const logContent = fs.readFileSync(logPath, "utf-8");
            const logLines = logContent.split("\n").filter(l => l.trim().startsWith("## ") || l.trim().startsWith("- ")).slice(0, 8);
            if (logLines.length > 0) {
              const ctx = ["[Recent Wiki Activity]", ...logLines.map(l => `  ${l.trim().replace(/^##\s*/, "").replace(/^\-\s*/, "• ")}`)];
              debugLog("  returning log context");
              return { prependContext: ctx.join("\n") };
            }
          } catch {}
        }
        debugLog("  no context to inject");
      } catch (err) {
        debugLog("  ERROR:", err.message);
        api.logger?.warn?.(`wiki-capture: before_prompt_build error: ${err.message}`);
        return;
      }
    }, { priority: 5 });

    api.on("agent_end", async (event, _ctx) => {
      try {
        debugLog("agent_end FIRED");
        debugLog("  event keys:", Object.keys(event).join(", "));
        debugLog("  event.success:", String(event.success));

        const cfg = api.pluginConfig;
        debugLog("  cfg.enabled:", String(cfg?.enabled));
        debugLog("  cfg.autoCapture:", String(cfg?.autoCapture));
        if (cfg?.enabled === false || cfg?.autoCapture === false) {
          debugLog("  SKIP: disabled or autoCapture off");
          return;
        }
        if (!event.success) {
          debugLog("  SKIP: !event.success");
          return;
        }

        let messages = event.messages;
        if (Array.isArray(messages)) {
          debugLog("  messages array, length:", String(messages.length));
          if (messages.length > 0) {
            const last = messages[messages.length - 1];
            debugLog("  last msg role:", String(last?.role), "type:", typeof last?.content);
          }
        } else {
          debugLog("  messages type:", typeof messages);
        }

        if (!messages || messages.length < 2) {
          debugLog("  SKIP: messages < 2");
          return;
        }

        // Find last user and assistant messages
        const lastUserMsg = [...messages].reverse().find(m => m.role === "user");
        const lastAsstMsg = [...messages].reverse().find(m => m.role === "assistant");
        if (!lastUserMsg || !lastAsstMsg) return;

        const userText = extractContentText(lastUserMsg.content);
        const asstText = extractContentText(lastAsstMsg.content);

        debugLog("  userText short:", extractBrief(userText, 80));
        debugLog("  asstText short:", extractBrief(asstText, 80));

        // Threshold check
        const threshold = cfg?.captureThreshold || "substantive";
        if (threshold === "minimal") {
          const u = userText.toLowerCase();
          if (!u.includes("remember") && !u.includes("note") && !u.includes("create") && !u.includes("update")) return;
        } else if (threshold === "substantive") {
          if (!isSubstantive(userText) && !isSubstantive(asstText)) {
            debugLog("  SKIP: not substantive");
            return;
          }
        } else if (threshold === "broad") {
          // Capture almost everything — only skip truly trivial messages
          if (isTrivial(userText) && isTrivial(asstText)) {
            debugLog("  SKIP: both trivial");
            return;
          }
        }
        // threshold === "all": capture everything, no filter

        debugLog("  PROCEEDING to write capture");
        const memDir = resolveWorkspaceMemoryDir();
        const dateStr = formatDate();
        const capturePath = path.join(memDir, `.capture-${dateStr}.md`);
        const timestamp = formatTimestamp();
        const brief = extractBrief(userText);
        const asstBrief = extractBrief(asstText, 300);

        const entry = [
          "",
          `### ${timestamp}`,
          `- User: ${brief}`,
          `- Assistant: ${asstBrief}`,
          "",
        ].join("\n");

        try {
          debugLog("  memDir:", memDir);
          debugLog("  capturePath:", capturePath);
          if (!fs.existsSync(capturePath)) {
            const header = [`# Capture ${dateStr}`, "", "Raw captures from wiki-capture plugin. Processed nightly.", "", ""].join("\n");
            fs.writeFileSync(capturePath, header);
          }
          fs.appendFileSync(capturePath, entry);
          debugLog("  WROTE capture file");
          api.logger?.info?.("wiki-capture: staged to " + capturePath);
        } catch (writeErr) {
          api.logger?.warn?.(`wiki-capture: write failed: ${writeErr.message}`);
        }
      } catch (err) {
        api.logger?.warn?.(`wiki-capture: agent_end error: ${err.message}`);
      }
    }, { priority: 5 });
  },
});