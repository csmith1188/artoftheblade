import {
  ALL_PARTS,
  CATALOG,
  INVENTORY_SLOT_KEYS,
  SLOT_META,
  CATEGORY_KEYS,
  CATEGORY_META,
  STAT_KEYS,
  getPartById,
} from "./shared/parts.js";
import { SPECIAL_PARTS, getSpecialById } from "./shared/special-parts/index.js";
import { renderPartIconSvg, renderSpecialIconSvg } from "./partIcons.js";

const BOOT = window.__INVENTORY_BOOT__ || { chests: 0, inventory: {}, ownedSpecials: {} };

const CATEGORY_COL_HINTS = {
  attack: ["Burst", "Edge", "Spin", "Bal"],
  defense: ["Armor", "Stab", "Mass", "Bal"],
  mobility: ["Launch", "Grip", "Bank", "Bal"],
  balanced: ["B·A·L", "E·S·G", "S·M·B", "All"],
};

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

let chests = Number(BOOT.chests || 0);
/** @type {Record<string, number>} */
const inventory = { ...(BOOT.inventory || {}) };
/** @type {Record<string, number>} */
const ownedSpecials = { ...(BOOT.ownedSpecials || {}) };
let ownedOnly = false;
let selectedPartId = "layer-balanced-balanced-low";
let selectedSpecialId = null;
let lastOpenedPartId = null;
let opening = false;
let quizSessionId = null;

function ownedSpecialList() {
  return SPECIAL_PARTS.filter((p) => (ownedSpecials[p.id] || 0) > 0);
}

/** Special tab is default only when the player already owns at least one. */
let activeSlot = ownedSpecialList().length > 0 ? "special" : "layer";

const chestCountEl = document.getElementById("chest-count");
const openChestBtn = document.getElementById("open-chest-btn");
const chestErrorEl = document.getElementById("chest-error");
const chestRevealEl = document.getElementById("chest-reveal");
const chestRevealEmptyEl = document.getElementById("chest-reveal-empty");
const chestRevealContentEl = document.getElementById("chest-reveal-content");

const quizModalEl = document.getElementById("quiz-modal");
const quizTitleEl = document.getElementById("quiz-modal-title");
const quizPhaseEl = document.getElementById("quiz-modal-phase");
const quizPromptEl = document.getElementById("quiz-modal-prompt");
const quizChoicesEl = document.getElementById("quiz-modal-choices");
const quizMessageEl = document.getElementById("quiz-modal-message");
const quizCloseBtn = document.getElementById("quiz-modal-close");

const ownedUniqueEl = document.getElementById("owned-unique");
const catalogTotalEl = document.getElementById("catalog-total");
const ownedTotalEl = document.getElementById("owned-total");
const slotTabsEl = document.getElementById("inv-slot-tabs");
const ownedOnlyToggle = document.getElementById("owned-only-toggle");
const inspectorEl = document.getElementById("inv-inspector");
const categoriesEl = document.getElementById("inv-categories");

function formatStatBadges(part) {
  return STAT_KEYS.filter((k) => (part[k] ?? 0) !== 0)
    .map((k) => {
      const val = part[k];
      const cls = val > 0 ? "is-pos" : "is-neg";
      const text = val > 0 ? `+${val}` : String(val);
      return `<span class="inv-stat-chip ${cls}">${STAT_LABELS[k]} ${text}</span>`;
    })
    .join("");
}

function updateSummary() {
  const entries = Object.entries(inventory).filter(([, qty]) => qty > 0);
  const uniqueCount = entries.length;
  const totalCount = entries.reduce((sum, [, qty]) => sum + qty, 0);

  if (ownedUniqueEl) ownedUniqueEl.textContent = String(uniqueCount);
  if (catalogTotalEl) catalogTotalEl.textContent = String(ALL_PARTS.length);
  if (ownedTotalEl) ownedTotalEl.textContent = String(totalCount);

  if (chestCountEl) chestCountEl.textContent = String(chests);
  if (openChestBtn) {
    openChestBtn.disabled = opening || chests <= 0;
    openChestBtn.textContent = opening
      ? "Opening…"
      : chests > 0
        ? "Open Chest"
        : "No Chests";
  }
}

function renderSlotTabs() {
  if (!slotTabsEl) return;
  slotTabsEl.innerHTML = "";
  for (const slot of INVENTORY_SLOT_KEYS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `inv-slot-tab ${slot === activeSlot ? "is-active" : ""}`;
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", String(slot === activeSlot));
    if (slot === "special") {
      const ownedCount = ownedSpecialList().length;
      btn.innerHTML = `
        <span>${SLOT_META.special.label}</span>
        <span class="inv-slot-tab-count">${ownedCount}</span>
      `;
    } else {
      const ownedInSlot = CATALOG[slot].filter((p) => (inventory[p.id] || 0) > 0).length;
      btn.innerHTML = `
        <span>${SLOT_META[slot].label}</span>
        <span class="inv-slot-tab-count">${ownedInSlot}/${CATALOG[slot].length}</span>
      `;
    }
    btn.addEventListener("click", () => {
      if (activeSlot === slot) return;
      activeSlot = slot;
      if (slot === "special") {
        selectedSpecialId = ownedSpecialList()[0]?.id || null;
        renderSlotTabs();
        renderGrid();
        renderSpecialInspector(getSpecialById(selectedSpecialId));
        return;
      }
      selectedPartId = `${slot}-balanced-balanced-low`;
      renderSlotTabs();
      renderGrid();
      renderInspector(getPartById(selectedPartId));
    });
    slotTabsEl.appendChild(btn);
  }
}

function renderSpecialInspector(part) {
  if (!inspectorEl) return;
  if (!part) {
    inspectorEl.dataset.cat = "special";
    delete inspectorEl.dataset.grade;
    inspectorEl.classList.add("is-locked");
    inspectorEl.innerHTML = `
      <div class="inv-inspector-main">
        <div class="inv-inspector-title-row">
          <strong>No Specials owned</strong>
          <span class="inv-badge">Special</span>
        </div>
        <p class="inv-special-empty-copy">
          Special Rings only appear here when they are in your Formbar inventory.
          Unbox one as the fourth Blade Chest tier (~1% overall).
        </p>
      </div>
    `;
    return;
  }
  const qty = ownedSpecials[part.id] || 0;
  inspectorEl.dataset.cat = "special";
  delete inspectorEl.dataset.grade;
  inspectorEl.classList.toggle("is-locked", qty <= 0);
  inspectorEl.innerHTML = `
    <div class="inv-inspector-icon">${renderSpecialIconSvg(part)}</div>
    <div class="inv-inspector-main">
      <div class="inv-inspector-title-row">
        <strong>${part.name}</strong>
        <span class="inv-badge" data-grade="special">Special</span>
        <span class="inv-badge">${SLOT_META.special.label}</span>
        <span class="inv-own-pill is-owned">Formbar ×${qty}</span>
      </div>
      <p class="inv-special-empty-copy">${part.description || ""}</p>
    </div>
  `;
}

function renderInspector(part) {
  if (!inspectorEl || !part) return;
  const qty = inventory[part.id] || 0;
  const owned = qty > 0;

  inspectorEl.dataset.cat = part.category;
  inspectorEl.dataset.grade = part.grade;
  inspectorEl.classList.toggle("is-locked", !owned);
  inspectorEl.innerHTML = `
    <div class="inv-inspector-icon">${renderPartIconSvg(part)}</div>
    <div class="inv-inspector-main">
      <div class="inv-inspector-title-row">
        <strong>${part.name}</strong>
        <span class="inv-badge" data-grade="${part.grade}">${part.gradeLabel}</span>
        <span class="inv-badge">${SLOT_META[part.slot].label}</span>
        <span class="inv-badge">${CATEGORY_META[part.category].label} · ${part.focusLabel}</span>
        <span class="inv-own-pill ${owned ? "is-owned" : "is-locked"}">
          ${owned ? `Owned ×${qty}` : "Locked"}
        </span>
      </div>
      <div class="inv-stat-chips">${formatStatBadges(part)}</div>
    </div>
  `;
}

function renderSpecialGrid() {
  if (!categoriesEl) return;
  categoriesEl.innerHTML = "";
  const owned = ownedSpecialList();

  const section = document.createElement("section");
  section.className = "part-cat-section inv-cat-section";
  section.dataset.cat = "special";

  const head = document.createElement("div");
  head.className = "part-cat-head";
  head.innerHTML = `
    <span class="part-cat-title">Formbar Specials</span>
    <span class="inv-cat-count">${owned.length}</span>
  `;
  section.appendChild(head);

  if (!owned.length) {
    const empty = document.createElement("p");
    empty.className = "inv-cat-empty";
    empty.textContent = "No specials in your Formbar inventory yet.";
    section.appendChild(empty);
    categoriesEl.appendChild(section);
    return;
  }

  const grid = document.createElement("div");
  grid.className = "part-grid";

  for (const part of owned) {
    const qty = ownedSpecials[part.id] || 0;
    const tile = document.createElement("button");
    tile.type = "button";
    tile.className = "part-tile inv-tile";
    if (part.id === selectedSpecialId) tile.classList.add("is-selected");
    if (part.id === lastOpenedPartId) tile.classList.add("is-just-opened");
    tile.dataset.partId = part.id;
    tile.dataset.cat = "special";
    tile.style.setProperty("--special-color", part.color);
    tile.setAttribute("aria-label", `${part.name}, Formbar x${qty}`);
    tile.innerHTML = `
      ${renderSpecialIconSvg(part)}
      ${qty > 1 ? `<span class="part-tile-qty">×${qty}</span>` : ""}
    `;
    tile.addEventListener("click", () => {
      selectedSpecialId = part.id;
      renderSpecialInspector(part);
      for (const el of categoriesEl.querySelectorAll(".inv-tile.is-selected")) {
        el.classList.remove("is-selected");
      }
      tile.classList.add("is-selected");
    });
    tile.addEventListener("mouseenter", () => {
      renderSpecialInspector(part);
    });
    grid.appendChild(tile);
  }

  section.appendChild(grid);
  categoriesEl.appendChild(section);
}

function renderGrid() {
  if (!categoriesEl) return;
  if (activeSlot === "special") {
    renderSpecialGrid();
    return;
  }
  const slotParts = CATALOG[activeSlot];
  categoriesEl.innerHTML = "";

  for (const category of CATEGORY_KEYS) {
    const catParts = slotParts
      .filter((p) => p.category === category)
      .sort((a, b) => a.gradeOrder - b.gradeOrder || a.focusIndex - b.focusIndex);

    const visibleParts = ownedOnly
      ? catParts.filter((p) => (inventory[p.id] || 0) > 0)
      : catParts;

    const section = document.createElement("section");
    section.className = "part-cat-section inv-cat-section";
    section.dataset.cat = category;

    const ownedCatCount = catParts.filter((p) => (inventory[p.id] || 0) > 0).length;
    const head = document.createElement("div");
    head.className = "part-cat-head";
    head.innerHTML = `
      <span class="part-cat-title">${CATEGORY_META[category].label}</span>
      <span class="inv-cat-count">${ownedCatCount}/${catParts.length}</span>
    `;

    section.appendChild(head);

    if (!ownedOnly) {
      const colHints = document.createElement("div");
      colHints.className = "part-col-hints";
      for (const hint of CATEGORY_COL_HINTS[category]) {
        const span = document.createElement("span");
        span.textContent = hint;
        colHints.appendChild(span);
      }
      section.appendChild(colHints);
    }

    if (!visibleParts.length) {
      const empty = document.createElement("p");
      empty.className = "inv-cat-empty";
      empty.textContent = "No parts owned in this category yet.";
      section.appendChild(empty);
      categoriesEl.appendChild(section);
      continue;
    }

    const grid = document.createElement("div");
    grid.className = "part-grid";

    for (const part of visibleParts) {
      const qty = inventory[part.id] || 0;
      const owned = qty > 0;

      const tile = document.createElement("button");
      tile.type = "button";
      tile.className = "part-tile inv-tile";
      if (!owned) tile.classList.add("is-locked");
      if (part.id === selectedPartId) tile.classList.add("is-selected");
      if (part.id === lastOpenedPartId) tile.classList.add("is-just-opened");

      tile.dataset.partId = part.id;
      tile.dataset.cat = part.category;
      tile.dataset.grade = part.grade;
      tile.setAttribute(
        "aria-label",
        `${part.name} — ${part.gradeLabel} grade, ${owned ? `owned x${qty}` : "locked"}`
      );
      tile.innerHTML = `
        ${renderPartIconSvg(part)}
        <span class="part-tile-tier">${part.gradeShort}</span>
        ${qty > 1 ? `<span class="part-tile-qty">×${qty}</span>` : ""}
      `;
      tile.addEventListener("click", () => {
        selectedPartId = part.id;
        renderInspector(part);
        for (const el of categoriesEl.querySelectorAll(".inv-tile.is-selected")) {
          el.classList.remove("is-selected");
        }
        tile.classList.add("is-selected");
      });
      tile.addEventListener("mouseenter", () => {
        renderInspector(part);
      });
      grid.appendChild(tile);
    }

    section.appendChild(grid);
    categoriesEl.appendChild(section);
  }
}

function renderReveal(part, quantity, isDuplicate) {
  if (!chestRevealEl || !chestRevealEmptyEl || !chestRevealContentEl) return;

  chestRevealEmptyEl.hidden = true;
  chestRevealContentEl.hidden = false;
  chestRevealEl.dataset.grade = part.grade;
  chestRevealEl.dataset.cat = part.category;
  chestRevealEl.classList.remove("is-pop");
  // Trigger CSS animation restart
  void chestRevealEl.offsetWidth;
  chestRevealEl.classList.add("is-pop");

  chestRevealContentEl.innerHTML = `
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
  if (!chestRevealEl || !chestRevealEmptyEl || !chestRevealContentEl) return;

  chestRevealEmptyEl.hidden = true;
  chestRevealContentEl.hidden = false;
  chestRevealEl.dataset.grade = "special";
  chestRevealEl.dataset.cat = "special";
  chestRevealEl.classList.remove("is-pop");
  void chestRevealEl.offsetWidth;
  chestRevealEl.classList.add("is-pop");

  chestRevealContentEl.innerHTML = `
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

function escapeText(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function gradeLabel(grade) {
  if (!grade) return "";
  return String(grade).charAt(0).toUpperCase() + String(grade).slice(1);
}

function applyChestReward(data) {
  if (typeof data.chestsRemaining === "number") {
    chests = data.chestsRemaining;
  }
  if (!data.item?.id) return;

  if (data.kind === "special" || data.item.slot === "special") {
    const special = getSpecialById(data.item.id);
    if (!special) return;
    ownedSpecials[special.id] = data.quantity;
    lastOpenedPartId = special.id;
    activeSlot = "special";
    selectedSpecialId = special.id;
    renderSpecialReveal(special, data.quantity, data.isDuplicate);
    renderSlotTabs();
    renderGrid();
    renderSpecialInspector(special);
    return;
  }

  const part = getPartById(data.item.id);
  if (!part) return;
  inventory[part.id] = data.quantity;
  lastOpenedPartId = part.id;
  activeSlot = part.slot;
  selectedPartId = part.id;
  renderReveal(part, data.quantity, data.isDuplicate);
  renderSlotTabs();
  renderGrid();
  renderInspector(part);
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
    quizMessageEl.hidden = !data.message;
    quizMessageEl.textContent = data.message || "";
    quizMessageEl.dataset.kind = data.correct ? "ok" : "";
  }

  const phase = data.phase || "unlock";
  if (quizTitleEl) {
    quizTitleEl.textContent =
      phase === "special"
        ? "Special Challenge"
        : phase === "upgrade"
          ? "Upgrade Challenge"
          : "Chest Challenge";
  }
  if (quizPhaseEl) {
    if (phase === "special") {
      quizPhaseEl.textContent = "Fourth tier · Special Ring · chest already consumed";
    } else if (phase === "upgrade") {
      quizPhaseEl.textContent = `Upgrade to ${gradeLabel(data.targetGrade)} · chest already consumed`;
    } else {
      quizPhaseEl.textContent = "Unlock · chest already consumed";
    }
  }

  const prompt = data.question?.prompt || "";
  if (quizPromptEl) quizPromptEl.textContent = prompt;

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
  if (!quizSessionId || opening) return;
  opening = true;
  updateSummary();
  for (const btn of quizChoicesEl?.querySelectorAll("button") || []) {
    btn.disabled = true;
  }

  try {
    const res = await fetch("/api/chests/open/answer", {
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

    if (typeof data.chestsRemaining === "number") {
      chests = data.chestsRemaining;
    }

    if (data.failed) {
      showQuizTerminal(
        data.message || "Incorrect — the Blade Chest was discarded.",
        "error"
      );
      return;
    }

    if (data.done) {
      applyChestReward(data);
      closeQuizModal();
      return;
    }

    showQuizQuestion(data);
  } catch (err) {
    if (chestErrorEl) {
      chestErrorEl.textContent = err.message || "Failed to submit answer.";
      chestErrorEl.hidden = false;
    }
    closeQuizModal();
  } finally {
    opening = false;
    updateSummary();
  }
}

async function handleOpenChest() {
  if (opening || chests <= 0) return;
  opening = true;
  if (chestErrorEl) {
    chestErrorEl.hidden = true;
    chestErrorEl.textContent = "";
  }
  updateSummary();

  try {
    const res = await fetch("/api/chests/open/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    const data = await res.json();
    if (res.status === 401) {
      window.location.href = "/login";
      return;
    }
    if (!res.ok || !data.ok) {
      if (typeof data.chestsRemaining === "number") {
        chests = data.chestsRemaining;
      }
      throw new Error(data.error || "Could not open chest.");
    }

    if (typeof data.chestsRemaining === "number") {
      chests = data.chestsRemaining;
    }

    if (data.done) {
      applyChestReward(data);
      return;
    }

    showQuizQuestion(data);
  } catch (err) {
    if (chestErrorEl) {
      chestErrorEl.textContent = err.message || "Failed to open chest.";
      chestErrorEl.hidden = false;
    }
  } finally {
    opening = false;
    updateSummary();
  }
}

openChestBtn?.addEventListener("click", handleOpenChest);
quizCloseBtn?.addEventListener("click", closeQuizModal);
quizModalEl?.querySelector("[data-quiz-dismiss]")?.addEventListener("click", () => {
  if (quizCloseBtn && !quizCloseBtn.hidden) closeQuizModal();
});

ownedOnlyToggle?.addEventListener("change", () => {
  ownedOnly = Boolean(ownedOnlyToggle.checked);
  renderGrid();
});

updateSummary();
if (activeSlot === "special") {
  selectedSpecialId = ownedSpecialList()[0]?.id || null;
}
renderSlotTabs();
renderGrid();
if (activeSlot === "special") {
  renderSpecialInspector(getSpecialById(selectedSpecialId));
} else {
  renderInspector(getPartById(selectedPartId) || CATALOG.layer[0]);
}
