import Markdown from "react-markdown"
import remarkGfm from "remark-gfm"
import { ScrollArea } from "@/components/ui/scroll-area"
import { DOCS_MARKDOWN } from "@/lib/docs"

export default function DocsPage() {
  return (
    <ScrollArea className="h-full">
      <article className="prose prose-neutral dark:prose-invert mx-auto max-w-3xl px-6 py-10 prose-headings:tracking-tight prose-code:before:content-none prose-code:after:content-none prose-table:text-sm prose-pre:text-[12px]">
        <Markdown remarkPlugins={[remarkGfm]}>{DOCS_MARKDOWN}</Markdown>
      </article>
    </ScrollArea>
  )
}
