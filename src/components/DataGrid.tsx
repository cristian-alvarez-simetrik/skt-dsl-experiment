import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"

function fmt(v: unknown): { text: string; muted: boolean } {
  if (v === null || v === undefined) return { text: "∅", muted: true }
  if (v instanceof Date) return { text: v.toISOString().replace(".000Z", "Z"), muted: false }
  if (typeof v === "boolean") return { text: v ? "yes" : "no", muted: false }
  return { text: String(v), muted: false }
}

export function DataGrid({
  columns,
  rows,
  emptyLabel = "no rows",
}: {
  columns: string[]
  rows: Record<string, unknown>[]
  emptyLabel?: string
}) {
  if (rows.length === 0)
    return <div className="px-3 py-6 text-center text-sm text-muted-foreground">{emptyLabel}</div>
  return (
    <div className="overflow-x-auto">
      <Table className="text-xs">
        <TableHeader>
          <TableRow>
            {columns.map((c) => (
              <TableHead key={c} className="h-8 whitespace-nowrap font-mono text-[11px]">
                {c}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, i) => (
            <TableRow key={i}>
              {columns.map((c) => {
                const { text, muted } = fmt(row[c])
                return (
                  <TableCell
                    key={c}
                    className={`whitespace-nowrap py-1.5 font-mono text-[11px] ${muted ? "text-muted-foreground/50" : ""}`}
                  >
                    {text.length > 40 ? `${text.slice(0, 40)}…` : text}
                  </TableCell>
                )
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
