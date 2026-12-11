import { SPECIAL_COLORS } from './colors.js';

/**
 * @param {string} colorKey
 * @returns {{ key: string, label: string, hex: string }}
 */
function requireColor(colorKey) {
  const color = SPECIAL_COLORS[colorKey];
  if (!color) {
    throw new Error(`[SpecialParts] Unknown color "${colorKey}"`);
  }
  return color;
}

/**
 * Striker Ring: sparks opposite spin direction on hit, scaled by speed.
 * @param {string} colorKey
 */
export function makeStrikerRing(colorKey) {
  const color = requireColor(colorKey);
  return {
    id: `striker-${color.key}`,
    slot: 'special',
    family: 'striker',
    name: `${color.label} Striker Ring`,
    formbarName: `${color.label} Striker Ring`,
    description: 'Shoots sparks opposite the spin direction when hitting an opponent.',
    color: color.hex,
    colorKey: color.key,
    hooks: {
      onCollisionFx(ctx) {
        const speed = Math.max(0, Number(ctx.speed) || 0);
        const spin = Number(ctx.spin) || 0;
        const intensity = Number(ctx.intensity) || 0;
        const count = Math.max(
          12,
          Math.min(36, Math.round(12 + speed * 0.22 + intensity * 10))
        );
        const opposite = spin >= 0 ? -1 : 1;
        const baseAngle = Number(ctx.heading) || 0;
        /** @type {{ x: number, y: number, vx: number, vy: number, life: number, color: string, size?: number }[]} */
        const sparks = [];
        for (let i = 0; i < count; i++) {
          const spread = (i / Math.max(1, count - 1) - 0.5) * 1.45;
          const angle = baseAngle + opposite * (Math.PI / 2) + spread + (Math.random() - 0.5) * 0.35;
          const mag = 2.4 + speed * 0.1 + Math.random() * 3.2 + intensity * 1.2;
          sparks.push({
            x: Number(ctx.x) || 0,
            y: Number(ctx.y) || 0,
            vx: Math.cos(angle) * mag,
            vy: Math.sin(angle) * mag,
            life: 0.55 + Math.random() * 0.65,
            color: color.hex,
            size: 2.6 + Math.random() * 2.4,
          });
        }
        return sparks;
      },
    },
  };
}

/**
 * Tail: tint motion trail to the special color.
 * @param {string} colorKey
 */
export function makeTail(colorKey) {
  const color = requireColor(colorKey);
  return {
    id: `tail-${color.key}`,
    slot: 'special',
    family: 'tail',
    name: `${color.label} Tail`,
    formbarName: `${color.label} Tail`,
    description: 'Changes your trail to this color.',
    color: color.hex,
    colorKey: color.key,
    hooks: {
      onTrail(ctx, sample) {
        const x = Number(sample.x) || 0;
        const y = Number(sample.y) || 0;
        const n = 1 + Math.floor(Math.random() * 3);
        /** @type {{ x: number, y: number, vx: number, vy: number, life: number, color: string, size?: number }[]} */
        const particles = [];
        for (let i = 0; i < n; i++) {
          const angle = Math.random() * Math.PI * 2;
          const mag = 0.4 + Math.random() * 1.8;
          particles.push({
            x: x + (Math.random() - 0.5) * 6,
            y: y + (Math.random() - 0.5) * 6,
            vx: Math.cos(angle) * mag,
            vy: Math.sin(angle) * mag,
            life: 0.25 + Math.random() * 0.4,
            color: color.hex,
            size: 1.2 + Math.random() * 1.8,
          });
        }
        return {
          ...sample,
          mode: 'trail',
          color: color.hex,
          particles,
        };
      },
    },
  };
}

/**
 * Phantom: leave fading ghost copies instead of a trail.
 * @param {string} colorKey
 */
export function makePhantom(colorKey) {
  const color = requireColor(colorKey);
  return {
    id: `phantom-${color.key}`,
    slot: 'special',
    family: 'phantom',
    name: `Phantom ${color.label}`,
    formbarName: `Phantom ${color.label}`,
    description: 'Leave fading copies of yourself behind instead of a trail.',
    color: color.hex,
    colorKey: color.key,
    /** Leave a ghost every N trail samples (higher = rarer). */
    phantomEvery: 4,
    hooks: {
      onTrail(ctx, sample) {
        return {
          ...sample,
          mode: 'phantom',
          color: color.hex,
          spin: Number(ctx.spin) || 0,
          radius: Number(ctx.radius) || 10,
          skip: false,
        };
      },
    },
  };
}
