import { Bloom, BrightnessContrast, EffectComposer, HueSaturation, N8AO, SMAA, ToneMapping, Vignette } from '@react-three/postprocessing'
import { useFrame } from '@react-three/fiber'
import type { BloomEffect } from 'postprocessing'
import { ToneMappingMode } from 'postprocessing'
import { useRef } from 'react'
import { useExplorerStore } from '../store/useExplorerStore'
import { sampleAtmosphere } from './atmosphere.ts'

/** The bit of n8ao's (untyped) post pass we drive per frame. */
type N8AOPass = { configuration: { intensity: number } }

/** Scales the atmosphere's bloom (previously a fixed 0.24 prop, retuned to 0.15). */
const BLOOM_SCALE = 0.15 / 0.24

/**
 * Post-processing tuned per quality tier:
 *  - high:   ambient occlusion · HDR bloom · ACES filmic · grade · MSAA
 *  - medium: half-res ambient occlusion · bloom · ACES · grade · SMAA
 *  - low:    composer skipped; the renderer's own ACES tone mapping is used.
 *
 * With the Gaussian-splat island (`splat`), ambient occlusion and MSAA are dropped: splats are
 * alpha-blended and never write depth, so N8AO only sees the flat sea (pure cost, no visible
 * effect) and MSAA just multiplies the splat fill-rate. SMAA covers the remaining hard edges.
 */
export function Effects({ splat = false }: { splat?: boolean }) {
  const quality = useExplorerStore((s) => s.quality)
  const bloom = useRef<BloomEffect>(null)
  const ao = useRef<N8AOPass>(null)

  useFrame(() => {
    const a = sampleAtmosphere()
    // The atmosphere drives bloom per time of day; BLOOM_SCALE tones it down overall
    // (a fixed `intensity` prop on <Bloom> would just be overwritten here).
    if (bloom.current) bloom.current.intensity = a.bloom * BLOOM_SCALE
    if (ao.current) ao.current.configuration.intensity = a.ao
  })

  if (quality === 'low') return null
  const high = quality === 'high'

  return (
    <EffectComposer multisampling={high && !splat ? 4 : 0} enableNormalPass={false}>
      {splat ? (
        <></>
      ) : (
        <N8AO
          ref={ao}
          aoRadius={2.0}
          distanceFalloff={1.8}
          intensity={1.0}
          quality={high ? 'medium' : 'performance'}
          halfRes={!high}
          depthAwareUpsampling
          color="#08101a"
        />
      )}
      <Bloom ref={bloom} mipmapBlur luminanceThreshold={0.98} luminanceSmoothing={0.22} radius={0.45} levels={high ? 7 : 5} />
      <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
      <HueSaturation saturation={0.03} />
      <BrightnessContrast brightness={0.015} contrast={0.04} />
      <Vignette offset={0.35} darkness={high ? 0.25 : 0.18} />
      {(!high || splat) && <SMAA />}
    </EffectComposer>
  )
}
