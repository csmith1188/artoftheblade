/**
 * Special part plugin registry (Art of the Blade).
 * Only Specials are modular plugins; Layer/Disk/Driver stay in parts.js.
 *
 * Uses a static import list so the same module works in Node and the browser
 * without a separate manifest endpoint.
 */

import strikerRed from './striker-red.js';
import strikerGreen from './striker-green.js';
import strikerBlue from './striker-blue.js';
import strikerYellow from './striker-yellow.js';
import strikerPink from './striker-pink.js';
import strikerPurple from './striker-purple.js';
import tailRed from './tail-red.js';
import tailGreen from './tail-green.js';
import tailBlue from './tail-blue.js';
import tailYellow from './tail-yellow.js';
import tailPink from './tail-pink.js';
import tailPurple from './tail-purple.js';
import phantomRed from './phantom-red.js';
import phantomGreen from './phantom-green.js';
import phantomBlue from './phantom-blue.js';
import phantomYellow from './phantom-yellow.js';
import phantomPink from './phantom-pink.js';
import phantomPurple from './phantom-purple.js';

const PART_ID_RE = /^[a-z0-9-]+$/;

/** @type {object[]} */
const RAW_PARTS = [
  strikerRed,
  strikerGreen,
  strikerBlue,
  strikerYellow,
  strikerPink,
  strikerPurple,
  tailRed,
  tailGreen,
  tailBlue,
  tailYellow,
  tailPink,
  tailPurple,
  phantomRed,
  phantomGreen,
  phantomBlue,
  phantomYellow,
  phantomPink,
  phantomPurple,
];

/**
 * Optional identity helper for special part authors.
 * @param {object} def
 */
export function defineSpecialPart(def) {
  return def;
}

/**
 * @param {object} raw
 * @param {string} [sourceLabel]
 */
export function validateSpecialPartDefinition(raw, sourceLabel = 'unknown') {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`[SpecialParts] Invalid module (${sourceLabel}): default export must be an object`);
  }
  const id = String(raw.id || '').trim();
  if (!id || !PART_ID_RE.test(id)) {
    throw new Error(`[SpecialParts] Invalid id "${raw.id}" in ${sourceLabel}`);
  }
  if (String(raw.slot || '') !== 'special') {
    throw new Error(`[SpecialParts] slot must be "special" for ${id}`);
  }
  const name = String(raw.name || '').trim();
  if (!name) {
    throw new Error(`[SpecialParts] Missing name for ${id}`);
  }
  const formbarName = String(raw.formbarName || name).trim();
  const color = String(raw.color || '').trim();
  if (!color) {
    throw new Error(`[SpecialParts] Missing color for ${id}`);
  }
  const family = String(raw.family || '').trim() || null;
  const hooks =
    raw.hooks && typeof raw.hooks === 'object'
      ? {
          onTrail: typeof raw.hooks.onTrail === 'function' ? raw.hooks.onTrail : undefined,
          onCollisionFx:
            typeof raw.hooks.onCollisionFx === 'function' ? raw.hooks.onCollisionFx : undefined,
        }
      : {};

  return {
    id,
    slot: 'special',
    family,
    name,
    formbarName,
    description: String(raw.description || '').trim(),
    color,
    colorKey: String(raw.colorKey || '').trim() || null,
    hooks,
  };
}

function buildRegistry(parts) {
  /** @type {Map<string, object>} */
  const byId = new Map();
  /** @type {Map<string, object>} */
  const byFormbarName = new Map();
  const list = [];

  for (const raw of parts) {
    const part = validateSpecialPartDefinition(raw, raw?.id || 'unknown');
    if (byId.has(part.id)) {
      throw new Error(`[SpecialParts] Duplicate id "${part.id}"`);
    }
    byId.set(part.id, part);
    byFormbarName.set(part.formbarName, part);
    list.push(part);
  }

  list.sort((a, b) => a.name.localeCompare(b.name));
  return { list, byId, byFormbarName };
}

const registry = buildRegistry(RAW_PARTS);

export const SPECIAL_PARTS = registry.list;
export const SPECIAL_PART_IDS = Object.freeze(SPECIAL_PARTS.map((p) => p.id));

/**
 * @param {string|null|undefined} id
 * @returns {object|null}
 */
export function getSpecialById(id) {
  if (!id) return null;
  return registry.byId.get(String(id)) ?? null;
}

/**
 * @param {string|null|undefined} name
 * @returns {object|null}
 */
export function getSpecialByFormbarName(name) {
  if (!name) return null;
  return registry.byFormbarName.get(String(name)) ?? null;
}

/**
 * @param {string|null|undefined} id
 * @returns {boolean}
 */
export function isValidSpecialId(id) {
  return Boolean(getSpecialById(id));
}

export function listSpecialFormbarNames() {
  return SPECIAL_PARTS.map((p) => p.formbarName);
}
