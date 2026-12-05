/* Fanal panel. One webview that adapts its size to its state:
   a slim 11px notch lip with mini status dots at rest, a compact context-rich
   alert strip when something needs attention, and the full list or scroll-safe
   settings sheet on hover/click. */

const invoke = (command, args = {}) =>
  window.__TAURI_INTERNALS__.invoke(command, args);

const MARK_FOR = { "claude-code": "claude", "claude-desktop": "claude" };

// Marks whose SVG background is pure white; gently toned in dark theme.
const LIGHT_TILE_MARKS = new Set([
  "codex",
  "kimi",
  "kimi-code",
  "gemini",
  "kiro",
  "qoder",
  "antigravity",
  "devin",
]);

// CLI agents get a subtle `>_` corner badge so Claude Code vs Claude Desktop
// and Kimi Code vs Kimi are instantly distinguishable.
const CLI_AGENTS = new Set(["claude-code", "kimi-code", "opencode", "gemini"]);

const NAMES = {
  "claude-code": "Claude Code",
  "claude-desktop": "Claude Desktop",
  cursor: "Cursor",
  "deepseek-harness": "DeepSeek Harness",
  codex: "Codex",
  kimi: "Kimi",
  "kimi-code": "Kimi Code",
  gemini: "Gemini",
  trae: "Trae",
  kiro: "Kiro",
  qoder: "Qoder",
  antigravity: "Antigravity",
  opencode: "OpenCode",
  devin: "Devin",
};

const COPY = {
  en: {
    settings: "Settings",
    back: "Back",
    saved: "Saved",
    language: "Language",
    appearance: "Appearance",
    position: "Notch position",
    left: "Left",
    center: "Center",
    right: "Right",
    behavior: "Behavior",
    dark: "Dark",
    light: "Light",
    system: "System",
    en: "English",
    zh: "中文",
    alert: "Auto-open when attention is needed",
    sound: "Subtle alert chime",
    maximize: "Maximize window when opening",
    autostart: "Launch at login",
    connected: "Watched agents",
    onlyInstalled: "Installed only",
    enableAll: "Enable all",
    openHooks: "Open hooks folder",
    open: "Open",
    settingsLabel: "Settings",
    muteLabel: "Do Not Disturb",
    unmuteLabel: "Resume alerts",
    waitingReason: "Needs confirmation",
    doneReason: "Task finished",
    sumWaiting: "waiting",
    sumRunning: "running",
    sumIdle: "idle",
    sumStopped: "All closed",
    sumMuted: "Muted",
    emptyTitle: "No enabled agents detected on this machine.",
    openSettings: "Choose agents",
    openFailed: "No window found to focus",
    dismissLabel: "Dismiss",
  },
  zh: {
    settings: "设置",
    back: "返回",
    saved: "已保存",
    language: "语言",
    appearance: "外观",
    position: "刘海位置",
    left: "靠左",
    center: "居中",
    right: "靠右",
    behavior: "行为与提醒",
    dark: "深色",
    light: "浅色",
    system: "跟随系统",
    en: "English",
    zh: "中文",
    alert: "有情况自动弹出",
    sound: "状态变化提示音",
    maximize: "打开时最大化窗口",
    autostart: "开机自动启动",
    connected: "监视的 Agent",
    onlyInstalled: "仅已安装",
    enableAll: "全部开启",
    openHooks: "打开 Hook 目录",
    open: "打开",
    settingsLabel: "设置",
    muteLabel: "开启勿扰模式",
    unmuteLabel: "关闭勿扰模式",
    waitingReason: "等待确认",
    doneReason: "任务已完成",
    sumWaiting: "等待",
    sumRunning: "运行",
    sumIdle: "空闲",
    sumStopped: "全部已关闭",
    sumMuted: "已静音",
    emptyTitle: "本机未检测到已启用的 Agent。",
    openSettings: "去设置选择",
    openFailed: "未找到可聚焦窗口",
    dismissLabel: "忽略",
  },
};

const panel = document.getElementById("panel");
const lip = document.getElementById("lip");
const lipDots = document.getElementById("lip-dots");
const list = document.getElementById("list");
const quiet = document.getElementById("quiet");
const emptyBox = document.getElementById("empty");
const summaryBox = document.getElementById("summary");
const toastBox = document.getElementById("toast");
const muteBtn = document.getElementById("mute");
const gearBtn = document.getElementById("gear");
const savedBadge = document.getElementById("saved-badge");
const grid = document.getElementById("grid");
const themeBox = document.getElementById("theme");
const languageBox = document.getElementById("language");
const positionBox = document.getElementById("position");

const HOVER_WIDTH = 340;
const ALERT_WIDTH = 336;
const LIP_WIDTH = 144;
const HOVER_INTENT_MS = 165;
const LEAVE_GRACE_MS = 145;

let board = null;
let hover = false;
const systemLang = navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en";
let lang = systemLang;
let enterTimer = 0;
let leaveTimer = 0;
let savedTimer = 0;
let toastTimer = 0;

// Track previous lamps so we detect Green -> Yellow/Grey completion and new Red
// confirmations without double-firing.
let seen = null;
const justStopped = new Set();
const installedIds = new Set();

const t = (key) => COPY[lang][key] || COPY.en[key] || key;

function applyCopy() {
  document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
  document.querySelectorAll("[data-i18n]").forEach((node) => {
    node.textContent = t(node.dataset.i18n);
  });
  gearBtn.setAttribute("aria-label", t("settingsLabel"));
  gearBtn.title = t("settingsLabel");
  const muted = Boolean(board && board.settings && board.settings.muted);
  muteBtn.classList.toggle("active", muted);
  const muteTitle = muted ? t("unmuteLabel") : t("muteLabel");
  muteBtn.setAttribute("aria-label", muteTitle);
  muteBtn.title = muteTitle;
}

function resolvedTheme() {
  if (!board) return "dark";
  if (board.settings.theme === "system") {
    return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  return board.settings.theme;
}

function resolvedLang() {
  if (!board || !board.settings.language || board.settings.language === "system") {
    return systemLang;
  }
  return board.settings.language;
}

let audioCtx = null;
function playChime(kind) {
  if (!board || !board.settings.sound_on_attention || board.settings.muted) return;
  try {
    const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextCtor) return;
    if (!audioCtx) audioCtx = new AudioContextCtor();
    if (audioCtx.state === "suspended") audioCtx.resume();
    const now = audioCtx.currentTime;

    const note = (freq, start, duration, peak) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(peak, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(start);
      osc.stop(start + duration + 0.02);
    };

    if (kind === "red") {
      note(587.33, now, 0.14, 0.055);
      note(880.0, now + 0.11, 0.22, 0.06);
    } else {
      note(523.25, now, 0.2, 0.045);
    }
  } catch (_) {
    // Ignore autoplay or audio device failures silently.
  }
}

function formatElapsed(updatedAtMs) {
  if (!updatedAtMs) return "";
  const deltaSec = Math.max(0, Math.floor((Date.now() - updatedAtMs) / 1000));
  if (deltaSec < 60) return deltaSec < 10 ? "<1m" : `${deltaSec}s`;
  const mins = Math.floor(deltaSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`;
}

function noteChanges() {
  const next = {};
  let newRed = false;
  let newStopped = false;
  if (Array.isArray(board.installed)) {
    installedIds.clear();
    board.installed.forEach((id) => installedIds.add(id));
  }
  board.agents.forEach((agent) => {
    next[agent.id] = agent.lamp;
    if (agent.lamp !== "grey" || agent.from_session) {
      installedIds.add(agent.id);
    }
    if (seen) {
      if (seen[agent.id] !== "red" && agent.lamp === "red") {
        newRed = true;
      }
      if (!hover && seen[agent.id] === "green" && (agent.lamp === "yellow" || agent.lamp === "grey")) {
        justStopped.add(agent.id);
        newStopped = true;
      }
    }
    if (agent.lamp === "green" || agent.lamp === "red") justStopped.delete(agent.id);
  });
  seen = next;
  if (newRed) playChime("red");
  else if (newStopped) playChime("done");
}

function needsAttention() {
  return board.agents.some((agent) => agent.lamp === "red" || justStopped.has(agent.id));
}

function view() {
  if (panel.dataset.page === "settings") return "hover";
  if (hover) return "hover";
  if (
    needsAttention() &&
    board.settings.alert_on_attention &&
    !board.settings.muted
  ) {
    return "alert";
  }
  return "idle";
}

function renderLip(activeAgents) {
  lipDots.replaceChildren();
  const muted = Boolean(board.settings.muted);
  if (activeAgents.length === 0) {
    const sleep = document.createElement("span");
    sleep.className = muted ? "lip-dot sleep muted" : "lip-dot sleep";
    lipDots.appendChild(sleep);
    return;
  }
  // Show up to 5 crisp mini-lamps sorted by urgency (Red > Green > Yellow).
  const order = { red: 0, green: 1, yellow: 2 };
  const sorted = [...activeAgents]
    .sort((a, b) => (order[a.lamp] ?? 9) - (order[b.lamp] ?? 9))
    .slice(0, 5);
  sorted.forEach((agent) => {
    const dot = document.createElement("span");
    const tone = { red: "need", green: "go", yellow: "idle" }[agent.lamp] || "sleep";
    dot.className = muted ? `lip-dot ${tone} muted` : `lip-dot ${tone}`;
    lipDots.appendChild(dot);
  });
}

function renderSummary() {
  summaryBox.replaceChildren();
  const sev = board.severity;
  const muted = Boolean(board.settings.muted);

  const items = [];
  if (sev.attention > 0) items.push(["need", `${sev.attention} ${t("sumWaiting")}`]);
  if (sev.running > 0) items.push(["go", `${sev.running} ${t("sumRunning")}`]);
  if (sev.idle > 0) items.push(["idle", `${sev.idle} ${t("sumIdle")}`]);

  if (items.length === 0) {
    const span = document.createElement("span");
    span.className = "sum-item";
    const dot = document.createElement("span");
    dot.className = "sum-dot off";
    span.append(dot, document.createTextNode(muted ? t("sumMuted") : t("sumStopped")));
    summaryBox.appendChild(span);
    return;
  }

  items.slice(0, 3).forEach(([tone, label]) => {
    const span = document.createElement("span");
    span.className = "sum-item";
    const dot = document.createElement("span");
    dot.className = `sum-dot ${tone}`;
    span.append(dot, document.createTextNode(label));
    summaryBox.appendChild(span);
  });
}

function showToast(message) {
  clearTimeout(toastTimer);
  toastBox.textContent = message;
  toastBox.hidden = false;
  summaryBox.hidden = true;
  toastTimer = setTimeout(() => {
    toastBox.hidden = true;
    summaryBox.hidden = false;
  }, 2400);
}

function showSaved() {
  clearTimeout(savedTimer);
  savedBadge.classList.add("show");
  savedTimer = setTimeout(() => {
    savedBadge.classList.remove("show");
  }, 1400);
}

let svgSeq = 0;
function svgMarkup(id) {
  const raw = MARKS[MARK_FOR[id] || id] || "";
  if (!raw || !raw.includes('id="')) return raw;
  const suffix = `-${++svgSeq}`;
  return raw
    .replace(/\bid="([^"]+)"/g, (_, name) => `id="${name}${suffix}"`)
    .replace(/url\(#([^)]+)\)/g, (_, name) => `url(#${name}${suffix})`);
}

function mark(id) {
  const wrap = document.createElement("span");
  wrap.className = "mark-wrap";
  const node = document.createElement("span");
  node.className = LIGHT_TILE_MARKS.has(id) ? "mark light-tile" : "mark";
  node.innerHTML = svgMarkup(id);
  wrap.appendChild(node);
  if (CLI_AGENTS.has(id)) {
    const badge = document.createElement("span");
    badge.className = "cli-badge";
    badge.textContent = ">_";
    wrap.appendChild(badge);
  }
  return wrap;
}

function bulb(lamp) {
  const tone = { green: "go", yellow: "idle", red: "need", grey: "off" }[lamp] || "off";
  const node = document.createElement("span");
  node.className = "bulb " + tone;
  return node;
}

async function triggerOpen(id) {
  try {
    await invoke("open_agent", { id });
  } catch (_) {
    showToast(t("openFailed"));
  }
}

function row(agent, popped, isAlertView) {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.agentId = agent.id;
  const tone = { green: "go", yellow: "idle", red: "need", grey: "stop" }[agent.lamp] || "stop";
  button.className = popped ? `row ${tone} pop` : `row ${tone}`;

  const text = document.createElement("span");
  text.className = "text";

  const nameLine = document.createElement("span");
  nameLine.className = "name-line";
  const name = document.createElement("span");
  name.className = "name";
  name.textContent = NAMES[agent.id] || agent.id;
  nameLine.appendChild(name);

  if (agent.instances > 1 && agent.lamp !== "grey") {
    const pill = document.createElement("span");
    pill.className = "count-pill";
    pill.textContent = `×${agent.instances}`;
    nameLine.appendChild(pill);
  }
  text.appendChild(nameLine);

  // Build compact second line: project/file subject + elapsed duration (or alert reason).
  const subParts = [];
  if (agent.detail) subParts.push(agent.detail);
  else if (isAlertView && popped) {
    subParts.push(agent.lamp === "red" ? t("waitingReason") : t("doneReason"));
  }
  const elapsed =
    agent.lamp === "green" || agent.lamp === "red"
      ? formatElapsed(agent.updated_at_ms)
      : "";

  if (subParts.length > 0 || elapsed) {
    const meta = document.createElement("span");
    meta.className = "meta";
    if (subParts.length > 0) {
      const sub = document.createElement("span");
      sub.className = "sub";
      sub.textContent = subParts.join(" ");
      meta.appendChild(sub);
    }
    if (elapsed) {
      const time = document.createElement("span");
      time.className = "elapsed";
      time.textContent = elapsed;
      meta.appendChild(time);
    }
    text.appendChild(meta);
  }

  const side = document.createElement("span");
  side.className = "side";
  if (agent.lamp === "red") {
    const open = document.createElement("span");
    open.className = "open";
    open.textContent = t("open");
    side.appendChild(open);
  } else if (popped) {
    const dismiss = document.createElement("span");
    dismiss.className = "dismiss";
    dismiss.setAttribute("role", "button");
    dismiss.setAttribute("aria-label", t("dismissLabel"));
    dismiss.textContent = "×";
    dismiss.addEventListener("click", (event) => {
      event.stopPropagation();
      justStopped.delete(agent.id);
      render();
    });
    side.appendChild(dismiss);
  }
  side.appendChild(bulb(agent.lamp));

  button.append(mark(agent.id), text, side);
  button.addEventListener("click", () => triggerOpen(agent.id));
  return button;
}

function render() {
  if (!board) return;
  lang = resolvedLang();
  const theme = resolvedTheme();
  const nextView = view();

  applyCopy();
  panel.dataset.theme = theme;
  panel.dataset.view = nextView;
  panel.dataset.severity = board.severity ? board.severity.lamp : "grey";
  document.documentElement.dataset.theme = theme;

  const attention = board.agents.filter(
    (agent) => agent.lamp === "red" || justStopped.has(agent.id),
  );
  const attentionIds = new Set(attention.map((agent) => agent.id));

  // Grey without `from_session` means not installed; kept out of main list.
  const present = board.agents.filter(
    (agent) => agent.lamp !== "grey" || agent.from_session || justStopped.has(agent.id),
  );
  const active = present.filter(
    (agent) =>
      (agent.lamp === "green" || agent.lamp === "yellow") && !attentionIds.has(agent.id),
  );
  // Order green (working) ahead of yellow (idle) for clear scanning.
  active.sort((a, b) => (a.lamp === "green" ? 0 : 1) - (b.lamp === "green" ? 0 : 1));
  const stopped = present.filter(
    (agent) => agent.lamp === "grey" && !justStopped.has(agent.id),
  );

  const allActiveForLip = attention.concat(active).filter((a) => a.lamp !== "grey");
  renderLip(allActiveForLip);

  const isAlert = nextView === "alert";
  list.replaceChildren();
  attention
    .concat(active)
    .forEach((agent) => list.appendChild(row(agent, attentionIds.has(agent.id), isAlert)));

  quiet.replaceChildren();
  stopped.forEach((agent) => quiet.appendChild(row(agent, false, false)));

  const hasActive = attention.length + active.length > 0;
  const hasStopped = stopped.length > 0;
  emptyBox.hidden = hasActive || hasStopped;
  document.getElementById("rule").hidden = !(hasActive && hasStopped);

  renderSummary();
  fit();
}

function panelWidth() {
  const current = panel.dataset.view;
  if (current === "hover") return HOVER_WIDTH;
  if (current === "alert") return ALERT_WIDTH;
  return LIP_WIDTH;
}

// Measure `#panel` at the width the window is about to become, then clear it.
// Keep `#sheet` hidden until `fit_panel` resolves so no scrollbar ever flashes.
let fitFrame = 0;
function fit() {
  const frame = ++fitFrame;
  const width = panelWidth();
  const entering = panel.dataset.seenView !== panel.dataset.view;
  if (entering) delete panel.dataset.settled;
  requestAnimationFrame(() => {
    if (frame !== fitFrame) return;
    panel.style.width = width + "px";
    const height = Math.max(11, Math.ceil(panel.offsetHeight));
    panel.style.width = "";
    const key = width + "x" + height;
    if (!entering && panel.dataset.fit === key && panel.dataset.settled === "1") return;
    panel.dataset.fit = key;
    invoke("fit_panel", { width, height }).then(() => {
      if (frame !== fitFrame) return;
      panel.dataset.seenView = panel.dataset.view;
      panel.dataset.settled = "1";
    });
  });
}

let saveSeq = 0;
let savingCount = 0;
async function persistSettings() {
  if (!board) return;
  const ticket = ++saveSeq;
  savingCount += 1;
  try {
    await invoke("save_settings", { settings: board.settings });
    if (ticket === saveSeq) showSaved();
  } catch (error) {
    console.error(error);
  } finally {
    savingCount = Math.max(0, savingCount - 1);
  }
}

function segment(box, items, current, apply) {
  box.replaceChildren();
  items.forEach(({ value, labelKey }) => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.value = value;
    button.textContent = t(labelKey);
    button.className = current === value ? "on" : "";
    button.addEventListener("click", () => {
      apply(value);
      renderSettings();
      render();
      persistSettings();
    });
    box.appendChild(button);
  });
}

function renderSettings() {
  if (!board) return;
  segment(
    languageBox,
    [
      { value: "en", labelKey: "en" },
      { value: "zh", labelKey: "zh" },
      { value: "system", labelKey: "system" },
    ],
    board.settings.language || "system",
    (value) => {
      board.settings.language = value;
    },
  );
  segment(
    themeBox,
    [
      { value: "dark", labelKey: "dark" },
      { value: "light", labelKey: "light" },
      { value: "system", labelKey: "system" },
    ],
    board.settings.theme,
    (value) => {
      board.settings.theme = value;
    },
  );
  segment(
    positionBox,
    [
      { value: "left", labelKey: "left" },
      { value: "center", labelKey: "center" },
      { value: "right", labelKey: "right" },
    ],
    board.settings.notch_position || "center",
    (value) => {
      board.settings.notch_position = value;
    },
  );

  document.getElementById("alert").checked = Boolean(board.settings.alert_on_attention);
  document.getElementById("sound").checked = Boolean(board.settings.sound_on_attention);
  document.getElementById("maximize").checked = Boolean(board.settings.maximize_on_open);
  document.getElementById("autostart").checked = Boolean(board.autostart);

  grid.replaceChildren();
  board.settings.agents.forEach((agent) => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = agent.enabled ? "agent-chip on" : "agent-chip";
    chip.setAttribute("aria-pressed", String(agent.enabled));

    const icon = document.createElement("span");
    icon.className = "chip-mark";
    icon.innerHTML = svgMarkup(agent.id);

    const name = document.createElement("span");
    name.className = "chip-name";
    name.textContent = NAMES[agent.id] || agent.id;

    chip.append(icon, name);

    if (installedIds.has(agent.id)) {
      const inst = document.createElement("span");
      inst.className = "chip-inst";
      chip.appendChild(inst);
    }

    chip.addEventListener("click", () => {
      agent.enabled = !agent.enabled;
      chip.className = agent.enabled ? "agent-chip on" : "agent-chip";
      chip.setAttribute("aria-pressed", String(agent.enabled));
      persistSettings();
    });
    grid.appendChild(chip);
  });
}

function receiveBoard(next) {
  if (!next) return;
  const inSettings = panel.dataset.page === "settings";
  if (savingCount > 0 && board) {
    // Only protect against stale snapshots while an auto-save IPC is in flight.
    next.settings = board.settings;
  }
  board = next;
  noteChanges();
  if (inSettings) renderSettings();
  render();
}

async function refresh() {
  try {
    const next = await invoke("snapshot");
    receiveBoard(next);
  } catch (error) {
    console.error(error);
  }
}

function openSettingsPage() {
  clearTimeout(enterTimer);
  clearTimeout(leaveTimer);
  hover = true;
  justStopped.clear();
  panel.dataset.page = "settings";
  renderSettings();
  render();
}

function closeSettingsPage() {
  panel.dataset.page = "agents";
  render();
}

function collapse() {
  clearTimeout(enterTimer);
  clearTimeout(leaveTimer);
  hover = false;
  panel.dataset.page = "agents";
  render();
}

// ---------- Wire Controls ----------

gearBtn.addEventListener("click", openSettingsPage);
document.getElementById("empty-open").addEventListener("click", openSettingsPage);
document.getElementById("back").addEventListener("click", closeSettingsPage);

muteBtn.addEventListener("click", async () => {
  if (!board) return;
  const nextMuted = !board.settings.muted;
  board.settings.muted = nextMuted;
  render();
  try {
    await invoke("set_muted", { muted: nextMuted });
  } catch (error) {
    console.error(error);
  }
});

document.getElementById("alert").addEventListener("change", (e) => {
  if (!board) return;
  board.settings.alert_on_attention = e.target.checked;
  persistSettings();
});

document.getElementById("sound").addEventListener("change", (e) => {
  if (!board) return;
  board.settings.sound_on_attention = e.target.checked;
  persistSettings();
  if (e.target.checked) playChime("done");
});

document.getElementById("maximize").addEventListener("change", (e) => {
  if (!board) return;
  board.settings.maximize_on_open = e.target.checked;
  persistSettings();
});

document.getElementById("autostart").addEventListener("change", async (e) => {
  if (!board) return;
  const input = e.target;
  const enabled = input.checked;
  board.autostart = enabled;
  input.disabled = true;
  try {
    await invoke("set_autostart", { enabled });
    showSaved();
  } catch (error) {
    input.checked = !enabled;
    board.autostart = !enabled;
    console.error(error);
  } finally {
    input.disabled = false;
  }
});

document.getElementById("pick-installed").addEventListener("click", () => {
  if (!board || installedIds.size === 0) return;
  board.settings.agents.forEach((agent) => {
    agent.enabled = installedIds.has(agent.id);
  });
  renderSettings();
  persistSettings();
});

document.getElementById("pick-all").addEventListener("click", () => {
  if (!board) return;
  board.settings.agents.forEach((agent) => {
    agent.enabled = true;
  });
  renderSettings();
  persistSettings();
});

document.getElementById("hooks-btn").addEventListener("click", () => {
  invoke("open_hooks_folder").catch((error) => console.error(error));
});

// ---------- Hover Intent, Click Open & Forgiving Collapse ----------

lip.addEventListener("click", () => {
  clearTimeout(enterTimer);
  clearTimeout(leaveTimer);
  hover = true;
  justStopped.clear();
  render();
});

panel.addEventListener("pointerenter", () => {
  clearTimeout(leaveTimer);
  if (hover) return;
  const delay = panel.dataset.view === "idle" ? HOVER_INTENT_MS : 0;
  clearTimeout(enterTimer);
  enterTimer = setTimeout(() => {
    hover = true;
    justStopped.clear();
    render();
  }, delay);
});

panel.addEventListener("pointerleave", () => {
  clearTimeout(enterTimer);
  // Never discard or collapse Settings just because the pointer brushed the edge.
  if (panel.dataset.page === "settings") return;
  clearTimeout(leaveTimer);
  leaveTimer = setTimeout(() => {
    collapse();
  }, LEAVE_GRACE_MS);
});

// Keyboard shortcuts while the panel is open.
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    if (panel.dataset.page === "settings") {
      closeSettingsPage();
    } else if (hover) {
      collapse();
    }
    return;
  }
  if (!hover || panel.dataset.page === "settings") return;

  const rows = Array.from(document.querySelectorAll("#list .row, #quiet .row"));
  if (rows.length === 0) return;

  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const index = rows.indexOf(document.activeElement);
    const delta = event.key === "ArrowDown" ? 1 : -1;
    const next = index === -1 ? (delta > 0 ? 0 : rows.length - 1) : (index + delta + rows.length) % rows.length;
    rows[next].focus();
    return;
  }

  if (event.key >= "1" && event.key <= "9") {
    const target = rows[Number(event.key) - 1];
    if (target && target.dataset.agentId) {
      event.preventDefault();
      triggerOpen(target.dataset.agentId);
    }
  }
});

// ---------- Backend Bridge Hooks ----------

window.__fanalBoard = (next) => receiveBoard(next);

window.__fanalToggle = () => {
  if (hover) {
    collapse();
  } else {
    clearTimeout(enterTimer);
    clearTimeout(leaveTimer);
    hover = true;
    justStopped.clear();
    panel.dataset.page = "agents";
    render();
  }
};

window.__fanalOpenSettings = () => openSettingsPage();

window.__fanalFocus = (focused) => {
  if (focused) {
    clearTimeout(leaveTimer);
    return;
  }
  clearTimeout(leaveTimer);
  leaveTimer = setTimeout(() => {
    if (!document.hasFocus()) collapse();
  }, 110);
};

window.matchMedia("(prefers-color-scheme: light)").addEventListener("change", render);

applyCopy();
refresh();
// Keep elapsed duration counters fresh even when backend state is unchanged.
setInterval(() => {
  if (board && (panel.dataset.view === "hover" || panel.dataset.view === "alert")) {
    render();
  }
}, 15000);
