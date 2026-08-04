import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { AlertCircle, CircleCheck, Database, Loader2, Play, Sparkles, TriangleAlert } from "lucide-react"
import { useMemo, useRef, useState } from "react"
import ChatPanel from "@/components/ChatPanel"
import { DataGrid } from "@/components/DataGrid"
import { SimetrikEditor, SqlEditor, SqlViewer } from "@/components/SimetrikEditor"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import type { AgentApi, AgentApiRef, RunResultSummary } from "@/lib/ai/agent-api"
import { getBaseSchemas, getDb, listTables, previewTable, runQuery } from "@/lib/db/client"
import { compile } from "@/lib/dsl/compile"
import { EXAMPLES } from "@/lib/dsl/examples"
import { executePlan, type RunResult } from "@/lib/dsl/executor"
import type { Diagnostic } from "@/lib/dsl/types"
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
  const [source, setSource] = useState(EXAMPLES[0].source)
  const [exampleId, setExampleId] = useState(EXAMPLES[0].id)
  const [runResult, setRunResult] = useState<RunResult | null>(null)
  const [runError, setRunError] = useState<string | null>(null)
  const [tab, setTab] = useState("results")
  const [chatOpen, setChatOpen] = useState(() => localStorage.getItem(CHAT_OPEN_KEY) === "1")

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
  const runResultRef = useRef(runResult)
  runResultRef.current = runResult

  const agentApi: AgentApi = {
    getDocument: () => sourceRef.current,
    setDocument: (next) => {
      sourceRef.current = next
      setSource(next)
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

  const selectExample = (id: string) => {
    const ex = EXAMPLES.find((e) => e.id === id)
    if (!ex) return
    setExampleId(id)
    setSource(ex.source)
    setRunResult(null)
    setRunError(null)
  }

  return (
    <ResizablePanelGroup orientation="horizontal" className="h-full">
      {/* ── editor ── */}
      <ResizablePanel defaultSize="50%" minSize="25%" className="flex min-h-0 flex-col">
        <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2">
          <Select value={exampleId} onValueChange={selectExample}>
            <SelectTrigger className="h-8 w-[300px] text-xs">
              <SelectValue placeholder="Load an example" />
            </SelectTrigger>
            <SelectContent>
              {EXAMPLES.map((e) => (
                <SelectItem key={e.id} value={e.id} className="text-xs">
                  {e.title}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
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
            <SimetrikEditor value={source} onChange={setSource} />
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
            />
          </ResizablePanel>
        </>
      )}
    </ResizablePanelGroup>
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
  const [selected, setSelected] = useState<{ schema: string; name: string } | null>(null)
  const [sql, setSql] = useState("SELECT * FROM merchant_sales;")
  const tablesQuery = useQuery({ queryKey: ["tables"], queryFn: listTables })

  const previewQuery = useQuery({
    queryKey: ["preview", selected?.schema, selected?.name],
    queryFn: () => previewTable(selected!.schema, selected!.name),
    enabled: Boolean(selected),
  })

  const sqlMutation = useMutation({ mutationFn: runQuery })

  const runSql = () => {
    setSelected(null)
    sqlMutation.mutate(sql)
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* ── top: tables + data ── */}
      <div className="grid min-h-0 flex-[3] grid-cols-[220px_1fr]">
        <ScrollArea className="h-full border-r">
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
                      onClick={() => setSelected({ schema: t.schema, name: t.name })}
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
        <div className="min-h-0 min-w-0 overflow-y-auto">
          {selected ? (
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
              Pick a table on the left, or run SQL below.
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
