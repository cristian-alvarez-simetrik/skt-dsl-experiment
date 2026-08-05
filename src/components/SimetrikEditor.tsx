import { StreamLanguage } from "@codemirror/language"
import { PostgreSQL, sql } from "@codemirror/lang-sql"
import { EditorState, StateField } from "@codemirror/state"
import { EditorView, keymap, showTooltip, type Tooltip } from "@codemirror/view"
import { oneDark } from "@codemirror/theme-one-dark"
import CodeMirror from "@uiw/react-codemirror"
import { useMemo, useRef } from "react"
import type { EditorSelection } from "@/lib/code-ref"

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

// ── "Add to chat" floating button on selection ──────────────────────────────

const ADD_TO_CHAT_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M12 7v6"/><path d="M9 10h6"/></svg>`

function selectionInfo(state: EditorState): EditorSelection | null {
  const r = state.selection.main
  if (r.empty) return null
  const fromLine = state.doc.lineAt(r.from)
  const toLine = state.doc.lineAt(r.to)
  return {
    fromLine: fromLine.number,
    fromCol: r.from - fromLine.from + 1,
    toLine: toLine.number,
    toCol: Math.max(r.to - toLine.from, 1),
    code: state.sliceDoc(r.from, r.to),
  }
}

/**
 * Floating "Add to chat" button above the selection. The callback lives in a
 * ref so the extension (memoized once) always sees the latest handler.
 */
function addToChatExtension(onAdd: { current: ((sel: EditorSelection) => void) | undefined }) {
  const getTooltip = (state: EditorState): Tooltip | null => {
    if (state.selection.main.empty || !onAdd.current) return null
    return {
      pos: state.selection.main.head,
      above: true,
      strictSide: false,
      create: (view) => {
        const btn = document.createElement("button")
        btn.type = "button"
        btn.className = "cm-skt-add-to-chat"
        btn.innerHTML = `${ADD_TO_CHAT_ICON}<span>Add to chat</span>`
        // mousedown would move focus and clear the selection before click fires
        btn.onmousedown = (e) => e.preventDefault()
        btn.onclick = () => {
          const info = selectionInfo(view.state)
          if (info) onAdd.current?.(info)
          // collapse the selection so the button disappears (feedback that it worked)
          view.dispatch({ selection: { anchor: view.state.selection.main.to } })
        }
        return { dom: btn }
      },
    }
  }
  const field = StateField.define<Tooltip | null>({
    create: getTooltip,
    update: (value, tr) => (tr.docChanged || tr.selection ? getTooltip(tr.state) : value),
    provide: (f) => showTooltip.from(f),
  })
  const theme = EditorView.theme({
    ".cm-tooltip:has(> .cm-skt-add-to-chat)": {
      backgroundColor: "transparent",
      border: "none",
    },
    ".cm-skt-add-to-chat": {
      display: "inline-flex",
      alignItems: "center",
      gap: "5px",
      margin: "0 0 4px",
      padding: "3px 10px",
      borderRadius: "6px",
      border: "1px solid rgba(139, 92, 246, 0.5)",
      backgroundColor: "#2e1065",
      color: "#ddd6fe",
      fontSize: "11px",
      fontFamily: "inherit",
      cursor: "pointer",
      boxShadow: "0 2px 8px rgba(0, 0, 0, 0.35)",
    },
    ".cm-skt-add-to-chat:hover": {
      backgroundColor: "#4c1d95",
      color: "#ede9fe",
    },
  })
  return [field, theme]
}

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
  onAddToChat,
}: {
  value: string
  onChange: (v: string) => void
  /** Selection handed to the chat when the floating "Add to chat" button is clicked. */
  onAddToChat?: (sel: EditorSelection) => void
}) {
  const onAddToChatRef = useRef(onAddToChat)
  onAddToChatRef.current = onAddToChat
  const extensions = useMemo(
    () => [simetrikLanguage, chrome, EditorView.lineWrapping, addToChatExtension(onAddToChatRef)],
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
        searchKeymap: true,
      }}
    />
  )
}
