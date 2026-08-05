import { useChat } from "@ai-sdk/react"
import { isStaticToolUIPart, type UIMessage } from "ai"
import {
  Check,
  ChevronRight,
  CircleAlert,
  ExternalLink,
  FileCode2,
  KeyRound,
  Loader2,
  Send,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import type { AgentApiRef } from "@/lib/ai/agent-api"
import {
  AI_MODELS,
  forgetApiKey,
  getStoredModel,
  loadApiKey,
  saveApiKey,
  setStoredModel,
} from "@/lib/ai/api-key-store"
import { createPlaygroundTools } from "@/lib/ai/tools"
import { createChatTransport } from "@/lib/ai/transport"
import { decodeMessageText, encodeMessageText, refRange, type CodeReference } from "@/lib/code-ref"
import { cn } from "@/lib/utils"

// Conversation store: kept in memory for panel close/reopen and persisted to
// localStorage so the chat survives page reloads.
const CHAT_STORAGE_KEY = "simetrik-playground:chat"

/**
 * Drop tool parts that never finished (e.g. the page was reloaded mid-stream):
 * an unfinished tool call in the history breaks the next model request.
 */
function sanitizeStoredMessages(messages: UIMessage[]): UIMessage[] {
  return messages
    .map((m) => ({
      ...m,
      parts: m.parts.filter((p) => {
        if (p.type.startsWith("tool-") || p.type === "dynamic-tool") {
          const state = (p as { state?: string }).state
          return state === "output-available" || state === "output-error"
        }
        return true
      }),
    }))
    .filter((m) => m.parts.length > 0)
}

function loadSavedMessages(): UIMessage[] {
  try {
    const raw = localStorage.getItem(CHAT_STORAGE_KEY)
    return raw ? sanitizeStoredMessages(JSON.parse(raw) as UIMessage[]) : []
  } catch {
    return []
  }
}

function persistMessages(messages: UIMessage[]) {
  try {
    localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(messages))
  } catch {
    // Quota exceeded: keep only the most recent half of the conversation.
    try {
      localStorage.setItem(
        CHAT_STORAGE_KEY,
        JSON.stringify(messages.slice(-Math.ceil(messages.length / 2))),
      )
    } catch {
      // storage unavailable — the in-memory copy still works for this page load
    }
  }
}

let savedMessages: UIMessage[] = loadSavedMessages()

// Human-readable activity labels for tool calls, so the chat reads as what
// the agent is doing rather than internal tool names.
const TOOL_LABELS: Record<string, { doing: string; done: string }> = {
  get_document: { doing: "Reading the document", done: "Read the document" },
  set_document: { doing: "Editing the document", done: "Edited the document" },
  get_compilation: { doing: "Checking compilation", done: "Checked compilation" },
  run_document: { doing: "Running the document", done: "Ran the document" },
  get_run_results: { doing: "Reading the run results", done: "Read the run results" },
  query_database: { doing: "Querying the database", done: "Queried the database" },
  list_tables: { doing: "Listing the tables", done: "Listed the tables" },
  read_documentation: { doing: "Reading the language reference", done: "Read the language reference" },
  list_documents: { doing: "Listing the documents", done: "Listed the documents" },
  create_document: { doing: "Creating a document", done: "Created a document" },
  open_document: { doing: "Opening a document", done: "Opened a document" },
}

/** Short context pulled from the tool input: the SQL, the doc name, … */
function toolDetail(name: string, input: unknown): string | null {
  if (typeof input !== "object" || input === null) return null
  const i = input as Record<string, unknown>
  if (name === "query_database" && typeof i.sql === "string") return i.sql.replace(/\s+/g, " ")
  if (name === "create_document" && typeof i.name === "string") return `“${i.name}”`
  if (name === "open_document" && typeof i.ref === "string") return `“${i.ref}”`
  return null
}

export default function ChatPanel({
  agentApiRef,
  onClose,
  pendingRefs,
  onRemoveRef,
  onClearRefs,
}: {
  agentApiRef: AgentApiRef
  onClose: () => void
  /** Editor selections queued by "Add to chat", attached to the next message. */
  pendingRefs: CodeReference[]
  onRemoveRef: (id: string) => void
  onClearRefs: () => void
}) {
  // undefined = still checking, false = no key stored, true = ready
  const [hasKey, setHasKey] = useState<boolean | undefined>(undefined)
  useEffect(() => {
    void loadApiKey().then((key) => setHasKey(key != null))
  }, [])

  return (
    <div className="flex h-full min-h-0 flex-col bg-card/40">
      {hasKey === undefined ? (
        <>
          <PanelHeader onClose={onClose} />
          <div className="flex flex-1 items-center justify-center">
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          </div>
        </>
      ) : hasKey ? (
        <ChatBody
          agentApiRef={agentApiRef}
          onClose={onClose}
          onKeyForgotten={() => setHasKey(false)}
          pendingRefs={pendingRefs}
          onRemoveRef={onRemoveRef}
          onClearRefs={onClearRefs}
        />
      ) : (
        <>
          <PanelHeader onClose={onClose} />
          <KeyGate onSaved={() => setHasKey(true)} />
        </>
      )}
    </div>
  )
}

function PanelHeader({
  onClose,
  children,
}: {
  onClose: () => void
  children?: React.ReactNode
}) {
  return (
    <header className="flex shrink-0 items-center gap-1.5 border-b px-3 py-2">
      <Sparkles className="size-4 shrink-0 text-violet-400" />
      <span className="text-sm font-semibold">Assistant</span>
      <div className="ml-auto flex items-center gap-1">{children}</div>
      <Button
        variant="ghost"
        size="icon"
        className="size-7 text-muted-foreground"
        onClick={onClose}
        title="Close"
      >
        <X className="size-4" />
      </Button>
    </header>
  )
}

function KeyGate({ onSaved }: { onSaved: () => void }) {
  const [value, setValue] = useState("")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async () => {
    const key = value.trim()
    if (!key) return
    setSaving(true)
    setError(null)
    try {
      await saveApiKey(key)
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
      <div className="rounded-full border bg-muted/40 p-3">
        <KeyRound className="size-5 text-muted-foreground" />
      </div>
      <div className="space-y-1">
        <h3 className="text-sm font-medium">Connect OpenAI</h3>
        <p className="text-xs text-muted-foreground">
          Paste an API key to enable the assistant. The key is encrypted at rest in this browser
          and is only ever sent to api.openai.com.
        </p>
      </div>
      <form
        className="flex w-full max-w-xs flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <input
          type="password"
          autoComplete="off"
          placeholder="sk-..."
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="h-9 w-full rounded-md border bg-transparent px-3 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
        />
        <Button type="submit" disabled={saving || !value.trim()}>
          {saving && <Loader2 className="size-4 animate-spin" />}
          Save key
        </Button>
        {error && <p className="text-xs text-destructive">{error}</p>}
      </form>
      <a
        href="https://platform.openai.com/api-keys"
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1 text-xs text-muted-foreground underline-offset-2 hover:underline"
      >
        Create a key on platform.openai.com
        <ExternalLink className="size-3" />
      </a>
    </div>
  )
}

function ChatBody({
  agentApiRef,
  onClose,
  onKeyForgotten,
  pendingRefs,
  onRemoveRef,
  onClearRefs,
}: {
  agentApiRef: AgentApiRef
  onClose: () => void
  onKeyForgotten: () => void
  pendingRefs: CodeReference[]
  onRemoveRef: (id: string) => void
  onClearRefs: () => void
}) {
  const [model, setModel] = useState(getStoredModel)
  const modelRef = useRef(model)
  modelRef.current = model

  const tools = useMemo(() => createPlaygroundTools(agentApiRef), [agentApiRef])
  const transport = useMemo(
    () =>
      createChatTransport({
        getApiKey: loadApiKey,
        getModel: () => modelRef.current,
        tools,
      }),
    [tools],
  )

  const [input, setInput] = useState("")

  const { messages, sendMessage, status, stop, setMessages, error } = useChat({
    id: "playground-assistant",
    transport,
    messages: savedMessages,
    onFinish: ({ messages: finished }) => {
      savedMessages = finished
      persistMessages(finished)
    },
  })

  // Keep the store fresh on every change (debounced for streaming) so neither
  // closing the panel nor reloading the page mid-stream loses the exchange.
  useEffect(() => {
    savedMessages = messages
    const t = setTimeout(() => persistMessages(messages), 400)
    return () => clearTimeout(t)
  }, [messages])

  const bottomRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" })
  }, [messages])

  const busy = status === "submitted" || status === "streaming"

  const send = () => {
    const text = input.trim()
    if ((!text && pendingRefs.length === 0) || busy) return
    setInput("")
    onClearRefs()
    void sendMessage({ text: encodeMessageText(pendingRefs, text) })
  }

  const changeModel = (value: string) => {
    setModel(value)
    setStoredModel(value)
  }

  const clearChat = () => {
    savedMessages = []
    setMessages([])
    localStorage.removeItem(CHAT_STORAGE_KEY)
  }

  const forgetKey = async () => {
    await forgetApiKey()
    onKeyForgotten()
  }

  return (
    <>
      <PanelHeader onClose={onClose}>
        <Select value={model} onValueChange={changeModel}>
          <SelectTrigger size="sm" className="h-7 w-fit gap-1 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {AI_MODELS.map((m) => (
              <SelectItem key={m.id} value={m.id} className="text-xs">
                {m.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <SettingsPopover onForgetKey={() => void forgetKey()} />
        <Button
          variant="ghost"
          size="icon"
          className="size-7 text-muted-foreground hover:text-destructive"
          title="Clear chat"
          disabled={messages.length === 0}
          onClick={clearChat}
        >
          <Trash2 className="size-4" />
        </Button>
      </PanelHeader>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
            <Sparkles className="size-6 text-muted-foreground" />
            <p className="text-sm font-medium">Playground assistant</p>
            <p className="text-xs text-muted-foreground">
              Ask me to write, fix, explain or run Simetrik Language documents, inspect the
              compiled SQL, or query the database.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-4 p-3">
            {messages.map((message) => (
              <MessageRow key={message.id} message={message} />
            ))}
            {busy && (
              <div className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" /> thinking…
              </div>
            )}
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {error && (
        <p className="shrink-0 border-t px-3 py-2 text-xs text-destructive">{error.message}</p>
      )}

      <div className="shrink-0 border-t p-3">
        <div className="flex flex-col gap-2 rounded-lg border bg-background p-2 focus-within:ring-1 focus-within:ring-ring">
          {pendingRefs.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {pendingRefs.map((r) => (
                <span
                  key={r.id}
                  className="inline-flex max-w-full items-center gap-1 rounded-md border border-violet-500/40 bg-violet-500/10 px-1.5 py-0.5 text-[11px] text-violet-700 dark:text-violet-300"
                  title={r.code}
                >
                  <FileCode2 className="size-3 shrink-0" />
                  <span className="truncate font-mono">
                    {r.docName} · {refRange(r)}
                  </span>
                  <button
                    type="button"
                    className="shrink-0 rounded-sm opacity-70 hover:opacity-100"
                    onClick={() => onRemoveRef(r.id)}
                    title="Remove reference"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <Textarea
            placeholder="Ask the assistant…"
            value={input}
            onChange={(e) => setInput(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault()
                send()
              }
            }}
            className="max-h-40 min-h-16 resize-none border-0 bg-transparent p-1 shadow-none focus-visible:ring-0 dark:bg-transparent"
          />
          <div className="flex justify-end">
            {busy ? (
              <Button size="icon" variant="secondary" className="size-7" onClick={() => void stop()} title="Stop">
                <Square className="size-3.5" />
              </Button>
            ) : (
              <Button
                size="icon"
                className="size-7"
                disabled={!input.trim() && pendingRefs.length === 0}
                onClick={send}
                title="Send"
              >
                <Send className="size-3.5" />
              </Button>
            )}
          </div>
        </div>
      </div>
    </>
  )
}

function MessageRow({ message }: { message: UIMessage }) {
  if (message.role === "user") {
    const raw = message.parts
      .map((p) => (p.type === "text" ? p.text : ""))
      .join("")
    const { refs, text } = decodeMessageText(raw)
    return (
      <div className="ml-8 flex max-w-full flex-col items-end gap-1 self-end">
        {refs.map((r, i) => (
          <div
            key={i}
            className="max-w-full rounded-md border border-violet-500/40 bg-violet-500/10 px-2 py-1.5 text-left"
          >
            <div className="flex items-center gap-1 font-mono text-[10px] font-medium text-violet-700 dark:text-violet-300">
              <FileCode2 className="size-3 shrink-0" />
              <span className="truncate">
                {r.docName} · {r.range}
              </span>
            </div>
            <pre className="mt-1 max-h-28 overflow-auto font-mono text-[11px] whitespace-pre-wrap text-foreground/90">
              {r.code}
            </pre>
          </div>
        ))}
        {text && (
          <div className="rounded-lg bg-primary px-3 py-2 text-sm whitespace-pre-wrap text-primary-foreground">
            {text}
          </div>
        )}
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-2">
      {message.parts.map((part, i) => {
        if (part.type === "text") {
          return (
            <div
              key={i}
              className="prose prose-sm prose-neutral dark:prose-invert max-w-none text-sm [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:border [&_pre]:bg-muted/40 [&_pre]:p-2 [&_pre]:text-xs"
            >
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{part.text}</ReactMarkdown>
            </div>
          )
        }
        if (isStaticToolUIPart(part)) {
          return <ToolCallRow key={i} part={part} />
        }
        return null
      })}
    </div>
  )
}

type ToolPart = Extract<UIMessage["parts"][number], { type: `tool-${string}` }>

function ToolCallRow({ part }: { part: ToolPart }) {
  const name = part.type.replace(/^tool-/, "")
  const failed = part.state === "output-error"
  const done = part.state === "output-available"
  const labels = TOOL_LABELS[name]
  const fallback = name.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase())
  const label = labels ? (done ? labels.done : labels.doing) : fallback
  const detail = toolDetail(name, part.input)
  return (
    <details className="group rounded-md border bg-muted/20 text-xs">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 px-2 py-1.5 select-none [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-3 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
        <span className="shrink-0">
          {label}
          {!done && !failed && "…"}
        </span>
        {detail && (
          <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">{detail}</span>
        )}
        <span className="ml-auto pl-1.5">
          {failed ? (
            <CircleAlert className="size-3.5 text-destructive" />
          ) : done ? (
            <Check className="size-3.5 text-emerald-500" />
          ) : (
            <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
          )}
        </span>
      </summary>
      <div className="space-y-2 border-t px-2 py-2">
        <div className="font-mono text-[10px] text-muted-foreground">{name}</div>
        {part.input != null && (
          <ToolJson label="input" value={part.input} />
        )}
        {failed ? (
          <div className="font-mono text-destructive">{part.errorText}</div>
        ) : (
          part.output != null && <ToolJson label="output" value={part.output} />
        )}
      </div>
    </details>
  )
}

function ToolJson({ label, value }: { label: string; value: unknown }) {
  const text = useMemo(() => {
    const json = JSON.stringify(value, null, 2)
    return json.length > 4000 ? `${json.slice(0, 4000)}\n…` : json
  }, [value])
  if (text === "{}") return null
  return (
    <div>
      <div className={cn("mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground")}>
        {label}
      </div>
      <pre className="max-h-48 overflow-auto rounded bg-background/60 p-1.5 font-mono text-[11px] whitespace-pre-wrap">
        {text}
      </pre>
    </div>
  )
}

function SettingsPopover({ onForgetKey }: { onForgetKey: () => void }) {
  const [value, setValue] = useState("")
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const replaceKey = async () => {
    const key = value.trim()
    if (!key) return
    setError(null)
    try {
      await saveApiKey(key)
      setValue("")
      setOpen(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className="size-7 text-muted-foreground" title="Settings">
          <Settings2 className="size-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 space-y-3 p-3">
        <div>
          <p className="text-xs font-medium">OpenAI API key</p>
          <p className="text-xs text-muted-foreground">
            Stored encrypted in this browser; sent only to api.openai.com.
          </p>
        </div>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            void replaceKey()
          }}
        >
          <input
            type="password"
            autoComplete="off"
            placeholder="Replace key (sk-...)"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className="h-8 w-full rounded-md border bg-transparent px-2 text-xs outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring"
          />
          <Button type="submit" size="sm" variant="secondary" disabled={!value.trim()}>
            Save
          </Button>
        </form>
        {error && <p className="text-xs text-destructive">{error}</p>}
        <Button
          variant="outline"
          size="sm"
          className="w-full text-destructive hover:text-destructive"
          onClick={onForgetKey}
        >
          Forget key
        </Button>
      </PopoverContent>
    </Popover>
  )
}
