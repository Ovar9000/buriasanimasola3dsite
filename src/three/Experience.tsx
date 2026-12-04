import { PerformanceMonitor } from '@react-three/drei'
import { Canvas } from '@react-three/fiber'
import { Suspense, useCallback, useEffect, useState } from 'react'
import { ACESFilmicToneMapping, type Object3D } from 'three'
import type { QualityTier } from '../lib/types'
import { useExplorerStore } from '../store/useExplorerStore'
import { Atmosphere } from './Atmosphere.tsx'
import { CameraRig } from './CameraRig'
import { Effects } from './Effects'
import { Hotspots, useSnapAnchors } from './Hotspots'
import { Island } from './Island'
import { Ocean } from './Ocean'
import { Vegetation } from './Vegetation'

// Gaussian splats are fill-rate bound (every pixel blends many overlapping splats), so pixel
// count is the biggest lever: 1.5x DPR is visually near-identical to 2x on a hi-DPI screen at ~56% the pixels.
const DPR: Record<QualityTier, [number, number]> = {
  low: [0.75, 1],
  medium: [1, 1.25],
  high: [1, 1.5],
}

const TIERS: QualityTier[] = ['low', 'medium', 'high']

/** Dev only: `?quality=high` pins the tier and turns off adaptive quality (handy for screenshots). */
const PINNED = import.meta.env.DEV ? (new URLSearchParams(location.search).get('quality') as QualityTier | null) : null
if (PINNED && TIERS.includes(PINNED)) useExplorerStore.getState().setQuality(PINNED)

export function Experience() {
  const quality = useExplorerStore((s) => s.quality)
  const setQuality = useExplorerStore((s) => s.setQuality)
  const [island, setIsland] = useState<Object3D | null>(null)
  // MSAA on the default framebuffer only helps when the composer is off.
  const [antialias] = useState(() => useExplorerStore.getState().quality === 'low')
  // Never climb above what the device was first judged capable of.
  const [ceiling] = useState(() => TIERS.indexOf(useExplorerStore.getState().quality))

  useSnapAnchors(island)

  const step = useCallback(
    (dir: 1 | -1) => {
      // Don't auto-downgrade during camera movements or intro fly-in
      const st = useExplorerStore.getState()
      if (st.isFlying || !st.introDone) return

      const i = TIERS.indexOf(st.quality)
      setQuality(TIERS[Math.min(ceiling, Math.max(0, i + dir))])
    },
    [setQuality, ceiling],
  )

  return (
    <Canvas
      className="!fixed inset-0"
      shadows="percentage"
      dpr={DPR[quality]}
      camera={{ fov: 42, near: 0.5, far: 9000, position: [-210, 95, 260] }}
      gl={{ antialias, powerPreference: 'high-performance', toneMapping: ACESFilmicToneMapping }}
      aria-label="Interactive 3D model of Animasola Island"
    >
      {!PINNED && (
        <PerformanceMonitor
          flipflops={3}
          onDecline={() => step(-1)}
          onIncline={() => step(1)}
          onFallback={() => setQuality('low')}
        />
      )}
      <Atmosphere />
      <Ocean />
      <Suspense fallback={null}>
        <Island onReady={setIsland} />
        {!island?.userData.isSplat && <Vegetation island={island} />}
        <SceneReady />
      </Suspense>
      <Hotspots />
      <CameraRig />
      <Effects splat={!!island?.userData.isSplat} />
    </Canvas>
  )
}

/** Mounts once the suspended island content has resolved (loaded or fallen back). */
function SceneReady() {
  const setSceneReady = useExplorerStore((s) => s.setSceneReady)
  useEffect(() => {
    // Give the first frame a moment to compile shaders before the intro starts.
    const id = window.setTimeout(setSceneReady, 250)
    return () => window.clearTimeout(id)
  }, [setSceneReady])
  return null
}
