# Paste bug: pasted markdown is escaped, not formatted

**Status: found, not yet fixed.** Investigated against a scratch library (`next dev` on :3105, `PEN_DIR=/tmp/pen-probe-lib`), never the writer's pen.

## What happens now

`usePenEditor` (`lib/usePenEditor.ts`) only *counts* pasted words (`handlePaste`, which returns `false` and lets the paste go ahead); the paste itself is ProseMirror's default. For a clipboard carrying `text/plain` and no `text/html`, ProseMirror (`parseFromClipboard` in `prosemirror-view`) makes **one paragraph per line, as literal text** — markdown is not read. Tiptap StarterKit's paste rules then add *inline* marks only.

Pasting this as plain text:

```
## Chapter One

She said **bold** and *italic* with `code`.

- one
- two

> a quote

1. first
2. second

---

A [link](https://example.com).
```

came out as: `## Chapter One`, `- one`, `> a quote`, `1. first`, `---` and the link syntax all as plain paragraphs, while `**bold**`, `*italic*` and `` `code` `` were correctly marked. The DOM was `<p>## Chapter One</p><p>- one</p>…`.

Then `editor.getMarkdown()` runs pen's text escaping (`lib/markdownEscape.ts`), which guards what could open a block at the start of a paragraph line, so the file on disk ends up with:

```
\## Chapter One

\- one

\> a quote

1\. first

\---

A \[link\]([https://example.com](https://example.com)).
```

That's the escaping the writer sees, and it keeps the text literal: it reads back as the same paragraphs on reload.

## Paste is the odd one out

Every other way text gets into pen reads markdown:

- **Loading a file**: `contentType: "markdown"`, the editor's own `MarkdownManager` (pen's `PenMarkdown` in `lib/markdownEscape.ts`).
- **Typing**: input rules apply — `## ` makes a heading, `- ` a bullet list, `**x**` bold, `---` a scene break (all verified in the browser).
- **Rich-text paste** (`text/html`: a browser, Google Docs, another pen editor) goes through ProseMirror's HTML parser and formats fine.
- **Plain-text paste**: nothing. It stays literal, and the escaper then locks it in.

## Proposed fix

Read plain-text pastes through the editor's own markdown parser and insert the result.

1. In `handlePaste` (`lib/usePenEditor.ts`): skip when the clipboard also carries `text/html` (rich paste stays on the HTML path), or when the cursor is in code (`$from.parent.type.spec.code` — covers code blocks *and* pen's comment blocks, which are meant to stay plain).
2. Parse the clipboard's `text/plain` with the editor's markdown manager (`editor.markdown`, i.e. `PenMarkdown`, so pen's `PenOrderedList` and comment tokenizers apply) and turn the JSON into schema nodes. If nothing parses — a markdown table (pen has no tables), whitespace-only text — fall back to today's behaviour so nothing is silently dropped.
3. Build the ProseMirror `Slice` with open edges **only** when the current block is a textblock *and* the first/last parsed node is a paragraph. Then prose pasted mid-sentence still splices into the sentence (unchanged), while block markdown breaks out into real blocks.

   The obvious hook, `editorProps.clipboardTextParser`, can't do this: ProseMirror recomputes the open depth itself (`Slice.maxOpen(normalizeSiblings(…))`) and swallows a pasted heading into the paragraph the cursor sits in — measured: `Starting text.` + `## Chapter One` came out as one paragraph, `Starting text.## Chapter One`. Hence doing the insertion in `handlePaste`.

4. Keep the existing word count first in the same handler, so the writing stats (`docs/stats.md`) still treat the paste as pasted words.

### Verified in the browser with this logic

- Headings, bullet and ordered lists, quotes, `---` as the scene break, `%% note %%` as a pen comment, links, bold/italic/code all come out formatted; pasting a whole chapter at the end of a paragraph produces the whole block structure and leaves that paragraph intact.
- Saved and reloaded: the file round-trips clean — no `\#`, no trailing spaces — and reads back identical.
- `line one\nline two` stays one paragraph holding the newline, which is how pen already shows a hard-wrapped paragraph from a file (`white-space: pre-wrap` on the editor), and it saves without trailing spaces.
- Pasting pen's own escaped text (`\- Who's there?`, `2\. Not sure`) round-trips: it parses back to the text, and re-escapes on save.
- Curly quotes in a pasted text still straighten (`StraightQuotes`, `lib/quotes.ts`): it works off changed ranges, not the paste path.
- Pasting into a code block or a comment block refuses (code spec) and falls back to literal, as now.
- Replacing a selection with markdown gives the block structure too.

### One consequence to decide

A pasted line starting with `- ` or `2. ` becomes a list — the same as typing it today. So pasting dialogue:

```
- Who's there?
- It's me.
```

becomes a bullet list. Consistent with typing, but if those should stay paragraphs, fall back to literal text when the paste has no blank lines (a single run of lines keeps its shape).

Dragging text into the editor keeps today's behaviour (the fix is in `handlePaste`, not `clipboardTextParser`, for the reason in 3).

## Files to change

| File | Change |
| --- | --- |
| `lib/markdownPaste.ts` | new: `markdownPasteSlice(manager, schema, text, $from) → Slice \| null`, kept free of pen imports so it loads in plain Node tests, like `lib/markdownEscape.ts` |
| `lib/usePenEditor.ts` | call it in `handlePaste`; dispatch the slice and return `true`, otherwise fall back as now |
| `tests/markdown-paste.test.ts` | new unit tests: block markdown, prose splicing mid-paragraph, the empty-parse fallback, code and comment blocks refused, round-trip |
| `e2e/editor.spec.ts` | browser test: paste markdown into a manuscript → heading, lists, quote, scene break; prose pasted mid-sentence still splices; the saved file matches |
| `docs/editor.md` | a paragraph on how pastes are read |

Check with `npm test`, `npm run typecheck`, `npm run lint` and the browser suite (`nix develop .#e2e --command npm run test:e2e`, see [testing](testing.md)).

## Reproducing it

`node_modules` may need `npm ci` (Node comes from `nix develop`, see [development](development.md)). Start a dev server over a scratch library, open a book, click in it, and paste markdown typed somewhere else:

```bash
mkdir -p /tmp/pen-probe-lib
PEN_DIR=/tmp/pen-probe-lib/data PEN_CACHE_DIR=/tmp/pen-probe-lib/cache npx next dev -p 3105
```

The Tiptap instance is reachable as `document.querySelector(".ProseMirror").editor`; `editor.getMarkdown()` shows the escaping and `editor.markdown.parse(text)` shows what the editor's own parser makes of the same text.
