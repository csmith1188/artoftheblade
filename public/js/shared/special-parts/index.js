export {
  defineSpecialPart,
  validateSpecialPartDefinition,
  SPECIAL_PARTS,
  SPECIAL_PART_IDS,
  getSpecialById,
  getSpecialByFormbarName,
  isValidSpecialId,
  listSpecialFormbarNames,
} from './registry.js';

export { SPECIAL_COLORS, SPECIAL_COLOR_KEYS } from './colors.js';
export { compileSpecialHooks, runTrailHook, runCollisionFxHook } from './hooks.js';
