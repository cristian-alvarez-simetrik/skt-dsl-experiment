import { StreamLanguage } from "@codemirror/language"
import { PostgreSQL, sql } from "@codemirror/lang-sql"
import { EditorState } from "@codemirror/state"
import { EditorView, keymap } from "@codemirror/view"
import { oneDark } from "@codemirror/theme-one-dark"
import CodeMirror from "@uiw/react-codemirror"
import { useMemo, useRef } from "react"

// ── Simetrik Language syntax highlighting ────────────────────────────────────
// Token names map to @lezer/highlight tags: keyword, heading, variableName,
// propertyName, atom, string, number, operator, meta.

const HEADER_KEYS = /^(Language|Dataset|Version|Catalogue|Built from|Purpose|Ruleset)\s*:/
const SECTIONS = /^(Trigger|Rules)\b/

const simetrikLanguage = StreamLanguage.define({
  token(stream) {
    if (stream.sol()) {
      if (stream.match(HEADER_KEYS)) return "keyword"
      if (stream.match(SECTIONS)) return "heading"
    }
    if (stream.match(/^@[A-Za-z_]\w*/)) return "variableName"
    if (stream.match(/^#[A-Za-z_]\w*/)) return "propertyName"
    if (stream.match(/^ff\([A-Za-z_]\w*\)/)) return "atom"
    if (stream.match(/^"[^"]*"/)) return "string"
    if (stream.match(/^\d+(\.\d+)?/)) return "number"
    if (stream.match(/^(→|->)/)) return "operator"
    if (
      stream.match(/^(tie-break|cardinality|where all of|row identifier|arrival time|last update time|outcome)\b/)
    )
      return "meta"
    stream.next()
    return null
  },
})

const chrome = EditorView.theme(
  {
    "&": { fontSize: "12.5px", height: "100%", backgroundColor: "transparent" },
    ".cm-content": { fontFamily: "var(--font-mono, ui-monospace, monospace)", padding: "12px 0" },
    ".cm-gutters": { backgroundColor: "transparent", borderRight: "1px solid var(--border)" },
    "&.cm-focused": { outline: "none" },
    ".cm-scroller": { lineHeight: "1.65" },
  },
  { dark: true },
)

/** Read-only SQL viewer for the compiled plan. */
export function SqlViewer({ value }: { value: string }) {
  const extensions = useMemo(
    () => [sql({ dialect: PostgreSQL }), chrome, EditorView.lineWrapping, EditorState.readOnly.of(true)],
    [],
  )
  return (
    <CodeMirror
      value={value}
      extensions={extensions}
      theme={oneDark}
      height="100%"
      style={{ height: "100%" }}
      editable={false}
      basicSetup={{
        lineNumbers: true,
        foldGutter: false,
        highlightActiveLine: false,
        highlightActiveLineGutter: false,
        autocompletion: false,
      }}
    />
  )
}

/** Editable SQL console editor. Mod-Enter runs the query. */
export function SqlEditor({
  value,
  onChange,
  onRun,
}: {
  value: string
  onChange: (v: string) => void
  onRun?: () => void
}) {
  const onRunRef = useRef(onRun)
  onRunRef.current = onRun
  const extensions = useMemo(
    () => [
      keymap.of([
        {
          key: "Mod-Enter",
          run: () => {
            onRunRef.current?.()
            return true
          },
        },
      ]),
      sql({ dialect: PostgreSQL }),
      chrome,
      EditorView.lineWrapping,
    ],
    [],
  )
  return (
    <CodeMirror
      value={value}
      onChange={onChange}
      extensions={extensions}
      theme={oneDark}
      height="100%"
      style={{ height: "100%" }}
      basicSetup={{
        lineNumbers: true,
        foldGutter: false,
        highlightActiveLine: true,
        highlightActiveLineGutter: true,
        autocompletion: false,
      }}
    />
  )
}

export function SimetrikEditor({
  value,
  onChange,
}: {
  value: string
  onChange: (v: string) => void
}) {
  const extensions = useMemo(() => [simetrikLanguage, chrome, EditorView.lineWrapping], [])
  return (
    <CodeMirror
      value={value}
      onChange={onChange}
      extensions={extensions}
      theme={oneDark}
      height="100%"
      style={{ height: "100%" }}
      basicSetup={{
        lineNumbers: true,
        foldGutter: false,
        highlightActiveLine: true,
        highlightActiveLineGutter: true,
        autocompletion: false,
        searchKeymap: true,
      }}
    />
  )
}
