"use client";

import { type Editor, EditorContent } from "@tiptap/react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, createEntry, moveEntry, saveVersion as postVersion } from "@/lib/api";
import { type Citation, findPassage, parseCitation } from "@/lib/cite";
import { textWithoutComments } from "@/lib/comments";
import type { PromptContext } from "@/lib/construct/types";
import { entryBackupKey, entryHref, type EntryRef, entryOfHref, entryOfRef, refOf } from "@/lib/entryRef";
import { CODEX_GRAMMAR } from "@/lib/grammar";
import { grammar, useGrammarEnabled } from "@/lib/grammarClient";
import { focusFromMargin } from "@/lib/marginFocus";
import { matches, ROOMY, WIDE } from "@/lib/media";
import { showPassage } from "@/lib/passage";
import { buildCommands, buildPlaces, type DrawerTab } from "@/lib/penCommands";
import type { Spot } from "@/lib/spot";
import { GLOBAL } from "@/lib/ids";
import { local, session } from "@/lib/storage";
import { moveSection, sectionWords } from "@/lib/sections";
import { slugify, wordCount } from "@/lib/text";
import type { Story } from "@/lib/useAutosave";
import { focusText, useCodexPanel } from "@/lib/useCodexPanel";
import { useDocScan, useEditorDoc } from "@/lib/useEditorDoc";
import { useFocusMode } from "@/lib/useFocusMode";
import { useKeys } from "@/lib/useKeys";
import { useLibrary } from "@/lib/useLibrary";
import { useMedia } from "@/lib/useMedia";
import { useSpot } from "@/lib/useSpot";
import { setSteady, useSteady } from "@/lib/useSteady";
import { HEADINGS } from "@/lib/usePenEditor";
import { useTheme, THEME_LABEL, type Theme } from "@/lib/useTheme";
import { useVersionPreview } from "@/lib/useVersionPreview";
import { useWindowKeys } from "@/lib/useWindowKeys";
import { askDraft, constructPrompt, pickedWords, type QuickKind, requestLookUp } from "@/lib/wordTools";
import CadencePanel, { CadenceView } from "./Cadence";
import Codex from "./Codex";
import CodexPanel from "./CodexPanel";
import ConflictBanner from "./ConflictBanner";
import Construct, { type ConstructHandle } from "./Construct";
import Drawer from "./Drawer";
import { useFind } from "./FindBar";
import WordStats from "./WordStats";
import DropImport from "./DropImport";
import EditorTopBar from "./EditorTopBar";
import FocusControls from "./FocusControls";
import GrammarPane, { GrammarCount } from "./GrammarPane";
import CommentsPane, { CommentsCount } from "./CommentsPane";
import GrammarPopover from "./GrammarPopover";
import QuickAnswer, { type Quick } from "./QuickAnswer";
import WordTools from "./WordTools";
import { IconBack, IconCadence, IconCodex, IconComment, IconGrammar, IconHistory, IconOutline } from "./icons";
import History from "./History";
import Outline, { type Heading } from "./Outline";
import Palette, { type PaletteMode, usePaletteLists } from "./Palette";
import Toolbar from "./Toolbar";
import VersionPreview from "./VersionPreview";

/** sessionStorage: put the cursor in the next page's text (set by the jumps, Ctrl+Shift+M and so on). */
const FOCUS_ON_ARRIVAL = "pen:focus-on-arrival";

/** The drawer's tabs: an icon each, named in a tooltip. */
const DRAWER_TABS: Record<DrawerTab, { name: string; Icon: (p: React.SVGProps<SVGSVGElement>) => React.ReactNode }> = {
  contents: { name: "Contents", Icon: IconOutline },
  codex: { name: "Codex", Icon: IconCodex },
  history: { name: "History", Icon: IconHistory },
  grammar: { name: "Grammar", Icon: IconGrammar },
  cadence: { name: "Cadence", Icon: IconCadence },
  comments: { name: "Comments", Icon: IconComment },
};

/** localStorage: Cadence was open beside the manuscript, so it opens again. */
const CADENCE_OPEN = "pen:cadence";

/** A question about some text in `editor`, for Construct: a quick answer (`send`), or left in the chat's input. */
type AskConstruct = (text: string, range: { from: number; to: number }, send: boolean, kind?: QuickKind) => void;

type Props = {
  /** The book, or GLOBAL for an entry of the Global Codex (on its own page, /codex/<entry>). */
  projectId: string;
  /** The manuscript itself, or one of its codex entries. */
  kind: "manuscript" | "entry";
  initial: Story;
  /** Codex entry to open beside the manuscript (from `?entry=`, a ref: see lib/entryRef.ts). */
  initialEntry?: string;
  /** A Construct citation to show once the manuscript is loaded (from `?cite=`). */
  initialCite?: string;
  /** Where the writer last was in this manuscript or entry. */
  initialSpot?: Spot;
  /** The Codex entry viewed last, for the top bar's switch (manuscript only). */
  lastEntry?: { id: string; title: string };
  /** Codex entries by when they were viewed, the most recent first (for the quick switcher). */
  recentEntries?: string[];
  /** Whether pen's AI features are on (an agent was found on the server): Construct and its questions. */
  ai: boolean;
};

export default function Pen({
  projectId,
  ai,
  kind,
  initial,
  initialEntry,
  initialCite,
  initialSpot,
  lastEntry,
  recentEntries,
}: Props) {
  const isEntry = kind === "entry";
  /** The Global Codex's own page: an entry with no book around it. */
  const isGlobal = projectId === GLOBAL;
  const headingNames = HEADINGS[kind];
  const router = useRouter();
  const lib = useLibrary();
  const focusMode = useFocusMode();
  const keys = useKeys();
  const steady = useSteady();
  const roomy = useMedia(ROOMY);
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [active, setActive] = useState<number | null>(null);
  const [words, setWords] = useState(0);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [constructOpen, setConstructOpen] = useState(false);
  const [codexKey, setCodexKey] = useState(0);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>(isEntry || initialEntry ? "codex" : "contents");
  const [historyKey, setHistoryKey] = useState(0);
  const [typing, setTyping] = useState(false);
  const [progress, setProgress] = useState(0);

  const { editor, status, savedAt, reachedAt, conflict, leave, adopt, pull, resolveConflict } = useEditorDoc({
    kind,
    initial,
    url: isEntry ? `/api/docs/${projectId}/codex/${initial.id}` : `/api/docs/${projectId}`,
    backupKey: isEntry ? entryBackupKey(projectId, initial.id) : `pen:backup:${projectId}`,
    onEdit: () => setTyping(true),
    // A manuscript gets a version first, so nothing is lost.
    beforeStraightening: async () => {
      if (isEntry) return true;
      const saved = await postVersion(projectId, "Before straightening quotes").then(
        () => true,
        () => false,
      );
      if (saved) setHistoryKey((k) => k + 1);
      return saved;
    },
  });

  // A saved version shown over the manuscript.
  const versions = useVersionPreview({
    docId: initial.id,
    onOpen: () => setOutlineOpen(false),
    beforeRestore: leave,
    onRestored: (story) => {
      adopt(story);
      setHistoryKey((k) => k + 1);
    },
  });
  const { preview } = versions;

  // The Codex entry open beside the manuscript, and which editor the toolbar serves.
  const panel = useCodexPanel({ projectId, enabled: !isEntry, initialEntry, editor });
  const { entry: panelEntry, editor: panelEditor, title: panelTitle, inPanel } = panel;
  /** Whose entry is beside the manuscript: the book's, or the Global Codex's. */
  const panelRef = panelEntry ? entryOfRef(projectId, panelEntry) : null;
  /** The entry this page shows, on its own page or beside the manuscript. */
  const shownEntry: EntryRef | null = isEntry ? { owner: projectId, id: initial.id } : panelRef;

  // Reopen where the writer left off, unless a citation brought them here.
  const spotUrl = `/api/docs/${projectId}/spot`;
  const spot = useSpot({
    editor,
    url: spotUrl,
    entry: isEntry ? initial.id : null,
    initial: initialCite ? undefined : initialSpot,
    paused: !!preview,
  });

  // Derive outline + word counts from the document, lightly debounced.
  useDocScan(editor, (doc) => {
    const hs: Omit<Heading, "words">[] = [];
    /** Words from each heading to the next; those before the first heading belong to none. */
    const own: number[] = [];
    let total = 0;
    doc.forEach((node, offset) => {
      const text = textWithoutComments(node);
      const n = wordCount(text);
      total += n;
      if (node.type.name === "heading") {
        hs.push({ pos: offset, level: node.attrs.level as number, text: text.trim() });
        own.push(n);
      } else if (own.length) own[own.length - 1] += n;
    });
    const counts = sectionWords(hs.map((h) => h.level), own);
    setHeadings(hs.map((h, i) => ({ ...h, words: counts[i] })));
    setWords(total);
  });

  // Track the heading in view and overall reading progress.
  useEffect(() => {
    if (!editor) return;
    let raf = 0;
    const measure = () => {
      raf = 0;
      const max = document.documentElement.scrollHeight - window.innerHeight;
      setProgress(max > 0 ? Math.min(1, window.scrollY / max) : 0);
      let current: number | null = headings[0]?.pos ?? null;
      for (const h of headings) {
        // Positions lag the doc until the debounced rescan and may land on a text node meanwhile.
        const el = editor.view.nodeDOM(h.pos);
        if (el instanceof HTMLElement && el.getBoundingClientRect().top < window.innerHeight * 0.3) current = h.pos;
      }
      setActive(current);
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(measure);
      setTyping(false);
    };
    measure();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      cancelAnimationFrame(raf);
    };
  }, [editor, headings]);

  // Lift the toolbar above the on-screen keyboard (iOS doesn't resize the layout).
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      document.documentElement.style.setProperty("--kb", `${kb}px`);
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, []);

  // Chrome fades while typing and returns on pointer movement.
  useEffect(() => {
    const wake = () => setTyping(false);
    window.addEventListener("mousemove", wake);
    return () => window.removeEventListener("mousemove", wake);
  }, []);

  // Empty until the editor has been scanned.
  const h1 = headings.find((h) => h.level === 1)?.text;
  const title = h1 || "Untitled";

  const exportMarkdown = () => {
    if (!editor) return;
    const blob = new Blob([editor.getMarkdown()], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slugify(title) || initial.id}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // ─── Construct citations ───────────────────────────────────
  /** Jump to a passage Construct cited. False when it can't be found any more. */
  const cite = async (c: Exclude<Citation, { kind: "codex" }>, href: string): Promise<boolean> => {
    // Passages live on the manuscript's page; the Global Codex has none.
    if (isGlobal) return false;
    if (isEntry) {
      void go(`/d/${projectId}?cite=${encodeURIComponent(href)}`);
      return true;
    }
    // Below this width Construct covers the text.
    if (!matches(WIDE)) setConstructOpen(false);
    if (c.kind === "version") return versions.showCited(c.version, c);
    if (!editor) return false;
    const range = findPassage(editor.state.doc, editor.getMarkdown().split("\n"), c);
    if (!range) return false;
    await versions.hide(); // the draft, drawn again before measuring it
    showPassage(editor.view, range);
    return true;
  };

  // A citation followed here from a Codex entry's page (?cite=).
  useEffect(() => {
    const c = editor && initialCite ? parseCitation(initialCite) : null;
    if (c && c.kind !== "codex") void cite(c, initialCite!);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  const jump = (h: { pos: number }) => {
    if (!editor) return;
    const el = editor.view.nodeDOM(h.pos) as HTMLElement | null;
    el?.scrollIntoView({ behavior: "smooth", block: "start" });
    editor.commands.setTextSelection(h.pos + 1);
    setOutlineOpen(false);
  };
  /** The Contents tab moved heading i's section before heading j (or to the end). */
  const moveSectionTo = (i: number, j: number) => {
    if (!editor) return;
    const tr = moveSection(editor.state, headings.map((h) => h.level), i, j);
    if (tr) editor.view.dispatch(tr);
  };

  // Save before leaving this document, whichever way we leave.
  const go = async (href: string) => {
    await Promise.all([leave(), panel.leave(), spot.leave()]);
    router.push(href);
  };
  const goLibrary = () => go("/?library");
  const openSettings = () => go(isGlobal ? "/settings" : `/d/${projectId}/settings`);
  const grammarOn = useGrammarEnabled();
  // A Codex entry's page has nothing to list unless entries are checked.
  const grammarList = !isEntry || CODEX_GRAMMAR;
  const toggleGrammar = () => grammar.setEnabled(!grammarOn);

  // ─── Codex entry beside the manuscript ─────────────────────
  const openEntry = async (eid: string) => {
    setOutlineOpen(false);
    closeCadence(); // they share the slot
    if ((await panel.open(eid)) && !matches(ROOMY)) setConstructOpen(false);
  };
  const closeEntry = panel.close;

  // ─── Cadence: in the Codex entry's slot, else the drawer's tab ───
  const [cadenceOpen, setCadenceOpen] = useState(false);
  const closeCadence = () => {
    setCadenceOpen(false);
    local.set(CADENCE_OPEN, null);
  };
  const openCadence = async () => {
    setOutlineOpen(false);
    if (!matches(WIDE)) return showTab("cadence");
    await closeEntry();
    if (!matches(ROOMY)) setConstructOpen(false);
    setCadenceOpen(true);
    local.set(CADENCE_OPEN, "1");
  };
  const toggleCadence = () => void (cadenceOpen ? closeCadence() : openCadence());
  // Opens again where it was left open (unless an entry came with the address),
  // and when there's room again; with no room it goes.
  const wide = useMedia(WIDE);
  useEffect(() => {
    if (wide === false) setCadenceOpen(false);
    else if (wide && !isEntry && !panelEntry && local.get(CADENCE_OPEN)) setCadenceOpen(true);
    // Only when the width changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wide]);
  /** Something in the Codex entry's slot: an entry, or Cadence. */
  const slotOpen = !!panelEntry || cadenceOpen;
  /** Make room for Construct. */
  const closeSlot = () => (cadenceOpen ? closeCadence() : void closeEntry());
  // Drop the panel without saving: its file is gone.
  const dropEntry = () => {
    panel.drop();
    setCodexKey((k) => k + 1);
  };
  // ─── Switching between the manuscript and the Codex entry viewed last ───
  const [last, setLast] = useState(lastEntry ?? null);
  // Any entry opened counts, beside the manuscript or on its own page, in its
  // own Codex's spot.json (a Global Codex entry beside a book counts there).
  const shownOwner = shownEntry?.owner;
  const shownId = shownEntry?.id;
  useEffect(() => {
    if (!shownOwner || !shownId) return;
    void api(`/api/docs/${shownOwner}/spot`, { method: "PUT", json: { entry: shownId } }).catch(() => {});
  }, [shownOwner, shownId]);
  // The switch and the recent entries are this page's own Codex's.
  const visited = shownOwner === projectId ? (shownId ?? null) : null;
  useEffect(() => {
    if (panelEntry && panelRef?.owner === projectId) {
      setLast((l) => ({ id: panelEntry, title: panelTitle || (l?.id === panelEntry ? l.title : panelEntry) }));
    }
    // panelRef follows panelEntry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panelEntry, panelTitle, projectId]);

  /**
   * Manuscript ⇄ the last entry: a page of its own on phones, the side panel where there's
   * room. With the panel open, the cursor goes between the two and the panel stays.
   */
  const switchView = () => {
    if (isEntry) return toManuscript();
    return panelEntry && inPanel ? toManuscript() : toCodex();
  };
  const switchLabel = isEntry
    ? isGlobal
      ? "Library"
      : "Back to the manuscript"
    : panelEntry
      ? inPanel
        ? "Back to the manuscript"
        : `Codex: ${panelTitle || panelEntry}`
      : last
        ? `Codex: ${last.title}`
        : "Codex";

  /** Codex and Construct links: entries open beside the manuscript when there's room. */
  const open = (href: string) => {
    if (isEntry) return go(href);
    const entry = entryOfHref(href);
    if (entry && (entry.owner === projectId || entry.owner === GLOBAL) && matches(WIDE)) return openEntry(refOf(entry));
    // Codex navigates home after deleting the open entry.
    if (href === `/d/${projectId}` && panelEntry) return dropEntry();
    return go(href);
  };

  // No room for both: close Construct (the panel closes itself when there's no room for it).
  useEffect(() => {
    if (roomy === false && panelEntry && constructOpen) setConstructOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomy]);

  // The toolbar and Construct follow whichever editor was used last.
  const toolEditor = inPanel ? panelEditor : editor;
  const onPanelTyping = useCallback(() => setTyping(true), []);

  // ─── Construct ─────────────────────────────────────────────
  /** Where the writer is in `ed`, and what they've selected there (or in `range`). */
  const contextIn = (ed: Editor | null, range?: { from: number; to: number }): PromptContext => {
    const here = ed && ed === panelEditor ? panelRef : isEntry ? shownEntry : null;
    const context: PromptContext = here ? { entry: here.id, ...(here.owner === GLOBAL && { global: true as const }) } : {};
    const sel = range ?? (ed && !ed.state.selection.empty ? ed.state.selection : null);
    if (ed && sel) {
      const text = ed.state.doc.textBetween(sel.from, sel.to, "\n").trim();
      if (text) context.selection = text;
      const $from = ed.state.doc.resolve(sel.from);
      if (text && $from.sameParent(ed.state.doc.resolve(sel.to)) && $from.parent.isTextblock) {
        context.paragraph = $from.parent.textContent;
      }
    }
    return context;
  };
  const constructContext = () => contextIn(toolEditor);

  // Look-up and grammar buttons that ask Construct: a quick answer in a popover
  // (the quick-action model, outside the chat), or a question left in the
  // chat's input to finish.
  const construct = useRef<ConstructHandle>(null);
  const [quick, setQuick] = useState<Quick | null>(null);
  const closeQuick = useCallback(() => setQuick(null), []);
  const askConstruct = (ed: Editor): AskConstruct => (text, range, send, kind) => {
    if (!send) return askChat(ed, text, range, false);
    const context = contextIn(ed, range);
    setQuick({ id: Date.now(), editor: ed, from: range.from, to: range.to, text: ed.state.doc.textBetween(range.from, range.to, " ", " "), prompt: text, context, kind });
  };
  const askChat = (ed: Editor, text: string, range: { from: number; to: number }, send: boolean) => {
    construct.current?.ask({ text, context: contextIn(ed, range), send });
    setOutlineOpen(false);
    if (!constructOpen && slotOpen && ed !== panelEditor && !matches(ROOMY)) closeSlot();
    setConstructOpen(true);
  };
  /** Cadence's questions, when AI is on: answered in Cadence, or carried on in the chat. */
  const cadenceAsk = ai
    ? {
        projectId,
        onContinue: (text: string) => {
          construct.current?.ask({ text, context: {}, send: true });
          setOutlineOpen(false);
          if (!constructOpen && slotOpen && !matches(ROOMY)) closeSlot();
          setConstructOpen(true);
        },
      }
    : undefined;
  const beforeConstruct = async () => {
    await Promise.all([leave(), panel.leave()]);
  };
  const onCodexChange = ({ entry, action, to, global }: { entry: string; action: string; to?: string; global?: boolean }) => {
    setCodexKey((k) => k + 1);
    const owner = global ? GLOBAL : projectId;
    // A move goes to the other Codex: the Global Codex, or from it into this book.
    const moved = action === "moved" && to ? { owner: owner === GLOBAL ? projectId : GLOBAL, id: to } : null;
    if (owner === projectId && entry === last?.id) {
      if (action === "deleted" || action === "moved") setLast(null);
      if (action === "renamed" && to) setLast({ ...last, id: to });
    }
    if (!isEntry) {
      if (panelRef?.owner !== owner || panelRef.id !== entry) return;
      if (action === "edited") void panel.pull();
      if (action === "renamed" && to) panel.renamed(refOf({ owner, id: to }));
      if (action === "deleted") dropEntry();
      if (moved) panel.renamed(refOf(moved));
      return;
    }
    if (owner !== projectId || entry !== initial.id) return;
    if (action === "edited") void pull(); // skipped if we have unsaved typing: the next save then conflicts
    if (action === "renamed" && to) router.replace(entryHref(projectId, to));
    if (moved) router.replace(entryHref(moved.owner, moved.id));
  };
  // Construct changed the manuscript: take it, if it's this page's (skipped over unsaved typing, as above).
  const onManuscriptChange = () => {
    if (!isEntry) void pull();
  };
  /** Move an entry between the book's Codex and the Global Codex, following it if it's the one shown. */
  const moveTo = async (from: EntryRef, to: string) => {
    const shown = shownEntry?.owner === from.owner && shownEntry.id === from.id;
    if (shown) await (isEntry ? leave() : panel.leave()); // what's typed goes with it
    const id = await moveEntry(from.owner, from.id, to);
    local.set(entryBackupKey(from.owner, from.id), null);
    setCodexKey((k) => k + 1);
    if (from.owner === projectId && from.id === last?.id) setLast(null);
    if (!shown) return;
    if (isEntry) return go(entryHref(to, id));
    panel.renamed(refOf({ owner: to, id }));
  };
  const { importFile: importDoc } = lib;
  const importFile = useCallback(
    async (file: File) => {
      await leave();
      await importDoc(file);
    },
    [leave, importDoc],
  );

  const toggleFocus = () => {
    setOutlineOpen(false);
    setConstructOpen(false);
    focusMode.toggle();
  };
  const toggleConstruct = () => {
    setOutlineOpen(false);
    if (!constructOpen && slotOpen && !matches(ROOMY)) closeSlot();
    setConstructOpen((o) => !o);
  };

  // ─── Quick switcher (Ctrl+O) and commands (Ctrl+P, Ctrl+K) ──────
  const [palette, setPalette] = useState<PaletteMode | null>(null);
  /** The editor that had the cursor when the palette opened, to give it back. */
  const paletteFrom = useRef<Editor | null>(null);
  const paletteFocus = useRef<HTMLElement | null>(null);
  const lists = usePaletteLists(projectId, !!palette);
  const [recent, setRecent] = useState(recentEntries ?? []);
  useEffect(() => {
    if (visited) setRecent((r) => [visited, ...r.filter((e) => e !== visited)]);
  }, [visited]);
  const { cycle: cycleTheme } = useTheme();
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 3000);
    return () => clearTimeout(t);
  }, [notice]);

  const togglePalette = (mode: PaletteMode) => {
    if (palette === mode) return closePalette(true);
    if (!palette) {
      paletteFrom.current = toolEditor?.isFocused ? toolEditor : null;
      // Anything else that had focus (Construct's input, a button) gets it back too.
      const el = document.activeElement;
      paletteFocus.current = !paletteFrom.current && el instanceof HTMLElement && el !== document.body ? el : null;
    }
    setPalette(mode);
  };
  const closePalette = (refocus: boolean) => {
    setPalette(null);
    const ed = paletteFrom.current;
    const el = paletteFocus.current;
    if (refocus && ed && !ed.isDestroyed) requestAnimationFrame(() => ed.view.focus());
    else if (refocus && el?.isConnected) requestAnimationFrame(() => el.focus());
  };
  useWindowKeys((e) => {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
    const k = e.key.toLowerCase();
    const mode: PaletteMode | null = k === "o" ? "go" : k === "p" || k === "k" ? "do" : null;
    if (!mode) return;
    // Before the browser's Open and Print, and before the editor sees it.
    e.preventDefault();
    e.stopPropagation();
    togglePalette(mode);
  });

  // ─── Jumping between the manuscript, the Codex and Construct ───
  /** To another page, with the cursor in its text once it opens. */
  const goAndFocus = (href: string) => {
    session.set(FOCUS_ON_ARRIVAL, String(Date.now()));
    return go(href);
  };
  useEffect(() => {
    if (!editor) return;
    const at = Number(session.get(FOCUS_ON_ARRIVAL));
    session.set(FOCUS_ON_ARRIVAL, null);
    if (Date.now() - at < 10_000) focusText(editor);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  const toManuscript = () => {
    setOutlineOpen(false);
    if (isGlobal) return goLibrary(); // no manuscript here
    if (isEntry) {
      const beside = matches(WIDE);
      return goAndFocus(beside ? `/d/${projectId}?entry=${encodeURIComponent(initial.id)}` : `/d/${projectId}`);
    }
    if (preview) versions.close();
    focusText(editor);
  };
  /** The entry beside the manuscript, else the one viewed last, else the Codex's list. */
  const toCodex = () => {
    if (isEntry) {
      setOutlineOpen(false);
      return focusText(editor);
    }
    const beside = matches(WIDE);
    if (beside && panelEntry) {
      setOutlineOpen(false);
      return panel.focus();
    }
    if (!last) return showTab("codex");
    if (!beside) return goAndFocus(entryHref(projectId, last.id));
    panel.focus();
    return openEntry(last.id);
  };
  /** Closed from its ✕ or the palette: the cursor goes back to the text. */
  const closeConstruct = () => {
    setConstructOpen(false);
    focusText(toolEditor);
  };
  const toConstruct = () => {
    if (constructOpen) setOutlineOpen(false);
    else toggleConstruct();
    construct.current?.focus();
  };
  useWindowKeys((e) => {
    if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey) return;
    const jump = { e: switchView, m: toManuscript, x: toCodex, a: ai ? toConstruct : undefined }[e.key.toLowerCase()];
    if (!jump) return;
    e.preventDefault();
    e.stopPropagation();
    closePalette(false);
    void jump();
  });

  // ─── Find and replace (Ctrl+F, Ctrl+H) ─────────────────────
  // In the editor used last; none while a version preview covers the manuscript.
  const { openFind, findBar } = useFind({
    target: preview && !inPanel ? null : toolEditor,
    shown: preview ? [panelEditor] : [editor, panelEditor],
    onOpen: () => {
      closePalette(false);
      setOutlineOpen(false);
    },
    onReplaced: (n) => setNotice(n ? `Replaced ${n} ${n === 1 ? "match" : "matches"}` : "Nothing to replace"),
  });

  const showTab = (tab: DrawerTab) => {
    setDrawerTab(tab);
    setOutlineOpen(true);
  };
  const saveVersion = async (label: string) => {
    try {
      await leave(); // the version should include the latest keystrokes
      await postVersion(initial.id, label);
      setHistoryKey((k) => k + 1);
      setNotice(label ? `Saved version “${label}”` : "Saved a version");
    } catch {
      setNotice("Couldn’t save the version.");
    }
  };
  const newEntry = async () => {
    try {
      const eid = await createEntry(projectId);
      setCodexKey((k) => k + 1);
      void open(entryHref(projectId, eid));
    } catch {
      setNotice("Couldn’t create the entry.");
    }
  };

  // ─── The palette's lists (lib/penCommands.ts) ──────────────
  const shared = {
    projectId,
    isEntry,
    here: visited,
    panelEntry: panelEntry ? { id: panelEntry, title: panelTitle || panelEntry } : null,
    last,
    switchLabel,
    hint: keys.key,
  };
  const places = () =>
    buildPlaces({
      ...shared,
      recent,
      entries: lists.entries,
      globalEntries: lists.globalEntries,
      globalHere: panelRef?.owner === GLOBAL ? panelRef.id : null,
      books: lists.books,
      headings,
      switchView,
      openEntry: (eid) => void open(entryHref(projectId, eid)),
      // In a book; on the Global Codex's page its entries are the Codex above.
      openGlobalEntry: isGlobal ? undefined : (eid) => void open(entryHref(GLOBAL, eid)),
      jumpTo: (h) => {
        const had = !!paletteFrom.current;
        jump(h);
        if (had && editor) requestAnimationFrame(() => editor.view.focus());
      },
      openBook: (id) => void go(`/d/${id}`),
    });
  const commands = () => {
    const ed = paletteFrom.current ?? toolEditor;
    const picked = ed ? pickedWords(ed.state) : null;
    const theme: Theme = (document.documentElement.dataset.theme as Theme | undefined) ?? "auto";
    const nextTheme: Theme = theme === "auto" ? "light" : theme === "light" ? "dark" : "auto";
    const ask = (kind: "synonyms" | "meaning" | "ask") => {
      if (!ed || !picked) return;
      if (kind === "ask") askConstruct(ed)(askDraft(picked.text), picked, false);
      else askConstruct(ed)(constructPrompt(kind, picked.text), picked, true, kind);
    };
    const openConstruct = () => {
      if (!constructOpen) toggleConstruct();
    };
    return buildCommands({
      ...shared,
      ai,
      canFind: !!(toolEditor && (!preview || inPanel)),
      inPanel,
      picked: picked?.text ?? null,
      constructOpen,
      grammarOn,
      grammarList,
      cadenceOpen,
      focus: focusMode.focus,
      steady,
      nextTheme: THEME_LABEL[nextTheme],
      run: {
        goTo: () => togglePalette("go"),
        switchView,
        toManuscript,
        toCodex: () => void toCodex(),
        toConstruct,
        library: goLibrary,
        showTab,
        find: (mode) => void openFind(mode),
        lookUp: () => ed && requestLookUp(ed),
        ask,
        closeConstruct,
        newChat: () => {
          openConstruct();
          construct.current?.newChat();
        },
        compactChat: () => {
          openConstruct();
          construct.current?.compact();
        },
        toggleGrammar,
        toggleCadence,
        saveVersion: (label) => void saveVersion(label),
        newEntry: () => void newEntry(),
        closeEntry: () => void closeEntry(),
        expandEntry: () => panelRef && void go(entryHref(panelRef.owner, panelRef.id)),
        toggleFocus,
        toggleSteady: () => setSteady(!steady),
        cycleTheme,
        penSettings: () => void go("/settings"),
        stats: () => void go("/stats"),
        exportMarkdown,
        bookSettings: openSettings,
      },
    });
  };

  return (
    <div
      className={`app app-editor ${typing ? "is-typing" : ""} ${focusMode.toolbarShown ? "toolbar-shown" : ""} ${constructOpen ? "construct-open" : ""} ${slotOpen ? "codex-open" : ""}`}
    >
      <div className="progress" style={{ transform: `scaleX(${progress})` }} aria-hidden />

      <EditorTopBar
        title={title}
        isEntry={isEntry}
        isGlobal={isGlobal}
        docId={initial.id}
        status={status}
        savedAt={savedAt}
        reachedAt={reachedAt}
        words={words}
        outlineOpen={outlineOpen}
        panelOpen={!!panelEntry}
        cadenceOpen={cadenceOpen}
        constructOpen={constructOpen}
        grammarOn={grammarOn}
        codexLabel={last ? `Codex: ${last.title}` : "Codex"}
        switchLabel={switchLabel}
        on={{
          codex: isEntry ? undefined : () => void (panelEntry ? closeEntry() : toCodex()),
          cadence: isEntry ? undefined : toggleCadence,
          outline: () => setOutlineOpen((o) => !o),
          library: goLibrary,
          goTo: () => togglePalette("go"),
          focus: toggleFocus,
          grammar: toggleGrammar,
          exportMarkdown,
          construct: ai ? toggleConstruct : undefined,
          settings: openSettings,
          find: () => void openFind("find"),
        }}
      />

      {conflict && <ConflictBanner what="This manuscript was changed on another device." onResolve={resolveConflict} />}

      <Drawer
        open={outlineOpen}
        onClose={() => setOutlineOpen(false)}
        label="Outline"
        head={
          isEntry && !isGlobal ? (
            <button type="button" className="drawer-back" onClick={() => go(`/d/${projectId}`)}>
              <IconBack /> Manuscript
            </button>
          ) : (
            <button type="button" className="drawer-back" onClick={goLibrary}>
              <IconBack /> Library
            </button>
          )
        }
        foot={<WordStats words={words} side="above" />}
      >
        <div className="drawer-tabs" role="tablist">
          {(
            [
              "contents",
              "codex",
              ...(isEntry ? [] : ["history"]),
              ...(grammarList ? ["grammar"] : []),
              ...(isEntry ? [] : ["cadence"]),
              "comments",
            ] as DrawerTab[]
          ).map((tab) => {
            const { name, Icon } = DRAWER_TABS[tab];
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={drawerTab === tab}
                aria-label={name}
                onClick={() => setDrawerTab(tab)}
              >
                <Icon />
                {tab === "grammar" && <GrammarCount editor={editor} />}
                {tab === "comments" && <CommentsCount editor={editor} />}
                <span className="drawer-tab-tip" aria-hidden>
                  {name}
                </span>
              </button>
            );
          })}
        </div>
        {/* Tooltips don't show on touch screens: say where we are. */}
        <p className="drawer-tab-name label" aria-hidden>
          {DRAWER_TABS[drawerTab].name}
        </p>
        {drawerTab === "contents" && (
          <Outline
            headings={headings}
            active={active}
            onJump={jump}
            onMove={preview ? undefined : moveSectionTo}
            plain={isEntry}
          />
        )}
        {drawerTab === "grammar" && (
          <GrammarPane editor={editor} headings={headings} onShown={() => setOutlineOpen(false)} />
        )}
        {drawerTab === "cadence" && !isEntry && <CadenceView editor={editor} onShown={() => setOutlineOpen(false)} ask={cadenceAsk} />}
        {drawerTab === "comments" && (
          <CommentsPane editor={editor} headings={headings} onShown={() => setOutlineOpen(false)} />
        )}
        {drawerTab === "codex" && (
          <Codex
            projectId={projectId}
            activeId={isEntry ? initial.id : panelEntry}
            activeTitle={isEntry ? h1 || undefined : panelTitle}
            onOpen={open}
            onMove={isGlobal ? undefined : moveTo}
            refreshKey={codexKey}
            ai={ai}
          />
        )}
        {drawerTab === "history" && !isEntry && (
          <History
            docId={initial.id}
            refreshKey={historyKey}
            previewing={preview?.meta.id ?? null}
            beforeSave={leave}
            onPreview={versions.open}
            onRenamed={versions.renamed}
          />
        )}
      </Drawer>

      <main className="page" onMouseDown={(e) => !preview && focusFromMargin(editor, e)}>
        {findBar(editor)}
        {preview && (
          <VersionPreview
            key={preview.meta.id}
            meta={preview.meta}
            content={preview.content}
            cite={preview.cite}
            onCited={versions.cited}
            draft={editor?.state.doc ?? null}
            onRestore={versions.restore}
            onClose={versions.close}
          />
        )}
        {/* The live draft stays mounted underneath a preview. */}
        <div hidden={!!preview}>
          {editor ? <EditorContent editor={editor} /> : <div className="prose loading" aria-busy />}
        </div>
      </main>

      {panelEntry && panelRef && (
        <CodexPanel
          key={panelEntry}
          owner={panelRef.owner}
          entryId={panelRef.id}
          titleKey={panelEntry}
          {...panel.props}
          onClose={closeEntry}
          onExpand={() => panelRef && go(entryHref(panelRef.owner, panelRef.id))}
          onMissing={dropEntry}
          onChange={onPanelTyping}
        >
          {findBar(panelEditor)}
        </CodexPanel>
      )}

      {cadenceOpen && !isEntry && <CadencePanel editor={editor} onClose={closeCadence} ask={cadenceAsk} />}

      {toolEditor && (!preview || inPanel) && (
        <Toolbar
          key={inPanel ? "panel" : "main"}
          editor={toolEditor}
          onAsk={ai ? askConstruct(toolEditor) : undefined}
          headingNames={inPanel ? HEADINGS.entry : headingNames}
        />
      )}

      {ai && (
        <Construct
          projectId={projectId}
          open={constructOpen}
          onClose={closeConstruct}
          editor={toolEditor}
          getContext={constructContext}
          beforeSend={beforeConstruct}
          onCodexChange={onCodexChange}
          onManuscriptChange={onManuscriptChange}
          onOpen={open}
          onCite={cite}
          handle={construct}
          onEscape={() => focusText(toolEditor)}
        />
      )}

      {palette && (
        <Palette key={palette} mode={palette} places={places()} commands={commands()} onClose={closePalette} />
      )}
      {notice && (
        // biome-ignore lint/a11y/useKeyWithClickEvents: a click dismisses a toast early; it goes by itself
        <div className="toast" role="status" onClick={() => setNotice(null)}>
          {notice}
        </div>
      )}

      {lib.error && (
        // biome-ignore lint/a11y/useKeyWithClickEvents: a click dismisses a toast early; it goes by itself
        <div className="toast" role="alert" onClick={lib.clearError}>
          {lib.error}
        </div>
      )}
      {focusMode.focus && (
        <FocusControls
          pinned={focusMode.pinned}
          onToggleToolbar={focusMode.togglePinned}
          onExit={focusMode.exit}
        />
      )}
      <DropImport onFile={importFile} />
      {editor && <EditorOverlays editor={editor} onAsk={ai ? askConstruct(editor) : undefined} />}
      {panelEditor && <EditorOverlays editor={panelEditor} onAsk={ai ? askConstruct(panelEditor) : undefined} />}
      {quick && !quick.editor.isDestroyed && (
        <QuickAnswer
          key={quick.id}
          projectId={projectId}
          quick={quick}
          onClose={closeQuick}
          onContinue={() => {
            setQuick(null);
            askChat(quick.editor, quick.prompt, quick, true);
          }}
        />
      )}
    </div>
  );
}

/** What floats over an editor's text: the grammar flag's popover, the look-up bar. */
function EditorOverlays({ editor, onAsk }: { editor: Editor; onAsk?: AskConstruct }) {
  return (
    <>
      <GrammarPopover editor={editor} onAsk={onAsk && ((text, range) => onAsk(text, range, true, "grammar"))} />
      <WordTools editor={editor} onAsk={onAsk} />
    </>
  );
}
