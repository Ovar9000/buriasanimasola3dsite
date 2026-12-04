import type { Vec3 } from '../lib/types'

/**
 * World conventions
 *  - 1 unit ≈ 1 metre-ish, island normalised to roughly ISLAND.targetSize across.
 *  - Sea level is y = 0.  +X = east, -X = west, -Z = north, +Z = south.
 */
export const ISLAND = {
  /** Largest horizontal extent the GLB is scaled to (world units). */
  targetSize: 32,
  /**
   * Vertical relief multiplier applied to the GLB so its cliffs match the
   * dramatic height-to-length proportions of real Animasola Island.
   */
  verticalScale: 1.55,
  /**
   * Extra rotation applied to the GLB (radians) so it runs north–south with its
   * terraced end toward the southern slab tail and the sign beach facing +X.
   */
  rotationY: Math.PI / 2,
  /**
   * Where the GLB's water line sits, as a fraction of its height from the bottom
   * (0 = model base sits on the sea, 0.08 = bottom 8% is submerged).
   */
  submergedFraction: 0.04,
  /**
   * Also surround the GLB with the procedural beach, slab tail and kiosk /
   * canopy props.
   */
  dressing: true,
  /** World height splitting the detail shader's grass (above) from rock/sand (below). */
  grassLine: 4.2,
  /** Multiplied into the model's albedo to warm up the rock (white = as exported). */
  tint: '#ffdfb8',
  /** Render the photorealistic 3D Gaussian Splat of Animasola Island; false = the procedural island. */
  useSplat: true,
  /** Set true to render the geometrically accurate stratified procedural island instead of the AI scan. */
  useProcedural: false,
} as const

export const OCEAN = {
  size: 6000,
  dayColor: '#0b5568',
  sunsetColor: '#163a52',
}

/** Default "home" framing of the whole island. */
export const OVERVIEW_VIEW = {
  target: [0, 2.8, 2] as Vec3,
  distance: 56,
  /** Degrees down from straight overhead. */
  polar: 73,
  /** Degrees around Y, 0 = looking from the south (+Z), positive = from the east/SE iconic cliff & beach face. */
  azimuth: 48,
  /** At sunset the overview frames the east beach & sign with the golden sun sinking past the island's left horizon. */
  sunsetAzimuth: 56,
}

/** Where the camera starts before the intro fly-in. */
export const INTRO_START: { position: Vec3; target: Vec3 } = {
  position: [-210, 95, 260],
  target: [0, 0, 0],
}

export const CONTROLS = {
  minDistance: 9,
  maxDistance: 190,
  /** Keep the camera above the waves. */
  maxPolarAngle: Math.PI * 0.47,
  /** Seconds of inactivity before the idle auto-orbit kicks in. */
  idleAutoRotateAfter: 14,
}

export const TOUR = {
  /** Seconds to linger on each waypoint once the camera has arrived. */
  dwell: 7,
}
