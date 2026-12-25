"use client";

import { useRef, useState, useEffect, type KeyboardEvent } from "react";
import { ArrowUp, Square, Plus, ChevronDown, ChevronRight, Check, Paperclip, Camera, X, FileText, Image as ImageIcon, Brain, Globe, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { useChatStore } from "@/lib/stores/chat-store";
import { useSkills } from "@/lib/hooks/use-skills";
import { ComposerChip, SkillsPicker } from "@/components/chat/skills-picker";
import { BRAND } from "@/lib/brand";
import { useVoiceInput } from "@/lib/hooks/use-voice-input";
import { RepoSelector } from "@/components/layout/repo-selector";
import { ListeningStrip, VOICE_MESSAGES, VoiceButton } from "@/components/chat/voice-input";
import { useVoiceConfig, VoiceAgentButton } from "@/components/chat/voice-agent/voice-button";

/* ── Agent definitions ─────────────────────────────────────────── */
const AGENTS = [
  {
    id: "auto",
    label: "Auto",
    description: "General assistant",
    dot: "#818cf8",
  },
  {
    id: "code",
    label: "Code",
    description: "Repository search and code tools",
    dot: "#34d399",
  },
  {
    id: "business",
    label: "Business",
    description: "Hotel, ERP, POS & stock management specialist",
    dot: "#fbbf24",
  },
  {
    id: "reasoning",
    label: "Reasoning",
    description: "Deepest model, step by step — slower, for hard questions",
    dot: "#f472b6",
  },
  {
    id: "math",
    label: "Mathematics",
    description: "Deepest model, checked working — slower",
    dot: "#38bdf8",
  },
  {
    id: "planning",
    label: "Agent planning",
    description: "Breaks a goal into ordered, checkable steps",
    dot: "#a78bfa",
  },
] as const;

/* Modes whose profile thinks by default (mirrors backend app/llm/profiles.py). */
const THINKS_BY_DEFAULT = new Set<string>(["code", "reasoning", "math", "planning"]);

type AgentId = (typeof AGENTS)[number]["id"];

/* ── [Blanks] from quick-start templates ───────────────────────── */
const BLANKS = /\[[^\]\n]+\]/g;
const HAS_BLANK = /\[[^\]\n]+\]/;

/** Select the next [blank] at or after `from`, wrapping to the first. True if there was one. */
function selectBlank(el: HTMLTextAreaElement, from: number): boolean {
  const matches = [...el.value.matchAll(BLANKS)];
  if (matches.length === 0) return false;
  const next = matches.find((m) => (m.index ?? 0) >= from) ?? matches[0]!;
  const start = next.index ?? 0;
  el.setSelectionRange(start, start + next[0].length);
  return true;
}

/* ── Attached file type ────────────────────────────────────────── */
interface AttachedFile {
  id: string;
  file: File;
  preview?: string; // data URL for images
}

/* ── Main component ────────────────────────────────────────────── */
export function ChatInput({
  onSend, onStop, isStreaming, disabled,
}: {
  onSend: (message: string, files?: File[], agentId?: string) => void;
  onStop: () => void;
  isStreaming: boolean;
  disabled?: boolean;
}) {
  const [value, setValue] = useState("");
  const agent = useChatStore((s) => s.agentMode);
  const setAgent = useChatStore((s) => s.setAgentMode);
  const thinking = useChatStore((s) => s.thinking);
  const setThinking = useChatStore((s) => s.setThinking);
  const webSearch = useChatStore((s) => s.webSearch);
  const setWebSearch = useChatStore((s) => s.setWebSearch);
  const selectedSkills = useChatStore((s) => s.selectedSkills);
  const toggleSkill = useChatStore((s) => s.toggleSkill);
  // isError: the server has skills turned off (404), so the menu has no Skills row.
  const { data: skillList, isError: skillsOff } = useSkills();
  // Everything the user can pick: their own skills first, then the built-in ones.
  const pickable = skillList ? [...skillList.installed, ...skillList.system] : [];
  const [plusView, setPlusView] = useState<"main" | "skills">("main");
  const [agentOpen, setAgentOpen] = useState(false);
  const [switchedTo, setSwitchedTo] = useState<string | null>(null);
  const [attachOpen, setAttachOpen] = useState(false);
  const [attachedFiles, setAttachedFiles] = useState<AttachedFile[]>([]);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const agentRef = useRef<HTMLDivElement>(null);
  const attachRef = useRef<HTMLDivElement>(null);

  /* ── Voice dictation ─────────────────────────────────────────── */
  // What was in the box when dictation began; the words heard are added after it.
  const voiceBaseRef = useRef("");
  // False once the user types or sends: words the browser still delivers after
  // that must not overwrite what they did.
  const dictatingRef = useRef(false);
  const voice = useVoiceInput({
    onTranscript: (heard) => {
      if (!dictatingRef.current) return;
      const base = voiceBaseRef.current;
      setValue(heard ? (base ? `${base} ${heard}` : heard) : base);
      requestAnimationFrame(resizeTextarea);
    },
    onError: (kind) => {
      if (kind === "no-speech") toast(VOICE_MESSAGES[kind]);
      else toast.error(VOICE_MESSAGES[kind]);
    },
  });
  const { listening, stop: stopVoice } = voice;

  function toggleVoice() {
    if (listening) { stopVoice(); return; }
    if (!voice.supported) { toast.error(VOICE_MESSAGES.unsupported); return; }
    voiceBaseRef.current = value.trimEnd();
    dictatingRef.current = true;
    voice.start();
    textareaRef.current?.focus();
  }

  /** Typing or sending takes over from dictation: keep what is there, stop listening. */
  function endDictation() {
    if (!listening) return;
    dictatingRef.current = false;
    stopVoice();
  }

  // Esc stops dictation wherever focus is.
  useEffect(() => {
    if (!listening) return;
    const onEsc = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") stopVoice(); };
    window.addEventListener("keydown", onEsc);
    return () => window.removeEventListener("keydown", onEsc);
  }, [listening, stopVoice]);

  // A reply starting to stream ends dictation.
  useEffect(() => {
    if (isStreaming && listening) {
      dictatingRef.current = false;
      stopVoice();
    }
  }, [isStreaming, listening, stopVoice]);

  const hasContent = value.trim().length > 0 || attachedFiles.length > 0;
  const voiceEnabled = useVoiceConfig().data?.enabled === true;
  const hasBlank = HAS_BLANK.test(value);
  const selectedAgent = AGENTS.find((a) => a.id === agent)!;

  /* A quick-start card fills the box — a template with [blanks], maybe a
     file — and hands over. Nothing is sent until the user presses Enter. */
  const draft = useChatStore((s) => s.composerDraft);
  const setComposerDraft = useChatStore((s) => s.setComposerDraft);
  useEffect(() => {
    if (!draft) return;
    setValue(draft.text);
    if (draft.files?.length) handleFiles(draft.files);
    setComposerDraft(null);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
      if (!selectBlank(el, 0)) el.setSelectionRange(el.value.length, el.value.length);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  /* Close dropdowns on outside click */
  useEffect(() => {
    function handler(e: MouseEvent) {
      if (agentRef.current && !agentRef.current.contains(e.target as Node)) setAgentOpen(false);
      if (attachRef.current && !attachRef.current.contains(e.target as Node)) setAttachOpen(false);
    }
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  /* Keyboard shortcut Ctrl+U for file upload */
  useEffect(() => {
    function handler(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key === "u") {
        e.preventDefault();
        fileInputRef.current?.click();
      }
    }
    document.addEventListener("keydown", handler as unknown as EventListener);
    return () => document.removeEventListener("keydown", handler as unknown as EventListener);
  }, []);

  /* Paste images from clipboard */
  useEffect(() => {
    function handlePaste(e: ClipboardEvent) {
      const items = e.clipboardData?.items;
      if (!items) return;
      const imageFiles: File[] = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item?.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) imageFiles.push(file);
        }
      }
      if (imageFiles.length > 0) {
        e.preventDefault();
        const dt = new DataTransfer();
        imageFiles.forEach((f) => dt.items.add(f));
        handleFiles(dt.files);
      }
    }
    document.addEventListener("paste", handlePaste);
    return () => document.removeEventListener("paste", handlePaste);
  }, []);

  function switchAgent(id: AgentId) {
    setAgent(id);
    setAgentOpen(false);
    const label = AGENTS.find((a) => a.id === id)!.label;
    setSwitchedTo(label);
    setTimeout(() => setSwitchedTo(null), 2000);
  }

  function submit() {
    const t = value.trim();
    if ((!t && attachedFiles.length === 0) || isStreaming) return;
    endDictation();
    onSend(t, attachedFiles.map((f) => f.file), agent);
    setValue("");
    setAttachedFiles([]);
    if (textareaRef.current) textareaRef.current.style.height = "auto";
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); return; }
    // Tab moves between a template's [blanks] while there are any; otherwise it is plain Tab.
    if (e.key === "Tab" && !e.shiftKey && hasBlank) {
      const el = e.currentTarget;
      if (selectBlank(el, el.selectionEnd)) e.preventDefault();
    }
  }

  function onTextInput(e: React.ChangeEvent<HTMLTextAreaElement>) {
    endDictation();
    setValue(e.target.value);
    const el = e.target;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }

  /** Grow the box to its text, keeping the newest dictated words in view. */
  function resizeTextarea() {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
    el.scrollTop = el.scrollHeight;
  }

  function handleFiles(files: FileList | File[] | null) {
    if (!files) return;
    Array.from(files).forEach((file) => {
      const id = `${file.name}-${Date.now()}-${Math.random()}`;
      if (file.type.startsWith("image/")) {
        const reader = new FileReader();
        reader.onload = (ev) => {
          setAttachedFiles((prev) => [...prev, { id, file, preview: ev.target?.result as string }]);
        };
        reader.readAsDataURL(file);
      } else {
        setAttachedFiles((prev) => [...prev, { id, file }]);
      }
    });
    setAttachOpen(false);
  }

  function removeFile(id: string) {
    setAttachedFiles((prev) => prev.filter((f) => f.id !== id));
  }

  /* Drag-and-drop */
  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    handleFiles(e.dataTransfer.files);
  }
  function onDragOver(e: React.DragEvent) { e.preventDefault(); }

  return (
    <div
      className="relative transition-all duration-200"
      style={{
        background: "var(--surface-1)",
        border: isStreaming
          ? "1px solid var(--accent-border)"
          : listening
          ? "1px solid rgba(239,68,68,0.55)"
          : hasContent
          ? "1px solid var(--border-strong)"
          : "1px solid var(--border-default)",
        borderRadius: "18px",
        boxShadow: isStreaming
          ? `0 0 0 3px var(--accent-subtle), var(--shadow-lg)`
          : listening
          ? "0 0 0 3px rgba(239,68,68,0.14), var(--shadow-lg)"
          : hasContent
          ? "var(--shadow-lg)"
          : "var(--shadow-md)",
      }}
      onDrop={onDrop}
      onDragOver={onDragOver}
    >
      {/* Streaming bar */}
      {isStreaming && (
        <div
          className="absolute inset-x-0 top-0 h-[2px] rounded-t-[18px] animate-signal-pulse"
          style={{
            background: "linear-gradient(90deg, transparent 0%, var(--accent) 30%, #7c3aed 70%, transparent 100%)",
          }}
        />
      )}

      {/* Hidden file input */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/*,.pdf,.docx,.xlsx,.xlsm,.txt,.md,.csv,.tsv,.json,.ts,.tsx,.js,.jsx,.py,.go,.rs,.java,.cs,.cpp,.c,.html,.css,.yaml,.yml,.toml,.sh"
        className="hidden"
        onChange={(e) => handleFiles(e.target.files)}
      />

      {/* Attached files preview */}
      {attachedFiles.length > 0 && (
        <div className="flex flex-wrap gap-2 px-4 pt-3">
          {attachedFiles.map((af) => (
            <FileChip key={af.id} af={af} onRemove={() => removeFile(af.id)} />
          ))}
        </div>
      )}

      {/* What is switched on for the next messages: web search and picked skills */}
      {(webSearch || selectedSkills.length > 0) && (
        <div className="flex flex-wrap gap-2 px-4 pt-3">
          {webSearch && (
            <ComposerChip
              icon={<Globe className="size-3" />}
              label="Web search"
              onRemove={() => setWebSearch(false)}
              disabled={isStreaming}
            />
          )}
          {selectedSkills.map((slug) => (
            <ComposerChip
              key={slug}
              icon={<Sparkles className="size-3" />}
              label={pickable.find((s) => s.slug === slug)?.name ?? slug}
              onRemove={() => toggleSkill(slug)}
            />
          ))}
        </div>
      )}

      {/* Mode switch toast */}
      {switchedTo && (
        <div
          className="flex items-center gap-2 px-4 pt-3 pb-1 text-[12px] animate-fade-in"
          style={{ color: "var(--text-tertiary)" }}
        >
          <span
            className="size-1.5 rounded-full"
            style={{
              background: AGENTS.find((a) => a.label === switchedTo)?.dot,
              boxShadow: `0 0 4px ${AGENTS.find((a) => a.label === switchedTo)?.dot}`,
            }}
          />
          Switched to <span style={{ color: "var(--text-secondary)", fontWeight: 500 }}>{switchedTo} mode</span>
        </div>
      )}

      {/* How to fill a quick-start template */}
      {hasBlank && !isStreaming && (
        <div className="flex flex-wrap items-center gap-1.5 px-5 pt-3 text-[11.5px] animate-fade-in" style={{ color: "var(--text-muted)" }}>
          Replace the <span style={{ color: "var(--accent-bright)" }}>[bracketed]</span> parts
          <span aria-hidden>·</span>
          <kbd className="kbd">Tab</kbd> jumps to the next one
        </div>
      )}

      {/* Dictation in progress */}
      {listening && voice.startedAt !== null && (
        <ListeningStrip levelRef={voice.levelRef} startedAt={voice.startedAt} />
      )}

      {/* Textarea */}
      <textarea
        ref={textareaRef}
        value={value}
        onChange={onTextInput}
        onKeyDown={onKeyDown}
        disabled={disabled}
        placeholder={
          listening ? "Listening… start speaking" :
          agent === "business" ? "Ask about hotel management, ERP, POS, inventory…" :
          agent === "code"     ? "Ask anything about your codebase…" :
          `${BRAND.askPrompt}…`
        }
        rows={1}
        className="composer-input w-full resize-none bg-transparent px-5 pt-4 pb-2 leading-relaxed focus:outline-none disabled:opacity-40"
        style={{
          color: "var(--text-primary)",
          maxHeight: "200px",
          fontFamily: "var(--font-sans)",
          letterSpacing: "-0.01em",
        }}
      />

      {/* Bottom toolbar */}
      <div className="flex items-center justify-between px-3 pb-3 pt-1">

        {/* Left — attach + agent + repo (code mode).
            min-w-0 lets this cluster shrink instead of pushing send off-screen. */}
        <div className="flex min-w-0 items-center gap-1">

          {/* Attach dropdown */}
          <div ref={attachRef} className="relative">
            <button
              onClick={() => { setAttachOpen((o) => !o); setAgentOpen(false); setPlusView("main"); }}
              className={`icon-btn size-8 rounded-lg ${attachOpen ? "open" : ""}`}
              aria-label="Add files or photos"
              aria-expanded={attachOpen}
              title="Add files or photos (Ctrl+U)"
            >
              <Plus className="size-[18px]" />
            </button>

            {/* Attach menu */}
            {attachOpen && (
              <div
                className="absolute bottom-full left-0 mb-2 w-[300px] overflow-hidden rounded-xl animate-scale-up"
                style={{
                  background: "var(--surface-2)",
                  border: "1px solid var(--border-strong)",
                  boxShadow: "var(--shadow-xl)",
                  transformOrigin: "bottom left",
                }}
              >
                {plusView === "skills" ? (
                  <SkillsPicker
                    skills={pickable}
                    loading={!skillList}
                    selected={selectedSkills}
                    onToggle={toggleSkill}
                    onBack={() => setPlusView("main")}
                    onNavigate={() => setAttachOpen(false)}
                  />
                ) : (
                  <>
                    <AttachMenuItem
                      icon={<Paperclip className="size-4" />}
                      label="Add files or photos"
                      shortcut="Ctrl+U"
                      onClick={() => fileInputRef.current?.click()}
                    />
                    <AttachMenuItem
                      icon={<Camera className="size-4" />}
                      label="Take a screenshot"
                      onClick={() => {
                        // placeholder — screenshot capture hook goes here
                        setAttachOpen(false);
                      }}
                    />
                    {/* The globe, moved here from the toolbar. Off means the model decides for
                        itself whether a question needs the web (the normal case); on forces a
                        search for the next message — the escape hatch for when it decides wrong. */}
                    <AttachMenuItem
                      icon={<Globe className="size-4" />}
                      label="Web search"
                      hint={webSearch ? "On for your messages" : "Search the web for answers"}
                      disabled={isStreaming}
                      trailing={webSearch ? <Check className="size-4" style={{ color: "var(--accent-bright)" }} /> : undefined}
                      onClick={() => { setWebSearch(!webSearch); setAttachOpen(false); }}
                    />
                    {!skillsOff && (
                      <AttachMenuItem
                        icon={<Sparkles className="size-4" />}
                        label="Skills"
                        hint={selectedSkills.length > 0 ? selectedSkills.length + " selected" : "Pick the skills to use"}
                        trailing={<ChevronRight className="size-4" style={{ color: "var(--text-muted)" }} />}
                        onClick={() => setPlusView("skills")}
                      />
                    )}
                  </>
                )}
              </div>
            )}
          </div>

          {/* Agent selector */}
          <div ref={agentRef} className="relative">
            <button
              onClick={() => { setAgentOpen((o) => !o); setAttachOpen(false); }}
              className={`menu-trigger flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-medium ${agentOpen ? "open" : ""}`}
              aria-expanded={agentOpen}
            >
              <span
                className="size-1.5 rounded-full"
                style={{ background: selectedAgent.dot, boxShadow: `0 0 4px ${selectedAgent.dot}` }}
              />
              {/* The coloured dot identifies the mode when the word won't fit. */}
              <span className="hidden sm:inline">{selectedAgent.label}</span>
              <ChevronDown
                className="size-3 transition-transform duration-150"
                style={{ transform: agentOpen ? "rotate(180deg)" : "rotate(0deg)" }}
              />
            </button>

            {/* Agent dropdown */}
            {agentOpen && (
              <div
                className="absolute bottom-full left-0 mb-2 w-[220px] overflow-hidden rounded-xl animate-scale-up"
                style={{
                  background: "var(--surface-2)",
                  border: "1px solid var(--border-strong)",
                  boxShadow: "var(--shadow-xl)",
                  transformOrigin: "bottom left",
                }}
              >
                <div className="p-1.5">
                  {AGENTS.map((a) => (
                    <button
                      key={a.id}
                      onClick={() => switchAgent(a.id)}
                      className="menu-item flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left"
                    >
                      <span
                        className="size-2 shrink-0 rounded-full"
                        style={{ background: a.dot, boxShadow: `0 0 5px ${a.dot}` }}
                      />
                      <div className="min-w-0 flex-1">
                        <p className="text-[13px] font-medium" style={{ color: "var(--text-primary)" }}>
                          {a.label}
                        </p>
                        <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                          {a.description}
                        </p>
                      </div>
                      {agent === a.id && (
                        <Check className="size-3.5 shrink-0" style={{ color: "var(--accent-bright)" }} />
                      )}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Thinking: Auto (the mode's default) → On → Off → Auto */}
          {(() => {
            const effective = thinking ?? THINKS_BY_DEFAULT.has(agent);
            const label = thinking === null ? `Think: auto` : thinking ? "Think: on" : "Think: off";
            const next = thinking === null ? true : thinking ? false : null;
            return (
              <button
                onClick={() => setThinking(next)}
                disabled={isStreaming}
                title={
                  thinking === null
                    ? `Following ${selectedAgent.label}'s default (${effective ? "thinks first" : "answers directly"}). Click to force on.`
                    : thinking
                    ? "The model reasons before answering — slower, better on hard problems. Click to force off."
                    : "The model answers directly — fastest. Click to return to the mode's default."
                }
                className="menu-trigger flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-medium disabled:opacity-50"
                style={{
                  color: effective ? "var(--accent-bright)" : "var(--text-tertiary)",
                  background: thinking === true ? "var(--accent-subtle)" : undefined,
                }}
                aria-label={label}
              >
                <Brain className="size-3.5" />
                <span className="hidden sm:inline">{label}</span>
              </button>
            );
          })()}

          {/* Repo selector — code mode only, after agent selector */}
          {agent === "code" && (
            <>
              <span className="mx-1 h-3.5 w-px" style={{ background: "var(--border-default)" }} />
              <RepoSelector />
            </>
          )}
        </div>

        {/* Right — send / stop. Never shrinks: sending is the point. */}
        <div className="flex shrink-0 items-center gap-2">
          {isStreaming ? (
            <button
              onClick={onStop}
              aria-label="Stop generating"
              className="hover-danger flex size-8 items-center justify-center rounded-xl"
              style={{
                background: "var(--surface-3)",
                border: "1px solid var(--border-default)",
              }}
            >
              <Square className="size-3.5 fill-current" />
            </button>
          ) : (
            <>
              <VoiceButton
                supported={voice.supported}
                listening={listening}
                disabled={disabled}
                onToggle={toggleVoice}
              />
              {!hasContent && voiceEnabled ? (
                <VoiceAgentButton disabled={disabled} />
              ) : (
                <button
                  onClick={submit}
                  disabled={!hasContent || disabled}
                  aria-label="Send message"
                  className="send-btn flex size-8 items-center justify-center rounded-xl disabled:cursor-not-allowed disabled:opacity-25"
                  style={hasContent && !disabled ? {
                    background: "var(--accent-gradient)",
                    boxShadow: "var(--shadow-accent-sm), inset 0 1px 0 rgba(255,255,255,0.15)",
                    color: "#fff",
                  } : {
                    background: "var(--surface-3)",
                    border: "1px solid var(--border-default)",
                    color: "var(--text-muted)",
                  }}
                >
                  <ArrowUp className="size-4" />
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/* ── Attach menu item ───────────────────────────────────────────── */
function AttachMenuItem({
  icon, label, shortcut, hint, trailing, disabled, onClick,
}: {
  icon: React.ReactNode;
  label: string;
  shortcut?: string;
  /** A line of explanation under the label. */
  hint?: string;
  /** Replaces the shortcut at the right edge: a tick, an arrow, a count. */
  trailing?: React.ReactNode;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="menu-item flex w-full items-center gap-3 px-4 py-3 text-left disabled:opacity-50"
    >
      <span style={{ color: "var(--text-tertiary)" }}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-medium">{label}</span>
        {hint && (
          <span className="block truncate text-[11px]" style={{ color: "var(--text-muted)" }}>{hint}</span>
        )}
      </span>
      {trailing}
      {shortcut && !trailing && (
        <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>{shortcut}</span>
      )}
    </button>
  );
}

/* ── File chip ──────────────────────────────────────────────────── */
function FileChip({ af, onRemove }: { af: AttachedFile; onRemove: () => void }) {
  const isImage = af.file.type.startsWith("image/");
  const sizeLabel = af.file.size < 1024 * 1024
    ? `${Math.round(af.file.size / 1024)}KB`
    : `${(af.file.size / (1024 * 1024)).toFixed(1)}MB`;

  return (
    <div
      className="group relative flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12px] transition-all"
      style={{
        background: "var(--surface-2)",
        border: "1px solid var(--border-default)",
        maxWidth: "180px",
      }}
    >
      {isImage && af.preview ? (
        <img
          src={af.preview}
          alt={af.file.name}
          className="size-5 rounded object-cover shrink-0"
        />
      ) : (
        <span style={{ color: "var(--accent-bright)" }}>
          {isImage ? <ImageIcon className="size-4 shrink-0" /> : <FileText className="size-4 shrink-0" />}
        </span>
      )}
      <div className="min-w-0">
        <p className="truncate font-medium" style={{ color: "var(--text-primary)" }}>
          {af.file.name}
        </p>
        <p style={{ color: "var(--text-muted)" }}>{sizeLabel}</p>
      </div>
      <button
        onClick={onRemove}
        aria-label={`Remove ${af.file.name}`}
        className="ml-1 flex size-4 shrink-0 items-center justify-center rounded-full opacity-0 transition-opacity group-hover:opacity-100"
        style={{ background: "var(--surface-4)", color: "var(--text-secondary)" }}
      >
        <X className="size-2.5" />
      </button>
    </div>
  );
}
