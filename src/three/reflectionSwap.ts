import type { Object3D } from 'three'

/**
 * Objects whose visibility flips for the ocean's planar-reflection pass only:
 * the Gaussian splat renderer is hidden there, and a cheap vertex-coloured
 * proxy of the island stands in for it. Registered by their owners so the
 * reflector doesn't have to walk the whole scene graph every frame.
 */
const hideInReflection = new Set<Object3D>()
const showInReflection = new Set<Object3D>()

/** Register `o` to be hidden (`'hide'`) or shown (`'show'`) during the reflection pass; returns an unregister function. */
export function registerReflectionSwap(o: Object3D, mode: 'hide' | 'show') {
  const set = mode === 'hide' ? hideInReflection : showInReflection
  set.add(o)
  return () => {
    set.delete(o)
  }
}

/**
 * Run `render` with the reflection visibility swap applied, always restoring
 * the previous visibility afterwards, even if `render` throws.
 */
export function withReflectionSwap(render: () => void) {
  const toggled: Object3D[] = []
  for (const o of hideInReflection) {
    if (o.visible) {
      o.visible = false
      toggled.push(o)
    }
  }
  for (const o of showInReflection) {
    if (!o.visible) {
      o.visible = true
      toggled.push(o)
    }
  }
  try {
    render()
  } finally {
    for (const o of toggled) o.visible = !o.visible
  }
}
