import { useGLTF } from '@react-three/drei'
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber'
import { dyno, SparkRenderer, SplatFileType, SplatMesh } from '@sparkjsdev/spark'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Color, Group, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, Vector3, type BufferGeometry, type Object3D } from 'three'
import { ASSETS } from '../config/assets'
import { useExplorerStore } from '../store/useExplorerStore'
import { atmosphere, sampleAtmosphere } from './atmosphere.ts'
import { measureWaterline } from './Island'
import { setIslandFootprint, setIslandOutline, type IslandFootprint } from './proceduralIsland'
import { registerReflectionSwap } from './reflectionSwap'

interface IslandSplatProps {
  onReady: (root: Object3D) => void
  onPointerDown: (e: ThreeEvent<PointerEvent>) => void
}

/** Ref callback: the vertex-coloured proxy is shown only in the ocean's reflection pass. */
const showInReflectionRef = (m: Mesh | null) => (m ? registerReflectionSwap(m, 'show') : undefined)

// ---------------------------------------------------------------------------
// Suspense resource for fetching the compressed .spz Gaussian Splat payload
// so React's <Suspense> & <LoadingScreen> wait until the island is loaded,
// and <AssetBoundary> catches any network/decode errors cleanly.
// ---------------------------------------------------------------------------
type SplatEntry =
  | { status: 'pending'; promise: Promise<void> }
  | { status: 'resolved'; bytes: Uint8Array }
  | { status: 'rejected'; error: unknown }

const splatCache = new Map<string, SplatEntry>()

function useSplatBytes(url: string): Uint8Array {
  let entry = splatCache.get(url)
  if (!entry) {
    const promise = fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`)
        return res.arrayBuffer()
      })
      .then((buf) => {
        splatCache.set(url, { status: 'resolved', bytes: new Uint8Array(buf) })
      })
      .catch((error) => {
        splatCache.set(url, { status: 'rejected', error })
      })
    entry = { status: 'pending', promise }
    splatCache.set(url, entry)
  }
  if (entry.status === 'pending') throw entry.promise
  if (entry.status === 'rejected') throw entry.error
  return entry.bytes
}

const IDENTITY = new Matrix4()
const tmpFogSrgb = new Color()
const tmpFogVec = new Vector3()

/** Rough centre of the splat island, used to decide when distance haze has changed enough to matter. */
const ISLAND_CENTER = new Vector3(0, 3, 6)
/** Rough horizontal half-extent of the island (slab tail included), for the near/far haze spread. */
const ISLAND_RADIUS = 24

/** FogExp2 factor at a distance, matching the splat modifier's haze. */
const fogAt = (dist: number, density: number) => {
  const x = Math.max(0, dist) * density
  return 1 - Math.exp(-x * x)
}

/**
 * Per-tier splat rendering budget. All of these are live properties on the
 * SparkRenderer / SplatMesh, so changing tier never reloads or re-decodes the splat.
 *  - lodSplatCount:  most splats drawn per frame (LoD picks the most useful ones for the view).
 *  - lodRenderScale: smallest splat size in pixels LoD bothers with (higher = skip more sub-pixel detail).
 *  - maxPixelRadius: clamp on huge close-up splats, the biggest fill-rate cost.
 *  - maxSh:          spherical-harmonic degree. SH1 makes colour view-dependent, which forces Spark
 *                    to regenerate every splat on every camera move; SH0 lets it skip that.
 */
const SPLAT_TIERS = {
  low: { lodSplatCount: 350_000, lodRenderScale: 2.5, maxStdDev: Math.sqrt(5), maxPixelRadius: 192, maxSh: 0 },
  medium: { lodSplatCount: 700_000, lodRenderScale: 1.6, maxStdDev: Math.sqrt(6.5), maxPixelRadius: 320, maxSh: 0 },
  high: { lodSplatCount: 1_300_000, lodRenderScale: 1.15, maxStdDev: Math.sqrt(8), maxPixelRadius: 512, maxSh: 1 },
} as const

/**
 * Build an exact 2D Chamfer distance field (world units) from all above-water
 * vertices of the aligned surface proxy so Ocean.tsx wraps turquoise reef
 * shallows and surf foam tightly around concave bays, curved sandbars, and
 * detached rock slabs without filling open water with a convex hull.
 */
function buildFootprintField(scene: Object3D): IslandFootprint {
  const size = 130
  const minX = -2 - size / 2
  const minZ = 8 - size / 2
  const nx = 256
  const nz = 256
  const step = size / nx
  const INF = 1e6
  const dist = new Float32Array(nx * nz).fill(INF)
  const v = new Vector3()

  scene.traverse((o) => {
    const m = o as Mesh
    if (!m.isMesh || !m.geometry) return
    const pos = m.geometry.attributes.position
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld)
      if (v.y < 0.2) continue
      const gx = Math.floor((v.x - minX) / step)
      const gz = Math.floor((v.z - minZ) / step)
      if (gx >= 0 && gx < nx && gz >= 0 && gz < nz) {
        dist[gz * nx + gx] = 0
      }
    }
  })

  // 2-pass Chamfer (1, sqrt(2)) Euclidean distance transform (< 2 ms)
  const d1 = step
  const d2 = step * Math.SQRT2
  for (let z = 0; z < nz; z++) {
    for (let x = 0; x < nx; x++) {
      const idx = z * nx + x
      let d = dist[idx]
      if (x > 0) d = Math.min(d, dist[idx - 1] + d1)
      if (z > 0) d = Math.min(d, dist[idx - nx] + d1)
      if (x > 0 && z > 0) d = Math.min(d, dist[idx - nx - 1] + d2)
      if (x + 1 < nx && z > 0) d = Math.min(d, dist[idx - nx + 1] + d2)
      dist[idx] = d
    }
  }
  for (let z = nz - 1; z >= 0; z--) {
    for (let x = nx - 1; x >= 0; x--) {
      const idx = z * nx + x
      let d = dist[idx]
      if (x + 1 < nx) d = Math.min(d, dist[idx + 1] + d1)
      if (z + 1 < nz) d = Math.min(d, dist[idx + nx] + d1)
      if (x + 1 < nx && z + 1 < nz) d = Math.min(d, dist[idx + nx + 1] + d2)
      if (x > 0 && z + 1 < nz) d = Math.min(d, dist[idx + nx - 1] + d2)
      dist[idx] = d
    }
  }
  return { minX, minZ, step, nx, nz, dist }
}

/**
 * Photorealistic 3D Gaussian Splat reconstruction of Animasola Island, built
 * from real multi-flight aerial drone footage and rendered via `@sparkjsdev/spark`.
 *
 * A lightweight aligned surface proxy (`animasola-proxy.glb`) accompanies the
 * splat to drive:
 *  - exact 2D shoreline distance field for the ocean reef & surf foam;
 *  - raycast surface snapping for 3D hotspot anchors;
 *  - crisp, fast planar reflections in `Ocean.tsx` without double-sorting splats.
 */
export function IslandSplat({ onReady, onPointerDown }: IslandSplatProps) {
  const gl = useThree((s) => s.gl)
  const quality = useExplorerStore((s) => s.quality)
  const bumpOutline = useExplorerStore((s) => s.bumpOutline)

  // Pick the file once, from the tier the device started on. Runtime tier changes (adaptive
  // quality or the Quality button) only retune the LoD budget below: they never re-fetch,
  // re-decode or suspend, so the island can't blink out mid-session.
  const [splatUrl] = useState(() =>
    useExplorerStore.getState().quality === 'low' ? ASSETS.model.splatLow : ASSETS.model.splat,
  )
  // A decode failure happens asynchronously in SplatMesh, outside render, so AssetBoundary can't
  // see it. Park the error in state and rethrow it here so the procedural fallback takes over.
  const [decodeError, setDecodeError] = useState<unknown>(null)
  if (decodeError) throw decodeError

  // Start the small proxy download now, in parallel with the splat, rather than after it.
  useGLTF.preload(ASSETS.model.proxy)
  const splatBytes = useSplatBytes(splatUrl)
  const { scene: proxyScene } = useGLTF(ASSETS.model.proxy)

  const root = useRef<Group>(null)
  const splatMeshRef = useRef<SplatMesh | null>(null)
  const sparkRef = useRef<SparkRenderer | null>(null)
  const lastState = useRef({ blend: -1, fog: -1, camX: 1e9, camY: 1e9, camZ: 1e9 })

  // Dynamic shader uniforms for Day <-> Sunset directional relighting and FogExp2 haze.
  const uniforms = useMemo(
    () => ({
      blend: dyno.dynoFloat(atmosphere.blend),
      sunDir: dyno.dynoVec3(sampleAtmosphere().sunDirection.clone()),
      camPos: dyno.dynoVec3(new Vector3(0, 20, 60)),
      fogColor: dyno.dynoVec3(new Vector3(0.6, 0.79, 0.92)),
      fogDensity: dyno.dynoFloat(sampleAtmosphere().fogDensity),
    }),
    [],
  )

  // Extract named proxy geometries (`surface` for raycast/waterline/reflection and `core` for the
  // smoothly eroded inner backing mesh) and build the exact 2D shoreline distance field for Ocean.tsx.
  const proxyMeshes = useMemo(() => {
    proxyScene.updateMatrixWorld(true)
    const surface: BufferGeometry[] = []
    const core: BufferGeometry[] = []
    const surfaceGroup = new Group()
    proxyScene.traverse((o) => {
      const m = o as Mesh
      if (!m.isMesh || !m.geometry) return
      const name = (m.name || m.parent?.name || '').toLowerCase()
      if (name.includes('core')) {
        core.push(m.geometry)
      } else {
        surface.push(m.geometry)
        const clone = new Mesh(m.geometry)
        clone.applyMatrix4(m.matrixWorld)
        surfaceGroup.add(clone)
      }
    })
    surfaceGroup.updateMatrixWorld(true)
    const outline = measureWaterline(surfaceGroup, IDENTITY)
    setIslandOutline(outline, false)
    setIslandFootprint(buildFootprintField(surfaceGroup))
    return { surface, core }
  }, [proxyScene])

  // Two ultra-lightweight materials sharing the aligned surface proxy geometry:
  //  - invisible: exact surface for raycast hotspot snapping without polluting depth/color;
  //  - reflection: revealed only during Ocean.tsx's planar mirrorCamera reflection pass.
  const proxyMaterials = useMemo(() => {
    const invisible = new MeshBasicMaterial({ colorWrite: false, depthWrite: false })
    const reflection = new MeshLambertMaterial({ vertexColors: true })
    return { invisible, reflection }
  }, [])

  useEffect(
    () => () => {
      proxyMaterials.invisible.dispose()
      proxyMaterials.reflection.dispose()
    },
    [proxyMaterials],
  )

  // Create and dispose SparkRenderer + SplatMesh strictly inside useEffect so
  // React 19 StrictMode mount -> unmount -> remount never leaves a disposed renderer.
  useEffect(() => {
    const container = root.current
    if (!container) return

    let cancelled = false
    const tier = SPLAT_TIERS[useExplorerStore.getState().quality]

    const spark = new SparkRenderer({
      renderer: gl,
      maxStdDev: tier.maxStdDev,
      maxPixelRadius: tier.maxPixelRadius,
      // Skip splats that are effectively invisible (< ~0.8% opacity): drone scans carry many.
      minAlpha: 2 / 255,
      focalAdjustment: 1.0,
      sortRadial: true,
      // Level of detail: draw a budgeted subset chosen for the current view instead of all ~1M splats.
      enableLod: true,
      lodSplatCount: tier.lodSplatCount,
      lodRenderScale: tier.lodRenderScale,
    })
    spark.frustumCulled = false
    spark.renderOrder = 1
    const unregisterSpark = registerReflectionSwap(spark, 'hide')
    spark.userData.noSnap = true
    sparkRef.current = spark

    const mesh = new SplatMesh({
      fileBytes: splatBytes.slice(0),
      fileType: SplatFileType.SPZ,
      raycastable: false,
      // Build the LoD tree in a worker while decoding; until it's ready Spark draws the full set.
      lod: true,
    })
    mesh.maxSh = tier.maxSh
    mesh.userData.noSnap = true

    const { blend, sunDir, camPos, fogColor, fogDensity } = uniforms
    mesh.worldModifier = dyno.dynoBlock(
      { gsplat: dyno.Gsplat },
      { gsplat: dyno.Gsplat },
      ({ gsplat }) => {
        if (!gsplat) throw new Error('Missing gsplat input')
        const { center, rgb } = dyno.splitGsplat(gsplat).outputs

        // World normal from the splat ellipsoid's thinnest axis, flipped to face the camera.
        // Done in world space against camPos (rather than via Spark's worldToView transform)
        // so this modifier isn't view-dependent and Spark doesn't regenerate on every camera move.
        const rawNormal = dyno.gsplatNormal(gsplat)
        const normal = dyno.select(
          dyno.greaterThanEqual(dyno.dot(dyno.sub(center, camPos), rawNormal), dyno.dynoConst('float', 0)),
          dyno.neg(rawNormal),
          rawNormal,
        )

        // Day grade: crisp exposure balance so real drone colors look vivid without clipping sand
        const dayRgb = dyno.mul(rgb, dyno.dynoConst('vec3', [1.05, 1.04, 1.03]))

        // Sunset directional golden-hour relighting using outward normal · sunDirection
        const ndotl = dyno.clamp(
          dyno.add(dyno.mul(dyno.dot(normal, sunDir), dyno.dynoConst('float', 0.55)), dyno.dynoConst('float', 0.45)),
          dyno.dynoConst('float', 0.0),
          dyno.dynoConst('float', 1.0),
        )
        const upFactor = dyno.clamp(
          dyno.add(dyno.mul(dyno.split(normal).outputs.y, dyno.dynoConst('float', 0.5)), dyno.dynoConst('float', 0.5)),
          dyno.dynoConst('float', 0.0),
          dyno.dynoConst('float', 1.0),
        )
        const warmSun = dyno.dynoConst('vec3', [1.24, 0.85, 0.54])
        const coolShadow = dyno.dynoConst('vec3', [0.52, 0.49, 0.65])
        const skyFill = dyno.mul(dyno.dynoConst('vec3', [0.16, 0.11, 0.14]), upFactor)
        const sunsetLight = dyno.add(dyno.mix(coolShadow, warmSun, ndotl), skyFill)
        const sunsetRgb = dyno.mul(rgb, sunsetLight)

        const litRgb = dyno.mix(dayRgb, sunsetRgb, blend)

        // Exponential atmospheric haze matching Three.js FogExp2 (1 - exp(-(d * density)^2))
        const dist = dyno.length(dyno.sub(center, camPos))
        const dd = dyno.mul(dist, fogDensity)
        const fogFactor = dyno.clamp(
          dyno.sub(dyno.dynoConst('float', 1.0), dyno.exp(dyno.neg(dyno.mul(dd, dd)))),
          dyno.dynoConst('float', 0.0),
          dyno.dynoConst('float', 0.92),
        )
        const finalRgb = dyno.mix(litRgb, fogColor, fogFactor)

        return { gsplat: dyno.combineGsplat({ gsplat, rgb: finalRgb }) }
      },
    )
    mesh.updateGenerator()

    container.add(spark)
    container.add(mesh)
    splatMeshRef.current = mesh
    lastState.current.blend = -1

    mesh.initialized.then(
      () => {
        if (!cancelled) {
          mesh.updateVersion()
          console.info(
            `[assets] ${splatUrl} ready: LoD on, drawing up to ${spark.lodSplatCount?.toLocaleString()} splats per frame (SH${mesh.maxSh}).`,
          )
        }
      },
      (error: unknown) => {
        if (!cancelled) setDecodeError(error instanceof Error ? error : new Error(`Failed to decode ${splatUrl}: ${String(error)}`))
      },
    )

    return () => {
      cancelled = true
      splatMeshRef.current = null
      sparkRef.current = null
      container.remove(mesh)
      unregisterSpark()
      container.remove(spark)
      mesh.dispose()
      spark.dispose()
    }
  }, [gl, splatBytes, splatUrl, uniforms])

  // Retune the live renderer when the quality tier changes: no reload, no re-decode.
  useEffect(() => {
    const spark = sparkRef.current
    const mesh = splatMeshRef.current
    if (!spark || !mesh) return
    const t = SPLAT_TIERS[quality]
    spark.lodSplatCount = t.lodSplatCount
    spark.lodRenderScale = t.lodRenderScale
    spark.maxStdDev = t.maxStdDev
    spark.maxPixelRadius = t.maxPixelRadius
    if (mesh.maxSh !== t.maxSh) {
      mesh.maxSh = t.maxSh
      mesh.updateGenerator()
    }
  }, [quality])

  useFrame(({ camera }) => {
    const mesh = splatMeshRef.current
    if (!mesh) return

    const a = sampleAtmosphere()
    const blend = atmosphere.blend
    const prev = lastState.current

    // Always keep camPos current (a uniform write is free). Whenever Spark regenerates for its
    // own reasons (LoD refresh, SH1 colour) it picks this up without us forcing a rebuild.
    uniforms.camPos.value.copy(camera.position)

    // Only force a full regeneration of every splat when the result would visibly change:
    //  - day <-> sunset blend moved;
    //  - the distance haze over the island changed by more than ~0.2% (it's < 4% even at max zoom-out);
    //  - at sunset, the camera moved far enough for the camera-facing normals to flip noticeably;
    //  - the camera moved while the haze differs visibly (>1%) between the island's near and far
    //    sides: orbiting at a fixed distance keeps `fog` constant but swaps which side is near.
    // Previously this ran on any 0.15-unit camera move, i.e. every frame of every orbit and flight.
    const dc = camera.position.distanceTo(ISLAND_CENTER)
    const fog = fogAt(dc, a.fogDensity)
    const hazeSpread = fogAt(dc + ISLAND_RADIUS, a.fogDensity) - fogAt(dc - ISLAND_RADIUS, a.fogDensity)
    const moved =
      Math.abs(camera.position.x - prev.camX) +
        Math.abs(camera.position.y - prev.camY) +
        Math.abs(camera.position.z - prev.camZ) >
      1.5
    const viewDependent = blend > 0.001 || hazeSpread > 0.01
    if (blend === prev.blend && Math.abs(fog - prev.fog) < 0.002 && !(viewDependent && moved)) return

    prev.blend = blend
    prev.fog = fog
    prev.camX = camera.position.x
    prev.camY = camera.position.y
    prev.camZ = camera.position.z

    uniforms.blend.value = blend
    uniforms.sunDir.value.copy(a.sunDirection)
    tmpFogSrgb.copy(a.fog).convertLinearToSRGB()
    tmpFogVec.set(tmpFogSrgb.r, tmpFogSrgb.g, tmpFogSrgb.b)
    uniforms.fogColor.value.copy(tmpFogVec)
    uniforms.fogDensity.value = a.fogDensity

    mesh.updateVersion()
  })

  useLayoutEffect(() => {
    bumpOutline()
    if (root.current) {
      root.current.userData.isSplat = true
      onReady(root.current)
    }
  }, [onReady, bumpOutline, proxyMeshes])

  return (
    <group ref={root} onPointerDown={onPointerDown}>
      {proxyMeshes.surface.map((geo, i) => (
        <group key={`s-${i}`}>
          <mesh geometry={geo} material={proxyMaterials.invisible} />
          <mesh
            geometry={geo}
            material={proxyMaterials.reflection}
            visible={false}
            userData={{ noSnap: true }}
            ref={showInReflectionRef}
          />
        </group>
      ))}
    </group>
  )
}
