/* Interfaz de WiZ Tray: la ventana toma el color y el brillo reales del foco. */

const bridge = window.__TAURI__
  ? {
      invoke: (command, args) => window.__TAURI__.core.invoke(command, args),
      listen: (event, handler) =>
        window.__TAURI__.event.listen(event, (payload) => handler(payload.payload)),
    }
  : null;

const $ = (id) => document.getElementById(id);

/* Windows 11 (platformVersion >= 13) pinta Mica detrás de la ventana transparente;
   en Windows 10 se mantiene el fondo sólido para que no se vea el escritorio. */
navigator.userAgentData
  ?.getHighEntropyValues(["platformVersion"])
  .then(({ platformVersion }) => {
    if (bridge && parseInt(platformVersion, 10) >= 13) document.documentElement.classList.add("mica");
  })
  .catch(() => {});

const AMBER = [245, 181, 68];
const COLOR_NAMES = [
  "Azul océano",
  "Rosa",
  "Naranja",
  "Violeta",
  "Ámbar",
  "Verde",
  "Lavanda",
  "Rojo",
];

let state = null;
let timerSeconds = null;
let view = null;

/* ---------- color ---------- */

function kelvinToRgb(kelvin) {
  const k = Math.max(1000, Math.min(12000, kelvin || 4000)) / 100;
  let r;
  let g;
  let b;
  if (k <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(k) - 161.1195681661;
  } else {
    r = 329.698727446 * Math.pow(k - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(k - 60, -0.0755148492);
  }
  if (k >= 66) b = 255;
  else if (k <= 19) b = 0;
  else b = 138.5177312231 * Math.log(k - 10) - 305.0447927307;
  return [r, g, b].map((value) => Math.max(0, Math.min(255, Math.round(value))));
}

function sceneById(sceneId) {
  // En modo navegador las escenas no favoritas solo existen en el catálogo de prueba.
  return [...(state?.scenes ?? []), ...(state?.favorites ?? []), ...(bridge ? [] : CATALOG)].find(
    (candidate) => candidate.id === sceneId,
  );
}

function liveColor() {
  const pilot = state?.pilot;
  if (!pilot) return AMBER;
  // Igual que state::preview_rgb: con sceneId distinto de 0 manda la escena, aunque el foco informe un color.
  const scene = sceneById(pilot.scene_id)?.color;
  if (scene) return scene;
  if (pilot.color) return pilot.color;
  return kelvinToRgb(pilot.temp ?? state?.temperature ?? 4000);
}

function luminance([r, g, b]) {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function toHex([r, g, b]) {
  return `#${[r, g, b].map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

function hexToRgb(hex) {
  const value = hex.replace("#", "");
  return [0, 2, 4].map((offset) => parseInt(value.slice(offset, offset + 2), 16));
}

/* Escena que pinta la luz ahora: solo cuando el foco está en una escena (no en color ni en blanco). */
function liveScene() {
  const pilot = state?.pilot;
  if (!pilot?.state || !pilot.scene_id) return null;
  return sceneById(pilot.scene_id) ?? { id: pilot.scene_id };
}

/* Pinta la luz: color real y potencia (0 apagado, 0.15–1 según el brillo).
   `scene` elige la paleta y el bucle de la escena; null pinta solo ese color. */
function paint(rgb, power, scene = liveScene()) {
  const root = document.documentElement.style;
  root.setProperty("--bulb", `rgb(${rgb.join(" ")})`);
  root.setProperty("--power", power.toFixed(2));
  const target = scene ? { id: scene.id, rgb: scene.color ?? rgb, animated: scene.animated } : { rgb };
  // El texto se elige sobre el cuerpo de la paleta a la potencia que se ve.
  const shown = window.Light.set(target, power);
  const darkInk = shown > 0.36;
  root.setProperty("--on-light", darkInk ? "#141210" : "#ffffff");
  root.setProperty("--on-light-2", darkInk ? "rgba(20, 18, 16, 0.72)" : "rgba(255, 255, 255, 0.78)");
  // Opción 1: cristal ahumado adaptativo en el dock para garantizar contraste en escenas claras.
  const dockAlpha = (0.36 + Math.min(1, shown) * 0.38).toFixed(2);
  root.setProperty("--dock-bg", `rgb(14 12 18 / ${dockAlpha})`);
  const accent = power ? rgb.map((value) => Math.round(value + (255 - value) * 0.28)) : AMBER;
  root.setProperty("--accent", `rgb(${accent.join(" ")})`);
  root.setProperty("--accent-ink", luminance(accent) > 0.55 ? "#17130a" : "#ffffff");
}

function isOn() {
  return Boolean(state?.pilot?.state);
}

function powerOf(brightness) {
  return isOn() ? Math.max(0.15, brightness / 100) : 0;
}

function applyColors() {
  paint(liveColor(), powerOf(state?.brightness ?? 100));
}

/* ---------- render ---------- */

function render(snapshot) {
  state = snapshot;
  timerSeconds = snapshot.timer_left;
  applyColors();
  syncView();

  const pilot = snapshot.pilot;
  const currentScene = pilot?.scene_id ? sceneById(pilot.scene_id) : null;
  $("deviceName").textContent = snapshot.device_name || "Mi foco";
  $("backendChip").textContent = snapshot.backend_label;
  document.body.classList.toggle("is-off", !pilot?.state);
  document.body.classList.toggle("is-offline", !pilot);
  document.body.classList.toggle("is-animated", Boolean(pilot?.state && currentScene?.animated));

  $("sceneName").textContent = !pilot
    ? snapshot.connected
      ? "El foco no responde"
      : "Sin foco configurado"
    : pilot.state
      ? currentScene
        ? currentScene.name
        : pilot.color
          ? `Color ${toHex(pilot.color).toUpperCase()}`
          : `Blanco ${pilot.temp ?? snapshot.temperature} K`
      : "Apagado";
  $("powerBtn").disabled = !pilot;
  $("powerBtn").setAttribute("aria-pressed", String(Boolean(pilot?.state)));

  setBrightness(snapshot.brightness);
  const [min, max] = snapshot.white_range ?? [2200, 6500];
  const temperature = $("temperature");
  temperature.min = min;
  temperature.max = max;
  if (document.activeElement !== temperature) temperature.value = snapshot.temperature;
  $("temperatureValue").textContent = `${snapshot.temperature} K`;

  const stamp = $("stamp");
  if (pilot?.rssi != null) {
    const quality = pilot.rssi >= -55 ? "excelente" : pilot.rssi >= -67 ? "buena" : pilot.rssi >= -78 ? "media" : "débil";
    stamp.textContent = `Wi-Fi ${quality}`;
    stamp.title = `Señal Wi-Fi: ${pilot.rssi} dBm`;
  } else {
    stamp.textContent = "";
    stamp.title = "";
  }
  $("statusText").textContent = snapshot.busy ? "Trabajando…" : snapshot.status || "Listo";
  $("errorText").textContent = snapshot.error ?? "";
  $("errorText").title = snapshot.error ?? "";
  document.body.classList.toggle("is-busy", Boolean(snapshot.busy));

  renderSettings(snapshot);
  renderScenes(snapshot);
  renderColors(snapshot);
  renderTimer();

  // El foco local dejó de contestar (p. ej. el router le dio otra IP): buscarlo, como mucho cada minuto.
  if (snapshot.backend === "local" && snapshot.has_local && !pilot && Date.now() - lastAutoScan > 60000) {
    lastAutoScan = Date.now();
    scan({ auto: true });
  }
}

let lastAutoScan = 0;

const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
let shownBrightness = null;
let countFrame = 0;

/* El número cuenta hasta el valor nuevo; mientras se arrastra, sigue al dedo sin retraso. */
function setBrightness(value, { instant = false } = {}) {
  const slider = $("brightness");
  if (document.activeElement !== slider) slider.value = value;
  slider.style.setProperty("--v", value);
  $("lampBtn").setAttribute("aria-valuenow", value);
  $("lampBtn").setAttribute(
    "aria-valuetext",
    !state?.pilot ? "Sin conexión" : isOn() ? `${value} %` : "Apagado",
  );
  $("lampBtn").style.setProperty("--lv", isOn() ? value / 100 : 0);
  const label = $("brightnessValue");
  const on = isOn() || !state?.pilot;
  document.body.classList.toggle("shows-word", !on);
  cancelAnimationFrame(countFrame);
  if (!on) {
    label.textContent = "Apagado";
    shownBrightness = null;
    return;
  }
  const from = shownBrightness ?? 0;
  shownBrightness = value;
  if (instant || reduceMotion.matches || from === value) {
    label.textContent = value;
    return;
  }
  const started = performance.now();
  const duration = Math.min(520, 160 + Math.abs(value - from) * 6);
  const step = (now) => {
    const t = Math.min(1, (now - started) / duration);
    const eased = 1 - Math.pow(1 - t, 4);
    label.textContent = Math.round(from + (value - from) * eased);
    if (t < 1) countFrame = requestAnimationFrame(step);
  };
  countFrame = requestAnimationFrame(step);
}

function renderSettings(snapshot) {
  const keep = (id, value) => {
    if (document.activeElement !== $(id)) $(id).value = value;
  };
  keep("localExport", snapshot.local_export);
  keep("localIp", snapshot.local_ip);
  keep("localMac", snapshot.local_mac);
  keep("deviceNameInput", snapshot.device_name);
  keep("cloudDeviceId", snapshot.cloud_device_id);
  keep("cloudHomeId", snapshot.cloud_home_id);
  keep("cloudMac", snapshot.cloud_mac);
  keep("cloudMin", snapshot.cloud_min);
  keep("cloudMax", snapshot.cloud_max);

  for (const button of $("backendSwitch").querySelectorAll(".segmented__btn")) {
    button.classList.toggle("is-active", button.dataset.backend === snapshot.backend);
  }
  $("backendSwitch").dataset.backend = snapshot.backend;
  document.querySelector(".app").dataset.backend = snapshot.backend;

  const chip = (id, done, label) => {
    $(id).textContent = label;
    $(id).classList.toggle("chip--ok", done);
  };
  chip("localState", snapshot.has_local, snapshot.has_local ? "Conectado" : "Sin configurar");
  const cloudLabel = snapshot.has_cloud && snapshot.cloud_session
    ? "Conectado"
    : snapshot.cloud_ready
      ? "Falta iniciar sesión"
      : "Sin credenciales";
  chip("cloudState", snapshot.has_cloud && snapshot.cloud_session, cloudLabel);

  // Pasos de Cloud: cada uno se marca solo cuando ya está hecho.
  const hasDevice = Boolean(snapshot.cloud_device_id && snapshot.cloud_home_id);
  $("stepExport").classList.toggle("is-done", hasDevice);
  $("stepOauth").classList.toggle("is-done", snapshot.cloud_ready);
  $("stepLogin").classList.toggle("is-done", snapshot.cloud_session);
  $("oauthFields").hidden = snapshot.cloud_ready && !editingOauth;
  $("saveOauthBtn").textContent = snapshot.cloud_ready && !editingOauth
    ? "Reemplazar credenciales"
    : "Guardar credenciales";
  $("loginCloudBtn").disabled = !snapshot.cloud_ready || !hasDevice;
  $("clearSessionBtn").hidden = !snapshot.cloud_session;

  const routine = snapshot.routine;
  $("routineEnabled").checked = routine.enabled;
  $("autostartEnabled").checked = Boolean(snapshot.autostart);
  keep("routineAction", routine.action);
  const hour = Math.floor(routine.minute_of_day / 60);
  const minute = routine.minute_of_day % 60;
  keep("routineTime", `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`);
  $("routineNote").textContent = routine.last_run_day
    ? `Una vez al día, con la hora de este equipo. Última vez: ${routine.last_run_day}.`
    : "Una vez al día, con la hora de este equipo.";
}

function renderColors(snapshot) {
  const row = $("colorRow");
  const colors = snapshot.colors ?? [];
  const signature = colors.map((color) => color.join(",")).join(";");
  if (row.dataset.signature === signature) {
    markColor();
    return;
  }
  row.dataset.signature = signature;
  row.replaceChildren();

  colors.forEach((color, index) => {
    const button = document.createElement("button");
    button.className = "swatch";
    button.style.setProperty("--dot", `rgb(${color.join(" ")})`);
    button.style.setProperty("--i", index);
    const label = COLOR_NAMES[index] ?? `Color ${toHex(color)}`;
    button.setAttribute("aria-label", label);
    button.title = label;
    button.dataset.hex = toHex(color);
    button.addEventListener("click", () => {
      paint(color, powerOf(state?.brightness ?? 100) || 1, null);
      markColor(button.dataset.hex);
      perform("color", color);
    });
    row.append(button);
  });

  const custom = document.createElement("label");
  custom.className = "swatch swatch--custom";
  custom.title = "Elegir cualquier color";
  const customText = document.createElement("span");
  customText.textContent = "Color libre";
  const input = document.createElement("input");
  input.type = "color";
  input.value = toHex(liveColor());
  input.setAttribute("aria-label", "Elegir cualquier color");
  input.addEventListener("input", (event) => {
    const rgb = hexToRgb(event.target.value);
    paint(rgb, powerOf(state?.brightness ?? 100) || 1, null);
    $("colorHint").textContent = `Color actual ${event.target.value.toUpperCase()}`;
  });
  input.addEventListener("change", (event) => perform("color", hexToRgb(event.target.value)));
  custom.append(customText, input);
  row.append(custom);
  markColor();
}

function markColor(hex = state?.pilot?.color && !state.pilot.scene_id ? toHex(state.pilot.color) : null) {
  let matchedName = null;
  for (const swatch of $("colorRow").querySelectorAll(".swatch[data-hex]")) {
    const active = swatch.dataset.hex === hex;
    swatch.classList.toggle("is-current", active);
    if (active) matchedName = swatch.title;
  }
  const hint = $("colorHint");
  if (hint) {
    hint.textContent = hex
      ? matchedName
        ? `${matchedName} (${hex.toUpperCase()})`
        : `Color actual ${hex.toUpperCase()}`
      : "Elige un color rápido o abre el selector libre";
  }
}

/* Navegación en un solo nivel: Blanco, Color, Ambiente, Dinámicas, Temporada. */
const WHITE_SCENE_IDS = [12, 11, 13, 15, 16, 14];
const SCENE_GROUPS = {
  ambiente: [1, 2, 3, 5, 6, 7, 9, 10, 18, 23],
  dinamicas: [4, 8, 17, 19, 24, 25, 26],
  temporada: [20, 21, 22, 27, 28],
};
let controlMode = null;
let followedKey = null;

function groupKeyOf(id) {
  return Object.keys(SCENE_GROUPS).find((key) => SCENE_GROUPS[key].includes(id)) ?? null;
}

function setControlMode(mode) {
  controlMode = mode;
  for (const tab of $("modeTabs").querySelectorAll(".mode-link")) {
    const active = tab.dataset.mode === mode;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
  }
  const activePane = mode in SCENE_GROUPS ? "scenes" : mode;
  for (const pane of document.querySelectorAll(".mode-pane")) {
    pane.hidden = pane.dataset.pane !== activePane;
  }
  if (state && mode in SCENE_GROUPS) renderSceneGroup(state, mode);
}

on("modeTabs", "click", (event) => {
  const tab = event.target.closest(".mode-link");
  if (tab) setControlMode(tab.dataset.mode);
});

on("modeTabs", "keydown", (event) => {
  const tabs = [...$("modeTabs").querySelectorAll(".mode-link")];
  const index = tabs.indexOf(document.activeElement);
  if (index < 0) return;
  let next = null;
  if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
  else if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = tabs.length - 1;
  if (next === null) return;
  event.preventDefault();
  setControlMode(tabs[next].dataset.mode);
  tabs[next].focus();
});

/* Iconos SVG lineales minimalistas (viewBox 0 0 24 24) para las 28 escenas de WiZ. */
const SCENE_ICON_PATHS = {
  12: ["M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z", "M12 2v2", "M12 20v2", "M4.9 4.9l1.4 1.4", "M17.7 17.7l1.4 1.4", "M2 12h2", "M20 12h2", "M4.9 19.1l1.4-1.4", "M17.7 6.3l1.4-1.4"], // Luz de día
  11: ["M9 18h6", "M10 21h4", "M12 3a6 6 0 0 0-3.8 10.6c.5.5.8 1.2.8 1.9V16h6v-.5c0-.7.3-1.4.8-1.9A6 6 0 0 0 12 3z"], // Blanco cálido
  13: ["M12 2v20", "M4.9 6.5l14.2 11", "M19.1 6.5l-14.2 11", "M9.5 4.5L12 7l2.5-2.5", "M9.5 19.5L12 17l2.5 2.5"], // Blanco frío
  15: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z", "M12 12h.01"], // Enfoque
  16: ["M4 17c3-6 8-10 15-11-1 7-5 12-11 15l-4-4z", "M4 20l5-5"], // Relajarse
  14: ["M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"], // Luz nocturna
  1: ["M2 10c2-2 4-2 6 0s4 2 6 0 4-2 6 0", "M2 15c2-2 4-2 6 0s4 2 6 0 4-2 6 0"], // Océano
  2: ["M12 20s-7.5-4.7-9-9.2C1.8 7.3 4.5 4 8 4c1.9 0 3.3 1 4 2.2C12.7 5 14.1 4 16 4c3.5 0 6.2 3.3 5 6.8-1.5 4.5-9 9.2-9 9.2z"], // Romance
  3: ["M3 17h18", "M7 17a5 5 0 0 1 10 0", "M12 7v2", "M5.6 10.6l1.4 1.4", "M18.4 10.6l-1.4 1.4"], // Atardecer
  4: ["M12 3l1.6 4.8L18.4 9.5l-4.8 1.6L12 16l-1.6-4.9-4.8-1.6 4.8-1.7z", "M19 15l.7 2.1 2.1.7-2.1.7-.7 2.1-.7-2.1-2.1-.7 2.1-.7z", "M5 16l.6 1.5 1.5.6-1.5.6-.6 1.5-.6-1.5-1.5-.6 1.5-.6z"], // Fiesta
  5: ["M12 3c2.5 3.2 5 6 5 10a5 5 0 1 1-10 0c0-2.5 1.2-4.6 2.5-6.2.3 1.4 1.1 2.2 2 2.5C11.2 7.2 11.4 5 12 3z"], // Chimenea
  6: ["M4 10h12v5a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4v-5z", "M16 11h2a2 2 0 0 1 0 4h-2", "M7 6c0-1 .8-1.5.8-2.5", "M11 6c0-1 .8-1.5.8-2.5"], // Acogedor
  7: ["M12 3l-5 7h3l-4 7h12l-4-7h3z", "M12 17v4"], // Bosque
  8: ["M7 18h10a4 4 0 0 0 .8-7.9A5.5 5.5 0 0 0 7.2 8.5 3.8 3.8 0 0 0 7 18z"], // Colores pastel
  9: ["M3 18h18", "M7 18a5 5 0 0 1 10 0", "M12 4v6", "M9.5 6.5L12 4l2.5 2.5"], // Despertar
  10: ["M17.5 15.5A6.5 6.5 0 1 1 8.5 6.5a5.5 5.5 0 0 0 9 9z", "M16 5l.6 1.4L18 7l-1.4.6L16 9l-.6-1.4L14 7l1.4-.6z"], // Hora de dormir
  17: ["M12 3l8 7-8 11-8-11z", "M4 10h16"], // Colores reales
  18: ["M3 6h18v11H3z", "M8 21h8", "M12 17v4"], // Hora de TV
  19: ["M12 21V11", "M12 14c-4.5 0-7-2.8-7-6.5 3.8 0 7 2 7 6.5z", "M12 11c4.2 0 6.5-2.5 6.5-6-3.5 0-6.5 1.8-6.5 6z"], // Crecimiento de plantas
  20: ["M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z", "M12 3a3 3 0 0 1 3 3c0 1.4-.9 2.5-2 2.9", "M21 12a3 3 0 0 1-3 3c-1.4 0-2.5-.9-2.9-2", "M12 21a3 3 0 0 1-3-3c0-1.4.9-2.5 2-2.9", "M3 12a3 3 0 0 1 3-3c1.4 0 2.5.9 2.9 2"], // Primavera
  21: ["M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z", "M12 2v3", "M12 19v3", "M2 12h3", "M19 12h3", "M4.9 4.9l2.1 2.1", "M17 17l2.1 2.1", "M19.1 4.9L17 7", "M7 17l-2.1 2.1"], // Verano
  22: ["M12 21v-7", "M12 3l2.5 4.5 4.5-1-2 4.5 3 2.5-4.5 1.5-1 3.5-2.5-1.5-2.5 1.5-1-3.5L4 13.5l3-2.5-2-4.5 4.5 1z"], // Otoño
  23: ["M12 3s6 6.7 6 11a6 6 0 1 1-12 0c0-4.3 6-11 6-11z"], // Inmersión
  24: ["M12 21V9", "M12 9c-4-3.5-8-1-8 2.5", "M12 9c4-3.5 8-1 8 2.5", "M12 9c-2.5-4.5-6.5-4.5-8-2", "M12 9c2.5-4.5 6.5-4.5 8-2"], // Jungla
  25: ["M6 4h12l-1.5 16h-9z", "M8 10h8", "M14 4l3-2"], // Mojito
  26: ["M9 18V6l10-2v12", "M9 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z", "M19 16a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z"], // Club
  27: ["M12 2l2.6 5.8 6.4.7-4.8 4.2 1.4 6.3L12 15.8 6.4 19l1.4-6.3L3 8.5l6.4-.7z"], // Navidad
  28: ["M12 6c-4.4 0-7 2.8-7 6.5S7.6 19 12 19s7-2.8 7-6.5S16.4 6 12 6z", "M12 6c0-2 .8-3 2-3.5", "M9 11.5h.01", "M15 11.5h.01", "M9 15c1 .8 2 .8 3 0 1 .8 2 .8 3 0"], // Halloween
};

function makeSceneIcon(id) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("scene-chip__icon");
  const paths = SCENE_ICON_PATHS[id] ?? ["M12 6a6 6 0 1 0 0 12 6 6 0 0 0 0-12z"];
  for (const d of paths) {
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

function buildSceneChip(scene) {
  const button = document.createElement("button");
  button.className = "scene-chip";
  button.dataset.id = scene.id;
  const target = { id: scene.id, rgb: scene.color, animated: scene.animated };
  window.Light.palette(target).forEach((hex, step) => button.style.setProperty(`--c${step}`, hex));
  button.title = scene.animated ? `${scene.name} (en movimiento)` : scene.name;
  const icon = makeSceneIcon(scene.id);
  const name = document.createElement("span");
  name.className = "scene-chip__name";
  name.textContent = scene.name;
  button.append(icon, name);
  button.addEventListener("click", () => {
    paint(scene.color, powerOf(state?.brightness ?? 100) || 1, scene);
    markScene(scene.id);
    run("apply_scene", { id: scene.id });
  });
  return button;
}

function renderSceneGroup(snapshot, groupKey) {
  const byId = new Map(snapshot.scenes.map((scene) => [scene.id, scene]));
  const grid = $("sceneGrid");
  const scenes = (SCENE_GROUPS[groupKey] ?? []).map((id) => byId.get(id)).filter(Boolean);
  const signature = JSON.stringify([groupKey, scenes.map((scene) => scene.id)]);
  if (grid.dataset.signature !== signature) {
    grid.dataset.signature = signature;
    grid.replaceChildren(...scenes.map(buildSceneChip));
  }
  markScene(snapshot.pilot?.state ? snapshot.pilot.scene_id : null);
}

function renderScenes(snapshot) {
  const pilot = snapshot.pilot;
  const current = pilot?.state ? pilot.scene_id : null;
  const key = pilot?.state ? `${current ?? ""}|${pilot.color ? pilot.color.join(",") : ""}|${pilot.temp ?? ""}` : "off";

  if (key !== followedKey && pilot?.state) {
    const sceneGroup = current ? groupKeyOf(current) : null;
    if (sceneGroup) {
      setControlMode(sceneGroup);
    } else if (pilot.color && !current) {
      setControlMode("color");
    } else {
      setControlMode("white");
    }
  } else if (!controlMode) {
    setControlMode("white");
  }
  followedKey = key;

  const byId = new Map(snapshot.scenes.map((scene) => [scene.id, scene]));
  const whiteGrid = $("whiteSceneGrid");
  const whiteScenes = WHITE_SCENE_IDS.map((id) => byId.get(id)).filter(Boolean);
  const whiteSig = JSON.stringify(whiteScenes.map((s) => s.id));
  if (whiteGrid.dataset.signature !== whiteSig) {
    whiteGrid.dataset.signature = whiteSig;
    whiteGrid.replaceChildren(...whiteScenes.map(buildSceneChip));
  }

  if (controlMode in SCENE_GROUPS) renderSceneGroup(snapshot, controlMode);
  else markScene(current);
}

function markScene(id) {
  for (const button of document.querySelectorAll(".scene-chip")) {
    const active = Number(button.dataset.id) === id;
    button.classList.toggle("is-current", active);
    button.setAttribute("aria-pressed", String(active));
  }
}

function renderTimer() {
  const chip = $("timerChip");
  const pill = $("homeTimerPill");
  const cancelBtn = $("timerCancelBtn");
  const armed = timerSeconds !== null && timerSeconds !== undefined;
  chip.classList.toggle("chip--ok", armed);
  cancelBtn.hidden = !armed;
  pill.hidden = !armed;
  if (!armed) {
    chip.textContent = "Sin programar";
    return;
  }
  const minutes = Math.floor(timerSeconds / 60);
  const seconds = timerSeconds % 60;
  const formatted = `${minutes}:${String(seconds).padStart(2, "0")}`;
  chip.textContent = `Apaga en ${formatted}`;
  pill.textContent = `Apaga ${formatted}`;
}

/* ---------- acciones ---------- */

async function invoke(command, args) {
  if (!bridge) return demoInvoke(command, args);
  try {
    return await bridge.invoke(command, args);
  } catch (error) {
    $("errorText").textContent = String(error);
    return null;
  }
}

/* run() solo para comandos que devuelven un Snapshot: renderizar una lista
   (discover, load_export) deja la interfaz sin estado. */
async function run(command, args) {
  const snapshot = await invoke(command, args);
  if (snapshot) render(snapshot);
  return snapshot;
}

async function perform(kind, value) {
  return run("perform", value === undefined ? { kind } : { kind, value });
}

function on(id, event, handler) {
  $(id).addEventListener(event, handler);
}

/* Ignición: al encender, la luz se abre en círculo desde el punto tocado; al apagar, la sombra la cierra. */
function ignite(on, x, y) {
  const bloom = $("lightBloom");
  const box = light.getBoundingClientRect();
  const ox = x ?? box.width / 2;
  const oy = y ?? box.height / 2;
  light.classList.add("is-igniting");
  clearTimeout(light.igniteTimer);
  light.igniteTimer = setTimeout(() => light.classList.remove("is-igniting"), 820);
  // Con WebGPU el shader dibuja el frente de luz; al apagar basta con que la potencia baje.
  if (window.Light.gpu) {
    if (on) window.Light.ignite((box.left + ox) / innerWidth, (box.top + oy) / innerHeight);
    return;
  }
  const radius = Math.hypot(Math.max(ox, box.width - ox), Math.max(oy, box.height - oy));
  bloom.classList.toggle("is-dark", !on);
  bloom.getAnimations().forEach((animation) => animation.cancel());
  if (reduceMotion.matches) {
    bloom.animate([{ opacity: 0.6 }, { opacity: 0 }], { duration: 260, easing: "ease-out" });
    return;
  }
  const circle = (r) => `circle(${r}px at ${ox}px ${oy}px)`;
  bloom.animate(
    [
      // Cada tramo lleva su curva: el círculo se abre con decisión y luego la luz se asienta.
      { clipPath: circle(0), opacity: 1, easing: "cubic-bezier(0.16, 1, 0.3, 1)" },
      { clipPath: circle(radius), opacity: 1, offset: 0.55, easing: "cubic-bezier(0.4, 0, 0.2, 1)" },
      { clipPath: circle(radius), opacity: 0 },
    ],
    { duration: on ? 900 : 600 },
  );
}

/* Encender/apagar se ve al instante; el foco confirma después y render corrige si falla. */
function togglePower(x, y) {
  if (!state?.pilot) return;
  const next = !state.pilot.state;
  state.pilot.state = next;
  ignite(next, x, y);
  document.body.classList.toggle("is-off", !next);
  applyColors();
  setBrightness(state.brightness);
  $("sceneName").textContent = next ? "Encendiendo…" : "Apagado";
  markScene(next ? state.pilot.scene_id : null);
  perform(next ? "on" : "off");
}

/* ---------- vistas ---------- */

function syncView() {
  const wanted = view ?? (state?.connected ? "home" : "settings");
  document.querySelector(".app").dataset.panel = wanted;
  document.body.dataset.panel = wanted;
  window.Light.active(wanted === "home");
  $("settingsBtn").setAttribute("aria-pressed", String(wanted === "settings"));
}

/* Ajustes entra desde la derecha y la luz vuelve desde la izquierda: el orden espacial se mantiene. */
function goTo(next) {
  if (document.querySelector(".app").dataset.panel === next) return;
  const swap = () => {
    view = next;
    syncView();
  };
  document.documentElement.dataset.towards = next;
  if (document.startViewTransition && !reduceMotion.matches) document.startViewTransition(swap);
  else swap();
}

on("settingsBtn", "click", () =>
  goTo(document.querySelector(".app").dataset.panel === "settings" ? "home" : "settings"),
);

on("homeTimerPill", "click", () => goTo("settings"));

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && document.querySelector(".app").dataset.panel === "settings") goTo("home");
});

on("refreshBtn", "click", () => run("refresh"));
on("powerBtn", "click", (event) => {
  event.stopPropagation();
  // La luz se abre desde el botón, aunque esté en la barra y fuera del panel.
  const button = event.currentTarget.getBoundingClientRect();
  const box = light.getBoundingClientRect();
  togglePower(button.left + button.width / 2 - box.left, button.top + button.height / 2 - box.top);
});

/* ---------- la luz: arrastrar atenúa, un clic enciende o apaga ---------- */

const light = $("lampBtn");
let drag = null;

light.addEventListener("pointerdown", (event) => {
  if (!state?.pilot) return;
  drag = { x: event.clientX, start: state.brightness ?? 100, value: null, ox: event.offsetX, oy: event.offsetY };
  light.setPointerCapture(event.pointerId);
});

light.addEventListener("pointermove", (event) => {
  if (!drag) return;
  const dx = event.clientX - drag.x;
  if (drag.value === null && Math.abs(dx) < 6) return;
  if (!isOn()) return;
  const value = Math.round(Math.max(1, Math.min(100, drag.start + (dx / light.clientWidth) * 140)));
  drag.value = value;
  light.classList.add("is-dragging");
  setBrightness(value, { instant: true });
  paint(liveColor(), powerOf(value));
});

light.addEventListener("pointerup", () => {
  if (!drag) return;
  const { value, ox, oy } = drag;
  drag = null;
  light.classList.remove("is-dragging");
  if (value === null) togglePower(ox, oy);
  else {
    state.brightness = value;
    perform("brightness", value);
  }
});

light.addEventListener("pointercancel", () => {
  drag = null;
  light.classList.remove("is-dragging");
  applyColors();
});

light.addEventListener("keydown", (event) => {
  if (!state?.pilot) return;
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    togglePower();
    return;
  }
  const step = { ArrowRight: 5, ArrowUp: 5, ArrowLeft: -5, ArrowDown: -5 }[event.key];
  if (!step || !isOn()) return;
  event.preventDefault();
  const value = Math.max(1, Math.min(100, (state.brightness ?? 100) + step));
  state.brightness = value;
  setBrightness(value, { instant: true });
  applyColors();
  clearTimeout(light.sendTimer);
  light.sendTimer = setTimeout(() => perform("brightness", value), 250);
});

/* ---------- diales ---------- */

on("brightness", "input", (event) => {
  const value = Number(event.target.value);
  setBrightness(value, { instant: true });
  paint(liveColor(), powerOf(value) || Math.max(0.15, value / 100));
});

on("brightness", "change", (event) => {
  state.brightness = Number(event.target.value);
  perform("brightness", state.brightness);
});

on("temperature", "input", (event) => {
  const value = Number(event.target.value);
  $("temperatureValue").textContent = `${value} K`;
  paint(kelvinToRgb(value), powerOf(state?.brightness ?? 100) || 1, null);
});

on("temperature", "change", (event) => perform("temperature", Number(event.target.value)));


/* ---------- rutinas ---------- */

on("timerPresets", "click", (event) => {
  const preset = event.target.closest(".preset");
  if (!preset) return;
  $("timerMinutes").value = preset.dataset.minutes;
  run("start_timer", { minutes: Number(preset.dataset.minutes) });
});

on("timerStartBtn", "click", () => {
  const minutes = Math.max(1, Math.min(600, Number($("timerMinutes").value) || 1));
  run("start_timer", { minutes });
});

on("timerCancelBtn", "click", () => run("cancel_timer"));

function saveRoutine() {
  const [hour, minute] = $("routineTime").value.split(":").map(Number);
  run("set_routine", {
    enabled: $("routineEnabled").checked,
    minuteOfDay: (hour || 0) * 60 + (minute || 0),
    action: $("routineAction").value,
  });
}

on("routineSaveBtn", "click", saveRoutine);
on("routineEnabled", "change", saveRoutine);
on("autostartEnabled", "change", () => run("set_autostart", { enabled: $("autostartEnabled").checked }));

/* ---------- conexión local: descubrimiento automático ---------- */

function useLight(found) {
  return run("save_local_setup", {
    exportPath: $("localExport").value,
    ip: found.ip,
    mac: found.mac,
    deviceName: $("deviceNameInput").value,
  });
}

function showFound(lights) {
  const list = $("foundList");
  list.replaceChildren();
  const current = (state?.local_mac ?? "").replace(/[:-]/g, "").toLowerCase();
  for (const found of lights) {
    const item = document.createElement("li");
    const label = document.createElement("span");
    label.className = "found__label";
    label.textContent = `${found.ip}`;
    const meta = document.createElement("span");
    meta.className = "note";
    meta.textContent = `${found.mac} · ${found.rssi ?? "?"} dBm`;
    label.append(meta);
    const isCurrent = found.mac === current && state?.local_ip === found.ip;
    const pick = document.createElement("button");
    pick.className = isCurrent ? "btn btn--quiet" : "btn btn--primary";
    pick.textContent = isCurrent ? "En uso" : "Usar";
    pick.disabled = isCurrent;
    pick.addEventListener("click", () => useLight(found));
    item.append(label, pick);
    list.append(item);
  }
}

let scanning = null;

/* Busca focos y, si puede decidir solo, los configura:
   - sin foco local y uno solo en la red: lo usa;
   - el foco guardado cambió de IP (DHCP): la actualiza. */
function scan({ auto = false } = {}) {
  if (!bridge) return Promise.resolve();
  if (scanning) return scanning;
  $("discoveryNote").textContent = "Buscando focos WiZ en tu red…";
  $("discoverBtn").disabled = true;
  scanning = invoke("discover")
    .then(async (lights) => {
      if (!lights) return;
      showFound(lights);
      $("discoveryNote").textContent = lights.length
        ? `${lights.length === 1 ? "1 foco encontrado" : `${lights.length} focos encontrados`} en tu red.`
        : "No encontré focos WiZ. Comprueba que estén encendidos y en esta red Wi-Fi.";
      if (!auto || !state) return;
      const saved = (state.local_mac ?? "").replace(/[:-]/g, "").toLowerCase();
      const same = lights.find((found) => found.mac === saved);
      if (state.has_local && same && same.ip !== state.local_ip) {
        await useLight(same);
        $("statusText").textContent = `El foco cambió de IP: ahora ${same.ip}`;
      } else if (!state.has_local && lights.length === 1) {
        await useLight(lights[0]);
        view = "home";
        syncView();
      }
    })
    .finally(() => {
      scanning = null;
      $("discoverBtn").disabled = false;
    });
  return scanning;
}

on("discoverBtn", "click", () => scan());

on("saveLocalBtn", "click", () =>
  run("save_local_setup", {
    exportPath: $("localExport").value,
    ip: $("localIp").value,
    mac: $("localMac").value,
    deviceName: $("deviceNameInput").value,
  }),
);

on("backendSwitch", "click", (event) => {
  const button = event.target.closest(".segmented__btn");
  if (button) run("set_backend", { backend: button.dataset.backend });
});

/* ---------- WiZ Cloud en tres pasos ---------- */

let editingOauth = false;

/* El export trae device_id, home_id, MAC y rango: con él no hay que copiar nada a mano. */
on("pickExportBtn", "click", async () => {
  const path = await invoke("pick_export");
  if (!path) return;
  $("localExport").value = path;
  const devices = await invoke("load_export", { path });
  if (!devices?.length) return;
  const saved = (state?.local_mac ?? "").replace(/[:-]/g, "").toLowerCase();
  const device = devices.find((candidate) => candidate.mac === saved) ?? devices[0];
  if (!state?.local_mac) $("deviceNameInput").value = device.name;
  if (device.device_id && device.home_id) {
    await run("save_cloud_setup", {
      deviceId: String(device.device_id),
      homeId: String(device.home_id),
      mac: device.mac,
      minimum: device.white_range ? String(device.white_range[0]) : "",
      maximum: device.white_range ? String(device.white_range[1]) : "",
    });
  }
  // Si el foco local ya funciona, el export solo añade la clave para firmar.
  if (state?.has_local) {
    await run("save_local_setup", {
      exportPath: path,
      ip: state.local_ip,
      mac: state.local_mac,
      deviceName: "",
    });
  }
});

on("saveOauthBtn", "click", async () => {
  if (state?.cloud_ready && !editingOauth) {
    editingOauth = true;
    renderSettings(state);
    $("googleClientId").focus();
    return;
  }
  const saved = await run("save_cloud_oauth", {
    googleClientId: $("googleClientId").value,
    googleClientSecret: $("googleClientSecret").value,
    wizClientId: $("wizClientId").value,
    wizClientSecret: $("wizClientSecret").value,
  });
  if (saved) {
    editingOauth = false;
    // Los secretos no se quedan en el formulario después de guardarlos.
    for (const id of ["googleClientId", "googleClientSecret", "wizClientId", "wizClientSecret"]) {
      $(id).value = "";
    }
    renderSettings(saved);
  }
});

on("loginCloudBtn", "click", async () => {
  if (state?.backend !== "cloud" && !(await run("set_backend", { backend: "cloud" }))) return;
  $("statusText").textContent = "Termina el inicio de sesión en tu navegador…";
  perform("connect");
});

on("clearSessionBtn", "click", () => run("clear_cloud_session_command"));

on("saveCloudBtn", "click", () =>
  run("save_cloud_setup", {
    deviceId: $("cloudDeviceId").value,
    homeId: $("cloudHomeId").value,
    mac: $("cloudMac").value,
    minimum: $("cloudMin").value,
    maximum: $("cloudMax").value,
  }),
);

/* ---------- actualizaciones ---------- */

let pendingUpdate = null;

function showUpdate({ chip, note, ok = false, install = false }) {
  $("updateChip").textContent = chip;
  $("updateChip").classList.toggle("chip--ok", ok);
  $("updateNote").textContent = note;
  $("installUpdateBtn").hidden = !install;
  $("updateDot").hidden = !install;
}

/* `quiet`: la búsqueda del arranque no muestra errores de red; solo avisa si hay versión nueva. */
async function checkUpdate({ quiet = false } = {}) {
  if (!bridge) return;
  $("checkUpdateBtn").disabled = true;
  if (!quiet) showUpdate({ chip: "Buscando…", note: "Pregunto a GitHub por la última versión." });
  try {
    const info = await bridge.invoke("check_update");
    $("appVersion").textContent = info.current;
    pendingUpdate = info.available;
    if (info.available) {
      showUpdate({
        chip: `Nueva: ${info.available}`,
        note: info.notes?.trim() || `Hay una versión nueva. Tienes la ${info.current}.`,
        install: true,
      });
    } else {
      showUpdate({ chip: "Al día", note: "Tienes la última versión.", ok: true });
    }
  } catch (error) {
    if (!quiet) showUpdate({ chip: "Sin conexión", note: String(error) });
  } finally {
    $("checkUpdateBtn").disabled = false;
  }
}

on("checkUpdateBtn", "click", () => checkUpdate());

on("installUpdateBtn", "click", async () => {
  if (!pendingUpdate) return;
  $("installUpdateBtn").disabled = true;
  $("checkUpdateBtn").disabled = true;
  $("updateProgress").hidden = false;
  showUpdate({ chip: "Descargando…", note: `Descargo WiZ Tray ${pendingUpdate} y compruebo su firma.`, install: true });
  try {
    // Si todo va bien, el instalador cierra la app y la vuelve a abrir ya actualizada.
    await bridge.invoke("install_update");
  } catch (error) {
    $("updateProgress").hidden = true;
    $("installUpdateBtn").disabled = false;
    $("checkUpdateBtn").disabled = false;
    showUpdate({ chip: "Falló", note: String(error), install: true });
  }
});

/* ---------- arranque ---------- */

/* La primera lectura enciende la ventana con la misma ignición que el botón. */
function boot() {
  if (isOn()) ignite(true);
}

async function start() {
  if (bridge) {
    render(await bridge.invoke("snapshot"));
    // Las pestañas necesitan el catálogo completo de escenas.
    if (state.scenes.length < 28) await run("set_show_all_scenes", { showAll: true });
    boot();
    // Tauri v2 entrega {event, id, payload}; el sondeo manda el Snapshot dentro.
    await bridge.listen("state", (event) => render(event?.payload ?? event));
    // Al abrir: busca focos si no hay ninguno o si el guardado no contesta.
    if (state.backend === "local" && !state.has_local) scan({ auto: true });
    await bridge.listen("update-progress", ({ done, total }) => {
      $("updateBar").style.width = total ? `${Math.round((done / total) * 100)}%` : "100%";
      $("updateNote").textContent = total
        ? `Descargando: ${(done / 1048576).toFixed(1)} de ${(total / 1048576).toFixed(1)} MB`
        : `Descargando: ${(done / 1048576).toFixed(1)} MB`;
    });
    checkUpdate({ quiet: true });
    return;
  }
  demo();
  boot();
}

/* Modo navegador: sirve para revisar el diseño fuera de la app.
   `animated` replica state::scene_is_animated: los colores de WiZ se mueven. */
const CATALOG = [
  [12, "Luz de día", [232, 172, 52], false],
  [11, "Blanco cálido", [232, 156, 74], false],
  [13, "Blanco frío", [116, 166, 204], false],
  [15, "Enfoque", [82, 156, 130], false],
  [16, "Relajarse", [140, 118, 198], false],
  [14, "Luz nocturna", [74, 92, 168], false],
  [1, "Océano", [52, 138, 189], true],
  [2, "Romance", [224, 96, 132], true],
  [3, "Atardecer", [240, 133, 69], true],
  [4, "Fiesta", [198, 84, 206], true],
  [5, "Chimenea", [214, 105, 48], true],
  [6, "Acogedor", [196, 148, 96], true],
  [7, "Bosque", [72, 150, 91], true],
  [8, "Colores pastel", [210, 156, 196], true],
  [9, "Despertar", [243, 188, 92], true],
  [10, "Hora de dormir", [70, 82, 140], true],
  [17, "Colores reales", [96, 165, 196], true],
  [18, "Hora de TV", [104, 118, 168], true],
  [19, "Crecimiento de plantas", [98, 168, 108], true],
  [20, "Primavera", [150, 196, 90], true],
  [21, "Verano", [240, 178, 56], true],
  [22, "Otoño", [196, 120, 60], true],
  [23, "Inmersión", [42, 108, 160], true],
  [24, "Jungla", [48, 140, 96], true],
  [25, "Mojito", [120, 200, 140], true],
  [26, "Club", [170, 70, 200], true],
  [27, "Navidad", [200, 60, 70], true],
  [28, "Halloween", [240, 130, 40], true],
].map(([id, name, color, animated]) => ({ id, name, color, animated }));

function demoInvoke(command, args = {}) {
  if (!state) return null;
  const next = structuredClone(state);
  if (command === "apply_scene") {
    next.pilot.state = true;
    next.pilot.scene_id = args.id;
    next.pilot.color = null;
    next.status = `Escena ${sceneById(args.id)?.name ?? args.id} aplicada`;
    return next;
  }
  if (command === "perform") {
    const { kind, value } = args;
    if (kind === "on") {
      next.pilot.state = true;
      next.status = "Luz encendida";
    } else if (kind === "off") {
      next.pilot.state = false;
      next.status = "Luz apagada";
    } else if (kind === "brightness") {
      next.pilot.state = true;
      next.brightness = value;
      next.pilot.dimming = value;
      next.status = `Brillo al ${value} %`;
    } else if (kind === "temperature") {
      next.pilot.state = true;
      next.pilot.scene_id = null;
      next.pilot.color = null;
      next.temperature = value;
      next.pilot.temp = value;
      next.status = `Temperatura en ${value} K`;
    } else if (kind === "color") {
      next.pilot.state = true;
      next.pilot.scene_id = null;
      next.pilot.color = value;
      next.color = value;
      next.status = "Color aplicado";
    } else if (kind === "refresh") {
      next.status = "Estado actualizado";
    }
    return next;
  }
  if (command === "start_timer") {
    next.timer_left = args.minutes * 60;
    next.status = `Apagado programado en ${args.minutes} minutos`;
    return next;
  }
  if (command === "cancel_timer") {
    next.timer_left = null;
    next.status = "Temporizador cancelado";
    return next;
  }
  if (command === "set_routine") {
    next.routine = {
      ...next.routine,
      enabled: args.enabled,
      minute_of_day: args.minuteOfDay,
      action: args.action,
    };
    next.status = "Rutina diaria guardada";
    return next;
  }
  if (command === "set_autostart") {
    next.autostart = Boolean(args.enabled);
    next.status = next.autostart ? "WiZ Tray se abrirá con Windows" : "Inicio automático desactivado";
    return next;
  }
  if (command === "set_backend") {
    next.backend = args.backend;
    next.backend_label = args.backend === "cloud" ? "WiZ Cloud remoto" : "Casa por Wi-Fi";
    next.status = `Conexión: ${next.backend_label}`;
    return next;
  }
  if (command === "save_local_setup") {
    next.local_ip = args.ip;
    next.local_mac = args.mac;
    if (args.deviceName?.trim()) next.device_name = args.deviceName.trim();
    next.status = "Conexión local guardada";
    return next;
  }
  return null;
}

function demo() {
  const snapshot = {
    backend: "local",
    backend_label: "Casa por Wi-Fi",
    device_name: "Luz de Dormitorio",
    connected: true,
    has_local: true,
    has_cloud: false,
    cloud_session: false,
    cloud_ready: false,
    pilot: { state: true, scene_id: 12, temp: 4200, dimming: 100, color: null, rssi: -59 },
    brightness: 100,
    temperature: 4200,
    color: [232, 172, 52],
    white_range: [2700, 6500],
    favorites: CATALOG.slice(0, 6),
    scenes: CATALOG,
    timer_left: null,
    colors: [
      [52, 138, 189],
      [224, 96, 132],
      [240, 133, 69],
      [198, 84, 206],
      [214, 105, 48],
      [72, 150, 91],
      [210, 156, 196],
      [200, 60, 70],
    ],
    status: "Modo demo interactivo",
    error: null,
    busy: false,
    routine: { enabled: true, minute_of_day: 1320, action: "off", last_run_day: null },
    local_ip: "192.168.100.9",
    local_mac: "a4:cf:e9:2b:71:08",
    local_export: "wiz-home.json",
    cloud_device_id: "",
    cloud_home_id: "",
    cloud_mac: "",
    cloud_min: "2700",
    cloud_max: "6500",
  };
  render(snapshot);
}

setInterval(() => {
  if (timerSeconds === null || timerSeconds === undefined) return;
  timerSeconds = Math.max(0, timerSeconds - 1);
  renderTimer();
}, 1000);

start();
