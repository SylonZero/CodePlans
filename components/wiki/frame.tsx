'use client'
// The Wiki's frame: top bar, sidebar and the page. It stays in place while the
// page inside it changes.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import Link, { useLinkStatus } from 'next/link'
import { AnimatePresence, motion, MotionConfig } from 'motion/react'
import {
  ArrowUpRight,
  ChevronRight,
  ChevronsUpDown,
  History,
  Info,
  LibraryBig,
  Map as MapIcon,
  Menu,
  MessageSquareText,
  Search,
  type LucideIcon,
} from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from '@/components/ui/sheet'
import { ThemeToggle } from '@/components/theme-toggle'
import { wikiHref } from '@/lib/wiki/model'
import { WikiPalette, type PaletteEntry } from './palette'

export type Crumb = { label: string; href?: string }
export type NavLayer = {
  key: string
  label: string
  assets: { id: string; name: string; href: string; open: number }[]
}
export type FrameProps = {
  product: { id: string; name: string; slug: string }
  products: { name: string; slug: string }[]
  crumbs: Crumb[]
  layers: NavLayer[]
  /** Which sidebar entry is open: a page of the Wiki, an asset, or one of its tiles. */
  at: { page?: string; assetId?: string; tile?: string }
  tiles: { key: string; name: string; href: string }[]
  counts: { documents: number; review: number }
  features: PaletteEntry[]
  /** Changes when the reader moves to another page, to play the transition. */
  viewKey: string
  children: ReactNode
}

/** A mark beside a link while its page loads. */
function Loading() {
  const { pending } = useLinkStatus()
  return pending ? <i className="wiki-loading" aria-hidden /> : null
}

function NavLink({
  href,
  current,
  Icon,
  label,
  count,
}: {
  href: string
  current: boolean
  Icon?: LucideIcon
  label: string
  count?: number
}) {
  return (
    <Link
      href={href}
      prefetch={false}
      className="wiki-nav-link"
      aria-current={current ? 'page' : undefined}
    >
      {Icon && <Icon size={14} strokeWidth={1.75} aria-hidden />}
      <span>{label}</span>
      <Loading />
      {!!count && <em>{count}</em>}
    </Link>
  )
}

function Sidebar({ product, layers, at, tiles, counts }: FrameProps) {
  const page = (view?: string) => wikiHref(product.slug, { view })
  const pages: [string, string, LucideIcon, number?][] = [
    ['map', 'Map', MapIcon],
    ['about', 'About', Info],
    ['documents', 'All content', LibraryBig, counts.documents],
    ['changes', 'Recent changes', History],
    ['review', 'Awaiting review', MessageSquareText, counts.review],
  ]
  return (
    <nav aria-label="Wiki">
      {pages.map(([view, label, Icon, count]) => (
        <NavLink
          key={view}
          href={page(view === 'map' ? undefined : view)}
          current={at.page === view}
          Icon={Icon}
          label={label}
          count={count}
        />
      ))}
      {layers.map((l) => (
        <section key={l.key} className="wiki-nav-layer">
          <h2>{l.label}</h2>
          {l.assets.map((a) => (
            <div key={a.id}>
              <NavLink
                href={a.href}
                current={at.assetId === a.id && !at.tile}
                label={a.name}
                count={a.open}
              />
              <AnimatePresence initial={false}>
                {at.assetId === a.id && tiles.length > 0 && (
                  <motion.div
                    className="wiki-nav-tiles"
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.2 }}
                  >
                    {tiles.map((t) => (
                      <NavLink
                        key={t.key}
                        href={t.href}
                        current={at.tile === t.key}
                        label={t.name}
                      />
                    ))}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          ))}
        </section>
      ))}
    </nav>
  )
}

export function WikiFrame(props: FrameProps) {
  const { product, products, crumbs, layers, features, viewKey, children } =
    props
  const [searching, setSearching] = useState(false)
  const [menu, setMenu] = useState(false)
  const side = useRef<HTMLElement>(null)
  const isMap = props.at.page === 'map'

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        setSearching((o) => !o)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
  // A long sidebar keeps the open page in view.
  useEffect(() => {
    side.current
      ?.querySelector('[aria-current]')
      ?.scrollIntoView({ block: 'nearest' })
  }, [viewKey])
  // Following a link in the drawer closes it.
  useEffect(() => setMenu(false), [viewKey])

  return (
    <MotionConfig reducedMotion="user">
      <header className="wiki-topbar">
        <button
          className="wiki-icon-button wiki-menu"
          aria-label="Browse the wiki"
          onClick={() => setMenu(true)}
        >
          <Menu size={16} />
        </button>
        <nav className="wiki-crumbs" aria-label="Breadcrumb">
          <Link
            href={wikiHref(product.slug)}
            aria-current={crumbs.length ? undefined : 'page'}
          >
            <MapIcon size={14} aria-hidden />
            <span>{product.name}</span>
          </Link>
          {products.length > 1 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className="wiki-icon-button"
                aria-label="Choose another product"
              >
                <ChevronsUpDown size={13} />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {products.map((p) => (
                  <DropdownMenuItem key={p.slug} asChild>
                    <Link href={wikiHref(p.slug)} prefetch={false}>
                      {p.name}
                    </Link>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {crumbs.map((c, i) => (
            <span key={i} className="wiki-crumb">
              <ChevronRight size={13} aria-hidden />
              {c.href ? (
                <Link href={c.href} prefetch={false}>
                  <span>{c.label}</span>
                </Link>
              ) : (
                <span aria-current="page">{c.label}</span>
              )}
            </span>
          ))}
        </nav>
        <button className="wiki-find" onClick={() => setSearching(true)}>
          <Search size={14} aria-hidden />
          <span>Find anything</span>
          <kbd>⌘K</kbd>
        </button>
        <ThemeToggle />
        <Link className="wiki-back" href={`/products/${product.slug}`}>
          CodePlans
          <ArrowUpRight size={13} aria-hidden />
        </Link>
      </header>
      <div className="wiki-body">
        <aside className="wiki-side" ref={side}>
          <Sidebar {...props} />
        </aside>
        <main id="wiki-content" className={isMap ? 'wiki-main-map' : 'wiki-main'}>
          <AnimatePresence initial={false} mode="popLayout">
            <motion.div
              key={viewKey}
              initial={{ opacity: 0, scale: isMap ? 1.02 : 0.99 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.2, ease: [0.2, 0.7, 0.2, 1] }}
            >
              {children}
            </motion.div>
          </AnimatePresence>
        </main>
      </div>
      <Sheet open={menu} onOpenChange={setMenu}>
        <SheetContent side="left" className="wiki-drawer">
          <SheetTitle className="sr-only">Browse {product.name}</SheetTitle>
          <SheetDescription className="sr-only">
            Pages and assets in this wiki.
          </SheetDescription>
          <Sidebar {...props} />
        </SheetContent>
      </Sheet>
      <WikiPalette
        open={searching}
        onOpenChange={setSearching}
        product={product}
        assets={layers.flatMap((l) =>
          l.assets.map((a) => ({
            key: `asset:${a.id}`,
            name: a.name,
            hint: l.label,
            href: a.href,
          })),
        )}
        features={features}
      />
    </MotionConfig>
  )
}
