// ── Saved documents: named DSL scripts persisted in localStorage ─────────────
// The database itself reseeds per page load; documents are the one thing the
// playground keeps across sessions, together with the last editor state.

export interface SavedDocument {
  id: string
  name: string
  source: string
  updatedAt: number
}

/** What the editor was showing: a saved doc, an example, or scratch content. */
export interface EditorState {
  key: string // "doc:<id>" | "ex:<id>" | ""
  source: string
}

const DOCS_KEY = "simetrik-playground:documents"
const EDITOR_KEY = "simetrik-playground:editor"

function readDocs(): SavedDocument[] {
  try {
    const raw = localStorage.getItem(DOCS_KEY)
    const parsed = raw ? (JSON.parse(raw) as SavedDocument[]) : []
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function writeDocs(docs: SavedDocument[]): void {
  localStorage.setItem(DOCS_KEY, JSON.stringify(docs))
}

/** Documents in creation order (stable while typing). */
export function listDocuments(): SavedDocument[] {
  return readDocs()
}

function dedupeName(docs: SavedDocument[], want: string): string {
  const taken = new Set(docs.map((d) => d.name))
  if (!taken.has(want)) return want
  let n = 2
  while (taken.has(`${want} ${n}`)) n++
  return `${want} ${n}`
}

export function createDocument(source: string, name = "Untitled"): SavedDocument {
  const docs = readDocs()
  const doc: SavedDocument = {
    id: crypto.randomUUID(),
    name: dedupeName(docs, name.trim() || "Untitled"),
    source,
    updatedAt: Date.now(),
  }
  writeDocs([...docs, doc])
  return doc
}

export function updateDocument(id: string, patch: { name?: string; source?: string }): void {
  const docs = readDocs()
  const doc = docs.find((d) => d.id === id)
  if (!doc) return
  if (patch.name !== undefined) doc.name = patch.name
  if (patch.source !== undefined) doc.source = patch.source
  doc.updatedAt = Date.now()
  writeDocs(docs)
}

export function deleteDocument(id: string): void {
  writeDocs(readDocs().filter((d) => d.id !== id))
}

export function loadEditorState(): EditorState | null {
  try {
    const raw = localStorage.getItem(EDITOR_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as EditorState
    return typeof parsed?.source === "string" && typeof parsed?.key === "string" ? parsed : null
  } catch {
    return null
  }
}

export function saveEditorState(state: EditorState): void {
  localStorage.setItem(EDITOR_KEY, JSON.stringify(state))
}
