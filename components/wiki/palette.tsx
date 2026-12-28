'use client'
// Command K. Assets and core features are already on the page, so they match as
// you type; specs, plans, work items and releases come from the app's search,
// limited to this product, and open in CodePlans.
import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ArrowRight, ArrowUpRight, Boxes, Layers, Loader2 } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { SEARCH_TYPE_ICONS, statusLabel } from '@/components/search-icons'
import {
  MIN_QUERY_LENGTH,
  SEARCH_TYPE_LABELS,
  type SearchResponse,
  type SearchType,
} from '@/lib/search-types'
import { wikiHref } from '@/lib/wiki/model'

export type PaletteEntry = {
  key: string
  name: string
  hint: string
  href: string
}
const REMOTE: SearchType[] = ['spec', 'plan', 'work_item', 'release']
const DEBOUNCE_MS = 150
const ITEM =
  'data-[selected=true]:bg-brand/15 data-[selected=true]:text-foreground'

export function WikiPalette({
  open,
  onOpenChange,
  product,
  assets,
  features,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  product: { id: string; name: string; slug: string }
  assets: PaletteEntry[]
  features: PaletteEntry[]
}) {
  const router = useRouter()
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<SearchResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const request = useRef<AbortController | null>(null)
  const q = query.trim()
  const deep = q.length >= MIN_QUERY_LENGTH

  useEffect(() => {
    if (!open) {
      setQuery('')
      setFound(null)
    }
  }, [open])
  useEffect(() => {
    request.current?.abort()
    if (!deep) {
      setFound(null)
      setLoading(false)
      return
    }
    const controller = new AbortController()
    request.current = controller
    setLoading(true)
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          q,
          product: product.id,
          types: REMOTE.join(','),
          limit: '5',
        })
        const res = await fetch(`/api/search?${params}`, {
          signal: controller.signal,
        })
        if (res.ok) setFound(await res.json())
      } catch {
        // Replaced by a newer search, or offline: keep what is shown.
      } finally {
        if (request.current === controller) setLoading(false)
      }
    }, DEBOUNCE_MS)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [q, deep, product.id])

  const matches = (entries: PaletteEntry[]) => {
    const terms = q.toLowerCase().split(/\s+/).filter(Boolean)
    return entries.filter((e) =>
      terms.every((t) => e.name.toLowerCase().includes(t)),
    )
  }
  const go = (href: string) => {
    onOpenChange(false)
    router.push(href)
  }
  const local = [
    { label: 'Assets', Icon: Boxes, entries: matches(assets).slice(0, 7) },
    {
      label: 'Core features',
      Icon: Layers,
      entries: deep ? matches(features).slice(0, 7) : [],
    },
  ]
  const remote = REMOTE.map((type) => ({
    type,
    results: (deep ? (found?.results ?? []) : []).filter(
      (r) => r.type === type,
    ),
  })).filter((g) => g.results.length)
  const none =
    deep && !loading && !remote.length && local.every((g) => !g.entries.length)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogHeader className="sr-only">
        <DialogTitle>Search {product.name}</DialogTitle>
        <DialogDescription>
          Find an asset, core feature, spec, plan, work item or release.
        </DialogDescription>
      </DialogHeader>
      <DialogContent
        className="top-[14%] translate-y-0 overflow-hidden p-0 sm:max-w-2xl"
        showCloseButton={false}
      >
        <Command
          shouldFilter={false}
          className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground [&_[cmdk-group]]:px-2"
        >
          <div className="relative">
            <CommandInput
              value={query}
              onValueChange={setQuery}
              placeholder="Find an asset, feature, spec, plan or work item"
              className="h-12"
            />
            {loading && (
              <Loader2 className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted-foreground" />
            )}
          </div>
          <CommandList className="max-h-[56vh] pb-2">
            {none && (
              <p className="px-4 py-6 text-center text-sm text-muted-foreground">
                No titles match “{q}”.
              </p>
            )}
            {local.map(
              ({ label, Icon, entries }) =>
                entries.length > 0 && (
                  <CommandGroup key={label} heading={label}>
                    {entries.map((e) => (
                      <CommandItem
                        key={e.key}
                        value={e.key}
                        onSelect={() => go(e.href)}
                        className={ITEM}
                      >
                        <Icon className="h-4 w-4 text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate">{e.name}</span>
                        <span className="text-xs text-muted-foreground">
                          {e.hint}
                        </span>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                ),
            )}
            {remote.map(({ type, results }) => {
              const Icon = SEARCH_TYPE_ICONS[type]
              return (
                <CommandGroup key={type} heading={SEARCH_TYPE_LABELS[type]}>
                  {results.map((r) => (
                    <CommandItem
                      key={r.id}
                      value={`${type}:${r.id}`}
                      onSelect={() => {
                        onOpenChange(false)
                        window.open(r.url, '_blank', 'noopener')
                      }}
                      className={ITEM}
                    >
                      <Icon className="h-4 w-4 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">{r.title}</span>
                      <span className="text-xs text-muted-foreground">
                        {statusLabel(r.status)}
                      </span>
                      <ArrowUpRight
                        className="h-3.5 w-3.5 text-muted-foreground"
                        aria-label="Opens in CodePlans"
                      />
                    </CommandItem>
                  ))}
                </CommandGroup>
              )
            })}
            {deep && (
              <CommandGroup>
                <CommandItem
                  value="everything"
                  onSelect={() =>
                    go(wikiHref(product.slug, { view: 'documents', q }))
                  }
                  className={ITEM}
                >
                  <ArrowRight className="h-4 w-4" />
                  Search inside every document for “{q}”
                </CommandItem>
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  )
}
