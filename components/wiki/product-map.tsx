'use client'
// Level one of the Wiki: every asset, in layers. React Flow gives panning,
// zooming and the lines; the layout is worked out here from the width, so
// nothing is dragged or stored.
import '@xyflow/react/dist/base.css'
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type MouseEvent,
} from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  BaseEdge,
  getBezierPath,
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from '@xyflow/react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import {
  plural,
  WORK_KINDS,
  type MapAsset,
  type MapLayer,
} from '@/lib/wiki/atlas'
import { AssetIcon, MixBar } from './icons'

type Lens = 'work' | 'debt' | 'plans'
type Relation = 'uses' | 'usedby'
type Box = { x: number; y: number; w: number; h: number }
type TileNode = Node<{ asset: MapAsset; roomy: boolean }, 'tile'>
type LaneNode = Node<{ label: string; hint: string; roomy: boolean }, 'lane'>
type WireEdge = Edge<{ relation: Relation | 'rest'; route?: string }, 'wire'>

const LENSES: [Lens, string][] = [
  ['work', 'Open work'],
  ['debt', 'Tech debt'],
  ['plans', 'Plans in flight'],
]
const valueIn = (a: MapAsset, lens: Lens) =>
  lens === 'debt' ? a.mix.debt : lens === 'plans' ? a.plans : a.open

const MapContext = createContext<{
  hover: string | null
  setHover: (id: string | null) => void
  relations: Map<string, Relation>
  lens: Lens
  max: Record<Lens, number>
  open: (event: MouseEvent, asset: MapAsset) => void
  reveal: (event: FocusEvent, asset: MapAsset) => void
} | null>(null)

const SIDES = {
  t: Position.Top,
  b: Position.Bottom,
  l: Position.Left,
  r: Position.Right,
}

function Tile({ data: { asset: a, roomy } }: NodeProps<TileNode>) {
  const map = useContext(MapContext)!
  const { hover, relations, lens, max } = map
  const value = valueIn(a, lens)
  const state = !hover
    ? ''
    : hover === a.id
      ? 'is-hot'
      : relations.has(a.id)
        ? `is-${relations.get(a.id)}`
        : 'is-dim'
  const quiet = !a.open && !a.plans && a.uses.length + a.usedBy.length < 3
  return (
    <>
      {Object.entries(SIDES).flatMap(([side, position]) =>
        (['source', 'target'] as const).map((type) => (
          <Handle
            key={side + type}
            id={side}
            type={type}
            position={position}
            isConnectable={false}
          />
        )),
      )}
      <Link
        href={a.href}
        prefetch={false}
        draggable={false}
        className={`wiki-tile ${roomy ? 'wiki-tile-roomy' : ''} ${a.major ? 'wiki-tile-major' : ''} ${quiet ? 'wiki-tile-quiet' : ''} ${state}`}
        data-lens={lens}
        style={
          {
            '--heat': value && max[lens] ? Math.sqrt(value / max[lens]) : 0,
          } as CSSProperties
        }
        onClick={(e) => map.open(e, a)}
        onMouseEnter={() => map.setHover(a.id)}
        onMouseLeave={() => map.setHover(null)}
        onFocus={(e) => map.reveal(e, a)}
        onBlur={() => map.setHover(null)}
      >
        <span className="wiki-tile-name">
          <AssetIcon type={a.type} />
          <span>{a.name}</span>
        </span>
        {roomy && <span className="wiki-tile-summary">{a.summary}</span>}
        <span className="wiki-tile-meta">
          {lens === 'work' ? (
            a.open > 0 && (
              <>
                <MixBar mix={a.mix} max={max.work} />
                <b>
                  {a.open}
                  <span className="sr-only"> open</span>
                </b>
              </>
            )
          ) : value > 0 ? (
            <span className="wiki-tile-value">
              {plural(value, lens === 'debt' ? 'debt item' : 'active plan')}
            </span>
          ) : null}
        </span>
      </Link>
    </>
  )
}

function Lane({ data }: NodeProps<LaneNode>) {
  return (
    <div className={data.roomy ? 'wiki-lane wiki-lane-roomy' : 'wiki-lane'}>
      <b>{data.label}</b>
      <span>{data.hint}</span>
    </div>
  )
}

function Wire({
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
}: EdgeProps<WireEdge>) {
  const { relation, route } = data!
  const [direct] = getBezierPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    curvature: 0.35,
  })
  const out = relation !== 'usedby'
  return (
    <>
      <BaseEdge path={route ?? direct} className={`wiki-wire wiki-wire-${relation}`} />
      <circle
        r="3"
        cx={out ? targetX : sourceX}
        cy={out ? targetY : sourceY}
        className={`wiki-dot-${relation}`}
      />
    </>
  )
}

const nodeTypes = { tile: Tile, lane: Lane }
const edgeTypes = { wire: Wire }

const PAD = 28
// Many assets: compact tiles that wrap under each layer's name.
const TILE_W = 158
const TILE_H = 62
const GAP = 10
const LANE_H = 32
const LANE_GAP = 26
// Few enough to fit side by side: a diagram, with layer names down the left.
const ROOMY = { label: 176, min: 210, max: 320, h: 96, gap: 32, laneGap: 44 }

type Layout = {
  nodes: (TileNode | LaneNode)[]
  boxes: Map<string, Box>
  routes: Map<string, string>
  height: number
  roomy: boolean
}

export function layoutMap(layers: MapLayer[], width: number): Layout {
  const nodes: (TileNode | LaneNode)[] = []
  const boxes = new Map<string, Box>()
  const widest = Math.max(...layers.map((l) => l.assets.length))
  const room = width - ROOMY.label
  const share = (room - ROOMY.gap * (widest - 1)) / widest
  const roomy = share >= ROOMY.min
  const lane = (layer: MapLayer, y: number, w: number, h: number) =>
    nodes.push({
      id: `lane:${layer.key}`,
      type: 'lane',
      position: { x: 0, y },
      data: { label: layer.label, hint: layer.hint, roomy },
      width: w,
      height: h,
    })
  const place = (asset: MapAsset, box: Box) => {
    boxes.set(asset.id, box)
    nodes.push({
      id: asset.id,
      type: 'tile',
      position: { x: box.x, y: box.y },
      data: { asset, roomy },
      width: box.w,
      height: box.h,
    })
  }
  let y = 0
  if (roomy) {
    const w = Math.min(ROOMY.max, share)
    for (const layer of layers) {
      lane(layer, y, ROOMY.label - 20, ROOMY.h)
      const used = layer.assets.length * (w + ROOMY.gap) - ROOMY.gap
      const left = ROOMY.label + (room - used) / 2
      layer.assets.forEach((asset, i) =>
        place(asset, { x: left + i * (w + ROOMY.gap), y, w, h: ROOMY.h }),
      )
      y += ROOMY.h + ROOMY.laneGap
    }
    return { nodes, boxes, routes: routeMap(layers, boxes), height: y, roomy }
  }
  const cols = Math.max(2, Math.floor((width + GAP) / (TILE_W + GAP)))
  const tile = (width - GAP * (cols - 1)) / cols
  for (const layer of layers) {
    lane(layer, y, width, 24)
    let col = 0
    let top = y + LANE_H
    for (const asset of layer.assets) {
      const span = asset.major ? 2 : 1
      if (col + span > cols) {
        col = 0
        top += TILE_H + GAP
      }
      place(asset, {
        x: col * (tile + GAP),
        y: top,
        w: tile * span + GAP * (span - 1),
        h: TILE_H,
      })
      col += span
    }
    y = top + TILE_H + LANE_GAP
  }
  return { nodes, boxes, routes: new Map(), height: y, roomy }
}

const TRACK = 7

/**
 * Paths for the lines of a roomy map that would otherwise pass behind a tile
 * they have nothing to do with. They go through the gaps between tiles
 * instead, each on its own track. Keyed "source:target"; other lines are drawn
 * straight from tile to tile.
 */
export function routeMap(layers: MapLayer[], boxes: Map<string, Box>) {
  const rows = layers.map((l) => l.assets.map((a) => boxes.get(a.id)!))
  const rowOf = new Map(
    layers.flatMap((l, row) => l.assets.map((a) => [a.id, row] as const)),
  )
  const routes = new Map<string, string>()
  const taken = new Map<string, number>()
  // 0, 1, -1, 2, -2… tracks from the middle, kept inside the gap.
  const track = (gap: string) => {
    const n = taken.get(gap) ?? 0
    taken.set(gap, n + 1)
    const step = n % 2 ? (n + 1) / 2 : -n / 2
    return Math.max(-2, Math.min(2, step)) * TRACK
  }
  for (const asset of layers.flatMap((l) => l.assets))
    for (const id of asset.uses) {
      const from = rowOf.get(asset.id)!
      const to = rowOf.get(id)!
      const key = `${asset.id}:${id}`
      const s = boxes.get(asset.id)!
      const t = boxes.get(id)!
      if (from === to) {
        const between = rows[from].some(
          (b) => b.x > Math.min(s.x, t.x) && b.x < Math.max(s.x, t.x),
        )
        if (!between) continue
        const y = s.y + s.h
        const dip = y + 18 + track(`under:${from}`) / 2
        const a = s.x + s.w / 2
        const b = t.x + t.w / 2
        routes.set(key, `M${a},${y} C${a},${dip} ${b},${dip} ${b},${y}`)
        continue
      }
      if (Math.abs(from - to) === 1) continue
      const [top, bottom] = from < to ? [s, t] : [t, s]
      const x1 = top.x + top.w / 2
      const x2 = bottom.x + bottom.w / 2
      const y1 = top.y + top.h
      let x = x1
      let y = y1
      let path = `M${x},${y}`
      const curve = (nx: number, ny: number) => {
        const mid = (y + ny) / 2
        path += ` C${x},${mid} ${nx},${mid} ${nx},${ny}`
        x = nx
        y = ny
      }
      for (let r = Math.min(from, to) + 1; r < Math.max(from, to); r++) {
        const row = rows[r]
        const { y: rowTop, h } = row[0]
        const ideal = x1 + ((x2 - x1) * (rowTop - y1)) / (bottom.y - y1)
        const gaps = [
          row[0].x - ROOMY.gap / 2,
          ...row.map((b) => b.x + b.w + ROOMY.gap / 2),
        ]
        const gap = gaps.reduce((a, b) =>
          Math.abs(b - ideal) < Math.abs(a - ideal) ? b : a,
        )
        curve(gap + track(`${r}:${gap}`), rowTop)
        y = rowTop + h
        path += ` L${x},${y}`
      }
      curve(x2, bottom.y)
      routes.set(key, path)
    }
  return routes
}

/** The line between two tiles, leaving each from the side that faces the other. */
function wire(
  layout: Layout,
  source: string,
  target: string,
  relation: Relation | 'rest',
): WireEdge {
  const s = layout.boxes.get(source)!
  const t = layout.boxes.get(target)!
  const route = layout.routes.get(`${source}:${target}`)
  const [from, to] =
    s.y !== t.y
      ? t.y > s.y
        ? 'bt'
        : 'tb'
      : route
        ? 'bb'
        : t.x > s.x
          ? 'rl'
          : 'lr'
  return {
    id: `${relation}:${source}:${target}`,
    source,
    target,
    sourceHandle: from,
    targetHandle: to,
    type: 'wire',
    data: { relation, route },
  }
}

type MapProps = { name: string; intro: string; about: string; layers: MapLayer[] }

function Map_({ name, intro, about, layers }: MapProps) {
  const router = useRouter()
  const flow = useReactFlow()
  const still = useReducedMotion()
  const canvas = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [hover, setHover] = useState<string | null>(null)
  const [lens, setLens] = useState<Lens>('work')

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      setSize({
        width: Math.round(entry.contentRect.width),
        height: Math.round(entry.contentRect.height),
      }),
    )
    observer.observe(canvas.current!)
    return () => observer.disconnect()
  }, [])

  const assets = useMemo(
    () =>
      new Map(layers.flatMap((l) => l.assets.map((a) => [a.id, a] as const))),
    [layers],
  )
  const max = useMemo(() => {
    const most = (l: Lens) =>
      Math.max(0, ...[...assets.values()].map((a) => valueIn(a, l)))
    return { work: most('work'), debt: most('debt'), plans: most('plans') }
  }, [assets])
  const layout = useMemo(
    () => (size.width ? layoutMap(layers, size.width - PAD * 2) : null),
    [layers, size.width],
  )

  const pointed = hover ? assets.get(hover) : undefined
  const { relations, edges } = useMemo(() => {
    const relations = new Map<string, Relation>()
    const edges: WireEdge[] = []
    if (!layout) return { relations, edges }
    if (!pointed) {
      // A diagram shows its connections at rest; the compact map would be a tangle.
      if (layout.roomy)
        for (const a of assets.values())
          for (const id of a.uses) edges.push(wire(layout, a.id, id, 'rest'))
      return { relations, edges }
    }
    for (const id of pointed.uses) {
      relations.set(id, 'uses')
      edges.push(wire(layout, pointed.id, id, 'uses'))
    }
    for (const id of pointed.usedBy) {
      relations.set(id, 'usedby')
      edges.push(wire(layout, id, pointed.id, 'usedby'))
    }
    return { relations, edges }
  }, [pointed, layout, assets])

  const open = useCallback(
    (event: MouseEvent, asset: MapAsset) => {
      // Leave new tabs, new windows and downloads to the browser.
      if (
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        still ||
        !layout
      )
        return
      event.preventDefault()
      const box = layout.boxes.get(asset.id)!
      flow.setCenter(box.x + box.w / 2, box.y + box.h / 2, {
        zoom: 2.2,
        duration: 360,
      })
      // The zoom covers the time the page takes to load.
      router.push(asset.href)
    },
    [flow, layout, router, still],
  )

  // Tabbing to a tile below the fold brings it into view.
  const reveal = useCallback(
    (event: FocusEvent, asset: MapAsset) => {
      setHover(asset.id)
      if (!layout || !event.currentTarget.matches(':focus-visible')) return
      canvas.current?.querySelector('.react-flow')?.scrollTo(0, 0)
      const box = layout.boxes.get(asset.id)!
      const view = flow.getViewport()
      const top = box.y * view.zoom + view.y
      if (top < 0 || top + box.h * view.zoom > size.height)
        flow.setViewport({
          ...view,
          y: size.height / 2 - (box.y + box.h / 2) * view.zoom,
        })
    },
    [flow, layout, size.height],
  )

  const context = useMemo(
    () => ({ hover, setHover, relations, lens, max, open, reveal }),
    [hover, relations, lens, max, open, reveal],
  )

  return (
    <div className="wiki-map">
      <header className="wiki-map-head">
        <div>
          <h1>{name}</h1>
          {intro && (
            <p className="wiki-map-intro">
              {intro} <Link href={about}>About this product</Link>
            </p>
          )}
          <p>
            {plural(assets.size, 'asset')} in {plural(layers.length, 'layer')}.
            <span className="wiki-hover-hint">
              {' '}
              Point at one to see what it relies on; click to go inside.
            </span>
          </p>
        </div>
        <div className="wiki-map-tools">
          <div
            className="wiki-lens"
            role="radiogroup"
            aria-label="Colour the map by"
          >
            {LENSES.map(([key, label]) => (
              <button
                key={key}
                role="radio"
                aria-checked={lens === key}
                onClick={() => setLens(key)}
              >
                {lens === key && (
                  <motion.span
                    layoutId="wiki-lens"
                    className="wiki-lens-on"
                    transition={{ type: 'spring', duration: 0.35, bounce: 0.12 }}
                  />
                )}
                <span>{label}</span>
              </button>
            ))}
          </div>
          <div className="wiki-legend" data-off={lens !== 'work' || undefined}>
            {WORK_KINDS.map(([key, label]) => (
              <span key={key}>
                <i className={`wiki-fill-${key}`} />
                {label}
              </span>
            ))}
          </div>
        </div>
      </header>
      <div className="wiki-canvas" ref={canvas}>
        {layout && (
          <MapContext.Provider value={context}>
            <ReactFlow
              key={size.width}
              nodes={layout.nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              defaultViewport={{ x: PAD, y: 20, zoom: 1 }}
              minZoom={0.35}
              maxZoom={2.4}
              panOnScroll
              zoomOnScroll={false}
              nodesDraggable={false}
              nodesConnectable={false}
              nodesFocusable={false}
              edgesFocusable={false}
              elementsSelectable={false}
              translateExtent={[
                [-PAD, -20],
                [size.width - PAD, Math.max(layout.height + 70, size.height - 20)],
              ]}
              aria-label={`Map of ${name}`}
            />
          </MapContext.Provider>
        )}
        <AnimatePresence>
          {pointed && (
            <motion.div
              className="wiki-peek"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.14 }}
            >
              <b>{pointed.name}</b>
              <p>{pointed.summary || 'No description yet.'}</p>
              <div>
                <span className="wiki-usedby">
                  used by {pointed.usedBy.length}
                </span>
                <span className="wiki-uses">
                  relies on {pointed.uses.length}
                </span>
                <span>{plural(pointed.open, 'open item')}</span>
                {pointed.health !== 'healthy' && (
                  <span className={`wiki-health wiki-health-${pointed.health}`}>
                    {pointed.health}
                  </span>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  )
}

export function ProductMap(props: MapProps) {
  return (
    <ReactFlowProvider>
      <Map_ {...props} />
    </ReactFlowProvider>
  )
}
