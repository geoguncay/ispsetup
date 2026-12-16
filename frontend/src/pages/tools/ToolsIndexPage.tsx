/**
 * ToolsIndexPage — /tools: tarjetas de todas las herramientas, agrupadas por tema y con buscador.
 */
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Calculator, Search, ArrowRight } from 'lucide-react'
import { CATEGORY_LABELS, TOOLS, type ToolCategory, type ToolEntry } from './catalog'

const normalize = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')

function ToolCard({ tool }: { tool: ToolEntry }) {
  const Icon = tool.icon
  const body = (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className={`flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg ${tool.soon ? 'bg-secondary/40' : 'bg-cyan-500/15'}`}>
          <Icon className={`h-5 w-5 ${tool.soon ? 'text-muted-foreground' : 'text-cyan-400'}`} />
        </div>
        {tool.soon ? (
          <span className="rounded-full border border-border/60 px-2 py-0.5 text-[10px] text-muted-foreground">Próximamente</span>
        ) : (
          <ArrowRight className="h-4 w-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-cyan-400" />
        )}
      </div>
      <p className="mt-3 text-sm font-semibold text-foreground">{tool.title}</p>
      <p className="mt-1 text-xs text-muted-foreground leading-relaxed">{tool.description}</p>
    </>
  )
  if (tool.soon) {
    return <div className="glass-card p-4 opacity-60" aria-disabled="true">{body}</div>
  }
  return (
    <Link to={tool.to} className="group glass-card p-4 transition-colors hover:border-cyan-500/50 hover:bg-cyan-500/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500">
      {body}
    </Link>
  )
}

export function ToolsIndexPage() {
  const [query, setQuery] = useState('')
  const q = normalize(query.trim())
  const matches = TOOLS.filter((t) => !q || normalize(`${t.title} ${t.description} ${t.keywords}`).includes(q))
  const categories = Object.keys(CATEGORY_LABELS) as ToolCategory[]

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div>
          <h1 className="sm:text-2xl font-bold text-foreground flex items-center gap-2">
            <Calculator className="w-6 h-6 text-cyan-400" />
            Herramientas
          </h1>
        </div>
        <div className="relative w-full sm:w-72">
          <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar: fibra, burst, cgnat…"
            className="input-field pl-8 text-sm"
            aria-label="Buscar herramienta"
          />
        </div>
      </div>

      {matches.length === 0 && (
        <p className="glass-card p-6 text-center text-sm text-muted-foreground">Ninguna herramienta coincide con «{query}».</p>
      )}

      {categories.map((category) => {
        const tools = matches.filter((t) => t.category === category).sort((a, b) => Number(!!a.soon) - Number(!!b.soon))
        if (!tools.length) return null
        return (
          <section key={category} className="space-y-3">
            <div>
              <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{CATEGORY_LABELS[category].label}</h2>
              <p className="text-[11px] text-muted-foreground/80">{CATEGORY_LABELS[category].hint}</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {tools.map((tool) => <ToolCard key={tool.to} tool={tool} />)}
            </div>
          </section>
        )
      })}
    </div>
  )
}
