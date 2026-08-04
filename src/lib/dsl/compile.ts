import { emit } from "./emitter"
import { parseDocument } from "./parser"
import type { BaseSchemas, CompileResult } from "./types"

/** Parse + validate + emit. Returns a plan only when there are no errors. */
export function compile(text: string, baseSchemas: BaseSchemas): CompileResult {
  const { doc, diagnostics } = parseDocument(text)
  if (diagnostics.some((d) => d.severity === "error")) {
    return { doc, diagnostics }
  }
  const emitted = emit(doc, baseSchemas)
  const all = [...diagnostics, ...emitted.diagnostics]
  if (all.some((d) => d.severity === "error")) {
    return { doc, diagnostics: all }
  }
  return { doc, diagnostics: all, plan: emitted.plan }
}
