/**
 * Compile and run Special part cosmetic hooks for arena FX.
 */

/**
 * @typedef {object} SpecialTrailSample
 * @property {number} x
 * @property {number} y
 * @property {string} color
 * @property {'trail'|'phantom'} [mode]
 * @property {number} [spin]
 * @property {number} [radius]
 */

/**
 * @param {object|null|undefined} special
 * @returns {{ onTrail?: Function, onCollisionFx?: Function }}
 */
export function compileSpecialHooks(special) {
  const hooks = special?.hooks && typeof special.hooks === 'object' ? special.hooks : {};
  return {
    onTrail: typeof hooks.onTrail === 'function' ? hooks.onTrail : null,
    onCollisionFx: typeof hooks.onCollisionFx === 'function' ? hooks.onCollisionFx : null,
  };
}

/**
 * @param {ReturnType<typeof compileSpecialHooks>} compiled
 * @param {object} ctx
 * @param {SpecialTrailSample} sample
 * @returns {SpecialTrailSample}
 */
export function runTrailHook(compiled, ctx, sample) {
  if (!compiled?.onTrail) return sample;
  const next = compiled.onTrail(ctx, sample);
  return next && typeof next === 'object' ? next : sample;
}

/**
 * @param {ReturnType<typeof compileSpecialHooks>} compiled
 * @param {object} ctx
 * @returns {Array<object>}
 */
export function runCollisionFxHook(compiled, ctx) {
  if (!compiled?.onCollisionFx) return [];
  const sparks = compiled.onCollisionFx(ctx);
  return Array.isArray(sparks) ? sparks : [];
}
