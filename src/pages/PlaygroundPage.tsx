import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { AlertCircle, CircleCheck, Database, FilePlus2, Loader2, Pencil, Play, RotateCcw, Sparkles, Trash2, TriangleAlert, Upload } from "lucide-react"
import { useMemo, useRef, useState } from "react"
import ChatPanel from "@/components/ChatPanel"
import { DataGrid } from "@/components/DataGrid"
import { SimetrikEditor, SqlEditor, SqlViewer } from "@/components/SimetrikEditor"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import type { AgentApi, AgentApiRef, DocumentInfo, RunResultSummary } from "@/lib/ai/agent-api"
import type { CodeReference, EditorSelection } from "@/lib/code-ref"
import { getBaseSchemas, getDb, listTables, previewTable, resetDb, runQuery } from "@/lib/db/client"
import { createTableFromCsv, parseCsvFile, sanitizeIdentifier, type CsvDraft } from "@/lib/db/import-csv"
import {
  createDocument,
  deleteDocument,
  listDocuments,
  loadEditorState,
  saveEditorState,
  updateDocument,
  type SavedDocument,
} from "@/lib/documents"
import { compile } from "@/lib/dsl/compile"
import { EXAMPLES } from "@/lib/dsl/examples"
import { executePlan, type RunResult } from "@/lib/dsl/executor"
import type { BaseSchemas, Diagnostic } from "@/lib/dsl/types"
import { cn } from "@/lib/utils"

const CHAT_OPEN_KEY = "simetrik-playground:chat-open"
const AGENT_PREVIEW_ROWS = 20

/** Shrinks a run result to a per-port preview sized for a model context. */
function summarizeRun(run: RunResult): RunResultSummary {
  return {
    ms: run.ms,
    steps: run.steps.map((step) => ({
      n: step.n,
      op: step.op,
      title: step.title,
      ports: step.ports.map((port) => ({
        name: port.name,
        table: port.table,
        rowCount: port.rowCount,
        columns: port.columns,
        rows: port.rows.slice(0, AGENT_PREVIEW_ROWS),
        truncated: port.rowCount > AGENT_PREVIEW_ROWS,
      })),
    })),
  }
}

/**
 * Starter document for the New button: built from a real table in the current
 * database (imported CSVs included) so it compiles and runs immediately.
 */
function newDocumentSource(schemas: BaseSchemas | undefined): string {
  const bases = Object.keys(schemas ?? {})
  const base = bases.includes("merchant_sales") ? "merchant_sales" : (bases[0] ?? "merchant_sales")
  const cols = (schemas?.[base] ?? [])
    .filter((c) => !c.column.startsWith("skt_"))
    .slice(0, 3)
    .map((c) => `#${c.column}`)
  const take = cols.length > 0 ? cols.join(", ") : "#reference, #amount"
  return `Language: en
Dataset: New document
Version: 1
Catalogue: v1
Built from: @${base} v1
Purpose: Describe what this document verifies.


Trigger

  1. Every time @${base} is updated.


Rules

  1. From @${base} take the columns {${take}}.
     Call it @base.
`
}

function DiagnosticRow({ d }: { d: Diagnostic }) {
  const icon =
    d.severity === "error" ? (
      <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-destructive" />
    ) : d.severity === "warning" ? (
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-amber-500" />
    ) : (
      <CircleCheck className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
    )
  return (
    <div className="flex gap-2 border-b px-3 py-2 text-sm last:border-b-0">
      {icon}
      <div>
        {d.step !== undefined && (
          <span className="mr-1.5 font-mono text-xs text-muted-foreground">step {d.step}</span>
        )}
        {d.message}
      </div>
    </div>
  )
}

export default function PlaygroundPage() {
  const queryClient = useQueryClient()
  // Restore the last editor state (content + which doc/example was open).
  const [source, setSource] = useState(() => loadEditorState()?.source ?? EXAMPLES[0].source)
  const [selectedKey, setSelectedKey] = useState(() => {
    const st = loadEditorState()
    if (!st) return `ex:${EXAMPLES[0].id}`
    if (st.key.startsWith("doc:") && !listDocuments().some((d) => `doc:${d.id}` === st.key)) return ""
    return st.key
  })
  const [docs, setDocs] = useState<SavedDocument[]>(listDocuments)
  const [runResult, setRunResult] = useState<RunResult | null>(null)
  const [runError, setRunError] = useState<string | null>(null)
  const [tab, setTab] = useState("results")
  const [chatOpen, setChatOpen] = useState(() => localStorage.getItem(CHAT_OPEN_KEY) === "1")
  // Editor selections queued as context chips for the next chat message.
  const [chatRefs, setChatRefs] = useState<CodeReference[]>([])

  const schemasQuery = useQuery({ queryKey: ["baseSchemas"], queryFn: getBaseSchemas })

  const compiled = useMemo(() => {
    if (!schemasQuery.data) return null
    return compile(source, schemasQuery.data)
  }, [source, schemasQuery.data])

  // sourceRef is written synchronously by the agent's set_document so a
  // get_compilation/run_document that follows in the same agent turn never
  // races React's re-render.
  const sourceRef = useRef(source)
  sourceRef.current = source
  const selectedKeyRef = useRef(selectedKey)
  selectedKeyRef.current = selectedKey
  const runResultRef = useRef(runResult)
  runResultRef.current = runResult

  // Single write path for edits (editor keystrokes and the agent's
  // set_document): keeps the ref in sync, persists the editor state, and
  // autosaves into the open document.
  const changeSource = (next: string) => {
    const key = selectedKeyRef.current
    sourceRef.current = next
    setSource(next)
    saveEditorState({ key, source: next })
    if (key.startsWith("doc:")) updateDocument(key.slice(4), { source: next })
  }

  /** What the editor is showing right now (reads refs, safe mid-agent-turn). */
  const activeDocumentInfo = (): DocumentInfo => {
    const key = selectedKeyRef.current
    if (key.startsWith("doc:")) {
      const d = listDocuments().find((d) => d.id === key.slice(4))
      if (d) return { id: d.id, name: d.name, kind: "saved" }
    }
    if (key.startsWith("ex:")) {
      const e = EXAMPLES.find((e) => e.id === key.slice(3))
      if (e) return { id: e.id, name: e.title, kind: "example" }
    }
    return { id: null, name: "unsaved scratch", kind: "scratch" }
  }

  const agentApi: AgentApi = {
    getDocument: () => sourceRef.current,
    setDocument: changeSource,
    getActiveDocument: activeDocumentInfo,
    listDocuments: () => ({
      active: activeDocumentInfo(),
      saved: listDocuments().map((d) => ({ id: d.id, name: d.name })),
      examples: EXAMPLES.map((e) => ({ id: e.id, title: e.title, description: e.description })),
    }),
    createDocument: ({ name, source: src }) => {
      const doc = createDocument(src ?? newDocumentSource(schemasQuery.data), name)
      setDocs(listDocuments())
      openKey(`doc:${doc.id}`, doc.source)
      return { id: doc.id, name: doc.name, kind: "saved" }
    },
    openDocument: (ref) => {
      const doc = listDocuments().find(
        (d) => d.id === ref || d.name.toLowerCase() === ref.toLowerCase(),
      )
      if (doc) {
        openKey(`doc:${doc.id}`, doc.source)
        return { id: doc.id, name: doc.name, kind: "saved" }
      }
      const ex = EXAMPLES.find((e) => e.id === ref || e.title.toLowerCase() === ref.toLowerCase())
      if (ex) {
        openKey(`ex:${ex.id}`, ex.source)
        return { id: ex.id, name: ex.title, kind: "example" }
      }
      throw new Error(`No saved document or example matches "${ref}" — call list_documents to see what exists.`)
    },
    getCompilation: () => {
      const schemas = schemasQuery.data
      if (!schemas) return { compiles: false, diagnostics: [], sql: null }
      const c = compile(sourceRef.current, schemas)
      return {
        compiles: Boolean(c.plan),
        diagnostics: c.diagnostics,
        sql: c.plan?.sqlText ?? null,
      }
    },
    getRunResults: () => (runResultRef.current ? summarizeRun(runResultRef.current) : null),
    runDocument: async () => {
      const schemas = schemasQuery.data
      if (!schemas) throw new Error("The database is still starting — try again in a moment.")
      const c = compile(sourceRef.current, schemas)
      if (!c.plan) {
        const errors = c.diagnostics
          .filter((d) => d.severity === "error")
          .map((d) => d.message)
          .join("; ")
        throw new Error(`The document does not compile: ${errors}`)
      }
      const db = await getDb()
      const res = await executePlan(db, c.plan)
      setRunResult(res)
      setRunError(null)
      setTab("results")
      queryClient.invalidateQueries({ queryKey: ["tables"] })
      return summarizeRun(res)
    },
    queryDatabase: async (sql) => {
      const out = await runQuery(sql)
      return {
        columns: out.columns,
        rows: out.rows.slice(0, 50),
        rowCount: out.rowCount,
        truncated: out.rowCount > 50,
      }
    },
    listTables: () => listTables(),
  }
  const agentApiRef = useRef<AgentApi>(agentApi)
  agentApiRef.current = agentApi

  const toggleChat = (open: boolean) => {
    setChatOpen(open)
    localStorage.setItem(CHAT_OPEN_KEY, open ? "1" : "0")
  }

  // "Add to chat" in the editor: queue the selection and make sure the chat is visible.
  const addSelectionToChat = (sel: EditorSelection) => {
    const ref: CodeReference = { id: crypto.randomUUID(), docName: activeDocumentInfo().name, ...sel }
    setChatRefs((prev) => [...prev, ref])
    toggleChat(true)
  }

  const errors = compiled?.diagnostics.filter((d) => d.severity === "error") ?? []
  const warnings = compiled?.diagnostics.filter((d) => d.severity !== "error") ?? []

  const runMutation = useMutation({
    mutationFn: async () => {
      if (!compiled?.plan) throw new Error("The document does not compile — see Problems.")
      const db = await getDb()
      return executePlan(db, compiled.plan)
    },
    onSuccess: (res) => {
      setRunResult(res)
      setRunError(null)
      setTab("results")
      queryClient.invalidateQueries({ queryKey: ["tables"] })
    },
    onError: (e) => {
      setRunError((e as Error).message)
      setTab("problems")
    },
  })

  const openKey = (key: string, nextSource: string) => {
    selectedKeyRef.current = key
    setSelectedKey(key)
    sourceRef.current = nextSource
    setSource(nextSource)
    saveEditorState({ key, source: nextSource })
    setRunResult(null)
    setRunError(null)
  }

  const selectKey = (key: string) => {
    if (key === selectedKey) return
    if (key.startsWith("ex:")) {
      const ex = EXAMPLES.find((e) => e.id === key.slice(3))
      if (ex) openKey(key, ex.source)
    } else if (key.startsWith("doc:")) {
      // read from the store, not the docs state — it may hold a stale source
      const doc = listDocuments().find((d) => d.id === key.slice(4))
      if (doc) openKey(key, doc.source)
    }
  }

  // Fresh saved document; the database (including imported tables) stays as is.
  const newDocument = () => {
    const doc = createDocument(newDocumentSource(schemasQuery.data))
    setDocs(listDocuments())
    openKey(`doc:${doc.id}`, doc.source)
  }

  const activeDocId = selectedKey.startsWith("doc:") ? selectedKey.slice(4) : null
  const activeDoc = activeDocId ? docs.find((d) => d.id === activeDocId) : null

  const renameActiveDoc = (name: string) => {
    if (!activeDocId) return
    updateDocument(activeDocId, { name })
    setDocs(listDocuments())
  }

  const deleteActiveDoc = () => {
    if (!activeDocId) return
    deleteDocument(activeDocId)
    setDocs(listDocuments())
    openKey(`ex:${EXAMPLES[0].id}`, EXAMPLES[0].source)
  }

  return (
    <ResizablePanelGroup orientation="horizontal" className="h-full">
      {/* ── editor ── */}
      <ResizablePanel defaultSize="50%" minSize="25%" className="flex min-h-0 flex-col">
        <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
          <Button
            size="sm"
            variant="outline"
            className="h-8"
            disabled={schemasQuery.isPending}
            onClick={newDocument}
          >
            <FilePlus2 className="size-3.5" /> New
          </Button>
          <Select value={selectedKey} onValueChange={selectKey}>
            <SelectTrigger className="h-8 w-[280px] text-xs">
              <SelectValue placeholder="Open a document" />
            </SelectTrigger>
            <SelectContent>
              {docs.length > 0 && (
                <SelectGroup>
                  <SelectLabel>My documents</SelectLabel>
                  {docs.map((d) => (
                    <SelectItem key={d.id} value={`doc:${d.id}`} className="text-xs">
                      {d.name}
                    </SelectItem>
                  ))}
                </SelectGroup>
              )}
              <SelectGroup>
                <SelectLabel>Examples</SelectLabel>
                {EXAMPLES.map((e) => (
                  <SelectItem key={e.id} value={`ex:${e.id}`} className="text-xs">
                    {e.title}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          {activeDoc && (
            <DocumentMenu
              key={activeDoc.id}
              name={activeDoc.name}
              onRename={renameActiveDoc}
              onDelete={deleteActiveDoc}
            />
          )}
          <div className="ml-auto flex items-center gap-2">
            {compiled && (
              <button
                type="button"
                onClick={() => setTab("problems")}
                className="flex items-center gap-2 text-xs"
              >
                {errors.length > 0 ? (
                  <Badge variant="destructive">{errors.length} error{errors.length > 1 ? "s" : ""}</Badge>
                ) : (
                  <Badge variant="secondary" className="text-emerald-700 dark:text-emerald-400">
                    compiles
                  </Badge>
                )}
                {warnings.length > 0 && <Badge variant="outline">{warnings.length} warning{warnings.length > 1 ? "s" : ""}</Badge>}
              </button>
            )}
            <Button
              size="sm"
              className="h-8"
              disabled={!compiled?.plan || runMutation.isPending || schemasQuery.isPending}
              onClick={() => runMutation.mutate()}
            >
              {runMutation.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
              Run
            </Button>
          </div>
        </div>
        {schemasQuery.isPending ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Starting Postgres in your browser…
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-hidden">
            <SimetrikEditor value={source} onChange={changeSource} onAddToChat={addSelectionToChat} />
          </div>
        )}
      </ResizablePanel>

      <ResizableHandle />

      {/* ── output ── */}
      <ResizablePanel defaultSize="50%" minSize="25%" className="flex min-h-0 flex-col">
        <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col gap-0">
          <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
            <TabsList className="h-8">
              <TabsTrigger value="results" className="text-xs">Results</TabsTrigger>
              <TabsTrigger value="sql" className="text-xs">Compiled SQL</TabsTrigger>
              <TabsTrigger value="problems" className="text-xs">
                Problems
                {compiled && (errors.length + warnings.length > 0 || runError) ? (
                  <span className={cn("ml-1 rounded-full px-1.5 text-[10px]", errors.length > 0 || runError ? "bg-destructive text-white" : "bg-muted text-muted-foreground")}>
                    {errors.length + warnings.length + (runError ? 1 : 0)}
                  </span>
                ) : null}
              </TabsTrigger>
              <TabsTrigger value="database" className="text-xs">
                <Database className="size-3.5" /> Database
              </TabsTrigger>
            </TabsList>
            {!chatOpen && (
              <Button
                size="sm"
                variant="outline"
                className="ml-auto h-8"
                onClick={() => toggleChat(true)}
              >
                <Sparkles className="size-3.5 text-violet-400" /> Assistant
              </Button>
            )}
          </div>

          <TabsContent value="results" className="min-h-0 flex-1">
            <ResultsPanel run={runResult} pending={runMutation.isPending} />
          </TabsContent>

          <TabsContent value="sql" className="min-h-0 flex-1 overflow-hidden">
            <SqlViewer
              value={
                compiled?.plan?.sqlText ??
                "-- The document does not compile yet.\n-- Fix the problems listed in the Problems tab to see the generated SQL."
              }
            />
          </TabsContent>

          <TabsContent value="problems" className="min-h-0 flex-1">
            <ScrollArea className="h-full">
              {runError && (
                <div className="flex gap-2 border-b bg-destructive/5 px-3 py-2 text-sm">
                  <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-destructive" />
                  <div>
                    <span className="font-medium">Run failed:</span> {runError}
                  </div>
                </div>
              )}
              {compiled && compiled.diagnostics.length === 0 && !runError && (
                <div className="px-3 py-6 text-center text-sm text-muted-foreground">
                  No problems — the document compiles.
                </div>
              )}
              {compiled?.diagnostics.map((d, i) => (
                <DiagnosticRow key={i} d={d} />
              ))}
            </ScrollArea>
          </TabsContent>

          <TabsContent value="database" className="min-h-0 flex-1">
            <DatabasePanel />
          </TabsContent>
        </Tabs>
      </ResizablePanel>

      {/* ── assistant ── */}
      {chatOpen && (
        <>
          <ResizableHandle />
          <ResizablePanel defaultSize="28%" minSize="20%" className="flex min-h-0 flex-col">
            <ChatPanel
              agentApiRef={agentApiRef as AgentApiRef}
              onClose={() => toggleChat(false)}
              pendingRefs={chatRefs}
              onRemoveRef={(id) => setChatRefs((prev) => prev.filter((r) => r.id !== id))}
              onClearRefs={() => setChatRefs([])}
            />
          </ResizablePanel>
        </>
      )}
    </ResizablePanelGroup>
  )
}

/** Rename / delete controls for the document that is open in the editor. */
function DocumentMenu({
  name,
  onRename,
  onDelete,
}: {
  name: string
  onRename: (name: string) => void
  onDelete: () => void
}) {
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState(name)
  const [confirmDelete, setConfirmDelete] = useState(false)

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o)
        if (o) {
          setValue(name)
          setConfirmDelete(false)
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="h-8 w-8 p-0" title="Rename or delete">
          <Pencil className="size-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-3">
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            const next = value.trim()
            if (!next) return
            onRename(next)
            setOpen(false)
          }}
        >
          <label className="text-xs text-muted-foreground" htmlFor="doc-name">
            Document name
          </label>
          <input
            id="doc-name"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            autoFocus
            className="h-8 rounded-md border bg-transparent px-2 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
          />
          <div className="flex items-center justify-between pt-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={cn("h-7 text-xs", confirmDelete ? "text-destructive" : "text-muted-foreground")}
              onClick={() => {
                if (!confirmDelete) {
                  setConfirmDelete(true)
                  return
                }
                setOpen(false)
                onDelete()
              }}
            >
              <Trash2 className="size-3.5" /> {confirmDelete ? "Really delete?" : "Delete"}
            </Button>
            <Button type="submit" size="sm" className="h-7 text-xs" disabled={!value.trim()}>
              Rename
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}

function ResultsPanel({ run, pending }: { run: RunResult | null; pending: boolean }) {
  if (pending)
    return (
      <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> Running…
      </div>
    )
  if (!run)
    return (
      <div className="flex h-full items-center justify-center px-8 text-center text-sm text-muted-foreground">
        Press Run to execute the document against the in-browser database.
        <br />
        Every step's output ports will appear here.
      </div>
    )
  return (
    // Native overflow container instead of ScrollArea: Radix's viewport wraps
    // content in a display:table div that grows past the panel width, which
    // defeats the DataGrid's own horizontal scrolling and clips wide tables.
    <div className="h-full overflow-y-auto">
      <div className="space-y-4 p-3">
        <div className="text-xs text-muted-foreground">ran in {run.ms.toFixed(0)} ms</div>
        {run.steps.map((step) => (
          <div key={step.n} className="rounded-lg border">
            <div className="border-b bg-muted/40 px-3 py-2">
              <div className="flex items-center gap-2">
                <Badge variant="outline" className="font-mono text-[10px]">step {step.n}</Badge>
                <span className="font-mono text-xs text-muted-foreground">{step.op}</span>
              </div>
              <div className="mt-1 line-clamp-2 text-xs text-muted-foreground/80">{step.title}</div>
            </div>
            {step.ports.map((port) => (
              <div key={port.name} className="border-b last:border-b-0">
                <div className="flex items-center gap-2 px-3 pt-2 text-xs font-medium">
                  {port.name}
                  <span className="text-muted-foreground">
                    · {port.rowCount} row{port.rowCount === 1 ? "" : "s"}
                    {port.rowCount > port.rows.length ? ` (showing ${port.rows.length})` : ""}
                  </span>
                  <span className="ml-auto font-mono text-[10px] text-muted-foreground/60">{port.table}</span>
                </div>
                <DataGrid columns={port.columns} rows={port.rows} />
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

function DatabasePanel() {
  const queryClient = useQueryClient()
  const [selected, setSelected] = useState<{ schema: string; name: string } | null>(null)
  const [sql, setSql] = useState("SELECT * FROM merchant_sales;")
  const [draft, setDraft] = useState<CsvDraft | null>(null)
  const [draftError, setDraftError] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const tablesQuery = useQuery({ queryKey: ["tables"], queryFn: listTables })

  const previewQuery = useQuery({
    queryKey: ["preview", selected?.schema, selected?.name],
    queryFn: () => previewTable(selected!.schema, selected!.name),
    enabled: Boolean(selected),
  })

  const sqlMutation = useMutation({ mutationFn: runQuery })

  const runSql = () => {
    setSelected(null)
    setDraft(null)
    sqlMutation.mutate(sql)
  }

  const pickFile = async (file: File | undefined) => {
    if (!file) return
    setDraftError(null)
    try {
      setDraft(await parseCsvFile(file))
      setSelected(null)
    } catch (e) {
      setDraft(null)
      setDraftError((e as Error).message)
    }
  }

  const importMutation = useMutation({
    mutationFn: createTableFromCsv,
    onSuccess: (_, d) => {
      setDraft(null)
      setDraftError(null)
      setSelected({ schema: "public", name: d.tableName })
      queryClient.invalidateQueries({ queryKey: ["tables"] })
      // the new table is a source base the compiler must know about
      queryClient.invalidateQueries({ queryKey: ["baseSchemas"] })
    },
    onError: (e) => setDraftError((e as Error).message),
  })

  const [confirmReset, setConfirmReset] = useState(false)
  const resetMutation = useMutation({
    mutationFn: resetDb,
    onSuccess: () => {
      setConfirmReset(false)
      setSelected(null)
      setDraft(null)
      setDraftError(null)
      sqlMutation.reset()
      queryClient.invalidateQueries({ queryKey: ["tables"] })
      queryClient.invalidateQueries({ queryKey: ["baseSchemas"] })
      queryClient.invalidateQueries({ queryKey: ["preview"] })
    },
  })

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* ── top: tables + data ── */}
      <div className="grid min-h-0 flex-[3] grid-cols-[220px_1fr]">
        <div className="flex min-h-0 flex-col border-r">
          <ScrollArea className="min-h-0 flex-1">
            <div className="p-2">
              {(["public", "run"] as const).map((schema) => {
                const tables = tablesQuery.data?.filter((t) => t.schema === schema) ?? []
                return (
                  <div key={schema} className="mb-3">
                    <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                      {schema === "public" ? "source bases" : "last run"}
                    </div>
                    {tables.length === 0 && (
                      <div className="px-2 text-xs text-muted-foreground/60">
                        {schema === "run" ? "run a document first" : "—"}
                      </div>
                    )}
                    {tables.map((t) => (
                      <button
                        key={`${t.schema}.${t.name}`}
                        type="button"
                        onClick={() => {
                          setSelected({ schema: t.schema, name: t.name })
                          setDraft(null)
                        }}
                        className={cn(
                          "flex w-full items-center justify-between rounded px-2 py-1 text-left font-mono text-xs hover:bg-muted",
                          selected?.name === t.name && selected?.schema === t.schema && "bg-muted",
                        )}
                      >
                        <span className="truncate">{t.name}</span>
                        <span className="ml-2 text-[10px] text-muted-foreground">{t.rowCount}</span>
                      </button>
                    ))}
                  </div>
                )
              })}
            </div>
          </ScrollArea>
          <div className="shrink-0 border-t p-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(e) => {
                void pickFile(e.target.files?.[0])
                e.target.value = ""
              }}
            />
            <Button
              variant="outline"
              size="sm"
              className="h-7 w-full text-xs"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload className="size-3.5" /> Import CSV
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className={cn(
                "mt-1 h-7 w-full text-xs text-muted-foreground",
                confirmReset && "text-destructive hover:text-destructive",
              )}
              disabled={resetMutation.isPending}
              onClick={() => {
                if (!confirmReset) {
                  setConfirmReset(true)
                  return
                }
                resetMutation.mutate()
              }}
              onBlur={() => setConfirmReset(false)}
            >
              {resetMutation.isPending ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <RotateCcw className="size-3.5" />
              )}
              {confirmReset ? "Really reset all data?" : "Reset database"}
            </Button>
          </div>
        </div>
        <div className="min-h-0 min-w-0 overflow-y-auto">
          {draft ? (
            <ImportDraftPanel
              draft={draft}
              error={draftError}
              pending={importMutation.isPending}
              onChangeName={(tableName) => setDraft({ ...draft, tableName })}
              onCancel={() => {
                setDraft(null)
                setDraftError(null)
              }}
              onCreate={() =>
                importMutation.mutate({ ...draft, tableName: sanitizeIdentifier(draft.tableName) })
              }
            />
          ) : selected ? (
            previewQuery.data ? (
              <DataGrid columns={previewQuery.data.columns} rows={previewQuery.data.rows} />
            ) : (
              <div className="p-4 text-sm text-muted-foreground">loading…</div>
            )
          ) : sqlMutation.data ? (
            <DataGrid columns={sqlMutation.data.columns} rows={sqlMutation.data.rows} />
          ) : sqlMutation.error ? (
            <div className="p-4 font-mono text-xs text-destructive">{(sqlMutation.error as Error).message}</div>
          ) : (
            <div className="p-6 text-center text-sm text-muted-foreground">
              {draftError ? (
                <span className="text-destructive">{draftError}</span>
              ) : (
                "Pick a table on the left, import a CSV, or run SQL below."
              )}
            </div>
          )}
        </div>
      </div>

      {/* ── bottom: SQL console ── */}
      <div className="flex min-h-0 flex-[2] flex-col border-t">
        <div className="flex shrink-0 items-center justify-between border-b bg-muted/40 px-3 py-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            SQL console
          </span>
          <Button size="sm" className="h-7" disabled={sqlMutation.isPending} onClick={runSql}>
            {sqlMutation.isPending ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Play className="size-3.5" />
            )}
            Run SQL
            <kbd className="ml-1 rounded bg-primary-foreground/15 px-1 font-mono text-[10px] font-normal">
              ⌘↩
            </kbd>
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-hidden">
          <SqlEditor value={sql} onChange={setSql} onRun={runSql} />
        </div>
      </div>
    </div>
  )
}

function ImportDraftPanel({
  draft,
  error,
  pending,
  onChangeName,
  onCancel,
  onCreate,
}: {
  draft: CsvDraft
  error: string | null
  pending: boolean
  onChangeName: (name: string) => void
  onCancel: () => void
  onCreate: () => void
}) {
  return (
    <div className="flex flex-col gap-3 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Upload className="size-4 shrink-0 text-muted-foreground" />
        <span className="text-sm font-medium">Import {draft.fileName}</span>
        <span className="text-xs text-muted-foreground">
          {draft.rows.length} row{draft.rows.length === 1 ? "" : "s"} · {draft.columns.length} column
          {draft.columns.length === 1 ? "" : "s"}
        </span>
        <div className="ml-auto flex items-center gap-2">
          <Button variant="ghost" size="sm" className="h-7 text-xs" disabled={pending} onClick={onCancel}>
            Cancel
          </Button>
          <Button size="sm" className="h-7 text-xs" disabled={pending || !draft.tableName.trim()} onClick={onCreate}>
            {pending ? <Loader2 className="size-3.5 animate-spin" /> : <CircleCheck className="size-3.5" />}
            Create table
          </Button>
        </div>
      </div>

      <label className="flex items-center gap-2 text-xs">
        <span className="text-muted-foreground">Table name</span>
        <input
          value={draft.tableName}
          onChange={(e) => onChangeName(e.target.value)}
          className="h-7 w-56 rounded-md border bg-transparent px-2 font-mono text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
        />
      </label>

      {error && <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">{error}</div>}

      <div className="flex flex-wrap gap-1.5">
        {draft.columns.map((c) => (
          <Badge key={c.name} variant="outline" className="gap-1 font-mono text-[10px]">
            {c.name}
            <span className="text-muted-foreground">{c.type}</span>
          </Badge>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        skt_id, skt_created_at and skt_updated_at are added automatically so the table can be used
        as an @base in documents.
      </p>

      <div className="rounded-lg border">
        <div className="border-b bg-muted/40 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
          preview · first {Math.min(draft.rows.length, 20)} rows
        </div>
        <DataGrid columns={draft.columns.map((c) => c.name)} rows={draft.rows.slice(0, 20)} />
      </div>
    </div>
  )
}
