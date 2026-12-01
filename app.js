"use strict";
const $ = (s) => document.querySelector(s),
  esc = (x) =>
    String(x ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
const state = {
  token: "",
  role: "",
  db: {},
  view: "dashboard",
  loading: false,
  galleryRequest: 0,
  activeOrderId: "",
  paymentOrderContextId: "",
  photoSources: new Map(),
  photoRequests: new Map(),
  galleryAbortController: null,
  cashFilter: { period: "month", start: "", end: "" },
  financialFilter: { period: "month", start: "", end: "" },
  orderFilter: "",
  independentBudgetQuery: "",
  independentBudgetDraft: null,
  independentBudgetSaving: false,
  quick: null,
  photoQueues: new Map(),
  photoUploadOrders: new Set(),
  orderPhotoPreviewUrl: "",
  navStack: [],
  currentScreen: { kind: "view", view: "dashboard" },

  // SERVICIOS - Tabla compacta
  serviceSort: "alpha",
  serviceQuery: "",
  serviceFilter: "all",
  partSort: "alpha",
  partQuery: "",
  partFilter: "all",
};
const PHOTO_UPLOAD_CONCURRENCY = 2;
const MAX_VIDEO_BYTES = 8 * 1024 * 1024;
const MAX_SOURCE_VIDEO_BYTES = 250 * 1024 * 1024;
const VIDEO_CLIP_SECONDS = 10;
const VIDEO_TARGET_FPS = 24;
const IMAGE_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"];
const VIDEO_MIME_TYPES = ["video/mp4", "video/webm", "video/quicktime"];

function isCatalogActive(value) {
  if (typeof value === "boolean") return value;
  return !["false", "0", "no", "inactivo", "baja", "off"].includes(
    String(value ?? "").trim().toLowerCase(),
  );
}
function catalogPrice(value) {
  if (value === "" || value == null) return null;
  let text = String(value).trim().replace(/[$\s]/g, "");
  if (text.includes(",") && text.includes(".")) text = text.replace(/\./g, "").replace(",", ".");
  else if (text.includes(",")) text = text.replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(text)) text = text.replace(/\./g, "");
  const number = Number(text);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function sameScreen(a, b) {
  return a?.kind === b?.kind && a?.id === b?.id && a?.view === b?.view && a?.table === b?.table;
}
function rememberScreen(next) {
  if (!sameScreen(state.currentScreen, next)) {
    if (!sameScreen(state.navStack[state.navStack.length - 1], state.currentScreen))
      state.navStack.push({ ...state.currentScreen });
    state.currentScreen = { ...next };
  }
}
function goBack(fallback = { kind: "view", view: "Ordenes_Trabajo" }) {
  const target = state.navStack.pop() || fallback;
  state.currentScreen = target;
  if (target.kind === "order") return orderDetail(target.id, false);
  if (target.kind === "customer") return customerDetail(target.id, false);
  if (target.kind === "moto") return motoDetail(target.id, false);
  if (target.kind === "form") return form(target.table, target.id, target.preset || {}, false, target.orderId || "");
  state.view = target.view || fallback.view;
  render();
}
function openOrderEditForm(table, id, orderId) {
  if (!id || !orderId) return;
  form(table, id, {}, true, orderId);
}
function orderEditFields(table) {
  const allowed = {
    Clientes: ["Nombre", "Telefono", "WhatsApp", "DNI", "Domicilio", "Observaciones"],
    Motos: ["Patente", "Marca", "Modelo", "Cilindrada", "Anio", "Color", "Chasis", "Observaciones"],
    Ordenes_Trabajo: ["Kilometraje", "Problema", "Diagnostico", "FechaPrometida", "Observaciones"],
  };
  return allowed[table] || defs[table]?.fields || [];
}
const PHOTO_GALLERY_CONCURRENCY = 3;
const PHOTO_SOURCE_CACHE_LIMIT = 24;
const defs = {
  Clientes: {
    title: "Clientes",
    fields: ["Nombre", "WhatsApp", "DNI", "Domicilio", "Observaciones"],
    required: ["Nombre"],
  },
  Motos: {
    title: "Motos",
    fields: [
      "IDCliente",
      "Patente",
      "Marca",
      "Modelo",
      "Cilindrada",
      "Anio",
      "Color",
      "Chasis",
      "Observaciones",
    ],
    required: ["IDCliente", "Patente", "Marca", "Modelo"],
  },
  Ordenes_Trabajo: {
    title: "Órdenes de trabajo",
    fields: [
      "IDMoto",
      "Kilometraje",
      "Problema",
      "Diagnostico",
      "Estado",
      "FechaPrometida",
      "FechaEntrega",
      "Observaciones",
      "Descuento",
    ],
    required: ["IDMoto", "Problema"],
  },
  Detalle_Trabajo: {
    title: "Conceptos",
    fields: ["IDOrden", "Tipo", "Descripcion", "Cantidad", "PrecioUnitario"],
    required: ["IDOrden", "Tipo", "Descripcion", "Cantidad", "PrecioUnitario"],
  },
  Pagos: {
    title: "Cobros",
    fields: ["IDOrden", "Fecha", "Importe", "Medio", "Observaciones"],
    required: ["IDOrden", "Importe", "Medio"],
  },
  Servicios: {
    title: "Servicios",
    fields: ["Nombre", "PrecioSugerido", "Activo"],
    required: ["Nombre"],
  },
  Repuestos: {
    title: "Repuestos",
    fields: ["Codigo", "Descripcion", "Costo", "PrecioVenta", "Activo"],
    required: ["Descripcion"],
  },
};
function toast(m) {
  const n = $("#notice");
  n.textContent = m;
  n.classList.add("show");
  setTimeout(() => n.classList.remove("show"), 4500);
}
let activeAppModal = null;
function showAppModal({
  title,
  message,
  confirmText = "Entendido",
  cancelText = "",
  danger = false,
} = {}) {
  if (activeAppModal) activeAppModal.close(false);
  const opener = document.activeElement;
  const labelId = `app-modal-title-${Date.now()}`;
  const descriptionId = `app-modal-description-${Date.now()}`;
  const overlay = document.createElement("div");
  const dialog = document.createElement("section");
  const heading = document.createElement("h2");
  const description = document.createElement("p");
  const actions = document.createElement("div");
  const confirmButton = document.createElement("button");
  const cancelButton = cancelText ? document.createElement("button") : null;

  overlay.className = "app-modal-overlay";
  dialog.className = `app-modal${danger ? " is-danger" : ""}`;
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", labelId);
  dialog.setAttribute("aria-describedby", descriptionId);
  heading.id = labelId;
  heading.textContent = title || "Aviso";
  description.id = descriptionId;
  description.textContent = message || "";
  actions.className = "app-modal-actions";
  confirmButton.className = "app-modal-confirm";
  confirmButton.type = "button";
  confirmButton.textContent = confirmText;
  if (cancelButton) {
    cancelButton.className = "ghost app-modal-cancel";
    cancelButton.type = "button";
    cancelButton.textContent = cancelText;
    actions.append(cancelButton);
  }
  actions.append(confirmButton);
  dialog.append(heading, description, actions);
  overlay.append(dialog);

  return new Promise((resolve) => {
    let closed = false;
    const close = (result) => {
      if (closed) return;
      closed = true;
      document.removeEventListener("keydown", onKeydown);
      overlay.remove();
      document.body.classList.remove("modal-open");
      if (activeAppModal?.overlay === overlay) activeAppModal = null;
      if (opener instanceof HTMLElement) opener.focus();
      resolve(result);
    };
    const onKeydown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close(false);
        return;
      }
      if (event.key !== "Tab") return;
      const buttons = [...dialog.querySelectorAll("button:not([disabled])")];
      if (!buttons.length) return;
      const first = buttons[0];
      const last = buttons[buttons.length - 1];
      if (!dialog.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    activeAppModal = { overlay, close };
    cancelButton?.addEventListener("click", () => close(false));
    confirmButton.addEventListener("click", () => close(true));
    overlay.addEventListener("mousedown", (event) => {
      if (event.target === overlay) close(false);
    });
    document.body.classList.add("modal-open");
    document.body.append(overlay);
    document.addEventListener("keydown", onKeydown);
    (cancelButton || confirmButton).focus();
  });
}
function confirmModal(options) {
  return showAppModal(options);
}
function infoModal(title, message) {
  return showAppModal({ title, message, confirmText: "Entendido" });
}
function errorModal(title, message) {
  return showAppModal({ title, message, confirmText: "Cerrar", danger: true });
}
class SessionExpiredError extends Error {}
class ApiResponseError extends Error {
  constructor(message, { status = 0, retriable = false } = {}) {
    super(message);
    this.status = status;
    this.retriable = retriable;
  }
}
function isSessionError(message) {
  return /(?:sesión|session|token).*(?:expir|venc|inválid|invalid|no autoriz|unauthoriz)|(?:expir|venc|inválid|invalid|no autoriz|unauthoriz).*(?:sesión|session|token)/i.test(
    message || "",
  );
}
function setConnection(status = "online") {
  const el = $("#connectionStatus");
  if (!el) return;
  el.className = `connection${status === "loading" ? " is-loading" : status === "error" ? " is-error" : ""}`;
  el.innerHTML = `<i></i> ${status === "loading" ? "Actualizando…" : status === "error" ? "Sin conexión" : "En línea"}`;
}
function showLoading(message = "Preparando el panel…") {
  $("#content").innerHTML =
    `<div class="panel loading-state"><div><div class="spinner"></div><strong>${message}</strong><p>Estamos sincronizando la información del taller.</p></div></div>`;
}
function sanitizeDraftForRole(draft, role) {
  if (!draft || role === "ADMIN") return draft;
  if (draft.reception) delete draft.reception.Descuento;
  if (draft.advance) draft.advance = { Importe: "", Medio: "Efectivo", Fecha: draft.advance.Fecha || localToday(), Observaciones: "" };
  if (Array.isArray(draft.jobs)) draft.jobs = draft.jobs.map(({ PrecioUnitario, Subtotal, ...job }) => job);
  return draft;
}
function sanitizeStoredIntakeDraft(role) {
  try {
    const draft = JSON.parse(localStorage.getItem(INTAKE_DRAFT_KEY) || "null");
    if (!draft) return;
    localStorage.setItem(INTAKE_DRAFT_KEY, JSON.stringify(sanitizeDraftForRole(draft, role)));
  } catch (_) {
    localStorage.removeItem(INTAKE_DRAFT_KEY);
  }
}
function clearSensitiveSessionData(role = "EMPLEADO") {
  state.db = {};
  state.quick = null;
  state.paymentOrderContextId = "";
  state.navStack = [];
  if (state.intake) sanitizeDraftForRole(state.intake, role);
  sanitizeStoredIntakeDraft(role);
}
function showLogin(message = "") {
  releaseOrderPhotoPreviewUrl();
  state.galleryAbortController?.abort();
  state.galleryAbortController = null;
  state.token = "";
  state.role = "";
  clearSensitiveSessionData("EMPLEADO");
  state.loading = false;
  state.photoSources.clear();
  state.photoRequests.clear();
  localStorage.removeItem("motomania_session");
  $("#app").hidden = true;
  $("#login").hidden = false;
  document.documentElement.dataset.role = "";
  $("#adminMode").hidden = true;
  $("#logout").hidden = true;
  $("#refresh").hidden = true;
  setConnection("online");
  if (message) toast(message);
}
function showAdminLogin() {
  $("#profileRole").value = "ADMIN";
  $("#app").hidden = true;
  $("#login").hidden = false;
  $("#password").focus();
}
function isAdmin() {
  return state.role === "ADMIN";
}
function applySession(role) {
  clearSensitiveSessionData(role);
  state.role = role;
  document.documentElement.dataset.role = role;
  $("#login").hidden = true;
  $("#app").hidden = false;
  $("#adminMode").hidden = false;
  $("#adminMode").textContent = `Modo: ${role === "ADMIN" ? "ENCARGADO" : "EMPLEADO"}`;
  $("#logout").hidden = false;
  $("#refresh").hidden = false;
}
async function api(action, extra = {}, options = {}) {
  if (
    !window.MOTOMANIA_API_URL ||
    window.MOTOMANIA_API_URL.includes("PEGAR_AQUI")
  )
    throw Error("Configurá la URL de Apps Script en config.js");
  const started = performance.now();
  let res;
  try {
    res = await fetch(window.MOTOMANIA_API_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ action, token: state.token, ...extra }),
      redirect: "follow",
      signal: options.signal,
    });
  } catch (err) {
    if (err?.name === "AbortError") throw err;
    if (!options.background) setConnection("error");
    throw new ApiResponseError(
      "No se pudo conectar. Revisá tu conexión e intentá nuevamente.",
      { retriable: true },
    );
  }
  if (!res.ok) {
    const redirectedToGoogleContent = (() => {
      try {
        return new URL(res.url).hostname === "script.googleusercontent.com";
      } catch (_) {
        return false;
      }
    })();
    const retriable =
      res.status >= 500 || (redirectedToGoogleContent && res.status === 404);
    console.warn(`[MOTOMANÍA] ${action}: respuesta HTTP ${res.status}`, {
      finalUrl: res.url,
    });
    if (!options.background) setConnection("error");
    throw new ApiResponseError(
      retriable
        ? "La respuesta temporal de Google no estuvo disponible."
        : `Error de servidor (${res.status})`,
      { status: res.status, retriable },
    );
  }
  let data;
  try {
    data = await res.json();
  } catch (err) {
    if (!options.background) setConnection("error");
    throw new ApiResponseError(
      "La respuesta del servidor no pudo procesarse. Intentá nuevamente.",
      { status: res.status, retriable: true },
    );
  }
  console.info(
    `[MOTOMANÍA] ${action}: ${(performance.now() - started).toFixed(0)} ms`,
  );
  if (!res.ok || !data || !data.ok) {
    const serverMessage = data?.error || `Error de servidor (${res.status})`;
    const message =
      serverMessage === "Acción inválida" && /independentBudget/i.test(action)
        ? "Acción inválida: el Apps Script desplegado no contiene todavía la versión actual del módulo de Presupuestos independientes. Actualizá Code.gs, ejecutá la inicialización de la hoja y creá una nueva versión de la implementación web."
        : serverMessage;
    if (
      action !== "login" &&
      (res.status === 401 || res.status === 403 || isSessionError(message))
    )
      throw new SessionExpiredError(
        "La sesión administrativa venció o ya no es válida.",
      );
    throw new ApiResponseError(message, { status: res.status });
  }
  setConnection("online");
  return data.data;
}
async function load() {
  if (state.loading) return;
  const tables = [
    "Clientes",
    "Motos",
    "Ordenes_Trabajo",
    "Detalle_Trabajo",
    "Pagos",
    "Correcciones_Pagos",
    "Movimientos_Caja",
    "Fotos",
    "Servicios",
    "Repuestos",
    "Presupuestos_Independientes",
  ];
  state.loading = true;
  state.tableStatus = Object.fromEntries(
    tables.map((table) => [table, { status: "loading", error: null }]),
  );
  setConnection("loading");
  const started = performance.now();
  try {
    const db = await api("bootstrap");
    if (!["ADMIN", "EMPLEADO"].includes(db?.Sesion?.role))
      throw Error("El servidor no confirmó el perfil de la sesión.");
    applySession(db.Sesion.role);
    state.db = {
      ...db,
      Clientes: Array.isArray(db?.Clientes) ? db.Clientes : [],
      Motos: Array.isArray(db?.Motos) ? db.Motos : [],
      Ordenes_Trabajo: Array.isArray(db?.Ordenes_Trabajo)
        ? db.Ordenes_Trabajo
        : [],
      Detalle_Trabajo: Array.isArray(db?.Detalle_Trabajo)
        ? db.Detalle_Trabajo
        : [],
      Pagos: Array.isArray(db?.Pagos) ? db.Pagos : [],
      Correcciones_Pagos: Array.isArray(db?.Correcciones_Pagos)
        ? db.Correcciones_Pagos
        : [],
      Movimientos_Caja: Array.isArray(db?.Movimientos_Caja)
        ? db.Movimientos_Caja
        : [],
      Fotos: Array.isArray(db?.Fotos) ? db.Fotos : [],
      Servicios: Array.isArray(db?.Servicios) ? db.Servicios : [],
      Repuestos: Array.isArray(db?.Repuestos) ? db.Repuestos : [],
      Presupuestos_Independientes: Array.isArray(db?.Presupuestos_Independientes)
        ? db.Presupuestos_Independientes
        : [],
    };
    state.tableStatus = Object.fromEntries(
      tables.map((table) => [
        table,
        {
          status: Array.isArray(db?.[table]) ? "loaded" : "unloaded",
          error: null,
        },
      ]),
    );
    $("#summary").textContent =
      `${state.db.Clientes.length} clientes · ${state.db.Motos.filter(motoIsActive).length} motos activas · ${state.db.Ordenes_Trabajo.length} órdenes`;
    render();
    const elapsed = performance.now() - started;
    $("#loadMetric").textContent =
      `Sincronizado en ${(elapsed / 1000).toFixed(1)} s`;
    console.info(`[MOTOMANÍA] bootstrap + render: ${elapsed.toFixed(0)} ms`);
  } catch (error) {
    state.tableStatus = Object.fromEntries(
      tables.map((table) => [
        table,
        { status: "error", error: error?.message || "Error de lectura" },
      ]),
    );
    throw error;
  } finally {
    state.loading = false;
  }
}
async function ensureTablesLoaded(tables, options = {}) {
  const knownTables = [
    "Clientes",
    "Motos",
    "Ordenes_Trabajo",
    "Detalle_Trabajo",
    "Pagos",
    "Correcciones_Pagos",
    "Movimientos_Caja",
    "Fotos",
    "Servicios",
    "Repuestos",
    "Presupuestos_Independientes",
  ];
  if (!Array.isArray(tables))
    throw Error("Las tablas solicitadas deben indicarse en un arreglo.");
  const requested = [...new Set(tables)];
  const invalid = requested.filter((table) => !knownTables.includes(table));
  if (invalid.length)
    throw Error(`Tablas no operativas solicitadas: ${invalid.join(", ")}.`);

  const catalogTables = ["Servicios", "Repuestos"];
  const requestedCatalogs = requested.filter((table) =>
    catalogTables.includes(table),
  );
  const catalogEntries = requestedCatalogs.map((table) => ({
    table,
    status: state.tableStatus?.[table]?.status || "unloaded",
    error: state.tableStatus?.[table]?.error || "",
  }));
  const catalogErrors = catalogEntries.filter(
    (entry) => entry.status === "error",
  );
  const retryCatalogs = options.retry === true && catalogErrors.length > 0;
  if (catalogErrors.length && !retryCatalogs)
    throw Error(
      `Error al cargar las tablas: ${catalogErrors.map((entry) => `${entry.table}${entry.error ? ` (${entry.error})` : ""}`).join(", ")}.`,
    );
  const needsCatalogs =
    requestedCatalogs.some(
      (table) =>
        (state.tableStatus?.[table]?.status || "unloaded") === "unloaded",
    ) || retryCatalogs;
  const loadingCatalogs = requestedCatalogs.filter(
    (table) => state.tableStatus?.[table]?.status === "loading",
  );
  if (needsCatalogs || loadingCatalogs.length) {
    let request = ensureTablesLoaded.catalogRequest;
    if (!request) {
      if (loadingCatalogs.length)
        throw Error(
          `La carga de las tablas está en curso: ${loadingCatalogs.join(", ")}.`,
        );
      state.tableStatus ||= {};
      const requestStatus = {};
      catalogTables.forEach((table) => {
        const status = { status: "loading", error: null };
        state.tableStatus[table] = status;
        requestStatus[table] = status;
      });
      const isCurrentRequest = () =>
        catalogTables.every(
          (table) => state.tableStatus?.[table] === requestStatus[table],
        );
      request = (async () => {
        try {
          const catalogs = await api("loadCatalogs");
          if (
            !Array.isArray(catalogs?.Servicios) ||
            !Array.isArray(catalogs?.Repuestos)
          )
            throw Error("El servidor no devolvió catálogos válidos.");
          if (!isCurrentRequest()) return;
          state.db.Servicios = catalogs.Servicios;
          state.db.Repuestos = catalogs.Repuestos;
          catalogTables.forEach((table) => {
            state.tableStatus[table] = { status: "loaded", error: null };
          });
        } catch (error) {
          if (!isCurrentRequest()) return;
          const message =
            error?.message || "No se pudieron cargar los catálogos.";
          catalogTables.forEach((table) => {
            state.tableStatus[table] = { status: "error", error: message };
          });
          throw error;
        }
      })();
      ensureTablesLoaded.catalogRequest = request;
    }
    try {
      await request;
    } finally {
      if (ensureTablesLoaded.catalogRequest === request)
        ensureTablesLoaded.catalogRequest = null;
    }
  }

  const entries = requested.map((table) => ({
    table,
    status: state.tableStatus?.[table]?.status || "unloaded",
    error: state.tableStatus?.[table]?.error || "",
  }));
  const failed = entries.filter((entry) => entry.status === "error");
  if (failed.length)
    throw Error(
      `Error al cargar las tablas: ${failed.map((entry) => `${entry.table}${entry.error ? ` (${entry.error})` : ""}`).join(", ")}.`,
    );
  const loading = entries.filter((entry) => entry.status === "loading");
  if (loading.length)
    throw Error(
      `La carga de las tablas está en curso: ${loading.map((entry) => entry.table).join(", ")}.`,
    );
  const unloaded = entries.filter((entry) => entry.status !== "loaded");
  if (unloaded.length)
    throw Error(
      `Falta cargar las tablas: ${unloaded.map((entry) => entry.table).join(", ")}. La carga diferida todavía no está disponible.`,
    );
}
async function withSession(action) {
  try {
    return await action();
  } catch (err) {
    if (err instanceof SessionExpiredError) showLogin(err.message);
    else toast(err.message);
  }
}
$("#loginForm").onsubmit = async (e) => {
  e.preventDefault();
  const submit = $("#loginSubmit"),
    started = performance.now();
  const priorToken = state.token;
  submit.disabled = true;
  setConnection("loading");
  try {
    const profile = $("#profileRole").value;
    const d = await api("login", { password: $("#password").value, profile });
    if (!d?.token) throw Error("El servidor no devolvió una sesión válida.");
    state.token = d.token;
    $("#password").value = "";
    clearSensitiveSessionData("EMPLEADO");
    $("#app").hidden = true;
    showLoading("Acceso correcto. Cargando datos…");
    await load();
    localStorage.setItem("motomania_session", JSON.stringify({ token: d.token }));
    if (priorToken && priorToken !== d.token) {
      try { await api("logout", { token: priorToken }); } catch (_) {}
    }
    console.info(
      `[MOTOMANÍA] ingreso completo: ${(performance.now() - started).toFixed(0)} ms`,
    );
  } catch (err) {
    try { if (state.token && state.token !== priorToken) await api("logout"); } catch (_) {}
    state.token = "";
    localStorage.removeItem("motomania_session");
    clearSensitiveSessionData("EMPLEADO");
    $("#app").hidden = true;
    setConnection("error");
    toast(err.message);
  } finally {
    submit.disabled = false;
  }
};
$("#togglePassword").onclick = () => {
  const input = $("#password"),
    visible = input.type === "text";
  input.type = visible ? "password" : "text";
  $("#togglePassword").setAttribute(
    "aria-label",
    visible ? "Mostrar contraseña" : "Ocultar contraseña",
  );
  $("#togglePassword").setAttribute(
    "title",
    visible ? "Mostrar contraseña" : "Ocultar contraseña",
  );
  $("#togglePassword").setAttribute("aria-pressed", String(!visible));
  input.focus();
};
$("#adminMode").onclick = () => showAdminLogin();
async function completeLogout() {
  const token = state.token;
  let revoked = false;
  try {
    if (token) { await api("logout"); revoked = true; }
  } catch (error) {
    toast("La sesión local fue eliminada, pero no se pudo confirmar la revocación en el servidor.");
  }
  showLogin(revoked ? "Sesión cerrada." : "Sesión local cerrada.");
}
$("#logout").onclick = () => {
  $("#logoutDialogTitle").textContent = `VAS A CERRAR SESIÓN DE ${isAdmin() ? "ENCARGADO" : "EMPLEADO"}`;
  $("#logoutDialog").showModal();
};
$("#logoutDialog").addEventListener("close", () => {
  if ($("#logoutDialog").returnValue === "confirm") void completeLogout();
});
$("#refresh").onclick = () => withSession(load);
$("#nav").onclick = async (e) => {
  const b = e.target.closest("[data-view]");
  if (b) {
    if (state.view === "intake" && state.intake) {
      captureIntake();
      persistIntake();
      const leave = await confirmModal({
        title: "¿Salir del nuevo ingreso?",
        message:
          "El borrador se conservará, pero los archivos seleccionados solo permanecen mientras esta página siga abierta.",
        cancelText: "Seguir cargando",
        confirmText: "Guardar y salir",
      });
      if (!leave) return;
    }
    if (state.view === "quickIntake" && state.quick) {
      if (state.quick.saving)
        return toast("Esperá que termine de guardarse el ingreso.");
      quickCapture();
      const leave = await confirmModal({
        title: "¿Salir del ingreso sin guardar?",
        message:
          "Se descartarán los datos de este ingreso rápido que todavía no fueron guardados.",
        cancelText: "Seguir con el ingreso",
        confirmText: "Salir sin guardar",
        danger: true,
      });
      if (!leave) return;
      state.quick = null;
    }
    state.view = b.dataset.view;
    state.navStack = [];
    state.orderFilter = "";
    document.querySelector(".nav-more")?.removeAttribute("open");
    render();
  }
};
window.addEventListener("beforeunload", (event) => {
  const photosPending = [...state.photoQueues.values()].some((queue) => queue.some((item) => item.status === "pending" || item.status === "processing" || item.status === "uploading" || item.status === "failed"));
  if (state.view === "intake" && state.intake) {
    captureIntake();
    persistIntake();
    event.preventDefault();
    event.returnValue = "";
  }
  if (photosPending) {
    event.preventDefault();
    event.returnValue = "";
  }
});
function moto(id) {
  const m = (state.db.Motos || []).find((x) => x.IDMoto === id);
  return m ? `${m.Patente} · ${m.Marca} ${m.Modelo}` : "Moto no encontrada";
}
function cliente(id) {
  return (
    (state.db.Clientes || []).find((x) => x.IDCliente === id)?.Nombre ||
    "Cliente no encontrado"
  );
}
function totals(id) {
  const summary = orderFinancialSummary(id);
  return { total: summary.total, paid: summary.paid, due: summary.due };
}
function activePayment(payment) {
  return payment && payment.Anulado !== true && String(payment.Anulado) !== "true";
}
function orderFinancialSummary(id) {
  const items = (state.db.Detalle_Trabajo || []).filter(
    (x) => x.IDOrden === id,
  );
  const o = state.db.Ordenes_Trabajo.find((x) => x.IDOrden === id);
  const sumType = (type) => items
    .filter((item) => item.Tipo === type)
    .reduce((sum, item) => sum + Number(item.Subtotal || 0), 0);
  const services = sumType("Servicio");
  const parts = sumType("Repuesto");
  const unclassified = items
    .filter((item) => !["Servicio", "Repuesto"].includes(item.Tipo))
    .reduce((sum, item) => sum + Number(item.Subtotal || 0), 0);
  const concepts = services + parts + unclassified;
  const discount = Math.max(0, Number(o?.Descuento || 0));
  const total = Math.max(0, concepts - discount);
  const paid = (state.db.Pagos || [])
    .filter((x) => x.IDOrden === id && activePayment(x))
    .reduce((s, x) => s + Number(x.Importe || 0), 0);
  return {
    services,
    parts,
    unclassified,
    concepts,
    discount,
    total,
    paid,
    due: total - paid,
  };
}
const money = (n) =>
  !isAdmin() ? "" : new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency: "ARS",
    maximumFractionDigits: 2,
  }).format(n);
const ORDER_STAGES = [
  ["Recibida", "Recibida"],
  ["Diagnosticando", "En diagnóstico"],
  ["Presupuestada", "Presupuestada"],
  ["Esperando aprobación", "Esperando aprobación"],
  ["Esperando repuestos", "Esperando repuestos"],
  ["En reparación", "En reparación"],
  ["Lista para retirar", "Lista para retirar"],
  ["Entregada", "Entregada"],
  ["Cancelada", "Cancelada"],
];
const ORDER_STAGE_LABELS = Object.fromEntries(ORDER_STAGES);
function orderStageLabel(stage) {
  return ORDER_STAGE_LABELS[stage] || stage || "Sin estado";
}
function orderContext(id) {
  const order = (state.db.Ordenes_Trabajo || []).find(
    (row) => row.IDOrden === id,
  );
  const bike =
    order && (state.db.Motos || []).find((row) => row.IDMoto === order.IDMoto);
  const client =
    bike &&
    (state.db.Clientes || []).find((row) => row.IDCliente === bike.IDCliente);
  return {
    order,
    bike,
    client,
    items: (state.db.Detalle_Trabajo || []).filter((row) => row.IDOrden === id),
    payments: (state.db.Pagos || []).filter((row) => row.IDOrden === id),
    photos: (state.db.Fotos || []).filter((row) => row.IDOrden === id),
    totals: totals(id),
  };
}
function nextOrderStage(stage) {
  const flow = {
    Recibida: "Diagnosticando",
    Diagnosticando: "Presupuestada",
    Presupuestada: "Esperando aprobación",
    "Esperando aprobación": "En reparación",
    "Esperando repuestos": "En reparación",
    "En reparación": "Lista para retirar",
    "Lista para retirar": "Entregada",
  };
  return flow[stage] || "";
}
async function changeOrderStage(id, nextStage) {
  const current = orderContext(id).order;
  if (!current || !ORDER_STAGE_LABELS[nextStage]) return;
  const backwardsFromDelivered =
    current.Estado === "Entregada" && nextStage !== "Entregada";
  const accepted = await confirmModal({
    title: backwardsFromDelivered
      ? "¿Reabrir una orden entregada?"
      : "¿Actualizar estado de la orden?",
    message: backwardsFromDelivered
      ? "La orden volverá a una etapa anterior. Confirmá únicamente si necesitás corregir el historial."
      : `La orden pasará a “${orderStageLabel(nextStage)}”.`,
    cancelText: "Cancelar",
    confirmText: backwardsFromDelivered ? "Reabrir orden" : "Actualizar estado",
    danger: backwardsFromDelivered,
  });
  if (!accepted) return;
  await withSession(async () => {
    const record = { IDOrden: id, Estado: nextStage };
    if (nextStage === "Entregada" && !current.FechaEntrega)
      record.FechaEntrega = localToday();
    const saved = await api("save", { table: "Ordenes_Trabajo", record });
    updateDbRecord("Ordenes_Trabajo", saved, "IDOrden");
    toast("Estado actualizado correctamente.");
    orderDetail(id);
  });
}

/* =========================================================
   MOTOMANIA - WHATSAPP DESDE CLIENTES Y MOTOS
   Permite presupuesto por orden o mensaje libre.
   ========================================================= */

function openContactWhatsApp(clientId, motoId = "") {
  const customer = (state.db.Clientes || []).find(
    (c) => String(c.IDCliente) === String(clientId),
  );

  if (!customer) {
    toast("No se encontró el cliente.");
    return;
  }

  const numero =
    normalizeWhatsApp(customer.WhatsApp) ||
    normalizeWhatsApp(customer.Telefono, true);

  if (!numero) {
    toast("Este cliente no tiene un WhatsApp válido.");
    return;
  }

  // Órdenes relacionadas con el cliente o con la moto elegida.
  const motosCliente = (state.db.Motos || []).filter(
    (m) => String(m.IDCliente) === String(clientId),
  );

  const motosPermitidas = new Set(
    motosCliente
      .filter((m) => !motoId || String(m.IDMoto) === String(motoId))
      .map((m) => String(m.IDMoto)),
  );

  const ordenes = (state.db.Ordenes_Trabajo || [])
    .filter((o) => motosPermitidas.has(String(o.IDMoto)))
    .sort((a, b) => {
      const f = String(b.FechaIngreso || "").localeCompare(
        String(a.FechaIngreso || ""),
      );
      return f || String(b.IDOrden).localeCompare(String(a.IDOrden));
    });

  const overlay = document.createElement("div");
  overlay.className = "app-modal-overlay";

  const modal = document.createElement("section");
  modal.className = "app-modal wa-order-modal";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-label", "WhatsApp del cliente");

  modal.innerHTML = `
    <h2>WhatsApp</h2>

    <p><strong>${esc(customer.Nombre)}</strong></p>

    <div class="wa-modal-section">
      <h3>Enviar presupuesto</h3>

      ${
        ordenes.length
          ? `
            <label>
              Seleccionar trabajo
              <select id="waContactOrder">
                ${ordenes
                  .map((o) => {
                    const m = motosCliente.find(
                      (x) => String(x.IDMoto) === String(o.IDMoto),
                    );

                    const descripcion = [
                      argentinaDate(o.FechaIngreso),
                      m?.Patente || "Sin patente",
                      m?.Marca || "",
                      m?.Modelo || "",
                      o.Problema || "",
                    ]
                      .filter(Boolean)
                      .join(" · ");

                    return `
                    <option value="${esc(o.IDOrden)}">
                      ${esc(descripcion)}
                    </option>
                  `;
                  })
                  .join("")}
              </select>
            </label>

            <button type="button" id="waContactBudget">
              Enviar presupuesto
            </button>
          `
          : `
            <p>Este cliente o moto todavía no tiene trabajos registrados.</p>
          `
      }
    </div>

    <div class="wa-modal-section">
      <h3>Otro mensaje</h3>

      <label>
        Mensaje
        <textarea
          id="waContactMessage"
          placeholder="Hola, te escribo de MOTOMANÍA..."
          rows="4"
        ></textarea>
      </label>

      <button type="button" id="waContactCustom">
        Abrir WhatsApp
      </button>
    </div>

    <div class="app-modal-actions">
      <button type="button" class="ghost" id="waContactCancel">
        Cancelar
      </button>
    </div>
  `;

  overlay.append(modal);

  const cerrar = () => {
    document.removeEventListener("keydown", onKeyDown);
    overlay.remove();

    if (!document.querySelector(".app-modal-overlay")) {
      document.body.classList.remove("modal-open");
    }
  };

  const onKeyDown = (event) => {
    if (event.key === "Escape") cerrar();
  };

  modal.querySelector("#waContactCancel").onclick = cerrar;

  overlay.addEventListener("mousedown", (event) => {
    if (event.target === overlay) cerrar();
  });

  // PRESUPUESTO: reutiliza la función que ya funciona.
  const budgetButton = modal.querySelector("#waContactBudget");

  if (budgetButton) {
    budgetButton.onclick = () => {
      const orderId = modal.querySelector("#waContactOrder").value;

      if (!orderId) return;

      const conceptos = (state.db.Detalle_Trabajo || []).filter(
        (x) => String(x.IDOrden) === String(orderId),
      );

      if (!conceptos.length) {
        toast("Este trabajo todavía no tiene conceptos presupuestados.");
        return;
      }

      // Se abre desde el clic para evitar bloqueos de ventanas.
      budgetWhatsApp(orderId);
      cerrar();
    };
  }

  // MENSAJE LIBRE: funciona aunque no existan trabajos.
  modal.querySelector("#waContactCustom").onclick = () => {
    const mensaje = modal.querySelector("#waContactMessage").value.trim();

    const url = mensaje
      ? `https://wa.me/${numero}?text=${encodeURIComponent(mensaje)}`
      : `https://wa.me/${numero}`;

    window.open(url, "_blank", "noopener");
    cerrar();
  };

  document.body.append(overlay);
  document.body.classList.add("modal-open");
  document.addEventListener("keydown", onKeyDown);

  (
    modal.querySelector("#waContactBudget") ||
    modal.querySelector("#waContactMessage")
  ).focus();
}

/* =========================================================
   MOTOMANIA - WHATSAPP POR ORDEN DE TRABAJO
   Presupuesto automático o mensaje personalizado
   ========================================================= */

function openOrderWhatsApp(id) {
  const { order, bike, client, items } = orderContext(id);

  if (!order || !bike || !client) {
    toast("No se encontraron los datos del trabajo.");
    return;
  }

  const numero =
    normalizeWhatsApp(client.WhatsApp) ||
    normalizeWhatsApp(client.Telefono, true);

  if (!numero) {
    toast("Este cliente no tiene un WhatsApp válido.");
    return;
  }

  const overlay = document.createElement("div");
  overlay.className = "app-modal-overlay";

  const modal = document.createElement("section");
  modal.className = "app-modal wa-order-modal";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-label", "Enviar WhatsApp");

  modal.innerHTML = `
    <h2>WhatsApp del trabajo</h2>

    <p>
      <strong>${esc(client.Nombre)}</strong><br>
      ${esc(bike.Patente)} ·
      ${esc(bike.Marca)} ${esc(bike.Modelo)}
    </p>

    <div class="wa-modal-section">
      <h3>Presupuesto</h3>
      <p>
        Envía los trabajos, repuestos y el importe total
        del presupuesto cargado.
      </p>

      <button type="button" id="waSendBudget">
        Enviar presupuesto
      </button>
    </div>

    <div class="wa-modal-section">
      <h3>Otro mensaje</h3>

      <label for="waCustomMessage">
        Escribí el mensaje
      </label>

      <textarea
        id="waCustomMessage"
        rows="4"
        placeholder="Hola, te escribo de MOTOMANÍA para avisarte que..."
      ></textarea>

      <button type="button" id="waSendCustom">
        Abrir WhatsApp
      </button>
    </div>

    <div class="app-modal-actions">
      <button type="button" class="ghost" id="waCancel">
        Cancelar
      </button>
    </div>
  `;

  overlay.appendChild(modal);

  const onKeyDown = (event) => {
    if (event.key === "Escape") {
      cerrar();
    }
  };

  function cerrar() {
    document.removeEventListener("keydown", onKeyDown);
    overlay.remove();
    if (!document.querySelector(".app-modal-overlay")) {
      document.body.classList.remove("modal-open");
    }
  }

  overlay.addEventListener("mousedown", (event) => {
    if (event.target === overlay) cerrar();
  });

  modal.querySelector("#waCancel").onclick = cerrar;

  // OPCION 1: PRESUPUESTO AUTOMATICO
  modal.querySelector("#waSendBudget").onclick = () => {
    if (!items.length) {
      toast("Primero cargá los trabajos o repuestos del presupuesto.");
      return;
    }

    cerrar();

    // Reutiliza la función existente.
    budgetWhatsApp(id);
  };

  // OPCION 2: MENSAJE LIBRE
  modal.querySelector("#waSendCustom").onclick = () => {
    const mensaje = modal.querySelector("#waCustomMessage").value.trim();

    const url = mensaje
      ? `https://wa.me/${numero}?text=${encodeURIComponent(mensaje)}`
      : `https://wa.me/${numero}`;

    window.open(url, "_blank", "noopener");

    cerrar();
  };

  document.body.appendChild(overlay);
  document.body.classList.add("modal-open");
  document.addEventListener("keydown", onKeyDown);

  modal.querySelector("#waSendBudget").focus();
}

function budgetWhatsApp(id) {
  const { order, bike, client, items, totals: summary } = orderContext(id);
  if (!order || !bike || !client)
    return toast("No se pudieron recuperar los datos de la orden.");
  const number =
    normalizeWhatsApp(client.WhatsApp) ||
    normalizeWhatsApp(client.Telefono, true);
  if (!number)
    return toast("El cliente no tiene un teléfono de WhatsApp válido.");
  const bikeName =
    [bike.Marca, bike.Modelo].filter(Boolean).join(" ") || "Moto";
  const waText = (value, fallback = "") =>
    String(value ?? fallback)
      .replace(/\\/g, "\\\\")
      .replace(/([*_~`])/g, "\\$1")
      .replace(/[\r\n]+/g, " ")
      .trim();
  const quantityText = (value) =>
    Number(value).toLocaleString("es-AR", { maximumFractionDigits: 2 });
  const lines = items.length
    ? items.map((item) => {
        const quantity = Number(item.Cantidad || 0);
        const subtotal =
          Number(item.Subtotal) ||
          quantity * Number(item.PrecioUnitario || 0);
        const quantitySuffix =
          quantity > 1 ? ` (x ${quantityText(quantity)})` : "";
        return `• *${waText(item.Descripcion, "Concepto")}*${quantitySuffix} — ${money(subtotal)}`;
      })
    : ["• _Sin trabajos presupuestados todavía_"];
  const separator = "━".repeat(14);
  const message = [
    "🏍️ *MOTOMANÍA*",
    "*PRESUPUESTO DE REPARACIÓN*",
    separator,
    "",
    `*Cliente:* ${waText(client.Nombre)}`,
    `*Moto:* ${waText(bikeName)}`,
    `*Patente:* ${waText(bike.Patente, "Sin patente")}`,
    `*Orden:* ${waText(order.IDOrden)}`,
    "",
    "*TRABAJOS Y REPUESTOS*",
    "",
    ...lines,
    "",
    separator,
    `*TOTAL: ${money(summary.total)}*`,
    "",
    "Por favor, confirmá si autorizás los trabajos presupuestados.",
    "",
    "_Gracias por confiar en MOTOMANÍA._",
  ].join("\n");
  window.open(
    `https://wa.me/${number}?text=${encodeURIComponent(message)}`,
    "_blank",
    "noopener",
  );
}
async function printOrder(id) {
  const button = document.getElementById("print");
  if (button?.disabled) return;
  if (button) {
    button.disabled = true;
    button.textContent = "Preparando ficha profesional…";
  }
  try {
    await prepareOrderPrintPhotos(id);
    buildOrderPrintDocument(id);
    const images = [...document.querySelectorAll(".print-document img")];
    await Promise.all(
      images.map((image) =>
        image.complete
          ? Promise.resolve()
          : new Promise((resolve) => {
              image.addEventListener("load", resolve, { once: true });
              image.addEventListener("error", resolve, { once: true });
            }),
      ),
    );
    state.printOrderId = id;
    document.body.classList.add("printing-order");
    window.addEventListener(
      "afterprint",
      () => document.body.classList.remove("printing-order"),
      { once: true },
    );
    window.print();
  } catch (error) {
    document.body.classList.remove("printing-order");
    toast(`No se pudo preparar la impresión. ${error.message}`);
  } finally {
    if (button?.isConnected) {
      button.disabled = false;
      button.textContent = "Imprimir ficha profesional / Guardar PDF";
    }
  }
}

function render() {
  releaseOrderPhotoPreviewUrl();
  if (!isAdmin() && ["Caja", "Servicios", "Repuestos", "Pagos", "Movimientos_Caja"].includes(state.view))
    state.view = "dashboard";
  state.currentScreen = { kind: "view", view: state.view };
  state.galleryAbortController?.abort();
  state.galleryAbortController = null;
  state.activeOrderId = "";
  state.galleryRequest += 1;

  document
    .querySelectorAll("#nav button")
    .forEach((b) =>
      b.classList.toggle("active", b.dataset.view === state.view),
    );

  // Inicio
  if (state.view === "dashboard") {
    return dashboard();
  }

  // Ingreso rápido
  if (state.view === "quickIntake" && state.quick) {
    return renderQuickIntake(false);
  }

  // Ingreso guiado
  if (state.view === "intake" && state.intake) {
    return renderIntake();
  }

  // Caja
  if (state.view === "Caja") {
    return cashDashboard();
  }

  // Servicios: nueva tabla compacta
  if (state.view === "Servicios") {
    return servicesView();
  }

  if (state.view === "Presupuestos_Independientes") {
    return renderIndependentBudgets();
  }

  // Clientes, Motos, Trabajos, Repuestos y demás
  list(state.view);
}

/* ==========================================================
   MOTOMANÍA - SELECTOR MODO DÍA / NOCHE
   Guarda la preferencia en el navegador.
   No modifica datos ni interrumpe formularios.
   ========================================================== */

function setupThemeToggle() {
  const STORAGE_KEY = "motomania.theme";

  const header = document.querySelector(".header-actions");

  if (!header) return;

  // Evitar insertar dos veces el botón.
  if (document.getElementById("themeToggle")) return;

  // Recuperar preferencia anterior.
  let savedTheme = "dark";

  try {
    const stored = localStorage.getItem(STORAGE_KEY);

    if (stored === "light" || stored === "dark") {
      savedTheme = stored;
    }
  } catch (error) {
    console.warn("No se pudo recuperar el tema guardado.");
  }

  // Crear botón.
  const button = document.createElement("button");

  button.id = "themeToggle";
  button.type = "button";
  button.className = "ghost header-button theme-toggle";

  button.innerHTML = `
    <span class="theme-toggle-icon" aria-hidden="true"></span>
    <span class="theme-toggle-label"></span>
  `;

  // Ubicar antes del botón Actualizar.
  const refreshButton = document.getElementById("refresh");

  if (refreshButton && refreshButton.parentElement === header) {
    header.insertBefore(button, refreshButton);
  } else {
    header.appendChild(button);
  }

  // Aplicar tema elegido.
  function applyTheme(theme) {
    const isLight = theme === "light";

    document.documentElement.setAttribute(
      "data-theme",
      isLight ? "light" : "dark",
    );

    button.querySelector(".theme-toggle-icon").textContent = isLight
      ? "☾"
      : "☀";

    button.querySelector(".theme-toggle-label").textContent = isLight
      ? "Modo noche"
      : "Modo día";

    button.setAttribute(
      "aria-label",
      isLight ? "Activar modo noche" : "Activar modo día",
    );

    button.setAttribute(
      "title",
      isLight ? "Cambiar a modo oscuro" : "Cambiar a modo claro",
    );

    button.setAttribute("aria-pressed", String(isLight));
  }

  // Aplicar preferencia inicial.
  applyTheme(savedTheme);

  // Alternar al presionar el botón.
  button.addEventListener("click", () => {
    const currentTheme = document.documentElement.getAttribute("data-theme");

    const nextTheme = currentTheme === "light" ? "dark" : "light";

    applyTheme(nextTheme);

    try {
      localStorage.setItem(STORAGE_KEY, nextTheme);
    } catch (error) {
      console.warn("No se pudo guardar la preferencia visual.");
    }
  });
}

// Inicialización del selector visual.
setupThemeToggle();

function generalFinancialSummary(filter = state.financialFilter) {
  const { start, end } = cashRange(filter);
  const orders = (state.db.Ordenes_Trabajo || []).filter((order) => {
    const date = cashDate(order.FechaIngreso);
    return date && date >= start && date <= end;
  });
  return orders.reduce(
    (summary, order) => {
      const current = orderFinancialSummary(order.IDOrden);
      summary.services += current.services;
      summary.parts += current.parts;
      summary.unclassified += current.unclassified;
      summary.concepts += current.concepts;
      summary.discounts += current.discount;
      summary.net += current.total;
      summary.paid += current.paid;
      summary.due += current.due;
      return summary;
    },
    { services: 0, parts: 0, unclassified: 0, concepts: 0, discounts: 0, net: 0, paid: 0, due: 0, orders: orders.length },
  );
}

function dashboard() {
  const orders = state.db.Ordenes_Trabajo || [];
  const opened = orders.filter(
    (order) => !["Entregada", "Cancelada"].includes(order.Estado),
  );
  const ready = orders.filter((order) => order.Estado === "Lista para retirar");
  const awaiting = orders.filter(
    (order) => order.Estado === "Esperando repuestos",
  );
  const indicators = [
    {
      icon: "🏍",
      label: "Trabajos abiertos",
      number: opened.length,
      filter: "open",
    },
    {
      icon: "✓",
      label: "Listas para retirar",
      number: ready.length,
      filter: "ready",
    },
    {
      icon: "◷",
      label: "Esperando repuestos",
      number: awaiting.length,
      filter: "parts",
    },
    {
      icon: "♙",
      label: "Clientes registrados",
      number: state.db.Clientes.length,
      filter: "clients",
    },
  ];
  const financial = isAdmin() ? generalFinancialSummary() : null;
  const filter = state.financialFilter;
  $("#content").innerHTML = `
    <div class="toolbar dashboard-header">
      <div><h2>Panel del taller</h2><p class="muted">Tocá un indicador para ver sus registros.</p></div>
      <div class="intake-dashboard-actions">
        <button data-quick-new>+ INGRESAR MOTO Y TRABAJO</button>
        ${loadIntakeDraft() ? '<button class="ghost" data-intake="draft">Continuar borrador anterior</button>' : ""}
      </div>
    </div>
    <div class="stats dashboard-stats">${indicators
      .map(
        (item) => `
      <button type="button" class="stat stat-action" data-indicator="${item.filter}">
        <span class="stat-icon" aria-hidden="true">${item.icon}</span>
        <b>${item.number}</b><small>${item.label}</small><span class="stat-open">Ver registros →</span>
      </button>`,
      )
      .join("")}</div>
    ${financial ? `<section class="panel financial-overview"><div class="toolbar"><div><h2>Resumen financiero de órdenes</h2><p class="muted">Fecha de referencia: ingreso de la orden (FechaIngreso). Son valores de conceptos, no ganancias ni cobros distribuidos. El cobrado corresponde a estas órdenes, aunque el dinero haya ingresado en Caja fuera del período seleccionado.</p></div></div><div class="cash-filters financial-filters"><label>Período<select id="financialPeriod"><option value="today" ${filter.period === "today" ? "selected" : ""}>Hoy</option><option value="week" ${filter.period === "week" ? "selected" : ""}>Esta semana</option><option value="month" ${filter.period === "month" ? "selected" : ""}>Este mes</option><option value="custom" ${filter.period === "custom" ? "selected" : ""}>Rango personalizado</option></select></label><label class="financial-custom" ${filter.period === "custom" ? "" : "hidden"}>Desde<input id="financialStart" type="date" value="${esc(filter.start)}"></label><label class="financial-custom" ${filter.period === "custom" ? "" : "hidden"}>Hasta<input id="financialEnd" type="date" value="${esc(filter.end)}"></label></div><div class="financial-overview-grid"><article class="financial-service"><span>Servicios / mano de obra</span><b>${money(financial.services)}</b></article><article class="financial-part"><span>Repuestos</span><b>${money(financial.parts)}</b></article>${financial.unclassified ? `<article class="financial-unclassified"><span>Sin clasificar</span><b>${money(financial.unclassified)}</b></article>` : ""}<article><span>Total de conceptos</span><b>${money(financial.concepts)}</b></article><article><span>Descuentos</span><b>${money(financial.discounts)}</b></article><article class="financial-net"><span>Total neto de ${financial.orders} orden${financial.orders === 1 ? "" : "es"}</span><b>${money(financial.net)}</b></article><article class="financial-paid"><span>Total cobrado efectivo</span><b>${money(financial.paid)}</b></article><article class="financial-due"><span>Saldo pendiente</span><b>${money(financial.due)}</b></article></div></section>` : ""}
    `;
  const updateFinancialFilter = () => {
    state.financialFilter.period = $("#financialPeriod").value;
    state.financialFilter.start = $("#financialStart")?.value || "";
    state.financialFilter.end = $("#financialEnd")?.value || "";
    dashboard();
  };
  $("#financialPeriod")?.addEventListener("change", updateFinancialFilter);
  $("#financialStart")?.addEventListener("change", updateFinancialFilter);
  $("#financialEnd")?.addEventListener("change", updateFinancialFilter);
  wire();
}

function cashDate(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  // Fechas YYYY-MM-DD: interpretar como fecha local,
  // evitando el desplazamiento por UTC.
  if (typeof value === "string") {
    const texto = value.trim();

    const match = texto.match(/^(\d{4})-(\d{2})-(\d{2})$/);

    if (match) {
      const year = Number(match[1]);
      const month = Number(match[2]);
      const day = Number(match[3]);

      const date = new Date(year, month - 1, day);

      // Rechazar fechas inválidas, como 2026-02-30.
      if (
        date.getFullYear() !== year ||
        date.getMonth() !== month - 1 ||
        date.getDate() !== day
      ) {
        return null;
      }

      return date;
    }
  }

  // Conservar el comportamiento anterior para fechas
  // con hora, timestamps y otros formatos existentes.
  const date = new Date(value);

  return Number.isNaN(date.getTime()) ? null : date;
}

function cashRange(filter) {
  const now = new Date(),
    start = new Date(now),
    end = new Date(now);
  start.setHours(0, 0, 0, 0);
  end.setHours(23, 59, 59, 999);
  if (filter.period === "week") {
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  } else if (filter.period === "month") start.setDate(1);
  else if (filter.period === "custom") {
    if (filter.start) {
      const date = cashDate(`${filter.start}T00:00:00`);
      if (date) start.setTime(date.getTime());
    } else start.setTime(0);
    if (filter.end) {
      const date = cashDate(`${filter.end}T23:59:59.999`);
      if (date) end.setTime(date.getTime());
    } else end.setTime(8640000000000000);
  }
  return { start, end };
}
function cashRecords(filter = state.cashFilter) {
  const { start, end, valid } = cashEconomicRange(filter);
  if (!valid) return [];
  const ordersById = new Map(
    (state.db.Ordenes_Trabajo || []).map((order) => [order.IDOrden, order]),
  );
  const bikesById = new Map(
    (state.db.Motos || []).map((bike) => [bike.IDMoto, bike]),
  );
  const clientsById = new Map(
    (state.db.Clientes || []).map((client) => [client.IDCliente, client]),
  );
  const relatedOrder = (orderId) => {
    const order = ordersById.get(orderId);
    const bike = order ? bikesById.get(order.IDMoto) : null;
    const client = bike ? clientsById.get(bike.IDCliente) : null;
    return { order, bike, client };
  };
  const payments = (state.db.Pagos || []).filter(activePayment).map((payment) => ({
    key: `payment:${payment.IDPago}`,
    source: "payment",
    ...payment,
    Fecha: payment.Fecha,
    Tipo: "Ingreso",
    Categoria: "Cobro de orden",
    Descripcion: `Cobro de orden ${payment.IDOrden || ""}`.trim(),
    Importe: Number(payment.Importe || 0),
    Medio: payment.Medio || "Sin medio",
    Responsable: "",
    ...relatedOrder(payment.IDOrden),
  }));
  const manual = (state.db.Movimientos_Caja || []).map((movement) => ({
    key: `movement:${movement.IDMovimiento}`,
    source: "manual",
    ...movement,
    Importe: Number(movement.Importe || 0),
    ...relatedOrder(movement.IDOrden),
  }));
  const unique = new Map();
  [...payments, ...manual].forEach((record) => unique.set(record.key, record));
  return [...unique.values()]
    .filter((record) => Number.isFinite(record.Importe) && record.Importe > 0)
    .filter((record) => {
      const date = cashEconomicDate(record.Fecha);
      return date && date >= start && date <= end;
    })
    .sort((a, b) => cashEconomicDate(b.Fecha) - cashEconomicDate(a.Fecha));
}
function cashSummary(records) {
  const summary = { payment: 0, manualIncome: 0, expense: 0, byMedium: {} };
  records.forEach((record) => {
    const signed = record.Tipo === "Egreso" ? -record.Importe : record.Importe;
    summary.byMedium[record.Medio] =
      (summary.byMedium[record.Medio] || 0) + signed;
    if (record.source === "payment") summary.payment += record.Importe;
    else if (record.Tipo === "Ingreso") summary.manualIncome += record.Importe;
    else summary.expense += record.Importe;
  });
  summary.income = summary.payment + summary.manualIncome;
  summary.net = summary.income - summary.expense;
  return summary;
}
function cashDateLabel(value) {
  const date = cashEconomicDate(value);
  return date
    ? date.toLocaleString("es-AR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Argentina/Buenos_Aires" })
    : "Fecha inválida";
}
function cashRecordCard(record) {
  const isExpense = record.Tipo === "Egreso";
  const order = record.order;
  const bike = record.bike;
  const client = record.client;
  const title =
    record.source === "payment"
      ? "Cobro de orden"
      : isExpense
        ? `Egreso${record.Categoria ? ` · ${record.Categoria}` : ""}`
        : record.Categoria || "Ingreso";
  const detailLines = [];
  if (order) {
    if (client?.Nombre) detailLines.push(["Cliente", client.Nombre]);
    const bikeName = [bike?.Marca, bike?.Modelo].filter(Boolean).join(" ");
    if (bikeName) detailLines.push(["Moto", bikeName]);
    if (bike?.Patente) detailLines.push(["Patente", bike.Patente]);
    detailLines.push(["Orden", order.IDOrden]);
    if (order.Problema) detailLines.push(["Trabajo", order.Problema]);
    if (order.Estado) detailLines.push(["Estado", order.Estado]);
  } else {
    if (record.Categoria) detailLines.push(["Concepto", record.Categoria]);
    if (record.Descripcion) detailLines.push(["Descripción", record.Descripcion]);
    const counterparty =
      record.Proveedor || record.Destinatario || record.Responsable || "";
    if (counterparty) detailLines.push(["Responsable", counterparty]);
    if (record.Referencia || record.Comprobante)
      detailLines.push(["Referencia", record.Referencia || record.Comprobante]);
  }
  const observation = record.Observaciones || record.Observacion || "";
  return `<article class="cash-row ${isExpense ? "is-expense" : "is-income"}"><div class="cash-row-main"><div><span class="badge cash-badge ${record.source === "payment" ? "cash-payment" : ""}">${esc(record.source === "payment" ? "Cobro de orden" : record.Tipo)}</span><strong>${esc(title)}</strong></div><b class="${isExpense ? "negative" : "positive"}">${isExpense ? "−" : "+"}${money(record.Importe)}</b></div>${detailLines.length ? `<dl class="cash-row-info">${detailLines.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join("")}</dl>` : ""}${observation ? `<p class="cash-row-note">${esc(observation)}</p>` : ""}<div class="cash-row-meta"><span>${esc(cashDateLabel(record.Fecha))}</span><span>${esc(record.Medio || "Sin medio")}</span></div>${order || record.source === "payment" ? `<div class="cash-row-actions">${order ? `<button class="ghost" type="button" data-cash-order="${esc(order.IDOrden)}">Ver orden</button>` : ""}${record.source === "payment" ? `<button class="ghost" type="button" data-cash-edit-payment="${esc(record.IDPago)}">Editar cobro</button><button class="danger-button" type="button" data-cash-cancel-payment="${esc(record.IDPago)}">Anular</button>` : ""}</div>` : ""}</article>`;
}
// Caja: fechas civiles argentinas, independientes de la zona del dispositivo.
function cashEconomicDate(value) {
  if (value === null || value === undefined || value === "") return null;
  let text = String(value).trim();
  const civil = text.match(/^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?)?$/);
  if (civil) {
    const day = new Date(civil[1] + "T00:00:00Z");
    if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== civil[1]) return null;
    text += text.length === 10 ? "T00:00:00-03:00" : "-03:00";
  }
  const date = new Date(text);
  return Number.isFinite(date.getTime()) ? date : null;
}
function cashDay(value = new Date()) {
  const date = cashEconomicDate(value);
  if (!date) return "";
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Buenos_Aires", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const part = (type) => parts.find((p) => p.type === type).value;
  return part("year") + "-" + part("month") + "-" + part("day");
}
function cashShiftDay(day, offset) {
  const date = new Date(day + "T12:00:00Z");
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}
function cashMonth(day, offset = 0) {
  const date = new Date(day.slice(0, 7) + "-01T12:00:00Z");
  date.setUTCMonth(date.getUTCMonth() + offset);
  const start = date.toISOString().slice(0, 10);
  date.setUTCMonth(date.getUTCMonth() + 1);
  date.setUTCDate(0);
  return { start, end: date.toISOString().slice(0, 10) };
}
function cashEconomicRange(filter, now = new Date()) {
  const today = cashDay(now);
  let from = today, to = today;
  const month = cashMonth(today);
  switch (filter.period) {
    case "yesterday": from = to = cashShiftDay(today, -1); break;
    case "week":
    case "previousWeek": {
      const weekday = new Date(today + "T12:00:00Z").getUTCDay();
      from = cashShiftDay(today, -((weekday + 6) % 7) - (filter.period === "previousWeek" ? 7 : 0));
      to = cashShiftDay(from, 6); break;
    }
    case "month": from = month.start; to = month.end; break;
    case "previousMonth": ({ start: from, end: to } = cashMonth(today, -1)); break;
    case "year": from = today.slice(0, 4) + "-01-01"; to = today.slice(0, 4) + "-12-31"; break;
    case "custom": from = filter.start; to = filter.end; break;
  }
  const start = cashEconomicDate(from), last = cashEconomicDate(to);
  const valid = Boolean(start && last && start <= last);
  return { from, to, start: valid ? start : null, end: valid ? new Date(last.getTime() + 86400000 - 1) : null, valid };
}
function cashWorkSummary(filter) {
  const range = cashEconomicRange(filter);
  const result = { orders: 0, services: 0, parts: 0, unclassified: 0, discounts: 0, total: 0, due: 0, credit: 0, cancelled: 0, cost: 0 };
  for (const order of state.db.Ordenes_Trabajo || []) {
    const date = cashEconomicDate(order.FechaIngreso);
    if (!range.valid || !date || date < range.start || date > range.end) continue;
    if (order.Estado === "Cancelada") { result.cancelled++; continue; }
    const current = orderFinancialSummary(order.IDOrden);
    result.orders++;
    for (const field of ["services", "parts", "unclassified", "total"]) result[field] += current[field];
    result.discounts += current.discount;
    result.due += Math.max(0, current.due);
    result.credit += Math.max(0, -current.due);
    // El esquema Detalle_Trabajo no conserva Costo ni IDRepuesto.
    if ((state.db.Detalle_Trabajo || []).some((item) => item.IDOrden === order.IDOrden && item.Tipo === "Repuesto")) result.cost = null;
  }
  result.margin = result.cost === null ? null : result.total - result.cost;
  return result;
}
function cashEconomics(filter) {
  const records = cashRecords(filter), flow = cashSummary(records), work = cashWorkSummary(filter);
  const sumCategory = (category) => records.filter((r) => r.Tipo === "Egreso" && r.Categoria === category).reduce((sum, r) => sum + r.Importe, 0);
  const purchases = sumCategory("Compra de repuestos"), withdrawals = sumCategory("Retiro");
  const otherExpenses = flow.expense - purchases - withdrawals;
  return { ...flow, ...work, purchases, withdrawals, otherExpenses,
    // Compras pagadas y costo consumido son conceptos diferentes; no se restan dos veces.
    economic: work.margin === null ? null : work.margin - otherExpenses };
}
function cashMetric(label, value, note = "", tone = "") {
  return '<article class="cash-stat ' + tone + '"><small>' + esc(label) + '</small><b>' + (value === null ? 'No disponible' : money(value)) + '</b><span>' + esc(note) + '</span></article>';
}
function cashMonthLabel(day) {
  return new Intl.DateTimeFormat("es-AR", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(day.slice(0, 7) + "-01T12:00:00Z"));
}
function cashComparison(anchor, equalDays, today = cashDay()) {
  const current = cashMonth(anchor), previous = cashMonth(anchor, -1);
  const partial = anchor.slice(0, 7) === today.slice(0, 7) && today < current.end;
  if (partial) {
    current.end = today;
    if (equalDays) previous.end = previous.start.slice(0, 8) + String(Math.min(Number(today.slice(8)), Number(previous.end.slice(8)))).padStart(2, "0");
  }
  return { current, previous, partial, a: cashEconomics({ period: "custom", ...current }), b: cashEconomics({ period: "custom", ...previous }) };
}
function cashDelta(current, previous, count = false) {
  if (current === null || previous === null) return 'No disponible';
  const delta = current - previous;
  const percent = previous === 0 ? (current === 0 ? '0 %' : 'sin base porcentual') : new Intl.NumberFormat("es-AR", { maximumFractionDigits: 1 }).format(delta / Math.abs(previous) * 100) + ' %';
  return '<strong class="' + (delta < 0 ? 'negative' : 'positive') + '">' + (delta > 0 ? '+' : '') + (count ? delta : money(delta)) + '</strong><small>' + percent + '</small>';
}
function cashChart(title, rows, field) {
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.data[field] || 0)));
  return '<article class="panel cash-chart"><h3>' + esc(title) + '</h3><div class="cash-bars">' + rows.map((r) => {
    const value = r.data[field];
    return '<div class="cash-bar-row"><span>' + esc(/^\d{4}-\d{2}/.test(r.month) ? r.month.slice(0, 7) : r.month) + '</span><div class="cash-bar-track" aria-hidden="true"><i class="' + (value < 0 ? 'negative-bar' : '') + '" style="width:' + (Math.abs(value || 0) / max * 100) + '%"></i></div><b>' + (value === null ? 'Sin dato' : money(value)) + '</b></div>';
  }).join('') + '</div></article>';
}
function cashHistory(range) {
  const anchor = range.to, months = state.cashHistoryMonths || 6;
  const rows = Array.from({ length: months }, (_, i) => {
    const month = cashMonth(anchor, i - months + 1);
    return { month: month.start, data: cashEconomics({ period: "custom", ...month }) };
  });
  const cmp = cashComparison(anchor, state.cashEqualDays !== false);
  const comparisonFields = [['Ingresos reales', 'income'], ['Costo de repuestos', 'cost'], ['Mano de obra bruta', 'services'], ['Resultado económico orientativo', 'economic'], ['Resultado de caja', 'net'], ['Órdenes ingresadas', 'orders']];
  const columns = [['Trabajos', 'orders'], ['Total cobrado', 'payment'], ['Mano de obra bruta', 'services'], ['Repuestos facturados', 'parts'], ['Costo de repuestos', 'cost'], ['Otros egresos', 'otherExpenses'], ['Resultado de caja', 'net'], ['Pendiente actual', 'due']];
  return '<section class="cash-history"><div class="toolbar"><div><h2>3. Historial económico y comparaciones</h2><p>Meses calendario hasta ' + esc(cashMonthLabel(anchor)) + '. La ventana histórica termina en el mes de la fecha hasta del filtro; incluye meses anteriores al período.</p></div><label>Ventana histórica<select id="cashHistoryMonths"><option value="6" ' + (months === 6 ? 'selected' : '') + '>6 meses</option><option value="12" ' + (months === 12 ? 'selected' : '') + '>12 meses</option></select></label></div><div class="cash-history-table"><table><thead><tr><th>Mes y año</th>' + columns.map(([label]) => '<th>' + label + '</th>').join('') + '</tr></thead><tbody>' + rows.slice().reverse().map((r) => '<tr><td data-label="Mes"><button class="ghost" data-cash-month="' + r.month + '">' + esc(cashMonthLabel(r.month)) + '</button></td>' + columns.map(([label, field]) => '<td data-label="' + label + '">' + (r.data[field] === null ? 'No disponible' : field === 'orders' ? r.data[field] : money(r.data[field])) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div><p class="muted">Trabajos por FechaIngreso; excluye órdenes canceladas. Pendientes calculados con todos los cobros vigentes a hoy: no son una foto del cierre mensual. Los meses se recalculan con los registros actuales.</p><div class="cash-chart-grid">' + cashChart('Ingresos reales mensuales', rows, 'income') + cashChart('Costo histórico de repuestos', rows, 'cost') + cashChart('Mano de obra bruta mensual', rows, 'services') + cashChart('Resultado económico orientativo', rows, 'economic') + '</div><section class="panel"><h3>Comparación: ' + esc(cashMonthLabel(anchor)) + ' / ' + esc(cashMonthLabel(cmp.previous.start)) + '</h3><p>' + (cmp.partial ? 'Mes actual parcial. ' : 'Meses calendario. ') + esc(cmp.current.start + ' al ' + cmp.current.end + ' frente a ' + cmp.previous.start + ' al ' + cmp.previous.end) + '</p>' + (cmp.partial ? '<label class="cash-check"><input id="cashEqualDays" type="checkbox" ' + (state.cashEqualDays !== false ? 'checked' : '') + '>Comparar la misma cantidad de días (limitada a la duración del mes anterior)</label>' : '') + '<div class="cash-comparison">' + comparisonFields.map(([label, field]) => '<article><span>' + label + '</span>' + cashDelta(cmp.a[field], cmp.b[field], field === 'orders') + '<small>Actual: ' + (cmp.a[field] === null ? 'N/D' : field === 'orders' ? cmp.a[field] : money(cmp.a[field])) + ' · Anterior: ' + (cmp.b[field] === null ? 'N/D' : field === 'orders' ? cmp.b[field] : money(cmp.b[field])) + '</small></article>').join('') + '</div></section></section>';
}
function cashDashboard() {
  if (!isAdmin()) return;
  const filter = state.cashFilter, range = cashEconomicRange(filter);
  const periods = [['today', 'Hoy'], ['yesterday', 'Ayer'], ['week', 'Esta semana'], ['previousWeek', 'Semana anterior'], ['month', 'Este mes'], ['previousMonth', 'Mes anterior'], ['year', 'Este año'], ['custom', 'Período personalizado']];
  const records = cashRecords(), summary = cashEconomics(filter);
  const mediums = Object.entries(summary.byMedium).sort(([a], [b]) => a.localeCompare(b, 'es'));
  const filters = '<section class="cash-filters panel"><label>Período<select id="cashPeriod">' + periods.map(([value, label]) => '<option value="' + value + '" ' + (filter.period === value ? 'selected' : '') + '>' + label + '</option>').join('') + '</select></label><label ' + (filter.period === 'custom' ? '' : 'hidden') + '>Desde<input id="cashStart" type="date" value="' + esc(filter.start) + '"></label><label ' + (filter.period === 'custom' ? '' : 'hidden') + '>Hasta<input id="cashEnd" type="date" value="' + esc(filter.end) + '"></label><p>' + (range.valid ? esc(range.from + ' al ' + range.to) + ' · Hora de Argentina' : 'Completá ambas fechas y verificá que desde no sea posterior a hasta.') + '</p></section>';
  $('#content').innerHTML = '<div class="cash-economic"><div class="toolbar cash-toolbar"><div><h2>Caja y control económico</h2><p>Cobros reales separados de los valores de las órdenes.</p></div><div class="cash-actions"><button data-cash-add="Ingreso">+ Registrar ingreso</button><button class="ghost" data-cash-add="Egreso">− Registrar egreso</button></div></div>' + filters + (range.valid ? '<section><h2>1. Resumen económico</h2><h3>Caja real</h3><div class="cash-economic-grid">' +
    cashMetric('Total cobrado de órdenes', summary.payment, 'Pagos vigentes por fecha de cobro', 'income') +
    cashMetric('Otros ingresos', summary.manualIncome, 'Incluye aportes; no son ventas', 'income') +
    cashMetric('Egresos efectivamente realizados', summary.expense, 'Incluye compras, gastos y retiros', 'expense') +
    cashMetric('Resultado de caja', summary.net, 'Cobros + ingresos manuales − egresos', summary.net < 0 ? 'expense' : 'income') +
    cashMetric('Compras de repuestos pagadas', summary.purchases, 'Solo categoría Compra de repuestos', 'expense') +
    cashMetric('Otros egresos del taller', summary.otherExpenses, 'Excluye compras identificadas y retiros', 'expense') +
    cashMetric('Retiros', summary.withdrawals, 'Salida de caja; no gasto operativo', 'expense') +
    '</div><h3>Resumen económico de trabajos</h3><p>Órdenes por fecha de ingreso, no por fecha de terminación ni comprobante fiscal. Mano de obra y repuestos antes del descuento global. ' + summary.orders + ' órdenes incluidas; ' + summary.cancelled + ' canceladas excluidas (sus cobros vigentes permanecen en Caja).</p><div class="cash-economic-grid">' +
    cashMetric('Mano de obra facturada / bruta', summary.services, 'Subtotal de conceptos Servicio') +
    cashMetric('Repuestos facturados / venta', summary.parts, 'Subtotal de conceptos Repuesto') +
    cashMetric('Otros conceptos', summary.unclassified, 'No se atribuyen a mano de obra') +
    cashMetric('Descuentos', summary.discounts, 'Globales, sin distribuir por concepto') +
    cashMetric('Total neto de trabajos', summary.total, 'Conceptos menos descuento; mínimo cero por orden') +
    cashMetric('Pendiente actual de cobro', summary.due, 'De estas órdenes; usa todos sus pagos vigentes') +
    cashMetric('Saldos a favor', summary.credit, 'Sobrepagos, sin compensar deudas de otras órdenes') +
    cashMetric('Costo de adquisición de repuestos', summary.cost, 'No existe costo histórico por concepto') +
    cashMetric('Margen después del costo', summary.margin, 'Total neto de trabajos − costo histórico') +
    cashMetric('Resultado económico orientativo', summary.economic, 'Margen − otros egresos; no es ganancia contable', summary.economic === null ? '' : summary.economic < 0 ? 'expense' : 'income') +
    '</div><aside class="panel cash-data-note"><strong>Alcance de los datos</strong><p>El catálogo tiene Costo y PrecioVenta actuales, pero las órdenes solo guardan el valor de venta. Cuando hay repuestos, el costo histórico, el margen y el resultado económico no están disponibles. Nunca se reemplaza el costo por el precio de venta.</p><p>Las compras pagadas ya están incluidas una sola vez en egresos. Los gastos históricos en Insumos u Otras categorías no permiten identificar compras de repuestos: no se reclasifican automáticamente. El resultado económico es orientativo, combina trabajos ingresados y otros egresos pagados; no contempla devengamientos ni inventario.</p><p>Mano de obra = total bruto de conceptos − repuestos − otros conceptos. El descuento global se informa aparte. Los cobros parciales no se distribuyen artificialmente entre mano de obra y repuestos.</p></aside></section><section><h2>2. Movimientos de caja</h2><section class="panel cash-mediums"><h3>Flujo neto por medio</h3><p>Sin saldo de apertura.</p><div class="cash-medium-list">' + mediums.map(([medium, amount]) => '<div><span>' + esc(medium) + '</span><b class="' + (amount < 0 ? 'negative' : 'positive') + '">' + money(amount) + '</b></div>').join('') + '</div></section>' + cashChart('Distribución de ingresos y egresos del período', [{ month: 'Cobros', data: { value: summary.payment } }, { month: 'Otros ingresos', data: { value: summary.manualIncome } }, { month: 'Compras', data: { value: -summary.purchases } }, { month: 'Otros egresos', data: { value: -summary.otherExpenses } }, { month: 'Retiros', data: { value: -summary.withdrawals } }], 'value') + '<p>' + records.length + ' movimientos en el período.</p><div class="cash-list">' + (records.map(cashRecordCard).join('') || '<div class="empty">No hay movimientos en este período.</div>') + '</div></section>' + cashHistory(range) : '<p role="status">Seleccioná un período válido para consultar los datos.</p>') + '</div>';
  const updateFilter = () => {
    const oldRange = cashEconomicRange(state.cashFilter);
    const period = $('#cashPeriod').value;
    state.cashFilter = { period, start: $('#cashStart').value, end: $('#cashEnd').value };
    if (period === 'custom' && !state.cashFilter.start && !state.cashFilter.end) {
      state.cashFilter.start = oldRange.from;
      state.cashFilter.end = oldRange.to;
    }
    cashDashboard();
  };
  $('#cashPeriod').onchange = updateFilter;
  $('#cashStart').onchange = updateFilter;
  $('#cashEnd').onchange = updateFilter;
  $('#cashHistoryMonths')?.addEventListener('change', (event) => { state.cashHistoryMonths = Number(event.target.value); cashDashboard(); });
  $('#cashEqualDays')?.addEventListener('change', (event) => { state.cashEqualDays = event.target.checked; cashDashboard(); });
  document.querySelectorAll('[data-cash-month]').forEach((button) => { button.onclick = () => { state.cashFilter = { period: 'custom', ...cashMonth(button.dataset.cashMonth) }; cashDashboard(); $('#cashPeriod').focus(); }; });
  document.querySelectorAll('[data-cash-add]').forEach((button) => { button.onclick = () => cashForm(button.dataset.cashAdd); });
  document.querySelectorAll('[data-cash-order]').forEach((button) => { button.onclick = () => orderDetail(button.dataset.cashOrder); });
  document.querySelectorAll('[data-cash-edit-payment]').forEach((button) => { button.onclick = () => form('Pagos', button.dataset.cashEditPayment); });
  document.querySelectorAll('[data-cash-cancel-payment]').forEach((button) => { button.onclick = () => cancelPaymentModal(button.dataset.cashCancelPayment); });
}
function cashAmount(value) {
  const raw = String(value || "")
    .trim()
    .replace(/\s/g, "");
  let normalized;
  if (/^\d{1,3}(?:\.\d{3})*,\d+$/.test(raw))
    normalized = raw.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(?:,\d{3})*\.\d+$/.test(raw))
    normalized = raw.replace(/,/g, "");
  else if (/^\d{1,3}(?:\.\d{3})+$/.test(raw))
    normalized = raw.replace(/\./g, "");
  else if (/^\d+,\d+$/.test(raw)) normalized = raw.replace(",", ".");
  else if (/^\d+(?:\.\d+)?$/.test(raw)) normalized = raw;
  else return null;
  const amount = Number(normalized);
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}
function cashForm(type) {
  if (!isAdmin()) return;
  state.activeOrderId = "";
  state.galleryRequest += 1;
  const categories =
    type === "Ingreso"
      ? ["Aporte", "Otros ingresos"]
      : [
          "Compra de repuestos",
          "Insumos",
          "Servicios",
          "Herramientas",
          "Alquiler",
          "Impuestos",
          "Retiro",
          "Otros gastos",
        ];
  const date = new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 16);
  $("#content").innerHTML =
    `<div class="toolbar"><div><h2>Registrar ${type.toLowerCase()}</h2><p class="muted">Movimiento manual. Los cobros de órdenes se registran automáticamente desde Pagos.</p></div><button class="ghost" id="back">Volver a Caja</button></div><form id="cashForm" class="panel"><div class="fields"><label>Tipo<input name="Tipo" value="${type}" readonly></label><label>Categoría<select name="Categoria" required><option value="">Seleccionar…</option>${categories.map((category) => `<option value="${esc(category)}">${esc(category)}</option>`).join("")}</select></label><label>Descripción<input name="Descripcion" required maxlength="250"></label><label>Importe<input name="Importe" type="text" inputmode="decimal" placeholder="0,00" required></label><label>Medio<select name="Medio" required><option value="">Seleccionar…</option>${["Efectivo", "Transferencia", "Débito", "Crédito", "QR"].map((medium) => `<option value="${esc(medium)}">${esc(medium)}</option>`).join("")}</select></label><label>Responsable<input name="Responsable" required maxlength="120"></label><label>Fecha y hora<input name="Fecha" type="datetime-local" value="${date}" required></label></div><button id="cashSubmit" type="submit">Guardar ${type.toLowerCase()}</button></form>`;
  $("#back").onclick = () => {
    state.view = "Caja";
    render();
  };
  $("#cashForm").onsubmit = async (event) => {
    event.preventDefault();
    const record = Object.fromEntries(new FormData(event.target));
    record.Categoria = record.Categoria.trim();
    record.Descripcion = record.Descripcion.trim();
    record.Responsable = record.Responsable.trim();
    record.Importe = cashAmount(record.Importe);
    const selectedDate = cashEconomicDate(record.Fecha);
    if (
      !record.Categoria ||
      !record.Descripcion ||
      !record.Responsable ||
      !record.Importe ||
      !["Efectivo", "Transferencia", "Débito", "Crédito", "QR"].includes(
        record.Medio,
      ) ||
      !selectedDate
    ) {
      toast("Revisá los datos del movimiento antes de guardar.");
      return;
    }
    record.Fecha = selectedDate.toISOString();
    const submit = $("#cashSubmit");
    submit.disabled = true;
    await withSession(async () => {
      await api("save", { table: "Movimientos_Caja", record });
      toast("Movimiento de caja guardado correctamente");
      state.view = "Caja";
      await load();
    });
    submit.disabled = false;
  };
}
const INTAKE_DRAFT_KEY = "motomania.intake.draft.v1";
const INTAKE_AUTOSAVE_DELAY = 350;
const MAX_INTAKE_PHOTOS = 8;
const MAX_INTAKE_PHOTO_BYTES = 12 * 1024 * 1024;
let intakeAutosaveTimer = 0;
function intakeBlank() {
  return {
    id: crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random()}`,
    step: 1,
    clientMode: "existing",
    clientId: "",
    client: {},
    motoMode: "existing",
    motoId: "",
    moto: {},
    reception: {
      FechaIngreso: localToday(),
      Estado: "Recibida",
      Kilometraje: "",
      Problema: "",
      Observaciones: "",
      FechaPrometida: "",
      Descuento: "",
    },
    photos: [],
    jobs: [],
    advance: {
      Importe: "",
      Medio: "Efectivo",
      Fecha: localToday(),
      Observaciones: "",
    },
    confirmed: {},
    updatedAt: "",
  };
}
function loadIntakeDraft() {
  try {
    const draft = JSON.parse(localStorage.getItem(INTAKE_DRAFT_KEY) || "null");
    return draft && draft.id && !draft.completed ? draft : null;
  } catch (_) {
    return null;
  }
}
function persistIntake() {
  if (!state.intake) return;
  state.intake.updatedAt = new Date().toISOString();
  const { files, photos, ...draft } = state.intake;
  draft.photos = [];
  draft.photoReselectRequired = Boolean(
    files?.length || state.intake.photoReselectRequired,
  );
  try {
    localStorage.setItem(INTAKE_DRAFT_KEY, JSON.stringify(sanitizeDraftForRole(draft, state.role)));
  } catch (_) {
    toast("No se pudo guardar el borrador local.");
  }
}
function queueIntakePersist(capture = true) {
  if (!state.intake) return;
  if (capture) captureIntake();
  clearTimeout(intakeAutosaveTimer);
  intakeAutosaveTimer = setTimeout(
    () => persistIntake(),
    INTAKE_AUTOSAVE_DELAY,
  );
}
function revokeIntakeFiles(intake) {
  (intake?.files || []).forEach((item) => {
    if (item.url) URL.revokeObjectURL(item.url);
  });
}
function discardIntake() {
  clearTimeout(intakeAutosaveTimer);
  revokeIntakeFiles(state.intake);
  localStorage.removeItem(INTAKE_DRAFT_KEY);
  state.intake = null;
}
function startIntake(draft = null) {
  clearTimeout(intakeAutosaveTimer);
  state.view = "intake";
  state.intake = draft
    ? {
        ...draft,
        files: [],
        photos: [],
        photoReselectRequired: Boolean(draft.photoReselectRequired),
      }
    : { ...intakeBlank(), files: [] };
  renderIntake(false);
  if (state.intake.photoReselectRequired)
    toast(
      "El borrador fue recuperado. Por seguridad, las fotos y videos deben seleccionarse nuevamente.",
    );
}
function intakeClient() {
  return state.intake.clientId
    ? (state.db.Clientes || []).find(
        (x) => x.IDCliente === state.intake.clientId,
      )
    : state.intake.client;
}
function intakeMoto() {
  return state.intake.motoId
    ? (state.db.Motos || []).find((x) => x.IDMoto === state.intake.motoId)
    : state.intake.moto;
}
function intakeControls() {
  const i = state.intake;
  return `<div class="intake-controls"><button class="ghost" id="intakeCancel">Cancelar</button><button class="ghost" id="intakeDraft">Guardar borrador</button>${i.step > 1 ? '<button class="ghost" id="intakePrev">Anterior</button>' : ""}${i.step < 7 ? '<button id="intakeNext">Siguiente</button>' : '<button id="intakeConfirm">CONFIRMAR INGRESO</button>'}</div>`;
}
function intakeCatalog() {
  const available = (row) =>
    !["false", "0", "no", "inactivo"].includes(
      String(row?.Activo ?? "")
        .trim()
        .toLowerCase(),
    );
  return [
    ...(state.db.Servicios || [])
      .filter((row) => available(row) && String(row.Nombre || "").trim())
      .map((row) => ({
        type: "Servicio",
        name: String(row.Nombre).trim(),
        price: row.PrecioSugerido,
      })),
    ...(state.db.Repuestos || [])
      .filter((row) => available(row) && String(row.Descripcion || "").trim())
      .map((row) => ({
        type: "Repuesto",
        name: String(row.Descripcion).trim(),
        price: row.PrecioVenta,
      })),
  ];
}
function renderIntake(capture = true) {
  if (capture) captureIntake();
  queueIntakePersist(false);
  const catalogTables = ["Servicios", "Repuestos"];
  const catalogStates = catalogTables.map((table) => ({
    table,
    status: state.tableStatus?.[table]?.status || "unloaded",
    error: state.tableStatus?.[table]?.error,
  }));
  const catalogErrors = catalogStates.filter(
    (catalog) => catalog.status === "error",
  );

  if (catalogErrors.length) {
    $("#content").innerHTML = `
      <div class="intake-head">
        <div>
          <h2>NUEVO INGRESO</h2>
          <p class="error">No se pudieron cargar los catálogos: ${catalogErrors.map((catalog) => `${catalog.table}${catalog.error ? ` (${esc(catalog.error)})` : ""}`).join(", ")}.</p>
          <button type="button" id="retryIntakeCatalogs">Reintentar carga</button>
        </div>
      </div>
    `;
    $("#retryIntakeCatalogs").onclick = async (event) => {
      const button = event.currentTarget;
      if (button.disabled) return;
      button.disabled = true;
      button.textContent = "Reintentando carga...";
      try {
        await ensureTablesLoaded(["Servicios", "Repuestos"], { retry: true });
        if (state.view === "intake" && state.intake) render();
      } catch (_) {
        if (state.view === "intake" && state.intake) render();
      }
    };
    return;
  }

  if (catalogStates.some((catalog) => catalog.status === "unloaded")) {
    $("#content").innerHTML = `
      <div class="intake-head">
        <div>
          <h2>NUEVO INGRESO</h2>
          <p class="muted">Cargando servicios y repuestos...</p>
        </div>
      </div>
    `;
    ensureTablesLoaded(["Servicios", "Repuestos"])
      .then(() => {
        if (state.view === "intake" && state.intake) render();
      })
      .catch(() => {
        if (state.view === "intake" && state.intake) render();
      });
    return;
  }

  if (catalogStates.some((catalog) => catalog.status === "loading")) {
    $("#content").innerHTML = `
      <div class="intake-head">
        <div>
          <h2>NUEVO INGRESO</h2>
          <p class="muted">Cargando servicios y repuestos...</p>
        </div>
      </div>
    `;
    return;
  }

  const i = state.intake,
    client = intakeClient(),
    bike = intakeMoto();
  const steps = [
    "Cliente",
    "Moto",
    "Recepción",
    "Fotos y videos",
    "Presupuesto",
    "Anticipo",
    "Confirmación",
  ];
  const progress = `<div class="intake-progress">${steps.map((name, index) => `<button class="${index + 1 === i.step ? "active" : index + 1 < i.step ? "done" : ""}" data-intake-step="${index + 1}" type="button"><span>${index + 1}</span>${name}</button>`).join("")}</div>`;
  let body = "";
  if (i.step === 1) {
    const q = (i.clientQuery || "").toLowerCase();
    const matches = (state.db.Clientes || [])
      .filter((x) =>
        [x.Nombre, x.DNI, x.Telefono].join(" ").toLowerCase().includes(q),
      )
      .slice(0, 8);
    body = `<div class="fields"><label>Buscar cliente<input id="intakeClientSearch" value="${esc(i.clientQuery || "")}" placeholder="Nombre, DNI o teléfono"></label><label>Opción<select id="intakeClientMode"><option value="existing" ${i.clientMode === "existing" ? "selected" : ""}>Cliente existente</option><option value="new" ${i.clientMode === "new" ? "selected" : ""}>Nuevo cliente</option></select></label></div>${i.clientMode === "existing" ? `<div class="intake-options">${matches.map((x) => `<button type="button" class="${i.clientId === x.IDCliente ? "selected" : ""}" data-intake-client="${esc(x.IDCliente)}"><b>${esc(x.Nombre)}</b><small>${esc(x.Telefono || x.DNI || "Sin contacto")}</small></button>`).join("") || '<p class="muted">Buscá o registrá un cliente nuevo.</p>'}</div>` : `<div class="fields"><label>Nombre<input data-intake-client-field="Nombre" value="${esc(i.client.Nombre || "")}" required></label><label>WhatsApp *<input data-intake-client-field="WhatsApp" value="${esc(i.client.WhatsApp || "")}" required></label><label>DNI<input data-intake-client-field="DNI" value="${esc(i.client.DNI || "")}"></label><label>Domicilio<input data-intake-client-field="Domicilio" value="${esc(i.client.Domicilio || "")}"></label><label>Observaciones<textarea data-intake-client-field="Observaciones">${esc(i.client.Observaciones || "")}</textarea></label></div>`}`;
  } else if (i.step === 2) {
    const bikes = client?.IDCliente
      ? (state.db.Motos || []).filter((x) => x.IDCliente === client.IDCliente)
      : [];
    body = `<p class="muted">Cliente: <b>${esc(client?.Nombre || "Sin seleccionar")}</b></p><div class="fields"><label>Opción<select id="intakeMotoMode"><option value="existing" ${i.motoMode === "existing" ? "selected" : ""}>Moto existente</option><option value="new" ${i.motoMode === "new" ? "selected" : ""}>Nueva moto</option></select></label></div>${i.motoMode === "existing" ? `<div class="intake-options">${bikes.map((x) => `<button type="button" class="${i.motoId === x.IDMoto ? "selected" : ""}" data-intake-moto="${esc(x.IDMoto)}"><b>${esc([x.Patente, x.Marca, x.Modelo].filter(Boolean).join(" · "))}</b></button>`).join("") || '<p class="muted">No hay motos para este cliente. Registrá una nueva.</p>'}</div>` : `<div class="fields">${["Patente", "Marca", "Modelo", "Cilindrada", "Anio", "Color", "Chasis", "Observaciones"].map((field) => `<label>${field}<input data-intake-moto-field="${field}" value="${esc(i.moto[field] || "")}" ${["Patente", "Marca", "Modelo"].includes(field) ? "required" : ""}></label>`).join("")}</div>`}`;
  } else if (i.step === 3) {
    body = `<div class="fields"><label>Fecha de ingreso<input data-intake-reception="FechaIngreso" type="date" value="${esc(i.reception.FechaIngreso)}" required></label><label>Kilometraje<input data-intake-reception="Kilometraje" type="number" min="0" value="${esc(i.reception.Kilometraje)}"></label><label>Estado<input value="Recibida" readonly></label><label>Fecha prometida<input data-intake-reception="FechaPrometida" type="date" value="${esc(i.reception.FechaPrometida)}"></label><label class="intake-wide">Problema informado<textarea data-intake-reception="Problema" required>${esc(i.reception.Problema)}</textarea></label><label class="intake-wide">Observaciones<textarea data-intake-reception="Observaciones">${esc(i.reception.Observaciones)}</textarea></label></div>`;
  } else if (i.step === 4) {
    body = `<p class="muted">Las fotos y videos se subirán sólo después de crear la orden. Los borradores no conservan archivos seleccionados. Los videos se preparan automáticamente a 10 segundos y 480p, conservando el audio.</p><div class="intake-photo-actions photo-source-actions"><label class="photo-source-button photo-source-camera"><span class="photo-source-icon" aria-hidden="true">📷</span><span><strong>Sacar foto</strong><small>Abre la cámara del dispositivo</small></span><input id="intakeCamera" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" multiple hidden></label><label class="photo-source-button photo-source-video"><span class="photo-source-icon" aria-hidden="true">🎥</span><span><strong>Grabar video</strong><small>Usa la cámara cuando el dispositivo lo permite</small></span><input id="intakeVideo" type="file" accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov" capture="environment" hidden></label><label class="photo-source-button photo-source-file"><span class="photo-source-icon" aria-hidden="true">🖼️</span><span><strong>Elegir archivos</strong><small>Fotos o videos existentes</small></span><input id="intakeFiles" type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov" multiple hidden></label></div><div id="intakePreviews" class="intake-previews"></div>`;
  } else if (i.step === 5) {
    const catalog = intakeCatalog();
    const conceptControl = catalog.length
      ? `<div class="fields"><label>Concepto<select id="intakeJobCatalog"><option value="">Seleccionar…</option>${catalog.map((item, index) => `<option value="${index}" data-type="${esc(item.type)}" data-name="${esc(item.name)}" data-price="${esc(item.price || "")}">${esc(item.type)} · ${esc(item.name)}</option>`).join("")}</select></label><label>Cantidad<input id="intakeJobQty" type="number" min="1" value="1"></label><label>Precio<input id="intakeJobPrice" type="number" min="0" step="any"></label><div><button type="button" id="intakeAddJob">Agregar concepto</button></div></div>`
      : '<div class="empty">No hay conceptos disponibles. Cargá un servicio o repuesto activo para armar el presupuesto.</div>';
    body = `${conceptControl}<div class="intake-jobs">${i.jobs.map((job, index) => `<div><span>${esc(job.Tipo)} · ${esc(job.Descripcion)} × ${esc(job.Cantidad)}</span><b>${money(Number(job.Cantidad) * Number(job.PrecioUnitario))}</b><button type="button" data-intake-remove-job="${index}">Quitar</button></div>`).join("") || '<p class="muted">Opcional: podés continuar sin presupuesto.</p>'}</div><label>Descuento<input data-intake-reception="Descuento" type="number" min="0" step="any" value="${esc(i.reception.Descuento)}"></label>`;
  } else if (i.step === 6) {
    body = `<p class="muted">Opcional. Se registrará sólo en Pagos y aparecerá en Caja como cobro de orden.</p><div class="fields"><label>Importe<input data-intake-advance="Importe" type="number" min="0" step="any" value="${esc(i.advance.Importe)}"></label><label>Medio<select data-intake-advance="Medio">${["Efectivo", "Transferencia", "Débito", "Crédito", "QR"].map((x) => `<option ${i.advance.Medio === x ? "selected" : ""}>${x}</option>`).join("")}</select></label><label>Fecha<input data-intake-advance="Fecha" type="date" value="${esc(i.advance.Fecha)}"></label><label>Observaciones<input data-intake-advance="Observaciones" value="${esc(i.advance.Observaciones)}"></label></div>`;
  } else {
    const total =
      i.jobs.reduce(
        (sum, x) => sum + Number(x.Cantidad) * Number(x.PrecioUnitario),
        0,
      ) - Number(i.reception.Descuento || 0);
    body = `<div class="intake-summary"><p><b>Cliente:</b> ${esc(client?.Nombre || "Nuevo cliente")}</p><p><b>Moto:</b> ${esc([bike?.Patente, bike?.Marca, bike?.Modelo].filter(Boolean).join(" · ") || "Nueva moto")}</p><p><b>Problema:</b> ${esc(i.reception.Problema)}</p><p><b>Fotos:</b> ${(i.files || []).length} seleccionada(s)</p><p><b>Presupuesto:</b> ${money(Math.max(0, total))}</p><p><b>Anticipo:</b> ${i.advance.Importe ? money(Number(i.advance.Importe)) : "Sin anticipo"}</p></div>`;
  }
  $("#content").innerHTML =
    `<div class="intake-head"><div><h2>NUEVO INGRESO</h2><p class="muted">Recepción guiada de motocicletas.</p></div></div>${progress}<section class="panel intake-panel"><h3>${steps[i.step - 1]}</h3>${body}</section>${intakeControls()}`;
  if (i.step === 4) refreshIntakePreviews();
  if (i.step === 7 && (i.files || []).length) {
    const stateText = i.files
      .map(
        (file) =>
          `${file.file.name}: ${file.status === "saved" ? "guardada" : file.status === "error" ? "pendiente por error" : file.status === "processing" ? "preparando video" : file.status === "uploading" ? "subiendo" : "seleccionada"}`,
      )
      .join(" · ");
    const status = document.createElement("p");
    status.className = "muted intake-photo-status";
    status.textContent = `Estado de archivos: ${stateText}`;
    $(".intake-panel").append(status);
  }
  wireIntake();
}
function refreshIntakePreviews() {
  const root = $("#intakePreviews"),
    intake = state.intake;
  if (!root || !intake) return;
  root.replaceChildren();
  if (!(intake.files || []).length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "No se seleccionaron fotos ni videos.";
    root.append(empty);
    return;
  }
  intake.files.forEach((item, index) => {
    const card = document.createElement("div");
    const image = document.createElement(isVideoFile(item.file) ? "video" : "img");
    const status = document.createElement("small");
    const remove = document.createElement("button");
    image.src = item.url;
    image.alt = "Previsualización";
    if (image.tagName === "VIDEO") {
      image.muted = true;
      image.preload = "metadata";
      image.setAttribute("aria-label", "Previsualización de video");
    }
    status.textContent =
      item.status === "processing"
        ? "Preparando video…"
        : item.status === "uploading"
        ? "Subiendo…"
        : item.status === "saved"
          ? "Guardada"
          : item.status === "error"
            ? `Error: ${item.error || "pendiente"}`
            : "Seleccionada";
    remove.type = "button";
    remove.textContent = "Quitar";
    remove.disabled = item.status === "processing" || item.status === "uploading";
    remove.onclick = () => {
      const removed = intake.files.splice(index, 1)[0];
      if (removed?.url) URL.revokeObjectURL(removed.url);
      intake.photos = intake.files.map((file) => ({
        name: file.file.name,
        type: file.file.type,
        status: file.status || "selected",
      }));
      intake.photoReselectRequired = false;
      queueIntakePersist(false);
      refreshIntakePreviews();
    };
    card.append(image, status, remove);
    root.append(card);
  });
}
function captureIntake() {
  if (!state.intake) return;
  const i = state.intake;
  document.querySelectorAll("[data-intake-client-field]").forEach((el) => {
    i.client[el.dataset.intakeClientField] = el.value;
  });
  document.querySelectorAll("[data-intake-moto-field]").forEach((el) => {
    i.moto[el.dataset.intakeMotoField] = el.value;
  });
  document.querySelectorAll("[data-intake-reception]").forEach((el) => {
    i.reception[el.dataset.intakeReception] = el.value;
  });
  document.querySelectorAll("[data-intake-advance]").forEach((el) => {
    i.advance[el.dataset.intakeAdvance] = el.value;
  });
}
function validIntakeStep() {
  const i = state.intake;
  captureIntake();
  if (
    i.step === 1 &&
    (i.clientMode === "existing"
      ? !i.clientId
      : !i.client.Nombre.trim() || !i.client.WhatsApp?.trim())
  )
    return "Seleccioná o completá un cliente.";
  if (
    i.step === 2 &&
    (i.motoMode === "existing"
      ? !i.motoId
      : !i.moto.Patente.trim() || !i.moto.Marca.trim() || !i.moto.Modelo.trim())
  )
    return "Seleccioná o completá una moto.";
  if (
    i.step === 3 &&
    (!i.reception.FechaIngreso || !i.reception.Problema.trim())
  )
    return "Completá fecha y problema informado.";
  if (
    i.step === 6 &&
    i.advance.Importe &&
    (!Number.isFinite(Number(i.advance.Importe)) ||
      Number(i.advance.Importe) <= 0)
  )
    return "El anticipo debe ser mayor que cero.";
  return "";
}
function wireIntake() {
  const i = state.intake;
  document.querySelectorAll("[data-intake-step]").forEach((button) => {
    button.onclick = () => {
      const target = Number(button.dataset.intakeStep);
      if (target > i.step + 1)
        return toast("Completá las etapas anteriores antes de avanzar.");
      const error = target > i.step ? validIntakeStep() : "";
      if (error) return toast(error);
      i.step = target;
      renderIntake();
    };
  });
  $("#intakeCancel").onclick = async () => {
    const shouldLeave = await confirmModal({
      title: "¿Salir del nuevo ingreso?",
      message:
        "Si salís ahora, los cambios que no hayas guardado como borrador se perderán.",
      cancelText: "Seguir cargando",
      confirmText: "Salir del ingreso",
      danger: true,
    });
    if (!shouldLeave) return;
    state.intake = null;
    state.view = "dashboard";
    render();
  };
  $("#intakeDraft").onclick = () => {
    captureIntake();
    persistIntake();
    toast(
      "Borrador guardado. Las fotos deberán seleccionarse nuevamente al recuperarlo.",
    );
  };
  $("#intakePrev")?.addEventListener("click", () => {
    captureIntake();
    i.step -= 1;
    renderIntake();
  });
  $("#intakeNext")?.addEventListener("click", () => {
    const error = validIntakeStep();
    if (error) return toast(error);
    i.step += 1;
    renderIntake();
  });
  $("#intakeConfirm")?.addEventListener("click", confirmIntake);
  $("#intakeClientSearch")?.addEventListener("input", (event) => {
    i.clientQuery = event.target.value;
    renderIntake();
  });
  $("#intakeClientMode")?.addEventListener("change", (event) => {
    i.clientMode = event.target.value;
    i.clientId = "";
    i.motoId = "";
    renderIntake();
  });
  document.querySelectorAll("[data-intake-client]").forEach((button) => {
    button.onclick = () => {
      i.clientId = button.dataset.intakeClient;
      i.motoId = "";
      renderIntake();
    };
  });
  $("#intakeMotoMode")?.addEventListener("change", (event) => {
    i.motoMode = event.target.value;
    i.motoId = "";
    renderIntake();
  });
  document.querySelectorAll("[data-intake-moto]").forEach((button) => {
    button.onclick = () => {
      i.motoId = button.dataset.intakeMoto;
      renderIntake();
    };
  });
  const addFiles = (files) => {
    const selected = [...files];
    const typeAccepted = selected.filter(isSupportedMediaFile);
    const oversized = typeAccepted.filter(
      (file) =>
        file.size > (isVideoFile(file) ? MAX_SOURCE_VIDEO_BYTES : MAX_INTAKE_PHOTO_BYTES),
    );
    const available = Math.max(0, MAX_INTAKE_PHOTOS - i.files.length);
    const accepted = typeAccepted
      .filter(
        (file) =>
          file.size <=
          (isVideoFile(file) ? MAX_SOURCE_VIDEO_BYTES : MAX_INTAKE_PHOTO_BYTES),
      )
      .slice(0, available);
    const rejected = selected.length - typeAccepted.length;
    i.photos = i.files.map((item) => ({
      name: item.file.name,
      type: item.file.type,
      status: item.status || "selected",
    }));
    if (rejected)
      toast("Solo se admiten fotos JPG, PNG o WEBP y videos MP4, WebM o MOV.");
    if (oversized.length)
      toast(
        "Las fotos deben pesar hasta 12 MB y el video original hasta 250 MB para poder procesarlo en este dispositivo.",
      );
    if (
      typeAccepted.filter(
        (file) =>
          file.size <=
          (isVideoFile(file) ? MAX_SOURCE_VIDEO_BYTES : MAX_INTAKE_PHOTO_BYTES),
      )
        .length > available
    )
      toast(
        `Podés seleccionar hasta ${MAX_INTAKE_PHOTOS} archivos por ingreso.`,
      );
    accepted.forEach((file) =>
      i.files.push({
        file,
        url: URL.createObjectURL(file),
        status: "selected",
        uploadKey: uploadKey(`intake_${i.id}_${i.files.length}`),
      }),
    );
    i.photos = i.files.map((item) => ({
      name: item.file.name,
      type: item.file.type,
      status: item.status || "selected",
    }));
    if (accepted.length) {
      i.photoReselectRequired = false;
      queueIntakePersist(false);
      refreshIntakePreviews();
    }
  };
  $("#intakeCamera")?.addEventListener("change", (event) =>
    addFiles(event.target.files),
  );
  $("#intakeVideo")?.addEventListener("change", (event) =>
    addFiles(event.target.files),
  );
  $("#intakeFiles")?.addEventListener("change", (event) =>
    addFiles(event.target.files),
  );
  $("#intakeJobCatalog")?.addEventListener("change", (event) => {
    const option = event.target.selectedOptions[0];
    if (option?.value) $("#intakeJobPrice").value = option.dataset.price || "";
  });
  $("#intakeAddJob")?.addEventListener("click", () => {
    const option = $("#intakeJobCatalog").selectedOptions[0],
      qty = Number($("#intakeJobQty").value),
      price = Number($("#intakeJobPrice").value);
    if (
      !option?.value ||
      !Number.isFinite(qty) ||
      qty <= 0 ||
      !Number.isFinite(price) ||
      price < 0
    )
      return toast("Seleccioná un concepto, cantidad y precio válidos.");
    captureIntake();
    i.jobs.push({
      Tipo: option.dataset.type,
      Descripcion:
        option.dataset.name ||
        option.textContent.split(" · ").slice(1).join(" · "),
      Cantidad: qty,
      PrecioUnitario: price,
    });
    queueIntakePersist(false);
    renderIntake(false);
  });
  document.querySelectorAll("[data-intake-remove-job]").forEach((button) => {
    button.onclick = () => {
      captureIntake();
      i.jobs.splice(Number(button.dataset.intakeRemoveJob), 1);
      queueIntakePersist(false);
      renderIntake(false);
    };
  });
  document
    .querySelectorAll(
      "[data-intake-client-field],[data-intake-moto-field],[data-intake-reception],[data-intake-advance]",
    )
    .forEach((element) => {
      element.addEventListener("input", () => queueIntakePersist());
      element.addEventListener("change", () => queueIntakePersist());
    });
}
function applyIntakeResult(result) {
  const upsert = (table, row, key) => {
    if (!row) return;
    const rows = state.db[table] || (state.db[table] = []);
    const index = rows.findIndex((item) => item[key] === row[key]);
    if (index < 0) rows.push(row);
    else rows[index] = row;
  };
  upsert("Clientes", result.client, "IDCliente");
  upsert("Motos", result.moto, "IDMoto");
  upsert("Ordenes_Trabajo", result.order, "IDOrden");
  (result.details || []).forEach((row) =>
    upsert("Detalle_Trabajo", row, "IDDetalle"),
  );
  upsert("Pagos", result.payment, "IDPago");
  $("#summary").textContent =
    `${state.db.Clientes.length} clientes · ${state.db.Motos.filter(motoIsActive).length} motos activas · ${state.db.Ordenes_Trabajo.length} órdenes`;
}
function uploadKey(prefix = "photo") {
  const unique = crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}_${Math.random().toString(36).slice(2)}`;
  return `${prefix}_${unique}`.replace(/[^A-Za-z0-9_-]/g, "_");
}
function confirmUploadedPhoto(photo, orderId) {
  if (
    !photo ||
    photo.IDOrden !== orderId ||
    !photo.IDFoto ||
    !photo.DriveFileId ||
    !photo.NombreArchivo
  )
    throw Error("El servidor no confirmó el almacenamiento del archivo.");
  return photo;
}
async function uploadIntakePhotos(intake, orderId, setProgress) {
  const pending = (intake.files || [])
    .map((file, index) => ({ file, index }))
    .filter(({ index }) => !intake.files[index].confirmed);
  if (!pending.length) return [];
  let startedUploads = 0;
  const results = [];
  for (const { file, index } of pending) {
    startedUploads += 1;
    try {
      const encoded = await encodeMediaFile(file.file, (stage) => {
        file.status = stage;
        setProgress(
          stage === "processing"
            ? "Preparando video…"
            : isVideoFile(file.file)
              ? "Subiendo video…"
              : `Subiendo archivos (${startedUploads}/${pending.length})…`,
        );
        refreshIntakePreviews();
      });
      const saved = confirmUploadedPhoto(
        await api("uploadPhoto", {
          IDOrden: orderId,
          Tipo: "Ingreso",
          ...encoded,
          uploadKey:
            file.uploadKey ||
            (file.uploadKey = uploadKey(`intake_${intake.id}_${index}`)),
        }),
        orderId,
      );
      intake.files[index].confirmed = true;
      intake.files[index].status = "saved";
      intake.files[index].error = "";
      intake.photos = intake.files.map((item) => ({
        name: item.file.name,
        type: item.file.type,
        status: item.status || "selected",
      }));
      persistIntake();
      const existing = (state.db.Fotos || []).findIndex(
        (photo) => photo.IDFoto === saved.IDFoto,
      );
      if (existing < 0) state.db.Fotos.push(saved);
      else state.db.Fotos[existing] = saved;
      results.push({ status: "fulfilled", value: saved });
    } catch (error) {
      intake.files[index].status = "error";
      intake.files[index].error =
        error.message || "No se pudo preparar o subir el archivo.";
      intake.photos = intake.files.map((item) => ({
        name: item.file.name,
        type: item.file.type,
        status: item.status || "selected",
      }));
      persistIntake();
      results.push({ status: "rejected", reason: error });
    }
  }
  return results;
}
async function confirmIntake() {
  captureIntake();
  const intake = state.intake,
    client = intakeClient(),
    bike = intakeMoto();
  if (
    !client ||
    !bike ||
    !intake.reception.FechaIngreso ||
    !intake.reception.Problema.trim()
  )
    return toast("Completá cliente, moto y recepción antes de confirmar.");
  const submit = $("#intakeConfirm");
  if (!submit || submit.disabled) return;
  const started = performance.now();
  const setProgress = (message) => {
    if ($("#intakeConfirm")) $("#intakeConfirm").textContent = message;
  };
  submit.disabled = true;
  try {
    let orderId = intake.confirmed.orderId;
    if (!orderId) {
      setProgress("Guardando datos del ingreso…");
      const result = await api("saveIntake", {
        intakeId: intake.id,
        clientId: intake.clientId || "",
        client: intake.clientId
          ? null
          : {
              ...intake.client,
              Telefono:
                intake.client.WhatsApp?.trim() ||
                intake.client.Telefono?.trim() ||
                "",
            },
        motoId: intake.motoId || "",
        moto: intake.motoId ? null : intake.moto,
        order: isAdmin() ? { ...intake.reception, Estado: "Recibida" } : { FechaIngreso: intake.reception.FechaIngreso, Kilometraje: intake.reception.Kilometraje, Problema: intake.reception.Problema, Diagnostico: intake.reception.Diagnostico, FechaPrometida: intake.reception.FechaPrometida, Observaciones: intake.reception.Observaciones, Estado: "Recibida" },
        details: intake.jobs.map(
          ({ Tipo, Descripcion, Cantidad, PrecioUnitario }) => (isAdmin() ? {
            Tipo,
            Descripcion,
            Cantidad,
            PrecioUnitario,
          } : { Tipo, Descripcion, Cantidad }),
        ),
        advance: isAdmin() && intake.advance.Importe
          ? {
              Fecha: intake.advance.Fecha,
              Importe: Number(intake.advance.Importe),
              Medio: intake.advance.Medio,
              Observaciones: intake.advance.Observaciones,
            }
          : null,
      });
      applyIntakeResult(result);
      orderId = result.order.IDOrden;
      intake.confirmed = {
        ...intake.confirmed,
        clientId: result.client?.IDCliente || intake.clientId,
        motoId: result.moto?.IDMoto || intake.motoId,
        orderId,
        details: true,
        advance: Boolean(result.payment || !intake.advance.Importe),
      };
      intake.jobs.forEach((job) => {
        job.confirmed = true;
      });
      persistIntake();
    }
    const photoResults = await uploadIntakePhotos(intake, orderId, setProgress);
    const failedPhotos = photoResults.filter(
      (result) => result.status === "rejected",
    );
    if (failedPhotos.length) {
      persistIntake();
      const sessionFailure = failedPhotos.find(
        (result) => result.reason instanceof SessionExpiredError,
      );
      if (sessionFailure) {
        showLogin(sessionFailure.reason.message);
        return;
      }
      renderIntake();
      toast(
        `Los datos se guardaron. ${failedPhotos.length} fotografía${failedPhotos.length === 1 ? " quedó" : "s quedaron"} pendiente${failedPhotos.length === 1 ? "" : "s"}; reintentá confirmar.`,
      );
      return;
    }
    discardIntake();
    toast("Ingreso confirmado correctamente.");
    console.info(
      `[MOTOMANÍA] nuevo ingreso: ${(performance.now() - started).toFixed(0)} ms`,
    );
    state.view = "Ordenes_Trabajo";
    orderDetail(orderId);
  } catch (err) {
    persistIntake();
    if (err instanceof SessionExpiredError) showLogin(err.message);
    else
      toast(
        `No se pudo completar el ingreso. El borrador se conserva. ${err.message}`,
      );
  } finally {
    if ($("#intakeConfirm")) {
      $("#intakeConfirm").disabled = false;
      $("#intakeConfirm").textContent = "CONFIRMAR INGRESO";
    }
  }
}
function updateDbRecord(table, record, key) {
  if (!record) return;
  const rows = state.db[table] || (state.db[table] = []);
  const index = rows.findIndex((row) => row[key] === record[key]);
  if (index >= 0) rows[index] = { ...rows[index], ...record };
  else rows.push(record);
}
async function synchronizeAfterSave() {
  try {
    await load();
  } catch (error) {
    console.error(
      "[MOTOMANÍA] Registro guardado, error de sincronización",
      error,
    );
    toast(
      "El registro SE GUARDÓ, pero falló la actualización de pantalla. Revisá la conexión; no vuelvas a guardarlo.",
    );
  }
}

// ================================================================
// INGRESO RÁPIDO: cliente + moto + orden + conceptos, sin búsquedas
// intermedias. Utiliza saveIntake existente y su protección por intakeId.
// ================================================================
function localToday() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
function recordBike(id) {
  return (state.db.Motos || []).find(
    (row) => String(row.IDMoto) === String(id),
  );
}
function activeClientBikes(clientId) {
  return (state.db.Motos || []).filter(
    (bike) => String(bike.IDCliente) === String(clientId) && motoIsActive(bike),
  );
}
function safeQuickId() {
  return (
    globalThis.crypto?.randomUUID?.() ||
    `ingreso_${Date.now()}_${Math.random().toString(36).slice(2)}`
  );
}
function openQuickIntake({ clientId = "", motoId = "" } = {}) {
  const bike = motoId ? recordBike(motoId) : null;
  if (bike && !motoIsActive(bike))
    return toast(
      "Esta moto está dada de baja. Reactivala antes de registrar otro trabajo.",
    );
  const selectedClientId = bike?.IDCliente || clientId;
  state.quick = {
    id: safeQuickId(),
    clientId: selectedClientId,
    clientMode: selectedClientId ? "existing" : "existing",
    clientQuery: selectedClientId ? cliente(selectedClientId) : "",
    client: {
      Nombre: "",
      WhatsApp: "",
      DNI: "",
      Domicilio: "",
      Observaciones: "",
    },
    motoId: motoId || "",
    motoMode: motoId
      ? "existing"
      : selectedClientId && !activeClientBikes(selectedClientId).length
        ? "new"
        : "existing",
    moto: {
      Patente: "",
      Marca: "",
      Modelo: "",
      Cilindrada: "",
      Anio: "",
      Color: "",
      Chasis: "",
      Observaciones: "",
    },
    order: {
      FechaIngreso: localToday(),
      Kilometraje: "",
      Problema: "",
      Diagnostico: "",
      FechaPrometida: "",
      Observaciones: "",
      Descuento: "",
    },
    jobs: [],
    saving: false,
  };
  state.view = "quickIntake";
  render();
}
function quickCapture() {
  const q = state.quick;
  if (!q) return;
  document.querySelectorAll("[data-quick-client-field]").forEach((el) => {
    q.client[el.dataset.quickClientField] = el.value;
  });
  document.querySelectorAll("[data-quick-moto-field]").forEach((el) => {
    q.moto[el.dataset.quickMotoField] = el.value;
  });
  document.querySelectorAll("[data-quick-order-field]").forEach((el) => {
    q.order[el.dataset.quickOrderField] = el.value;
  });
  if ($("#quickClientSearch")) q.clientQuery = $("#quickClientSearch").value;
}
function quickClientSuggestions() {
  const q = state.quick;
  const normalized = normalizeSearch(q.clientQuery);
  const customers = (state.db.Clientes || [])
    .filter(
      (client) =>
        !normalized ||
        searchableRecord("Clientes", client).includes(normalized),
    )
    .slice(0, 12);
  return (
    customers
      .map(
        (client) =>
          `<button type="button" class="quick-choice ${q.clientId === client.IDCliente ? "selected" : ""}" data-quick-client="${esc(client.IDCliente)}"><b>${esc(client.Nombre)}</b><small>${esc(client.WhatsApp || client.Telefono || "Sin WhatsApp")} · ${activeClientBikes(client.IDCliente).length} motos activas</small></button>`,
      )
      .join("") ||
    '<p class="muted">No se encontró el cliente. Podés elegir «Nuevo cliente».</p>'
  );
}
function quickMotoChoices() {
  const q = state.quick;
  const bikes = activeClientBikes(q.clientId);
  return (
    bikes
      .map(
        (bike) =>
          `<button type="button" class="quick-choice ${q.motoId === bike.IDMoto ? "selected" : ""}" data-quick-moto="${esc(bike.IDMoto)}"><b>${esc([bike.Patente, bike.Marca, bike.Modelo].filter(Boolean).join(" · "))}</b></button>`,
      )
      .join("") ||
    '<p class="muted">Este cliente no tiene motos activas. Elegí «Nueva moto».</p>'
  );
}
function renderQuickIntake(capture = true) {
  if (capture) quickCapture();
  const q = state.quick;
  if (!q) return dashboard();
  const capturePendingJob = () => {
    const type = $("#quickJobType");
    const description = $("#quickJobDescription");
    const quantity = $("#quickJobQty");
    const price = $("#quickJobPrice");
    if (!type && !description && !quantity && !price) return;
    q.pendingJobDraft = {
      Tipo: type?.value || "Servicio",
      Descripcion: description?.value || "",
      Cantidad: quantity?.value || "",
      PrecioUnitario: price?.value || "",
    };
  };
  const catalogTables = ["Servicios", "Repuestos"];
  const catalogStates = catalogTables.map((table) => ({
    table,
    status: state.tableStatus?.[table]?.status || "unloaded",
    error: state.tableStatus?.[table]?.error,
  }));
  const catalogErrors = catalogStates.filter(
    (catalog) => catalog.status === "error",
  );

  if (catalogErrors.length) {
    if (!capture) quickCapture();
    capturePendingJob();
    $("#content").innerHTML = `
      <div class="toolbar">
        <div>
          <h2>Ingreso rápido</h2>
          <p class="error">No se pudieron cargar los catálogos: ${catalogErrors.map((catalog) => `${catalog.table}${catalog.error ? ` (${esc(catalog.error)})` : ""}`).join(", ")}.</p>
          <button type="button" id="retryQuickCatalogs">Reintentar carga</button>
        </div>
      </div>
    `;
    $("#retryQuickCatalogs").onclick = async (event) => {
      const button = event.currentTarget;
      if (button.disabled) return;
      button.disabled = true;
      button.textContent = "Reintentando carga...";
      try {
        await ensureTablesLoaded(["Servicios", "Repuestos"], { retry: true });
        if (state.view === "quickIntake" && state.quick) render();
      } catch (_) {
        if (state.view === "quickIntake" && state.quick) render();
      }
    };
    return;
  }

  if (catalogStates.some((catalog) => catalog.status === "unloaded")) {
    if (!capture) quickCapture();
    capturePendingJob();
    $("#content").innerHTML = `
      <div class="toolbar">
        <div>
          <h2>Ingreso rápido</h2>
          <p class="muted">Cargando servicios y repuestos...</p>
        </div>
      </div>
    `;
    ensureTablesLoaded(["Servicios", "Repuestos"])
      .then(() => {
        if (state.view === "quickIntake" && state.quick) render();
      })
      .catch(() => {
        if (state.view === "quickIntake" && state.quick) render();
      });
    return;
  }

  if (catalogStates.some((catalog) => catalog.status === "loading")) {
    if (!capture) quickCapture();
    capturePendingJob();
    $("#content").innerHTML = `
      <div class="toolbar">
        <div>
          <h2>Ingreso rápido</h2>
          <p class="muted">Cargando servicios y repuestos...</p>
        </div>
      </div>
    `;
    return;
  }

  const customer = (state.db.Clientes || []).find(
    (c) => c.IDCliente === q.clientId,
  );
  const bike = recordBike(q.motoId);
  const catalog = intakeCatalog();
  const pendingJob = q.pendingJobDraft || {};
  const total = Math.max(
    0,
    q.jobs.reduce(
      (sum, job) => sum + Number(job.Cantidad) * Number(job.PrecioUnitario),
      0,
    ) - Number(q.order.Descuento || 0),
  );
  $("#content").innerHTML = `
    <div class="toolbar"><div><h2>🏍 Ingreso rápido</h2><p class="muted">Cliente → Moto → Trabajo y precio. Todo desde acá.</p></div><button id="quickBack" class="ghost" type="button">← Salir</button></div>
    <section class="panel quick-section"><div class="quick-section-head"><span class="quick-step">1</span><div><h2>Cliente</h2><p class="muted">Buscá uno existente o registrá uno nuevo.</p></div></div>
      <div class="quick-tabs"><button type="button" data-quick-client-mode="existing" class="${q.clientMode === "existing" ? "selected" : "ghost"}">Cliente existente</button><button type="button" data-quick-client-mode="new" class="${q.clientMode === "new" ? "selected" : "ghost"}">+ Nuevo cliente</button></div>
      ${q.clientMode === "existing" ? `<label>Buscar por nombre, WhatsApp o patente<input id="quickClientSearch" placeholder="Ej.: Eduardo, 3424, ABC123" value="${esc(q.clientQuery)}" autocomplete="off"></label><div id="quickClientOptions" class="quick-options">${quickClientSuggestions()}</div>${customer ? `<p class="quick-selected">✓ Cliente seleccionado: <b>${esc(customer.Nombre)}</b></p>` : ""}` : `<div class="fields"><label>Nombre *<input data-quick-client-field="Nombre" value="${esc(q.client.Nombre)}" autocomplete="name"></label><label>WhatsApp *<input data-quick-client-field="WhatsApp" type="tel" value="${esc(q.client.WhatsApp)}" inputmode="tel" placeholder="3424..."></label><label>DNI<input data-quick-client-field="DNI" value="${esc(q.client.DNI)}"></label><label>Domicilio<input data-quick-client-field="Domicilio" value="${esc(q.client.Domicilio)}"></label><label>Observaciones<textarea data-quick-client-field="Observaciones">${esc(q.client.Observaciones)}</textarea></label></div>`}
    </section>
    <section class="panel quick-section"><div class="quick-section-head"><span class="quick-step">2</span><div><h2>Moto</h2><p class="muted">Queda asociada automáticamente al cliente seleccionado.</p></div></div>
      ${
        q.clientMode === "existing" && !q.clientId
          ? '<p class="muted">Seleccioná primero un cliente en el punto 1.</p>'
          : `<div class="quick-tabs"><button type="button" data-quick-moto-mode="existing" class="${q.motoMode === "existing" ? "selected" : "ghost"}" ${q.clientMode === "new" ? "disabled" : ""}>Moto existente</button><button type="button" data-quick-moto-mode="new" class="${q.motoMode === "new" ? "selected" : "ghost"}">+ Nueva moto</button></div>
      ${q.motoMode === "existing" && q.clientMode === "existing" ? `<div class="quick-options">${quickMotoChoices()}</div>${bike ? `<p class="quick-selected">✓ Moto seleccionada: <b>${esc([bike.Patente, bike.Marca, bike.Modelo].join(" · "))}</b></p>` : ""}` : `<div class="fields">${["Patente", "Marca", "Modelo", "Cilindrada", "Anio", "Color", "Chasis", "Observaciones"].map((field) => `<label>${field}${["Patente", "Marca", "Modelo"].includes(field) ? " *" : ""}<input data-quick-moto-field="${field}" value="${esc(q.moto[field])}" ${["Cilindrada", "Anio"].includes(field) ? 'type="number" min="0"' : 'type="text"'}></label>`).join("")}</div>`}`
      }
    </section>
    <section class="panel quick-section"><div class="quick-section-head"><span class="quick-step">3</span><div><h2>Trabajo y presupuesto</h2><p class="muted">Cargá el problema, servicios, repuestos y precios antes de guardar.</p></div></div>
      <div class="fields quick-order-fields"><label>Fecha de ingreso<input type="date" data-quick-order-field="FechaIngreso" value="${esc(q.order.FechaIngreso)}"></label><label>Kilometraje<input type="number" min="0" data-quick-order-field="Kilometraje" value="${esc(q.order.Kilometraje)}"></label><label>Problema informado *<textarea data-quick-order-field="Problema">${esc(q.order.Problema)}</textarea></label><label>Diagnóstico (opcional)<textarea data-quick-order-field="Diagnostico">${esc(q.order.Diagnostico)}</textarea></label><label>Fecha prometida (opcional)<input type="date" data-quick-order-field="FechaPrometida" value="${esc(q.order.FechaPrometida)}"></label><label>Observaciones<textarea data-quick-order-field="Observaciones">${esc(q.order.Observaciones)}</textarea></label></div>
      <h3>Servicios y repuestos</h3>
      <div class="quick-concept-editor"><label>Tipo<select id="quickJobType"><option ${pendingJob.Tipo === "Servicio" ? "selected" : ""}>Servicio</option><option ${pendingJob.Tipo === "Repuesto" ? "selected" : ""}>Repuesto</option></select></label><label>Descripción<input id="quickJobDescription" value="${esc(pendingJob.Descripcion || "")}" placeholder="Ej.: cambio de aceite"></label><label>Cantidad<input id="quickJobQty" type="number" min="0.01" step="any" value="${esc(pendingJob.Cantidad ?? "1")}"></label><label>Precio unitario ($)<input id="quickJobPrice" type="number" min="0" step="any" value="${esc(pendingJob.PrecioUnitario || "")}" placeholder="0"></label><button id="quickAddJob" type="button">+ Agregar concepto</button></div>
      ${catalog.length ? `<label class="quick-catalog-label">Cargar desde servicios y repuestos<select id="quickCatalog"><option value="">Opcional: elegir un concepto habitual…</option>${catalog.map((c, i) => `<option value="${i}">${esc(c.type)} · ${esc(c.name)} — ${money(Number(c.price || 0))}</option>`).join("")}</select></label>` : ""}
      <div class="quick-jobs">${q.jobs.map((job, index) => `<div class="quick-job"><span>${esc(job.Tipo)} · <b>${esc(job.Descripcion)}</b> · ${esc(job.Cantidad)} × ${money(Number(job.PrecioUnitario))}</span><strong>${money(Number(job.Cantidad) * Number(job.PrecioUnitario))}</strong><button class="ghost" type="button" data-quick-remove="${index}">Quitar</button></div>`).join("") || '<p class="muted">Sin conceptos todavía. Podés agregarlos ahora o después desde la orden.</p>'}</div>
      <div class="quick-total"><label>Descuento ($)<input type="number" step="any" min="0" data-quick-order-field="Descuento" value="${esc(q.order.Descuento)}"></label><div><small>Total presupuestado</small><b id="quickTotal">${money(total)}</b></div></div>
    </section>
    <div class="quick-footer"><p>Al guardar, la orden se abre automáticamente para continuar el trabajo y las fotos. Los cobros los revisaremos en la próxima etapa.</p><button id="quickSubmit" type="button" ${q.saving ? "disabled" : ""}>${q.saving ? "Guardando..." : "GUARDAR TODO Y ABRIR TRABAJO"}</button></div>`;
  $("#quickBack").onclick = async () => {
    if (q.saving) return;
    quickCapture();
    const leave = await confirmModal({
      title: "¿Salir del ingreso?",
      message: "Los datos del ingreso rápido que no guardaste se perderán.",
      confirmText: "Salir sin guardar",
      cancelText: "Seguir cargando",
      danger: true,
    });
    if (!leave) return;
    state.quick = null;
    state.view = "dashboard";
    render();
  };
  document.querySelectorAll("[data-quick-client-mode]").forEach((button) => {
    button.onclick = () => {
      quickCapture();
      capturePendingJob();
      q.clientMode = button.dataset.quickClientMode;
      q.clientId = "";
      q.motoId = "";
      q.motoMode = q.clientMode === "new" ? "new" : "existing";
      renderQuickIntake(false);
    };
  });
  document.querySelectorAll("[data-quick-client]").forEach((button) => {
    button.onclick = () => {
      quickCapture();
      capturePendingJob();
      q.clientId = button.dataset.quickClient;
      q.motoId = "";
      q.motoMode = activeClientBikes(q.clientId).length ? "existing" : "new";
      renderQuickIntake(false);
    };
  });
  $("#quickClientSearch")?.addEventListener("input", (event) => {
    q.clientQuery = event.target.value;
    if (
      q.clientId &&
      normalizeSearch(q.clientQuery) !== normalizeSearch(cliente(q.clientId))
    ) {
      q.clientId = "";
      q.motoId = "";
      $(".quick-selected")?.remove();
    }
    $("#quickClientOptions").innerHTML = quickClientSuggestions();
    document.querySelectorAll("[data-quick-client]").forEach((button) => {
      button.onclick = () => {
        quickCapture();
        capturePendingJob();
        q.clientId = button.dataset.quickClient;
        q.motoId = "";
        q.motoMode = activeClientBikes(q.clientId).length ? "existing" : "new";
        renderQuickIntake(false);
      };
    });
  });
  document.querySelectorAll("[data-quick-moto-mode]").forEach((button) => {
    button.onclick = () => {
      quickCapture();
      capturePendingJob();
      q.motoMode = button.dataset.quickMotoMode;
      q.motoId = "";
      renderQuickIntake(false);
    };
  });
  document.querySelectorAll("[data-quick-moto]").forEach((button) => {
    button.onclick = () => {
      quickCapture();
      capturePendingJob();
      q.motoId = button.dataset.quickMoto;
      renderQuickIntake(false);
    };
  });
  $("#quickCatalog")?.addEventListener("change", (event) => {
    const item = catalog[Number(event.target.value)];
    if (!item || event.target.value === "") return;
    $("#quickJobType").value = item.type;
    $("#quickJobDescription").value = item.name;
    $("#quickJobPrice").value = item.price ?? "";
  });
  $("#quickAddJob").onclick = () => {
    const description = $("#quickJobDescription").value.trim();
    const quantity = Number($("#quickJobQty").value);
    const priceText = $("#quickJobPrice").value;
    const price = Number(priceText);
    if (
      !description ||
      !Number.isFinite(quantity) ||
      quantity <= 0 ||
      priceText === "" ||
      !Number.isFinite(price) ||
      price < 0
    )
      return toast("Completá descripción, cantidad y precio del concepto.");
    quickCapture();
    q.jobs.push({
      Tipo: $("#quickJobType").value,
      Descripcion: description,
      Cantidad: quantity,
      PrecioUnitario: price,
    });
    delete q.pendingJobDraft;
    renderQuickIntake(false);
  };
  document.querySelectorAll("[data-quick-remove]").forEach((button) => {
    button.onclick = () => {
      quickCapture();
      capturePendingJob();
      q.jobs.splice(Number(button.dataset.quickRemove), 1);
      renderQuickIntake(false);
    };
  });
  $("#quickSubmit").onclick = saveQuickIntake;
  document
    .querySelector("[data-quick-order-field='Descuento']")
    ?.addEventListener("input", (event) => {
      q.order.Descuento = event.target.value;
      const amount = Math.max(
        0,
        q.jobs.reduce(
          (sum, job) => sum + Number(job.Cantidad) * Number(job.PrecioUnitario),
          0,
        ) - Number(q.order.Descuento || 0),
      );
      $("#quickTotal").textContent = money(amount);
    });
}
async function saveQuickIntake() {
  const q = state.quick;
  if (!q || q.saving) return;
  quickCapture();
  const existingClient = q.clientMode === "existing";
  if (existingClient && !q.clientId)
    return toast("Seleccioná un cliente o registrá uno nuevo.");
  if (!existingClient && (!q.client.Nombre.trim() || !q.client.WhatsApp.trim()))
    return toast("Completá nombre y WhatsApp del nuevo cliente.");
  const existingBike = existingClient && q.motoMode === "existing";
  if (
    existingBike &&
    (!q.motoId || !recordBike(q.motoId) || !motoIsActive(recordBike(q.motoId)))
  )
    return toast("Seleccioná una moto activa o registrá una nueva.");
  if (
    !existingBike &&
    !["Patente", "Marca", "Modelo"].every((field) =>
      String(q.moto[field]).trim(),
    )
  )
    return toast("Completá patente, marca y modelo de la moto.");
  if (!q.order.FechaIngreso || !q.order.Problema.trim())
    return toast("Completá fecha y problema informado.");
  if (isAdmin() && Number(q.order.Descuento || 0) < 0)
    return toast("El descuento no puede ser negativo.");
  if (existingBike && recordBike(q.motoId)?.IDCliente !== q.clientId)
    return toast("La moto no pertenece al cliente seleccionado.");
  if (!existingBike && existingClient) {
    const duplicate = activeClientBikes(q.clientId).find(
      (bike) =>
        normalizeSearch(bike.Patente) === normalizeSearch(q.moto.Patente),
    );
    if (duplicate)
      return toast(
        "Esa patente ya pertenece a una moto activa del cliente. Seleccionala para no duplicarla.",
      );
  }
  q.saving = true;
  const btn = $("#quickSubmit");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Guardando cliente, moto y trabajo…";
  }
  try {
    const result = await api("saveIntake", {
      intakeId: q.id,
      clientId: existingClient ? q.clientId : "",
      client: existingClient
        ? null
        : {
            ...q.client,
            Telefono: q.client.WhatsApp.trim(),
            WhatsApp: q.client.WhatsApp.trim(),
            Activo: true,
          },
      motoId: existingBike ? q.motoId : "",
      moto: existingBike ? null : { ...q.moto, Activo: true },
      order: isAdmin() ? { ...q.order, Estado: "Recibida", Descuento: Number(q.order.Descuento || 0) } : { FechaIngreso: q.order.FechaIngreso, Kilometraje: q.order.Kilometraje, Problema: q.order.Problema, Diagnostico: q.order.Diagnostico, FechaPrometida: q.order.FechaPrometida, Observaciones: q.order.Observaciones, Estado: "Recibida" },
      details: q.jobs.map((job) => isAdmin() ? job : ({ Tipo: job.Tipo, Descripcion: job.Descripcion, Cantidad: job.Cantidad })),
      advance: null,
    });
    if (!result?.order?.IDOrden)
      throw Error("El servidor no confirmó la orden.");
    const orderId = result.order.IDOrden;

    applyIntakeResult(result);
    state.quick = null;
    state.view = "Ordenes_Trabajo";
    state.orderFilter = "";

    // Los registros ya fueron confirmados por el servidor
    // y actualizados en memoria mediante applyIntakeResult().
    toast("Ingreso completo guardado. Ya podés continuar el trabajo.");
    orderDetail(orderId);
  } catch (error) {
    if (error instanceof SessionExpiredError) showLogin(error.message);
    else
      toast(
        `No se pudo completar el ingreso: ${error.message}. Podés reintentar sin generar otro ingreso.`,
      );
  } finally {
    q.saving = false;
    const button = $("#quickSubmit");
    if (button && state.quick === q) {
      button.disabled = false;
      button.textContent = "GUARDAR TODO Y ABRIR TRABAJO";
    }
  }
}

function orderCard(o) {
  const t = totals(o.IDOrden),
    m = (state.db.Motos || []).find((x) => x.IDMoto === o.IDMoto),
    title = m ? `${m.Patente} · ${m.Marca} ${m.Modelo}` : moto(o.IDMoto),
    date = o.FechaIngreso ? argentinaDate(o.FechaIngreso) : "Sin fecha";
  return `<article class="item order-card"><div class="itemhead"><div><strong>${esc(title)}</strong><div class="order-meta"><span>Ingreso: ${esc(date)}</span><span>${esc(o.Problema || "Sin detalle")}</span></div></div><span class="badge" data-state="${esc(o.Estado)}">${esc(o.Estado || "Sin estado")}</span></div><p class="amounts"><span>Total <b>${money(t.total)}</b></span><span>Cobrado <b>${money(t.paid)}</b></span><span>Saldo <b class="due">${money(t.due)}</b></span></p><button data-open="${esc(o.IDOrden)}">Abrir orden</button><button class="ghost" data-edit="Ordenes_Trabajo:${esc(o.IDOrden)}">Editar</button></article>`;
}

function orderCardView(order) {
  const t = totals(order.IDOrden);

  const bike = recordBike(order.IDMoto);

  const owner =
    bike &&
    (state.db.Clientes || []).find((x) => x.IDCliente === bike.IDCliente);

  const title = [
    owner?.Nombre || "Cliente no encontrado",
    bike?.Patente,
    bike?.Marca,
    bike?.Modelo,
  ]
    .filter(Boolean)
    .join(" · ");

  const open = !["Entregada", "Cancelada"].includes(order.Estado);

  return `
    <article class="item order-row">

      <div class="order-row-main">
        <strong>
          ${esc(title || "Moto no encontrada")}
        </strong>

        <div class="order-meta">
          <span>
            ${esc(argentinaDate(order.FechaIngreso))}
          </span>

          <span>
            ${esc(order.Problema || "Sin problema informado")}
          </span>
        </div>
      </div>

      <div class="order-row-status">
        <span
          class="badge"
          data-state="${esc(order.Estado)}"
        >
          ${esc(orderStageLabel(order.Estado))}
        </span>
      </div>

      <div class="order-row-money">
        <span>
          Presupuesto <b>${money(t.total)}</b>
        </span>

        <span>
          Saldo <b class="due">${money(t.due)}</b>
        </span>
      </div>

      <div class="order-row-actions">

        <button
          type="button"
          data-open="${esc(order.IDOrden)}"
        >
          Abrir trabajo
        </button>

        <button
          type="button"
          class="ghost"
          data-order-whatsapp="${esc(order.IDOrden)}"
        >
          WhatsApp
        </button>

        ${
          open
            ? `
              <button
                type="button"
                class="ghost"
                data-deliver="${esc(order.IDOrden)}"
              >
                💰 Registrar pago y entregar
              </button>
            `
            : ""
        }

      </div>

    </article>
  `;
}

function argentinaDate(value) {
  const text = String(value || ""),
    plainDate = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (plainDate) return `${plainDate[3]}/${plainDate[2]}/${plainDate[1]}`;
  const date = new Date(text);
  return Number.isNaN(date.getTime())
    ? "Sin fecha"
    : date.toLocaleDateString("es-AR", {
        timeZone: "America/Argentina/Buenos_Aires",
      });
}
function paymentDateInputValue(value) {
  const text = String(value || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Argentina/Buenos_Aires",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}
function normalizeWhatsApp(value, fallback = false) {
  const original = String(value || "").trim();
  if (!original) return "";
  const international = /^(?:\+|00)/.test(original);
  let digits = original.replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("549") && digits.length === 13) return digits;
  if (digits.startsWith("54") && digits.length === 12)
    return `549${digits.slice(2)}`;
  if (!fallback && digits.length === 10) return `549${digits}`;
  if (!fallback && digits.startsWith("9") && digits.length === 11)
    return `54${digits}`;
  if (international && digits.length >= 8 && digits.length <= 15) return digits;
  return "";
}
const whatsappIcon =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a9.8 9.8 0 0 0-8.4 14.8L2.5 21.5l4.8-1.1A9.8 9.8 0 1 0 12 2Zm0 17.8a8 8 0 0 1-4.1-1.1l-.3-.2-2.8.7.8-2.7-.2-.3A8 8 0 1 1 12 19.8Zm4.4-6c-.2-.1-1.4-.7-1.6-.7s-.3-.1-.5.2-.6.7-.7.8-.3.2-.5.1a6.5 6.5 0 0 1-1.9-1.2 7 7 0 0 1-1.3-1.7c-.1-.2 0-.4.1-.5l.4-.4c.1-.1.2-.3.2-.4s0-.3-.1-.4l-.7-1.5c-.2-.4-.4-.3-.5-.3h-.4c-.2 0-.4.1-.6.3s-.8.8-.8 2 .8 2.3.9 2.5a9.2 9.2 0 0 0 3.5 3.1c.5.2 1 .4 1.3.5.5.2 1 .2 1.4.1.4-.1 1.4-.6 1.6-1.2.2-.6.2-1.1.1-1.2s-.2-.2-.4-.3Z"/></svg>';

/* =========================================================
   MOTOMANIA - FICHA INDIVIDUAL DEL CLIENTE
   Incluye WhatsApp con presupuesto o mensaje libre
   ========================================================= */

function customerDetail(id, remember = true) {
  const customer = (state.db.Clientes || []).find(
    (row) => String(row.IDCliente) === String(id),
  );

  if (!customer) {
    toast("No se encontró el cliente.");
    return;
  }
  if (remember) rememberScreen({ kind: "customer", id });

  state.galleryAbortController?.abort();
  state.activeOrderId = "";
  state.galleryRequest += 1;

  // MOTOS DEL CLIENTE
  const bikes = (state.db.Motos || []).filter(
    (row) => String(row.IDCliente) === String(id),
  );

  const active = bikes.filter(motoIsActive);

  const inactive = bikes.filter((bike) => !motoIsActive(bike));

  // DATOS DE CONTACTO
  const phone = String(customer.WhatsApp || customer.Telefono || "").trim();

  const whatsapp =
    normalizeWhatsApp(customer.WhatsApp) ||
    normalizeWhatsApp(customer.Telefono, true);

  // BOTONES DE CONTACTO
  const actions = [
    phone
      ? `
        <a
          class="contact-link"
          href="tel:${esc(phone.replace(/[^+\d]/g, ""))}"
        >
          📞 Llamar
        </a>
      `
      : "",

    whatsapp
      ? `
        <button
          type="button"
          class="contact-link contact-whatsapp"
          id="customerWhatsAppButton"
        >
          ${whatsappIcon}
          WhatsApp
        </button>
      `
      : "",
  ]
    .filter(Boolean)
    .join("");

  // INFORMACION DEL CLIENTE
  const details = [
    ["WhatsApp", customer.WhatsApp || customer.Telefono],
    ["DNI", customer.DNI],
    ["Domicilio", customer.Domicilio],
    ["Observaciones", customer.Observaciones],
  ]
    .filter(([, value]) => String(value || "").trim())

    .map(
      ([label, value]) => `
      <div class="contact-field">
        <small>${esc(label)}</small>
        <strong>${esc(value)}</strong>
      </div>
    `,
    )

    .join("");

  // PANTALLA COMPLETA
  $("#content").innerHTML = `

    <div class="toolbar">

      <div>
        <h2>Ficha del cliente</h2>
        <p class="muted">
          Motos y trabajos asociados.
        </p>
      </div>

      <button
        type="button"
        class="ghost"
        id="back"
      >
        ← Volver a clientes
      </button>

    </div>

    <section class="panel contact-profile">

      <div class="contact-profile-head">

        <div class="contact-avatar">
          ${esc((customer.Nombre || "C").trim().charAt(0).toUpperCase())}
        </div>

        <div>

          <h2>
            ${esc(customer.Nombre || "Sin nombre")}
          </h2>

          <p class="muted">
            ${active.length}
            moto${active.length === 1 ? "" : "s"}
            activa${active.length === 1 ? "" : "s"}
          </p>

        </div>

      </div>

      <div class="contact-actions">

        ${actions}

        <button
          type="button"
          class="ghost"
          data-edit="Clientes:${esc(id)}"
        >
          Editar cliente
        </button>

        <button
          type="button"
          data-add-client-moto="${esc(id)}"
        >
          + AGREGAR MOTO
        </button>

        <button
          type="button"
          class="ghost"
          data-quick-client="${esc(id)}"
        >
          + NUEVO TRABAJO
        </button>

      </div>

      <div class="contact-fields">

        ${details || '<p class="muted">Sin datos adicionales.</p>'}

      </div>

    </section>

    <div class="toolbar">
      <h2>Motos activas (${active.length})</h2>
    </div>

    <div class="list">

      ${
        active.map(motoCard).join("") ||
        '<div class="empty">Sin motos activas. Podés agregar una ahora.</div>'
      }

    </div>

    ${
      inactive.length
        ? `
          <details class="inactive-section">

            <summary>
              Motos dadas de baja (${inactive.length})
            </summary>

            <div class="list">
              ${inactive.map(motoCard).join("")}
            </div>

          </details>
        `
        : ""
    }

  `;

  // VOLVER A CLIENTES
  $("#back").onclick = () => goBack({ kind: "view", view: "Clientes" });

  // CONECTAR BOTONES EXISTENTES
  wire();

  // WHATSAPP CON LAS DOS OPCIONES
  const whatsappButton = $("#customerWhatsAppButton");

  if (whatsappButton) {
    whatsappButton.onclick = () => {
      openContactWhatsApp(customer.IDCliente);
    };
  }
}

function customerCard(client) {
  const whatsapp = String(client.WhatsApp || client.Telefono || "").trim();
  const waNumber =
    normalizeWhatsApp(client.WhatsApp) ||
    normalizeWhatsApp(client.Telefono, true);
  const bikesCount = activeClientBikes(client.IDCliente).length;
  return `<article class="item customer-card"><div class="itemhead"><div><strong>${esc(client.Nombre || "Cliente sin nombre")}</strong>${whatsapp ? `<small>WhatsApp: ${esc(whatsapp)}</small>` : ""}</div><div class="customer-actions">${waNumber ? `<a class="whatsapp-button" href="https://wa.me/${waNumber}" target="_blank" rel="noopener noreferrer" aria-label="WhatsApp de ${esc(client.Nombre)}">${whatsappIcon} WhatsApp</a>` : ""}<button data-open-client="${esc(client.IDCliente)}">Ver ficha · ${bikesCount} motos</button><button class="ghost" data-add-client-moto="${esc(client.IDCliente)}">+ Moto</button><button class="ghost" data-quick-client="${esc(client.IDCliente)}">+ Trabajo</button></div></div>${client.Domicilio ? `<small>${esc(client.Domicilio)}</small>` : ""}</article>`;
}

function motoIsActive(bike) {
  return !["false", "0", "no", "inactivo", "baja"].includes(
    String(bike?.Activo ?? "")
      .trim()
      .toLowerCase(),
  );
}

async function setMotoActive(id, active) {
  const bike = (state.db.Motos || []).find((row) => row.IDMoto === id);
  if (!bike) return toast("No se encontró la moto.");
  if (motoIsActive(bike) === active) return;
  const accepted = await confirmModal({
    title: active ? "¿Reactivar esta moto?" : "¿Dar de baja esta moto?",
    message: active
      ? "Volverá a aparecer entre las motos activas. Todo su historial se conserva."
      : "La moto quedará oculta del listado habitual. No se borrarán sus trabajos, fotos ni cobros.",
    confirmText: active ? "Reactivar moto" : "Dar de baja",
    cancelText: "Cancelar",
    danger: !active,
  });
  if (!accepted) return;
  await withSession(async () => {
    await api("save", {
      table: "Motos",
      record: { IDMoto: id, Activo: active },
    });
    toast(
      active
        ? "Moto reactivada correctamente."
        : "Moto dada de baja correctamente.",
    );
    await load();
    if (state.view === "Motos") motoDetail(id);
    else if (state.view === "Clientes" && bike.IDCliente)
      customerDetail(bike.IDCliente);
  });
}

function motoCard(bike) {
  const owner = (state.db.Clientes || []).find(
    (row) => row.IDCliente === bike.IDCliente,
  );
  const historyCount = (state.db.Ordenes_Trabajo || []).filter(
    (row) => row.IDMoto === bike.IDMoto,
  ).length;
  const title =
    [bike.Patente, bike.Marca, bike.Modelo].filter(Boolean).join(" · ") ||
    "Moto sin identificar";
  const active = motoIsActive(bike);
  return `<article class="item moto-card"><div class="itemhead"><div><strong>${esc(title)}</strong><small>Cliente: ${esc(owner?.Nombre || "Sin cliente")} · ${historyCount} trabajos</small></div><div class="customer-actions"><button data-open-moto="${esc(bike.IDMoto)}">Ver historial</button>${active ? `<button data-quick-moto="${esc(bike.IDMoto)}">+ Trabajo</button>` : '<span class="muted">Moto dada de baja</span>'}<button class="ghost" data-edit="Motos:${esc(bike.IDMoto)}">Editar</button><button class="ghost" data-moto-active="${esc(bike.IDMoto)}" data-active="${active ? "false" : "true"}">${active ? "Dar de baja" : "Reactivar"}</button></div></div></article>`;
}

function correctionTimestamp(correction) {
  const value = Date.parse(String(correction?.FechaCorreccion || ""));
  return Number.isFinite(value) ? value : 0;
}
function comparePaymentCorrections(a, b) {
  return (
    correctionTimestamp(a) - correctionTimestamp(b) ||
    String(a.IDCorreccion || "").localeCompare(String(b.IDCorreccion || ""), "es", { numeric: true }) ||
    String(a.IDOperacion || "").localeCompare(String(b.IDOperacion || ""))
  );
}
function correctionSnapshot(value) {
  try {
    const parsed = JSON.parse(String(value || "{}"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : null;
  } catch (_) {
    return null;
  }
}
function paymentCorrectionChanges(correction) {
  const before = correctionSnapshot(correction.DatosAntes);
  const after = correctionSnapshot(correction.DatosDespues);
  if (!before || !after)
    return '<p class="payment-history-unavailable">Datos anteriores o posteriores no disponibles.</p>';
  const definitions = [
    ["Importe", "Importe", (value) => money(Number(value) || 0), (a, b) => Number(a) === Number(b)],
    ["Medio", "Medio", (value) => String(value || "Sin medio"), (a, b) => String(a || "") === String(b || "")],
    ["Fecha", "Fecha", (value) => argentinaDate(value), (a, b) => String(a || "") === String(b || "")],
    ["Observaciones", "Observaciones", (value) => String(value || "Sin observaciones"), (a, b) => String(a || "") === String(b || "")],
  ];
  const changes = definitions
    .filter(([field, , , equal]) => !equal(before[field], after[field]))
    .map(([field, label, format]) => `<div><dt>${esc(label)}</dt><dd><span>${esc(format(before[field]))}</span><i aria-hidden="true">→</i><strong>${esc(format(after[field]))}</strong></dd></div>`)
    .join("");
  if (changes) return `<dl class="payment-history-changes">${changes}</dl>`;
  return correction.Accion === "ANULAR"
    ? '<p class="payment-history-state">El cobro dejó de contabilizarse.</p>'
    : '<p class="payment-history-state">La corrección no modificó valores visibles.</p>';
}

function paymentCard(payment) {
  const order = (state.db.Ordenes_Trabajo || []).find(
      (row) => row.IDOrden === payment.IDOrden,
    ),
    bike =
      order &&
      (state.db.Motos || []).find((row) => row.IDMoto === order.IDMoto),
    client =
      bike &&
      (state.db.Clientes || []).find((row) => row.IDCliente === bike.IDCliente),
    bikeName = bike
      ? [bike.Patente, bike.Marca, bike.Modelo].filter(Boolean).join(" · ")
      : "";
  const annulled = !activePayment(payment);
  const corrections = (state.db.Correcciones_Pagos || []).filter(
    (row) => row.IDPago === payment.IDPago,
  ).sort(comparePaymentCorrections);
  const history = corrections.length
    ? `<details class="payment-history"><summary>Historial de correcciones (${corrections.length})</summary>${corrections.map((correction) => `<div class="payment-history-event"><header><b>${esc(correction.Accion === "ANULAR" ? "ANULADO" : "EDITADO")}</b><span>${esc(cashDateLabel(correction.FechaCorreccion))} · Responsable: ${esc(correction.Responsable || "ADMIN")}</span></header>${paymentCorrectionChanges(correction)}${correction.Motivo ? `<small>Motivo: ${esc(correction.Motivo)}</small>` : ""}</div>`).join("")}</details>`
    : "";
  return `<article class="item payment-card ${annulled ? "payment-annulled" : "payment-active"}"><div class="itemhead"><div><span class="badge payment-method">${esc(payment.Medio || "Sin medio")}</span>${annulled ? '<span class="badge payment-annulled-badge">ANULADO</span>' : ""}<strong>${money(Number(payment.Importe) || 0)}</strong></div>${!annulled ? `<div class="payment-actions"><button class="ghost" data-edit="Pagos:${esc(payment.IDPago)}">Editar</button><button class="danger-button" type="button" data-cancel-payment="${esc(payment.IDPago)}">Anular</button></div>` : ""}</div><div class="payment-details"><span>Fecha <b>${esc(argentinaDate(payment.Fecha))}</b></span>${payment.IDOrden ? `<span>Orden <b>${esc(payment.IDOrden)}</b></span>` : ""}${client ? `<span>Cliente <b>${esc(client.Nombre)}</b></span>` : ""}${bikeName ? `<span>Moto <b>${esc(bikeName)}</b></span>` : ""}</div>${payment.Observaciones ? `<p class="payment-note">${esc(payment.Observaciones)}</p>` : ""}${annulled ? `<p class="payment-cancel-reason">Motivo de anulación: ${esc(payment.MotivoAnulacion || "No informado")}</p>` : ""}${history}</article>`;
}

function cancelPaymentModal(paymentId) {
  if (!isAdmin()) return toast("Operación reservada para administración.");
  const payment = (state.db.Pagos || []).find((row) => row.IDPago === paymentId);
  if (!payment) return toast("No se encontró el cobro.");
  if (!activePayment(payment)) return toast("Este cobro ya está anulado.");
  const operationId = uploadKey("cancel_payment");
  const overlay = document.createElement("div");
  overlay.className = "app-modal-overlay";
  const modal = document.createElement("section");
  modal.className = "app-modal is-danger payment-cancel-modal";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.innerHTML = `<h2>¿Querés anular este cobro de ${money(Number(payment.Importe) || 0)}?</h2><p>Dejará de contabilizarse en la orden y en Caja. El registro original y esta anulación quedarán en el historial.</p><label>Motivo obligatorio<textarea id="paymentCancelReason" maxlength="500" required placeholder="Ej.: cobro duplicado o medio registrado incorrectamente"></textarea></label><p id="paymentCancelError" class="error" aria-live="polite"></p><div class="app-modal-actions"><button type="button" class="ghost" id="paymentCancelBack">Volver</button><button type="button" class="danger-button" id="paymentCancelConfirm">Anular cobro</button></div>`;
  overlay.append(modal);
  const close = () => {
    overlay.remove();
    if (!document.querySelector(".app-modal-overlay")) document.body.classList.remove("modal-open");
  };
  overlay.onclick = (event) => { if (event.target === overlay) close(); };
  modal.querySelector("#paymentCancelBack").onclick = close;
  modal.querySelector("#paymentCancelConfirm").onclick = async () => {
    const reason = modal.querySelector("#paymentCancelReason").value.trim();
    const error = modal.querySelector("#paymentCancelError");
    if (!reason) { error.textContent = "Ingresá el motivo de la anulación."; return; }
    const button = modal.querySelector("#paymentCancelConfirm");
    button.disabled = true;
    button.textContent = "Anulando…";
    const activeOrder = state.activeOrderId;
    try {
      await api("cancelPayment", {
        IDPago: paymentId,
        Motivo: reason,
        IDOperacion: operationId,
      });
      close();
      toast("Cobro anulado. Caja y saldo fueron recalculados.");
      await load();
      if (activeOrder) orderDetail(activeOrder, false);
    } catch (failure) {
      error.textContent = failure.message || "No se pudo anular el cobro.";
      button.disabled = false;
      button.textContent = "Anular cobro";
    }
  };
  document.body.append(overlay);
  document.body.classList.add("modal-open");
  modal.querySelector("#paymentCancelReason").focus();
}
function isDuplicatedPaymentHeader(row) {
  return (
    String(row?.IDPago || "").trim() === "IDPago" &&
    String(row?.IDOrden || "").trim() === "IDOrden"
  );
}
// Búsqueda cruzada: clientes <-> motos, sin modificar el backend.
function normalizeSearch(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}
function searchableRecord(table, record) {
  const related = [];
  if (table === "Clientes") {
    related.push(
      ...(state.db.Motos || []).filter(
        (bike) => String(bike.IDCliente) === String(record.IDCliente),
      ),
    );
  } else if (table === "Ordenes_Trabajo") {
    const bike = recordBike(record.IDMoto);
    if (bike) {
      related.push(bike);
      const owner = (state.db.Clientes || []).find(
        (c) => c.IDCliente === bike.IDCliente,
      );
      if (owner) related.push(owner);
    }
  } else if (table === "Motos") {
    const owner = (state.db.Clientes || []).find(
      (client) => String(client.IDCliente) === String(record.IDCliente),
    );
    if (owner) related.push(owner);
  }
  return [record, ...related]
    .flatMap((row) => Object.values(row || {}))
    .map(normalizeSearch)
    .join(" ");
}

// =====================================================
// MOTOMANIA - LISTADO DE CLIENTES EN FORMATO TABLA
// Ordenamiento por fecha de alta o nombre alfabetico
// =====================================================

/* =========================================================
   MOTOMANIA - TABLA DE CLIENTES
   Orden por fecha / alfabetico
   Busqueda por cliente, telefono o patente
   Acciones: ficha, moto, trabajo y WhatsApp
   ========================================================= */

function renderClientsTable() {
  const clientes = [...(state.db.Clientes || [])];

  let ordenActual = "fecha";

  $("#content").innerHTML = `
    <div class="toolbar">
      <div>
        <h2>Clientes</h2>
        <p class="muted">${clientes.length} clientes registrados</p>
      </div>

      <button type="button" data-add="Clientes">
        + Nuevo cliente
      </button>
    </div>

    <div class="clients-table-tools">

      <input
        id="search"
        type="search"
        placeholder="Buscar cliente, WhatsApp o patente..."
        autocomplete="off"
      >

      <div class="clients-sort-actions">

        <button
          type="button"
          id="sortClientsByDate"
          class="ghost clients-sort-button is-active"
        >
          ↓ Más recientes primero
        </button>

        <button
          type="button"
          id="sortClientsByName"
          class="ghost clients-sort-button"
        >
          A–Z Orden alfabético
        </button>

      </div>

    </div>

    <div class="clients-table-wrap">

      <table class="clients-table">

        <thead>
          <tr>
            <th>Cliente</th>
            <th>WhatsApp</th>
            <th>Motos activas</th>
            <th>Fecha de alta</th>
            <th>Acciones</th>
          </tr>
        </thead>

        <tbody id="clientsRows"></tbody>

      </table>

    </div>

    <p id="clientsCount" class="muted"></p>
  `;

  // -------------------------------------------------------
  // ACTUALIZAR TABLA
  // -------------------------------------------------------

  function actualizarTabla() {
    const busqueda = $("#search").value.trim();

    const terminos = busqueda.split(/\s+/).filter(Boolean).map(normalizeSearch);

    let resultado = clientes
      .map((cliente, indice) => ({
        cliente,
        indice,
      }))
      .filter(({ cliente }) => {
        const contenido = searchableRecord("Clientes", cliente);

        return terminos.every((termino) => contenido.includes(termino));
      });

    // -----------------------------------------------------
    // ORDENAMIENTO
    // -----------------------------------------------------

    if (ordenActual === "nombre") {
      resultado.sort((a, b) =>
        String(a.cliente.Nombre || "").localeCompare(
          String(b.cliente.Nombre || ""),
          "es",
          { sensitivity: "base" },
        ),
      );
    } else {
      resultado.sort((a, b) => {
        const fechaA = Date.parse(a.cliente.FechaAlta || "");

        const fechaB = Date.parse(b.cliente.FechaAlta || "");

        const valorA = Number.isFinite(fechaA) ? fechaA : 0;

        const valorB = Number.isFinite(fechaB) ? fechaB : 0;

        return valorB - valorA || b.indice - a.indice;
      });
    }

    // -----------------------------------------------------
    // GENERAR RENGLONES
    // -----------------------------------------------------

    $("#clientsRows").innerHTML =
      resultado
        .map(({ cliente }) => {
          const nombre = cliente.Nombre || "Sin nombre";

          const whatsapp = cliente.WhatsApp || cliente.Telefono || "";

          const numero =
            normalizeWhatsApp(cliente.WhatsApp) ||
            normalizeWhatsApp(cliente.Telefono, true);

          const cantidadMotos = (state.db.Motos || []).filter(
            (moto) =>
              String(moto.IDCliente) === String(cliente.IDCliente) &&
              motoIsActive(moto),
          ).length;

          const fecha = cliente.FechaAlta
            ? argentinaDate(cliente.FechaAlta)
            : "—";

          return `
        <tr>

          <td class="clients-name">
            ${esc(nombre)}
          </td>

          <td>
            ${esc(whatsapp || "—")}
          </td>

          <td class="clients-number">
            ${cantidadMotos}
          </td>

          <td class="clients-date">
            ${esc(fecha)}
          </td>

          <td>

            <div class="clients-row-actions">

              <button
                type="button"
                data-open-client="${esc(cliente.IDCliente)}"
              >
                Ver ficha
              </button>

              <button
                type="button"
                class="ghost"
                data-add-client-moto="${esc(cliente.IDCliente)}"
              >
                + Moto
              </button>

              <button
                type="button"
                class="ghost"
                data-quick-client="${esc(cliente.IDCliente)}"
              >
                + Trabajo
              </button>

              <button
                type="button"
                class="ghost"
                data-contact-whatsapp="${esc(cliente.IDCliente)}"
                ${numero ? "" : "disabled"}
              >
                WhatsApp
              </button>

            </div>

          </td>

        </tr>
      `;
        })
        .join("") ||
      `
      <tr>
        <td colspan="5" class="clients-empty">
          No se encontraron clientes.
        </td>
      </tr>
    `;

    $("#clientsCount").textContent = `${resultado.length} cliente(s) mostrados`;

    // Reconectar las acciones existentes.
    wire();

    // Conectar los botones WhatsApp de esta tabla.
    document.querySelectorAll("[data-contact-whatsapp]").forEach((button) => {
      button.onclick = () => {
        const clientId = button.dataset.contactWhatsapp;

        openContactWhatsApp(clientId);
      };
    });
  }

  // -------------------------------------------------------
  // BUSCADOR
  // -------------------------------------------------------

  $("#search").addEventListener("input", actualizarTabla);

  // -------------------------------------------------------
  // ORDENAMIENTO POR FECHA
  // -------------------------------------------------------

  $("#sortClientsByDate").onclick = () => {
    ordenActual = "fecha";

    $("#sortClientsByDate").classList.add("is-active");

    $("#sortClientsByName").classList.remove("is-active");

    actualizarTabla();
  };

  // -------------------------------------------------------
  // ORDENAMIENTO ALFABETICO
  // -------------------------------------------------------

  $("#sortClientsByName").onclick = () => {
    ordenActual = "nombre";

    $("#sortClientsByName").classList.add("is-active");

    $("#sortClientsByDate").classList.remove("is-active");

    actualizarTabla();
  };

  // -------------------------------------------------------
  // PRIMERA CARGA
  // -------------------------------------------------------

  actualizarTabla();
}

/* =========================================================
   MOTOMANIA - TABLA COMPACTA DE MOTOS
   Ordenar por patente, moto o dueño.
   ========================================================= */

/* =========================================================
   MOTOMANIA - TABLA COMPACTA DE MOTOS
   Ordenar por patente, moto o dueño
   Acciones: historial, trabajo, editar, baja y WhatsApp
   ========================================================= */

function renderMotosTable() {
  const motos = [...(state.db.Motos || [])];

  const clientes = new Map(
    (state.db.Clientes || []).map((c) => [String(c.IDCliente), c]),
  );

  let orden = "patente";

  const nombreDueno = (bike) =>
    clientes.get(String(bike.IDCliente))?.Nombre || "Sin dueño";

  const nombreMoto = (bike) =>
    [bike.Marca, bike.Modelo].filter(Boolean).join(" ") || "Sin identificar";

  const comparar = (a, b) =>
    String(a || "").localeCompare(String(b || ""), "es", {
      sensitivity: "base",
      numeric: true,
    });

  // -------------------------------------------------------
  // ESTRUCTURA DE LA PANTALLA
  // -------------------------------------------------------

  $("#content").innerHTML = `
    <div class="toolbar">

      <div>
        <h2>Motos</h2>
        <p class="muted" id="motosCount"></p>
      </div>

      <button type="button" data-add="Motos">
        + Nueva moto
      </button>

    </div>

    <div class="motos-table-tools">

      <input
        id="search"
        type="search"
        placeholder="Buscar patente, marca, modelo o dueño..."
        autocomplete="off"
      >

      <div class="motos-sort-actions">

        <button
          type="button"
          class="ghost is-active"
          data-motos-sort="patente"
        >
          Por patente
        </button>

        <button
          type="button"
          class="ghost"
          data-motos-sort="moto"
        >
          Por moto
        </button>

        <button
          type="button"
          class="ghost"
          data-motos-sort="dueno"
        >
          Por dueño
        </button>

      </div>

    </div>

    <label class="motos-inactive-filter">

      <input
        type="checkbox"
        id="showInactiveMotos"
      >

      Mostrar motos dadas de baja

    </label>

    <div class="motos-table-wrap">

      <table class="motos-table">

        <thead>
          <tr>
            <th>Patente</th>
            <th>Moto</th>
            <th>Dueño</th>
            <th>Trabajos</th>
            <th>Estado</th>
            <th>Acciones</th>
          </tr>
        </thead>

        <tbody id="motosRows"></tbody>

      </table>

    </div>
  `;

  // -------------------------------------------------------
  // ACTUALIZAR TABLA
  // -------------------------------------------------------

  function actualizarTabla() {
    const terminos = ($("#search").value || "")
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map(normalizeSearch);

    const mostrarInactivas = $("#showInactiveMotos").checked;

    const resultado = motos

      .filter((bike) => mostrarInactivas || motoIsActive(bike))

      .filter((bike) => {
        const texto = searchableRecord("Motos", bike);

        return terminos.every((t) => texto.includes(t));
      });

    // -----------------------------------------------------
    // ORDENAMIENTO
    // -----------------------------------------------------

    resultado.sort((a, b) => {
      let diferencia = 0;

      if (orden === "patente") {
        diferencia = comparar(a.Patente, b.Patente);
      }

      if (orden === "moto") {
        diferencia = comparar(nombreMoto(a), nombreMoto(b));
      }

      if (orden === "dueno") {
        diferencia = comparar(nombreDueno(a), nombreDueno(b));
      }

      return diferencia || comparar(a.Patente, b.Patente);
    });

    $("#motosCount").textContent = `${resultado.length} motos mostradas`;

    // -----------------------------------------------------
    // GENERAR RENGLONES DE LA TABLA
    // -----------------------------------------------------

    $("#motosRows").innerHTML =
      resultado
        .map((bike) => {
          const activa = motoIsActive(bike);

          const owner = clientes.get(String(bike.IDCliente));

          const trabajos = (state.db.Ordenes_Trabajo || []).filter(
            (o) => String(o.IDMoto) === String(bike.IDMoto),
          ).length;

          const telefonoWhatsApp = owner
            ? normalizeWhatsApp(owner.WhatsApp) ||
              normalizeWhatsApp(owner.Telefono, true)
            : "";

          return `
        <tr class="${activa ? "" : "moto-inactiva"}">

          <td class="motos-patente">
            ${esc(bike.Patente || "Sin patente")}
          </td>

          <td>
            ${esc(nombreMoto(bike))}
          </td>

          <td>
            ${
              owner
                ? `
                  <button
                    type="button"
                    class="motos-owner-link"
                    data-open-client="${esc(owner.IDCliente)}"
                  >
                    ${esc(owner.Nombre)}
                  </button>
                `
                : "Sin dueño"
            }
          </td>

          <td class="motos-number">
            ${trabajos}
          </td>

          <td>
            <span class="motos-status ${activa ? "activo" : "baja"}">
              ${activa ? "Activa" : "Baja"}
            </span>
          </td>

          <td>

            <div class="motos-row-actions">

              <button
                type="button"
                data-open-moto="${esc(bike.IDMoto)}"
              >
                Historial
              </button>

              ${
                activa
                  ? `
                    <button
                      type="button"
                      data-quick-moto="${esc(bike.IDMoto)}"
                    >
                      + Trabajo
                    </button>
                  `
                  : ""
              }

              <button
                type="button"
                class="ghost"
                data-edit="Motos:${esc(bike.IDMoto)}"
              >
                Editar
              </button>

              <button
                type="button"
                class="ghost"
                data-moto-active="${esc(bike.IDMoto)}"
                data-active="${activa ? "false" : "true"}"
              >
                ${activa ? "Dar de baja" : "Reactivar"}
              </button>

              <button
                type="button"
                class="ghost"
                data-moto-whatsapp="${esc(bike.IDMoto)}"
                ${telefonoWhatsApp ? "" : "disabled"}
              >
                WhatsApp
              </button>

            </div>

          </td>

        </tr>
      `;
        })
        .join("") ||
      `
      <tr>
        <td colspan="6" class="motos-empty">
          No se encontraron motos.
        </td>
      </tr>
    `;

    // -----------------------------------------------------
    // CONECTAR BOTONES EXISTENTES
    // -----------------------------------------------------

    wire();

    // -----------------------------------------------------
    // CONECTAR WHATSAPP
    // -----------------------------------------------------

    document.querySelectorAll("[data-moto-whatsapp]").forEach((button) => {
      button.onclick = () => {
        const motoId = button.dataset.motoWhatsapp;

        const bike = (state.db.Motos || []).find(
          (m) => String(m.IDMoto) === String(motoId),
        );

        if (!bike) {
          toast("No se encontró la moto.");
          return;
        }

        // Abre las opciones de WhatsApp del dueño,
        // filtrando presupuestos por la moto elegida.
        openContactWhatsApp(bike.IDCliente, bike.IDMoto);
      };
    });
  }

  // -------------------------------------------------------
  // BUSCADOR
  // -------------------------------------------------------

  $("#search").addEventListener("input", actualizarTabla);

  // -------------------------------------------------------
  // MOSTRAR MOTOS DADAS DE BAJA
  // -------------------------------------------------------

  $("#showInactiveMotos").addEventListener("change", actualizarTabla);

  // -------------------------------------------------------
  // BOTONES DE ORDENAMIENTO
  // -------------------------------------------------------

  document.querySelectorAll("[data-motos-sort]").forEach((button) => {
    button.onclick = () => {
      orden = button.dataset.motosSort;

      document.querySelectorAll("[data-motos-sort]").forEach((b) => {
        b.classList.toggle("is-active", b.dataset.motosSort === orden);
      });

      actualizarTabla();
    };
  });

  // -------------------------------------------------------
  // PRIMERA CARGA
  // -------------------------------------------------------

  actualizarTabla();
}

/* ==========================================================
   MOTOMANÍA - TABLA COMPACTA DE SERVICIOS
   Orden alfabético y por precio
   Búsqueda y edición rápida
   ========================================================== */

/* ==========================================================
   CATÁLOGOS — tablas compactas de servicios y repuestos
   ========================================================== */

function catalogView(table) {
  const isService = table === "Servicios";
  const config = isService
    ? { title: "Servicios", singular: "servicio", pk: "IDServicio", name: "Nombre", price: "PrecioSugerido", query: "serviceQuery", sort: "serviceSort", filter: "serviceFilter" }
    : { title: "Repuestos", singular: "repuesto", pk: "IDRepuesto", name: "Descripcion", price: "PrecioVenta", query: "partQuery", sort: "partSort", filter: "partFilter" };
  const codeColumn = isService ? "" : "<th>Código</th>";
  const rows = [...(state.db[table] || [])];
  const query = state[config.query] || "";
  const filter = state[config.filter] || "all";
  const sort = state[config.sort] || "alpha";

  const nameCompare = (a, b) => String(a[config.name] || "").localeCompare(String(b[config.name] || ""), "es", { sensitivity: "base", numeric: true });
  const statusLabel = (active) => active ? "Activo" : "Inactivo";

  $("#content").innerHTML = `
    <div class="toolbar"><div><h2>${config.title}</h2><p class="muted">${rows.length} ${config.singular}${rows.length === 1 ? "" : "es"} registrados</p></div><button type="button" data-add="${table}">+ Nuevo ${config.singular}</button></div>
    <div class="catalog-table-tools">
      <input id="catalogSearch" type="search" placeholder="Buscar ${config.singular}..." autocomplete="off" value="${esc(query)}">
      <select id="catalogStatusFilter" aria-label="Filtrar ${config.title} por estado"><option value="all" ${filter === "all" ? "selected" : ""}>Todos</option><option value="active" ${filter === "active" ? "selected" : ""}>Activos</option><option value="inactive" ${filter === "inactive" ? "selected" : ""}>Inactivos</option></select>
      <div class="catalog-sort-actions"><button type="button" id="catalogSortAlpha" class="ghost catalog-sort-button">A–Z Orden alfabético</button><button type="button" id="catalogSortPrice" class="ghost catalog-sort-button">$ Orden por precio</button></div>
    </div>
    <div class="catalog-table-wrap"><table class="catalog-table ${isService ? "services-table" : "parts-table"}"><thead><tr>${codeColumn}<th>${isService ? "Servicio" : "Repuesto"}</th>${isService ? "" : "<th>Costo</th>"}<th>Precio ${isService ? "sugerido" : "de venta"}</th><th>Estado</th><th>Acciones</th></tr></thead><tbody id="catalogRows"></tbody></table></div>
    <p id="catalogCount" class="muted"></p>
  `;

  const update = () => {
    const terms = String(state[config.query] || "").trim().split(/\s+/).filter(Boolean).map(normalizeSearch);
    const selectedFilter = state[config.filter] || "all";
    const filtered = rows.filter((row) => {
      const active = isCatalogActive(row.Activo);
      if (selectedFilter === "active" && !active) return false;
      if (selectedFilter === "inactive" && active) return false;
      return terms.every((term) => normalizeSearch([row.Codigo, row[config.name], row[config.price], row.Costo, row[config.pk]].join(" ")).includes(term));
    });
    filtered.sort((a, b) => {
      if (state[config.sort] === "price") {
        const priceA = catalogPrice(a[config.price]), priceB = catalogPrice(b[config.price]);
        if (priceA === null && priceB !== null) return 1;
        if (priceB === null && priceA !== null) return -1;
        if (priceA !== null && priceB !== null && priceA !== priceB) return priceA - priceB;
      }
      return nameCompare(a, b);
    });
    $("#catalogRows").innerHTML = filtered.map((row) => {
      const active = isCatalogActive(row.Activo);
      const price = catalogPrice(row[config.price]);
      const cost = catalogPrice(row.Costo);
      return `<tr class="${active ? "" : "catalog-inactive"}">${isService ? "" : `<td data-label="Código" class="catalog-code">${esc(row.Codigo || "—")}</td>`}<td data-label="${isService ? "Servicio" : "Repuesto"}" class="catalog-name">${esc(row[config.name] || "Sin nombre")}</td>${isService ? "" : `<td data-label="Costo" class="catalog-price">${cost === null ? '<span class="muted">Sin costo</span>' : money(cost)}</td>`}<td data-label="Precio ${isService ? "sugerido" : "de venta"}" class="catalog-price">${price === null ? '<span class="muted">Sin precio</span>' : money(price)}</td><td data-label="Estado"><span class="catalog-status ${active ? "activo" : "inactivo"}">${statusLabel(active)}</span></td><td data-label="Acciones"><button type="button" class="ghost" data-edit="${table}:${esc(row[config.pk])}">Editar</button></td></tr>`;
    }).join("") || `<tr><td colspan="${isService ? 4 : 6}" class="catalog-empty">No se encontraron ${config.title.toLowerCase()}.</td></tr>`;
    $("#catalogCount").textContent = `${filtered.length} ${config.singular}${filtered.length === 1 ? "" : "es"} mostrados`;
    $("#catalogSortAlpha").classList.toggle("is-active", state[config.sort] !== "price");
    $("#catalogSortPrice").classList.toggle("is-active", state[config.sort] === "price");
    wire();
  };
  $("#catalogSearch").oninput = (event) => { state[config.query] = event.target.value; update(); };
  $("#catalogStatusFilter").onchange = (event) => { state[config.filter] = event.target.value; update(); };
  $("#catalogSortAlpha").onclick = () => { state[config.sort] = "alpha"; update(); };
  $("#catalogSortPrice").onclick = () => { state[config.sort] = "price"; update(); };
  update();
}

/* ==========================================================
   MOTOMANÍA — TABLA DE SERVICIOS
   Búsqueda, orden alfabético y orden por precio
   ========================================================== */

function servicesView() {
  const servicesStatus = state.tableStatus?.Servicios?.status || "unloaded";
  const servicesError = state.tableStatus?.Servicios?.error;

  if (servicesStatus === "unloaded") {
    $("#content").innerHTML = `
      <div class="toolbar">
        <div>
          <h2>Servicios</h2>
          <p class="muted">Cargando servicios...</p>
        </div>
      </div>
    `;
    ensureTablesLoaded(["Servicios"])
      .then(() => {
        if (state.view === "Servicios") render();
      })
      .catch(() => {
        if (state.view === "Servicios") render();
      });
    return;
  }

  if (servicesStatus === "loading") {
    $("#content").innerHTML = `
      <div class="toolbar">
        <div>
          <h2>Servicios</h2>
          <p class="muted">Cargando servicios...</p>
        </div>
      </div>
    `;
    return;
  }

  if (servicesStatus === "error") {
    $("#content").innerHTML = `
      <div class="toolbar">
        <div>
          <h2>Servicios</h2>
          <p class="error">No se pudieron cargar los servicios${servicesError ? `: ${esc(servicesError)}` : "."}</p>
        </div>
      </div>
    `;
    return;
  }

  return catalogView("Servicios");

  const servicios = [...(state.db.Servicios || [])];

  const estaActivo = (servicio) => {
    return !["false", "0", "no", "inactivo", "baja"].includes(
      String(servicio.Activo ?? "")
        .trim()
        .toLowerCase(),
    );
  };

  const precioNumerico = (valor) => {
    if (valor === "" || valor == null) return null;

    let texto = String(valor).trim().replace(/[$\s]/g, "");

    if (texto.includes(",") && texto.includes(".")) {
      texto = texto.replace(/\./g, "").replace(",", ".");
    } else if (texto.includes(",")) {
      texto = texto.replace(",", ".");
    } else if (/^\d{1,3}(\.\d{3})+$/.test(texto)) {
      texto = texto.replace(/\./g, "");
    }

    const numero = Number(texto);

    return Number.isFinite(numero) && numero >= 0 ? numero : null;
  };

  const compararNombres = (a, b) =>
    String(a.Nombre || "").localeCompare(String(b.Nombre || ""), "es", {
      sensitivity: "base",
      numeric: true,
    });

  $("#content").innerHTML = `
    <div class="toolbar">
      <div>
        <h2>Servicios</h2>
        <p class="muted">
          ${servicios.length} servicios registrados
        </p>
      </div>

      <button type="button" data-add="Servicios">
        + Nuevo servicio
      </button>
    </div>

    <div class="services-table-tools">

      <input
        id="serviceSearch"
        type="search"
        placeholder="Buscar servicio..."
        autocomplete="off"
        value="${esc(state.serviceQuery || "")}"
      >

      <div class="services-sort-actions">

        <button
          type="button"
          id="sortServicesAlpha"
          class="ghost services-sort-button"
        >
          A–Z Orden alfabético
        </button>

        <button
          type="button"
          id="sortServicesPrice"
          class="ghost services-sort-button"
        >
          $ Orden por precio
        </button>

      </div>
    </div>

    <div class="services-table-wrap">
      <table class="services-table">

        <thead>
          <tr>
            <th>Servicio</th>
            <th>Precio sugerido</th>
            <th>Estado</th>
            <th>Acciones</th>
          </tr>
        </thead>

        <tbody id="servicesRows"></tbody>

      </table>
    </div>

    <p id="servicesCount" class="muted"></p>
  `;

  function actualizarTabla() {
    const terminos = String(state.serviceQuery || "")
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map(normalizeSearch);

    const resultado = servicios.filter((servicio) => {
      const texto = normalizeSearch(
        [servicio.Nombre, servicio.IDServicio, servicio.PrecioSugerido].join(
          " ",
        ),
      );

      return terminos.every((termino) => texto.includes(termino));
    });

    resultado.sort((a, b) => {
      if (state.serviceSort === "price") {
        const precioA = precioNumerico(a.PrecioSugerido);
        const precioB = precioNumerico(b.PrecioSugerido);

        if (precioA === null && precioB !== null) return 1;
        if (precioB === null && precioA !== null) return -1;

        if (precioA !== null && precioB !== null) {
          if (precioA !== precioB) return precioA - precioB;
        }
      }

      return compararNombres(a, b);
    });

    $("#servicesRows").innerHTML =
      resultado
        .map((servicio) => {
          const activo = estaActivo(servicio);
          const precio = precioNumerico(servicio.PrecioSugerido);

          return `
        <tr class="${activo ? "" : "service-inactive"}">

          <td class="services-name">
            ${esc(servicio.Nombre || "Sin nombre")}
          </td>

          <td class="services-price">
            ${
              precio === null
                ? '<span class="muted">Sin precio</span>'
                : money(precio)
            }
          </td>

          <td>
            <span class="services-status ${activo ? "activo" : "inactivo"}">
              ${activo ? "Activo" : "Inactivo"}
            </span>
          </td>

          <td>
            <button
              type="button"
              class="ghost"
              data-edit="Servicios:${esc(servicio.IDServicio)}"
            >
              Editar
            </button>
          </td>

        </tr>
      `;
        })
        .join("") ||
      `
      <tr>
        <td colspan="4" class="services-empty">
          No se encontraron servicios.
        </td>
      </tr>
    `;

    // Contador corregido
    $("#servicesCount").textContent =
      `${resultado.length} servicio(s) mostrados`;

    $("#sortServicesAlpha").classList.toggle(
      "is-active",
      state.serviceSort !== "price",
    );

    $("#sortServicesPrice").classList.toggle(
      "is-active",
      state.serviceSort === "price",
    );

    // Reconectar botones de edición y alta
    wire();
  }

  $("#serviceSearch").addEventListener("input", (event) => {
    state.serviceQuery = event.target.value;
    actualizarTabla();
  });

  $("#sortServicesAlpha").onclick = () => {
    state.serviceSort = "alpha";
    actualizarTabla();
  };

  $("#sortServicesPrice").onclick = () => {
    state.serviceSort = "price";
    actualizarTabla();
  };

  actualizarTabla();
}

function list(table) {
  if (!defs[table]) return;

  if (table === "Repuestos") {
    const partsStatus = state.tableStatus?.Repuestos?.status || "unloaded";
    const partsError = state.tableStatus?.Repuestos?.error;

    if (partsStatus === "unloaded") {
      $("#content").innerHTML = `
        <div class="toolbar">
          <div>
            <h2>Repuestos</h2>
            <p class="muted">Cargando repuestos...</p>
          </div>
        </div>
      `;
      ensureTablesLoaded(["Repuestos"])
        .then(() => {
          if (state.view === "Repuestos") render();
        })
        .catch(() => {
          if (state.view === "Repuestos") render();
        });
      return;
    }

    if (partsStatus === "loading") {
      $("#content").innerHTML = `
        <div class="toolbar">
          <div>
            <h2>Repuestos</h2>
            <p class="muted">Cargando repuestos...</p>
          </div>
        </div>
      `;
      return;
    }

    if (partsStatus === "error") {
      $("#content").innerHTML = `
        <div class="toolbar">
          <div>
            <h2>Repuestos</h2>
            <p class="error">No se pudieron cargar los repuestos${partsError ? `: ${esc(partsError)}` : "."}</p>
          </div>
        </div>
      `;
      return;
    }
    return catalogView("Repuestos");
  }

  if (table === "Motos") {
    renderMotosTable();
    return;
  }

  // Clientes usa su tabla compacta en lugar de tarjetas.
  if (table === "Clientes") {
    renderClientsTable();
    return;
  }
  const original =
    table === "Pagos"
      ? (state.db[table] || []).filter((row) => !isDuplicatedPaymentHeader(row))
      : [...(state.db[table] || [])];
  const rows =
    table === "Ordenes_Trabajo"
      ? original
          .map((record, index) => ({ record, index }))
          .sort((a, b) => {
            const byDate = String(b.record.FechaIngreso || "").localeCompare(
              String(a.record.FechaIngreso || ""),
            );
            return byDate || b.index - a.index;
          })
          .map((entry) => entry.record)
      : original;
  const orderFilter = state.orderFilter;
  const activeFiltered = rows.filter((row) => {
    if (table === "Motos") return motoIsActive(row);
    if (table !== "Ordenes_Trabajo") return true;
    if (orderFilter === "open")
      return !["Entregada", "Cancelada"].includes(row.Estado);
    if (orderFilter === "ready") return row.Estado === "Lista para retirar";
    if (orderFilter === "parts") return row.Estado === "Esperando repuestos";
    return true;
  });
  const heading =
    table === "Ordenes_Trabajo" && orderFilter
      ? {
          open: "Trabajos abiertos",
          ready: "Listas para retirar",
          parts: "Esperando repuestos",
        }[orderFilter]
      : defs[table].title;
  $("#content").innerHTML =
    `<div class="toolbar"><div><h2>${heading}</h2><p class="muted">${activeFiltered.length} registro${activeFiltered.length === 1 ? "" : "s"}${table === "Ordenes_Trabajo" ? " · más recientes primero" : ""}</p></div><div class="toolbar-actions">${table === "Ordenes_Trabajo" && orderFilter ? '<button type="button" class="ghost" id="clearOrderFilter">Ver todos los trabajos</button>' : ""}<button data-add="${table}">+ ${table === "Ordenes_Trabajo" ? "NUEVO INGRESO" : "Nuevo"}</button></div></div>
  ${table === "Motos" ? '<label class="show-inactive"><input type="checkbox" id="showInactiveMotos"> Mostrar motos dadas de baja</label>' : ""}
  <input id="search" placeholder="${table === "Ordenes_Trabajo" ? "Buscar cliente, patente, marca o problema…" : "Buscar nombre, patente o descripción…"}" aria-label="Buscar en ${defs[table].title}"><div class="list ${table === "Ordenes_Trabajo" ? "order-list" : ""}" id="results"></div>`;
  $("#clearOrderFilter")?.addEventListener("click", () => {
    state.orderFilter = "";
    list(table);
  });
  const display = () => {
    const filtered = rows.filter((row) => {
      if (
        table === "Motos" &&
        !motoIsActive(row) &&
        !$("#showInactiveMotos")?.checked
      )
        return false;
      if (table === "Ordenes_Trabajo") {
        if (
          orderFilter === "open" &&
          ["Entregada", "Cancelada"].includes(row.Estado)
        )
          return false;
        if (orderFilter === "ready" && row.Estado !== "Lista para retirar")
          return false;
        if (orderFilter === "parts" && row.Estado !== "Esperando repuestos")
          return false;
      }
      const words = $("#search").value.trim().split(/\s+/).filter(Boolean);
      return words.every((word) =>
        searchableRecord(table, row).includes(normalizeSearch(word)),
      );
    });
    $("#results").innerHTML =
      filtered
        .map((row) =>
          table === "Clientes"
            ? customerCard(row)
            : table === "Motos"
              ? motoCard(row)
              : table === "Pagos"
                ? paymentCard(row)
                : table === "Ordenes_Trabajo"
                  ? orderCardView(row)
                  : `<div class="item"><strong>${esc(row.Nombre || row.Descripcion || row.IDServicio || row.IDRepuesto || row.IDDetalle)}</strong><button class="ghost" data-edit="${esc(table)}:${esc(row[{ Servicios: "IDServicio", Repuestos: "IDRepuesto", Detalle_Trabajo: "IDDetalle" }[table]])}">Editar</button></div>`,
        )
        .join("") || '<div class="empty">No se encontraron registros.</div>';
    wire();
  };
  $("#search").oninput = display;
  $("#showInactiveMotos")?.addEventListener("change", display);
  display();
}

function selectOpts(field, selectedValue = "") {
  let arr = [];
  if (field === "IDCliente")
    arr = state.db.Clientes.map((x) => [x.IDCliente, x.Nombre]);
  if (field === "IDMoto")
    arr = state.db.Motos.filter(
      (bike) =>
        motoIsActive(bike) || String(bike.IDMoto) === String(selectedValue),
    ).map((x) => [x.IDMoto, `${cliente(x.IDCliente)} · ${moto(x.IDMoto)}`]);
  if (field === "IDOrden")
    arr = state.db.Ordenes_Trabajo.map((x) => [
      x.IDOrden,
      `${cliente(recordBike(x.IDMoto)?.IDCliente)} · ${moto(x.IDMoto)} · ${orderStageLabel(x.Estado)}`,
    ]);
  if (field === "Estado") arr = ORDER_STAGES;
  if (field === "Tipo") arr = ["Servicio", "Repuesto"].map((x) => [x, x]);
  if (field === "Medio")
    arr = ["Efectivo", "Transferencia", "Débito", "Crédito", "QR", "Otro"].map(
      (x) => [x, x],
    );
  return arr;
}

function form(table, id = "", preset = {}, remember = true, orderId = "") {
  if (table === "Ordenes_Trabajo" && !id) {
    openQuickIntake({ motoId: preset.IDMoto || "" });
    return;
  }
  const paymentEdit = table === "Pagos" && Boolean(id);
  const paymentOperationId = paymentEdit ? uploadKey("edit_payment") : "";
  const paymentReturnOrder = paymentEdit ? state.activeOrderId : "";
  const isOrderEdit = Boolean(orderId && id && ["Clientes", "Motos", "Ordenes_Trabajo"].includes(table));
  if (remember) rememberScreen({ kind: "form", table, id, preset, orderId: isOrderEdit ? orderId : "" });
  const paymentOrderId =
    table === "Pagos" && !id ? state.paymentOrderContextId : "";
  const paymentOrder = paymentOrderId
    ? (state.db.Ordenes_Trabajo || []).find(
        (order) => order.IDOrden === paymentOrderId,
      )
    : null;
  const paymentContext = paymentOrder ? orderContext(paymentOrderId) : null;
  if (!paymentContext) state.paymentOrderContextId = "";
  state.activeOrderId = "";
  state.galleryRequest += 1;
  const def = defs[table];
  const pk = {
    Clientes: "IDCliente",
    Motos: "IDMoto",
    Ordenes_Trabajo: "IDOrden",
    Detalle_Trabajo: "IDDetalle",
    Pagos: "IDPago",
    Servicios: "IDServicio",
    Repuestos: "IDRepuesto",
  }[table];
  const existing = (state.db[table] || []).find((row) => row[pk] === id) || {};
  const row = { ...existing, ...preset };
  const formFields = paymentEdit
    ? ["Importe", "Medio", "Fecha", "Observaciones"]
    : !isAdmin() && table === "Detalle_Trabajo"
    ? (id ? ["Tipo", "Descripcion", "Cantidad"] : ["IDOrden", "Tipo", "Descripcion", "Cantidad"])
    : (isOrderEdit ? orderEditFields(table) : def.fields);
  const fields = formFields
    .map((field) => {
      const value = field === "Activo" && ["Servicios", "Repuestos"].includes(table)
        ? (row[field] ?? true)
        : (row[field] ?? "");
      const opts = selectOpts(field, value);
      const required = def.required.includes(field) ? "required" : "";
      const label =
        {
          IDCliente: "Cliente",
          IDMoto: "Moto (cliente · patente)",
          Telefono: "Teléfono",
          Anio: "Año",
          Cilindrada: "Cilindrada (cc)",
          FechaPrometida: "Fecha prometida",
          FechaEntrega: "Fecha de entrega",
          Problema: "Problema informado",
          PrecioUnitario: "Precio unitario",
        }[field] || field;
      const displayValue = field.startsWith("Fecha")
        ? table === "Pagos"
          ? paymentDateInputValue(value)
          : String(value).slice(0, 10)
        : value;
      const input = field === "Activo" && ["Servicios", "Repuestos"].includes(table)
        ? `<span class="active-toggle-control"><input type="hidden" name="Activo" value="false"><input id="activeToggle" class="active-toggle-input" type="checkbox" name="Activo" value="true" ${isCatalogActive(value) ? "checked" : ""} role="switch" aria-label="Activo"><span class="active-toggle-track" aria-hidden="true"></span><span class="active-toggle-text">${isCatalogActive(value) ? "Sí" : "No"}</span></span>`
        : opts.length
        ? `<select name="${field}" ${required} ${paymentContext && field === "IDOrden" ? "disabled" : ""}><option value="">Seleccionar…</option>${opts.map(([v, text]) => `<option value="${esc(v)}" ${String(value) === String(v) ? "selected" : ""}>${esc(text)}</option>`).join("")}</select>${paymentContext && field === "IDOrden" ? `<input type="hidden" name="IDOrden" value="${esc(value)}">` : ""}`
        : ["Observaciones", "Problema", "Diagnostico"].includes(field)
          ? `<textarea name="${field}" ${required}>${esc(value)}</textarea>`
          : `<input name="${field}" value="${esc(displayValue)}" ${required} ${["Importe", "Cantidad", "PrecioUnitario", "PrecioSugerido", "Costo", "PrecioVenta", "Descuento", "Kilometraje", "Cilindrada", "Anio"].includes(field) ? `type="number" step="any" min="${table === "Pagos" && field === "Importe" ? "0.01" : "0"}"` : field.startsWith("Fecha") ? 'type="date"' : 'type="text"'}>`;
      return `<label>${esc(label)}${input}</label>`;
    })
    .join("");
  const clientNew = table === "Clientes" && !id;
  const bikeNew = table === "Motos" && !id;
  const extraButton = clientNew
    ? '<button type="submit" data-next="moto">GUARDAR Y AGREGAR MOTO →</button>'
    : bikeNew
      ? '<button type="submit" data-next="work">GUARDAR Y CREAR TRABAJO →</button>'
      : "";
  const paymentSummary = paymentContext
    ? `<section class="payment-order-summary panel"><p class="eyebrow">Resumen del trabajo</p><div class="payment-order-heading"><div><h2>${esc(paymentContext.client?.Nombre || "Cliente sin identificar")}</h2><p>${esc([paymentContext.bike?.Marca, paymentContext.bike?.Modelo, paymentContext.bike?.Patente].filter(Boolean).join(" · ") || "Moto sin identificar")}</p></div><span class="badge">Orden ${esc(paymentOrderId)}</span></div><div class="payment-summary-values"><div><span>Total del trabajo</span><b>${money(paymentContext.totals.total)}</b></div><div><span>Cobrado anteriormente</span><b>${money(paymentContext.totals.paid)}</b></div><div class="payment-due"><span>Saldo pendiente</span><b>${money(paymentContext.totals.due)}</b></div></div></section>`
    : "";
  const orderEditTitle = { Clientes: "Editar cliente", Motos: "Editar moto", Ordenes_Trabajo: "Editar trabajo" }[table];
  $("#content").innerHTML =
    `<div class="toolbar"><div><h2>${paymentEdit ? "Editar cobro" : isOrderEdit ? orderEditTitle : paymentContext ? "Registrar nuevo cobro" : `${id ? "Editar" : "Nuevo"} · ${def.title}`}</h2><p class="muted">${paymentEdit ? `Se conserva el cobro ${esc(id)} y su orden asociada. La modificación quedará auditada.` : isOrderEdit ? "Los cambios se aplicarán a este registro y volverás a la misma orden." : paymentContext ? "El cobro quedará vinculado a esta orden." : clientNew ? "Registrá el cliente y seguí directamente con su moto." : bikeNew ? "La moto queda asociada al cliente y podés abrir el trabajo inmediatamente." : ""}</p></div><button class="ghost" id="back">← Volver</button></div>${paymentSummary}<form id="editForm" class="panel order-context-form"><div class="fields">${fields}${paymentEdit ? '<label class="payment-edit-reason">Motivo de la corrección (opcional)<textarea name="MotivoCorreccion" maxlength="500" placeholder="Ej.: el medio correcto era efectivo"></textarea></label>' : ""}</div><div class="form-save-actions"><button type="submit" data-next="default">${paymentContext ? "Guardar cobro" : `Guardar${id ? " cambios" : ""}`}</button>${extraButton}</div></form>`;
  $("#back").onclick = () => {
    if (isOrderEdit) return goBack({ kind: "order", id: orderId });
    goBack({ kind: "view", view: table });
  };
  const activeToggle = $("#activeToggle");
  if (activeToggle) {
    const activeLabel = activeToggle.parentElement.querySelector(".active-toggle-text");
    activeToggle.addEventListener("change", () => {
      activeLabel.textContent = activeToggle.checked ? "Sí" : "No";
      activeToggle.parentElement.classList.toggle("is-active", activeToggle.checked);
    });
    activeToggle.parentElement.classList.toggle("is-active", activeToggle.checked);
  }
  $("#editForm").onsubmit = async (event) => {
    event.preventDefault();
    const formEl = event.currentTarget;
    if (formEl.dataset.saving === "true") return;
    const next = event.submitter?.dataset.next || "default";
    const record = Object.fromEntries(new FormData(formEl));
    const correctionReason = String(record.MotivoCorreccion || "").trim();
    delete record.MotivoCorreccion;
    if (id && !paymentEdit) record[pk] = id;
    if (["Servicios", "Repuestos"].includes(table))
      record.Activo = isCatalogActive(record.Activo);
    if (table === "Pagos") {
      const amount = Number(record.Importe);
      if (!Number.isFinite(amount) || amount <= 0)
        return toast("El importe debe ser mayor que cero.");
      record.Importe = amount;
    }
    if (paymentEdit) {
      if (Number(record.Importe) === Number(existing.Importe)) delete record.Importe;
      if (String(record.Medio || "") === String(existing.Medio || "")) delete record.Medio;
      if (String(record.Fecha || "") === paymentDateInputValue(existing.Fecha)) delete record.Fecha;
      if (String(record.Observaciones || "").trim() === String(existing.Observaciones || "").trim())
        delete record.Observaciones;
      if (!Object.keys(record).length)
        return toast("No hay cambios para guardar en este cobro.");
    }
    if (table === "Clientes") {
      if (!id) record.Telefono = record.WhatsApp?.trim() || "";
      else if (record.WhatsApp?.trim() && !existing.Telefono)
        record.Telefono = record.WhatsApp.trim();
    }
    if (table === "Motos" && !id) {
      const duplicate = activeClientBikes(record.IDCliente).find(
        (bike) =>
          normalizeSearch(bike.Patente) === normalizeSearch(record.Patente),
      );
      if (duplicate)
        return toast(
          "Esta patente ya está registrada para este cliente. Abrí la moto existente.",
        );
      record.Activo = true;
    }
    if (
      table === "Ordenes_Trabajo" &&
      record.Estado === "Entregada" &&
      !record.FechaEntrega
    )
      record.FechaEntrega = localToday();
    formEl.dataset.saving = "true";
    formEl.querySelectorAll('button[type="submit"]').forEach((button) => {
      button.disabled = true;
      button.dataset.originalText = button.textContent;
      button.textContent = "Guardando...";
    });
    try {
      const response = paymentEdit
        ? await api("editPayment", {
            IDPago: id,
            record,
            Motivo: correctionReason,
            IDOperacion: paymentOperationId,
          })
        : await api("save", { table, record });
      const saved = paymentEdit ? response?.payment : response;
      if (!saved?.[pk])
        throw Error("El servidor no confirmó el registro guardado.");
      updateDbRecord(table, saved, pk);
      if (paymentEdit && response?.correction)
        updateDbRecord("Correcciones_Pagos", response.correction, "IDCorreccion");
      toast(paymentEdit ? "Cobro actualizado y corrección auditada." : paymentContext ? "Cobro registrado correctamente." : "Guardado correctamente.");
      if (clientNew && next === "moto") {
        await synchronizeAfterSave();
        state.view = "Motos";
        form("Motos", "", { IDCliente: saved.IDCliente });
      } else if (bikeNew && next === "work") {
        await synchronizeAfterSave();
        openQuickIntake({ clientId: saved.IDCliente, motoId: saved.IDMoto });
      } else {
        if (isOrderEdit) {
          state.view = "Ordenes_Trabajo";
          const previousScreen = state.navStack[state.navStack.length - 1];
          if (previousScreen?.kind === "order" && previousScreen.id === orderId)
            state.navStack.pop();
          state.currentScreen = { kind: "order", id: orderId };
          await synchronizeAfterSave();
          orderDetail(orderId, false);
          return;
        }
        if (paymentEdit) {
          await load();
          if (paymentReturnOrder) orderDetail(paymentReturnOrder, false);
          return;
        }
        if (paymentContext) {
          state.paymentOrderContextId = "";
          state.currentScreen = { kind: "order", id: paymentOrderId };
          orderDetail(paymentOrderId, false);
          return;
        }
        state.view = table === "Ordenes_Trabajo" ? "Ordenes_Trabajo" : table;
        await synchronizeAfterSave();
        if (table === "Clientes") customerDetail(saved.IDCliente);
        else if (table === "Motos") motoDetail(saved.IDMoto);
        else if (table === "Ordenes_Trabajo") orderDetail(saved.IDOrden);
        else if (table === "Detalle_Trabajo") {
          state.currentScreen = { kind: "order", id: saved.IDOrden };
          orderDetail(saved.IDOrden, false);
        }
      }
    } catch (error) {
      if (error instanceof SessionExpiredError) showLogin(error.message);
      else toast(`No se pudo guardar: ${error.message}`);
    } finally {
      formEl.dataset.saving = "false";
      formEl.querySelectorAll('button[type="submit"]').forEach((button) => {
        button.disabled = false;
        button.textContent = button.dataset.originalText || "Guardar";
      });
    }
  };
}

function ensurePhotoGalleryStyles() {
  if (document.getElementById("motomania-photo-gallery-styles")) return;
  const style = document.createElement("style");
  style.id = "motomania-photo-gallery-styles";
  style.textContent =
    ".photo-gallery{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px;margin:14px 0}.photo-card{overflow:hidden;background:#14151a;border:1px solid #3b3d46;border-radius:11px;min-height:176px}.photo-thumb{display:block;width:100%;aspect-ratio:4/3;border:0;border-bottom:1px solid #3b3d46;background:#24262e;cursor:pointer;padding:0}.photo-thumb img{display:block;width:100%;height:100%;object-fit:cover}.photo-thumb:hover{filter:brightness(1.12);transform:none}.video-thumb{display:grid;place-items:center;align-content:center;gap:8px;background:linear-gradient(145deg,#202b3a,#101720);color:#fff}.video-play{display:grid;place-items:center;width:48px;height:48px;padding-left:3px;border-radius:50%;background:#b32034;font-size:22px}.photo-caption{padding:9px 10px;color:#c7c8cd;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.photo-caption b{display:block;color:#fff;margin-bottom:3px}.photo-loading,.photo-error{display:grid;place-items:center;min-height:132px;padding:12px;text-align:center;color:#aeb0ba;font-size:12px}.photo-error{color:#ffafb3}.photo-empty{padding:22px;text-align:center;color:#aeb0ba;border:1px dashed #464852;border-radius:10px}.photo-modal{position:fixed;z-index:50;inset:0;padding:20px;background:#000d;display:grid;place-items:center}.photo-modal-box{position:relative;max-width:min(920px,100%);max-height:100%;padding:40px 0 0}.photo-modal img,.photo-modal video{display:block;max-width:100%;max-height:calc(100vh - 90px);border-radius:10px;background:#000}.photo-modal-close{position:absolute;right:0;top:0;min-height:32px;padding:5px 10px}@media(max-width:540px){.photo-gallery{grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}.photo-modal{padding:12px}}";
  document.head.append(style);
}
function openPhotoModal(src, title) {
  const modal = document.createElement("div"),
    box = document.createElement("div"),
    close = document.createElement("button"),
    image = document.createElement("img");
  modal.className = "photo-modal";
  box.className = "photo-modal-box";
  close.className = "photo-modal-close";
  close.type = "button";
  close.textContent = "Cerrar";
  image.src = src;
  image.alt = title;
  box.append(close, image);
  modal.append(box);
  const dismiss = () => {
    document.removeEventListener("keydown", onKey);
    modal.remove();
  };
  const onKey = (event) => {
    if (event.key === "Escape") dismiss();
  };
  close.onclick = dismiss;
  modal.onclick = (event) => {
    if (event.target === modal) dismiss();
  };
  document.addEventListener("keydown", onKey);
  document.body.append(modal);
  close.focus();
}
function openMediaModal(src, title, video = false) {
  if (!video) return openPhotoModal(src, title);
  const modal = document.createElement("div");
  const box = document.createElement("div");
  const close = document.createElement("button");
  const player = document.createElement("video");
  modal.className = "photo-modal video-modal";
  box.className = "photo-modal-box";
  close.className = "photo-modal-close";
  close.type = "button";
  close.textContent = "Cerrar";
  player.src = src;
  player.controls = true;
  player.autoplay = true;
  player.playsInline = true;
  player.setAttribute("aria-label", title || "Video del trabajo");
  box.append(close, player);
  modal.append(box);
  const dismiss = () => {
    player.pause();
    player.removeAttribute("src");
    player.load();
    document.removeEventListener("keydown", onKey);
    modal.remove();
  };
  const onKey = (event) => {
    if (event.key === "Escape") dismiss();
  };
  close.onclick = dismiss;
  modal.onclick = (event) => {
    if (event.target === modal) dismiss();
  };
  document.addEventListener("keydown", onKey);
  document.body.append(modal);
  close.focus();
}
function isVideoRecord(photo) {
  return /\.(mp4|webm|mov)$/i.test(String(photo?.NombreArchivo || ""));
}
function isCurrentGallery(request, orderId) {
  return (
    state.galleryRequest === request &&
    state.activeOrderId === orderId &&
    document.getElementById("photoGallery")
  );
}

function rememberPhotoSource(fileId, source) {
  state.photoSources.delete(fileId);
  state.photoSources.set(fileId, source);
  while (state.photoSources.size > PHOTO_SOURCE_CACHE_LIMIT) {
    state.photoSources.delete(state.photoSources.keys().next().value);
  }
}

async function getPhotoSource(fileId, signal) {
  const cached = state.photoSources.get(fileId);
  if (cached) return cached;

  const pending = state.photoRequests.get(fileId);
  if (pending?.signal === signal) return pending.promise;

  const request = (async () => {
    let lastError;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await api(
          "getPhoto",
          { DriveFileId: fileId },
          {
            signal,
            background: true,
          },
        );
      } catch (error) {
        if (
          error?.name === "AbortError" ||
          error instanceof SessionExpiredError
        )
          throw error;
        lastError = error;
        if (!error?.retriable || attempt === 1) break;
        if (attempt === 0) {
          console.warn("[MOTOMANÍA] Reintentando carga de fotografía", fileId);
          await new Promise((resolve) => setTimeout(resolve, 350));
        }
      }
    }
    throw lastError;
  })();
  state.photoRequests.set(fileId, { promise: request, signal });
  try {
    return await request;
  } finally {
    if (state.photoRequests.get(fileId)?.promise === request)
      state.photoRequests.delete(fileId);
  }
}

async function loadPhotoThumbnail(photo, index, request, orderId, signal) {
  const gallery = document.getElementById("photoGallery");

  if (!gallery) return;

  const card = gallery.querySelector(`[data-photo-index="${index}"]`);

  if (!card) return;

  if (isVideoRecord(photo)) {
    card.classList.add("video-card");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "photo-thumb video-thumb";
    button.setAttribute("aria-label", `Reproducir ${photo.NombreArchivo || "video"}`);
    button.innerHTML = '<span class="video-play" aria-hidden="true">▶</span><span>Video</span>';
    const caption = document.createElement("div");
    caption.className = "photo-caption";
    const tipo = document.createElement("b");
    tipo.textContent = photo.Tipo || "Video";
    const nombre = document.createElement("span");
    nombre.textContent = photo.NombreArchivo || "Sin nombre";
    caption.append(tipo, nombre);
    button.onclick = async () => {
      if (button.disabled) return;
      button.disabled = true;
      button.querySelector("span:last-child").textContent = "Cargando…";
      try {
        const data = await getPhotoSource(photo.DriveFileId, signal);
        const mimeType = String(data?.mimeType || "").toLowerCase();
        const base64 = String(data?.base64 || "").replace(/\s/g, "");
        if (!VIDEO_MIME_TYPES.includes(mimeType) || !base64)
          throw new Error("El servidor no devolvió un video válido.");
        openMediaModal(`data:${mimeType};base64,${base64}`, nombre.textContent, true);
      } catch (error) {
        if (error instanceof SessionExpiredError) showLogin(error.message);
        else toast(`No se pudo abrir el video. ${error.message}`);
      } finally {
        if (button.isConnected) {
          button.disabled = false;
          button.querySelector("span:last-child").textContent = "Video";
        }
      }
    };
    card.replaceChildren(button, caption);
    return;
  }

  try {
    const data = await getPhotoSource(photo.DriveFileId, signal);

    const mimeType = String(data?.mimeType || "").toLowerCase();
    const base64 = String(data?.base64 || "").replace(/\s/g, "");

    if (!IMAGE_MIME_TYPES.includes(mimeType) || !base64) {
      throw new Error("El servidor no devolvió una imagen válida.");
    }

    if (!isCurrentGallery(request, orderId)) return;

    rememberPhotoSource(photo.DriveFileId, {
      mimeType,
      base64,
    });

    const src = `data:${mimeType};base64,${base64}`;

    const button = document.createElement("button");
    button.type = "button";
    button.className = "photo-thumb";
    button.setAttribute("aria-label", "Ampliar fotografía");

    const img = document.createElement("img");
    img.src = src;
    img.alt = photo.NombreArchivo || "Fotografía del trabajo";
    img.loading = "lazy";

    button.appendChild(img);

    button.onclick = () => {
      openPhotoModal(src, img.alt);
    };

    const caption = document.createElement("div");
    caption.className = "photo-caption";

    const tipo = document.createElement("b");
    tipo.textContent = photo.Tipo || "Fotografía";

    const nombre = document.createElement("span");
    nombre.textContent = photo.NombreArchivo || "Sin nombre";

    caption.append(tipo, nombre);

    card.replaceChildren(button, caption);
  } catch (error) {
    if (error?.name === "AbortError" || !isCurrentGallery(request, orderId))
      return;
    console.error(
      "[MOTOMANÍA] Error cargando fotografía:",
      photo.DriveFileId,
      error,
    );

    if (error instanceof SessionExpiredError) {
      showLogin(error.message);
      return;
    }

    card.classList.add("photo-error");
    card.textContent = "No se pudo cargar la fotografía: " + error.message;
  }
}

function loadPhotoGallery(photos, request, orderId, signal) {
  let nextIndex = 0;
  const worker = async () => {
    while (!signal.aborted && isCurrentGallery(request, orderId)) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= photos.length) return;
      await loadPhotoThumbnail(photos[index], index, request, orderId, signal);
    }
  };
  return Promise.all(
    Array.from(
      { length: Math.min(PHOTO_GALLERY_CONCURRENCY, photos.length) },
      worker,
    ),
  );
}

function photoQueueFor(orderId) {
  if (!state.photoQueues.has(orderId)) state.photoQueues.set(orderId, []);
  return state.photoQueues.get(orderId);
}
function releaseOrderPhotoPreviewUrl() {
  if (!state.orderPhotoPreviewUrl) return;
  URL.revokeObjectURL(state.orderPhotoPreviewUrl);
  state.orderPhotoPreviewUrl = "";
}
function addQueuedPhotos(orderId, files, type) {
  const queue = photoQueueFor(orderId);
  [...files].forEach((file) => {
    if (!isSupportedMediaFile(file))
      return toast("Solo se admiten fotos JPG, PNG o WEBP y videos MP4, WebM o MOV.");
    if (isVideoFile(file) && file.size > MAX_SOURCE_VIDEO_BYTES)
      return toast("El video original supera 250 MB y no puede procesarse de forma segura en este dispositivo.");
    const duplicate = queue.some((item) => item.file.name === file.name && item.file.size === file.size && item.file.lastModified === file.lastModified);
    if (!duplicate) queue.push({ id: uploadKey("queued"), file, type, url: URL.createObjectURL(file), status: "pending", error: "" });
  });
  renderPhotoQueue(orderId);
}
function renderPhotoQueue(orderId) {
  const root = $("#photoQueue"), queue = photoQueueFor(orderId);
  const upload = $("#uploadAllPhotos"), retry = $("#retryFailedPhotos");
  if (!root || state.activeOrderId !== orderId) return;
  root.replaceChildren(...queue.map((item) => {
    const card = document.createElement("article"); card.className = `queued-photo is-${item.status}`;
    const image = document.createElement(isVideoFile(item.file) ? "video" : "img"); image.src = item.url; image.alt = item.file.name;
    if (image.tagName === "VIDEO") { image.muted = true; image.preload = "metadata"; image.setAttribute("aria-label", `Video: ${item.file.name}`); card.classList.add("is-video"); }
    const text = document.createElement("span"); text.textContent = item.status === "failed" ? `Falló: ${item.error}` : item.status === "processing" ? "Preparando video…" : item.status === "uploading" ? (isVideoFile(item.file) ? "Subiendo video…" : "Subiendo…") : item.status === "saved" ? "Guardada" : "Pendiente";
    const remove = document.createElement("button"); remove.type = "button"; remove.className = "ghost"; remove.textContent = "Quitar"; remove.disabled = item.status === "processing" || item.status === "uploading" || item.status === "saved";
    remove.onclick = () => { const index = queue.indexOf(item); if (index >= 0) { URL.revokeObjectURL(item.url); queue.splice(index, 1); renderPhotoQueue(orderId); } };
    image.onclick = () => isVideoFile(item.file) ? openMediaModal(item.url, item.file.name, true) : openPhotoModal(item.url, item.file.name); card.append(image, text, remove); return card;
  }));
  const uploadActive = state.photoUploadOrders.has(orderId);
  const ready = queue.filter((item) => item.status === "pending" || item.status === "failed").length;
  const failed = queue.filter((item) => item.status === "failed").length;
  upload.textContent = `☁️ Subir todas (${ready})`; upload.disabled = !ready;
  upload.disabled = uploadActive || !ready;
  retry.hidden = !failed;
  retry.disabled = uploadActive || !failed;
}
async function uploadQueuedPhotos(orderId, failedOnly = false) {
  if (state.photoUploadOrders.has(orderId)) return;
  const queue = photoQueueFor(orderId);
  const selected = queue.filter((item) => (failedOnly ? item.status === "failed" : item.status === "pending" || item.status === "failed"));
  if (!selected.length) return;
  state.photoUploadOrders.add(orderId);
  renderPhotoQueue(orderId);
  let next = 0;
  const worker = async () => {
    while (next < selected.length) {
      const item = selected[next++]; item.error = "";
      try {
        const encoded = await encodeMediaFile(item.file, (stage) => {
          item.status = stage;
          renderPhotoQueue(orderId);
        });
        const saved = confirmUploadedPhoto(await api("uploadPhoto", { IDOrden: orderId, Tipo: item.type, ...encoded, uploadKey: item.id }), orderId);
        updateDbRecord("Fotos", saved, "IDFoto"); item.status = "saved";
      } catch (error) { item.status = "failed"; item.error = error.message || "No se pudo subir"; if (error instanceof SessionExpiredError) showLogin(error.message); }
      renderPhotoQueue(orderId);
    }
  };
  const concurrency = selected.some((item) => isVideoFile(item.file))
    ? 1
    : PHOTO_UPLOAD_CONCURRENCY;
  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, selected.length) }, worker));
  } finally {
    state.photoUploadOrders.delete(orderId);
    renderPhotoQueue(orderId);
  }
  if (state.activeOrderId === orderId) { toast("Subida de archivos finalizada."); orderDetail(orderId, false); }
}

function orderDetail(id, remember = true) {
  releaseOrderPhotoPreviewUrl();
  const o = state.db.Ordenes_Trabajo.find((x) => x.IDOrden === id);
  if (!o) return;
  const retainedQueue = state.photoQueues.get(id);
  if (retainedQueue) state.photoQueues.set(id, retainedQueue.filter((item) => {
    if (item.status !== "saved") return true;
    URL.revokeObjectURL(item.url);
    return false;
  }));
  if (remember) rememberScreen({ kind: "order", id });
  const d = state.db.Detalle_Trabajo.filter((x) => x.IDOrden === id),
    p = state.db.Pagos.filter((x) => x.IDOrden === id),
    photos = state.db.Fotos.filter((x) => x.IDOrden === id),
    t = orderFinancialSummary(id);
  state.galleryAbortController?.abort();
  const galleryAbortController = new AbortController();
  state.galleryAbortController = galleryAbortController;
  state.activeOrderId = id;
  const galleryRequest = ++state.galleryRequest;
  ensurePhotoGalleryStyles();

  const gallery = photos.length
    ? `
    <div id="photoGallery" class="photo-gallery" aria-live="polite">
      ${photos
        .map(
          (foto, index) => `
        <article
          class="photo-card"
          data-photo-index="${index}"
        >
          <div class="photo-loading">
            ${isVideoRecord(foto) ? "Preparando video…" : "Cargando fotografía…"}
          </div>
        </article>
      `,
        )
        .join("")}
    </div>
  `
    : `
    <div id="photoGallery" class="photo-empty">
      Esta orden todavía no tiene fotografías ni videos.
    </div>
  `;

  const context = orderContext(id);
  const bike = context.bike;
  const client = context.client;
  const adminMode = isAdmin();
  $("#content").innerHTML = `
    <button class="ghost" id="back">← Volver</button>

    <section class="panel order-identity-panel">
      <div class="order-identity-heading">
        <div><p class="eyebrow">Cliente y motocicleta</p><h2>${esc(client?.Nombre || "Cliente no encontrado")}</h2><p>${esc([bike?.Marca, bike?.Modelo].filter(Boolean).join(" ") || "Moto no encontrada")}${bike?.Patente ? ` · ${esc(bike.Patente)}` : ""}</p></div>
        <div class="order-context-actions">${client ? `<button class="ghost" type="button" data-order-edit="Clientes:${esc(client.IDCliente)}">✏️ Editar cliente</button>` : ""}${bike ? `<button class="ghost" type="button" data-order-edit="Motos:${esc(bike.IDMoto)}">✏️ Editar moto</button>` : ""}</div>
      </div>
    </section>

    <div class="panel order-work-panel">
      <div class="order-work-heading"><div><p class="eyebrow">Información del trabajo</p><b>${esc(o.Estado)}</b></div><div class="order-context-actions"><button type="button" data-order-edit="Ordenes_Trabajo:${esc(id)}">✏️ Editar trabajo</button>${adminMode && !["Entregada", "Cancelada"].includes(o.Estado) ? `<button data-deliver="${esc(id)}">💰 Registrar pago y entregar</button>` : ""}</div></div>
      <p>Problema: ${esc(o.Problema)}</p>
      <p>Diagnóstico: ${esc(o.Diagnostico)}</p>
      <p>Kilometraje: ${esc(o.Kilometraje)}</p>
    </div>

    <h2>Servicios y repuestos</h2>

    <p class="muted">
      Agregá los conceptos acá mismo, sin salir de la orden.
    </p>

    <div class="list order-concepts">
      ${d
        .map(
          (x) => `
        <div class="item concept-row">
          <div><strong>${esc(["Servicio", "Repuesto"].includes(x.Tipo) ? x.Tipo : "Sin clasificar")} · ${esc(x.Descripcion)}</strong><small>${adminMode ? `${esc(x.Cantidad)} × ${money(Number(x.PrecioUnitario))} = ${money(Number(x.Subtotal))}` : `Cantidad: ${esc(x.Cantidad)}`}</small></div>
          <div class="concept-actions"><button class="ghost" type="button" data-edit-concept="${esc(x.IDDetalle)}">✏️ Editar</button>${adminMode ? `<button class="danger-button" type="button" data-delete-concept="${esc(x.IDDetalle)}">🗑️ Borrar</button>` : ""}</div>
        </div>
      `,
        )
        .join("")}
    </div>

    <form id="inlineConceptForm" class="panel inline-concept-form">
      <h3>+ Agregar servicio o repuesto</h3>

      <div class="quick-concept-editor">
        <label>
          Tipo
          <select name="Tipo">
            <option>Servicio</option>
            <option>Repuesto</option>
          </select>
        </label>

        <label>
          Descripción
          <input name="Descripcion" required placeholder="Ej.: cambio de aceite">
        </label>

        <label>
          Cantidad
          <input name="Cantidad" type="number" min="0.01" step="any" value="1" required>
        </label>

        ${adminMode ? `<label>
          Precio unitario ($)
          <input name="PrecioUnitario" type="number" min="0" step="any" required>
        </label>` : ""}

        <button id="inlineConceptSubmit" type="submit">
          Guardar concepto
        </button>
      </div>
    </form>

    ${adminMode ? `<section class="panel order-financial-summary"><h2>Resumen financiero de la orden</h2><p class="muted">Valores históricos guardados en los conceptos. El cobrado se muestra únicamente como total real y no se distribuye entre categorías.</p><div class="order-financial-grid"><div class="financial-service"><span>Servicios / mano de obra</span><b>${money(t.services)}</b></div><div class="financial-part"><span>Repuestos</span><b>${money(t.parts)}</b></div>${t.unclassified ? `<div class="financial-unclassified"><span>Sin clasificar</span><b>${money(t.unclassified)}</b></div>` : ""}<div><span>Total de conceptos</span><b>${money(t.concepts)}</b></div><div><span>Descuento</span><b>${money(t.discount)}</b></div><div><span>Total de la orden</span><b>${money(t.total)}</b></div><div class="financial-paid"><span>Cobrado</span><b>${money(t.paid)}</b></div><div class="financial-due"><span>Saldo pendiente</span><b>${money(t.due)}</b></div></div></section>` : ""}

    ${adminMode ? `<h2>Pagos</h2>

    <div class="panel">
      <p>
        Total: ${money(t.total)} · Cobrado: ${money(t.paid)}
      </p>

      <h2 class="${t.due > 0 ? "danger" : "success"}">
        Saldo: ${money(t.due)}
      </h2>

      <div class="payment-order-list">${p.map(paymentCard).join("") || '<p class="muted">No hay cobros registrados.</p>'}</div>

      <button data-pay="${id}">+ Registrar cobro</button>

      ${
        !["Entregada", "Cancelada"].includes(o.Estado)
          ? `
            <div
              class="delivery-section"
              style="margin-top:20px;padding-top:15px;border-top:1px solid #777"
            >
              <h3>Entrega de la moto</h3>

              <label for="deliveryDate">
                Fecha de entrega
              </label>

              <input
                type="date"
                id="deliveryDate"
                value="${localToday()}"
                style="display:block;margin-top:8px;margin-bottom:12px"
              >

              <p class="muted">
                Podés registrar la entrega aunque quede un saldo pendiente.
              </p>

              <button
                type="button"
                id="confirmDelivery"
                data-confirm-delivery="${esc(id)}"
              >
                ✓ Confirmar entrega
              </button>



              
            </div>
          `
          : ""
      }
    </div>` : ""}

    <h2>Fotografías y videos</h2>

    <div class="panel">
      ${gallery}

      <form id="photoForm">
        <div class="fields">
          <label>
            Tipo
            <select name="Tipo">
              <option>Ingreso</option>
              <option>Diagnóstico</option>
              <option>Reparación</option>
              <option>Entrega</option>
              <option>General</option>
            </select>
          </label>

          <label>
            Foto
            <input
              type="file"
              name="foto"
              accept="image/*"
              capture="environment"
            >
          </label>
        </div>

        <div id="photoQueue" class="photo-queue" aria-live="polite"></div>
        <div class="photo-queue-actions"><button id="uploadAllPhotos" type="button">☁️ Subir todas (0)</button><button id="retryFailedPhotos" class="ghost" type="button" hidden>Reintentar fallidas</button></div>
      </form>

      <small>
        Las fotos y videos se almacenan de forma privada en Google Drive. Los videos se preparan a 10 segundos y 480p antes de subirlos.
      </small>
    </div>

    <button id="print" class="ghost">
      Imprimir ficha profesional / Guardar PDF
    </button>
  `;

  const photoForm = $("#photoForm");
  const photoCamera = photoForm.querySelector('input[name="foto"]');
  const photoFields = photoForm.querySelector(".fields");
  const cameraLabel = photoCamera.closest("label");
  photoCamera.name = "photoCamera";
  photoCamera.id = "orderPhotoCamera";
  photoCamera.accept = "image/jpeg,image/png,image/webp";
  photoCamera.required = false;
  photoCamera.hidden = true;
  cameraLabel.className = "photo-source-button photo-source-camera";
  cameraLabel.innerHTML =
    '<span class="photo-source-icon" aria-hidden="true">📷</span><span><strong>Sacar foto</strong><small>Abre la cámara del dispositivo</small></span>';
  cameraLabel.append(photoCamera);
  const photoFile = document.createElement("input");
  photoFile.type = "file";
  photoFile.name = "photoFile";
  photoFile.id = "orderPhotoFile";
  photoFile.accept = "image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov";
  photoFile.hidden = true;
  const fileLabel = document.createElement("label");
  fileLabel.className = "photo-source-button photo-source-file";
  fileLabel.innerHTML =
    '<span class="photo-source-icon" aria-hidden="true">🖼️</span><span><strong>Elegir archivos</strong><small>Fotos o videos existentes</small></span>';
  fileLabel.append(photoFile);
  const videoFile = document.createElement("input");
  videoFile.type = "file";
  videoFile.name = "videoFile";
  videoFile.id = "orderVideoFile";
  videoFile.accept = "video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov";
  videoFile.setAttribute("capture", "environment");
  videoFile.hidden = true;
  const videoLabel = document.createElement("label");
  videoLabel.className = "photo-source-button photo-source-video";
  videoLabel.innerHTML =
    '<span class="photo-source-icon" aria-hidden="true">🎥</span><span><strong>Grabar video</strong><small>Disponible según el dispositivo</small></span>';
  videoLabel.append(videoFile);
  photoFields.classList.add("photo-upload-fields");
  photoFields.append(videoLabel, fileLabel);
  const photoPreview = document.createElement("div");
  photoPreview.id = "orderPhotoPreview";
  photoPreview.className = "photo-upload-preview muted";
  photoPreview.textContent = "Todavía no seleccionaste una foto.";
  const photoUploadStatus = document.createElement("p");
  photoUploadStatus.id = "orderPhotoUploadStatus";
  photoUploadStatus.className = "photo-upload-status muted";
  photoFields.after(photoPreview, photoUploadStatus);
  const previewSelectedPhoto = (file, otherInput) => {
    if (!file) return;
    otherInput.value = "";
    releaseOrderPhotoPreviewUrl();
    const image = document.createElement(isVideoFile(file) ? "video" : "img");
    const url = URL.createObjectURL(file);
    state.orderPhotoPreviewUrl = url;
    image.src = url;
    image.alt = "Previsualización de la fotografía seleccionada";
    if (image.tagName === "VIDEO") {
      image.muted = true;
      image.preload = "metadata";
    }
    image.onload = () => {
      if (state.orderPhotoPreviewUrl === url) releaseOrderPhotoPreviewUrl();
    };
    const description = document.createElement("span");
    description.textContent = file.name;
    photoPreview.classList.remove("muted");
    photoPreview.replaceChildren(image, description);
  };
  photoCamera.addEventListener("change", () =>
    previewSelectedPhoto(photoCamera.files[0], photoFile),
  );
  photoFile.addEventListener("change", () =>
    previewSelectedPhoto(photoFile.files[0], photoCamera),
  );
  videoFile.addEventListener("change", () =>
    previewSelectedPhoto(videoFile.files[0], photoFile),
  );
  $("#back").onclick = () => goBack({ kind: "view", view: "Ordenes_Trabajo" });
  $("#print").onclick = () => printOrder(id);
  $("#inlineConceptForm").onsubmit = async (event) => {
    event.preventDefault();
    const frm = event.currentTarget;
    if (frm.dataset.saving === "true") return;
    frm.dataset.saving = "true";
    const button = $("#inlineConceptSubmit");
    button.disabled = true;
    button.textContent = "Guardando...";
    const record = { ...Object.fromEntries(new FormData(frm)), IDOrden: id };
    try {
      const saved = await api("save", { table: "Detalle_Trabajo", record });
      updateDbRecord("Detalle_Trabajo", saved, "IDDetalle");
      const scroll = window.scrollY;
      await synchronizeAfterSave();
      orderDetail(id);
      window.scrollTo(0, scroll);
      toast("Concepto agregado al trabajo.");
    } catch (error) {
      if (error instanceof SessionExpiredError) showLogin(error.message);
      else toast(`No se pudo guardar el concepto: ${error.message}`);
    } finally {
      frm.dataset.saving = "false";
      button.disabled = false;
      button.textContent = "Guardar concepto";
    }
  };
  photoForm.onsubmit = async (e) => {
    e.preventDefault();
    const file = photoCamera.files[0] || photoFile.files[0] || videoFile.files[0];
    if (!file) {
      photoUploadStatus.classList.add("is-error");
      photoUploadStatus.textContent = "Seleccioná una foto o video antes de subirlo.";
      return;
    }
    if (!isSupportedMediaFile(file)) {
      photoUploadStatus.classList.add("is-error");
      photoUploadStatus.textContent =
        "Solo se admiten fotos JPG, PNG o WEBP y videos MP4, WebM o MOV.";
      return toast("Solo se admiten fotos JPG, PNG o WEBP y videos MP4, WebM o MOV.");
    }
    const submit = e.target.querySelector(
      "button[type=submit], button:not([type])",
    );
    if (submit?.disabled) return;
    if (submit) {
      submit.disabled = true;
      submit.textContent = "Subiendo archivo…";
    }
    photoForm.querySelectorAll('input[type="file"]').forEach((input) => {
      input.disabled = true;
    });
    photoUploadStatus.classList.remove("is-error");
    photoUploadStatus.textContent = "Procesando y subiendo archivo…";
    try {
      const encoded = await encodeMediaFile(file);
      const saved = confirmUploadedPhoto(
        await api("uploadPhoto", {
          IDOrden: id,
          Tipo: e.target.Tipo.value,
          ...encoded,
          uploadKey:
            e.target.dataset.uploadKey ||
            (e.target.dataset.uploadKey = uploadKey(`order_${id}`)),
        }),
        id,
      );
      const existing = (state.db.Fotos || []).findIndex(
        (photo) => photo.IDFoto === saved.IDFoto,
      );
      if (existing < 0) state.db.Fotos.push(saved);
      else state.db.Fotos[existing] = saved;
      photoUploadStatus.classList.remove("is-error");
      photoUploadStatus.textContent = "Archivo guardado correctamente.";
      toast("Archivo guardado correctamente.");
      orderDetail(id);
    } catch (error) {
      if (error instanceof SessionExpiredError) showLogin(error.message);
      else {
        photoUploadStatus.classList.add("is-error");
        photoUploadStatus.textContent = `No se pudo guardar el archivo. ${error.message}`;
        toast(`No se pudo guardar el archivo. ${error.message}`);
      }
    } finally {
      if (photoForm.isConnected) {
        photoForm.querySelectorAll('input[type="file"]').forEach((input) => {
          input.disabled = false;
        });
        if (submit) {
          submit.disabled = false;
          submit.textContent = "Subir foto";
        }
      }
    }
  };
  // La cola permanece en memoria por orden aunque el usuario cambie de pantalla.
  photoFile.multiple = true;
  photoCamera.addEventListener("change", () => {
    addQueuedPhotos(id, photoCamera.files, photoForm.Tipo.value);
    photoCamera.value = "";
  });
  photoFile.addEventListener("change", () => {
    addQueuedPhotos(id, photoFile.files, photoForm.Tipo.value);
    photoFile.value = "";
  });
  videoFile.addEventListener("change", () => {
    addQueuedPhotos(id, videoFile.files, photoForm.Tipo.value);
    videoFile.value = "";
  });
  photoForm.onsubmit = (event) => event.preventDefault();
  $("#uploadAllPhotos").onclick = () => void uploadQueuedPhotos(id);
  $("#retryFailedPhotos").onclick = () => void uploadQueuedPhotos(id, true);
  renderPhotoQueue(id);
  document.querySelectorAll("[data-edit-concept]").forEach((button) => {
    button.onclick = () => form("Detalle_Trabajo", button.dataset.editConcept);
  });
  document.querySelectorAll("[data-delete-concept]").forEach((button) => {
    button.onclick = async () => {
      const item = d.find((row) => row.IDDetalle === button.dataset.deleteConcept);
      if (!item) return;
      const accepted = await confirmModal({ title: "¿Eliminar este concepto?", message: `${item.Descripcion} · ${money(Number(item.Subtotal))}`, cancelText: "Cancelar", confirmText: "Eliminar concepto", danger: true });
      if (!accepted) return;
      button.disabled = true;
      try {
        const result = await api("deleteDetail", { table: "Detalle_Trabajo", IDDetalle: item.IDDetalle });
        if (!result?.deleted || result.IDDetalle !== item.IDDetalle) throw Error("El servidor no confirmó la eliminación.");
        state.db.Detalle_Trabajo = state.db.Detalle_Trabajo.filter((row) => row.IDDetalle !== item.IDDetalle);
        orderDetail(id, false); toast("Concepto eliminado correctamente.");
      } catch (error) { button.disabled = false; toast(`No se pudo eliminar el concepto: ${error.message}`); }
    };
  });
  void loadPhotoGallery(
    photos,
    galleryRequest,
    id,
    galleryAbortController.signal,
  );
  addOrderEnhancements(id);
  wire();
}
function addOrderEnhancements(id) {
  const {
    order,
    bike,
    client,
    items,
    payments,
    totals: summary,
  } = orderContext(id);
  if (!order) return;
  const panel = document.createElement("section");
  panel.className = "panel order-workflow no-print";
  panel.innerHTML = `<div class="itemhead"><div><h2>Seguimiento de la orden</h2><p class="muted">Actualizá la etapa manualmente; esto no genera cobros ni movimientos de Caja.</p></div><span class="badge" data-state="${esc(order.Estado)}">${esc(orderStageLabel(order.Estado))}</span></div><div class="order-workflow-actions"><label>Estado<select id="orderStageSelect">${ORDER_STAGES.map(([value, label]) => `<option value="${esc(value)}" ${value === order.Estado ? "selected" : ""}>${esc(label)}</option>`).join("")}</select></label><button id="orderStageSave">Actualizar estado</button><button class="ghost" data-order-budget="${esc(id)}">Enviar presupuesto por WhatsApp</button></div>`;
  const firstPanel = $("#content .panel");
  firstPanel?.after(panel);
  $("#orderStageSave").onclick = () =>
    changeOrderStage(id, $("#orderStageSelect").value);

  const services = items.filter((item) => item.Tipo === "Servicio");
  const parts = items.filter((item) => item.Tipo === "Repuesto");
  const lineList = (rows) =>
    rows.length
      ? `<ul>${rows.map((item) => `<li>${esc(item.Descripcion || "Concepto")} · ${esc(item.Cantidad || 0)} × ${money(Number(item.PrecioUnitario) || 0)} = ${money(Number(item.Subtotal) || 0)}</li>`).join("")}</ul>`
      : "<p>Sin registros.</p>";
  const printable = document.createElement("article");
  printable.className = "print-document";
  printable.innerHTML = `<header><h1>MOTOMANÍA</h1><p>Comprobante de orden de trabajo</p></header><div class="print-grid"><p><b>Fecha:</b> ${esc(argentinaDate(new Date().toISOString()))}</p><p><b>Orden:</b> ${esc(order.IDOrden)}</p><p><b>Estado:</b> ${esc(orderStageLabel(order.Estado))}</p><p><b>Cliente:</b> ${esc(client?.Nombre || "Sin cliente")}</p><p><b>Moto:</b> ${esc([bike?.Marca, bike?.Modelo].filter(Boolean).join(" ") || "Sin moto")}</p><p><b>Patente:</b> ${esc(bike?.Patente || "Sin patente")}</p><p><b>Kilometraje:</b> ${esc(order.Kilometraje || "No informado")}</p></div><p><b>Problema informado:</b> ${esc(order.Problema || "No informado")}</p>${order.Observaciones ? `<p><b>Observaciones:</b> ${esc(order.Observaciones)}</p>` : ""}<h2>Servicios realizados</h2>${lineList(services)}<h2>Repuestos utilizados</h2>${lineList(parts)}<h2>Pagos registrados</h2>${payments.length ? `<ul>${payments.map((payment) => `<li>${!activePayment(payment) ? "ANULADO · " : ""}${esc(argentinaDate(payment.Fecha))} · ${esc(payment.Medio || "Sin medio")} · ${money(Number(payment.Importe) || 0)}</li>`).join("")}</ul>` : "<p>Sin pagos registrados.</p>"}<div class="print-totals"><p>Presupuesto total: <b>${money(summary.total)}</b></p><p>Total cobrado: <b>${money(summary.paid)}</b></p><p>Saldo pendiente: <b>${money(summary.due)}</b></p></div></article>`;
  $("#content").append(printable);
}
const printMoney = (value) =>
  new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency: "ARS",
    maximumFractionDigits: 2,
  }).format(Number(value) || 0);

function printText(value, fallback = "No informado") {
  const text = String(value ?? "").trim();
  return esc(text || fallback).replace(/\r?\n/g, "<br>");
}

function printDate(value) {
  return value ? esc(argentinaDate(value)) : "No informada";
}

function printHeader(title, subtitle, orderId) {
  return `<header class="print-ad-header"><img class="print-ad-banner" src="logo-motomania-completo.jpeg" alt="Publicidad completa de MotoManía"><div class="print-report-bar"><div class="print-report-heading"><b>${esc(title)}</b><span>${esc(subtitle)}</span></div><strong>${esc(orderId)}</strong></div></header>`;
}

function printFooter(page) {
  return `<footer class="print-report-footer"><span>Documento de servicio · No es comprobante fiscal</span><span>Página ${page} de 3</span></footer>`;
}

function printSection(number, title, content, className = "") {
  return `<section class="print-report-section ${className}"><h2><span>${number}</span>${esc(title)}</h2>${content}</section>`;
}

function printLineTable(rows, emptyText) {
  if (!rows.length)
    return `<div class="print-report-block print-empty">${esc(emptyText)}</div>`;
  const body = rows
    .map((item) => {
      const quantity = Number(item.Cantidad || 0);
      const unit = Number(item.PrecioUnitario || 0);
      const subtotal = Number(item.Subtotal) || quantity * unit;
      return `<tr><td>${printText(item.Descripcion, "Concepto sin descripción")}</td><td class="num">${quantity.toLocaleString("es-AR", { maximumFractionDigits: 2 })}</td><td class="num">${printMoney(unit)}</td><td class="num"><b>${printMoney(subtotal)}</b></td></tr>`;
    })
    .join("");
  return `<div class="print-report-block print-table-block"><table><thead><tr><th>Descripción</th><th class="num">Cant.</th><th class="num">Unitario</th><th class="num">Importe</th></tr></thead><tbody>${body}</tbody></table></div>`;
}

async function prepareOrderPrintPhotos(id) {
  const photos = (state.db.Fotos || []).filter(
    (photo) => photo.IDOrden === id && !isVideoRecord(photo),
  );
  const controller = new AbortController();
  await Promise.allSettled(
    photos.map(async (photo) => {
      if (!photo.DriveFileId || state.photoSources.has(photo.DriveFileId)) return;
      const data = await getPhotoSource(photo.DriveFileId, controller.signal);
      const mimeType = String(data?.mimeType || "").toLowerCase();
      const base64 = String(data?.base64 || "").replace(/\s/g, "");
      if (IMAGE_MIME_TYPES.includes(mimeType) && base64)
        rememberPhotoSource(photo.DriveFileId, { mimeType, base64 });
    }),
  );
}

function buildOrderPrintDocument(id) {
  const { order, bike, client, items, payments, photos, totals: summary } =
    orderContext(id);
  if (!order) return;
  document.querySelectorAll(".print-document").forEach((node) => node.remove());

  const services = items.filter((item) => item.Tipo === "Servicio");
  const parts = items.filter((item) => item.Tipo === "Repuesto");
  const otherItems = items.filter(
    (item) => !["Servicio", "Repuesto"].includes(item.Tipo),
  );
  const history = (state.db.Ordenes_Trabajo || [])
    .filter(
      (previous) =>
        String(previous.IDMoto) === String(order.IDMoto) &&
        String(previous.IDOrden) !== String(order.IDOrden),
    )
    .sort((a, b) =>
      String(b.FechaIngreso || "").localeCompare(String(a.FechaIngreso || "")),
    );
  const historyRows = history.length
    ? history
        .map((previous) => {
          const descriptions = (state.db.Detalle_Trabajo || [])
            .filter((item) => item.IDOrden === previous.IDOrden)
            .map((item) => item.Descripcion)
            .filter(Boolean)
            .join(" · ");
          return `<tr><td>${printDate(previous.FechaIngreso)}</td><td><b>${printText(previous.IDOrden)}</b></td><td>${printText(descriptions, previous.Problema || "Sin servicios detallados")}</td><td class="num"><b>${printMoney(orderFinancialSummary(previous.IDOrden).total)}</b></td></tr>`;
        })
        .join("")
    : `<tr><td colspan="4" class="print-empty">No hay servicios anteriores registrados para esta motocicleta.</td></tr>`;

  const paymentRows = [...payments]
    .sort((a, b) => String(a.Fecha || "").localeCompare(String(b.Fecha || "")))
    .map((payment) => {
      const active = activePayment(payment);
      const note = payment.Observaciones
        ? `<small>${printText(payment.Observaciones)}</small>`
        : "";
      return `<tr class="${active ? "" : "print-payment-annulled"}"><td>${printDate(payment.Fecha)}</td><td>${printText(payment.Medio, "Sin medio")}${note}</td><td>${active ? "Vigente" : "ANULADO"}</td><td class="num"><b>${printMoney(payment.Importe)}</b></td></tr>`;
    })
    .join("") || `<tr><td colspan="4" class="print-empty">No hay pagos registrados para esta orden.</td></tr>`;

  const interventionItems = services.length ? services : items;
  const intervention = interventionItems.length
    ? `<div class="print-report-block"><ul class="print-intervention-list">${interventionItems.map((item) => `<li>${printText(item.Descripcion, "Concepto sin descripción")}</li>`).join("")}</ul></div>`
    : `<div class="print-report-block print-empty">No hay intervenciones registradas.</div>`;
  const imagePhotos = photos.filter((photo) => !isVideoRecord(photo));
  const videoCount = photos.length - imagePhotos.length;
  const photoCards = imagePhotos
    .map((photo, index) => {
      const source = state.photoSources.get(photo.DriveFileId);
      if (!source) return "";
      return `<figure><img src="data:${source.mimeType};base64,${source.base64}" alt="${esc(photo.NombreArchivo || `Fotografía ${index + 1}`)}"><figcaption><b>${printText(photo.Tipo, `Fotografía ${index + 1}`)}</b><span>${printText(photo.NombreArchivo, "Archivo sin nombre")}</span></figcaption></figure>`;
    })
    .filter(Boolean)
    .join("");
  const photoContent = photoCards
    ? `<div class="print-photo-grid">${photoCards}</div>${videoCount ? `<p class="print-note">${videoCount} video${videoCount === 1 ? "" : "s"} asociado${videoCount === 1 ? "" : "s"}; el documento impreso incluye únicamente fotografías.</p>` : ""}`
    : `<div class="print-report-block print-empty">No hay fotografías registradas para esta orden.${videoCount ? ` Hay ${videoCount} video${videoCount === 1 ? "" : "s"} asociado${videoCount === 1 ? "" : "s"}.` : ""}</div>`;

  const motorcycle = [bike?.Marca, bike?.Modelo].filter(Boolean).join(" ");
  const contact = client?.WhatsApp || client?.Telefono;
  const emitted = argentinaDate(localToday());
  const deliveryDate = order.FechaEntrega || order.FechaPrometida;
  const statusClass = order.Estado === "Cancelada" ? "is-cancelled" : "";
  const otherTable = otherItems.length
    ? `${printSection("", "Otros conceptos registrados", printLineTable(otherItems, ""), "print-subsection")}`
    : "";

  const printable = document.createElement("article");
  printable.className = "print-document";
  printable.setAttribute("aria-label", `Ficha profesional de la orden ${order.IDOrden}`);
  printable.innerHTML = `
    <section class="print-sheet">
      ${printHeader("ORDEN DE TRABAJO", "Ficha de servicio e historial del vehículo", order.IDOrden)}
      <div class="print-meta"><span>Documento emitido: ${esc(emitted)}</span><span>Datos registrados en MotoManía</span></div>
      <div class="print-status ${statusClass}"><div><b>ESTADO: ${printText(orderStageLabel(order.Estado)).toUpperCase()}</b><span>Ingreso: ${printDate(order.FechaIngreso)}${order.FechaEntrega ? ` · Entrega: ${printDate(order.FechaEntrega)}` : ""}</span></div><div><b>Saldo pendiente: ${printMoney(summary.due)}</b><span>${order.FechaPrometida ? `Fecha prometida: ${printDate(order.FechaPrometida)}` : "Sin fecha prometida"}</span></div></div>
      ${printSection("01", "Datos del cliente y de la motocicleta", `<div class="print-report-block print-data-grid"><div><small>Cliente</small><b>${printText(client?.Nombre, "Cliente no identificado")}</b></div><div><small>Teléfono / WhatsApp</small><span>${printText(contact)}</span></div><div><small>Motocicleta</small><b>${printText(motorcycle, "Motocicleta no identificada")}</b></div><div><small>Dominio</small><b>${printText(bike?.Patente)}</b></div><div><small>Modelo / año</small><span>${printText(bike?.Anio)}</span></div><div><small>Kilometraje al ingresar</small><span>${order.Kilometraje !== "" && order.Kilometraje != null ? `${printText(order.Kilometraje)} km` : "No informado"}</span></div></div>`)}
      ${printSection("02", "Motivo de ingreso y diagnóstico", `<div class="print-report-block print-narrative"><small>Lo informado al ingresar</small><p>${printText(order.Problema)}</p><small>Diagnóstico registrado</small><p>${printText(order.Diagnostico, "No hay diagnóstico registrado.")}</p></div>`)}
      ${printSection("03", "Historial de servicios de esta motocicleta", `<p class="print-note">Órdenes anteriores vinculadas al mismo vehículo, de la más reciente a la más antigua.</p><div class="print-report-block print-table-block"><table><thead><tr><th>Fecha</th><th>Orden</th><th>Servicio registrado</th><th class="num">Importe</th></tr></thead><tbody>${historyRows}</tbody></table></div>`)}
      ${printFooter(1)}
    </section>
    <section class="print-sheet">
      ${printHeader("PRESUPUESTO", "Detalle económico de la orden de trabajo", order.IDOrden)}
      <div class="print-meta"><span>Cliente: ${printText(client?.Nombre, "No identificado")}</span><span>${printText(motorcycle, "Motocicleta no identificada")} · Dominio: ${printText(bike?.Patente)}</span></div>
      ${printSection("04", "Mano de obra y servicios", printLineTable(services, "No hay servicios registrados."))}
      ${printSection("05", "Repuestos y materiales", printLineTable(parts, "No hay repuestos registrados."))}
      ${otherTable}
      ${printSection("06", "Resumen del presupuesto", `<div class="print-report-block print-summary"><div><span>Mano de obra y servicios</span><b>${printMoney(orderFinancialSummary(id).services)}</b></div><div><span>Repuestos y materiales</span><b>${printMoney(orderFinancialSummary(id).parts)}</b></div>${orderFinancialSummary(id).unclassified ? `<div><span>Otros conceptos</span><b>${printMoney(orderFinancialSummary(id).unclassified)}</b></div>` : ""}<div><span>Subtotal de trabajos</span><b>${printMoney(orderFinancialSummary(id).concepts)}</b></div><div class="discount"><span>Descuento aplicado</span><b>− ${printMoney(orderFinancialSummary(id).discount)}</b></div><div class="print-grand-total"><span>TOTAL DEL TRABAJO</span><b>${printMoney(summary.total)}</b></div></div>`)}
      ${printSection("07", "Pagos registrados y saldo", `<div class="print-report-block print-table-block"><table><thead><tr><th>Fecha</th><th>Medio de pago</th><th>Estado</th><th class="num">Importe</th></tr></thead><tbody>${paymentRows}</tbody><tfoot><tr><td colspan="3">Total abonado vigente</td><td class="num">${printMoney(summary.paid)}</td></tr><tr><td colspan="3">Saldo pendiente</td><td class="num due">${printMoney(summary.due)}</td></tr></tfoot></table></div><p class="print-note">Los pagos anulados se muestran para trazabilidad, pero no integran el total abonado.</p>`)}
      ${printFooter(2)}
    </section>
    <section class="print-sheet">
      ${printHeader("INFORME TÉCNICO", "Intervención registrada y entrega del vehículo", order.IDOrden)}
      <div class="print-meta"><span>Cliente: ${printText(client?.Nombre, "No identificado")}</span><span>${printText(motorcycle, "Motocicleta no identificada")}${order.FechaEntrega ? ` · Finalización: ${printDate(order.FechaEntrega)}` : ""}</span></div>
      ${printSection("08", "Detalle de la intervención", intervention)}
      ${printSection("09", "Registro visual del trabajo", photoContent, "print-photo-section")}
      ${printSection("10", "Observaciones y recomendaciones registradas", `<div class="print-report-block print-narrative"><p>${printText(order.Observaciones, "No hay observaciones ni recomendaciones registradas para esta orden.")}</p></div>`)}
      ${printSection("11", "Constancia de entrega", `<div class="print-report-block"><div class="print-delivery-grid"><div><small>Fecha de entrega / prevista</small><b>${deliveryDate ? printDate(deliveryDate) : "No informada"}</b></div><div><small>Estado del trabajo</small><b>${printText(orderStageLabel(order.Estado))}</b></div><div><small>Total presupuestado</small><b>${printMoney(summary.total)}</b></div><div><small>Saldo al emitir este informe</small><b class="due">${printMoney(summary.due)}</b></div></div><div class="print-signatures"><div><span></span><small>Firma del responsable del taller</small></div><div><span></span><small>Conformidad del cliente</small></div></div></div>`)}
      <div class="print-legal"><b>IMPORTANTE</b><span>Este documento refleja únicamente la información registrada en MotoManía al momento de su emisión.</span></div>
      ${printFooter(3)}
    </section>`;
  $("#content").append(printable);
}

function motoDetail(id, remember = true) {
  const bike = (state.db.Motos || []).find((row) => row.IDMoto === id);
  if (!bike) return;
  if (remember) rememberScreen({ kind: "moto", id });
  state.activeOrderId = "";
  state.galleryRequest += 1;
  const owner = (state.db.Clientes || []).find(
    (row) => row.IDCliente === bike.IDCliente,
  );
  const orders = (state.db.Ordenes_Trabajo || [])
    .filter((row) => row.IDMoto === id)
    .sort((a, b) =>
      String(b.FechaIngreso || "").localeCompare(String(a.FechaIngreso || "")),
    );
  const title = [bike.Patente, bike.Marca, bike.Modelo]
    .filter(Boolean)
    .join(" · ");
  const history =
    orders
      .map((order) => {
        const items = (state.db.Detalle_Trabajo || []).filter(
          (row) => row.IDOrden === order.IDOrden,
        );
        const serviceText =
          items
            .map((item) => `${item.Tipo}: ${item.Descripcion}`)
            .join(" · ") || "Sin trabajos cargados";
        const photoCount = (state.db.Fotos || []).filter(
          (row) => row.IDOrden === order.IDOrden,
        ).length;
        const summary = totals(order.IDOrden);
        return `<article class="item history-card"><div class="itemhead"><div><strong>${esc(argentinaDate(order.FechaIngreso))} · ${esc(order.IDOrden)}</strong><small>${esc(order.Problema || "Sin motivo informado")}</small></div><span class="badge" data-state="${esc(order.Estado)}">${esc(orderStageLabel(order.Estado))}</span></div><p class="history-work">${esc(serviceText)}</p><div class="order-meta"><span>Kilometraje: ${esc(order.Kilometraje || "No informado")}</span><span>Importe: ${money(summary.total)}</span><span>${photoCount} archivo${photoCount === 1 ? "" : "s"}</span></div><button data-open="${esc(order.IDOrden)}">Abrir orden</button></article>`;
      })
      .join("") ||
    '<div class="empty">Esta moto todavía no tiene órdenes registradas.</div>';
  $("#content").innerHTML =
    `<div class="toolbar"><div><h2>${esc(title || "Moto")}</h2><p class="muted">Cliente: ${esc(owner?.Nombre || "Sin cliente")}</p></div><div>${owner ? `<button class="ghost" data-open-client="${esc(owner.IDCliente)}">Ver ficha del cliente</button>` : ""}<button class="ghost" id="back">Volver a motos</button><button data-edit="Motos:${esc(id)}">Editar moto</button>${motoIsActive(bike) ? `<button data-quick-moto="${esc(id)}">+ NUEVO TRABAJO</button>` : ""}<button class="ghost" data-moto-active="${esc(id)}" data-active="${motoIsActive(bike) ? "false" : "true"}">${motoIsActive(bike) ? "Dar de baja" : "Reactivar"}</button></div></div>${!motoIsActive(bike) ? '<p class="muted"><b>● Moto dada de baja</b></p>' : ""}<section class="panel"><h2>Historial de servicios</h2><p class="muted">Órdenes vinculadas a esta moto, desde el ingreso más reciente.</p><div class="list">${history}</div></section>`;
  $("#back").onclick = () => goBack({ kind: "view", view: "Motos" });
  wire();
}
function isSupportedPhotoFile(file) {
  const type = String(file?.type || "").toLowerCase();
  const name = String(file?.name || "").toLowerCase();
  const extension = (name.match(/\.([a-z0-9]+)$/) || [])[1] || "";
  const mimeExtension = {
    "image/jpeg": ["jpg", "jpeg"],
    "image/png": ["png"],
    "image/webp": ["webp"],
  };
  if (type && !IMAGE_MIME_TYPES.includes(type)) return false;
  if (extension && !/^(jpe?g|png|webp)$/.test(extension)) return false;
  return Boolean(
    type
      ? !extension || mimeExtension[type].includes(extension)
      : extension,
  );
}
function isVideoFile(file) {
  const type = String(file?.type || "").toLowerCase();
  const name = String(file?.name || "").toLowerCase();
  const extension = (name.match(/\.([a-z0-9]+)$/) || [])[1] || "";
  const mimeExtension = {
    "video/mp4": ["mp4"],
    "video/webm": ["webm"],
    "video/quicktime": ["mov"],
  };
  if (type && !VIDEO_MIME_TYPES.includes(type)) return false;
  if (extension && !/^(mp4|webm|mov)$/.test(extension)) return false;
  return Boolean(
    type
      ? !extension || mimeExtension[type].includes(extension)
      : extension,
  );
}
function isSupportedMediaFile(file) {
  return isSupportedPhotoFile(file) || isVideoFile(file);
}
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const comma = result.indexOf(",");
      if (comma < 0) reject(new Error("No se pudo preparar el archivo."));
      else resolve(result.slice(comma + 1));
    };
    reader.onerror = () => reject(new Error("No se pudo leer el archivo."));
    reader.readAsDataURL(file);
  });
}
function videoRecorderOptions(stream, duration) {
  if (typeof MediaRecorder !== "function" || typeof MediaRecorder.isTypeSupported !== "function")
    throw new Error("Este navegador no permite comprimir videos conservando el audio.");
  const candidates = [
    { mime: 'video/mp4;codecs="avc1.42E01E,mp4a.40.2"', type: "video/mp4", extension: "mp4", videoCodec: "h264", audioCodec: "aac" },
    { mime: 'video/webm;codecs="vp9,opus"', type: "video/webm", extension: "webm", videoCodec: "vp9", audioCodec: "opus" },
    { mime: 'video/webm;codecs="vp8,opus"', type: "video/webm", extension: "webm", videoCodec: "vp8", audioCodec: "opus" },
  ].filter((option) => MediaRecorder.isTypeSupported(option.mime));
  if (!candidates.length)
    throw new Error("Este navegador no ofrece un formato MP4 o WebM compatible para procesar el video.");
  const audioBitsPerSecond = 96000;
  const desiredTotalBitrate = Math.round((1.8 * 1024 * 1024 * 8) / Math.max(1, duration));
  const totalBitrate = Math.min(2500000, Math.max(900000, desiredTotalBitrate));
  for (const option of candidates) {
    try {
      return {
        recorder: new MediaRecorder(stream, {
          mimeType: option.mime,
          videoBitsPerSecond: Math.max(650000, totalBitrate - audioBitsPerSecond),
          audioBitsPerSecond,
        }),
        ...option,
      };
    } catch (_) {}
  }
  throw new Error("El navegador anunció soporte de video, pero no pudo iniciar el codificador con audio.");
}

function bytesContainAscii(bytes, text) {
  const pattern = [...text].map((character) => character.charCodeAt(0));
  outer: for (let index = 0; index <= bytes.length - pattern.length; index += 1) {
    for (let offset = 0; offset < pattern.length; offset += 1) {
      if (bytes[index + offset] !== pattern[offset]) continue outer;
    }
    return true;
  }
  return false;
}

async function validateRecordedCodecs(blob, output) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const has = (marker) => bytesContainAscii(bytes, marker);
  const validVideo = output.videoCodec === "h264"
    ? has("avc1") || has("avc3")
    : output.videoCodec === "vp9"
      ? has("V_VP9")
      : has("V_VP8");
  const validAudio = output.audioCodec === "aac" ? has("mp4a") : has("A_OPUS");
  if (!validVideo || !validAudio) {
    throw new Error(
      `El navegador generó códecs distintos de ${output.videoCodec.toUpperCase()}/${output.audioCodec.toUpperCase()}. No se subirá ese archivo.`,
    );
  }
}

async function resumeAudioContextWithTimeout(audioContext, timeoutMs = 5000) {
  let timeout = 0;
  try {
    await Promise.race([
      audioContext.resume(),
      new Promise((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error("El navegador tardó demasiado en habilitar el audio.")),
          timeoutMs,
        );
      }),
    ]);
  } catch (error) {
    throw new Error(`No se pudo habilitar el audio: ${error.message || error}`);
  } finally {
    clearTimeout(timeout);
  }
  if (audioContext.state !== "running")
    throw new Error("El navegador bloqueó el procesamiento del audio. Tocá nuevamente Subir e intentá otra vez.");
}

function videoMetadata(video) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("El navegador tardó demasiado en abrir el video.")),
      15000,
    );
    video.onloadeddata = () => {
      clearTimeout(timeout);
      if (
        (!(Number.isFinite(video.duration) || video.duration === Infinity) ||
          video.duration <= 0) ||
        !video.videoWidth ||
        !video.videoHeight
      )
        reject(new Error("No se pudo leer la duración o resolución del video."));
      else resolve();
    };
    video.onerror = () => {
      clearTimeout(timeout);
      reject(new Error("El formato o códec del video no puede decodificarse en este navegador."));
    };
  });
}

async function processVideoFile(file) {
  if (!isVideoFile(file)) throw new Error("El archivo seleccionado no es un video compatible.");
  if (file.size > MAX_SOURCE_VIDEO_BYTES)
    throw new Error("El video original supera 250 MB y no puede procesarse de forma segura en este dispositivo.");
  if (
    typeof MediaStream !== "function" ||
    typeof HTMLCanvasElement === "undefined" ||
    typeof HTMLCanvasElement.prototype.captureStream !== "function"
  )
    throw new Error("Este navegador no permite reducir el video a 480p.");
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass)
    throw new Error("Este navegador no permite conservar el audio durante el procesamiento.");

  const sourceUrl = URL.createObjectURL(file);
  const video = document.createElement("video");
  const canvas = document.createElement("canvas");
  let canvasStream = null;
  let combinedStream = null;
  let audioContext = null;
  let audioSource = null;
  let audioDestination = null;
  let frameTimer = 0;
  let safetyTimer = 0;
  try {
    video.preload = "auto";
    video.playsInline = true;
    video.volume = 1;
    const metadataReady = videoMetadata(video);
    video.src = sourceUrl;
    await metadataReady;

    const landscape = video.videoWidth >= video.videoHeight;
    const maxWidth = landscape ? 854 : 480;
    const maxHeight = landscape ? 480 : 854;
    const scale = Math.min(1, maxWidth / video.videoWidth, maxHeight / video.videoHeight);
    canvas.width = Math.max(2, Math.floor((video.videoWidth * scale) / 2) * 2);
    canvas.height = Math.max(2, Math.floor((video.videoHeight * scale) / 2) * 2);
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("No se pudo preparar la imagen del video.");
    context.drawImage(video, 0, 0, canvas.width, canvas.height);

    audioContext = new AudioContextClass();
    audioSource = audioContext.createMediaElementSource(video);
    audioDestination = audioContext.createMediaStreamDestination();
    audioSource.connect(audioDestination);
    await resumeAudioContextWithTimeout(audioContext);
    if (audioContext.state !== "running")
      throw new Error("El navegador bloqueó el procesamiento del audio. Tocá nuevamente Subir e intentá otra vez.");

    canvasStream = canvas.captureStream(VIDEO_TARGET_FPS);
    const videoTrack = canvasStream.getVideoTracks()[0];
    const audioTrack = audioDestination.stream.getAudioTracks()[0];
    if (!videoTrack) throw new Error("No se pudo generar la pista de video reducida.");
    if (!audioTrack) throw new Error("No se pudo conservar la pista de audio original.");
    combinedStream = new MediaStream([videoTrack, audioTrack]);
    if (combinedStream.getAudioTracks().length !== 1)
      throw new Error("El video procesado no contiene una pista de audio.");

    const clipDuration = Number.isFinite(video.duration)
      ? Math.min(VIDEO_CLIP_SECONDS, video.duration)
      : VIDEO_CLIP_SECONDS;
    const output = videoRecorderOptions(combinedStream, clipDuration);
    const chunks = [];
    const blob = await new Promise((resolve, reject) => {
      let finalError = null;
      let stopping = false;
      const stop = (error = null) => {
        if (stopping) return;
        stopping = true;
        finalError = error;
        video.pause();
        clearInterval(frameTimer);
        clearTimeout(safetyTimer);
        if (output.recorder.state !== "inactive") output.recorder.stop();
        else if (error) reject(error);
      };
      output.recorder.ondataavailable = (event) => {
        if (event.data?.size) chunks.push(event.data);
      };
      output.recorder.onerror = (event) =>
        stop(new Error(event.error?.message || "Falló la compresión del video."));
      output.recorder.onstop = () => {
        if (finalError) reject(finalError);
        else if (!chunks.length) reject(new Error("El navegador no generó datos de video."));
        else resolve(new Blob(chunks, { type: output.type }));
      };
      video.onended = () => stop();
      output.recorder.start(250);
      frameTimer = setInterval(() => {
        if (video.currentTime >= clipDuration) return stop();
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
      }, Math.round(1000 / VIDEO_TARGET_FPS));
      safetyTimer = setTimeout(
        () => stop(new Error("El procesamiento del video no finalizó correctamente.")),
        Math.ceil(clipDuration * 1000) + 5000,
      );
      video.play().catch(() =>
        stop(new Error("El navegador no pudo reproducir el video para procesarlo.")),
      );
    });

    if (!blob.size) throw new Error("El video procesado quedó vacío.");
    await validateRecordedCodecs(blob, output);
    if (blob.size > MAX_VIDEO_BYTES)
      throw new Error("El video procesado supera 8 MB. Probá grabarlo nuevamente con menos movimiento.");
    const baseName = String(file.name || "video").replace(/\.[^.]+$/, "");
    return new File(
      [blob],
      `${baseName}_10s_480p.${output.extension}`,
      { type: output.type, lastModified: Date.now() },
    );
  } catch (error) {
    throw new Error(`No se pudo preparar el video. ${error.message || error}`);
  } finally {
    clearInterval(frameTimer);
    clearTimeout(safetyTimer);
    video.pause();
    combinedStream?.getTracks().forEach((track) => track.stop());
    canvasStream?.getTracks().forEach((track) => track.stop());
    audioSource?.disconnect();
    audioDestination?.disconnect();
    if (audioContext && audioContext.state !== "closed") {
      try { await audioContext.close(); } catch (_) {}
    }
    video.removeAttribute("src");
    video.load();
    canvas.width = 0;
    canvas.height = 0;
    URL.revokeObjectURL(sourceUrl);
  }
}

async function encodeMediaFile(file, onStage = () => {}) {
  if (!isVideoFile(file)) {
    onStage("uploading");
    return {
      base64: await shrink(file),
      mimeType: "image/jpeg",
      originalName: String(file?.name || "foto.jpg").replace(/\.[^.]+$/, ".jpg"),
    };
  }
  onStage("processing");
  const processed = await processVideoFile(file);
  onStage("uploading");
  return {
    base64: await fileToBase64(processed),
    mimeType: String(processed.type || "").toLowerCase(),
    originalName: String(processed.name || "video"),
  };
}
async function sourceImage(file) {
  if (typeof createImageBitmap === "function") {
    const image = await createImageBitmap(file);
    return { image, close: () => image.close() };
  }
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () =>
        reject(new Error("No se pudo procesar la imagen seleccionada."));
      element.src = url;
    });
    return { image, close: () => URL.revokeObjectURL(url) };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}
async function shrink(file) {
  const source = await sourceImage(file);
  const img = source.image;
  const canvas = document.createElement("canvas");
  try {
    const ratio = Math.min(1, 1500 / Math.max(img.width, img.height));
    canvas.width = Math.round(img.width * ratio);
    canvas.height = Math.round(img.height * ratio);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No se pudo preparar la imagen para subir.");
    context.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.72).split(",")[1];
  } finally {
    source.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}
function resumeIntake() {
  if (state.intake) {
    state.view = "intake";
    renderIntake(false);
    return;
  }
  startIntake(loadIntakeDraft());
}
async function deliverOrder(id, fechaEntrega) {
  const order = (state.db.Ordenes_Trabajo || []).find(
    (row) => row.IDOrden === id,
  );

  if (!order || ["Entregada", "Cancelada"].includes(order.Estado)) {
    return;
  }

  if (!fechaEntrega || !/^\d{4}-\d{2}-\d{2}$/.test(fechaEntrega)) {
    toast("Seleccioná una fecha de entrega válida.");
    return;
  }

  const ok = await confirmModal({
    title: "¿Confirmar entrega de la moto?",
    message: `Se registrará la entrega el ${argentinaDate(fechaEntrega)}. Si existe un saldo pendiente, continuará registrado.`,
    cancelText: "Cancelar",
    confirmText: "Confirmar entrega",
  });

  if (!ok) return;

  await withSession(async () => {
    const wasDetail = state.activeOrderId === id;

    const saved = await api("save", {
      table: "Ordenes_Trabajo",
      record: {
        IDOrden: id,
        Estado: "Entregada",
        FechaEntrega: fechaEntrega,
      },
    });

    updateDbRecord("Ordenes_Trabajo", saved, "IDOrden");

    if (wasDetail) {
      orderDetail(id);
    } else {
      render();
    }

    toast("Entrega registrada correctamente.");
  });
}

// ================================================================
// PRESUPUESTOS INDEPENDIENTES
// Interfaz y documento de impresión completamente separados de las órdenes.
// ================================================================

function budgetOperationId(prefix = "budget") {
  return `${prefix}_${globalThis.crypto?.randomUUID?.() || `${Date.now()}_${Math.random().toString(36).slice(2)}`}`;
}

function parseBudgetDetail(value) {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(String(value || "[]"));
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function budgetMoney(value) {
  return new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency: "ARS",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(value) || 0);
}

function budgetLineCents(line) {
  const quantity = Number(line?.Cantidad);
  const unitCents = Math.round(Number(line?.PrecioUnitario) * 100);
  return Number.isFinite(quantity) && quantity > 0 && Number.isSafeInteger(unitCents) && unitCents >= 0
    ? Math.round(quantity * unitCents)
    : 0;
}

function budgetTotalCents(detail) {
  return detail.reduce((sum, line) => sum + budgetLineCents(line), 0);
}

function independentBudgetStatus(record) {
  if (String(record?.Estado) === "Anulado") return "Anulado";
  const match = String(record?.Fecha || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return "Vigente";
  const expires = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + 15));
  const now = new Date();
  const today = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  return today > expires ? "Vencido" : "Vigente";
}

function budgetSearchText(record) {
  return normalizeSearch([
    record.NumeroPresupuesto,
    record.Cliente,
    record.Moto,
    record.Dominio,
  ].join(" "));
}

function renderIndependentBudgets() {
  state.independentBudgetDraft = null;
  const records = [...(state.db.Presupuestos_Independientes || [])].sort((a, b) =>
    String(b.NumeroPresupuesto || "").localeCompare(String(a.NumeroPresupuesto || "")),
  );
  $("#content").innerHTML = `
    <div class="toolbar budget-toolbar">
      <div><h2>Presupuestos independientes</h2><p class="muted">Cotizaciones ocasionales, sin vínculo con órdenes, stock ni caja.</p></div>
      <button type="button" id="newIndependentBudget">+ Nuevo presupuesto</button>
    </div>
    <div class="budget-search-panel panel">
      <input id="independentBudgetSearch" type="search" value="${esc(state.independentBudgetQuery)}" placeholder="Buscar cliente, motocicleta, dominio o número…" autocomplete="off">
    </div>
    <div class="budget-table-wrap"><table class="budget-table">
      <thead><tr><th>Fecha</th><th>Número</th><th>Cliente</th><th>Motocicleta</th><th>Total</th><th>Estado</th><th>Acciones</th></tr></thead>
      <tbody id="independentBudgetRows"></tbody>
    </table></div>
    <div id="independentBudgetEmpty" class="empty" hidden>No se encontraron presupuestos.</div>`;
  const display = () => {
    const terms = state.independentBudgetQuery.trim().split(/\s+/).filter(Boolean).map(normalizeSearch);
    const filtered = records.filter((record) => terms.every((term) => budgetSearchText(record).includes(term)));
    $("#independentBudgetRows").innerHTML = filtered.map((record) => {
      const status = independentBudgetStatus(record);
      const annulled = status === "Anulado";
      return `<tr class="${annulled ? "is-annulled" : ""}">
        <td data-label="Fecha">${esc(argentinaDate(record.Fecha))}</td>
        <td data-label="Número"><strong>${esc(record.NumeroPresupuesto)}</strong></td>
        <td data-label="Cliente">${esc(record.Cliente)}</td>
        <td data-label="Motocicleta">${esc(record.Moto || "—")}${record.Dominio ? `<small>${esc(record.Dominio)}</small>` : ""}</td>
        <td data-label="Total" class="budget-amount">${budgetMoney(record.Total)}</td>
        <td data-label="Estado"><span class="budget-status" data-budget-status="${status.toLowerCase()}">${status}</span></td>
        <td data-label="Acciones"><div class="budget-row-actions">
          <button type="button" data-budget-view="${esc(record.IDPresupuesto)}">Ver</button>
          ${annulled ? "" : `<button type="button" class="ghost" data-budget-edit="${esc(record.IDPresupuesto)}">Editar</button>`}
          <button type="button" class="ghost" data-budget-duplicate="${esc(record.IDPresupuesto)}">Duplicar</button>
          <button type="button" class="ghost" data-budget-print="${esc(record.IDPresupuesto)}">Imprimir / PDF</button>
          <button type="button" class="budget-whatsapp-button" data-budget-whatsapp="${esc(record.IDPresupuesto)}">${whatsappIcon}<span>Enviar por WhatsApp</span></button>
          ${annulled ? "" : `<button type="button" class="danger-button" data-budget-cancel="${esc(record.IDPresupuesto)}">Anular</button>`}
        </div></td>
      </tr>`;
    }).join("");
    $("#independentBudgetEmpty").hidden = filtered.length > 0;
    wireIndependentBudgetActions();
  };
  $("#newIndependentBudget").onclick = () => openIndependentBudgetForm();
  $("#independentBudgetSearch").oninput = (event) => {
    state.independentBudgetQuery = event.target.value;
    display();
  };
  display();
}

function emptyIndependentBudget() {
  return {
    Fecha: localToday(), Cliente: "", Telefono: "", Localidad: "", Moto: "",
    Dominio: "", Motor: "", Cuadro: "", Color: "",
    Detalle: [{ Cantidad: 1, Descripcion: "", PrecioUnitario: 0 }],
  };
}

async function fetchIndependentBudget(id) {
  const latest = await api("getIndependentBudget", { IDPresupuesto: id });
  updateDbRecord("Presupuestos_Independientes", latest, "IDPresupuesto");
  return latest;
}

async function openIndependentBudgetForm(id = "") {
  await withSession(async () => {
    const source = id ? await fetchIndependentBudget(id) : emptyIndependentBudget();
    if (id && String(source.Estado) === "Anulado") return toast("Un presupuesto anulado no puede editarse.");
    state.independentBudgetDraft = {
      ...source,
      Detalle: parseBudgetDetail(source.Detalle).map((line) => ({ ...line })),
    };
    renderIndependentBudgetForm(Boolean(id));
  });
}

function captureIndependentBudgetForm() {
  const draft = state.independentBudgetDraft;
  if (!draft) return;
  document.querySelectorAll("[data-budget-field]").forEach((input) => {
    draft[input.dataset.budgetField] = input.value;
  });
  document.querySelectorAll("[data-budget-line]").forEach((input) => {
    const index = Number(input.dataset.budgetLine);
    const field = input.dataset.budgetLineField;
    if (!draft.Detalle[index]) return;
    draft.Detalle[index][field] = field === "Descripcion" ? input.value : Number(input.value);
  });
}

function renderIndependentBudgetForm(editing = false) {
  const draft = state.independentBudgetDraft;
  if (!draft) return renderIndependentBudgets();
  const total = budgetTotalCents(draft.Detalle) / 100;
  $("#content").innerHTML = `
    <div class="toolbar"><div><p class="eyebrow">Presupuesto independiente</p><h2>${editing ? `Editar Nº ${esc(draft.NumeroPresupuesto)}` : "Nuevo presupuesto"}</h2></div><button class="ghost" type="button" id="budgetFormBack">Volver</button></div>
    <form id="independentBudgetForm" class="budget-form" novalidate>
      <section class="panel budget-general-grid">
        <label>Número<input value="${editing ? esc(draft.NumeroPresupuesto) : "Se asigna al guardar"}" disabled></label>
        <label>Fecha de emisión<input data-budget-field="Fecha" type="date" value="${esc(draft.Fecha)}" required></label>
      </section>
      <section class="panel"><h3>Datos del cliente</h3><div class="budget-fields three">
        <label>Nombre y apellido o razón social<input data-budget-field="Cliente" value="${esc(draft.Cliente)}" maxlength="200" required></label>
        <label>Teléfono<input data-budget-field="Telefono" value="${esc(draft.Telefono)}" maxlength="80" inputmode="tel"></label>
        <label>Localidad<input data-budget-field="Localidad" value="${esc(draft.Localidad)}" maxlength="120"></label>
      </div></section>
      <section class="panel"><h3>Datos de la motocicleta</h3><div class="budget-fields">
        <label>Motocicleta<input data-budget-field="Moto" value="${esc(draft.Moto)}" maxlength="200" placeholder="Marca y modelo"></label>
        <label>Dominio<input data-budget-field="Dominio" value="${esc(draft.Dominio)}" maxlength="40"></label>
        <label>Número de motor<input data-budget-field="Motor" value="${esc(draft.Motor)}" maxlength="100"></label>
        <label>Número de cuadro<input data-budget-field="Cuadro" value="${esc(draft.Cuadro)}" maxlength="100"></label>
        <label>Color<input data-budget-field="Color" value="${esc(draft.Color)}" maxlength="80"></label>
      </div></section>
      <section class="panel budget-detail-panel"><div class="toolbar"><div><h3>Detalle</h3><p class="muted">Descripción libre para repuestos, materiales y mano de obra.</p></div><button class="ghost" type="button" id="addBudgetLine">+ Agregar concepto</button></div>
        <div class="budget-lines"><div class="budget-line budget-line-head"><span>Cantidad</span><span>Descripción</span><span>Precio unitario</span><span>Importe</span><span></span></div>
        ${draft.Detalle.map((line, index) => `<div class="budget-line">
          <label><span>Cantidad</span><input data-budget-line="${index}" data-budget-line-field="Cantidad" type="number" min="0.0001" step="any" value="${esc(line.Cantidad)}" required></label>
          <label><span>Descripción</span><input data-budget-line="${index}" data-budget-line-field="Descripcion" value="${esc(line.Descripcion)}" maxlength="500" required></label>
          <label><span>Precio unitario</span><input data-budget-line="${index}" data-budget-line-field="PrecioUnitario" type="number" min="0" step="0.01" value="${esc(line.PrecioUnitario)}" required></label>
          <output>${budgetMoney(budgetLineCents(line) / 100)}</output>
          <button class="danger-button budget-remove-line" type="button" data-budget-remove-line="${index}" aria-label="Eliminar concepto">×</button>
        </div>`).join("")}</div>
        <div class="budget-live-total"><span>TOTAL</span><strong>${budgetMoney(total)}</strong></div>
      </section>
      <div class="form-save-actions budget-save-actions"><button class="ghost" type="button" id="budgetFormCancel">Cancelar</button><button type="submit" id="budgetSave">${editing ? "Guardar cambios" : "Guardar presupuesto"}</button></div>
    </form>`;
  const rerender = () => { captureIndependentBudgetForm(); renderIndependentBudgetForm(editing); };
  $("#budgetFormBack").onclick = renderIndependentBudgets;
  $("#budgetFormCancel").onclick = renderIndependentBudgets;
  $("#addBudgetLine").onclick = () => {
    captureIndependentBudgetForm();
    draft.Detalle.push({ Cantidad: 1, Descripcion: "", PrecioUnitario: 0 });
    renderIndependentBudgetForm(editing);
  };
  document.querySelectorAll("[data-budget-remove-line]").forEach((button) => {
    button.onclick = () => {
      captureIndependentBudgetForm();
      draft.Detalle.splice(Number(button.dataset.budgetRemoveLine), 1);
      if (!draft.Detalle.length) draft.Detalle.push({ Cantidad: 1, Descripcion: "", PrecioUnitario: 0 });
      renderIndependentBudgetForm(editing);
    };
  });
  document.querySelectorAll("[data-budget-line]").forEach((input) => {
    input.oninput = () => {
      captureIndependentBudgetForm();
      const line = input.closest(".budget-line");
      line.querySelector("output").textContent = budgetMoney(budgetLineCents(draft.Detalle[Number(input.dataset.budgetLine)]) / 100);
      $(".budget-live-total strong").textContent = budgetMoney(budgetTotalCents(draft.Detalle) / 100);
    };
  });
  $("#independentBudgetForm").onsubmit = (event) => saveIndependentBudget(event, editing);
}

function validateIndependentBudgetDraft(draft) {
  if (!String(draft.Cliente || "").trim()) throw Error("Ingresá el nombre del cliente.");
  if (!draft.Detalle.length) throw Error("Agregá al menos un concepto.");
  draft.Detalle.forEach((line, index) => {
    if (!String(line.Descripcion || "").trim()) throw Error(`Completá la descripción del concepto ${index + 1}.`);
    if (!Number.isFinite(Number(line.Cantidad)) || Number(line.Cantidad) <= 0) throw Error(`La cantidad del concepto ${index + 1} debe ser positiva.`);
    if (!Number.isFinite(Number(line.PrecioUnitario)) || Number(line.PrecioUnitario) < 0) throw Error(`El precio del concepto ${index + 1} no puede ser negativo.`);
  });
}

async function saveIndependentBudget(event, editing) {
  event.preventDefault();
  if (state.independentBudgetSaving) return;
  captureIndependentBudgetForm();
  const draft = state.independentBudgetDraft;
  try { validateIndependentBudgetDraft(draft); }
  catch (error) { return toast(error.message); }
  state.independentBudgetSaving = true;
  const button = $("#budgetSave");
  if (button) { button.disabled = true; button.textContent = "Guardando…"; }
  await withSession(async () => {
    try {
      const capabilities = await api("independentBudgetCapabilities");
      if (!capabilities?.sheetReady || !capabilities?.canWrite)
        throw Error("El servidor no confirmó que la hoja de presupuestos esté preparada para escritura.");
      const action = editing ? "updateIndependentBudget" : "createIndependentBudget";
      draft._saveOperationId ||= budgetOperationId(editing ? "update_budget" : "create_budget");
      const result = await api(action, {
        IDPresupuesto: editing ? draft.IDPresupuesto : undefined,
        operationId: draft._saveOperationId,
        record: { ...draft, Detalle: draft.Detalle.map((line) => ({ ...line })) },
      });
      updateDbRecord("Presupuestos_Independientes", result, "IDPresupuesto");
      state.independentBudgetDraft = null;
      toast(editing ? "Presupuesto actualizado." : `Presupuesto Nº ${result.NumeroPresupuesto} creado.`);
      renderIndependentBudgetDetail(result);
    } catch (error) {
      if (error instanceof SessionExpiredError) throw error;
      await errorModal(
        "No se pudo guardar el presupuesto",
        `${error.message}\n\nLos datos ingresados siguen conservados en este formulario. Corregí el problema del servidor y volvé a presionar Guardar; no es necesario volver a cargarlos.`,
      );
    } finally {
      state.independentBudgetSaving = false;
      if (button?.isConnected) { button.disabled = false; button.textContent = editing ? "Guardar cambios" : "Guardar presupuesto"; }
    }
  });
}

async function openIndependentBudgetDetail(id) {
  await withSession(async () => renderIndependentBudgetDetail(await fetchIndependentBudget(id)));
}

function renderIndependentBudgetDetail(record) {
  const detail = parseBudgetDetail(record.Detalle);
  const status = independentBudgetStatus(record);
  const annulled = status === "Anulado";
  $("#content").innerHTML = `
    <div class="toolbar"><div><p class="eyebrow">Presupuesto independiente</p><h2>Nº ${esc(record.NumeroPresupuesto)}</h2></div><button class="ghost" id="budgetDetailBack" type="button">Volver al listado</button></div>
    <section class="panel budget-detail-card ${annulled ? "is-annulled" : ""}">
      <div class="budget-detail-heading"><div><span class="budget-status" data-budget-status="${status.toLowerCase()}">${status}</span><h3>${esc(record.Cliente)}</h3><p>${esc(record.Moto || "Motocicleta no informada")}${record.Dominio ? ` · ${esc(record.Dominio)}` : ""}</p></div><strong>${budgetMoney(record.Total)}</strong></div>
      <dl class="budget-data-grid">
        <div><dt>Fecha</dt><dd>${esc(argentinaDate(record.Fecha))}</dd></div><div><dt>Teléfono</dt><dd>${esc(record.Telefono || "—")}</dd></div><div><dt>Localidad</dt><dd>${esc(record.Localidad || "—")}</dd></div><div><dt>Motor</dt><dd>${esc(record.Motor || "—")}</dd></div><div><dt>Cuadro</dt><dd>${esc(record.Cuadro || "—")}</dd></div><div><dt>Color</dt><dd>${esc(record.Color || "—")}</dd></div>
      </dl>
      <div class="budget-detail-table-wrap"><table><thead><tr><th>Cant.</th><th>Descripción</th><th>Precio unitario</th><th>Importe</th></tr></thead><tbody>${detail.map((line) => `<tr><td>${esc(line.Cantidad)}</td><td>${esc(line.Descripcion)}</td><td>${budgetMoney(line.PrecioUnitario)}</td><td>${budgetMoney(line.Importe ?? budgetLineCents(line) / 100)}</td></tr>`).join("")}</tbody></table></div>
      <div class="budget-detail-actions">
        ${annulled ? "" : `<button type="button" data-budget-edit="${esc(record.IDPresupuesto)}">Editar</button>`}
        <button type="button" class="ghost" data-budget-duplicate="${esc(record.IDPresupuesto)}">Duplicar</button>
        <button type="button" class="ghost" data-budget-print="${esc(record.IDPresupuesto)}">Imprimir / Guardar PDF</button>
        <button type="button" class="budget-whatsapp-button" data-budget-whatsapp="${esc(record.IDPresupuesto)}">${whatsappIcon}<span>Enviar por WhatsApp</span></button>
        ${annulled ? "" : `<button type="button" class="danger-button" data-budget-cancel="${esc(record.IDPresupuesto)}">Anular</button>`}
      </div>
    </section>`;
  $("#budgetDetailBack").onclick = renderIndependentBudgets;
  wireIndependentBudgetActions();
}

async function duplicateIndependentBudget(id) {
  await withSession(async () => {
    const result = await api("duplicateIndependentBudget", { IDPresupuesto: id, operationId: budgetOperationId("duplicate_budget") });
    updateDbRecord("Presupuestos_Independientes", result, "IDPresupuesto");
    toast(`Duplicado creado como Nº ${result.NumeroPresupuesto}.`);
    renderIndependentBudgetDetail(result);
  });
}

async function cancelIndependentBudget(id) {
  const accepted = await confirmModal({
    title: "¿Anular este presupuesto?",
    message: "Se conservará en el historial y no podrá volver a editarse.",
    cancelText: "Conservar", confirmText: "Sí, anular", danger: true,
  });
  if (!accepted) return;
  await withSession(async () => {
    const result = await api("cancelIndependentBudget", { IDPresupuesto: id, operationId: budgetOperationId("cancel_budget") });
    updateDbRecord("Presupuestos_Independientes", result, "IDPresupuesto");
    toast("Presupuesto anulado.");
    renderIndependentBudgetDetail(result);
  });
}

function formatIndependentBudgetNumber(value) {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits ? digits.padStart(6, "0").slice(-6) : "000000";
}

function buildIndependentBudgetPrint(record) {
  document.querySelectorAll(".budget-print-document").forEach((node) => node.remove());
  const detail = parseBudgetDetail(record.Detalle);
  const printNumber = formatIndependentBudgetNumber(record.NumeroPresupuesto);
  const signed = Boolean(state.token) && ["ADMIN", "EMPLEADO"].includes(state.role) && String(record.Estado) !== "Anulado";
  const rows = detail.map((line) => `<tr><td>${esc(line.Cantidad)}</td><td>${esc(line.Descripcion)}</td><td>${budgetMoney(line.Importe ?? budgetLineCents(line) / 100)}</td></tr>`).join("");

  const node = document.createElement("article");
  node.className = "budget-print-document";
  node.innerHTML = `
    <div class="budget-print-frame">
      <header class="budget-print-header"><div class="budget-print-brand"><img src="logo-motomania.png" alt="MotoManía"><p>Av. Aristóbulo del Valle 5290, Santa Fe<br>Tel. 342 520 8023<br><b>CUIT: 20-30930795-0</b></p></div><div class="budget-print-title"><b class="budget-x">X</b><div><h1>PRESUPUESTO</h1><p>Documento no válido como factura</p><dl><div><dt>Nº</dt><dd>${esc(printNumber)}</dd></div><div><dt>Fecha</dt><dd>${esc(argentinaDate(record.Fecha))}</dd></div></dl></div></div></header>
      ${String(record.Estado) === "Anulado" ? '<div class="budget-print-annulled">ANULADO</div>' : ""}
      <section class="budget-print-data"><div class="budget-print-data-row budget-print-client-row"><div><b>Señor/es</b><span>${esc(record.Cliente)}</span></div><div class="budget-print-phone"><b>Teléfono</b><span>${esc(record.Telefono || "—")}</span></div><div><b>Domicilio</b><span>${esc(record.Localidad || "—")}</span></div></div><div class="budget-print-data-row budget-print-bike-row"><div><b>Moto</b><span>${esc(record.Moto || "—")}</span></div><div><b>Dominio</b><span>${esc(record.Dominio || "—")}</span></div><div><b>Motor</b><span>${esc(record.Motor || "—")}</span></div><div><b>Cuadro</b><span>${esc(record.Cuadro || "—")}</span></div><div><b>Color</b><span>${esc(record.Color || "—")}</span></div></div></section>
      <div class="budget-print-table-area"><img class="budget-watermark" src="Motocicleta%20deportiva%20monocromática%20aislada.png" alt=""><table class="budget-print-table"><thead><tr><th>Cant.</th><th>DESCRIPCIÓN</th><th>IMPORTE</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="budget-print-total"><span>TOTAL</span><strong>${budgetMoney(record.Total)}</strong></div>
      <footer class="budget-print-footer"><div><b>LOS PRECIOS SON EXPRESADOS EN PESOS, LOS MISMOS PUEDEN SUFRIR VARIACIÓN SIN PREVIO AVISO.</b><strong>PRESUPUESTO VÁLIDO POR 15 DÍAS.</strong></div>${signed ? '<div class="budget-print-signature"><img class="budget-workshop-seal" src="Sello%20MotoMania.png" alt="Firma y sello del taller"><small>Firma y sello del taller</small></div>' : '<div class="budget-print-signature"><small>Sin firma del taller</small></div>'}</footer>
    </div>`;
  document.body.append(node);
  return node;
}

// Measure the same A4 layout used by print, with all fonts and images loaded.
async function prepareIndependentBudgetPrint(node) {
  const loadImages = () => Promise.all([...node.querySelectorAll("img")].map(async (image) => {
    if (!image.complete) await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("La imagen del presupuesto tardó demasiado en cargar.")), 15000);
      image.addEventListener("load", () => { clearTimeout(timer); resolve(); }, { once: true });
      image.addEventListener("error", () => { clearTimeout(timer); reject(Error("No se pudo cargar una imagen del presupuesto.")); }, { once: true });
    });
    if (!image.naturalWidth) throw Error("No se pudo cargar una imagen del presupuesto: " + image.getAttribute("src"));
    await image.decode();
  }));
  node.classList.add("budget-print-measuring");
  try {
    await document.fonts.ready;
    await loadImages();
    const first = node.querySelector(".budget-print-frame");
    const rows = [...first.querySelectorAll("tbody tr")];
    rows.forEach((row) => row.remove());
    const closing = document.createElement("div");
    closing.className = "budget-print-closing";
    closing.append(first.querySelector(".budget-print-total"), first.querySelector(".budget-print-footer"));
    const template = first.cloneNode(true);
    const pages = [first];
    const addPage = () => {
      const page = template.cloneNode(true);
      node.append(page);
      pages.push(page);
      return page;
    };
    // A small tolerance avoids fractional-pixel rounding at the paper edge.
    const fits = (page) => {
      const style = getComputedStyle(page);
      const contentBottom = (page.querySelector(".budget-print-closing") || page.querySelector(".budget-print-table-area")).getBoundingClientRect().bottom;
      const pageBottom = page.getBoundingClientRect().top + parseFloat(style.maxHeight) - parseFloat(style.paddingBottom);
      return contentBottom <= pageBottom - 1;
    };
    let page = first;
    for (const row of rows) {
      page.querySelector("tbody").append(row);
      if (!fits(page)) {
        row.remove();
        if (!page.querySelector("tbody tr")) throw Error("Un concepto es demasiado extenso para una hoja A4. Acortá su descripción para imprimir sin cortes.");
        page = addPage();
        page.querySelector("tbody").append(row);
        if (!fits(page)) throw Error("Un concepto es demasiado extenso para una hoja A4. Acortá su descripción para imprimir sin cortes.");
      }
    }
    page.append(closing);
    if (!fits(page)) {
      closing.remove();
      const previous = page;
      page = addPage();
      page.append(closing);
      // Move whole trailing rows so the final sheet always contains concepts.
      while (previous.querySelector("tbody").lastElementChild) {
        const row = previous.querySelector("tbody").lastElementChild;
        page.querySelector("tbody").prepend(row);
        if (!fits(page)) {
          previous.querySelector("tbody").append(row);
          break;
        }
      }
      if (!page.querySelector("tbody tr")) throw Error("El último concepto no deja espacio para el total y la firma. Acortá su descripción.");
      if (!previous.querySelector("tbody tr")) { previous.remove(); pages.splice(pages.indexOf(previous), 1); }
    }
    pages.forEach((sheet, index) => {
      const number = document.createElement("div");
      number.className = "budget-print-page-number";
      number.textContent = `Página ${index + 1} de ${pages.length}`;
      sheet.append(number);
    });
    await loadImages();
  } catch (error) {
    node.remove();
    throw error;
  } finally {
    node.classList.remove("budget-print-measuring");
  }
}

async function printIndependentBudget(id) {
  await withSession(async () => {
    const record = await fetchIndependentBudget(id);
    if (!state.token || !["ADMIN", "EMPLEADO"].includes(state.role)) throw Error("Iniciá sesión con un usuario autorizado para imprimir presupuestos.");
    const node = buildIndependentBudgetPrint(record);
    await prepareIndependentBudgetPrint(node);
    const oldTitle = document.title;
    const oldScrollY = window.scrollY;
    document.title = `Presupuesto_MotoMania_${formatIndependentBudgetNumber(record.NumeroPresupuesto)}`;
    document.body.classList.add("printing-budget");
    window.scrollTo(0, 0);
    window.addEventListener("afterprint", () => {
      document.body.classList.remove("printing-budget");
      document.title = oldTitle;
      node.remove();
      window.scrollTo(0, oldScrollY);
    }, { once: true });
    window.print();
  });
}

function normalizeIndependentBudgetWhatsApp(value) {
  let digits = String(value || "").replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("54")) digits = digits.slice(2);
  if (digits.startsWith("9") && digits.length === 11) digits = digits.slice(1);
  digits = digits.replace(/^0+/, "");
  const withLocalMobilePrefix = digits.match(/^(\d{2,4})15(\d{6,8})$/);
  if (withLocalMobilePrefix && digits.length === 12)
    digits = withLocalMobilePrefix[1] + withLocalMobilePrefix[2];
  return digits.length === 10 ? `549${digits}` : "";
}

function independentBudgetWhatsAppMessage(record) {
  const detail = parseBudgetDetail(record.Detalle);
  const safe = (value, fallback = "") =>
    String(value ?? fallback)
      .replace(/\\/g, "\\\\")
      .replace(/([*_~`])/g, "\\$1")
      .replace(/[\r\n]+/g, " ")
      .trim();
  const quantity = (value) => Number(value).toLocaleString("es-AR", { maximumFractionDigits: 3 });
  const concepts = detail.map((line) => {
    const subtotal = line.Importe ?? budgetLineCents(line) / 100;
    return `• ${quantity(line.Cantidad)} × ${safe(line.Descripcion, "Concepto")} — ${budgetMoney(subtotal)}`;
  });
  return [
    "🏍️ *MOTOMANÍA*",
    `*PRESUPUESTO Nº ${safe(record.NumeroPresupuesto)}*`,
    "",
    `*Cliente:* ${safe(record.Cliente)}`,
    `*Motocicleta:* ${safe(record.Moto, "No informada")}`,
    `*Dominio:* ${safe(record.Dominio, "No informado")}`,
    `*Fecha de emisión:* ${safe(argentinaDate(record.Fecha))}`,
    "",
    "*DETALLE*",
    ...concepts,
    "",
    `*TOTAL: ${budgetMoney(record.Total)}*`,
    "",
    "Presupuesto válido por 15 días. Los precios están expresados en pesos y pueden sufrir variación sin previo aviso.",
    "",
    "_Gracias por confiar en MOTOMANÍA._",
  ].join("\n");
}

function openIndependentBudgetShareDialog(record, message, whatsappUrl) {
  const supportsFileShare =
    typeof navigator.share === "function" &&
    typeof navigator.canShare === "function" &&
    typeof File === "function";
  const overlay = document.createElement("div");
  overlay.className = "app-modal-overlay budget-share-overlay";
  overlay.innerHTML = `<section class="app-modal budget-share-modal" role="dialog" aria-modal="true" aria-labelledby="budget-share-title">
    <h2 id="budget-share-title">Enviar presupuesto por WhatsApp</h2>
    <p>El mensaje ya está preparado para ${esc(record.Cliente)}. WhatsApp se abrirá con el texto cargado, pero el envío siempre queda a tu cargo.</p>
    <div class="budget-share-steps">
      <div><b>1</b><span>Guardá el documento profesional como PDF.</span></div>
      <div><b>2</b><span>${supportsFileShare ? "Elegí ese PDF para compartirlo desde las funciones nativas del dispositivo." : "Abrí WhatsApp y adjuntá manualmente el PDF guardado."}</span></div>
    </div>
    <p class="budget-share-status" aria-live="polite"></p>
    <input class="budget-share-file" type="file" accept="application/pdf,.pdf" hidden>
    <div class="budget-share-actions">
      <button type="button" class="ghost" data-budget-save-pdf>Guardar PDF</button>
      ${supportsFileShare ? `<button type="button" class="budget-native-share" data-budget-share-file>Elegir PDF y compartir</button>` : ""}
      <button type="button" class="budget-whatsapp-button" data-budget-open-whatsapp>${whatsappIcon}<span>Abrir WhatsApp</span></button>
      <button type="button" class="ghost" data-budget-share-close>Cerrar</button>
    </div>
  </section>`;
  const status = overlay.querySelector(".budget-share-status");
  const fileInput = overlay.querySelector(".budget-share-file");
  const close = () => {
    document.removeEventListener("keydown", onKeydown);
    overlay.remove();
    document.body.classList.remove("modal-open");
  };
  const onKeydown = (event) => {
    if (event.key === "Escape") close();
  };
  overlay.querySelector("[data-budget-share-close]").onclick = close;
  overlay.querySelector("[data-budget-save-pdf]").onclick = async () => {
    status.textContent = "En el diálogo de impresión elegí Guardar como PDF. Luego regresá a esta ventana.";
    await printIndependentBudget(record.IDPresupuesto);
  };
  overlay.querySelector("[data-budget-open-whatsapp]").onclick = () => {
    window.open(whatsappUrl, "_blank", "noopener");
    close();
  };
  if (supportsFileShare) {
    overlay.querySelector("[data-budget-share-file]").onclick = () => fileInput.click();
    fileInput.onchange = async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      if (file.type !== "application/pdf" && !/\.pdf$/i.test(file.name)) {
        status.textContent = "Seleccioná el PDF generado desde Imprimir / Guardar PDF.";
        return;
      }
      const shareData = {
        files: [file],
        title: `Presupuesto MotoManía ${record.NumeroPresupuesto}`,
        text: message,
      };
      if (!navigator.canShare({ files: [file] })) {
        status.textContent = "Este navegador no permite compartir archivos PDF. Usá Abrir WhatsApp y adjuntalo manualmente.";
        return;
      }
      try {
        await navigator.share(shareData);
        status.textContent = "El dispositivo abrió sus opciones para compartir. Confirmá el destinatario y el envío allí.";
      } catch (error) {
        if (error?.name !== "AbortError")
          status.textContent = "No se pudo abrir el menú para compartir. Podés abrir WhatsApp y adjuntar el PDF manualmente.";
      }
    };
  }
  overlay.addEventListener("mousedown", (event) => {
    if (event.target === overlay) close();
  });
  document.body.classList.add("modal-open");
  document.body.append(overlay);
  document.addEventListener("keydown", onKeydown);
  overlay.querySelector("[data-budget-save-pdf]").focus();
}

async function shareIndependentBudgetWhatsApp(id) {
  await withSession(async () => {
    const record = await fetchIndependentBudget(id);
    const phone = normalizeIndependentBudgetWhatsApp(record.Telefono);
    if (!phone) {
      await errorModal(
        "Teléfono no válido para WhatsApp",
        "Ingresá un número argentino con código de área, por ejemplo 342 520 8023, y guardá nuevamente el presupuesto.",
      );
      return;
    }
    const message = independentBudgetWhatsAppMessage(record);
    const url = `https://wa.me/${phone}?text=${encodeURIComponent(message)}`;
    openIndependentBudgetShareDialog(record, message, url);
  });
}

function wireIndependentBudgetActions() {
  document.querySelectorAll("[data-budget-view]").forEach((button) => button.onclick = () => openIndependentBudgetDetail(button.dataset.budgetView));
  document.querySelectorAll("[data-budget-edit]").forEach((button) => button.onclick = () => openIndependentBudgetForm(button.dataset.budgetEdit));
  document.querySelectorAll("[data-budget-duplicate]").forEach((button) => button.onclick = () => duplicateIndependentBudget(button.dataset.budgetDuplicate));
  document.querySelectorAll("[data-budget-print]").forEach((button) => button.onclick = () => printIndependentBudget(button.dataset.budgetPrint));
  document.querySelectorAll("[data-budget-whatsapp]").forEach((button) => button.onclick = () => shareIndependentBudgetWhatsApp(button.dataset.budgetWhatsapp));
  document.querySelectorAll("[data-budget-cancel]").forEach((button) => button.onclick = () => cancelIndependentBudget(button.dataset.budgetCancel));
}

function wire() {
  // WhatsApp desde el listado de trabajos
  document.querySelectorAll("[data-order-whatsapp]").forEach((button) => {
    button.onclick = () => {
      openOrderWhatsApp(button.dataset.orderWhatsapp);
    };
  });

  document.querySelectorAll("[data-quick-new]").forEach((button) => {
    button.onclick = () => openQuickIntake();
  });
  document.querySelectorAll("[data-quick-client]").forEach((button) => {
    button.onclick = () =>
      openQuickIntake({ clientId: button.dataset.quickClient });
  });
  document.querySelectorAll("[data-quick-moto]").forEach((button) => {
    button.onclick = () =>
      openQuickIntake({ motoId: button.dataset.quickMoto });
  });

  document.querySelectorAll("[data-confirm-delivery]").forEach((button) => {
    button.onclick = () => {
      const id = button.dataset.confirmDelivery;
      const fecha = document.querySelector("#deliveryDate")?.value;

      deliverOrder(id, fecha);
    };
  });

  document.querySelectorAll("[data-deliver]").forEach((button) => {
    button.onclick = () => {
      const id = button.dataset.deliver;

      const order = (state.db.Ordenes_Trabajo || []).find(
        (row) => row.IDOrden === id,
      );

      if (!order || ["Entregada", "Cancelada"].includes(order.Estado)) {
        return;
      }

      orderDetail(id);

      const pagos = document.querySelector("[data-pay]");
      if (pagos) {
        pagos.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    };
  });

  document.querySelectorAll("[data-indicator]").forEach((button) => {
    button.onclick = () => {
      const value = button.dataset.indicator;
      state.orderFilter = value === "clients" ? "" : value;
      state.view = value === "clients" ? "Clientes" : "Ordenes_Trabajo";
      render();
    };
  });
  document.querySelectorAll("[data-moto-active]").forEach((button) => {
    button.onclick = () =>
      setMotoActive(
        button.dataset.motoActive,
        button.dataset.active === "true",
      );
  });
  document
    .querySelectorAll("[data-intake]")
    .forEach(
      (button) =>
        (button.onclick = () =>
          button.dataset.intake === "draft" ? resumeIntake() : startIntake()),
    );
  document.querySelectorAll("[data-intake-discard]").forEach(
    (button) =>
      (button.onclick = async () => {
        const accepted = await confirmModal({
          title: "¿Descartar borrador?",
          message:
            "Se eliminarán los datos guardados localmente de este ingreso.",
          cancelText: "Conservar",
          confirmText: "Descartar",
          danger: true,
        });
        if (!accepted) return;
        discardIntake();
        state.view = "dashboard";
        render();
      }),
  );
  document
    .querySelectorAll("[data-add]")
    .forEach((b) => (b.onclick = () => form(b.dataset.add)));
  document.querySelectorAll("[data-edit]").forEach(
    (b) =>
      (b.onclick = () => {
        const [table, id] = b.dataset.edit.split(":");
        form(table, id);
      }),
  );
  document.querySelectorAll("[data-cancel-payment]").forEach(
    (button) =>
      (button.onclick = () => cancelPaymentModal(button.dataset.cancelPayment)),
  );
  document.querySelectorAll("[data-order-edit]").forEach((button) => {
    button.onclick = () => {
      const [table, id] = button.dataset.orderEdit.split(":");
      openOrderEditForm(table, id, state.activeOrderId);
    };
  });
  document
    .querySelectorAll("[data-open]")
    .forEach((b) => (b.onclick = () => orderDetail(b.dataset.open)));
  document
    .querySelectorAll("[data-open-client]")
    .forEach(
      (button) =>
        (button.onclick = () => customerDetail(button.dataset.openClient)),
    );
  document.querySelectorAll("[data-add-client-moto]").forEach(
    (button) =>
      (button.onclick = () => {
        state.view = "Motos";
        form("Motos", "", { IDCliente: button.dataset.addClientMoto });
      }),
  );
  document
    .querySelectorAll("[data-open-moto]")
    .forEach((b) => (b.onclick = () => motoDetail(b.dataset.openMoto)));
  document
    .querySelectorAll("[data-order-stage]")
    .forEach(
      (b) =>
        (b.onclick = () =>
          changeOrderStage(b.dataset.orderStage, b.dataset.nextStage)),
    );
  document
    .querySelectorAll("[data-order-budget]")
    .forEach((b) => (b.onclick = () => budgetWhatsApp(b.dataset.orderBudget)));
  document.querySelectorAll("[data-concept]").forEach(
    (b) =>
      (b.onclick = () =>
        form("Detalle_Trabajo", "", {
          IDOrden: b.dataset.concept,
          Tipo: "Servicio",
          Cantidad: 1,
        })),
  );
  document.querySelectorAll("[data-pay]").forEach(
    (b) =>
      (b.onclick = () => {
        const orderId = b.dataset.pay;
        state.paymentOrderContextId = orderId;
        form("Pagos", "", {
          IDOrden: orderId,
          Fecha: localToday(),
          Medio: "Efectivo",
          Importe: Math.max(0, totals(orderId).due),
        });
      }),
  );
}

// Restaura solamente una credencial opaca; el servidor determina el perfil real.
async function restoreSession() {
  try {
    const saved = JSON.parse(localStorage.getItem("motomania_session") || "null");
    if (!saved?.token) return showLogin();
    state.token = String(saved.token);
    showLoading("Restaurando sesión…");
    $("#app").hidden = false;
    $("#login").hidden = true;
    await load();
  } catch (_) {
    showLogin("La sesión guardada ya no es válida. Ingresá nuevamente.");
  }
}
void restoreSession();
