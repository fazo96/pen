# Construct

The AI side panel, and the one-off questions that use the same agents.

## Pieces

Construct (`lib/construct/`, `components/Construct.tsx`, with `ConstructItem` (one transcript item; what each of pen's tools did, by `ToolName`), `ConstructChats`, `ConstructModelMenu` and `ConstructMarkdown`): the AI side panel.

`session.ts` drives a chat's agent and streams the conversation to the panel over SSE (`/api/docs/[id]/construct`). The transcript and how the agent's session updates change it are `transcript.ts`, and the stored chat's shape and title `chats.ts` (both pure and unit-tested); what the agent is told (system prompts, the writer's place and selection with each message) is `prompts.ts`, and what goes over the wire (events, `ConstructAction`, `QuickLine`) `types.ts`.

## When AI is on

AI features (Construct, quick actions, transcribing notes) are off unless an agent is found when the server starts (`lib/construct/detect.ts`, looked for once per process): Claude Code by its command (`PEN_CLAUDE`, else `claude`) or a credential it can use (`CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`, `.credentials.json` in `CLAUDE_CONFIG_DIR` or `~/.claude`), pi by its command; `PEN_AI=off` keeps them off. Pages pass `ai` to `Pen`, which then hides Construct, its buttons, commands and shortcut, and the Codex stops taking photos; the routes answer 503 (`aiOffResponse`) and `/settings` says what to install. A model setting or chat whose agent is missing falls back to the first one found (`fallbackAgent`).

## Agents

The server spawns an ACP agent per project (`agents.ts`: Claude Code via `@agentclientprotocol/claude-agent-acp`, run with `npx`); chats and one-off runs both start their agent with `spawnAgent` (`lib/acp.ts`: the process, its stderr tail, the handshake, stopping it), from the launch `launchFor` builds out of the agent's preset. A preset (`AGENTS` in `agents.ts`) holds everything agent-specific on the server; the names the browser shows are in `agentInfo.ts`.

## Tools

The agent's built-in tools are all off; It only gets pen's tools (`lib/construct/tools/`, one file per area: `manuscript.ts` with `grammar_check` and `versions.ts` read-only, `codex.ts` read-write, `edit.ts` the manuscript as far as the writer allows, `cadence.ts` [Cadence](cadence.md#construct)'s `scan_prose` (read-only, a book's) and the writer's pronunciations (every chat); each made with `tool()` in `core.ts`, whose JSON schema is both what the agent sees and what `readArgs` checks and types its arguments against) from a small MCP endpoint, `/api/construct/mcp`, authenticated by a per-session bearer token (exempt from the lock proxy). Only `edit.ts`'s tools write the manuscript, and only as far as the writer lets them ([below](#changing-the-manuscript)); nothing writes a version.

Reading tools (`read_manuscript`, `read_version`, `read_codex_entry`) return numbered lines, of one section (`heading`) and/or from `offset` for `limit` lines (`excerpt`, `rangeProps` in `core.ts`). One read stops at 2,000 lines or about 50,000 characters, at a whole line, and ends with the offset to continue from, so a text of any size reads in pages within what an agent takes from a tool; a single line longer than that is cut. `outline` shows the manuscript's headings (or a version's) and `outline_codex_entry` an entry's (unnumbered), with their line ranges and words (`outlineRows`). `grammar_check` keeps `from_line`/`to_line`: it checks a range rather than reading one.

In a book, each Codex tool takes `global: true` to work on the [Global Codex](library.md#the-global-codex) instead, and `list_codex` lists both; `move_codex_entry` (a book's chats only) moves an entry between them, and the page follows it like a rename. The Global Codex's own Construct (`/api/docs/_global/construct`, chats in `.pen-global/construct/`) gets its Codex tools without `global`, the pronunciation tools, the reading tools below without `grammar_check` and `scan_prose` (`listTools(projectId)` and `callTool` pick by the session's project), and `globalSystemPrompt`.

Construct reads the writer's other books too: `list_books` lists them, and the tools that only read (`outline`, `read_manuscript`, `search`, `list_versions`, `read_version`, `diff_versions`, `list_codex`, `read_codex_entry`, `outline_codex_entry`) take `book`, another book's id (`book` and `bookOf` in `core.ts`: a missing book, or `_global`, is an error the agent sees; `book` with `global` too). No tool that writes takes it, so another book's manuscript and Codex stay read-only. In the Global Codex's chats there's no book of their own, so a manuscript or version read must name one, and a Codex tool without `book` is the Global Codex's (`listTools` rewords `book` there). Citations only reach the chat's own book and the Global Codex, so the prompts tell the agent to name another book's passages in words; the log says which book a call read (`· in <id>`) and doesn't link its entries.

## Changing the manuscript

The Manuscript setting (a picker in the panel's config row, in the accent once it's on) says how far Construct may change the book's manuscript: Off (the default), Only comments, or Full (`lib/construct/editMode.ts`). It's per book, in `<project>/construct.json` (`getEditMode`/`setEditMode` in `lib/construct/settings.ts`; missing or unreadable reads as Off, and the Global Codex is always Off), set with the `edit-mode` action and carried to every open panel in the session's state (`manuscript`). The system prompt states it (`manuscriptAccess` in `prompts.ts`); a change since the agent last saw it goes ahead of the next message (`modeUpdate`, kept like the AGENTS update, compactions included).

The tools (`edit.ts`): `add_comment` (on its own line after a paragraph's last line, or inline with `after`), `edit_comment` and `remove_comment` (found by line, and by words when the line has several) handle `%% … %%` and `<!-- … -->` comments in Only comments and Full; `edit_manuscript` (exact text, like `edit_codex_entry`) and `insert_manuscript` (a passage as paragraphs of its own after a paragraph's last line) need Full. They're listed in every book chat whatever the setting, since pi fixes its tool list at launch, and read the setting at every call, so a change holds at once, mid-answer too; a refusal tells the agent why. A comment tool must leave the prose as it was (`proseOf`: comments and the spaces before them dropped, paragraphs compared with whitespace collapsed) or nothing is written, in Full as well. Each write is checked against the version it read (retried if the writer saved meanwhile) and isn't counted in the [writing stats](stats.md) (no `track`). Before a turn's first change the session saves an automatic version, "Before Construct" (`beforeManuscriptEdit`), since taking the change may cost the editor its undo history. After each one it sends a `manuscript` event and `Pen` pulls the text, as it does for an edited Codex entry: skipped over unsaved typing, whose next save then gets the conflict prompt (the page saves before each message, so only typing during an answer can meet it). The Global Codex's chats don't get these tools.

## Standing instructions (AGENTS)

A Codex entry with the id `agents` (`AGENTS_ENTRY`; one titled AGENTS gets it) is the writer's standing instructions, like an AGENTS.md: its text (blank counts as none, cut at 20k characters; in a book, the Global Codex's AGENTS comes first and the book's own follows and wins where they differ, `bookAgents`) closes the system prompt of chats and of quick actions, which defer to it. A chat's agent reads it when it starts (new chat, resumed chat, after a restart), so the session remembers what the agent has seen: if the entry changed by the time a message is sent, the new text (or that it's gone) goes ahead of the message (`agentsUpdate`), and a compaction resets that to the system prompt's version, so an update the summary may have dropped is sent again. Transcribing notes doesn't use it.

## Chats

Above the input, **Quoting** previews the selected text and tells you when its paragraph goes along too. Use **Remove quote** (×) to leave both out without changing the selection. A new selection brings the preview back.

Chats are stored in `<project>/construct/<chat>.json` (transcript + the agent's session id) and resumed with ACP `session/resume` after a restart. A chat's title is the writer's name for it (renamed from the Chats list), else the one Claude Code gives the session (`session_info_update`), else the first message's opening. Under the header, one line holds the model/effort pickers (behind a popover) and how full the agent's context is (ACP `usage_update`, kept in the chat file since a resume doesn't resend it) with a Compact button (and palette command) that sends Claude Code's `/compact` as the whole prompt; pen advertises the `session.compaction` client capability, so compactions, automatic or not, arrive as `compaction_update`s and show in the log with their summary.

## pi

The agent can also be pi (`AGENTS.pi`, offered only when `pi` runs on the server, `PEN_PI` names it), through the off-the-shelf `pi-acp` (run with `npx`). pi-acp ignores ACP's MCP servers and can't pass pi flags, so it runs `scripts/pi-construct` (`PI_ACP_PI_COMMAND`), which adds pen's lockdown (no skills, prompt templates or AGENTS.md; pen's system prompt from `PEN_SYSTEM_PROMPT`; `--tools` allowing only pen's tools, or `--no-tools` for one-off runs) and loads the off-the-shelf `pi-mcp-adapter` extension (a pen dependency) with a `--mcp-config` file written in the agent's folder (bearer token from `PEN_MCP_TOKEN`); its tools are named `mcp__pen_<tool>` (`penToolName` also takes pi 1.0's `mcp__pen__<tool>`). The writer's own pi extensions still load: self-hosted model providers live there. A chat stays on the agent it was started on (stored in the chat file) and switching chats switches the process; pi chats come back after a restart with `session/load`, whose replay is ignored, and pi-acp's hello and extension notices (sent as message text) are dropped. pi-acp runs `/compact` itself (pi's own compaction) but answers with a plain message ("Compaction completed." and the summary) rather than `compaction_update`s, so a pi compaction shows as a message in the log, not as a compaction.

### ChatGPT subscription

With pi installed, **Settings → Construct → Codex OAuth access token** accepts the `access_token` from a ChatGPT Codex login, not an API key, refresh token or whole credentials file. Use HTTPS or localhost and restrict access to pen: everyone using the library can use the subscription. Pick an `openai-codex` GPT model in a new chat. The displayed expiry comes from the token; only OpenAI can confirm access. Replace expired tokens manually, or use pi’s own login on the server for automatic renewal.

The token is stored in `PEN_CACHE_DIR` (owner-only file, lost on cache cleanup), not in exported model settings or pi’s login. Removing it restores pi’s own configuration for new processes. Already running chats can retain the old token until stopped.

## Models

The model picker lists every agent's models (`/api/construct/models`, each agent started once and asked, kept 10 min); another agent's model starts a new chat (`switch` action). Default models (`lib/construct/models.ts`, refs like `pi:namyra/x`) for new chats, transcribing notes and quick actions live in `PEN_DIR/.pen-construct.json` (`/api/construct/settings`, the Construct section of `/settings`, included in exports); unset is Claude Code's default, and an agent that can't run falls back to it.

## One-off runs and quick actions

One-off runs (`lib/oneoff.ts`, `lib/construct/ask.ts`: a fresh agent with no tools, one prompt, the model picked through ACP's model option) have no silence limit, only 20 min overall, since a self-hosted model may take minutes to load; their routes answer as JSON lines with a newline every 20 s (`lib/ndjson.ts`) so nginx's 60 s idle timeout never cuts them. Quick actions (Synonyms, Meaning, the grammar popover's Ask Construct, and [Cadence's](cadence.md#construct) questions) are one-off: `POST /api/docs/<id>/construct/quick` streams the answer (`lib/useQuickAnswer.ts`) into `components/QuickAnswer.tsx`, a popover over the selection (Cadence's into its panel) (offered synonyms become buttons, `alternativesIn`), with Continue in Construct sending the same question to the chat; closing it stops the run.

## Citations

Citations (`lib/cite.ts`, `lib/passage.ts`): Construct links passages as `pen:L120`, `pen:L120-L134`, `pen:v/<version>/L40`, `pen:codex/<entry>` or `pen:global/<entry>` (a Global Codex entry); the panel renders them as chips. When a turn ends, the session adds the cited lines' opening words (`?q=`, `?qe=`) to the stored transcript only (the agent's own history is untouched), and a click finds the passage by that text first, the line number second. From a Codex entry's page a click goes to `/d/<id>?cite=…`.

## grammar_check

Construct's `grammar_check` (`lib/construct/grammarCheck.ts`) checks the saved manuscript (or a Codex entry, a heading or a line range) the way the editor does: markdown parsed into the editor's document, `textBlocks`, the library's grammar settings, flags from `lib/grammarServer.ts` (so paragraphs the editor checked are cached for it, and the other way round); each block is matched to its markdown line by its opening words (`blockLines`, `lineOf` in `lib/grammarText.ts`) for `pen:L` citations.
