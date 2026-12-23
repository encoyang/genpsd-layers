const MAX_BYTES = 20 * 1024 * 1024;
const POLL_MS = 4000;
const HISTORY_KEY = "genpsd_projects_v1";
const HISTORY_MAX = 40;
const THEME_KEY = "genpsd_theme";
const API_KEY_STORAGE = "genpsd_api_key";

/** Move legacy holdcool_* keys once so existing local data still works. */
(function migrateLegacyStorage() {
  const pairs = [
    ["holdcool_projects_v1", HISTORY_KEY],
    ["holdcool_theme", THEME_KEY],
    ["holdcool_genpsd_key", API_KEY_STORAGE],
  ];
  try {
    for (const [from, to] of pairs) {
      if (localStorage.getItem(to) != null) continue;
      const value = localStorage.getItem(from);
      if (value == null) continue;
      localStorage.setItem(to, value);
      localStorage.removeItem(from);
    }
  } catch (_) {
    /* ignore quota / private mode */
  }
})();

const els = {
  hero: document.getElementById("hero"),
  result: document.getElementById("result"),
  drop: document.getElementById("dropzone"),
  file: document.getElementById("file-input"),
  dropLabel: document.getElementById("drop-label"),
  thumb: document.getElementById("thumb"),
  target: document.getElementById("target-layers"),
  start: document.getElementById("btn-start"),
  again: document.getElementById("btn-again"),
  stop: document.getElementById("btn-stop"),
  navNew: document.getElementById("nav-new"),
  logoHome: document.getElementById("logo-home"),
  projectList: document.getElementById("project-list"),
  projectEmpty: document.getElementById("project-empty"),
  topbarTitle: document.getElementById("topbar-title"),
  status: document.getElementById("status"),
  statusFill: document.getElementById("status-fill"),
  statusText: document.getElementById("status-text"),
  statusResult: document.getElementById("status-result"),
  statusFillResult: document.getElementById("status-fill-result"),
  statusTextResult: document.getElementById("status-text-result"),
  error: document.getElementById("error"),
  errorResult: document.getElementById("error-result"),
  stage: document.getElementById("stage"),
  stageEmpty: document.getElementById("stage-empty"),
  stack: document.getElementById("stack"),
  layerList: document.getElementById("layer-list"),
  zip: document.getElementById("btn-zip"),
  btnTheme: document.getElementById("btn-theme"),
  themeLabel: document.getElementById("theme-label"),
  btnKey: document.getElementById("btn-key"),
  keyModal: document.getElementById("key-modal"),
  keyInput: document.getElementById("key-input"),
  keyHint: document.getElementById("key-hint"),
  keyError: document.getElementById("key-error"),
  keySave: document.getElementById("key-save"),
  keyCancel: document.getElementById("key-cancel"),
  keyClose: document.getElementById("key-modal-close"),
};

/** @type {File | null} */
let selectedFile = null;
/** @type {string | null} */
let thumbObjectUrl = null;
/** @type {string | null} data URL of the user's upload for sidebar history */
let pendingUploadThumb = null;
/** @type {string | null} */
let projectId = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let pollTimer = null;
/** @type {AbortController | null} */
let pollAbort = null;
/** @type {object | null} */
let lastProject = null;
/** @type {boolean} */
let isBusy = false;

const STATUS_COPY = {
  planning: { text: "正在分析图片…", width: "28%" },
  planned: { text: "已规划，等待生成…", width: "40%" },
  generating: { text: "正在生成图层…", width: "68%" },
  completed: { text: "拆层完成", width: "100%" },
  failed: { text: "拆层失败", width: "100%" },
};

/** Slider index → layer count; 0 = auto */
const LAYER_STEPS = [null, 2, 3, 4, 6, 8, 12];
const LAYER_HINTS = [
  "由模型自动决定合适的图层数量",
  "约 2 层 · 更概括",
  "约 3 层 · 偏简洁",
  "约 4 层 · 常用",
  "约 6 层 · 更细致",
  "约 8 层 · 偏精细",
  "约 12 层 · 尽量拆细",
];

function syncLayersSlider() {
  if (!els.target) return;
  const max = LAYER_STEPS.length - 1;
  const idx = Math.min(max, Math.max(0, Number(els.target.value) || 0));
  els.target.value = String(idx);
  const count = LAYER_STEPS[idx];
  const label = document.getElementById("layers-label");
  if (label) label.textContent = count == null ? "自动" : `${count}层`;
  els.target.setAttribute(
    "aria-valuetext",
    count == null ? "自动" : String(count)
  );
  els.target.title = LAYER_HINTS[idx] || "";
  const pct = max === 0 ? 0 : (idx / max) * 100;
  els.target.style.background = `linear-gradient(90deg, var(--accent) ${pct}%, var(--track) ${pct}%)`;
}

function getTargetLayers() {
  const idx = Math.min(
    LAYER_STEPS.length - 1,
    Math.max(0, Number(els.target?.value) || 0)
  );
  return LAYER_STEPS[idx];
}

function showingResult() {
  return !els.result.hidden;
}

function getLocalApiKey() {
  try {
    return (localStorage.getItem(API_KEY_STORAGE) || "").trim();
  } catch {
    return "";
  }
}

function setLocalApiKey(key) {
  localStorage.setItem(API_KEY_STORAGE, key.trim());
}

function maskKey(key) {
  if (!key) return "";
  if (key.length <= 12) return `${key.slice(0, 4)}…`;
  return `${key.slice(0, 8)}…${key.slice(-4)}`;
}

function isKeyConfigured() {
  const key = getLocalApiKey();
  return /^gpsd_[A-Za-z0-9_-]+$/.test(key);
}

function apiHeaders(extra = {}) {
  const headers = { ...extra };
  const key = getLocalApiKey();
  if (key) headers["X-GenPsd-Key"] = key;
  return headers;
}

function loadHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function saveHistory(list) {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, HISTORY_MAX)));
}

function pickProjectThumb(project) {
  const layers = project?.layers || [];
  const done = layers.find((l) => l.status === "completed" && l.url);
  return done?.url || null;
}

/** Compress upload to a small data URL for local history thumbs. */
function fileToThumbDataUrl(file, maxSize = 96) {
  return new Promise((resolve) => {
    if (!file || !file.type?.startsWith("image/")) {
      resolve(null);
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL("image/jpeg", 0.72));
      } catch {
        resolve(null);
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

function guessFormat(project, fallback = "PNG") {
  const name = String(project?.name || "");
  const m = name.match(/\.([a-z0-9]+)$/i);
  if (m) return m[1].toUpperCase();
  if (selectedFile?.type === "image/jpeg") return "JPG";
  if (selectedFile?.type === "image/webp") return "WEBP";
  return fallback;
}

function upsertHistory(project, extras = {}) {
  if (!project?.id) return;
  const prev = loadHistory().find((p) => p.id === project.id);
  // Prefer the user's original upload thumb over generated layer previews.
  // Only apply pendingUploadThumb when creating/updating the active upload session.
  const thumb =
    extras.thumb ||
    prev?.thumb ||
    (extras.usePendingThumb ? pendingUploadThumb : null) ||
    pickProjectThumb(project) ||
    null;
  const list = loadHistory().filter((p) => p.id !== project.id);
  list.unshift({
    id: project.id,
    name: project.name || prev?.name || "未命名",
    status: project.status || "planning",
    updated_at: project.updated_at || new Date().toISOString(),
    width: project.width || prev?.width || null,
    height: project.height || prev?.height || null,
    format: guessFormat(project, prev?.format || "PNG"),
    thumb,
  });
  saveHistory(list);
  renderHistory(project.id);
}

function statusLabel(status) {
  return (
    {
      planning: "分析中",
      planned: "已规划",
      generating: "生成中",
      completed: "已完成",
      failed: "失败",
    }[status] || status || "—"
  );
}

function formatTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}`;
}

function formatSizeLine(item) {
  const fmt = item.format || "PNG";
  if (item.width && item.height) return `${fmt} · ${item.width}x${item.height}`;
  return `${fmt} · ${statusLabel(item.status)}`;
}

async function removeHistoryProject(id) {
  if (!id) return;
  if (!ensureKeyConfigured()) return;

  try {
    const response = await fetch(`/api/projects/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: apiHeaders(),
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      const msg = payload.error?.message || `删除失败 (${response.status})`;
      // Already gone on GenPsd — still clear local history.
      if (response.status !== 404) {
        setError(msg);
        return;
      }
    }
  } catch (err) {
    setError(err.message || "删除失败");
    return;
  }

  saveHistory(loadHistory().filter((p) => p.id !== id));
  if (projectId === id) {
    resetAll();
    return;
  }
  renderHistory(projectId);
}

function renderHistory(activeId = projectId) {
  const list = loadHistory();
  els.projectList.innerHTML = "";
  els.projectEmpty.hidden = list.length > 0;

  for (const item of list) {
    const li = document.createElement("li");
    li.className = "project-item";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className =
      item.id === activeId && showingResult()
        ? "project-open is-active"
        : "project-open";

    const safeThumb = sanitizeThumbSrc(item.thumb);
    const thumb = safeThumb
      ? `<img class="project-thumb" src="${escapeHtml(safeThumb)}" alt="" loading="lazy" />`
      : `<span class="project-thumb is-empty" aria-hidden="true"></span>`;

    btn.innerHTML = `${thumb}
      <span class="project-info">
        <strong class="project-name">${escapeHtml(item.name || "未命名")}</strong>
        <span class="project-sub">${escapeHtml(formatSizeLine(item))}</span>
        <span class="project-time">${escapeHtml(formatTime(item.updated_at))}</span>
      </span>`;
    btn.addEventListener("click", () => openHistoryProject(item.id));

    const del = document.createElement("button");
    del.type = "button";
    del.className = "project-del";
    del.title = "删除项目";
    del.setAttribute("aria-label", "删除项目");
    del.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2m-9 0 1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M10 11v6M14 11v6"/></svg>`;
    del.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      del.disabled = true;
      removeHistoryProject(item.id).finally(() => {
        del.disabled = false;
      });
    });

    li.appendChild(btn);
    li.appendChild(del);
    els.projectList.appendChild(li);
  }
}

function setError(message) {
  [els.error, els.errorResult].forEach((el) => {
    el.hidden = true;
    el.textContent = "";
  });
  if (!message) return;
  const el = showingResult() ? els.errorResult : els.error;
  el.hidden = false;
  el.textContent = message;
}

function setBusy(busy) {
  isBusy = !!busy;
  els.start.disabled = busy || !selectedFile;
  els.file.disabled = busy;
  els.target.disabled = busy;
  if (els.stop) els.stop.hidden = !busy;
}

function stopCurrentTask() {
  if (!isBusy && !pollTimer && !pollAbort) return;

  const id = projectId;
  stopPolling();
  setBusy(false);
  setError("");
  setStatus("failed", "已停止");
  if (els.stageEmpty && !els.stack?.querySelector("img")) {
    els.stageEmpty.hidden = false;
    els.stageEmpty.textContent = "任务已停止";
  }
  if (els.statusFillResult) {
    els.statusFillResult.classList.remove("is-pulse");
  }

  // Best-effort cancel on GenPsd (409 while still processing).
  if (id && isKeyConfigured()) {
    fetch(`/api/projects/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: apiHeaders(),
    })
      .then(async (response) => {
        if (response.ok || response.status === 404) {
          saveHistory(loadHistory().filter((p) => p.id !== id));
          if (projectId === id) projectId = null;
          renderHistory(projectId);
          setStatus("failed", "已停止并删除云端任务");
          return;
        }
        if (response.status === 409) {
          setStatus("failed", "已停止等待；云端仍在处理，稍后再删");
        }
      })
      .catch(() => {
        /* local stop already done */
      });
  }
}

function setStatus(status, extra) {
  const info = STATUS_COPY[status] || { text: status || "处理中…", width: "20%" };
  const text = extra || info.text;

  els.status.hidden = true;
  if (!showingResult()) return;

  els.statusResult.hidden = false;
  els.statusTextResult.textContent = text;
  els.statusFillResult.style.width = info.width;
  els.statusFillResult.classList.toggle(
    "is-pulse",
    status !== "completed" && status !== "failed"
  );
}

function showHero() {
  els.hero.hidden = false;
  els.result.hidden = true;
  els.zip.hidden = true;
  els.topbarTitle.textContent = "新建拆层";
  els.navNew.classList.add("is-active");
  renderHistory(null);
}

function showResult() {
  els.hero.hidden = true;
  els.result.hidden = false;
  els.navNew.classList.remove("is-active");
  els.topbarTitle.textContent = lastProject?.name
    ? `项目 · ${lastProject.name}`
    : "叠层预览";
}

function clearPreview() {
  els.stack.innerHTML = "";
  els.stack.hidden = true;
  els.stageEmpty.hidden = false;
  els.stageEmpty.textContent = "正在生成图层…";
  els.layerList.innerHTML = "";
  els.zip.hidden = true;
  projectId = null;
  lastProject = null;
}

function stopPolling() {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  if (pollAbort) {
    pollAbort.abort();
    pollAbort = null;
  }
}

function revokeThumbUrl() {
  if (thumbObjectUrl) {
    URL.revokeObjectURL(thumbObjectUrl);
    thumbObjectUrl = null;
  }
}

function resetAll() {
  stopPolling();
  setBusy(false);
  selectedFile = null;
  pendingUploadThumb = null;
  els.file.value = "";
  revokeThumbUrl();
  els.thumb.hidden = true;
  els.thumb.removeAttribute("src");
  els.drop.classList.remove("has-file");
  const strong = els.dropLabel.querySelector("strong");
  const tip = els.dropLabel.querySelector("span");
  if (strong) strong.textContent = "拖动图片到此，或点击上传";
  if (tip) tip.textContent = "支持 PNG / JPG / WebP，最大 20 MB";
  els.dropLabel.querySelector(".drop-ico")?.removeAttribute("hidden");
  els.start.disabled = true;
  els.statusResult.hidden = true;
  setError("");
  clearPreview();
  showHero();
}

async function pickFile(file) {
  if (!file) return;
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
    setError("仅支持 PNG、JPEG、WebP。");
    return;
  }
  if (file.size > MAX_BYTES) {
    setError("图片超过 20 MB。");
    return;
  }

  stopPolling();
  selectedFile = file;
  setError("");
  clearPreview();
  showHero();

  revokeThumbUrl();
  thumbObjectUrl = URL.createObjectURL(file);
  els.thumb.src = thumbObjectUrl;
  els.thumb.hidden = false;
  els.drop.classList.add("has-file");
  const strong = els.dropLabel.querySelector("strong");
  const tip = els.dropLabel.querySelector("span");
  const ico = els.dropLabel.querySelector(".drop-ico");
  if (strong) strong.textContent = file.name;
  if (tip) tip.textContent = `${(file.size / 1024 / 1024).toFixed(2)} MB · 可重新选择`;
  if (ico) ico.hidden = true;
  els.start.disabled = false;

  pendingUploadThumb = await fileToThumbDataUrl(file);
}

els.file.addEventListener("change", () => {
  pickFile(els.file.files?.[0] || null);
});

els.navNew.addEventListener("click", resetAll);
els.again.addEventListener("click", resetAll);
els.stop?.addEventListener("click", () => stopCurrentTask());
els.logoHome?.addEventListener("click", (e) => {
  e.preventDefault();
  resetAll();
});

const uploadPanel = document.querySelector(".upload-panel");

["dragenter", "dragover"].forEach((type) => {
  els.drop.addEventListener(type, (e) => {
    e.preventDefault();
    uploadPanel?.classList.add("is-drag");
  });
});

["dragleave", "drop"].forEach((type) => {
  els.drop.addEventListener(type, (e) => {
    e.preventDefault();
    uploadPanel?.classList.remove("is-drag");
  });
});

els.drop.addEventListener("drop", (e) => {
  pickFile(e.dataTransfer?.files?.[0] || null);
});

async function readJson(response) {
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = payload.error || {};
    const msg = err.message || `请求失败 (${response.status})`;
    const code = err.code ? `[${err.code}] ` : "";
    throw new Error(code + msg);
  }
  return payload;
}

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Only allow data:image/* or https: thumbs in sidebar history. */
function sanitizeThumbSrc(src) {
  if (!src || typeof src !== "string") return null;
  const s = src.trim();
  if (/^data:image\/(png|jpeg|jpg|webp);base64,/i.test(s)) return s;
  if (/^https:\/\//i.test(s)) return s;
  return null;
}

function renderLayers(project) {
  const layers = [...(project.layers || [])].sort(
    (a, b) => (a.z_index ?? 0) - (b.z_index ?? 0)
  );
  const completed = layers.filter((l) => l.status === "completed" && l.url);

  lastProject = project;
  projectId = project.id;
  upsertHistory(project);
  showResult();

  els.stageEmpty.hidden = completed.length > 0;
  els.stack.hidden = completed.length === 0;
  els.stack.innerHTML = "";
  els.layerList.innerHTML = "";
  els.zip.hidden = project.status !== "completed";

  if (project.width && project.height) {
    const maxW = Math.min(720, (els.stage.clientWidth || 720) - 48);
    const maxH = Math.min(560, (els.stage.clientHeight || 560) - 48);
    const scale = Math.min(1, maxW / project.width, maxH / project.height);
    els.stack.style.width = `${project.width * scale}px`;
    els.stack.style.height = `${project.height * scale}px`;

    for (const layer of completed) {
      const img = document.createElement("img");
      img.src = layer.url;
      img.alt = layer.name || layer.key || "layer";
      img.dataset.id = layer.id;
      img.style.left = `${(layer.x || 0) * scale}px`;
      img.style.top = `${(layer.y || 0) * scale}px`;
      img.style.zIndex = String(layer.z_index ?? 0);
      img.onload = () => {
        img.style.width = `${img.naturalWidth * scale}px`;
        img.style.height = `${img.naturalHeight * scale}px`;
      };
      els.stack.appendChild(img);
    }
  }

  for (const layer of [...layers].reverse()) {
    const li = document.createElement("li");
    const ready = layer.status === "completed" && layer.url;

    const swatch = document.createElement(ready ? "img" : "div");
    swatch.className = "swatch";
    if (ready) {
      swatch.src = layer.url;
      swatch.alt = "";
    }

    const meta = document.createElement("div");
    meta.className = "meta";
    meta.innerHTML = `<strong>${escapeHtml(layer.name || layer.key || "图层")}</strong>
      <span>${escapeHtml(layer.kind || "layer")} · z=${layer.z_index ?? "-"} · ${escapeHtml(layer.status)}</span>`;

    const actions = document.createElement("div");
    actions.className = "actions";

    if (ready) {
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.textContent = "隐藏";
      toggle.addEventListener("click", () => {
        const img = els.stack.querySelector(
          `img[data-id="${CSS.escape(String(layer.id))}"]`
        );
        if (!img) return;
        const hidden = img.classList.toggle("is-hidden");
        toggle.textContent = hidden ? "显示" : "隐藏";
        toggle.classList.toggle("is-off", hidden);
      });

      const dl = document.createElement("a");
      dl.href = layer.url;
      dl.download = `${layer.key || layer.name || "layer"}.png`;
      dl.target = "_blank";
      dl.rel = "noopener";
      dl.textContent = "下载";
      actions.append(toggle, dl);
    } else {
      const tip = document.createElement("span");
      tip.textContent = layer.status === "failed" ? "失败" : "生成中";
      tip.style.color = "var(--muted)";
      tip.style.fontSize = "0.75rem";
      actions.append(tip);
    }

    li.append(swatch, meta, actions);
    els.layerList.appendChild(li);
  }
}

function waitingCopy(status) {
  return (
    {
      planning: { title: "正在分析图片…", sub: "规划图层结构", stage: "正在分析图片…" },
      planned: { title: "已规划图层…", sub: "等待开始生成", stage: "已规划，准备生成…" },
      generating: { title: "正在生成图层…", sub: "完成后会自动刷新", stage: "正在生成图层…" },
    }[status] || { title: "处理中…", sub: status || "请稍候", stage: "处理中…" }
  );
}

function renderWaiting(project) {
  const copy = waitingCopy(project?.status);
  lastProject = project || lastProject;
  if (project?.id) projectId = project.id;
  if (project?.name) {
    els.topbarTitle.textContent = `项目 · ${project.name}`;
  }

  els.stageEmpty.hidden = false;
  els.stageEmpty.textContent = copy.stage;
  els.stack.hidden = true;
  els.zip.hidden = true;

  const layers = project?.layers || [];
  if (layers.length) {
    // Show planned/pending layer names even before URLs exist
    renderLayers({
      ...project,
      layers: layers.map((l) => ({
        ...l,
        // keep incomplete so renderLayers shows “生成中” instead of download
        url: l.status === "completed" ? l.url : null,
      })),
    });
    // renderLayers may hide stageEmpty when thinking completed urls exist — restore waiting canvas
    if (!layers.some((l) => l.status === "completed" && l.url)) {
      els.stageEmpty.hidden = false;
      els.stageEmpty.textContent = copy.stage;
      els.stack.hidden = true;
    }
  } else {
    els.layerList.innerHTML = `<li class="layer-placeholder"><div class="meta"><strong>${escapeHtml(
      copy.title
    )}</strong><span>${escapeHtml(copy.sub)}</span></div></li>`;
  }
}

async function pollProject(id, signal) {
  const response = await fetch(`/api/projects/${encodeURIComponent(id)}`, {
    signal,
    headers: apiHeaders(),
  });
  const payload = await readJson(response);
  const project = payload.data;
  if (!project?.id) {
    throw new Error("项目数据无效");
  }

  upsertHistory(project);
  setStatus(project.status);

  if (project.status === "completed") {
    setBusy(false);
    renderLayers(project);
    setStatus("completed");
    return;
  }

  if (project.status === "failed") {
    setBusy(false);
    upsertHistory(project);
    renderWaiting(project);
    setError(project.error?.message || "拆层失败");
    return;
  }

  // Always refresh waiting UI so it doesn't stick on “加载中”
  if (project.layers?.some((l) => l.status === "completed" && l.url)) {
    renderLayers(project);
  } else {
    renderWaiting(project);
  }
  setStatus(project.status);

  pollTimer = setTimeout(() => {
    pollProject(id, signal).catch((err) => {
      if (err.name === "AbortError") return;
      setBusy(false);
      setError(err.message || "轮询失败");
    });
  }, POLL_MS);
}

async function openHistoryProject(id) {
  if (!ensureKeyConfigured()) return;

  stopPolling();
  setError("");
  clearPreview();
  pendingUploadThumb = null;
  projectId = id;
  showResult();
  els.stageEmpty.hidden = false;
  els.stageEmpty.textContent = "正在加载项目…";
  els.layerList.innerHTML =
    '<li class="layer-placeholder"><div class="meta"><strong>加载中…</strong><span>读取项目状态</span></div></li>';
  setBusy(true);
  setStatus("planning", "正在加载项目…");
  renderHistory(id);

  pollAbort = new AbortController();
  try {
    await pollProject(id, pollAbort.signal);
  } catch (err) {
    if (err.name === "AbortError") return;
    setBusy(false);
    if (String(err.message || "").includes("KEY_MISSING")) {
      openKeyModal("请先设置 GenPsd API Key。");
      return;
    }
    setError(err.message || "打开项目失败");
  }
}

function currentTheme() {
  return document.documentElement.getAttribute("data-theme") === "light"
    ? "light"
    : "dark";
}

function applyTheme(theme) {
  const next = theme === "light" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  localStorage.setItem(THEME_KEY, next);
  els.themeLabel.textContent = next === "light" ? "浅色" : "深色";
}

function toggleTheme() {
  applyTheme(currentTheme() === "dark" ? "light" : "dark");
}

function setKeyError(message) {
  if (!message) {
    els.keyError.hidden = true;
    els.keyError.textContent = "";
    return;
  }
  els.keyError.hidden = false;
  els.keyError.textContent = message;
}

function refreshKeyStatus() {
  const ok = isKeyConfigured();
  const key = getLocalApiKey();
  els.keyHint.textContent = ok ? `当前已配置：${maskKey(key)}` : "尚未配置 API Key";
    els.btnKey.classList.toggle("needs-key", !ok); // text-btn highlight
  return ok;
}

function openKeyModal(message = "") {
  setKeyError(message);
  els.keyInput.value = getLocalApiKey();
  els.keyModal.hidden = false;
  refreshKeyStatus();
  queueMicrotask(() => els.keyInput.focus());
}

function closeKeyModal() {
  els.keyModal.hidden = true;
  setKeyError("");
}

function ensureKeyConfigured() {
  if (isKeyConfigured()) return true;
  openKeyModal("使用前请先填写 GenPsd API Key。");
  return false;
}

els.btnTheme.addEventListener("click", toggleTheme);
els.btnKey.addEventListener("click", () => openKeyModal());
els.keyCancel.addEventListener("click", closeKeyModal);
els.keyClose.addEventListener("click", closeKeyModal);
els.keyModal.addEventListener("click", (e) => {
  if (e.target?.dataset?.close) closeKeyModal();
});
els.keyInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") els.keySave.click();
  if (e.key === "Escape") closeKeyModal();
});

els.keySave.addEventListener("click", () => {
  const key = els.keyInput.value.trim();
  if (!key) {
    setKeyError("请输入 API Key。");
    return;
  }
  if (!/^gpsd_[A-Za-z0-9_-]+$/.test(key)) {
    setKeyError("格式应为 gpsd_ 开头。");
    return;
  }
  setLocalApiKey(key);
  refreshKeyStatus();
  closeKeyModal();
});

els.start.addEventListener("click", async () => {
  if (!selectedFile) return;
  if (!ensureKeyConfigured()) return;

  setError("");
  clearPreview();
  showResult();
  els.stageEmpty.hidden = false;
  els.stageEmpty.textContent = "正在生成图层，请稍候…";
  els.layerList.innerHTML =
    '<li class="layer-placeholder"><div class="meta"><strong>正在上传…</strong><span>创建拆层任务</span></div></li>';
  setBusy(true);
  setStatus("planning", "正在上传并创建项目…");

  if (pollAbort) pollAbort.abort();
  pollAbort = new AbortController();

  const form = new FormData();
  form.append("image", selectedFile, selectedFile.name);
  const target = getTargetLayers();
  if (target != null) form.append("target_layers", String(target));

  try {
    const response = await fetch("/api/split", {
      method: "POST",
      body: form,
      headers: apiHeaders({ "Idempotency-Key": crypto.randomUUID() }),
      signal: pollAbort.signal,
    });
    const payload = await readJson(response);
    const project = payload.data;
    projectId = project.id;
    lastProject = project;
    if (!pendingUploadThumb && selectedFile) {
      pendingUploadThumb = await fileToThumbDataUrl(selectedFile);
    }
    upsertHistory(project, {
      thumb: pendingUploadThumb,
      usePendingThumb: true,
    });
    els.topbarTitle.textContent = project.name
      ? `项目 · ${project.name}`
      : "叠层预览";
    setStatus(project.status || "planning");

    if (project.status === "completed") {
      setBusy(false);
      renderLayers(project);
      setStatus("completed");
      return;
    }
    if (project.status === "failed") {
      setBusy(false);
      setError(project.error?.message || "拆层失败");
      return;
    }

    if (project.layers?.some((l) => l.status === "completed")) {
      renderLayers(project);
      setStatus(project.status || "planning");
    }

    await pollProject(project.id, pollAbort.signal);
  } catch (err) {
    if (err.name === "AbortError") return;
    setBusy(false);
    if (String(err.message || "").includes("KEY_MISSING")) {
      openKeyModal("请先设置 GenPsd API Key。");
      showHero();
      return;
    }
    setError(err.message || "创建失败");
  }
});

els.zip.addEventListener("click", async () => {
  if (!projectId) return;
  if (!ensureKeyConfigured()) return;
  try {
    const response = await fetch(
      `/api/projects/${encodeURIComponent(projectId)}/zip`,
      { headers: apiHeaders() }
    );
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error?.message || `下载失败 (${response.status})`);
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `layers-${projectId}.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch (err) {
    setError(err.message || "下载 ZIP 失败");
  }
});

let resizeTimer = null;
window.addEventListener("resize", () => {
  if (!lastProject || !showingResult()) return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => renderLayers(lastProject), 150);
});

els.target?.addEventListener("input", syncLayersSlider);
syncLayersSlider();

applyTheme(localStorage.getItem(THEME_KEY) || currentTheme());
showHero();
renderHistory();
refreshKeyStatus();
