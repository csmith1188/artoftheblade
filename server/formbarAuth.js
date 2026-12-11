const config = require('./config');

function normalizeActiveClass(raw) {
  if (raw === null || raw === undefined || raw === false) return null;
  if (typeof raw === 'object') {
    const nested = raw.id ?? raw.classId ?? raw.key ?? null;
    return normalizeActiveClass(nested);
  }
  const str = String(raw).trim();
  const lower = str.toLowerCase();
  if (
    !str ||
    lower === 'null' ||
    lower === 'undefined' ||
    lower === 'false' ||
    lower === 'none' ||
    lower === 'noclass' ||
    lower === '0'
  ) {
    return null;
  }
  if (/^-?\d+$/.test(str) && Number(str) <= 0) {
    return null;
  }
  return str;
}

function extractActiveClassFromMe(me) {
  if (!me || typeof me !== 'object') return null;
  return normalizeActiveClass(
    me.activeClass ??
      me.currentClass ??
      me.currentClassId ??
      me.classId ??
      (me.class && me.class.id)
  );
}

function unwrapFormbarPayload(json) {
  if (json && typeof json === 'object' && json.data && typeof json.data === 'object') {
    return json.data;
  }
  return json;
}

async function fetchFormbarApiJson(
  endpointPath,
  { authUrl = config.formbarApiUrl, apiKey = config.apiKey, timeoutMs = 5000 } = {}
) {
  const key = String(apiKey || '').trim();
  if (!key || key === 'your_api_key' || key === 'change-me') {
    return {
      ok: false,
      status: 503,
      error: 'Formbar API_KEY is not configured on the Art of the Blade server.',
    };
  }
  const url = `${String(authUrl || '').replace(/\/+$/, '')}${endpointPath}`;
  let resp;
  try {
    resp = await fetch(url, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        // Single casing only — Node fetch joins API+api into "key, key".
        api: key,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return {
      ok: false,
      status: 502,
      networkError: true,
      error: 'Could not reach Formbar API to verify class permissions.',
    };
  }

  let json = null;
  try {
    json = await resp.json();
  } catch {
    json = null;
  }

  if (!resp.ok) {
    const msg =
      (json && (json.error?.message || json.error || json.message)) ||
      `Formbar API returned ${resp.status}`;
    return { ok: false, status: resp.status, error: String(msg), raw: json };
  }

  return {
    ok: true,
    status: resp.status,
    data: unwrapFormbarPayload(json),
    raw: json,
  };
}

let _apiKeyOwnerCache = { fetchedAt: 0, formbarId: null, username: null };
const API_KEY_OWNER_TTL_MS = 5 * 60 * 1000;

async function getApiKeyOwnerFormbarId({
  authUrl = config.formbarApiUrl,
  apiKey = config.apiKey,
  forceRefresh = false,
} = {}) {
  const now = Date.now();
  if (
    !forceRefresh &&
    _apiKeyOwnerCache.formbarId != null &&
    now - _apiKeyOwnerCache.fetchedAt < API_KEY_OWNER_TTL_MS
  ) {
    return { ok: true, formbarId: _apiKeyOwnerCache.formbarId, username: _apiKeyOwnerCache.username };
  }

  const endpoints = ['/api/v1/user/me', '/api/me', '/api/user/me'];
  let res = null;
  for (const ep of endpoints) {
    const attempt = await fetchFormbarApiJson(ep, { authUrl, apiKey });
    if (attempt.ok && attempt.data && typeof attempt.data === 'object') {
      res = attempt;
      break;
    }
    res = attempt;
  }

  if (!res || !res.ok) {
    console.warn(
      '[FormbarAuth] Could not identify API_KEY owner:',
      res ? `${res.status} ${res.error}` : 'no response'
    );
    return {
      ok: false,
      formbarId: null,
      error: (res && res.error) || 'Could not identify server API_KEY owner.',
    };
  }

  const src =
    res.data && res.data.user && typeof res.data.user === 'object' ? res.data.user : res.data;
  const rawId = src && (src.id ?? src.uid ?? src.userId ?? src.formbarId);
  const formbarId = rawId != null && Number.isFinite(Number(rawId)) ? Number(rawId) : null;
  if (formbarId == null) {
    return {
      ok: false,
      formbarId: null,
      error: 'Formbar /user/me response did not include a user ID.',
    };
  }
  const username = String(src.displayName || src.username || src.name || '').trim() || null;
  _apiKeyOwnerCache = { fetchedAt: now, formbarId, username };
  return { ok: true, formbarId, username };
}

async function isApiKeyOwner(formbarId, options = {}) {
  if (formbarId == null || !Number.isFinite(Number(formbarId))) return false;
  const owner = await getApiKeyOwnerFormbarId(options);
  if (!owner.ok || owner.formbarId == null) return false;
  return Number(owner.formbarId) === Number(formbarId);
}

async function fetchUserActiveClass(targetFormbarId, options = {}) {
  const uid = Number(targetFormbarId);
  if (!Number.isInteger(uid) || uid <= 0) {
    return { ok: false, activeClass: null, error: 'Invalid Formbar user ID.' };
  }

  const classPaths = [
    `/api/v1/user/${encodeURIComponent(uid)}/class`,
    `/api/user/${encodeURIComponent(uid)}/class`,
  ];
  let classRes = { ok: false };
  for (const path of classPaths) {
    classRes = await fetchFormbarApiJson(path, options);
    if (classRes.ok && classRes.data != null) {
      const d = classRes.data;
      const rawClass =
        d && typeof d === 'object'
          ? d.activeClass ??
            d.classId ??
            d.currentClass ??
            d.currentClassId ??
            (d.class && d.class.id) ??
            d.id
          : d;
      const norm = normalizeActiveClass(rawClass);
      if (norm) {
        return { ok: true, activeClass: norm };
      }
    }
  }

  const userPaths = [
    `/api/v1/user/${encodeURIComponent(uid)}`,
    `/api/user/${encodeURIComponent(uid)}`,
  ];
  let userRes = { ok: false };
  for (const path of userPaths) {
    userRes = await fetchFormbarApiJson(path, options);
    if (userRes.ok && userRes.data && typeof userRes.data === 'object') {
      const u =
        userRes.data.user && typeof userRes.data.user === 'object'
          ? userRes.data.user
          : userRes.data;
      const rawClass =
        u.activeClass ??
        u.currentClass ??
        u.currentClassId ??
        u.classId ??
        (u.class && u.class.id);
      return { ok: true, activeClass: normalizeActiveClass(rawClass) };
    }
  }

  if (classRes.ok || classRes.status === 404 || userRes.status === 404) {
    return { ok: true, activeClass: null };
  }

  return {
    ok: false,
    activeClass: null,
    error: userRes.error || classRes.error || 'Could not look up user active class in Formbar.',
  };
}

function hasTeacherRoleTag(entry) {
  if (!entry || typeof entry !== 'object') return false;
  const checkRole = (r) => {
    if (!r) return false;
    const name = typeof r === 'string' ? r : r.name || r.role || r.key || '';
    const lower = String(name).toLowerCase();
    return lower === 'teacher' || lower === 'owner' || lower === 'manager' || lower === 'admin';
  };
  if (checkRole(entry.role) || checkRole(entry.classRole)) return true;
  if (Array.isArray(entry.roles) && entry.roles.some(checkRole)) return true;
  if (Array.isArray(entry.classRoles) && entry.classRoles.some(checkRole)) return true;
  if (entry.isTeacher === true || entry.isOwner === true) return true;
  return false;
}

function extractEntryId(entry) {
  if (entry == null) return null;
  if (typeof entry === 'number' || typeof entry === 'string') {
    const n = Number(entry);
    return Number.isFinite(n) ? n : null;
  }
  if (typeof entry === 'object') {
    const raw = entry.id ?? entry.userId ?? entry.user_id ?? entry.uid ?? entry.formbarId;
    const n = Number(raw);
    return raw != null && Number.isFinite(n) ? n : null;
  }
  return null;
}

async function verifyTeacherInClass(teacherFormbarId, classId, options = {}) {
  const tid = Number(teacherFormbarId);
  const normClass = normalizeActiveClass(classId);
  if (!Number.isInteger(tid) || tid <= 0 || !normClass) {
    return { ok: true, isOwner: false, isTeacherInClass: false, className: null };
  }

  let isOwner = false;
  let isTeacherInClass = false;
  let className = null;
  let anySuccess = false;
  let lastError = null;

  const classPaths = [
    `/api/v1/class/${encodeURIComponent(normClass)}`,
    `/api/class/${encodeURIComponent(normClass)}`,
  ];
  for (const path of classPaths) {
    const clsRes = await fetchFormbarApiJson(path, options);
    if (clsRes.ok && clsRes.data && typeof clsRes.data === 'object') {
      anySuccess = true;
      const cls =
        clsRes.data.class && typeof clsRes.data.class === 'object' ? clsRes.data.class : clsRes.data;
      className =
        typeof cls.name === 'string'
          ? cls.name
          : typeof cls.className === 'string'
            ? cls.className
            : null;

      const ownerId = extractEntryId(
        cls.owner ?? cls.ownerId ?? cls.owner_id ?? cls.teacher ?? cls.teacherId ?? cls.teacher_id
      );
      if (ownerId != null && ownerId === tid) {
        isOwner = true;
        isTeacherInClass = true;
      }

      if (!isTeacherInClass && Array.isArray(cls.teachers)) {
        if (cls.teachers.some((t) => extractEntryId(t) === tid)) {
          isTeacherInClass = true;
        }
      }

      const memberSource =
        cls.students && typeof cls.students === 'object'
          ? cls.students
          : cls.users && typeof cls.users === 'object'
            ? cls.users
            : null;
      if (!isTeacherInClass && memberSource) {
        const studentEntries = Array.isArray(memberSource)
          ? memberSource
          : Object.values(memberSource);
        for (const st of studentEntries) {
          if (!st || typeof st !== 'object') continue;
          if (extractEntryId(st) !== tid) continue;
          const clsPerm = st.classPermissions ?? st.class_permissions;
          if (
            hasTeacherRoleTag(st) ||
            (clsPerm != null && Number.isFinite(Number(clsPerm)) && Number(clsPerm) >= 4) ||
            (clsPerm == null &&
              st.permissions != null &&
              Number.isFinite(Number(st.permissions)) &&
              Number(st.permissions) >= 4)
          ) {
            isTeacherInClass = true;
          }
          break;
        }
      }
      break;
    }
    if (!clsRes.ok) lastError = clsRes.error;
  }

  if (!isTeacherInClass) {
    const ownedPaths = [
      `/api/v1/user/${encodeURIComponent(tid)}/ownedClasses`,
      `/api/user/${encodeURIComponent(tid)}/ownedClasses`,
      `/api/v1/user/${encodeURIComponent(tid)}/classes`,
      `/api/user/${encodeURIComponent(tid)}/classes`,
    ];
    for (const path of ownedPaths) {
      const classesRes = await fetchFormbarApiJson(path, options);
      if (!classesRes.ok || !classesRes.data) {
        if (!classesRes.ok && !lastError) lastError = classesRes.error;
        continue;
      }
      anySuccess = true;
      const d = classesRes.data;
      const lists = [];
      if (Array.isArray(d)) lists.push(d);
      else if (typeof d === 'object') {
        for (const key of ['owned', 'ownedClasses', 'classes', 'enrolled', 'enrolledClasses']) {
          if (Array.isArray(d[key])) lists.push(d[key]);
        }
      }
      for (const list of lists) {
        for (const item of list) {
          const cid = normalizeActiveClass(
            typeof item === 'object' ? item.id ?? item.classId ?? item.key : item
          );
          if (cid !== normClass) continue;
          const itemOwner =
            typeof item === 'object'
              ? extractEntryId(item.owner ?? item.ownerId ?? item.owner_id)
              : null;
          if (itemOwner == null || itemOwner === tid || (item && item.isOwner === true)) {
            isOwner = true;
            isTeacherInClass = true;
          } else if (
            hasTeacherRoleTag(item) ||
            Number(item.classPermissions ?? item.class_permissions ?? 0) >= 4
          ) {
            isTeacherInClass = true;
          }
        }
      }
      if (isTeacherInClass) break;
    }
  }

  if (!anySuccess) {
    return {
      ok: false,
      isOwner: false,
      isTeacherInClass: false,
      className: null,
      error: lastError || 'Could not verify class ownership with Formbar.',
    };
  }

  return { ok: true, isOwner, isTeacherInClass, className };
}

module.exports = {
  normalizeActiveClass,
  extractActiveClassFromMe,
  fetchFormbarApiJson,
  getApiKeyOwnerFormbarId,
  isApiKeyOwner,
  fetchUserActiveClass,
  verifyTeacherInClass,
};
