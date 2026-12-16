# Where each CLI keeps its sessions

What Code Tycoon reads, and what it leaves out, for the three CLIs it supports: Claude Code,
Codex and Gemini CLI. The VS Code (and other editor) extensions of Claude Code and Codex write to
the same folders as their command lines, so there is no separate place for them.

Checked on 2026-12-16 against Claude Code 2.1.348, Codex 0.177.4 and Gemini CLI 0.73.0. None of
these formats is documented; "seen" means read from real files or from the installed CLI's code.

| | Claude Code | Codex | Gemini CLI |
|---|---|---|---|
| Home | `~/.claude`, `CLAUDE_CONFIG_DIR`, `~/.claude-<name>` | `~/.codex`, `CODEX_HOME` | `~/.gemini`, `$GEMINI_CLI_HOME/.gemini` |
| Session file | `projects/<slug>/<sid>.jsonl` | `sessions/YYYY/MM/DD/rollout-<time>-<sid>.jsonl` | `tmp/<project>/chats/session-<time>-<sid8>.jsonl` |
| Subagents | `<sid>/subagents/agent-<id>.jsonl` | a rollout of its own | `chats/<parent sid>/<id>.jsonl` |
| Project folder | `cwd` on the lines | `session_meta.cwd`, first line | `tmp/<project>/.project_root` (lowercased) |
| Deletes by itself | after `cleanupPeriodDays` (30 by default) | no | after 30 days (`general.sessionRetention`, on by default) |
| Reader | `transcript.mjs`, `convparse.mjs` | `codex.mjs`, `foreignconv.mjs` | `gemini.mjs`, `foreignconv.mjs` |

## How each one is read

All three are indexed into the same items (`indexer.mjs`) and drawn as the same conversation
(`convparse.mjs` for Claude Code, `foreignconv.mjs` for the other two). Tests: `test/sources.test.mjs`.

- **Codex**: `event_msg` / `item_completed` with `item.type` `UserMessage`, `AgentMessage`,
  `Reasoning`, `CommandExecution`, `FileChange`, `McpToolCall`, `WebSearch`. The `response_item` lines
  in such a file are a second copy and are skipped.
- **Codex archive**: `codex archive` moves the file to `archived_sessions/rollout-….jsonl`, flat, with no
  date folders (seen by running it). The name stays, so its row follows it (`movedHere()`), and nothing
  counts twice.
- **Older Codex sessions** (no `history_mode: "paginated"`, `codexLegacy()`): prompts and replies are
  `event_msg` / `user_message` and `agent_message`, tools are `response_item` calls with their outcome in
  a record of its own (joined by `call_id`), usage is `event_msg` / `token_count`. No such file was at
  hand when this was written: the record names are from memory.
- **Gemini**: an append log. A message is written again under the same `id` as it changes and the last
  copy wins; `$patch`, `$rewindTo` and `$set.messages` are applied as Gemini does when it loads a chat
  (`geminiMessages()`). The index and the search keep what was rewound.
- **Older Gemini sessions**: `chats/session-*.json`, one JSON object
  `{ sessionId, projectHash, startTime, lastUpdated, messages: [...] }`. Resumed, such a session goes on
  in a `.jsonl` beside it that holds everything: then only that one is read (`withoutTwins()`).
  They can sit in `tmp/<sha256 of the project folder>/` without a `.project_root`; the hash is matched
  against the folders of known projects (`setGeminiRoots()`).
- **Claude Code workflow agents**: `<sid>/subagents/workflows/wf_<id>/agent-*.jsonl`, one level below the
  other subagents (`agentFiles()`, `claudeIds()` in `paths.mjs`).

## Our own copy

The database keeps prompts and what each tool call touched; replies and output are read from the
CLI's file. So files their CLI may delete are copied (`sessioncopy.mjs`) to `~/.codetycoon/sessions`,
gzipped, once they have rested for 10 minutes: every Codex and Gemini session, and Claude Code's only
where `cleanupPeriodDays` is under ten years (installing the hooks sets it to ten). Tracked or not;
sessions run in temp folders are left out. A copy is never deleted, and is read when the original is
gone (`readable()`). `CODETYCOON_KEEP_SESSIONS=0` turns it off; under 2 GB of free disk it pauses.

## Not read

- Projects that are not tracked: their sessions stay out of the history and the search until they are.
  A session deleted by its CLI before its project was tracked has a copy, but is not listed.
- Codex compressed rollouts (`rollout-….jsonl.zst`), behind the feature `local_thread_store_compression`,
  off and "under development" in 0.177.
- Claude Code's `<sid>/tool-results/`: long outputs kept beside the transcript.

## Not sessions

- Codex `*.sqlite` (`state_5`, `thread_history_1`, …): an index built from the rollouts. The rollout
  stays the source; its `cwd` is also plain there, while `state_5` writes it as `\\?\C:\…`.
- Codex `session_index.jsonl`: names of sessions. Gemini `history/`: file checkpoints.
- `~/.gemini/antigravity`: the Antigravity editor, another product.
- `~/.codetycoon/gemini-home`, `~/.codetycoon/summarizer`: Code Tycoon's own runs, never shown.
