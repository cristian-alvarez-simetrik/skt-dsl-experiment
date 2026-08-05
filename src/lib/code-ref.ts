// ── Editor selections attached to chat messages ─────────────────────────────
// "Add to chat" in the editor captures a selection (document, line/character
// range, code). Pending references are shown as chips in the chat input; on
// send they are encoded into the message text as <<<selection …>>> blocks so
// the model sees exactly which code the user means, and the chat renderer
// decodes them back into highlighted reference cards.

export interface EditorSelection {
  fromLine: number
  fromCol: number
  toLine: number
  toCol: number
  code: string
}

export interface CodeReference extends EditorSelection {
  id: string
  docName: string
}

/** Compact "L4:C1-L6:C12" range label. */
export function refRange(r: EditorSelection): string {
  if (r.fromLine === r.toLine) return `L${r.fromLine}:C${r.fromCol}-C${r.toCol}`
  return `L${r.fromLine}:C${r.fromCol}-L${r.toLine}:C${r.toCol}`
}

/** A selection block decoded from a sent message. */
export interface ParsedSelection {
  docName: string
  range: string
  code: string
}

const BLOCK_RE = /<<<selection doc="([^"]*)" range="([^"]*)">>>\n([\s\S]*?)\n<<<end-selection>>>\s*/g

/** Prefix the message text with one block per attached reference. */
export function encodeMessageText(refs: CodeReference[], text: string): string {
  const blocks = refs.map(
    (r) =>
      `<<<selection doc="${r.docName.replaceAll('"', "'")}" range="${refRange(r)}">>>\n${r.code}\n<<<end-selection>>>`,
  )
  return [...blocks, text].filter(Boolean).join("\n\n")
}

/** Split a sent message back into its selection blocks and the typed text. */
export function decodeMessageText(raw: string): { refs: ParsedSelection[]; text: string } {
  const refs: ParsedSelection[] = []
  const text = raw
    .replace(BLOCK_RE, (_all, docName: string, range: string, code: string) => {
      refs.push({ docName, range, code })
      return ""
    })
    .trim()
  return { refs, text }
}
