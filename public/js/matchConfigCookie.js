const COOKIE_NAME = "aotb_match_config";
const COOKIE_MAX_AGE_SEC = 60 * 60 * 24 * 365; // 1 year

const VALID_ARCHETYPES = ["random", "attack", "defense", "mobility", "balanced"];
const VALID_GRADES = ["low", "medium", "high", "mixed"];

const DEFAULT_CONFIG = Object.freeze({
  archetype: "random",
  grade: "medium",
});

function normalizeMatchConfig(raw = {}) {
  const archetype = VALID_ARCHETYPES.includes(raw.archetype)
    ? raw.archetype
    : DEFAULT_CONFIG.archetype;
  const grade = VALID_GRADES.includes(raw.grade) ? raw.grade : DEFAULT_CONFIG.grade;
  return { archetype, grade };
}

function readCookie(name) {
  const prefix = `${encodeURIComponent(name)}=`;
  const parts = String(document.cookie || "").split(";");
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) {
      return decodeURIComponent(trimmed.slice(prefix.length));
    }
  }
  return null;
}

/**
 * @returns {{ archetype: string, grade: string } | null}
 */
export function loadMatchConfig() {
  const raw = readCookie(COOKIE_NAME);
  if (!raw) return null;
  try {
    return normalizeMatchConfig(JSON.parse(raw));
  } catch {
    return null;
  }
}

/**
 * @param {{ archetype?: string, grade?: string }} config
 * @returns {{ archetype: string, grade: string }}
 */
export function saveMatchConfig(config) {
  const normalized = normalizeMatchConfig(config);
  const value = encodeURIComponent(JSON.stringify(normalized));
  const secure =
    typeof window !== "undefined" && window.location?.protocol === "https:"
      ? "; Secure"
      : "";
  document.cookie = `${encodeURIComponent(COOKIE_NAME)}=${value}; Path=/; Max-Age=${COOKIE_MAX_AGE_SEC}; SameSite=Lax${secure}`;
  return normalized;
}

export { DEFAULT_CONFIG, VALID_ARCHETYPES, VALID_GRADES, normalizeMatchConfig };
