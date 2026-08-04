import { NavLink, Navigate, Route, Routes } from "react-router-dom"
import { cn } from "@/lib/utils"
import DocsPage from "@/pages/DocsPage"
import PlaygroundPage from "@/pages/PlaygroundPage"

function NavItem({ to, label }: { to: string; label: string }) {
  return (
    <NavLink
      to={to}
      className={({ isActive }) =>
        cn(
          "rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
          isActive ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground",
        )
      }
    >
      {label}
    </NavLink>
  )
}

export default function App() {
  return (
    <div className="flex h-dvh flex-col">
      <header className="flex shrink-0 items-center gap-6 border-b px-4 py-2.5">
        <div className="flex items-baseline gap-2">
          <span className="font-semibold tracking-tight">Simetrik Language</span>
          <span className="text-xs text-muted-foreground">v0.2 playground</span>
        </div>
        <nav className="flex gap-1">
          <NavItem to="/playground" label="Playground" />
          <NavItem to="/docs" label="Documentation" />
        </nav>
        <div className="ml-auto hidden text-xs text-muted-foreground sm:block">
          PGlite · Postgres in your browser · no backend
        </div>
      </header>
      <main className="min-h-0 flex-1">
        <Routes>
          <Route path="/" element={<Navigate to="/playground" replace />} />
          <Route path="/playground" element={<PlaygroundPage />} />
          <Route path="/docs" element={<DocsPage />} />
        </Routes>
      </main>
    </div>
  )
}
