import {
  ALL_PARTS,
  GRADE_KEYS,
  GRADE_META,
  SLOT_META,
  CATEGORY_META,
  STAT_KEYS,
  getPartById,
} from "./shared/parts.js";
import { getSpecialById } from "./shared/special-parts/index.js";
import { renderPartIconSvg, renderSpecialIconSvg } from "./partIcons.js";

const BOOT = window.__TRADEUP_BOOT__ || { inventory: {}, ownedSpecials: {} };
const TRADE_UP_COUNT = 10;

/** @type {Record<string, number>} */
const inventory = { ...(BOOT.inventory || {}) };
/** @type {Record<string, number>} */
const ownedSpecials = { ...(BOOT.ownedSpecials || {}) };

/** @type {string[]} */
let selectedIds = [];
let busy = false;
let quizSessionId = null;

const STAT_LABELS = {
  burst: "Burst",
  edge: "Edge",
  maxSpin: "Max Spin",
  armor: "Armor",
  stability: "Stability",
  mass: "Mass",
  launch: "Launch",
  grip: "Grip",
  bank: "Bank",
};

const poolEl = document.getElementById("trade-pool");
const trayEl = document.getElementById("trade-tray");
const trayCountEl = document.getElementById("tray-count");
const trayTargetEl = document.getElementById("tray-target");
const trayWarnEl = document.getElementById("tray-warn");
const clearBtn = document.getElementById("tray-clear-btn");
const confirmBtn = document.getElementById("trade-confirm-btn");
const errorEl = document.getElementById("trade-error");

const revealEl = document.getElementById("trade-reveal");
const revealEmptyEl = document.getElementById("trade-reveal-empty");
const revealContentEl = document.getElementById("trade-reveal-content");

const quizModalEl = document.getElementById("quiz-modal");
const quizTitleEl = document.getElementById("quiz-modal-title");
const quizPhaseEl = document.getElementById("quiz-modal-phase");
const quizPromptEl = document.getElementById("quiz-modal-prompt");
const quizChoicesEl = document.getElementById("quiz-modal-choices");
const quizMessageEl = document.getElementById("quiz-modal-message");
const quizCloseBtn = document.getElementById("quiz-modal-close");

function escapeText(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function gradeLabel(grade) {
  if (grade === "special") return "Special";
  return GRADE_META[grade]?.label || String(grade || "");
}

function nextTradeGrade(lowest) {
  if (lowest === "high") return "special";
  const idx = GRADE_KEYS.indexOf(lowest);
  if (idx < 0 || idx >= GRADE_KEYS.length - 1) return null;
  return GRADE_KEYS[idx + 1];
}

function lowestSelectedGrade() {
  let bestIdx = Infinity;
  let best = null;
  for (const id of selectedIds) {
    const part = getPartById(id);
    if (!part) continue;
    const idx = GRADE_KEYS.indexOf(part.grade);
    if (idx >= 0 && idx < bestIdx) {
      bestIdx = idx;
      best = part.grade;
    }
  }
  return best;
}

function selectionHasMixedGrades() {
  const grades = new Set();
  for (const id of selectedIds) {
    const part = getPartById(id);
    if (part) grades.add(part.grade);
  }
  return grades.size > 1;
}

function selectedCountFor(itemId) {
  return selectedIds.filter((id) => id === itemId).length;
}

function duplicateParts() {
  return ALL_PARTS.filter((p) => (inventory[p.id] || 0) >= 2).sort((a, b) => {
    const ga = GRADE_META[a.grade]?.order ?? 0;
    const gb = GRADE_META[b.grade]?.order ?? 0;
    if (ga !== gb) return ga - gb;
    if (a.slot !== b.slot) return a.slot.localeCompare(b.slot);
    return a.name.localeCompare(b.name);
  });
}

function formatStatBadges(part) {
  return STAT_KEYS.filter((k) => (part[k] ?? 0) !== 0)
    .map((k) => {
      const val = part[k];
      const sign = val > 0 ? "+" : "";
      return `<span class="inv-stat-chip">${STAT_LABELS[k] || k} ${sign}${val}</span>`;
    })
    .join("");
}

function setError(message) {
  if (!errorEl) return;
  if (!message) {
    errorEl.hidden = true;
    errorEl.textContent = "";
    return;
  }
  errorEl.hidden = false;
  errorEl.textContent = message;
}

function applyConsumeLocally(itemIds) {
  /** @type {Record<string, number>} */
  const counts = {};
  for (const id of itemIds) {
    counts[id] = (counts[id] || 0) + 1;
  }
  for (const [id, n] of Object.entries(counts)) {
    const next = Math.max(0, (inventory[id] || 0) - n);
    if (next <= 0) delete inventory[id];
    else inventory[id] = next;
  }
}

function updateTrayMeta() {
  if (trayCountEl) trayCountEl.textContent = String(selectedIds.length);

  const lowest = lowestSelectedGrade();
  const target = lowest ? nextTradeGrade(lowest) : null;
  if (trayTargetEl) {
    if (lowest && target) {
      trayTargetEl.textContent = `· Reward: ${gradeLabel(target)}`;
    } else {
      trayTargetEl.textContent = "";
    }
  }

  if (trayWarnEl) {
    if (selectionHasMixedGrades() && lowest && target) {
      trayWarnEl.hidden = false;
      trayWarnEl.textContent = `Mixed grades — reward is one tier above the lowest (${gradeLabel(lowest)} → ${gradeLabel(target)}).`;
    } else {
      trayWarnEl.hidden = true;
      trayWarnEl.textContent = "";
    }
  }

  if (clearBtn) clearBtn.disabled = busy || selectedIds.length === 0;
  if (confirmBtn) {
    confirmBtn.disabled = busy || selectedIds.length !== TRADE_UP_COUNT;
  }
}

function renderTray() {
  if (!trayEl) return;
  trayEl.innerHTML = "";

  for (let i = 0; i < TRADE_UP_COUNT; i++) {
    const slot = document.createElement("button");
    slot.type = "button";
    slot.className = "trade-up-slot";
    const id = selectedIds[i];
    if (!id) {
      slot.classList.add("is-empty");
      slot.disabled = true;
      slot.innerHTML = `<span class="trade-up-slot-num">${i + 1}</span>`;
      trayEl.appendChild(slot);
      continue;
    }

    const part = getPartById(id);
    slot.dataset.grade = part?.grade || "";
    slot.title = part ? `Remove ${part.name}` : "Remove";
    slot.innerHTML = part
      ? `${renderPartIconSvg(part)}<span class="part-tile-tier">${part.gradeShort}</span>`
      : escapeText(id);
    slot.addEventListener("click", () => {
      if (busy) return;
      selectedIds.splice(i, 1);
      renderAll();
    });
    trayEl.appendChild(slot);
  }

  updateTrayMeta();
}

function renderPool() {
  if (!poolEl) return;
  poolEl.innerHTML = "";
  const dups = duplicateParts();

  if (!dups.length) {
    const empty = document.createElement("p");
    empty.className = "inv-cat-empty";
    empty.textContent = "No duplicate parts yet. Open chests to collect extras.";
    poolEl.appendChild(empty);
    return;
  }

  const grid = document.createElement("div");
  grid.className = "part-grid trade-up-pool-grid";

  for (const part of dups) {
    const qty = inventory[part.id] || 0;
    const picked = selectedCountFor(part.id);
    const remaining = qty - picked;
    const canAdd =
      !busy && selectedIds.length < TRADE_UP_COUNT && remaining > 0;

    const tile = document.createElement("button");
    tile.type = "button";
    tile.className = "part-tile inv-tile";
    tile.dataset.grade = part.grade;
    tile.disabled = !canAdd;
    if (picked > 0) tile.classList.add("is-selected");
    tile.setAttribute(
      "aria-label",
      `${part.name} — ${part.gradeLabel}, owned ×${qty}, selected ${picked}`
    );
    tile.innerHTML = `
      ${renderPartIconSvg(part)}
      <span class="part-tile-tier">${part.gradeShort}</span>
      <span class="part-tile-qty">×${remaining}</span>
    `;
    tile.addEventListener("click", () => {
      if (!canAdd) return;
      selectedIds.push(part.id);
      renderAll();
    });
    grid.appendChild(tile);
  }

  poolEl.appendChild(grid);
}

function renderAll() {
  renderTray();
  renderPool();
}

function renderReveal(part, quantity, isDuplicate) {
  if (!revealEl || !revealEmptyEl || !revealContentEl) return;

  revealEmptyEl.hidden = true;
  revealContentEl.hidden = false;
  revealEl.dataset.grade = part.grade;
  revealEl.dataset.cat = part.category;
  revealEl.classList.remove("is-pop");
  void revealEl.offsetWidth;
  revealEl.classList.add("is-pop");

  revealContentEl.innerHTML = `
    <div class="chest-reveal-icon">${renderPartIconSvg(part)}</div>
    <div class="chest-reveal-info">
      <div class="chest-reveal-tags">
        <span class="inv-badge" data-grade="${part.grade}">${part.gradeLabel} Grade</span>
        <span class="inv-badge">${SLOT_META[part.slot].label}</span>
        <span class="chest-new-pill ${isDuplicate ? "is-dup" : "is-new"}">
          ${isDuplicate ? `Duplicate · Now ×${quantity}` : "New Part!"}
        </span>
      </div>
      <h3 class="chest-reveal-name">${part.name}</h3>
      <p class="chest-reveal-meta">${CATEGORY_META[part.category].label} · ${part.focusLabel}</p>
      <div class="inv-stat-chips">${formatStatBadges(part)}</div>
    </div>
  `;
}

function renderSpecialReveal(part, quantity, isDuplicate) {
  if (!revealEl || !revealEmptyEl || !revealContentEl) return;

  revealEmptyEl.hidden = true;
  revealContentEl.hidden = false;
  revealEl.dataset.grade = "special";
  revealEl.dataset.cat = "special";
  revealEl.classList.remove("is-pop");
  void revealEl.offsetWidth;
  revealEl.classList.add("is-pop");

  revealContentEl.innerHTML = `
    <div class="chest-reveal-icon">${renderSpecialIconSvg(part)}</div>
    <div class="chest-reveal-info">
      <div class="chest-reveal-tags">
        <span class="inv-badge" data-grade="special">Special Tier</span>
        <span class="inv-badge">${SLOT_META.special.label}</span>
        <span class="chest-new-pill ${isDuplicate ? "is-dup" : "is-new"}">
          ${isDuplicate ? `Duplicate · Formbar ×${quantity}` : "New Special!"}
        </span>
      </div>
      <h3 class="chest-reveal-name">${part.name}</h3>
      <p class="chest-reveal-meta">${part.description || "Added to your Formbar inventory."}</p>
    </div>
  `;
}

function applyReward(data) {
  if (!data.item?.id) return;

  if (data.kind === "special" || data.item.slot === "special") {
    const special = getSpecialById(data.item.id);
    if (!special) return;
    ownedSpecials[special.id] = data.quantity;
    renderSpecialReveal(special, data.quantity, data.isDuplicate);
    return;
  }

  const part = getPartById(data.item.id);
  if (!part) return;
  inventory[part.id] = data.quantity;
  renderReveal(part, data.quantity, data.isDuplicate);
}

function closeQuizModal() {
  if (!quizModalEl) return;
  quizModalEl.hidden = true;
  quizSessionId = null;
  if (quizChoicesEl) quizChoicesEl.innerHTML = "";
  if (quizMessageEl) {
    quizMessageEl.hidden = true;
    quizMessageEl.textContent = "";
  }
  if (quizCloseBtn) quizCloseBtn.hidden = true;
}

function showQuizTerminal(message, kind) {
  if (quizChoicesEl) quizChoicesEl.innerHTML = "";
  if (quizPromptEl) quizPromptEl.textContent = "";
  if (quizMessageEl) {
    quizMessageEl.hidden = false;
    quizMessageEl.textContent = message;
    quizMessageEl.dataset.kind = kind || "";
  }
  if (quizCloseBtn) quizCloseBtn.hidden = false;
  quizSessionId = null;
}

function showQuizQuestion(data) {
  if (!quizModalEl) return;
  quizModalEl.hidden = false;
  quizSessionId = data.sessionId;
  if (quizCloseBtn) quizCloseBtn.hidden = true;
  if (quizMessageEl) {
    quizMessageEl.hidden = true;
    quizMessageEl.textContent = "";
  }

  if (quizTitleEl) quizTitleEl.textContent = "Trade-Up Challenge";
  if (quizPhaseEl) {
    const target = gradeLabel(data.targetGrade);
    quizPhaseEl.textContent = `Parts already consumed · reward ${target}`;
  }

  if (quizPromptEl) quizPromptEl.textContent = data.question?.prompt || "";

  if (quizChoicesEl) {
    quizChoicesEl.innerHTML = "";
    const choices = Array.isArray(data.question?.choices) ? data.question.choices : [];
    choices.forEach((choice, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "quiz-choice-btn";
      btn.innerHTML = escapeText(choice);
      btn.addEventListener("click", () => submitQuizAnswer(idx));
      quizChoicesEl.appendChild(btn);
    });
  }
}

async function submitQuizAnswer(choiceIdx) {
  if (!quizSessionId || busy) return;
  busy = true;
  updateTrayMeta();
  for (const btn of quizChoicesEl?.querySelectorAll("button") || []) {
    btn.disabled = true;
  }

  try {
    const res = await fetch("/api/trade-up/answer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: quizSessionId, choiceIdx }),
    });
    const data = await res.json();
    if (res.status === 401) {
      window.location.href = "/login";
      return;
    }
    if (!res.ok || !data.ok) {
      throw new Error(data.error || "Could not submit answer.");
    }

    if (data.failed) {
      showQuizTerminal(
        data.message || "Incorrect — the traded parts are gone.",
        "error"
      );
      selectedIds = [];
      renderAll();
      return;
    }

    if (data.done) {
      applyReward(data);
      closeQuizModal();
      selectedIds = [];
      renderAll();
      return;
    }

    showQuizQuestion(data);
  } catch (err) {
    setError(err.message || "Failed to submit answer.");
    closeQuizModal();
  } finally {
    busy = false;
    updateTrayMeta();
  }
}

async function handleConfirm() {
  if (busy || selectedIds.length !== TRADE_UP_COUNT) return;
  busy = true;
  setError("");
  updateTrayMeta();
  renderPool();

  const itemIds = [...selectedIds];

  try {
    const res = await fetch("/api/trade-up/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ itemIds }),
    });
    const data = await res.json();
    if (res.status === 401) {
      window.location.href = "/login";
      return;
    }

    // Server consumes on success path and on quiz-load failure after consume.
    if (data.partsConsumed || data.ok) {
      applyConsumeLocally(itemIds);
      selectedIds = [];
    }

    if (!res.ok || !data.ok) {
      throw new Error(data.error || "Could not start trade-up.");
    }

    if (data.done) {
      applyReward(data);
      renderAll();
      return;
    }

    showQuizQuestion(data);
    renderAll();
  } catch (err) {
    setError(err.message || "Failed to start trade-up.");
    renderAll();
  } finally {
    busy = false;
    updateTrayMeta();
  }
}

clearBtn?.addEventListener("click", () => {
  if (busy) return;
  selectedIds = [];
  setError("");
  renderAll();
});

confirmBtn?.addEventListener("click", handleConfirm);
quizCloseBtn?.addEventListener("click", closeQuizModal);
quizModalEl?.querySelector("[data-quiz-dismiss]")?.addEventListener("click", () => {
  if (quizCloseBtn && !quizCloseBtn.hidden) closeQuizModal();
});

renderAll();
