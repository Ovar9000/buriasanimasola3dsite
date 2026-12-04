import type { ThreeEvent } from '@react-three/fiber'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { useExplorerStore } from '../store/useExplorerStore'
import { Group, Matrix4, Mesh, Vector3, type MeshStandardMaterial, type Object3D } from 'three'
import { ISLAND } from '../config/scene'
import { AssetBoundary } from './AssetBoundary'
import { IslandSplat } from './IslandSplat'
import { eastShorePoint, getIslandDressing, getProceduralIsland, setIslandOutline, terrainHeight } from './proceduralIsland'
import { applyBeachDetail, applyRockDetail } from './rockDetail'
import { buildSignGeometry } from './signLetters'

interface IslandProps {
  /** Called with the island root once it is in the scene (used for hotspot surface snapping). */
  onReady: (root: Object3D) => void
}

/**
 * The island: renders the photorealistic 3D Gaussian Splat (`animasola-island.spz`),
 * falling back to a procedural stand-in if the splat fails to load, `ISLAND.useSplat` is off,
 * or the URL has `?model=procedural`.
 */
export function Island({ onReady }: IslandProps) {
  const param = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('model') : null
  if (param === 'procedural' || ISLAND.useProcedural || !ISLAND.useSplat) {
    return <ProceduralIsland onReady={onReady} />
  }

  return (
    <AssetBoundary name="models/animasola-island.spz" fallback={<ProceduralIsland onReady={onReady} />}>
      <IslandSplat onReady={onReady} onPointerDown={logPoint} />
    </AssetBoundary>
  )
}

/** Dev helper: Alt/Option-click the island to log a world position for hotspot authoring. */
const logPoint = (e: ThreeEvent<PointerEvent>) => {
  if (!import.meta.env.DEV || !e.altKey) return
  e.stopPropagation()
  const p = e.point
  console.info(`[hotspot] anchor: [${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}]`)
}

/** The ANIMASOLA letters, facing east (+X) and reading left to right from the sea (procedural fallback). */
function IslandSign({ position }: { position: Vector3 }) {
  const geometry = useMemo(() => buildSignGeometry(), [])
  useEffect(() => () => geometry.dispose(), [geometry])
  return (
    <group position={position} rotation-y={-0.09}>
      {/* Deep concrete beach foundation plinth embedded flush into the sloping sand */}
      <mesh position={[0, -0.16, 0]} rotation-y={Math.PI / 2} receiveShadow castShadow userData={{ noSnap: true }}>
        <boxGeometry args={[7.4, 0.52, 0.62]} />
        <meshStandardMaterial color="#bfb4a4" roughness={0.9} metalness={0} />
      </mesh>
      <mesh
        name="animasola-sign"
        geometry={geometry}
        position={[0, 0.1, 0]}
        rotation-y={Math.PI / 2}
        castShadow
        receiveShadow
        userData={{ noSnap: true }}
      >
        <meshStandardMaterial color="#f6f4ef" roughness={0.56} metalness={0} envMapIntensity={0.85} />
      </mesh>
    </group>
  )
}

/** Where the sign stands: north–south position on the east front. */
const SIGN_Z = 0.5

/** On the procedural beach, a couple of metres up from the water. */
function dressingSignSpot() {
  const [x, z] = eastShorePoint(SIGN_Z, 1.55)
  return new Vector3(x, terrainHeight(x, z) - 0.05, z)
}

/** Beach, slab tail and sign beach in world units (shared with the procedural island). */
function IslandDressing() {
  const geo = useMemo(() => getIslandDressing(), [])
  return (
    <>
      <mesh geometry={geo.terrain} receiveShadow>
        <meshStandardMaterial ref={beachDetailed} vertexColors roughness={0.9} metalness={0} envMapIntensity={0.65} />
      </mesh>
      <mesh geometry={geo.slabs} castShadow receiveShadow>
        <meshStandardMaterial ref={slabDetailed} vertexColors roughness={0.82} metalness={0} envMapIntensity={0.85} />
      </mesh>
      <mesh geometry={geo.props} castShadow receiveShadow userData={{ noSnap: true }}>
        <meshStandardMaterial vertexColors roughness={0.84} metalness={0} envMapIntensity={0.55} />
      </mesh>
    </>
  )
}

/**
 * Waterline outline of a model in world space: the furthest vertex within a
 * metre of sea level, per angular bin, gap-filled and multi-pass smoothed.
 */
export function measureWaterline(scene: Object3D, fit: Matrix4, bins = 180) {
  const radius = new Float32Array(bins)
  const v = new Vector3()
  const m = new Matrix4()
  scene.traverse((o) => {
    const mesh = o as Mesh
    if (!mesh.isMesh) return
    m.multiplyMatrices(fit, mesh.matrixWorld)
    const pos = mesh.geometry.attributes.position
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(m)
      if (v.y > 1.1) continue
      const b = Math.floor(((Math.atan2(v.z, v.x) + Math.PI) / (Math.PI * 2)) * bins) % bins
      radius[b] = Math.max(radius[b], Math.hypot(v.x, v.z))
    }
  })
  // fill empty bins from their nearest filled neighbours
  let cur = radius.slice()
  for (let b = 0; b < bins; b++) {
    if (cur[b] > 0) continue
    for (let d = 1; d < bins / 2; d++) {
      const r = Math.max(radius[(b + d) % bins], radius[(b - d + bins) % bins])
      if (r > 0) {
        cur[b] = r
        break
      }
    }
  }
  // 3-pass circular smoothing so the beach wraps organically without sharp radial creases
  for (let pass = 0; pass < 3; pass++) {
    const next = new Float32Array(bins)
    for (let b = 0; b < bins; b++) {
      let sum = 0
      for (let d = -4; d <= 4; d++) sum += cur[(b + d + bins) % bins]
      next[b] = sum / 9
    }
    cur = next
  }
  return cur
}

function ProceduralIsland({ onReady }: IslandProps) {
  const geo = useMemo(() => {
    setIslandOutline(null)
    return getProceduralIsland()
  }, [])
  const root = useRef<Group>(null)

  const bumpOutline = useExplorerStore((st) => st.bumpOutline)
  useLayoutEffect(() => {
    bumpOutline()
    if (root.current) onReady(root.current)
  }, [onReady, bumpOutline])

  const sign = useMemo(() => dressingSignSpot(), [])

  return (
    <group ref={root} onPointerDown={logPoint}>
      <mesh geometry={geo.mesa} castShadow receiveShadow>
        <meshStandardMaterial ref={detailed} vertexColors roughness={0.92} metalness={0} envMapIntensity={0.8} />
      </mesh>
      <mesh geometry={geo.rubble} castShadow receiveShadow>
        <meshStandardMaterial ref={slabDetailed} vertexColors roughness={0.85} metalness={0} envMapIntensity={0.8} />
      </mesh>
      <IslandDressing />
      <IslandSign position={sign} />
    </group>
  )
}

/** Ref callback adding the triplanar rock detail to the procedural mesa. */
const detailed = (m: MeshStandardMaterial | null) => {
  if (m) applyRockDetail(m, { grassLine: ISLAND.grassLine })
}

/** Ref callback adding rock strata, micro-cracks & tidal wet sheen to shore slabs. */
const slabDetailed = (m: MeshStandardMaterial | null) => {
  if (m) applyRockDetail(m, { grassLine: 99, layer: 0.14, strength: 0.82 })
}

/** Ref callback adding coral sand grain & wet shoreline sheen to the beach terrain. */
const beachDetailed = (m: MeshStandardMaterial | null) => {
  if (m) applyBeachDetail(m)
}
