/* Photosphere — HeliOS's pages in Cockpit.
 *
 * Everything privileged goes through `helios-ctl` (JSON in, JSON out), run with
 * Cockpit's superuser channel. Patterns borrowed from router UIs:
 *   - OPNsense: dashboard widgets, services widget, config history + restore,
 *               "pending changes / Apply" banner
 *   - OpenWrt LuCI: apply with automatic rollback unless you confirm,
 *               realtime traffic graphs, SQM settings page
 *   - UniFi:     client list with network filters and "new client" highlighting
 *   - Firewalla: one-tap "pause internet" per device
 */
"use strict";

const CTL = "/run/current-system/sw/bin/helios-ctl";
// helios-ctl as root while signed in, without Cockpit's administrative access (admin-session.nix)
const ADMIN = "/run/current-system/sw/bin/helios-admin";
// Networks and roles come from helios-ctl (state.json + pkgs/networks.json)
let NETWORKS = [];
let ROLES = {};
let ACCESS_HELP = {};
const netInfo = name => NETWORKS.find(n => n.name === name) || { name, label: name, vlan: "?", prefix: "", color: "#888", role: "", access: {} };
const loadNetworks = () => api("networks").then(r => { NETWORKS = r.networks; ROLES = r.roles; ACCESS_HELP = r.access; return r; });
const ifaceLabels = () => ({ wan: "Internet (WAN)", ...Object.fromEntries(NETWORKS.map(n => [n.name, n.label])),
  tailscale0: "Tailscale (admin)", "ve-heliosphere": "Heliosphere (family exit)" });
// Naming theme: planets & moons for people's devices, Kuiper belt for IoT
const NAMES_INNER = ["mercury", "venus", "earth", "mars", "deimos", "saturn", "uranus", "neptune", "europa", "ganymede",
  "callisto", "titan", "enceladus", "mimas", "rhea", "iapetus", "dione", "tethys", "hyperion", "miranda", "ariel",
  "umbriel", "titania", "oberon", "triton", "nereid", "proteus", "amalthea", "himalia", "ceres", "vesta", "pallas"];
const NAMES_KUIPER = ["pluto", "charon", "styx", "nix", "kerberos", "hydra", "eris", "dysnomia", "haumea", "hiiaka",
  "namaka", "makemake", "quaoar", "weywot", "orcus", "vanth", "gonggong", "varuna", "ixion", "salacia", "varda",
  "huya", "arrokoth", "sedna", "chaos", "deucalion"];
let RESERVED = ["heliosphere"];
let DOMAIN = "home.arpa";        // from helios-ctl status   // + router hostname, filled in from helios-ctl status

/* ----------------------------------------------------------------- utils */
const $ = (sel, root = document) => root.querySelector(sel);

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v;        // CSSOM: Cockpit's policy (no style-src) drops style attributes
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
// Sort-by-column for long tables and lists. A column's value() may return a string, a
// number or an array of numbers; null, "" and [] mean "none" and sort last in both
// directions. Ties, and no chosen column, keep the order the rows came in. The choice
// is remembered per table in localStorage.
function sortRows(rows, value, dir = "asc") {
  const sign = dir === "desc" ? -1 : 1;
  const none = v => v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length);
  const cmp = (a, b) => {
    if (Array.isArray(a)) {
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
      return 0;
    }
    if (typeof a === "number") return a < b ? -1 : a > b ? 1 : 0;
    return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
  };
  return rows.map(row => [row, value(row)]).sort(([, a], [, b]) =>
    none(a) || none(b) ? none(a) - none(b) : sign * cmp(a, b)).map(([row]) => row);
}
const ipKey = ip => ip ? String(ip).split(".").map(Number) : null;
// columns: [{ id, label, value(row) }]; redraw() is called after the user changes the order
function sortableTable(name, columns, redraw) {
  const key = `photosphere-sort-${name}`;
  let state = { col: "", dir: "asc" };
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (columns.some(c => c.id === saved?.col)) state = { col: saved.col, dir: saved.dir === "desc" ? "desc" : "asc" };
  } catch (e) { /* storage blocked or unreadable */ }
  const buttons = [], selects = [];
  const sync = () => {
    for (const { id, button } of buttons) {
      if (state.col === id) button.dataset.dir = state.dir; else delete button.dataset.dir;
    }
    for (const th of new Set(buttons.map(b => b.button.parentNode))) {
      const on = buttons.find(b => b.button.parentNode === th && b.id === state.col);
      if (on) th.setAttribute("aria-sort", state.dir === "desc" ? "descending" : "ascending"); else th.removeAttribute("aria-sort");
    }
    for (const { select, order } of selects) {
      select.value = state.col;
      order.textContent = state.dir === "desc" ? "▼ Descending" : "▲ Ascending";
      order.disabled = !state.col;
    }
  };
  const set = (col, dir) => {
    state = { col, dir };
    try { col ? localStorage.setItem(key, JSON.stringify(state)) : localStorage.removeItem(key); } catch (e) { /* storage blocked */ }
    sync(); redraw();
  };
  const column = id => columns.find(c => c.id === id);
  return {
    rows: rows => state.col ? sortRows(rows, column(state.col).value, state.dir) : rows,
    // A header cell with a button per column id (usually one). Ascending, descending, off.
    th(ids, attrs) {
      const list = [].concat(ids).map(id => {
        const button = h("button", { type: "button", class: "th-sort", onclick: () =>
          state.col !== id ? set(id, "asc") : state.dir === "asc" ? set(id, "desc") : set("", "asc") }, column(id).label);
        buttons.push({ id, button });
        return button;
      });
      const th = h("th", attrs, list);
      sync();
      return th;
    },
    // The same choice as a drop-down plus direction, where there are no headers to click
    select(className = "") {
      const select = h("select", { "aria-label": "Sort by", onchange: ev => set(ev.target.value, "asc") },
        h("option", { value: "" }, "Default order"), columns.map(c => h("option", { value: c.id }, c.label)));
      const order = h("button", { type: "button", class: "btn btn-secondary btn-sm", "aria-label": "Sort direction",
        onclick: () => set(state.col, state.dir === "asc" ? "desc" : "asc") });
      selects.push({ select, order });
      sync();
      return h("span", { class: "sort-select " + className }, h("span", { class: "muted small" }, "Sort by"), select, order);
    },
  };
}
const svgNS = "http://www.w3.org/2000/svg";
function s(tag, attrs, ...kids) {
  const el = document.createElementNS(svgNS, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v !== null && v !== undefined) el.setAttribute(k, v);
  for (const kid of kids.flat()) if (kid) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}

function fmtBytes(n) {
  if (n === null || n === undefined || isNaN(n)) return "—";
  const u = ["B", "KB", "MB", "GB", "TB", "PB"];
  let i = 0; n = Number(n);
  while (Math.abs(n) >= 1000 && i < u.length - 1) { n /= 1000; i++; }
  return `${n >= 100 || i === 0 ? n.toFixed(0) : n.toFixed(1)} ${u[i]}`;
}
function fmtRate(bps) {
  if (bps === null || bps === undefined || isNaN(bps)) return "—";
  const u = ["b/s", "kb/s", "Mb/s", "Gb/s"];
  let i = 0;
  while (bps >= 1000 && i < u.length - 1) { bps /= 1000; i++; }
  return `${bps >= 100 || i === 0 ? bps.toFixed(0) : bps.toFixed(1)} ${u[i]}`;
}
function rateParts(bps) { const t = fmtRate(bps).split(" "); return [t[0], t[1] || ""]; }
function fmtDur(sec) {
  sec = Math.max(0, Math.round(sec || 0));
  const d = Math.floor(sec / 86400), hh = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
  if (d) return `${d}d ${hh}h`;
  if (hh) return `${hh}h ${m}m`;
  if (m) return `${m}m ${sec % 60}s`;
  return `${sec}s`;
}
function fmtAgo(ts) {
  if (!ts) return "—";
  const d = Date.now() / 1000 - ts;
  if (d < 0) return "in " + fmtDur(-d);
  if (d < 45) return "just now";
  return fmtDur(d) + " ago";
}
function fmtTime(ts, withDate = true) {
  if (!ts) return "—";
  const d = new Date(ts * 1000);
  return withDate ? d.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
    : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
function parseRate(str) {  // "500mbit" → bits/s
  const m = /^(\d+(?:\.\d+)?)(kbit|mbit|gbit)$/.exec(str || "");
  if (!m) return null;
  return Number(m[1]) * { kbit: 1e3, mbit: 1e6, gbit: 1e9 }[m[2]];
}

function icon(kind) {
  const paths = {
    ok: "M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1zm3.3 5.2-3.9 4.2a.8.8 0 0 1-1.1 0L4.7 8.8a.75.75 0 1 1 1.1-1l1.1 1.1 3.3-3.6a.75.75 0 0 1 1.1 1z",
    warn: "M8.9 1.6a1 1 0 0 0-1.8 0L.6 13.3A1 1 0 0 0 1.5 15h13a1 1 0 0 0 .9-1.7zM8 5c.5 0 .8.4.8.8v3.6a.8.8 0 0 1-1.6 0V5.8c0-.4.3-.8.8-.8zm0 7.9a1 1 0 1 1 0-2 1 1 0 0 1 0 2z",
    bad: "M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1zm2.8 8.7a.75.75 0 1 1-1.1 1.1L8 9.1l-1.7 1.7a.75.75 0 1 1-1.1-1.1L6.9 8 5.2 6.3a.75.75 0 1 1 1.1-1.1L8 6.9l1.7-1.7a.75.75 0 1 1 1.1 1.1L9.1 8z",
  };
  return s("svg", { class: `icon ${kind}`, viewBox: "0 0 16 16", "aria-hidden": "true" }, s("path", { d: paths[kind], fill: "currentColor" }));
}
function statusEl(kind, text) { return h("span", { class: "status" }, icon(kind), text); }
function vlanPill(v) {
  const info = netInfo(v);
  return h("span", { class: "pill", title: info.desc || (ROLES[info.role] || {}).desc || "" }, h("span", { class: "swatch", style: `background:${info.color}` }), info.label);
}

function toast(msg, bad = false) {
  if (bad && msg === RESTART_NOTE) return;   // the restart note says it already
  const t = h("div", { class: "toast" + (bad ? " bad" : "") }, msg);
  $("#toasts").append(t);
  setTimeout(() => t.remove(), bad ? 7000 : 3500);
}

/* ------------------------------------------------------------- theming */
const THEME_KEY = "shell:style";   // Cockpit and Photosphere share the same preference
try {
  const previous = localStorage.getItem("photosphere-theme");
  if (previous === "light" || previous === "dark") localStorage.setItem(THEME_KEY, previous);
  localStorage.removeItem("photosphere-theme");
} catch (e) { /* storage blocked */ }
function isDark() {
  let style = "auto";
  try { style = localStorage.getItem(THEME_KEY) || "auto"; } catch (e) { /* storage blocked */ }
  return style === "dark" || (style === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
}
function applyTheme() {
  const dark = isDark();
  document.documentElement.classList.toggle("dark", dark);
  const b = document.getElementById("theme-btn");
  if (b) {
    b.title = b.ariaLabel = dark ? "Switch to light theme" : "Switch to dark theme";
    b.replaceChildren(s("svg", { viewBox: "0 0 24 24", width: 18, height: 18, fill: "none", stroke: "currentColor", "stroke-width": 2, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" },
      ...(dark ? [s("circle", { cx: 12, cy: 12, r: 4 }), s("path", { d: "M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" })]
        : [s("path", { d: "M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" })])));
  }
  document.dispatchEvent(new CustomEvent("helios-samples"));   // charts redraw
}
window.addEventListener("storage", applyTheme);
$("#theme-btn").addEventListener("click", () => {
  try { localStorage.setItem(THEME_KEY, isDark() ? "light" : "dark"); } catch (e) { /* storage blocked */ }
  applyTheme();
});
applyTheme();
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyTheme);

/* ---------------------------------------------------------------- backend */
// cockpit.spawn() returns Cockpit's own promise, which doesn't turn exceptions in
// .then()/.catch() handlers into rejections: it rethrows them from a timer, so
// they reach window.onerror and Cockpit shows its red "Oops". Wrap every spawn in
// a native Promise before any handler is attached.
function spawn(argv, opts, input) {
  const proc = cockpit.spawn(argv, opts);
  if (input !== undefined) proc.input(input);
  return new Promise((resolve, reject) => proc.then(out => resolve(out), (ex, output) => reject(Object.assign({}, ex, { message: ex?.message, heliosOutput: output }))));
}

// Cockpit problems and signals that mean a router service went away under us
// (an update or Apply restarted it), not that the request itself was wrong
const RESTART_PROBLEMS = new Set(["disconnected", "terminated", "not-found"]);
const RESTART_SIGNALS = new Set(["TERM", "KILL", "HUP", "PIPE"]);
const RESTART_NOTE = "Router services restarted, refreshing…";
function isRestartFailure(ex) {
  return !!ex && typeof ex === "object" &&
    (ex.helios_restart === true || RESTART_PROBLEMS.has(ex.problem) || RESTART_SIGNALS.has(String(ex.exit_signal).replace(/^SIG/, "")));
}
const failureCode = ex => ex.problem || (ex.exit_signal ? `signal ${ex.exit_signal}` : "unknown");

// Runs helios-ctl (via helios-admin when signed in) and returns its raw output;
// rejects with Cockpit's ProcessError, problem code intact
function ctlRaw(input, args) {
  const run = (argv, opts) =>
    spawn(argv, { err: "message", ...opts }, input ?? "");   // always ends stdin: helios-admin reads it to the end
  // Exit 126 or no helper: not a Cockpit sign-in it will serve; use administrative access instead
  return run([ADMIN, ...args])
    .catch(ex => ex && (ex.exit_status === 126 || ex.problem === "not-found")
      ? run([CTL, ...args], { superuser: "require" }) : Promise.reject(ex));
}

function api(...args) { return apiInput(null, ...args); }
// Like api(), but feeds `input` to the command's stdin (keeps secrets out of argv / ps).
function apiInput(input, ...args) {
  return ctlRaw(input, args).then(out => {
    $("#access").hidden = true;
    const data = JSON.parse(out);
    if (!data.ok) throw Object.assign(new Error(data.error || "helios-ctl failed"), { lease: data.lease, confirm: data.confirm });
    return data;
  }, ex => {
    if (isRestartFailure(ex)) {
      backendRestarted(`helios-ctl ${args[0]}`, ex);
      // Callers show e.message; toast() drops this one, inline errors read sensibly
      throw Object.assign(new Error(RESTART_NOTE), { helios_restart: true, problem: ex.problem, exit_signal: ex.exit_signal });
    }
    if (ex && (ex.problem === "access-denied" || ex.problem === "not-authorized")) $("#access").hidden = false;
    let msg = ex && (ex.message || ex.problem) || String(ex);
    let details;
    for (const candidate of [ex?.heliosOutput, msg]) {
      try { const j = JSON.parse(candidate); if (j.error) { msg = j.error; details = j; break; } } catch (e) { /* not JSON */ }
    }
    if (!details && ex?.exit_status && (!msg || msg === "Unknown error"))
      msg = `helios-ctl ${args[0]} exited with status ${ex.exit_status}. Check the router journal for details.`;
    throw Object.assign(new Error(msg), { problem: ex && ex.problem, lease: details?.lease, confirm: details?.confirm });
  });
}
function systemctl(verb, unit) {
  return spawn(["systemctl", verb, unit], { superuser: "require", err: "message" });
}

/* After a backend restart: say so quietly, wait until helios-ctl answers again,
 * then reload this frame (Cockpit's shell and its connection stay as they are). */
const RESTART_WAIT_MS = 90000;
let restartRecovery = null;
function backendRestarted(call, ex) {
  // A record of what failed and how, to match against the journal
  console.warn(`Photosphere: ${call} failed (${failureCode(ex)}): a router service restarted; refreshing when it answers`);
  if (restartRecovery) return;
  const note = $("#restart-note");
  const text = h("span", {}, RESTART_NOTE);
  note.replaceChildren(text);
  note.hidden = false;
  const started = Date.now();
  let delay = 500, gaveUp = false;
  restartRecovery = { started };
  const attempt = () => ctlRaw(null, ["pending"]).then(out => {
    if (!JSON.parse(out).ok) throw new Error("helios-ctl not ready");
    console.info(`Photosphere: router services answer again after ${Math.round((Date.now() - started) / 1000)} s; reloading`);
    location.reload();
  }).catch(e => {
    if (!gaveUp && Date.now() - started > RESTART_WAIT_MS) {
      gaveUp = true;
      console.warn(`Photosphere: router services still not answering (${e && (e.problem || e.message)})`);
      text.textContent = "Router services haven't come back yet.";
      note.append(h("button", { class: "btn btn-secondary btn-sm", onclick: () => location.reload() }, "Reload now"));
    }
    delay = Math.min(delay * 2, gaveUp ? 15000 : 5000);
    setTimeout(attempt, delay);
  });
  setTimeout(attempt, delay);
}
// Safety net: a restart failure nobody caught recovers the same way. Anything
// else stays an unhandled rejection, so real bugs still show in the console.
window.addEventListener("unhandledrejection", ev => {
  const reason = ev.reason;
  if (!isRestartFailure(reason)) return;
  ev.preventDefault();
  backendRestarted("an unhandled call", reason);
});

/* ------------------------------------------------- live traffic sampling */
const samples = {};          // iface → [{t, down, up}] in bits/s, user's perspective
let lastCounters = null;
const HISTORY = 90;          // 3 minutes at 2 s
function dirOf(iface, rx, tx) {
  // WAN: rx is download. LAN/VLAN: the router transmits what devices download.
  return iface === "wan" ? { down: rx, up: tx } : { down: tx, up: rx };
}
function sampleCounters() {
  return api("counters").then(c => {
    if (lastCounters) {
      const dt = c.t - lastCounters.t;
      if (dt > 0) {
        for (const [i, v] of Object.entries(c.ifaces)) {
          const p = lastCounters.ifaces[i];
          if (!p) continue;
          const rx = Math.max(0, (v.rx - p.rx) * 8 / dt), tx = Math.max(0, (v.tx - p.tx) * 8 / dt);
          const arr = samples[i] || (samples[i] = []);
          arr.push({ t: c.t, ...dirOf(i, rx, tx) });
          if (arr.length > HISTORY) arr.shift();
        }
      }
    }
    lastCounters = c;
    document.dispatchEvent(new CustomEvent("helios-samples"));
  }).catch(() => {});
}
setInterval(sampleCounters, 2000);
sampleCounters();

/* ---------------------------------------------------------------- charts */
const tooltip = () => $("#tooltip");
function showTip(ev, head, rows) {
  const tt = tooltip();
  tt.replaceChildren(h("div", { class: "tt-head" }, head),
    ...rows.map(r => h("div", { class: "tt-row" },
      h("span", {}, h("i", { class: "swatch", style: `background:${r.color}` }), r.label), h("strong", {}, r.value))));
  tt.hidden = false;
  const pad = 14, w = tt.offsetWidth, hgt = tt.offsetHeight;
  let x = ev.clientX + pad, y = ev.clientY + pad;
  if (x + w > innerWidth - 8) x = ev.clientX - w - pad;
  if (y + hgt > innerHeight - 8) y = ev.clientY - hgt - pad;
  tt.style.left = x + "px"; tt.style.top = y + "px";
}
function hideTip() { tooltip().hidden = true; }

function niceMax(v) {
  if (!v || v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/* Live line chart: two series (download/upload), crosshair + tooltip, end labels */
function lineChart(host, data, { height = 220, fmt = fmtRate } = {}) {
  const W = Math.max(320, host.clientWidth || 600), H = height;
  const m = { l: 58, r: 96, t: 10, b: 26 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const series = [
    { key: "down", label: "Download", color: "var(--rx)" },
    { key: "up", label: "Upload", color: "var(--tx)" },
  ];
  const svg = s("svg", { class: "chart", viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img",
    "aria-label": "Live throughput chart" });
  if (data.length < 2) {
    svg.append(s("text", { x: W / 2, y: H / 2, "text-anchor": "middle", class: "tick" }, "Collecting samples…"));
    host.replaceChildren(svg);
    return;
  }
  const t0 = data[0].t, t1 = data[data.length - 1].t;
  const span = Math.max(t1 - t0, 1);
  const ymax = niceMax(Math.max(...data.map(d => Math.max(d.down, d.up))) * 1.1);
  const x = t => m.l + (t - t0) / span * iw;
  const y = v => m.t + ih - v / ymax * ih;
  for (let i = 0; i <= 4; i++) {
    const v = ymax * i / 4, yy = y(v);
    svg.append(s("line", { class: i === 0 ? "baseline" : "gridline", x1: m.l, x2: m.l + iw, y1: yy, y2: yy }));
    svg.append(s("text", { class: "tick", x: m.l - 8, y: yy + 4, "text-anchor": "end" }, fmt(v)));
  }
  for (const sec of [0, 30, 60, 90, 120, 150, 180]) {
    const tt = t1 - sec;
    if (tt < t0) break;
    svg.append(s("text", { class: "tick", x: x(tt), y: H - 6, "text-anchor": "middle" }, sec === 0 ? "now" : `-${sec}s`));
  }
  const ends = [];
  for (const se of series) {
    const pts = data.map(d => `${x(d.t).toFixed(1)},${y(d[se.key]).toFixed(1)}`);
    svg.append(s("path", { class: "area", fill: se.color,
      d: `M${x(t0)},${y(0)} L${pts.join(" L")} L${x(t1)},${y(0)} Z` }));
    svg.append(s("path", { class: "line", stroke: se.color, d: "M" + pts.join(" L") }));
    const last = data[data.length - 1][se.key];
    ends.push({ se, yy: y(last), v: last });
  }
  // direct end labels, nudged apart so they never collide
  ends.sort((a, b) => a.yy - b.yy);
  if (ends.length === 2 && ends[1].yy - ends[0].yy < 16) { const mid = (ends[0].yy + ends[1].yy) / 2; ends[0].yy = mid - 8; ends[1].yy = mid + 8; }
  for (const e of ends) {
    svg.append(s("circle", { class: "marker", cx: x(t1), cy: y(e.v), r: 4, fill: e.se.color }));
    svg.append(s("text", { class: "endlabel", x: x(t1) + 10, y: e.yy + 4 }, `${e.se.key === "down" ? "↓" : "↑"} ${fmt(e.v)}`));
  }
  // crosshair
  const cross = s("line", { class: "crosshair", y1: m.t, y2: m.t + ih, visibility: "hidden" });
  const dots = series.map(se => s("circle", { class: "marker", r: 4, fill: se.color, visibility: "hidden" }));
  svg.append(cross, ...dots);
  const hit = s("rect", { x: m.l, y: m.t, width: iw, height: ih, fill: "transparent" });
  hit.addEventListener("pointermove", ev => {
    const r = svg.getBoundingClientRect();
    const px = (ev.clientX - r.left) * (W / r.width);
    const tt = t0 + (px - m.l) / iw * span;
    let best = data[0];
    for (const d of data) if (Math.abs(d.t - tt) < Math.abs(best.t - tt)) best = d;
    const cx = x(best.t);
    cross.setAttribute("x1", cx); cross.setAttribute("x2", cx); cross.setAttribute("visibility", "visible");
    series.forEach((se, i) => { dots[i].setAttribute("cx", cx); dots[i].setAttribute("cy", y(best[se.key])); dots[i].setAttribute("visibility", "visible"); });
    showTip(ev, `${Math.round(t1 - best.t)}s ago`, series.map(se => ({ label: se.label, color: se.color, value: fmt(best[se.key]) })));
  });
  hit.addEventListener("pointerleave", () => { cross.setAttribute("visibility", "hidden"); dots.forEach(d => d.setAttribute("visibility", "hidden")); hideTip(); });
  svg.append(hit);
  host.replaceChildren(svg);
}

/* Grouped bars (download/upload per day) with rounded data-ends and per-bar tooltips */
function barChart(host, days, { height = 220 } = {}) {
  const W = Math.max(320, host.clientWidth || 600), H = height;
  const m = { l: 58, r: 12, t: 10, b: 28 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const svg = s("svg", { class: "chart", viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img", "aria-label": "Daily traffic" });
  if (!days.length) { host.replaceChildren(h("div", { class: "empty" }, "No daily totals yet.")); return; }
  const ymax = niceMax(Math.max(...days.map(d => Math.max(d.down, d.up))) * 1.05);
  const y = v => m.t + ih - v / ymax * ih;
  for (let i = 0; i <= 4; i++) {
    const v = ymax * i / 4;
    svg.append(s("line", { class: i === 0 ? "baseline" : "gridline", x1: m.l, x2: m.l + iw, y1: y(v), y2: y(v) }));
    svg.append(s("text", { class: "tick", x: m.l - 8, y: y(v) + 4, "text-anchor": "end" }, fmtBytes(v)));
  }
  const slot = iw / days.length, gap = 2, bw = Math.min(18, (slot * 0.7 - gap) / 2);
  const barPath = (x0, v) => {
    const top = y(v), base = y(0), r = Math.min(4, bw / 2, base - top);
    if (base - top < 0.5) return "";
    return `M${x0},${base} V${top + r} Q${x0},${top} ${x0 + r},${top} H${x0 + bw - r} Q${x0 + bw},${top} ${x0 + bw},${top + r} V${base} Z`;
  };
  days.forEach((d, i) => {
    const cx = m.l + slot * i + slot / 2;
    const x0 = cx - bw - gap / 2, x1 = cx + gap / 2;
    const rows = [{ label: "Download", color: "var(--rx)", value: fmtBytes(d.down) }, { label: "Upload", color: "var(--tx)", value: fmtBytes(d.up) }];
    for (const [xx, v, c] of [[x0, d.down, "var(--rx)"], [x1, d.up, "var(--tx)"]]) {
      const p = barPath(xx, v);
      if (p) svg.append(s("path", { class: "bar", d: p, fill: c }));
    }
    const hit = s("rect", { x: m.l + slot * i, y: m.t, width: slot, height: ih, fill: "transparent", tabindex: 0 });
    hit.addEventListener("pointermove", ev => showTip(ev, d.label, rows));
    hit.addEventListener("pointerleave", hideTip);
    svg.append(hit);
    if (days.length <= 16 || i % 2 === 0)
      svg.append(s("text", { class: "tick", x: cx, y: H - 8, "text-anchor": "middle" }, d.short));
  });
  host.replaceChildren(svg);
}

function legend(items) {
  return h("div", { class: "legend" }, items.map(([label, color]) => h("span", {}, h("i", { class: "ln", style: `background:${color}` }), label)));
}

/* ------------------------------------------------------------ pending bar */
let pendingState = { dirty: false, changes: [], apply: {} };
let pendingOpen = false;   // the full pending list, opened from the header pill
function refreshPending() {
  return api("pending").then(p => {
    pendingState = p;
    const bar = $("#pending"), pill = $("#head-pending");
    pill.hidden = $("#head-apply").hidden = !p.dirty;
    $("#head-pending-count").textContent = p.changes.length;
    if (!p.dirty) pendingOpen = false;
    bar.hidden = !p.dirty || !pendingOpen;
    pill.setAttribute("aria-expanded", String(!bar.hidden));
    $("#pending-title").textContent = p.changes.length === 1 ? "1 pending change" : `${p.changes.length} pending changes`;
    const items = p.changes.slice(0, 6).map(c => h("li", {}, c));
    if (p.changes.length > 6) items.push(h("li", { class: "muted" }, `…and ${p.changes.length - 6} more`));
    $("#pending-list").replaceChildren(...items);
    const st = (p.apply || {}).state;
    // A release upgrade takes long and has no countdown: it lives on its card, not in a dialog
    if ((st === "running" || st === "confirm") && p.apply.kind !== "release" && !$("#apply-modal")) openApplyModal();
  }).catch(() => {});
}
setInterval(refreshPending, 5000);
// The header pill opens the full list (with Discard); Apply sits next to it
$("#head-pending").addEventListener("click", () => {
  pendingOpen = !pendingOpen;
  $("#pending").hidden = !pendingOpen;
  $("#head-pending").setAttribute("aria-expanded", String(pendingOpen));
});
$("#head-apply").addEventListener("click", () => $("#pending-apply").click());
$("#pending-discard").addEventListener("click", () => {
  confirmDialog("Discard pending changes?", "Your edits since the last apply are thrown away. Nothing on the router changes.",
    "Discard", true).then(ok => ok && api("discard").then(() => { toast("Pending changes discarded"); refreshPending(); rerender(); }).catch(e => toast(e.message, true)));
});
$("#pending-apply").addEventListener("click", () => {
  api("apply-start").then(() => openApplyModal()).catch(e => {
    if (e.lease) portForwardConflictDialog(e.message, e.lease);
    else toast(e.message, true);
  });
});

/* ---------------------------------------------------------------- modals */
function modal({ title, body, foot, wide = false, id = null, onClose = null }) {
  const close = () => { root.remove(); if (onClose) onClose(); };
  const root = h("div", { class: "backdrop", id },
    h("div", { class: "modal" + (wide ? " wide" : ""), role: "dialog", "aria-modal": "true", "aria-label": title },
      h("div", { class: "modal-head" }, h("h2", {}, title)),
      h("div", { class: "modal-body" }, body),
      h("div", { class: "modal-foot" }, foot(close))));
  $("#modal-root").append(root);
  return { root, close };
}
function confirmDialog(title, text, okLabel, danger = false) {
  return new Promise(resolve => {
    modal({
      title, body: h("p", {}, text),
      foot: close => [
        h("button", { class: "btn " + (danger ? "btn-danger" : "btn-primary"), onclick: () => { close(); resolve(true); } }, okLabel),
        h("button", { class: "btn btn-link", onclick: () => { close(); resolve(false); } }, "Cancel"),
      ],
    });
  });
}

/* Apply flow (LuCI-style): run → confirm within the countdown → or auto-rollback */
function openApplyModal() {
  const status = h("div", {});
  const logEl = h("pre", { class: "log" });
  const footBox = h("div", { style: "display:contents" });
  let timer = null;
  const m = modal({
    id: "apply-modal", wide: true, title: "Applying changes",
    body: [status, logEl], foot: () => footBox,
    onClose: () => clearInterval(timer),
  });
  const setFoot = (...btns) => footBox.replaceChildren(...btns);
  const done = () => { clearInterval(timer); m.close(); refreshPending(); rerender(); };
  const poll = () => api("apply-status").then(r => {
    const st = r.apply || {};
    const update = st.kind === "update";
    const title = update ? "Updating HeliOS" : "Applying changes";
    m.root.querySelector("h2").textContent = title;
    m.root.querySelector(".modal").setAttribute("aria-label", title);
    logEl.textContent = (r.log || []).filter(line => line !== r.expectedDirtyWarning).join("\n");
    logEl.scrollTop = logEl.scrollHeight;
    if (st.state === "running") {
      status.replaceChildren(h("div", {}, update
        ? "Building and starting the new HeliOS. The router keeps booting the version it had until you confirm. This can take several minutes."
        : "Rebuilding the router with your changes. This usually takes under a minute."),
        h("ul", { class: "small" }, (st.changes || []).map(c => h("li", {}, c))), h("div", { class: "progress" }, h("i")));
      setFoot(h("span", { class: "muted small" }, "You can close this page — the rebuild keeps running."));
    } else if (st.state === "confirm") {
      const left = st.remaining ?? Math.max(0, (st.deadline || 0) - Date.now() / 1000);
      status.replaceChildren(
        statusEl("ok", update ? "The update is live." : "Changes are live."),
        h("div", { class: "countdown" },
          h("div", { class: "big" }, `${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, "0")}`),
          h("div", {}, h("strong", {}, update ? "Keep this update?" : "Keep these changes?"),
            h("div", { class: "small" }, update
              ? "Check that the internet and your devices work. If you don't confirm, the router goes back to the HeliOS it had; a restart does too."
              : "If you don't confirm, the router rolls back on its own — so a change that cuts you off fixes itself."))));
      setFoot(
        h("button", { class: "btn btn-primary", onclick: () => api("confirm").then(() => { toast(update ? "Update kept: it's now what the router boots" : "Changes kept and saved to history"); done(); }).catch(e => toast(e.message, true)) }, update ? "Keep update" : "Keep changes"),
        h("button", { class: "btn btn-link", onclick: () => api("rollback").then(() => { toast("Rolled back"); }).catch(e => toast(e.message, true)) }, "Revert now"));
    } else if (st.state === "failed") {
      status.replaceChildren(h("div", { class: "alert alert-bad" }, h("strong", {}, update ? "The update failed. " : "The rebuild failed. "),
        update ? "Nothing on the router changed: it keeps the HeliOS it had. The log below says why."
          : "Nothing on the router changed. Your edits are still pending — fix them or discard them."));
      setFoot(h("button", { class: "btn btn-secondary", onclick: () => api("apply-dismiss").then(done).catch(e => toast(e.message, true)) }, "Close"));
      clearInterval(timer);
    } else if (st.state === "rolledback") {
      status.replaceChildren(h("div", { class: "alert alert-warn" }, h("strong", {}, "Rolled back. "), st.message || ""));
      setFoot(h("button", { class: "btn btn-secondary", onclick: () => api("apply-dismiss").then(done).catch(e => toast(e.message, true)) }, "Close"));
      clearInterval(timer);
    } else if (st.state === "done") {
      done();
    }
  }).catch(() => status.replaceChildren(statusEl("warn", "Lost contact with the router — retrying…")));
  timer = setInterval(poll, 1000);
  poll();
}

/* ------------------------------------------------------------------ views */
let viewTimers = [];
let viewListeners = [];
function every(ms, fn) { viewTimers.push(setInterval(fn, ms)); }
function onSamples(fn) { document.addEventListener("helios-samples", fn); viewListeners.push(fn); }
function cleanupView() {
  viewTimers.forEach(clearInterval); viewTimers = [];
  viewListeners.forEach(fn => document.removeEventListener("helios-samples", fn)); viewListeners = [];
  hideTip();
}
const card = (title, right, ...body) => h("section", { class: "card" },
  h("div", { class: "card-head" }, h("h2", {}, title), right ? h("div", { class: "right" }, right) : null),
  h("div", { class: "card-body" }, body));

/* ----------------------------------------------------------- Overview */
// Shown only when AdGuard reports a failing upstream; an empty box otherwise
function dnsHealthBanner(r) {
  if (!r || !r.checked || !r.failing) return "";
  const all = r.failing >= r.total;
  return h("div", { class: `alert ${all ? "alert-bad" : "alert-warn"}`, role: "status", id: "dns-health", style: "margin-bottom:16px" },
    h("strong", {}, all ? "DNS upstreams are failing. " : `${r.failing} of ${r.total} DNS upstreams failing. `),
    all ? "AdGuard can't reach any of its upstream resolvers, so lookups fail on every network that uses it. "
      : r.mode === "parallel" ? "AdGuard still answers from the others. " : "Lookups that go to it fail or wait. ",
    "Change them in the AdGuard dashboard (Settings → DNS settings).",
    h("ul", { class: "small" }, ...r.upstreams.filter(u => !u.ok).map(u =>
      h("li", {}, h("span", { class: "mono" }, u.upstream), ": ", u.error || "no answer"))));
}

function viewOverview(root) {
  const tiles = h("div", { class: "tiles" });
  const left = h("div", { class: "grid" }), right = h("div", { class: "grid" });
  // The Updates card keeps its own box, so a status refresh doesn't replace its buttons
  const updBox = h("div", { hidden: true }), rightLive = h("div", { class: "grid" });
  right.append(updBox, rightLive);
  const rebootBox = h("div"), releaseBox = h("div"), dnsBox = h("div"), keyBox = h("div");
  root.append(rebootBox, releaseBox, dnsBox, keyBox, tiles, h("div", { class: "grid g-2" }, left, right));
  const drawReboot = () => api("reboot-status").then(r => rebootBox.replaceChildren(rebootBanner(r))).catch(() => {});
  drawReboot();
  // AdGuard tests its own upstreams (real DNS queries), so check on load and every five minutes
  const drawDns = () => api("dns-health").then(r => dnsBox.replaceChildren(dnsHealthBanner(r))).catch(() => {});
  drawDns();
  every(300000, drawDns);
  const drawKeys = () => api("key-upgrades").then(r => keyBox.replaceChildren(keyUpgradeBanner(r, drawKeys))).catch(() => {});
  drawKeys();
  const liveDown = h("span"), liveUp = h("span");
  let lastSt = null, upsInfo = null;      // upsInfo: {device, info} once `hardware` reports a UPS
  let load = () => Promise.resolve();
  // Built once, so a re-render (UPS tile) doesn't wipe a half-pasted key
  const tsLogin = tailscaleLoginForm(() => load());

  const tile = (label, value, foot, sw) => h("div", { class: "tile" },
    h("div", { class: "label" }, sw ? h("i", { class: "swatch", style: `background:${sw}` }) : null, label),
    h("div", { class: "value" }, value), h("div", { class: "foot" }, foot));

  const render = st => {
    lastSt = st;
    $("#head-title").textContent = `HeliOS on ${st.hostname}`; $("#head-sub").textContent = `Up ${fmtDur(st.uptime)}`; document.title = `HeliOS on ${st.hostname}`;
    const tb = $("#tab-new"); tb.hidden = !st.devices.new; tb.textContent = st.devices.new; syncTabMenu();
    const up = st.uplink.state === "up";
    const online = st.vlans.reduce((a, v) => a + v.clients, 0);
    tiles.replaceChildren(
      tile("Internet", statusEl(up ? "ok" : st.uplink.state === "down" ? "bad" : "warn", up ? "Online" : st.uplink.state === "down" ? "Offline" : "Unknown"),
        st.uplink.since ? `${up ? "for" : "since"} ${fmtDur(Date.now() / 1000 - st.uplink.since)}` : ""),
      tile("Devices", h("span", {}, String(online), h("small", {}, `on ${st.vlans.filter(v => v.clients).length} VLANs`)),
        st.devices.new ? h("span", {}, h("span", { class: "badge new" }, `${st.devices.new} new`), " waiting to be named") : `${st.devices.named} named`),
      tile("Download now", liveDown, st.qos.enabled ? `QoS cap ${fmtRate(parseRate(st.qos.down))}` : "QoS off", "var(--rx)"),
      tile("Upload now", liveUp, st.qos.enabled ? `QoS cap ${fmtRate(parseRate(st.qos.up))}` : "QoS off", "var(--tx)"),
      tile("Outages (24 h)", String(st.uplink.outages_24h),
        st.uplink.last_outage ? `last: ${fmtAgo(st.uplink.last_outage.up_at)}, ${fmtDur(st.uplink.last_outage.duration)}` : "none recorded"),
      upsInfo ? (() => { const s = upsState(upsInfo.info), i = upsInfo.info;
        return h("a", { class: "tile", href: "#hardware", style: "color:inherit;text-decoration:none" },
          h("div", { class: "label" }, "UPS"), h("div", { class: "value", style: "font-size:17px;line-height:2.2;white-space:nowrap" }, statusEl(s.kind, s.text)),
          h("div", { class: "foot" }, i.charge === null || i.charge === undefined ? upsInfo.device.label : `${i.charge}% · ${fmtMin(i.runtime)} left`)); })() : null);
    // replaceChildren() would print a missing UPS tile as the text "null"
    for (const n of [...tiles.childNodes]) if (n.nodeType === 3 && n.textContent === "null") n.remove();
    tiles.classList.toggle("n6", !!upsInfo);

    const wan = st.wan;
    left.replaceChildren(
      card("Internet", h("a", { href: "#traffic" }, "Live traffic →"), h("dl", { class: "kv" },
        h("dt", {}, "Status"), h("dd", {}, statusEl(wan.up ? "ok" : "bad", wan.up ? "Link up" : "Link down")),
        h("dt", {}, "IPv4"), h("dd", { class: "mono" }, wan.ipv4 || "—"),
        h("dt", {}, "IPv6"), h("dd", { class: "mono" }, wan.ipv6 || "—"),
        h("dt", {}, "Gateway"), h("dd", { class: "mono" }, wan.gateway || "—"),
        h("dt", {}, "Last outage"), h("dd", {}, st.uplink.last_outage
          ? `${fmtTime(st.uplink.last_outage.down_at)} · ${fmtDur(st.uplink.last_outage.duration)}` : "None recorded"),
        h("dt", {}, "UPnP"), h("dd", {}, h("a", { href: "#firewall/forwarding" },
          st.upnp.enabled ? `${st.upnp.mappings} open port${st.upnp.mappings === 1 ? "" : "s"}` : "Off")))),
      card("System", null,
        h("dl", { class: "kv" },
          h("dt", {}, "Uptime"), h("dd", {}, fmtDur(st.uptime)),
          h("dt", {}, "Load"), h("dd", { class: "num" }, st.load.map(x => x.toFixed(2)).join("  ")),
          h("dt", {}, "Memory"), h("dd", {}, `${fmtBytes(st.memory.used)} of ${fmtBytes(st.memory.total)}`)),
        h("div", { class: "meter", style: "margin-top:10px" }, h("i", { style: `width:${(st.memory.used / st.memory.total * 100).toFixed(0)}%` }))),
    );
    const svc = st.services.filter(x => x.loaded || x.active !== "inactive");
    const bad = svc.filter(x => x.active === "failed").length;
    rightLive.replaceChildren(
      card("Services", bad ? statusEl("bad", `${bad} failed`) : statusEl("ok", "All running"),
        h("ul", { class: "list" }, svc.map(x => {
          const kind = x.active === "active" || x.idle ? "ok" : x.active === "failed" ? "bad" : "warn";
          return h("li", {},
            h("span", { class: "lhs" }, h("span", { class: `dot ${kind}` }), h("span", {}, x.label), h("span", { class: "muted small" }, x.sub || x.active)),
            h("button", { class: "btn btn-plain btn-sm", title: `Restart ${x.unit}`,
              onclick: () => systemctl("restart", x.unit).then(() => toast(`Restarted ${x.label}`), e => toast(e.message, true)) }, "Restart"));
        }))),
      adminTailscaleCard(st.tailscale, tsLogin),
    );
    updateRates();
  };
  const updateRates = () => {
    const d = samples.wan || [];
    const last = d[d.length - 1];
    const set = (el, v) => { const [n, u] = rateParts(v); el.replaceChildren(n, h("small", {}, u)); };
    set(liveDown, last ? last.down : null); set(liveUp, last ? last.up : null);
  };
  load = () => api("status").then(render).catch(e => root.replaceChildren(h("div", { class: "alert alert-bad" }, e.message)));
  root.append(h("div", { class: "loading" }, "Loading…"));
  load().then(() => root.querySelector(".loading")?.remove());
  // One extra call on load: show a UPS tile if a UPS is set up. Failures are ignored.
  api("hardware").then(hw => {
    const dev = (hw.devices || []).find(d => d.kind === "ups");
    if (!dev || !root.isConnected) return;
    upsInfo = { device: dev, info: (hw.ups || {})[dev.id] || {} };
    if (lastSt) render(lastSt);
  }).catch(() => {});
  every(10000, load);
  onSamples(updateRates);
  mountUpdatesSummary(updBox, releaseBox);
}

// Overview: running version and whether an update waits; the rest is on System → Updates
function mountUpdatesSummary(box, releaseBox) {
  let shown = "", timer = null;
  const err = hwErr();
  const load = () => api("update-status").then(r => {
    if (!box.isConnected) return;
    box.hidden = !r.supported;
    if (!r.supported) return box.replaceChildren();
    const run = r.checkRun || {}, checking = run.state === "running";
    const busy = applyBusy();
    clearTimeout(timer);
    if (checking) timer = setTimeout(() => { if (box.isConnected) load(); }, 1500);
    releaseBox.replaceChildren(releaseBanner(r.release));
    const key = JSON.stringify([r.current, r.available, r.blocked, r.checked, run.state, busy, pendingState.dirty]);
    if (key === shown) return;
    shown = key;
    const check = ev => { err.hidden = true; ev.target.disabled = true;
      api("update-check-start").then(load).catch(e => { hwShowErr(err, e); ev.target.disabled = false; }); };
    box.replaceChildren(card("Updates", r.available ? statusEl("warn", "Update available") : r.checked ? statusEl("ok", "Up to date") : null,
      h("dl", { class: "kv" }, h("dt", {}, "Running"), h("dd", { class: "mono" }, updateVersion(r.current)),
        r.available ? [h("dt", {}, "Available"), h("dd", { class: "mono" }, updateVersion(r.available))] : null,
        h("dt", {}, "Last checked"), h("dd", {}, r.checked ? fmtAgo(r.checked) : "Never")),
      run.state === "failed" ? h("div", { class: "alert alert-bad small" }, "The last check failed. The log is on the Updates page.") : null,
      err,
      pendingState.dirty && r.available ? h("div", { class: "alert alert-warn small" }, "Apply or discard the pending changes before installing an update.") : null,
      h("div", { class: "card-actions" },
        r.available && !r.blocked ? h("button", { class: "btn btn-primary btn-sm", disabled: busy || checking || pendingState.dirty, onclick: () => installUpdate(r, err) }, "Install update") : null,
        h("button", { class: "btn btn-secondary btn-sm", disabled: busy || checking, onclick: check }, checking ? "Checking…" : "Check for updates"),
        h("a", { class: "small", href: "#updates" }, r.available ? "What's new →" : "All update details →"))));
  }).catch(() => {});
  load();
  every(10000, load);
}

/* ------------------------------------------------------------ Devices */
const devFilter = { vlan: "all", onlyNew: false, q: "" };
// Who made a device, from the router's offline OUI table (MACs never leave the router).
// A randomised (private) Wi-Fi address has no maker to look up.
// IPv6 neighbours (global first, then link-local): two shown, the rest in a tooltip
const deviceIpv6Lines = d => {
  const all = d.ipv6 || [];
  const lines = all.slice(0, 2).map(a => h("div", { class: "small ipv6", title: a.toLowerCase().startsWith("fe80:") ? "IPv6 link-local" : "IPv6" }, a));
  if (all.length > 2) lines.push(h("div", { class: "muted small", title: all.slice(2).join("\n") }, `+${all.length - 2} more IPv6`));
  return lines;
};
const deviceMaker = d => d.private ? "Private Wi-Fi address" : d.vendor || "";
// A name suggestion for an unnamed device, from what it calls itself or who made it ("Samsung Electronics" → samsung)
const deviceNameHint = d => {
  const slug = x => String(x || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
  return slug(d.hostname) || (d.private ? "" : slug(String(d.vendor || "").split(/[\s,.]+/)[0]));
};
function wifiEnrollment(d, reload) {
  const rows = d.wifiAssignment.identities;
  const choose = identity => {
    dialog.close();
    const cert = h("textarea", { rows: 8, style: "width:100%", placeholder: "-----BEGIN CERTIFICATE-----" });
    const err = hwErr();
    modal({ title: "Enroll " + identity.id, body: [
      h("p", {}, "Paste the public client certificate issued by your dedicated EAP CA. Never enter a private key. This identity must already have an independent site grant."), err, cert
    ], foot: close => [
      h("button", { class: "btn btn-primary", onclick: () => apiInput(cert.value, "radius-enroll", identity.id).then(() => { close(); reload(); }).catch(e => hwShowErr(err, e)) }, "Enroll certificate"),
      h("button", { class: "btn btn-link", onclick: close }, "Cancel")
    ] });
  };
  const dialog = modal({ title: "Wi-Fi identities — " + d.name, body: [
    h("p", {}, "Network grants are configured independently by the owner. Enrollment does not prove AP forwarding."),
    ...rows.map(identity => h("div", { class: "hw-dev" }, h("strong", {}, identity.id), " ", h("span", { class: "badge" }, identity.status),
      identity.status === "not enrolled" ? h("button", { class: "btn btn-secondary btn-sm", onclick: () => choose(identity) }, "Enroll") :
      identity.status === "enrolled" ? h("button", { class: "btn btn-link btn-sm", onclick: () => confirmDialog("Permanently revoke identity?", "The certificate will be rejected on reauthentication. Configuration rollback cannot undo revocation.", "Revoke", true).then(ok => ok && api("radius-revoke", identity.id).then(() => { dialog.close(); reload(); })).catch(e => toast(e.message, true)) }, "Revoke") : null))
  ], foot: close => [h("button", { class: "btn btn-secondary", onclick: close }, "Close")] });
}
function viewDevices(root) {
  const body = h("tbody");
  const chipsBox = h("div", { class: "chips" });
  const search = h("input", { type: "search", placeholder: "Search name, IP, MAC, maker…", value: devFilter.q,
    oninput: ev => { devFilter.q = ev.target.value.toLowerCase(); draw(); } });
  const newToggle = h("label", { class: "switch" }, h("input", { type: "checkbox", checked: devFilter.onlyNew,
    onchange: ev => { devFilter.onlyNew = ev.target.checked; draw(); } }), "New only");
  const countEl = h("span", { class: "muted small" });
  const restrictBox = h("div");
  // Shown while Printing has no page here (service off and no printers): see syncPrintingHint
  const printingHint = h("p", { class: "muted small", id: "printing-hint" }, "Want to share a printer? Turn on the print server under ",
    h("a", { href: "#services" }, "System → Services"), " (Advanced).");
  printingHint.hidden = !printingHintWanted();
  let devices = [];
  let firewallGroups = [], mediaMigrated = false;
  let dns = {};
  const shownName = d => d.known ? d.name : d.hostname || d.vendor || "Unknown device";
  const groupList = d => (d.groups || []).map(id => firewallGroups.find(g => g.id === id)?.name || id);
  const sorter = sortableTable("devices", [
    { id: "name", label: "Device name", value: shownName },
    { id: "maker", label: "Maker", value: d => d.private ? "" : d.vendor },
    { id: "network", label: "Network", value: d => { const i = NETWORKS.findIndex(n => n.name === (d.lease_vlan || d.vlan)); return i < 0 ? null : i; } },
    { id: "address", label: "Address", value: d => ipKey(d.current_ip || d.ip) },
    { id: "dns", label: "DNS Profile", value: d => deviceDnsTierLabel(dns, effectiveDeviceDnsTier(dns, d.vlan || d.lease_vlan, d.dnsTier)) },
    { id: "groups", label: "Firewall groups", value: d => groupList(d).join(", ") },
    // Online first, then whoever was seen most recently
    { id: "seen", label: "Seen", value: d => d.online ? -Infinity : d.lease_since ? -d.lease_since : null },
  ], () => draw());
  root.append(restrictBox, h("section", { class: "card" },
    h("div", { class: "toolbar" }, chipsBox, h("span", { class: "spacer" }), sorter.select("phone-only"), newToggle, search),
    h("div", { class: "table-wrap" }, h("table", { class: "devices-table" },
      h("thead", {}, h("tr", {}, h("th", { class: "pause-col", "aria-label": "Pause" }), sorter.th(["name", "maker"]), sorter.th("network"), sorter.th("address"),
        sorter.th("dns"), sorter.th("groups"), sorter.th("seen"), h("th", { class: "actions" }, ""))),
      body)),
    h("div", { class: "card-foot" }, countEl,
      h("span", { class: "muted small" }, "Name a device to give it a fixed IP and a ", h("span", { class: "mono" }, `name.${DOMAIN}`), " address."))), printingHint);

  const draw = () => {
    const advanced = advancedOn();
    const visibleNetworks = NETWORKS.filter(n => advanced || n.role !== "mgmt").map(n => n.name);
    const visibleDevices = devices.filter(d => advanced || (netInfo(d.vlan).role !== "mgmt" && netInfo(d.lease_vlan).role !== "mgmt"));
    if (devFilter.vlan !== "all" && !visibleNetworks.includes(devFilter.vlan)) devFilter.vlan = "all";
    const counts = { all: visibleDevices.length };
    for (const d of visibleDevices) { const v = d.lease_vlan || d.vlan; counts[v] = (counts[v] || 0) + 1; }
    chipsBox.replaceChildren(...["all", ...visibleNetworks].map(v => h("button", {
      class: "chip" + (devFilter.vlan === v ? " on" : ""), onclick: () => { devFilter.vlan = v; draw(); } },
    v === "all" ? null : h("i", { class: "swatch", style: `background:var(--v-${v});border-radius:50%` }),
    v === "all" ? "All" : netInfo(v).label, h("span", { class: "count" }, counts[v] || 0))));
    const rows = visibleDevices.filter(d => {
      const v = d.lease_vlan || d.vlan;
      if (devFilter.vlan !== "all" && v !== devFilter.vlan) return false;
      if (devFilter.onlyNew && d.known) return false;
      if (devFilter.q) {
        const hay = [d.name, d.hostname, d.current_ip, d.ip, ...(d.ipv6 || []), d.mac, d.notes, deviceMaker(d)].join(" ").toLowerCase();
        if (!hay.includes(devFilter.q)) return false;
      }
      return true;
    });
    countEl.textContent = `${rows.length} of ${visibleDevices.length} devices · ${visibleDevices.filter(d => d.online).length} online`;
    body.replaceChildren(...sorter.rows(rows).map(d => {
      const v = d.lease_vlan || d.vlan;
      const mismatch = d.known && d.lease_vlan && d.lease_vlan !== d.vlan;
      const dnsNetwork = d.vlan || v;
      const tier = effectiveDeviceDnsTier(dns, dnsNetwork, d.dnsTier);
      const dnsDetails = (d.dnsTier ? "Device override" : "Inherited") + (d.directDns === "block" ? " · Direct DNS blocked" : d.directDns === "block-encrypted" ? " · Direct DNS and DoT/DoQ blocked" : "");
      const groups = groupList(d);
      return h("tr", {},
        // Pause/resume: its own narrow column right before the name
        // Shows the current state (green ▶ running, red ❚❚ paused); a click switches it
        h("td", { class: "pause-col" }, d.known && netInfo(d.vlan).access.internet ? h("button", { class: "btn btn-icon " + (d.blocked ? "state-paused" : "state-running"),
          title: d.blocked ? `${d.name} is paused: click to give it its internet back` : `${d.name} has internet: click to pause it right now (no apply needed)`,
          "aria-label": d.blocked ? `${d.name} paused. Resume` : `${d.name} running. Pause`, "aria-pressed": d.blocked ? "true" : "false",
          onclick: ev => { ev.stopPropagation(); togglePause(d); } }) : null),
        h("td", {}, h("div", { style: "display:flex;gap:10px;align-items:center" },
          h("span", { class: "dot " + (d.blocked ? "bad" : d.online ? "ok" : "idle"), title: d.blocked ? "Paused" : d.online ? "Online" : "Offline" }),
          h("div", { class: "name-cell" },
            h("div", { class: "primary" }, d.known ? d.name : h("span", { class: "unnamed" }, d.hostname || d.vendor || "Unknown device"),
              !d.known ? h("span", { class: "badge new" }, "NEW") : null,
              d.blocked ? h("span", { class: "badge paused" }, "PAUSED") : null,
              d.restricted ? h("span", { class: "badge restricted", title: "Not named yet: filtered internet only, no other networks or admin pages. Name it and apply to lift this." }, "RESTRICTED") : null,
              d.media ? h("span", { class: "badge media", title: mediaMigrated ? "Existing casting target" : "Legacy media client and casting target" }, mediaMigrated ? "Casting" : "Media") : null,
              d.mediaServer ? h("span", { class: "badge media", title: "Serves media: " + describePorts(d.mediaServer) }, "Media server") : null),
            h("div", { class: "secondary" }, d.known ? (d.notes || d.hostname || "") : "Not named yet"),
            deviceMaker(d) && (d.known || d.hostname || d.private) ? h("div", { class: "secondary maker" + (d.private ? " muted" : ""), title: d.private
              ? "This device uses a randomised address, so its maker can't be looked up. Phones and laptops do this on Wi-Fi."
              : "Maker, looked up from the MAC address on the router (offline)" }, deviceMaker(d)) : null,
            h("div", { class: "secondary mono" }, d.mac),
            ...(d.wirelessAssociations || []).map(a => h("div", { class: "secondary" }, "Wi-Fi: " + a.ap + " / " + (a.ssid ? ssidShown(a.ssid) : a.interface) + " · " + fmtAgo(a.surveyedAt)) )))),
        h("td", { "data-label": "Network" }, vlanPill(v), mismatch ? h("div", { class: "small", style: "color:var(--warn)" }, `reserved on ${netInfo(d.vlan).label}`) : null,
          ...(d.wirelessAssociations || []).map(a => h("div", { class: "muted small" }, "SSID-level only · " + (a.observedBssVlan == null ? "BSS VLAN unknown" : "observed BSS VLAN " + a.observedBssVlan) + " · changing reservation does not move station")),
          d.wifiAssignment ? h("div", { class: "muted small" }, `Wi-Fi: ${d.wifiAssignment.status} · requested ${d.wifiAssignment.requested} · DHCP observation ${d.wifiAssignment.observed || "unknown"} (not AP verified)`,
            d.wifiAssignment.fallbackSsids.length ? h("div", {}, "Manual fallback (configured): " + d.wifiAssignment.fallbackSsids.join(", ")) : null) : null),
        h("td", { class: "mono", "data-label": "Address" }, d.current_ip || (d.ipv6 || []).length ? null : "—", d.current_ip ? h("div", {}, d.current_ip) : null,
          ...deviceIpv6Lines(d), d.known && d.ip ? h("div", { class: "muted small" }, d.ip === d.current_ip ? "fixed" : `fixed ${d.ip}`) : h("div", { class: "muted small" }, "DHCP")),
        h("td", { "data-label": "DNS" }, deviceDnsTierLabel(dns, tier), h("div", { class: "muted small" }, dnsDetails)),
        h("td", { "data-label": "Groups" }, groups.length
          ? h("span", { class: "chips device-groups" }, groups.map(name => h("span", { class: "badge media" }, name)))
          : h("span", { class: "muted" }, "—")),
        h("td", { class: "muted small", "data-label": "Seen" }, d.online ? "Now" : d.lease_since ? fmtAgo(d.lease_since) : "—"),
        h("td", { class: "actions" },
          firewallPolicy && d.known && d.ip && netInfo(d.vlan).role !== "mgmt" ? h("a", { class: "btn btn-link btn-sm", href: firewallDeviceLink(d.mac), "aria-label": `Firewall for ${d.name}` }, "Firewall") : null,
          d.known && d.wifiAssignment ? h("button", { class: "btn btn-link btn-sm", onclick: () => wifiEnrollment(d, load) }, "Wi-Fi identity") : null,
          h("button", { class: "btn btn-secondary btn-sm", onclick: () => editDevice(d, devices, load, firewallGroups, dns) }, d.known ? "Edit" : "Name it")));
    }));
    if (!rows.length) body.replaceChildren(h("tr", {}, h("td", { colspan: 8 }, h("div", { class: "empty" }, "No devices match."))));
  };
  const togglePause = d => api("block", d.mac, d.blocked ? "off" : "on").then(r => {
    toast(r.blocked ? `${d.name} paused — internet cut off now` : `${d.name} resumed`);
    if (!r.live) toast(`Saved, but the live firewall update failed: ${r.note}`, true);
    load(); refreshPending();
  }).catch(e => toast(e.message, true));
  const drawRestrict = ru => {
    if (!ru) return restrictBox.replaceChildren();
    const visibleNetworks = ru.networks.filter(n => advancedOn() || netInfo(n).role !== "mgmt");
    if (!visibleNetworks.length) return restrictBox.replaceChildren();
    const nets = visibleNetworks.map(n => netInfo(n).label).join(", ");
    const unnamed = devices.filter(d => !d.known && visibleNetworks.includes(d.lease_vlan || d.vlan));
    const set = on => api("restrict-unnamed", on ? "on" : "off").then(() => { toast(`Restricting unnamed devices ${on ? "on" : "off"} — apply to activate`); refreshPending(); load(); }).catch(e => toast(e.message, true));
    if (!ru.enabled) return restrictBox.replaceChildren(h("div", { class: "alert alert-info small", style: "display:flex;gap:12px;align-items:center;flex-wrap:wrap" },
      h("span", { style: "flex:1;min-width:16em" }, h("strong", {}, "New devices get full access. "), `Anything that joins ${nets} can use it like a named device until you notice. HeliOS can limit unnamed devices to filtered internet until you name them.`),
      h("button", { class: "btn btn-secondary btn-sm", onclick: () => modal({ title: "Restrict unnamed devices?", body: [
          h("p", {}, `Devices you haven't named on ${nets} will only get filtered internet: no other networks, no router admin pages. Naming a device and applying lifts it.`),
          unnamed.length ? [h("p", { style: "margin-bottom:4px" }, h("strong", {}, `${unnamed.length} device${unnamed.length === 1 ? "" : "s"} would be restricted now:`)),
            h("ul", { class: "small", style: "margin-top:0" }, unnamed.map(d => h("li", {}, `${d.hostname || d.vendor || d.mac} on ${netInfo(d.lease_vlan || d.vlan).label}`)))] : h("p", { class: "muted" }, "No unnamed devices on those networks right now."),
          h("div", { class: "alert alert-warn small" }, h("strong", {}, "Name the device you're using first. "), "Otherwise this page stops working for you when you apply; it rolls back by itself after two minutes if you can't confirm. Tailscale and the rescue port are never restricted.")],
        foot: close => [h("button", { class: "btn btn-primary", onclick: () => { close(); set(true); } }, "Restrict unnamed devices"), h("button", { class: "btn btn-link", onclick: close }, "Cancel")] }) }, "Restrict unnamed devices…")));
    if (ru.waitingForAdmin) return restrictBox.replaceChildren(h("div", { class: "alert alert-warn small" }, h("strong", {}, "Unnamed-device restriction is waiting. "),
      "It starts once at least one device on an admin network (like Trusted) is named, so you can't lock yourself out."));
    restrictBox.replaceChildren(h("div", { class: "muted small", style: "margin:0 0 10px" }, `Unnamed devices on ${nets} only get filtered internet until you name them. `,
      h("button", { class: "btn btn-link btn-sm", style: "padding:0", onclick: () => set(false) }, "Turn off")));
  };
  const load = () => api("devices").then(r => {
    devices = r.devices; firewallGroups = r.firewallGroups || []; mediaMigrated = r.mediaMigrated === true; dns = r.dns || {};
    draw(); drawRestrict(r.restrictUnnamed);
  }).catch(e => toast(e.message, true));
  load();
  every(15000, load);
}

const describePorts = m => [m.tcp.length ? "TCP " + m.tcp.join(", ") : "", m.udp.length ? "UDP " + m.udp.join(", ") : ""]
  .filter(Boolean).join(" · ") + " — for media devices" + ((m.networks || []).length ? " + " + m.networks.map(n => netInfo(n).label).join(", ") : "");

const effectiveDeviceDnsTier = (dns, network, override) => override || dns.networkTiers?.[network] || "default";
const deviceDnsTierLabel = (dns, id) => dns.tiers?.[id]?.label || (id === "default" ? "Default" : id);

function editDevice(d, all, reload, groups, dns) {
  const vlan0 = d.vlan || d.lease_vlan || (NETWORKS.find(n => !n.access.admin) || NETWORKS[0]).name;
  const model = { mac: d.mac, name: d.name || "", vlan: vlan0, notes: d.notes || "" };
  const used = new Set([...all.filter(x => x.known && x.mac !== d.mac).map(x => x.name), ...RESERVED]);
  const nameIn = h("input", { type: "text", value: model.name, placeholder: "e.g. pluto", autocomplete: "off",
    oninput: ev => { model.name = ev.target.value.trim().toLowerCase(); } });
  const suggestBox = h("div", { class: "suggest" });
  const drawSuggest = () => {
    const kuiper = (ROLES[netInfo(model.vlan).role] || {}).names === "kuiper";
    const pool = (kuiper ? NAMES_KUIPER : NAMES_INNER).filter(n => !used.has(n));
    const hint = !d.known && deviceNameHint(d);
    suggestBox.replaceChildren(
      ...(hint && !used.has(hint) ? [h("span", { class: "muted small" }, "From the device:"),
        h("button", { type: "button", class: "hint", onclick: () => { nameIn.value = hint; model.name = hint; } }, hint)] : []),
      h("span", { class: "muted small" }, kuiper ? "Kuiper belt:" : "Planets & moons:"),
      ...pool.slice(0, 7).map(n => h("button", { type: "button", onclick: () => { nameIn.value = n; model.name = n; } }, n)));
  };
  const vlanSel = h("select", { onchange: ev => { model.vlan = ev.target.value;
      drawSuggest(); drawGroups(); updateDnsTier(); } },
    NETWORKS.filter(n => advancedOn() || n.role !== "mgmt").map(n =>
      h("option", { value: n.name, selected: n.name === model.vlan }, `${n.label} (VLAN ${n.vlan})`)));
  const inheritTier = h("option", { value: "" });
  const selectedTier = h("select", { "aria-label": "DNS Profile", "aria-describedby": "device-dns-profile-help", onchange: event => {
    model.dnsTier = event.target.value || null;
  } }, inheritTier, Object.entries(dns.tiers || {}).map(([id, tier]) => h("option", { value: id }, tier.label)));
  selectedTier.value = d.dnsTier ?? "";
  const directDns = h("select", { "aria-label": "Direct DNS", onchange: event => { model.directDns = event.target.value; } },
    h("option", { value: "inherit" }, "Use existing DNS policy"),
    h("option", { value: "block" }, "Block direct DNS (53)"),
    h("option", { value: "block-encrypted" }, "Block direct DNS and DoT/DoQ (53 and 853)"));
  directDns.value = d.directDns || "inherit";
  function updateDnsTier() {
    if (!dns.deviceOverrides) return;
    inheritTier.textContent = `Inherit from network (${deviceDnsTierLabel(dns, effectiveDeviceDnsTier(dns, model.vlan))})`;
  }
  const groupBox = h("fieldset", { class: "field", "aria-describedby": "device-firewall-groups-help" });
  const drawGroups = () => {
    groupBox.hidden = !firewallPolicy || !groups.length || netInfo(model.vlan).role === "mgmt";
    groupBox.replaceChildren(h("legend", {}, "Firewall groups"),
      h("div", { id: "device-firewall-groups-help", class: "muted small" },
        "Add this device to one or more groups. A rule can use a group in From or To to match all its members."),
      h("div", { class: "suggest" }, groups.map(group =>
        h("label", { class: "switch" }, h("input", { type: "checkbox", checked: (model.groups || d.groups || []).includes(group.id),
          onchange: event => {
            const selected = new Set(model.groups || d.groups || []);
            if (event.target.checked) selected.add(group.id);
            else selected.delete(group.id);
            model.groups = [...selected];
          } }), group.name))));
  };
  drawSuggest(); drawGroups(); updateDnsTier();
  const err = h("div", { class: "alert alert-bad", hidden: true });
  const body = [
    h("div", { class: "muted", style: "margin-bottom:14px" }, h("span", { class: "mono" }, d.mac),
      d.hostname ? ` · calls itself “${d.hostname}”` : "", d.current_ip ? ` · now at ${d.current_ip}` : "", (d.ipv6 || []).length ? ` · IPv6 ${d.ipv6.join(", ")}` : "",
      d.private ? " · private Wi-Fi address (maker unknown)" : d.vendor ? ` · made by ${d.vendor}` : ""),
    err,
    h("label", { class: "field" }, h("span", {}, "Name"), nameIn, suggestBox,
      h("span", { class: "help" }, "Lowercase letters, digits and dashes. Reachable as ", h("span", { class: "mono" }, `name.${DOMAIN}`), ".")),
    h("label", { class: "field" }, h("span", {}, "Network"), vlanSel,
      h("span", { class: "help" }, "Where the device connects (switch port or Wi-Fi network). Its fixed IP is reserved on this VLAN.")),
    dns.deviceOverrides ? h("label", { class: "field" }, h("span", {}, "DNS Profile"), selectedTier,
      h("span", { id: "device-dns-profile-help", class: "help" }, "Sets the resolver and filtering for this device.")) : null,
    dns.directDns ? h("label", { class: "field" }, h("span", {}, "Direct DNS"), directDns,
      h("span", { class: "help" }, "For devices with their own VPN. Blocks TCP and UDP before router DNS redirection, on IPv4 and IPv6. Local DNS (including home.arpa) may stop working. VPN transport on a blocked port will also be blocked. Does not block all DNS-over-HTTPS or traffic within the same LAN.")) : null,
    groupBox,
    h("label", { class: "field" }, h("span", {}, "Notes"), h("input", { type: "text", value: model.notes, placeholder: "Optional",
      oninput: ev => { model.notes = ev.target.value; } })),
  ];
  modal({
    title: d.known ? `Edit ${d.name}` : "Name this device", body,
    foot: close => [
      h("button", { class: "btn btn-primary", onclick: () => api("device-set", JSON.stringify(model)).then(r => {
        close(); toast(`${r.device.name} saved as ${r.device.ip} — apply to activate`); reload(); refreshPending();
      }).catch(e => { err.hidden = false; err.textContent = e.message; }) }, d.known ? "Save" : "Save device"),
      firewallPolicy && d.known && d.ip && netInfo(d.vlan).role !== "mgmt" ?
        h("a", { class: "btn btn-link", href: portForwardDeviceLink(d.mac), onclick: close }, "Port forwards") : null,
      h("button", { class: "btn btn-link", onclick: close }, "Cancel"),
      h("span", { class: "spacer" }),
      d.known ? h("button", { class: "btn btn-link", style: "color:var(--bad)", onclick: () => api("device-remove", d.mac).then(() => {
        close(); toast(`${d.name} removed — apply to activate`); reload(); refreshPending();
      }).catch(e => { err.hidden = false; err.textContent = e.message; }) }, "Forget device") : null,
    ],
  });
  setTimeout(() => nameIn.focus(), 50);
}

/* ------------------------------------------------------------ Traffic */
let trafficIface = "wan";
function viewTraffic(root) {
  const chips = h("div", { class: "chips" });
  const liveHost = h("div"), nowBox = h("div", { class: "legend", style: "gap:24px" });
  const vlanTable = h("tbody");
  const dayHost = h("div"), monthBody = h("tbody");
  const dayTitle = h("h2", {}, "Last 14 days");
  root.append(
    h("div", { class: "toolbar card", style: "margin-bottom:16px" }, h("strong", {}, "Interface"), chips),
    h("div", { class: "grid g-main" },
      card("Live", nowBox, liveHost),
      card("Right now, per network", null, h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Network"), h("th", { style: "text-align:right" }, "↓ Download"), h("th", { style: "text-align:right" }, "↑ Upload"))), vlanTable))),
    h("div", { class: "grid g-main", style: "margin-top:16px" },
      h("section", { class: "card" }, h("div", { class: "card-head" }, dayTitle, legend([["Download", "var(--rx)"], ["Upload", "var(--tx)"]])), h("div", { class: "card-body" }, dayHost)),
      card("Monthly totals", null, h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Month"), h("th", { style: "text-align:right" }, "Download"), h("th", { style: "text-align:right" }, "Upload"))), monthBody))));
  let vn = null;
  const drawChips = () => chips.replaceChildren(...Object.entries(ifaceLabels()).map(([k, label]) => h("button", {
    class: "chip" + (trafficIface === k ? " on" : ""), onclick: () => { trafficIface = k; drawChips(); drawLive(); drawVn(); } }, label)));
  const drawLive = () => {
    const d = samples[trafficIface] || [];
    lineChart(liveHost, d, { height: 260 });
    const last = d[d.length - 1];
    nowBox.replaceChildren(h("span", {}, h("i", { class: "ln", style: "background:var(--rx)" }), "Download ", h("strong", { class: "num", style: "color:var(--text)" }, last ? fmtRate(last.down) : "—")),
      h("span", {}, h("i", { class: "ln", style: "background:var(--tx)" }), "Upload ", h("strong", { class: "num", style: "color:var(--text)" }, last ? fmtRate(last.up) : "—")));
    vlanTable.replaceChildren(...Object.keys(ifaceLabels()).filter(k => k !== "wan").map(k => {
      const a = samples[k] || [], l = a[a.length - 1];
      return h("tr", {}, h("td", {}, NETWORKS.some(n => n.name === k) ? vlanPill(k) : ifaceLabels()[k]),
        h("td", { class: "num", style: "text-align:right" }, l ? fmtRate(l.down) : "—"),
        h("td", { class: "num", style: "text-align:right" }, l ? fmtRate(l.up) : "—"));
    }));
  };
  const drawVn = () => {
    const it = vn && vn.interfaces.find(i => i.name === trafficIface);
    dayTitle.textContent = `Last 14 days · ${ifaceLabels()[trafficIface]}`;
    if (!it) {
      dayHost.replaceChildren(h("div", { class: "empty" }, vn ? "No history for this interface yet." : "Loading…"));
      monthBody.replaceChildren();
      return;
    }
    const days = it.days.map(dd => {
      const dir = dirOf(trafficIface, dd.rx, dd.tx);
      const date = new Date(dd.date.year, dd.date.month - 1, dd.date.day);
      return { ...dir, label: date.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }),
        short: date.toLocaleDateString([], { month: "numeric", day: "numeric" }) };
    });
    barChart(dayHost, days, { height: 240 });
    monthBody.replaceChildren(...it.months.slice().reverse().map(mm => {
      const dir = dirOf(trafficIface, mm.rx, mm.tx);
      return h("tr", {}, h("td", {}, new Date(mm.date.year, mm.date.month - 1, 1).toLocaleDateString([], { month: "long", year: "numeric" })),
        h("td", { class: "num", style: "text-align:right" }, fmtBytes(dir.down)), h("td", { class: "num", style: "text-align:right" }, fmtBytes(dir.up)));
    }));
  };
  drawChips(); drawLive(); drawVn();
  api("vnstat").then(r => { vn = r; drawVn(); }).catch(e => dayHost.replaceChildren(h("div", { class: "empty" }, e.message)));
  onSamples(drawLive);
}

/* ---------------------------------------------------------------- QoS */
function viewQos(root) {
  const form = h("div"), stats = h("div", { class: "grid g-2" });
  root.append(h("div", { class: "grid" }, stats, form));
  let settings = null, loaded = false;
  // Choices with a one-line explanation each (keys match helios-ctl / modules/voyager.nix)
  const LINKS = [["docsis", "Cable", "DOCSIS cable modem (Spectrum, Comcast, Virgin…)."], ["ethernet", "Ethernet / fibre", "Fibre ONT, Ethernet handoff, or unsure."],
    ["vdsl", "VDSL", "Phone-line VDSL/VDSL2 (PTM)."], ["adsl", "ADSL", "Older phone-line ADSL (ATM cells)."], ["custom", "Custom", "Set the overhead yourself."]];
  const FAIRS = [["device", "Per device", "Each home device gets an even share, then its own connections share that. Best for most homes."],
    ["triple", "Balanced", "CAKE's default: shares between devices and destinations together."], ["flow", "Per connection", "Every connection equal, whichever device it's from."]];
  const PRIOS = [["diffserv4", "Four classes", "Bulk, normal, video, voice — when apps mark their traffic."], ["diffserv3", "Three classes", "Bulk, normal, voice. CAKE's default."],
    ["besteffort", "No priorities", "Treat all traffic the same; fairness still applies."]];
  const cards = (list, m, key, name, redraw) => h("div", { class: "radio-cards auto" }, ...list.map(([k, l, d]) => h("label", { class: "radio-card" + (m[key] === k ? " on" : "") },
    h("input", { type: "radio", name, checked: m[key] === k, onchange: () => { m[key] = k; redraw(); } }), h("div", {}, h("strong", {}, l), h("span", {}, d)))));
  const opt = (m, key, label, desc) => h("div", { class: "opt" }, h("label", { class: "switch" }, h("input", { type: "checkbox", checked: !!m[key], onchange: ev => { m[key] = ev.target.checked; } }), h("strong", {}, label)),
    h("div", { class: "opt-desc" }, desc));
  const section = (title, ...kids) => h("div", { class: "card-section" }, h("h3", {}, title), ...kids);
  let m = null;
  const drawForm = () => {
    if (!m) m = { ...settings, down: settings.down ? parseRate(settings.down) / 1e6 : null, up: settings.up ? parseRate(settings.up) / 1e6 : null };
    const err = h("div", { class: "alert alert-bad", hidden: true }), sugBox = h("div");
    const rateIn = key => h("div", { class: "input-unit" }, h("input", { type: "number", min: 1, step: key === "up" ? 0.5 : 1, value: m[key] ?? "", placeholder: "—",
      oninput: ev => { m[key] = ev.target.value === "" ? null : Number(ev.target.value); } }), h("span", {}, "Mb/s"));
    const suggest = measure => { sugBox.replaceChildren(h("div", { class: "muted small", style: "margin-top:10px" }, measure ? "Measuring… QoS is paused for about 20 seconds." : "Checking…"));
      api("qos-suggest", ...(measure ? ["--measure"] : [])).then(r => {
        const rows = Object.entries(r.suggestions).map(([k, v]) => h("tr", {}, h("td", {}, h("strong", {}, k)), h("td", { class: "mono" }, String(v)), h("td", { class: "small muted" }, r.reasons[k] || "")));
        sugBox.replaceChildren(h("div", { class: "suggest-panel" },
          r.measured ? h("div", { style: "margin-bottom:8px" }, `Measured ${r.measured.down} Mb/s down, ${r.measured.up} Mb/s up`,
            r.measured.idleMs !== null ? ` · ${r.measured.idleMs} ms idle, ${r.measured.loadedMs ?? "?"} ms under load` : "",
            r.bufferbloatGrade ? h("span", { class: "badge", style: "margin-left:8px" }, `bufferbloat without QoS: ${r.bufferbloatGrade}`) : null)
            : h("div", { class: "muted small", style: "margin-bottom:8px" }, "Speeds need a measurement: use “Measure my connection”."),
          h("table", { class: "small" }, h("tbody", {}, ...rows)),
          h("div", { class: "card-actions" }, h("button", { class: "btn btn-secondary btn-sm", onclick: () => {
            for (const [k, v] of Object.entries(r.suggestions)) m[k] = (k === "down" || k === "up") ? parseRate(v) / 1e6 : v;
            drawForm(); toast("Suggestions filled in — review and Save"); } }, "Use these"))));
      }).catch(e => sugBox.replaceChildren(h("div", { class: "alert alert-bad small" }, e.message))); };
    const customBox = m.link !== "custom" ? null : h("div", { class: "inline-fields", style: "margin-top:10px" },
      h("label", { class: "field" }, h("span", {}, "Overhead (bytes)"), h("input", { type: "number", class: "mono", style: "width:7em", value: m.overhead, oninput: ev => { m.overhead = Number(ev.target.value); } })),
      h("label", { class: "field" }, h("span", {}, "Minimum packet (MPU)"), h("input", { type: "number", class: "mono", style: "width:7em", value: m.mpu, oninput: ev => { m.mpu = Number(ev.target.value); } })),
      h("label", { class: "switch", style: "align-self:center" }, h("input", { type: "checkbox", checked: m.atm, onchange: ev => { m.atm = ev.target.checked; } }), h("strong", {}, "ATM cells")));
    form.replaceChildren(card("Smart queue (QoS)", null,
      h("p", { class: "muted", style: "margin-top:0" }, "Keeps latency low when the line is busy: calls and games stay smooth while someone downloads. HeliOS shapes traffic to just under your line's speed so the queue lives here, short and fair, instead of in the modem."),
      err, opt(m, "enabled", "Enable QoS", "Needs both speeds below."),
      section("Speeds",
        h("div", { class: "inline-fields" }, h("label", { class: "field" }, h("span", {}, "Download"), rateIn("down")), h("label", { class: "field" }, h("span", {}, "Upload"), rateIn("up"))),
        h("div", { class: "card-actions", style: "margin-top:0" },
          h("button", { class: "btn btn-secondary btn-sm", onclick: () => suggest(false) }, "Suggest settings"),
          h("button", { class: "btn btn-secondary btn-sm", onclick: () => confirmDialog("Measure your connection?", "QoS is paused for about 20 seconds while HeliOS downloads and uploads test data (Cloudflare's speed test) and measures latency under load. Anything busy on the network will make the result lower.", "Measure").then(ok => ok && suggest(true)) }, "Measure my connection"),
          h("a", { href: "https://www.waveform.com/tools/bufferbloat", target: "_blank", rel: "noopener" }, "Bufferbloat test ↗")),
        sugBox),
      section("Link type", h("p", { class: "muted small", style: "margin-top:0" }, "How your modem frames packets, so shaping accounts for the extra bytes."), cards(LINKS, m, "link", "q-link", drawForm), customBox),
      section("Fairness", cards(FAIRS, m, "fairness", "q-fair", drawForm)),
      section("Priority", cards(PRIOS, m, "priority", "q-prio", drawForm)),
      section("Fine-tuning",
        opt(m, "ackFilter", "ACK filter (upload)", "Drops redundant acknowledgements when upload is much smaller than download (cable, DSL). Little effect on symmetric lines."),
        opt(m, "wash", "Clear incoming priority marks", "Ignore DSCP marks set by the internet after classifying them, so outside traffic can't claim priority inside."),
        h("div", { class: "inline-fields" },
          h("label", { class: "field" }, h("span", {}, "Typical distance"), hwSelect([["internet", "Internet-wide (100 ms)"], ["regional", "Regional (30 ms)"], ["metro", "Same city (10 ms)"]], m.rtt, v => { m.rtt = v; }),
            h("span", { class: "help" }, "Leave on Internet-wide unless nearly everything you use is close by.")),
          h("label", { class: "field" }, h("span", {}, "Queue manager"), hwSelect([["cake", "CAKE (recommended)"], ["fq_codel", "fq_codel + HTB (lighter)"]], m.algorithm, v => { m.algorithm = v; drawForm(); }),
            h("span", { class: "help" }, m.algorithm === "fq_codel" ? "fq_codel ignores Fairness and Priority: it shares per connection with one class." : "Uses everything above.")))),
      h("div", { class: "card-actions" },
        h("button", { class: "btn btn-primary", onclick: () => { err.hidden = true;
          const body = { ...m, down: m.down ? `${m.down}mbit` : null, up: m.up ? `${m.up}mbit` : null };
          api("qos-set", JSON.stringify(body)).then(() => { toast("QoS settings saved — apply to activate"); refreshPending(); })
            .catch(e => { err.hidden = false; err.textContent = e.message; err.scrollIntoView({ block: "nearest" }); }); } }, "Save"))));
  };
  const tinNames = ["Bulk", "Best effort", "Voice & video"];
  const panel = (title, q, color) => {
    if (!q) return card(title, null, h("div", { class: "empty" }, settings && settings.enabled ? "Not active — apply QoS or check the helios-sqm service." : "QoS is off."));
    const be = q.tins[1] || q.tins[0] || {};
    return card(title, h("span", { class: "pill" }, h("i", { class: "swatch", style: `background:${color};border-radius:50%` }), `${fmtRate(q.bandwidth * 8)} cap`),
      h("div", { class: "tiles", style: "grid-template-columns:repeat(3,1fr);margin:0 0 14px" },
        h("div", {}, h("div", { class: "muted small" }, "Avg queue delay"), h("div", { style: "font-size:22px" }, `${((be.avg_delay_us || 0) / 1000).toFixed(1)} `, h("small", { class: "muted" }, "ms"))),
        h("div", {}, h("div", { class: "muted small" }, "Peak delay"), h("div", { style: "font-size:22px" }, `${((be.peak_delay_us || 0) / 1000).toFixed(1)} `, h("small", { class: "muted" }, "ms"))),
        h("div", {}, h("div", { class: "muted small" }, "Dropped / marked"), h("div", { style: "font-size:22px" }, `${(q.drops || 0).toLocaleString()}`))),
      h("table", { class: "small" }, h("thead", {}, h("tr", {}, h("th", {}, "Class"), h("th", { style: "text-align:right" }, "Sent"), h("th", { style: "text-align:right" }, "Avg delay"), h("th", { style: "text-align:right" }, "Drops"), h("th", { style: "text-align:right" }, "ECN"))),
        h("tbody", {}, q.tins.map((t, i) => h("tr", {}, h("td", {}, tinNames[i] || `Tin ${i}`),
          h("td", { class: "num", style: "text-align:right" }, fmtBytes(t.sent_bytes)),
          h("td", { class: "num", style: "text-align:right" }, `${((t.avg_delay_us || 0) / 1000).toFixed(2)} ms`),
          h("td", { class: "num", style: "text-align:right" }, (t.drops || 0).toLocaleString()),
          h("td", { class: "num", style: "text-align:right" }, (t.ecn_mark || 0).toLocaleString()))))));
  };
  const load = () => api("qos").then(r => {
    settings = r.settings;
    if (!loaded) { drawForm(); loaded = true; }
    stats.replaceChildren(panel("Download", r.download, "var(--rx)"), panel("Upload", r.upload, "var(--tx)"));
  }).catch(e => toast(e.message, true));
  load();
  every(3000, load);
}

/* --------------------------------------------------------------- UPnP */
function viewUpnp(root, advanced, onLeaseChange) {
  const host = h("div", { class: "grid" });
  root.append(host);
  let devices = [];
  let drawMaps = () => {};
  const sorter = sortableTable("upnp", [
    { id: "device", label: "Device", value: m => m.device },
    { id: "proto", label: "Protocol", value: m => m.proto },
    { id: "public", label: "Public port", value: m => Number(m.ext_port) },
    advanced ? { id: "port", label: "Device port", value: m => Number(m.int_port) } : null,
    advanced ? { id: "desc", label: "Requested by", value: m => m.desc } : null,
    advanced ? { id: "expires", label: "Expires", value: m => m.expires || null } : null,
  ].filter(Boolean), () => drawMaps());
  const act = (p, okMsg) => p.then(r => {
    toast(okMsg(r)); refreshPending(); load(); onLeaseChange?.();
  }).catch(e => toast(e.message, true));
  const block = what => confirmDialog(what.device ? `Block ${what.device}?` : `Block port ${what.port}?`,
    what.device ? `${what.device} can't open ports with UPnP or NAT-PMP any more. Ports it has open now close right away; the block itself takes effect when you apply.`
      : `No device can open public port ${what.port} with UPnP or NAT-PMP. If it's open now it closes right away; the block itself takes effect when you apply.`, "Block", true)
    .then(ok => ok && act(api("upnp-block", JSON.stringify(what)), r => `Blocked${r.closed ? ` · ${r.closed} port${r.closed === 1 ? "" : "s"} closed` : ""} — apply to keep it blocked`));
  const load = () => Promise.all([api("upnp"), advanced ? api("devices").catch(() => null) : null, loadNetworks().catch(() => {})]).then(([r, dv]) => {
    devices = (dv?.devices || []).filter(d => d.known && d.ip);
    const enabled = r.enabled, nets = (r.networks || []).map(n => netInfo(n).label);
    const mapRow = m => h("tr", {},
      h("td", {}, h("div", { class: "name-cell" }, h("div", { class: "primary" }, m.device || h("span", { class: "unnamed" }, "Unnamed device"),
        m.blocked ? h("span", { class: "badge paused", title: m.blocked + " — closes when you apply" }, "blocked") : null),
        advanced ? h("div", { class: "secondary mono" }, m.ip) : null)),
      h("td", {}, m.proto),
      h("td", { class: "num mono", style: "text-align:right" }, m.ext_port),
      advanced ? h("td", { class: "num mono", style: "text-align:right" }, m.int_port) : null,
      advanced ? h("td", {}, m.desc || "—") : null,
      advanced ? h("td", { class: "muted" }, m.expires ? fmtAgo(m.expires) : "Until reboot") : null,
      h("td", { class: "actions" },
        h("button", { class: "btn btn-secondary btn-sm", title: "Close it now. The app may ask for it again.",
          onclick: () => act(api("upnp-close", m.proto, String(m.ext_port)), () => `${m.proto} ${m.ext_port} closed`) }, "Close"),
        advanced && m.device ? h("button", { class: "btn btn-link btn-sm", style: "color:var(--bad)", title: `Stop ${m.device} opening ports`, onclick: () => block({ device: m.device }) }, "Block device") : null,
        advanced ? h("button", { class: "btn btn-link btn-sm", style: "color:var(--bad)", title: `Stop any device opening public port ${m.ext_port}`, onclick: () => block({ port: String(m.ext_port) }) }, "Block port") : null));
    const mapBody = h("tbody");
    drawMaps = () => mapBody.replaceChildren(...(r.mappings.length ? sorter.rows(r.mappings).map(mapRow)
      : [h("tr", {}, h("td", { colspan: advanced ? 7 : 4 }, h("div", { class: "empty" }, enabled ? "No open ports right now." : "UPnP is off.")))]));
    drawMaps();
    const mapCard = h("section", { class: "card" },
      h("div", { class: "toolbar" },
        h("label", { class: "switch" }, h("input", { type: "checkbox", checked: enabled, onchange: ev => api("settings-set", "--upnp", ev.target.checked ? "on" : "off")
          .then(() => { toast("UPnP setting saved — apply to activate"); refreshPending(); }) }), h("strong", {}, "UPnP & NAT-PMP")),
        h("span", { class: "muted small" }, nets.length ? `Devices on ${nets.join(", ")} can open ports to themselves. Other networks never can.` : "No network allows UPnP (Networks → access)."),
        h("span", { class: "spacer" }),
        h("button", { class: "btn btn-secondary btn-sm", disabled: !r.mappings.length,
          onclick: () => confirmDialog("Close all UPnP ports?", "Every open port mapping is removed. Apps that still need one will ask again within a few minutes.", "Close all", true)
            .then(ok => ok && act(api("upnp-clear"), x => `${x.removed} port${x.removed === 1 ? "" : "s"} closed`)) }, "Close all")),
      h("div", { class: "table-wrap" }, h("table", {},
        h("thead", {}, h("tr", {}, sorter.th("device"), sorter.th("proto"), sorter.th("public", { style: "text-align:right" }),
          advanced ? sorter.th("port", { style: "text-align:right" }) : null,
          advanced ? [sorter.th("desc"), sorter.th("expires")] : null, h("th", { class: "actions" }, ""))),
        mapBody)));
    if (!advanced) { host.replaceChildren(mapCard); return; }
    // Block list
    const sel = hwSelect([["", "Pick a device…"], ...devices.filter(d => !r.blockedDevices.includes(d.name)).map(d => [d.name, `${d.name} (${netInfo(d.vlan).label})`])], "", () => {});
    const portIn = h("input", { type: "text", class: "mono", placeholder: "e.g. 3389 or 6000-6100", style: "width:14em" });
    const chip = (label, what) => h("span", { class: "net-chip on" }, label,
      h("button", { class: "btn btn-link btn-sm", style: "padding:0 0 0 6px", title: "Unblock", onclick: () => act(api("upnp-unblock", JSON.stringify(what)), () => "Unblocked — apply to activate") }, "×"));
    const blockCard = card("Blocked", null,
      h("p", { class: "muted small", style: "margin-top:0" }, "For devices that open ports they shouldn't (cameras, smart plugs, misbehaving apps) and ports that should never face the internet. Blocks apply on top of the network's UPnP permission."),
      h("div", { class: "card-section", style: "margin-top:0;border-top:0;padding-top:0" }, h("h3", {}, "Devices"),
        r.blockedDevices.length ? h("div", { class: "net-grid" }, ...r.blockedDevices.map(d => chip(d, { device: d }))) : h("div", { class: "muted small" }, "None."),
        h("div", { class: "card-actions" }, sel, h("button", { class: "btn btn-secondary btn-sm", onclick: () => { const v = sel.querySelector("select") ? sel.querySelector("select").value : sel.value; if (v) block({ device: v }); } }, "Add to block list"))),
      h("div", { class: "card-section" }, h("h3", {}, "Public ports"),
        r.blockedPorts.length ? h("div", { class: "net-grid" }, ...r.blockedPorts.map(p => chip(p, { port: p }))) : h("div", { class: "muted small" }, "None. Ports below 1024 are never allowed anyway."),
        h("div", { class: "card-actions" }, portIn, h("button", { class: "btn btn-secondary btn-sm", onclick: () => { if (portIn.value.trim()) block({ port: portIn.value.trim() }); } }, "Add to block list"))));
    host.replaceChildren(mapCard, blockCard);
  }).catch(e => toast(e.message, true));
  load();
  every(10000, () => document.querySelector(".modal") || document.activeElement === document.querySelector("#view input") ? null : load());
}

/* ------------------------------------------------------------ History */
function viewHistory(root) {
  const host = h("div", { class: "grid g-main" });
  root.append(host);
  const load = () => api("history").then(r => {
    const backup = r.backup || {};
    const days = [...Array(7)].map((_, i) => {
      const start = new Date(); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - (6 - i));
      const t0 = start / 1000, t1 = t0 + 86400;
      const hits = r.outages.filter(o => o.down_at >= t0 && o.down_at < t1);
      return { label: start.toLocaleDateString([], { weekday: "short" }), n: hits.length, dur: hits.reduce((a, o) => a + o.duration, 0) };
    });
    host.replaceChildren(
      h("div", { class: "grid" },
        card("Changes", h("span", { class: "muted small" }, "Every apply, pause and backup is a commit in /etc/nixos"),
          h("ul", { class: "list" }, r.commits.map((c, i) => h("li", {},
            h("div", { class: "name-cell" }, h("div", { class: "primary" }, c.subject),
              h("div", { class: "secondary" }, h("span", { class: "mono" }, c.short), ` · ${fmtTime(c.time)} · ${c.author}`)),
            i === 0 ? h("span", { class: "pill" }, "Current") : h("button", { class: "btn btn-secondary btn-sm",
              onclick: () => confirmDialog(`Restore “${c.subject}”?`, "Devices, QoS and UPnP settings go back to how they were at this point, as pending changes. Review them, then Apply.", "Restore")
                .then(ok => ok && api("restore", c.rev).then(() => { toast("Older settings loaded — review and apply"); refreshPending(); }).catch(e => toast(e.message, true))) }, "Restore")))))),
      h("div", { class: "grid" },
        card("Internet outages", null,
          h("div", { class: "strip", style: "margin-bottom:12px" }, days.map(d => h("div", { class: "day" + (d.n ? " hit" : ""), title: d.n ? `${d.n} outage(s), ${fmtDur(d.dur)} total` : "No outages" },
            d.label, h("strong", {}, d.n ? fmtDur(d.dur) : "—")))),
          r.outages.length ? h("ul", { class: "list" }, r.outages.slice(0, 8).map(o => h("li", {},
            h("span", { class: "lhs" }, icon("bad"), fmtTime(o.down_at)), h("span", { class: "num" }, fmtDur(o.duration)))))
            : h("div", { class: "empty" }, "No outages recorded.")),
        card("Backups", h("button", { class: "btn btn-secondary btn-sm", onclick: ev => {
          const button = ev.currentTarget;
          button.disabled = true;
          api("backup").then(b => { toast(b.changed ? "Backup saved" : "Nothing changed since the last backup"); return load(); })
            .catch(e => toast(e.message, true)).finally(() => { button.disabled = false; });
        } }, "Back up now"),
          h("dl", { class: "kv" },
            h("dt", {}, "Last backup"), h("dd", {}, backup.time ? `${fmtTime(backup.time)} (${fmtAgo(backup.time)})` : "Never"),
            h("dt", {}, "Off-site copy"), h("dd", {}, backup.pushed === true ? statusEl("ok", "Pushed to git remote") : backup.pushed === false ? statusEl("bad", "Push failed") : statusEl("warn", "No git remote set")),
            h("dt", {}, "Includes"), h("dd", {}, "/etc/nixos and AdGuard's settings"))),
        card("System generations", h("span", { class: "muted small" }, "NixOS keeps every build"),
          h("ul", { class: "list" }, r.generations.slice(0, 6).map(g => h("li", {},
            h("span", { class: "lhs" }, h("strong", { class: "num" }, `#${g.gen}`), h("span", { class: "muted" }, g.date)),
            g.current ? h("span", { class: "pill" }, h("i", { class: "swatch", style: "background:var(--ok);border-radius:50%" }), "Running") : null))),
          h("p", { class: "muted small", style: "margin-bottom:0" }, "Older generations are also in the boot menu. ", h("span", { class: "mono" }, "nixos-rebuild switch --rollback"), " returns to the previous one.")),
      ));
  }).catch(e => toast(e.message, true));
  load();
}

/* ----------------------------------------------------- Tailscale login */
// Shared by the router and Heliosphere Tailscale cards. The key goes over stdin.
function tailscaleLoginForm(reload, heliosphere = false) {
  const key = h("input", { type: "password", autocomplete: "off", spellcheck: false, placeholder: "tskey-auth-…", class: "login-field" });
  const err = h("div", { class: "alert alert-bad", hidden: true });
  const showErr = m => { err.textContent = m; err.hidden = !m; };
  let ts = {};
  const login = force => {
    go.disabled = true; go.textContent = "Logging in…";
    apiInput(key.value.trim(), "tailscale-login", ...(heliosphere ? ["--heliosphere"] : []), ...(force ? ["--force"] : []))
      .then(() => { key.value = ""; form.hidden = true; toast("Tailscale is logged in"); reload(); })
      .catch(e => showErr(e.message))
      .finally(() => { go.disabled = false; go.textContent = "Log in"; });
  };
  const go = h("button", { class: "btn btn-primary btn-sm", onclick: () => {
    showErr("");
    if (!key.value.trim()) return showErr("Paste an auth key first");
    if (!/^[A-Za-z0-9_-]{16,256}$/.test(key.value.trim())) return showErr("That doesn't look like an auth key. Copy the whole key, e.g. tskey-auth-…");
    if (ts.state !== "Running") return login(false);
    confirmDialog("Log in again?", "The router logs out of Tailscale and back in with this key. If you're connected over Tailscale, you'll drop for a moment.", "Log in again")
      .then(ok => ok && login(true));
  } }, "Log in");
  const form = h("div", { style: "margin-top:12px" },
    h("p", { class: "muted small", style: "margin-top:0" }, "In the Tailscale admin console, apply your tailnet policy first, then go to Settings → Keys → Generate auth key and tick the tag ",
      h("span", { class: "mono", "data-ts-tag": "" }), ". Paste the key here. It's stored on the router for logging in again later."),
    h("label", { class: "field" }, h("span", {}, "Auth key"), key), err, go);
  const toggle = h("button", { class: "btn btn-plain btn-sm", style: "margin-top:8px", onclick: () => { form.hidden = !form.hidden; } }, "Log in with a new key");
  const box = h("div", {}, toggle, form);
  return { show(t) {
    ts = t || {};
    form.querySelector("[data-ts-tag]").textContent = ts.tag || "tag:helios";
    const needs = ts.state !== "Running";
    toggle.hidden = needs;
    if (needs) form.hidden = false; else if (!key.value) form.hidden = true;
    return box;
  } };
}

function adminTailscaleCard(ts, login, intro = null) {
  const enabled = ts.enabled !== false;
  const status = !enabled ? "Disabled" : ts.online ? `${ts.name || "Router"} online`
    : ts.state === "NeedsLogin" ? "not logged in" : "offline";
  return card("Admin Tailscale", null, intro,
    h("dl", { class: "kv" },
      h("dt", {}, "Status"), h("dd", {}, statusEl(enabled && ts.online ? "ok" : "warn", status)),
      h("dt", {}, "Address"), h("dd", { class: "mono" }, (ts.ips || [])[0] || "—"),
      h("dt", {}, "Peers"), h("dd", {}, `${ts.peers_online} of ${ts.peers} online`)),
    enabled ? login.show(ts) : null);
}

function viewAdminTailscale(root) {
  const login = tailscaleLoginForm(() => load());
  const load = () => api("status").then(st => root.replaceChildren(adminTailscaleCard(st.tailscale, login,
    h("p", { class: "muted small", style: "margin-top:0" },
      `Tailscale on ${st.hostname} provides trusted access to the router and home networks. Access is controlled by your tailnet policy.`))))
    .catch(e => root.replaceChildren(h("div", { class: "alert alert-bad" }, e.message)));
  load();
}

/* ---------------------------------------------------------- Solar Wind */
function phoneLoginForm(currentUser, reload) {
  const user = h("input", { type: "text", value: currentUser || "", autocomplete: "off", autocapitalize: "none", spellcheck: false, class: "login-field" });
  const pw = h("input", { type: "password", autocomplete: "new-password", class: "login-field" });
  const pw2 = h("input", { type: "password", autocomplete: "new-password", class: "login-field" });
  const err = h("div", { class: "alert alert-bad", hidden: true });
  const showErr = m => { err.textContent = m; err.hidden = !m; };
  const save = h("button", { class: "btn btn-primary btn-sm", onclick: () => {
    showErr("");
    if (pw.value !== pw2.value) return showErr("The two passwords don't match");
    save.disabled = true;
    apiInput(pw.value, "notify-credentials", "--user", user.value.trim())
      .then(() => { pw.value = pw2.value = ""; toast("Phone login saved"); reload(); })
      .catch(e => showErr(e.message))
      .finally(() => { save.disabled = false; });
  } }, "Save");
  return h("div", {},
    h("p", { class: "muted small", style: "margin-top:0" }, "Choose the login your phone uses. The password is stored hashed for the server and kept here so you can look it up later."),
    h("label", { class: "field" }, h("span", {}, "Username"), user, h("span", { class: "help" }, "3–32 characters: lowercase letters, digits, - or _. Not “helios”.")),
    h("label", { class: "field" }, h("span", {}, "Password"), pw, h("span", { class: "help" }, "12–128 characters.")),
    h("label", { class: "field" }, h("span", {}, "Confirm password"), pw2),
    err, h("div", { style: "margin-top:10px" }, save));
}

// Notification history: one tab per topic notify-recent lists (never the sign-in
// codes), paged on the router. Tab, page size and what's been read stay in this browser.
const NOTIFY_SIZE_KEY = "photosphere-notify-page-size", NOTIFY_SEEN_KEY = "photosphere-notify-seen";
const NOTIFY_SIZES = [25, 50, 100];
const NOTIFY_ABOUT = { flare: "Urgent", aurora: "Information", logwatch: "Log AI's verdict after every check" };
let notifyTab = "flare";
const stored = key => { try { return localStorage.getItem(key); } catch (e) { return null; } };
const store = (key, value) => { try { localStorage.setItem(key, value); } catch (e) { /* storage blocked */ } };
const capital = text => text.charAt(0).toUpperCase() + text.slice(1);

// A long message shows its start; clicking it (or Show all) shows all of it. Which ones
// are open survives the page's own refresh.
const NOTIFY_SHORT = { chars: 220, lines: 6 };
function notifyRow(m, expanded) {
  const key = `${m.time}|${m.title}|${m.message.length}`;
  const lines = m.message.split("\n");
  const long = m.message.length > NOTIFY_SHORT.chars || lines.length > NOTIFY_SHORT.lines;
  const open = long && expanded.has(key);
  const short = () => { const s = lines.slice(0, NOTIFY_SHORT.lines).join("\n"); return (s.length > NOTIFY_SHORT.chars ? s.slice(0, NOTIFY_SHORT.chars) : s) + "…"; };
  let li;
  const toggle = () => { open ? expanded.delete(key) : expanded.add(key); li.replaceWith(notifyRow(m, expanded)); };
  const text = h("div", { class: "secondary notify-text" + (long ? " notify-long" : ""), title: long && !open ? "Click to show the whole message" : null,
    onclick: long ? () => { if (!open || !window.getSelection()?.toString()) toggle(); } : null }, long && !open ? short() : m.message);
  li = h("li", {},
    h("div", { class: "name-cell" },
      h("div", { class: "primary" }, m.title || "(no title)"), text,
      long ? h("button", { type: "button", class: "btn btn-link btn-sm notify-more", "aria-expanded": String(open), onclick: toggle },
        open ? "Show less" : `Show all (${lines.length} line${lines.length === 1 ? "" : "s"})`) : null),
    h("span", { class: "muted small", style: "white-space:nowrap", title: fmtTime(m.time) }, fmtAgo(m.time)));
  return li;
}

function notifyHistory(onRetention) {
  let offset = 0, request = 0;
  const expanded = new Set();
  let size = Number(stored(NOTIFY_SIZE_KEY));
  if (!NOTIFY_SIZES.includes(size)) size = NOTIFY_SIZES[0];
  let seen = {};
  try { seen = JSON.parse(stored(NOTIFY_SEEN_KEY)) || {}; } catch (e) { /* damaged: start over */ }
  const kept = h("span", { class: "muted small" });
  const tabs = h("div", { class: "segmented notify-tabs", role: "tablist", "aria-label": "Topics" });
  const about = h("p", { class: "muted small" });
  const list = h("div", { role: "tabpanel" });
  const range = h("span", { class: "muted small num", "aria-live": "polite" });
  const newer = h("button", { class: "btn btn-secondary btn-sm", onclick: () => { offset = Math.max(0, offset - size); load(); } }, "Newer");
  const older = h("button", { class: "btn btn-secondary btn-sm", onclick: () => { offset += size; load(); } }, "Older");
  const sizes = h("select", { onchange: () => { size = Number(sizes.value); store(NOTIFY_SIZE_KEY, size); offset = 0; load(); } },
    NOTIFY_SIZES.map(n => h("option", { value: n, selected: n === size }, n)));
  const el = card("Recent notifications", kept, tabs, about, list,
    h("div", { class: "notify-pager" }, h("label", { class: "small" }, "Per page ", sizes), range, h("span", { class: "notify-step" }, newer, older)));

  const draw = r => {
    offset = r.offset;
    onRetention(r.retention);
    kept.textContent = `Last ${r.retention.days} day${r.retention.days === 1 ? "" : "s"}, up to ${r.retention.maxPerTopic} per topic`;
    // First visit in this browser: nothing counts as unread. The open page is read.
    for (const t of r.topics) if (!(t.kind in seen) && !t.error) seen[t.kind] = t.latest;
    const current = r.topics.find(t => t.kind === notifyTab);
    if (current && !current.error && offset === 0) { seen[current.kind] = current.latest; current.unread = 0; }
    store(NOTIFY_SEEN_KEY, JSON.stringify(seen));
    // Redrawing the tabs must not drop keyboard focus
    const focused = tabs.contains(document.activeElement) ? document.activeElement.dataset.kind : null;
    tabs.replaceChildren(...r.topics.map(t => h("button", { type: "button", role: "tab", "data-kind": t.kind,
      "aria-selected": String(t.kind === notifyTab),
      onclick: () => { if (notifyTab === t.kind) return; notifyTab = t.kind; offset = 0; load(); } },
      capital(t.topic), t.unread ? h("span", { class: "tab-badge", title: `${t.unread} unread` }, t.unread) : null)));
    if (focused) tabs.querySelector(`[data-kind="${focused}"]`)?.focus();
    about.textContent = NOTIFY_ABOUT[notifyTab] || "";
    list.replaceChildren(current && current.error ? h("div", { class: "empty" }, "Couldn't read this topic. Is the notification server running?")
      : r.messages.length ? h("ul", { class: "list notify-list" }, r.messages.map(m => notifyRow(m, expanded)))
      : h("div", { class: "empty" }, notifyTab === "logwatch" ? "No verdicts in the history yet." : "Nothing sent yet. Use “Send test” to try it."));
    range.textContent = r.total ? `${offset + 1}–${offset + r.messages.length} of ${r.total}` : "0 messages";
    newer.disabled = offset === 0;
    older.disabled = offset + r.messages.length >= r.total;
  };
  const load = () => {
    const mine = ++request;
    const args = ["--topic", notifyTab, "--limit", String(size), "--offset", String(offset)];
    for (const [kind, time] of Object.entries(seen)) if (Number.isInteger(time)) args.push("--seen", `${kind}=${time}`);
    return api("notify-recent", ...args).then(r => { if (mine === request) draw(r); })
      .catch(e => { if (mine !== request) return; list.replaceChildren(h("div", { class: "empty" }, "Couldn't load the notifications.")); toast(e.message, true); });
  };
  return { el, load, atStart: () => offset === 0 };
}

// How long the router keeps notifications (state.json, applied like other changes)
function retentionForm(reload) {
  const number = (min, max) => h("input", { type: "number", min, max, step: 1, class: "retention-field" });
  const days = number(1, 90), count = number(25, 5000);
  const err = hwErr();
  let edited = false;
  for (const input of [days, count]) input.addEventListener("input", () => { edited = true; });
  const el = card("History", null,
    h("label", { class: "field" }, h("span", {}, "Keep for (days)"), days, h("span", { class: "help" }, "1 to 90. The server deletes older messages.")),
    h("label", { class: "field" }, h("span", {}, "Messages per topic"), count, h("span", { class: "help" }, "25 to 5000. The newest are listed here; the rest stay on the server until they expire.")),
    err, h("div", { class: "card-actions" }, h("button", { class: "btn btn-primary btn-sm", onclick: () => {
      err.hidden = true;
      api("notify-retention-set", JSON.stringify({ days: Number(days.value), maxPerTopic: Number(count.value) }))
        .then(() => { edited = false; hwSaved("History setting saved", reload); }).catch(e => hwShowErr(err, e));
    } }, "Save")));
  return { el, show(r) { if (edited || el.contains(document.activeElement)) return; days.value = r.days; count.value = r.maxPerTopic; } };
}

function viewSolarWind(root) {
  const host = h("div", { class: "grid g-main" });
  root.append(host);
  let revealed = null;
  let retention = null, ready = false;
  const retentionCard = retentionForm(() => recent.load());
  const recent = notifyHistory(r => { retention = r; retentionCard.show(r); });
  const kindPill = k => h("span", { class: "pill" }, h("i", { class: "swatch", style: `border-radius:50%;background:${k === "flare" ? "var(--bad)" : "var(--primary)"}` }), k);
  const load = () => api("notify-info").then(info => {
    ready = !!info.configured;
    if (!info.enabled) {
      host.replaceChildren(card("Notifications are off", null, h("p", {}, "Set ", h("span", { class: "mono" }, "helios.solarWind.enable = true"), " in site.nix to get push notifications on your phone.")));
      return;
    }
    const exposureText = { local: "Home network and Tailscale only", proxy: "Public, through your reverse proxy", funnel: "Public, through Tailscale Funnel" }[info.exposure] || info.exposure;
    const copy = text => h("button", { class: "btn btn-plain btn-sm", onclick: () => navigator.clipboard.writeText(text).then(() => toast("Copied")) }, "Copy");
    const pw = revealed || "••••••••••••";
    host.replaceChildren(
      h("div", { class: "grid" }, recent.el),
      h("div", { class: "grid" },
        card("Notifications", info.configured ? statusEl("ok", "Ready") : statusEl("warn", "Starting up"),
          h("dl", { class: "kv" },
            h("dt", {}, "Reachable"), h("dd", {}, exposureText),
            h("dt", {}, "Server"), h("dd", { class: "mono" }, info.url || "—"),
            h("dt", {}, "Topics"), h("dd", {}, kindPill("flare"), " ", h("span", { class: "muted small" }, "urgent"), "  ", kindPill("aurora"), " ", h("span", { class: "muted small" }, "info"))),
          h("div", { style: "display:flex;gap:8px;margin-top:14px;flex-wrap:wrap" },
            h("button", { class: "btn btn-secondary btn-sm", onclick: () => api("notify-test", "flare").then(() => { toast("Flare sent"); setTimeout(recent.load, 800); }).catch(e => toast(e.message, true)) }, "Send test flare"),
            h("button", { class: "btn btn-secondary btn-sm", onclick: () => api("notify-test", "aurora").then(() => { toast("Aurora sent"); setTimeout(recent.load, 800); }).catch(e => toast(e.message, true)) }, "Send test aurora"))),
        retentionCard.el,
        card("Phone login", null, phoneLoginForm(info.user, load)),
        card("Subscribe on your phone", null,
          h("ol", { style: "margin:0;padding-left:18px;line-height:1.9" },
            h("li", {}, "Install the ", h("strong", {}, "ntfy"), " app (Android or iOS)."),
            h("li", {}, "Settings → Manage users → add this server with the login below."),
            h("li", {}, "Subscribe to ", h("span", { class: "mono" }, info.topics.flare), " and ", h("span", { class: "mono" }, info.topics.aurora), " on that server."),
            info.topics.admin ? h("li", {}, "On your own phone only, also ", h("span", { class: "mono" }, info.topics.admin),
              ": the passkey sign-in page's one-time codes, and an alert each time someone uses the admin password there. This login can read it, so keep the login to yourself.") : null,
            info.topics.logwatch ? h("li", {}, "Optional, on your own phone: ", h("span", { class: "mono" }, info.topics.logwatch),
              ": Log AI's verdict after every check, at low priority.") : null),
          h("dl", { class: "kv", style: "margin-top:12px" },
            h("dt", {}, "Server"), h("dd", { class: "mono" }, info.url || "—", info.url ? copy(info.url) : null),
            h("dt", {}, "Username"), h("dd", { class: "mono" }, info.user || "—"),
            h("dt", {}, "Password"), h("dd", { class: "mono" }, pw,
              revealed ? copy(revealed) : h("button", { class: "btn btn-plain btn-sm", onclick: () => api("notify-info", "--reveal").then(r => { revealed = r.password; load(); }) }, "Show"))),
          info.exposure === "local" ? h("p", { class: "muted small", style: "margin-bottom:0" }, "With exposure = \"local\", phones receive notifications only on your network or over Tailscale. Use \"funnel\" (no domain needed) or \"proxy\" to reach them anywhere.") : null)));
    if (retention) retentionCard.show(retention);
    return recent.load();
  }).catch(e => toast(e.message, true));
  load();
  // Only the newest page refreshes by itself, so older pages don't shift while being
  // read. Until the server is set up, the whole page does (not while a login is typed).
  every(20000, () => ready ? (recent.atStart() ? recent.load() : null)
    : [...host.querySelectorAll("input[type=password].login-field")].some(i => i.value) || document.activeElement?.classList.contains("login-field") ? null : load());
}

/* ----------------------------------------------------------------- router */
/* ------------------------------------------------------------- Networks */
// Short labels for the access flags, in display order
const ACCESS_UI = [
  ["admin", "Admin"], ["internet", "Internet"], ["filtered", "Filtered DNS"], ["mdns", "mDNS"], ["printing", "Printing"],
  ["upnp", "UPnP"], ["cast", "Cast to TVs"], ["forceNtp", "Forced NTP"], ["tailnet", "On tailnet"], ["quarantine", "Restrict unnamed"],
];
const reachText = n => n.access.reach === "all" ? "Every network"
  : n.access.reach.map(netInfo).filter(network => advancedOn() || network.role !== "mgmt")
    .map(network => network.label).join(", ") || "No other network";

function dnsTierFields(dns, key = null) {
  const tier = dns.tiers[key];
  const id = h("input", { value: key || "", disabled: !!key, maxlength: 24, pattern: "[a-z][a-z0-9\\-]{0,23}" });
  const label = h("input", { value: tier?.label || "", maxlength: 96 });
  const settings = tier?.filtering || { filtering: true, safeBrowsing: true,
    parental: ["family", "kids", "strict"].includes(key), safeSearch: ["kids", "strict"].includes(key),
    youtubeRestricted: ["kids", "strict"].includes(key), blockedServices: key === "strict" ? ["tiktok", "roblox", "discord"] : [] };
  const managed = h("input", { type: "checkbox", checked: !tier || !!tier.filtering, onchange: drawFiltering });
  const fields = [["filtering", "Ads and trackers"], ["safeBrowsing", "Malware and phishing"],
    ["parental", "Adult content"], ["safeSearch", "Safe Search"], ["youtubeRestricted", "YouTube Restricted Mode"]]
    .map(([name, text]) => [name, text, h("input", { type: "checkbox", checked: settings[name] })]);
  const blocked = h("input", { type: "text", value: (settings.blockedServices || []).join(", "), placeholder: "e.g. tiktok, roblox" });
  const filters = h("div", { class: "grid" },
    fields.map(([, text, input]) => h("label", { class: "switch" }, input, text)),
    h("label", { class: "field" }, h("span", {}, "Blocked service IDs"), blocked,
      h("span", { class: "help" }, "Enter AdGuard service IDs separated by commas.")));
  const filteringBox = h("fieldset", {}, h("legend", {}, "Filtering"),
    h("label", { class: "switch" }, managed, "Manage filtering here"), filters);
  const resolver = hwSelect(Object.entries(dns.resolvers).map(([id, item]) => [id, item.label]),
    tier?.resolver || "adguard", drawFiltering);
  resolver.disabled = key === "default";
  function drawFiltering() {
    filteringBox.hidden = resolver.value !== "adguard";
    filters.hidden = !managed.checked;
  }
  drawFiltering();
  return {
    body: [
      h("label", { class: "field" }, h("span", {}, "Profile ID"), id),
      h("label", { class: "field" }, h("span", {}, "Profile name"), label),
      h("label", { class: "field" }, h("span", {}, "Resolver"), resolver),
      filteringBox,
    ],
    value: () => ({ id: id.value.trim(), label: label.value.trim(), resolver: resolver.value,
      filtering: resolver.value === "adguard" && managed.checked
        ? { ...Object.fromEntries(fields.map(([name, , input]) => [name, input.checked])),
            blockedServices: blocked.value.split(/[\s,]+/).filter(Boolean) }
        : null }),
  };
}

function editDnsTier(dns, reload, key = null) {
  const fields = dnsTierFields(dns, key), error = hwErr();
  modal({ title: key ? "Edit DNS Profile" : "Add DNS Profile", body: [error, ...fields.body],
    foot: close => [
      h("button", { class: "btn btn-primary", onclick: ev => {
        const button = ev.currentTarget;
        button.disabled = true;
        api("podman-tier-set", JSON.stringify({ ...fields.value(), create: !key }))
          .then(() => { close(); hwSaved("DNS profile saved", reload); })
          .catch(e => hwShowErr(error, e)).finally(() => { button.disabled = false; });
      } }, "Save"),
      h("button", { class: "btn btn-link", onclick: close }, "Cancel")] });
}

function networkAdguardLink(dns, id, text = "Open AdGuard ↗", network = null) {
  const port = network ? dns.networkPorts?.[network]?.web : dns.appliedTiers?.[id]?.web;
  return port && dns.adminGateway ? h("a", { href: `http://${dns.adminGateway}:${port}/`,
    target: "_blank", rel: "noopener noreferrer", title: `Login file /var/lib/helios/adguard-${id}.json` }, text) : null;
}

function dnsTierManager(r, reload) {
  if (!Object.keys(r.resolvers || {}).length) return null;
  const policyKey = policy => JSON.stringify(Object.entries(policy || {}).sort(([a], [b]) => a.localeCompare(b)));
  return card("DNS Profiles", h("button", { class: "btn btn-secondary btn-sm", onclick: () => editDnsTier(r, reload) }, "Add DNS Profile"),
    h("p", { class: "muted small" }, "Choose a profile in Networks or Devices to set the resolver and filtering together."),
    h("div", { class: "table-wrap" }, h("table", {},
    h("thead", {}, h("tr", {}, ["Profile", "Resolver", "Filtering", "Actions"].map(label => h("th", {}, label)))),
    h("tbody", {}, Object.entries(r.tiers).map(([id, tier]) => {
      const isDefault = id === "default";
      const active = r.appliedTiers[id], saved = r.savedTiers.includes(id);
      const status = active ? (active.resolver !== tier.resolver || active.label !== tier.label
          || policyKey(active.filtering) !== policyKey(tier.filtering) ? "Pending apply" : "")
        : saved ? "Pending apply" : "Starts when assigned";
      return h("tr", {}, h("td", {}, h("strong", {}, tier.label),
        status ? h("div", { class: "muted small" }, status) : null),
        h("td", {}, isDefault ? "Shared AdGuard Home" : r.resolvers[tier.resolver]?.label || tier.resolver),
        h("td", {}, tier.resolver === "adguard" ? (tier.filtering ? "Managed here" : "AdGuard dashboard") : "Resolver settings"),
        h("td", { class: "actions" },
          networkAdguardLink(r, id),
          h("button", { class: "btn btn-secondary btn-sm", onclick: () => editDnsTier(r, reload, id) }, "Edit"),
          saved && !isDefault ? h("button", { class: "btn btn-link btn-sm", onclick: () => confirmDialog(
            `Remove ${tier.label}?`, "Apply removes the profile from service. Saved AdGuard data stays on disk.", "Remove profile")
            .then(ok => ok && api("podman-tier-remove", id).then(() => hwSaved("DNS profile removed", reload)).catch(e => toast(e.message, true)))
            .catch(e => toast(e.message, true)) }, "Remove") : null));
    })))));
}

function viewNetworks(root) {
  const load = () => loadNetworks().then(data => draw(data.dns || {}))
    .catch(e => root.replaceChildren(h("div", { class: "alert alert-bad" }, e.message)));
  const draw = dns => {
    const visibleNetworks = NETWORKS.filter(n => advancedOn() || n.role !== "mgmt");
    const tiers = dns.tiers || {};
    const hasVlanPorts = Object.keys(dns.networkPorts || {}).length > 0;
    const dnsCell = n => {
      const chosen = n.dnsTier || dns.siteNetworkTiers?.[n.name] || "default";
      const active = dns.networkTiers?.[n.name] || "default";
      const ports = dns.networkPorts?.[n.name];
      const changed = (hasVlanPorts && ports?.vlan !== n.vlan) || active !== chosen ||
        (dns.appliedTiers?.[active]?.resolver != null && dns.appliedTiers[active].resolver !== tiers[chosen]?.resolver);
      const webLabel = changed ? "Open active AdGuard" : "Open AdGuard";
      return h("td", {}, tiers[chosen]?.label || chosen,
        changed ? h("div", { class: "secondary small" }, "Pending apply") : null,
        ports ? h("div", { class: "small mono" }, `DNS :${ports.dns}`) : null,
        networkAdguardLink(dns, active, ports?.web ? `${webLabel} :${ports.web} ↗` : `${webLabel} ↗`,
          hasVlanPorts ? n.name : null));
    };
    const rows = visibleNetworks.map(n => h("tr", {},
      h("td", {}, vlanPill(n.name), h("div", { class: "secondary mono small" }, n.name)),
      h("td", { class: "mono" }, String(n.vlan)),
      h("td", { class: "mono" }, `${n.prefix}.0/24`, h("div", { class: "secondary small" }, n.ipv6 ? `IPv6 ${n.ipv6}` : "IPv4 only")),
      h("td", {}, (ROLES[n.role] || {}).label || n.role, n.overrides.length ? h("div", { class: "secondary small", title: n.overrides.join(", ") }, "customised") : null),
      h("td", {}, h("div", { class: "chips" }, ...ACCESS_UI.filter(([k]) => n.access[k]).map(([k, l]) => h("span", { class: "badge", title: ACCESS_HELP[k] || "" }, l))),
        h("div", { class: "secondary small" }, "Reaches: " + reachText(n))),
      dnsCell(n),
      h("td", { class: "num" }, String(n.devices)),
      h("td", { class: "actions" }, h("button", { class: "btn btn-secondary btn-sm", onclick: () => editNetwork(n, load, dns) }, "Edit"))));
    // Who may open connections to whom (internet and casting shown separately)
    const cell = (from, to) => {
      if (from.name === to.name) return h("td", { class: "muted", style: "text-align:center" }, "·");
      const ok = from.access.reach === "all" || from.access.reach.includes(to.name);
      return h("td", { style: "text-align:center", title: `${from.label} → ${to.label}` },
        ok ? h("span", { style: "color:var(--ok)" }, "✓") : from.access.cast ? h("span", { class: "muted small", title: "Existing casting targets" }, "TVs") : h("span", { class: "muted" }, "—"));
    };
    root.replaceChildren(h("div", { class: "grid" },
      card("Networks", h("button", { class: "btn btn-primary btn-sm", onclick: () => editNetwork(null, load, dns) }, "Add network"),
        h("div", { class: "alert alert-info small" }, "Each network is a VLAN on the trunk. HeliOS sets up the router side; your switch ports and Wi-Fi SSIDs must carry the same VLAN ids."),
        h("div", { class: "table-wrap" }, h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Network"), h("th", {}, "VLAN"), h("th", {}, "Subnet"), h("th", {}, "Role"),
          h("th", {}, "Access"), h("th", {}, "DNS Profile"), h("th", { class: "num" }, "Devices"), h("th", { class: "actions" }, ""))), h("tbody", {}, ...rows)))),
      card("Who can reach whom", h("span", { class: "muted small" }, "rows open connections to columns"),
        h("div", { class: "table-wrap" }, h("table", { class: "small" }, h("thead", {}, h("tr", {}, h("th", {}, "From ↓  To →"), ...visibleNetworks.map(n => h("th", { style: "text-align:center" }, vlanPill(n.name))),
          h("th", { style: "text-align:center" }, "Internet"))),
          h("tbody", {}, ...visibleNetworks.map(f => h("tr", {}, h("td", {}, vlanPill(f.name)), ...visibleNetworks.map(t => cell(f, t)),
            h("td", { style: "text-align:center" }, f.access.internet ? h("span", { style: "color:var(--ok)" }, "✓") : h("span", { class: "muted" }, "—"))))))),
        h("div", { class: "muted small", style: "margin-top:8px" }, "Replies always flow back. Admin networks and Tailscale can also manage the router. Manage service access in Firewall."))));
  };
  load();
}

function editNetwork(n, reload, dns) {
  const isNew = !n;
  const freeVlan = () => { for (let v = 60; v < 4094; v += 10) if (v !== 60 && !NETWORKS.some(x => x.vlan === v)) return v; return 2; };
  const firstRole = Object.keys(ROLES).includes("guest") ? "guest" : Object.keys(ROLES)[0];
  const model = n ? { from: n.name, name: n.name, label: n.label, vlan: n.vlan, prefix: n.prefix, ipv6: n.ipv6, role: n.role, color: n.color,
      access: JSON.parse(JSON.stringify(n.access)) }
    : (() => { const v = freeVlan(); return { name: "", label: "", vlan: v, prefix: `10.${v % 256}.0`, ipv6: null, role: firstRole,
      color: ROLES[firstRole].color, access: JSON.parse(JSON.stringify(ROLES[firstRole].access)) }; })();
  const err = h("div", { class: "alert alert-bad", hidden: true });
  const text = (key, attrs = {}) => h("input", { type: "text", value: model[key] ?? "", autocomplete: "off", ...attrs,
    oninput: ev => { model[key] = attrs.type === "number" ? Number(ev.target.value) : ev.target.value.trim(); } });
  const roleBox = h("div", { class: "radio-cards" }), accessBox = h("div");
  const drawRoles = () => roleBox.replaceChildren(...Object.entries(ROLES).filter(([key]) => advancedOn() || key !== "mgmt").map(([k, r]) => h("label", { class: "radio-card" + (model.role === k ? " on" : "") },
    h("input", { type: "radio", name: "role", checked: model.role === k, onchange: () => {
      model.role = k; model.access = JSON.parse(JSON.stringify(r.access)); if (isNew || !model.colorTouched) model.color = r.color;
      colorIn.value = model.color; drawRoles(); drawAccess(); } }),
    h("div", {}, h("strong", {}, r.label), h("span", {}, r.desc)))));
  const others = NETWORKS.filter(x => x.name !== n?.name && (advancedOn() || x.role !== "mgmt"));
  const drawAccess = () => {
    const base = ROLES[model.role].access;
    const changed = k => JSON.stringify(model.access[k]) !== JSON.stringify(base[k]);
    accessBox.replaceChildren(
      h("div", { style: "display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 18px;margin-bottom:14px" },
        ...ACCESS_UI.map(([k, l]) => h("label", { class: "switch", title: ACCESS_HELP[k] || "" },
          h("input", { type: "checkbox", checked: !!model.access[k], onchange: ev => { model.access[k] = ev.target.checked; drawAccess(); } }),
          h("span", {}, h("strong", {}, l), changed(k) ? h("span", { class: "badge", style: "margin-left:6px" }, "changed") : null,
            h("div", { class: "muted small" }, ACCESS_HELP[k] || ""))))),
      h("div", { class: "field" }, h("span", { style: "display:block;font-weight:600;margin-bottom:6px" }, "Can open connections to",
          changed("reach") ? h("span", { class: "badge", style: "margin-left:6px" }, "changed") : null),
        h("label", { class: "switch", style: "margin-bottom:8px" }, h("input", { type: "checkbox", checked: model.access.reach === "all",
          onchange: ev => { model.access.reach = ev.target.checked ? "all" : []; drawAccess(); } }), h("strong", {}, "Every network")),
        model.access.reach === "all" ? "" : h("div", { class: "suggest" }, ...others.map(o => h("label", { class: "switch", style: "margin-right:14px" },
          h("input", { type: "checkbox", checked: model.access.reach.includes(o.name), onchange: ev => {
            const set = new Set(model.access.reach); ev.target.checked ? set.add(o.name) : set.delete(o.name); model.access.reach = [...set]; } }),
          vlanPill(o.name)))),
        h("span", { class: "help" }, "Replies always come back, so this only limits who can start a connection.")));
  };
  const colorIn = h("input", { type: "color", value: model.color, oninput: ev => { model.color = ev.target.value; model.colorTouched = true; } });
  const v6Box = h("div");
  const drawV6 = () => v6Box.replaceChildren(h("label", { class: "switch", style: "margin-bottom:6px" },
      h("input", { type: "checkbox", checked: !!model.ipv6, onchange: ev => { model.ipv6 = ev.target.checked ? "0x" + (model.vlan % 256).toString(16) : null; drawV6(); } }),
      h("strong", {}, "IPv6")),
    model.ipv6 ? h("label", { class: "field" }, h("span", {}, "IPv6 subnet id"), text("ipv6", { class: "mono", style: "width:8em" }),
      h("span", { class: "help" }, "Which /64 of the ISP's delegated /56 (0x0–0xff).")) : "");
  drawRoles(); drawAccess(); drawV6();
  const tiers = Object.entries(dns.tiers || {}).map(([key, tier]) => [key, tier.label]);
  const siteTier = dns.siteNetworkTiers?.[n?.name] || "default";
  let chosenTier = n?.dnsTier || "";
  const tierSelect = hwSelect([["", `Follow site.nix (${dns.tiers?.[siteTier]?.label || siteTier})`], ...tiers],
    chosenTier, value => { chosenTier = value; });
  const body = [
    err,
    h("div", { style: "display:grid;grid-template-columns:2fr 1fr auto;gap:0 16px" },
      h("label", { class: "field" }, h("span", {}, "Label"), text("label", { placeholder: "e.g. Guests" })),
      h("label", { class: "field" }, h("span", {}, "Interface name"), text("name", { class: "mono", placeholder: "e.g. guest" })),
      h("label", { class: "field" }, h("span", {}, "Colour"), colorIn)),
    h("div", { style: "display:grid;grid-template-columns:1fr 2fr;gap:0 16px" },
      h("label", { class: "field" }, h("span", {}, "VLAN id"), text("vlan", { type: "number", min: 2, max: 4094, class: "mono" })),
      h("label", { class: "field" }, h("span", {}, "Subnet"), h("div", { style: "display:flex;align-items:center;gap:6px" },
        text("prefix", { class: "mono", placeholder: "10.70.0", style: "width:10em" }), h("span", { class: "mono muted" }, ".0/24")),
        h("span", { class: "help" }, "Router is .1, fixed IPs .20–.99, DHCP .100–.250. Changing it moves this network's fixed IPs."))),
    v6Box,
    tiers.length ? h("label", { class: "field" }, h("span", {}, "DNS Profile"), tierSelect,
      h("span", { class: "help" }, "Manage profiles in Networks → DNS & filtering.")) : null,
    h("div", { class: "field" }, h("span", { style: "display:block;font-weight:600;margin-bottom:6px" }, "Role"), roleBox,
      h("span", { class: "help" }, "Picking a role resets the switches below to its defaults; anything you change afterwards is kept even if the role's defaults change later.")),
    accessBox,
  ];
  modal({
    title: isNew ? "Add network" : `Edit ${n.label}`, body, wide: true,
    foot: close => [
      h("button", { class: "btn btn-primary", onclick: () => {
        const payload = { ...model, label: model.label || model.name }; delete payload.colorTouched; if (isNew) delete payload.from;
        if (tiers.length) payload.dnsTier = chosenTier || null;
        api("network-set", JSON.stringify(payload)).then(r => {
          close(); toast(`${r.network.label} saved — apply to activate`); reload(); refreshPending();
        }).catch(e => { err.hidden = false; err.textContent = e.message; err.scrollIntoView({ block: "nearest" }); });
      } }, isNew ? "Add network" : "Save"),
      h("button", { class: "btn btn-link", onclick: close }, "Cancel"),
      h("span", { class: "spacer" }),
      !isNew ? h("button", { class: "btn btn-link", style: "color:var(--bad)", disabled: n.devices > 0,
        title: n.devices ? "Move or forget its devices first" : "", onclick: () => confirmDialog(`Remove ${n.label}?`,
          `VLAN ${n.vlan} and ${n.prefix}.0/24 go away when you apply.`, "Remove network", true).then(ok => ok && api("network-remove", n.name).then(() => {
            close(); toast(`${n.label} removed — apply to activate`); reload(); refreshPending(); }).catch(e => { err.hidden = false; err.textContent = e.message; })) },
        n.devices ? `Remove (has ${n.devices} device${n.devices === 1 ? "" : "s"})` : "Remove network") : null,
    ],
  });
}

/* ------------------------------------------------------------- Hardware */
// Drivers phase 1 (docs/drivers.md): detection suggestions, router ports, manual
// switch/AP checklists, UPS (NUT), driver list, security scan. All data comes from
// `helios-ctl hardware`; edits go through hardware-set / hardware-remove / driver-set.
const HW_MODES = [["unused", "Unused"], ["access", "Access"], ["trunk", "Trunk"], ["wan", "WAN"]];
const HW_KIND = { switch: "Switch", ap: "Access point", router: "Router", ups: "UPS" };
const hwSlug = t => {
  let id = String(t || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32).replace(/-+$/, "");
  if (id && !/^[a-z]/.test(id)) id = ("d-" + id).slice(0, 32).replace(/-+$/, "");
  return id;
};
const hwSelect = (opts, value, onchange, attrs = {}) => {
  const list = opts.slice();
  if (value && !list.some(([v]) => v === value)) list.push([value, `${value} (missing)`]);
  return h("select", { ...attrs, onchange: ev => onchange(ev.target.value) },
    list.map(([v, l]) => h("option", { value: v, selected: v === value }, l)));
};
const hwNetSelect = (value, onchange) => hwSelect(NETWORKS.map(n => [n.name, n.label]), value, onchange);
const hwSpeed = m => m >= 1000 ? `${m / 1000} Gb/s` : `${m} Mb/s`;
const hwErr = () => h("div", { class: "alert alert-bad", hidden: true });
const hwShowErr = (el, e) => { el.hidden = false; el.textContent = e.message || String(e); el.scrollIntoView({ block: "nearest" }); };
const hwSaved = (msg, reload) => { toast(`${msg} — apply to activate`); refreshPending(); return reload(); };
const deep = o => JSON.parse(JSON.stringify(o));

// Port mode → fields. `p` is a draft port: {mode, network, networks, wan}
function hwSetMode(p, mode) {
  p.mode = mode;
  if (mode === "access" && !p.network) p.network = (NETWORKS[0] || {}).name;
  if (mode === "trunk" && !p.networks) { p.networks = "all"; p.wan = false; }
}
function hwPortSettings(p, redraw, wanText) {
  if (p.mode === "access") return hwNetSelect(p.network, v => { p.network = v; });
  if (p.mode === "trunk") {
    const all = p.networks === "all";
    return h("div", { class: "port-trunk" },
      h("label", { class: "switch" }, h("input", { type: "checkbox", checked: all,
        onchange: ev => { p.networks = ev.target.checked ? "all" : []; redraw(); } }), "All networks"),
      all ? null : h("div", { class: "suggest" }, NETWORKS.map(n => h("label", { class: "switch" },
        h("input", { type: "checkbox", checked: p.networks.includes(n.name), onchange: ev => {
          const set = new Set(p.networks); ev.target.checked ? set.add(n.name) : set.delete(n.name); p.networks = [...set]; } }),
        vlanPill(n.name)))),
      h("label", { class: "switch" }, h("input", { type: "checkbox", checked: !!p.wan, onchange: ev => { p.wan = ev.target.checked; } }), "Carry WAN VLAN"));
  }
  if (p.mode === "wan") return h("span", { class: "muted small" }, wanText);
  return h("span", { class: "muted small" }, "Nothing connected through this port");
}
function hwCleanPort(p) {
  const o = p.match ? { match: p.match } : { port: p.port };
  if (p.label) o.label = p.label;
  o.mode = p.mode;
  if (p.mode === "access") o.network = p.network;
  if (p.mode === "trunk") { o.networks = p.networks; o.wan = !!p.wan; }
  if (p.note) o.note = p.note;
  return o;
}

const upsState = info => {
  const flags = String((info || {}).status || "").split(/\s+/).filter(Boolean);
  if (!flags.length) return { kind: "warn", text: "No reading" };
  if (flags.includes("LB")) return { kind: "bad", text: "Low battery" };
  if (flags.includes("OB")) return { kind: "warn", text: "On battery" };
  if (flags.includes("OL")) return { kind: "ok", text: flags.includes("CHRG") ? "On mains, charging" : "On mains" };
  return { kind: "warn", text: flags.join(" ") };
};
const fmtMin = s => s === null || s === undefined ? "—" : `${Math.round(s / 60)} min`;

/* Drivers and Security scan cards: shown on Hardware & drivers */
function driversCard(hw, load) {
  const rows = hw.drivers.map(d => h("li", { class: "drv" },
    h("span", { class: "lhs", style: "align-items:flex-start" }, h("span", {},
      h("strong", {}, d.label || d.name), " ", d.builtin ? h("span", { class: "badge" }, "built in") : null, d.always ? h("span", { class: "badge", style: "margin-left:4px" }, "always on") : null,
      h("div", { class: "muted small" }, d.desc),
      h("div", { class: "chips", style: "margin-top:4px" }, ...(d.capabilities || []).map(c => h("span", { class: "badge media" }, c))))),
    h("label", { class: "switch", title: d.always ? "This driver is always on" : "" },
      h("input", { type: "checkbox", checked: d.always || d.enabled, disabled: !!d.always, onchange: ev => {
        const on = ev.target.checked;
        api("driver-set", JSON.stringify({ name: d.name, enabled: on, ...(on || d.name === "nut" ? (d.settings || {}) : {}) }))
          .then(() => hwSaved(`${d.label || d.name} ${on ? "enabled" : "disabled"}`, load)).catch(e => { toast(e.message, true); ev.target.checked = !on; });
      } }))));
  return card("Drivers", null, h("ul", { class: "list" }, rows),
    h("div", { class: "muted small", style: "margin-top:10px" }, "More drivers (switches, access points from specific vendors) will come from the HeliOS driver catalog, scanned and signed before you can install them."));
}

/* --- 6. Security scan */
function securityCard(hw) {
  const sc = hw.security;
  if (!sc) return card("Security scan", null, h("div", { class: "empty" }, "The weekly scan hasn't run yet."));
  if (sc.ok === false) {
    const last = sc.lastScan;
    return card("Security scan", h("span", { class: "muted small" }, `Tried ${fmtAgo(sc.time)}`),
      h("div", { class: "chips", style: "margin-bottom:10px" }, h("span", { class: "chip sev-warn" }, h("span", { class: "dot warn" }), " couldn't run")),
      h("div", {}, `The vulnerability scan couldn't run: ${sc.reason || "unknown reason"}.`),
      sc.stderr ? h("pre", { class: "mono small", style: "white-space:pre-wrap;margin-top:8px" }, sc.stderr) : null,
      h("div", { class: "muted small", style: "margin-top:8px" }, last && last.time
        ? `Last successful scan ${fmtAgo(last.time)}: ${last.total} finding${last.total === 1 ? "" : "s"} (${last.critical || 0} critical, ${last.high || 0} high).`
        : "No scan has finished yet."));
  }
  const sev = [["critical", "bad"], ["high", "bad"], ["medium", "warn"], ["low", "ok"]];
  return card("Security scan", h("span", { class: "muted small" }, `Last run ${fmtAgo(sc.time)}`),
    h("div", { class: "chips", style: "margin-bottom:10px" }, h("span", { class: "badge" }, `${sc.total} finding${sc.total === 1 ? "" : "s"}`),
      ...sev.map(([k, kind]) => h("span", { class: "chip sev-" + kind }, h("span", { class: `dot ${sc[k] ? kind : "idle"}` }), ` ${sc[k] || 0} ${k}`))),
    (sc.top || []).length ? h("div", { class: "table-wrap" }, h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Package"), h("th", {}, "Version"), h("th", {}, "CVE"), h("th", { class: "num" }, "Score"))),
      h("tbody", {}, ...sc.top.map(f => h("tr", {}, h("td", {}, h("strong", {}, f.name)), h("td", { class: "mono small" }, f.version || "—"),
        h("td", { class: "mono small" }, /^CVE-\d{4}-\d{4,}$/.test(f.cve || "") ? h("a", { href: `https://nvd.nist.gov/vuln/detail/${f.cve}`, target: "_blank", rel: "noopener noreferrer" }, f.cve) : (f.cve || "—")),
        h("td", { class: "num" }, f.score === null || f.score === undefined ? "—" : String(f.score)))))))
      : h("div", { class: "muted" }, "No findings to show."),
    h("div", { class: "muted small", style: "margin-top:8px" }, "vulnix checks the packages on the router against known vulnerabilities once a week. Updating HeliOS usually clears them."));
}


function viewHardware(root) {
  let routerDraft = null;                    // {device, fresh}: suggestion prefill, kept across redraws
  const load = () => Promise.all([loadNetworks(), api("hardware")]).then(([, hw]) => { draw(hw); })
    .catch(e => root.replaceChildren(h("div", { class: "alert alert-bad" }, e.message)));
  const draw = hw => {
    const cards = [suggestionsCard(hw), portsCard(hw), manualCard(hw), upsCard(hw), driversCard(hw, load), securityCard(hw)].filter(Boolean);
    root.replaceChildren(h("div", { class: "grid" }, ...cards));
  };

  // Aethon (docs/aethon-controller.md): pairing, surveys and owner-granted changes for one AP, shown in its Hardware entry.
  function aethonTools(hw) {
    const radius = hw.radius || {};
    const survey = d => api("aethon", "survey", d.id).then(r => {
      load();   // The survey is now the AP's latest snapshot: show its Wi-Fi table and Move buttons behind this dialog
      const inv = r.inventory;
      modal({ title: d.label + " — Aethon inventory", wide: true, body: [
        h("p", {}, "What the AP reports right now. To change where a Wi-Fi network goes, use Move in its Hardware entry; to change what HeliOS expects, use Edit. Station VLAN and PPSK forwarding are not qualified."),
        h("p", {}, [inv.model, inv.revision, inv.firmwareBuild].filter(Boolean).join(" · ")),
        inv.model === "RT-AX88U" ? h("div", { class: "alert alert-info small" },
          "AX88U Merlin 388.13: guest SSID tagged forwarding was physically demonstrated; persistence and remote writes are not qualified. Individual station VLAN moves are unsupported.") : null,
        h("p", {}, "Radios: " + (inv.radios.join(", ") || "unknown")),
        h("p", {}, "Capabilities: " + (r.advertisedMethods.join(", ") || "no remote assignment methods") + " · " +
          (r.writeSupported ? `changes allowed by the AP's owner: ${(r.grants || []).length} network move${(r.grants || []).length === 1 ? "" : "s"}, ${(r.renameSlots || []).length} rename${(r.renameSlots || []).length === 1 ? "" : "s"}` : "read-only agent")),
        r.writeSupported ? null : h("p", { class: "muted small" }, "This agent doesn't accept changes. Network moves and renames need Aethon 0.1.0-alpha.4 or later and a grant on the AP."),
        h("h3", {}, "SSID slots — desired versus observed"),
        h("div", { class: "table-wrap" }, h("table", {}, h("thead", {}, h("tr", {}, ...["Slot / SSID", "Desired", "Observed bridge / VLAN", "Status"].map(x => h("th", {}, x)))),
          h("tbody", {}, (r.assignments || []).map(slot => h("tr", {},
            h("td", {}, [slot.slot, slot.interface, slot.ssid && ssidShown(slot.ssid), slot.authentication, slot.enabled === false ? "disabled" : null].filter(Boolean).join(" · ")),
            h("td", {}, slot.desiredNetwork || "Not assigned"),
            h("td", {}, [slot.bridge, slot.observedVlan == null ? "VLAN unknown" : "VLAN " + slot.observedVlan, slot.taggedParent].filter(Boolean).join(" · ")),
            h("td", {}, slot.status === "topology-match" ? "Topology matches (not dataplane verified)" : slot.status)))))),
        h("h3", {}, "Wireless associations"),
        inv.wirelessClients ? h("div", {},
          h("p", { class: "muted small" }, inv.wirelessClients.complete ? "Complete association survey at request time." : "Partial association survey; missing clients are not necessarily disconnected."),
          h("ul", {}, inv.wirelessClients.interfaces.map(i => h("li", {}, i.interface + " · " +
            (i.associationAvailable ? "Associations available" : "Associations unavailable") + " · AP isolation " +
            (i.apIsolate === null ? "unknown" : i.apIsolate ? "reported on" : "reported off")))),
          h("p", { class: "muted small" }, "AP isolation flags do not verify isolation between BSSs, wired peers or APs. Station VLANs remain unknown."),
          h("div", { class: "table-wrap" }, h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Station MAC"), h("th", {}, "Interface"), h("th", {}, "VLAN"))),
            h("tbody", {}, inv.wirelessClients.clients.map(c => h("tr", {}, h("td", { class: "mono" }, c.mac), h("td", {}, c.interface), h("td", {}, "Unknown"))))))
        ) : h("p", { class: "muted small" }, "Association discovery unavailable on this agent."),
        h("h3", {}, "Network topology"),
        inv.topology ? h("div", {},
          h("p", { class: "muted small" }, inv.topology.complete ? "Linux topology observed; not verified forwarding." : "Incomplete topology; do not plan changes from this survey."),
          h("ul", {}, inv.topology.bridges.map(b => h("li", {}, b.name + ": " + b.members.join(", ")))),
          h("ul", {}, inv.topology.vlans.map(v => h("li", {}, v.name + " · VLAN " + v.vlan + " · parent " + v.parent))),
          h("p", { class: "muted small" }, "Carrier detected: " + (inv.topology.links.filter(l => l.carrier === true).map(l => l.name).join(", ") || "none reported") + ". Carrier alone does not establish the uplink.")
        ) : h("p", { class: "muted small" }, "Topology discovery unavailable on this agent.")
      ], foot: close => [
        h("button", { class: "btn btn-secondary", onclick: close }, "Close")
      ] });
    }).catch(e => { toast(e.message, true); load(); });
    const guide = text => h("a", { href: AETHON_GUIDE, target: "_blank", rel: "noopener noreferrer" }, text);
    const copy = text => h("button", { class: "btn btn-plain btn-sm", onclick: () => navigator.clipboard.writeText(text).then(() => toast("Copied")) }, "Copy");
    const field = (label, input, help) => h("label", { class: "field" }, h("span", {}, label), input, help ? h("span", { class: "help" }, help) : null);
    // Step 2: the command to run on the AP (when just issued) and the fingerprint it prints.
    const finish = (d, info) => {
      const err = hwErr();
      const pin = h("input", { type: "text", class: "mono", autocomplete: "off", spellcheck: "false", placeholder: "64 characters printed at the end of the command" });
      const steps = info.command ? [
        h("p", {}, h("strong", {}, "1. "), "Sign in to the access point with SSH. On ASUS, enable it under Administration → System → Enable SSH (LAN only)."),
        h("p", {}, h("strong", {}, "2. "), "Paste and run this command. It downloads Aethon ", h("span", { class: "mono" }, info.release),
          ", checks it against the copy HeliOS expects, installs it in ", h("span", { class: "mono" }, "/jffs/aethon"),
          ", starts it on port " + info.port + " and makes it start at boot:"),
        h("textarea", { class: "mono", readonly: true, rows: 6, style: "width:100%", "aria-label": "Setup command", onfocus: ev => ev.target.select() }, info.command),
        h("div", { class: "card-actions" }, copy(info.command)),
        h("p", {}, h("strong", {}, "3. "), "When it finishes, the command prints a certificate fingerprint. Paste it here:")
      ] : [h("p", {}, "Paste the certificate fingerprint printed by the setup command you ran on " + info.address + ". Lost it? Run the command again, or choose Set up for a new one.")];
      modal({ title: "Set up " + d.label, wide: true, body: [...steps, err, field("Certificate fingerprint", pin),
        h("p", { class: "muted small" }, "HeliOS keeps the access token itself; it is never shown or typed. The command works for 24 hours. ", guide("Step-by-step guide"))],
      foot: close => [
        h("button", { class: "btn btn-primary", onclick: () => { err.hidden = true;
          apiInput(JSON.stringify({ pin: pin.value.trim().toLowerCase() }), "aethon", "pair", d.id)
            .then(() => { close(); toast("Paired " + d.label); load(); }).catch(e => hwShowErr(err, e)); } }, "Finish pairing"),
        h("button", { class: "btn btn-link", onclick: () => { close(); load(); } }, "Close")] });
    };
    // Step 1: where Aethon will listen and which binary the AP needs.
    const aethonSetUp = d => {
      const err = hwErr(), pend = ((hw.aethon || {})[d.id] || {}).pending || {};
      const address = h("input", { type: "text", class: "mono", value: pend.address || "", placeholder: "e.g. 10.30.0.5", autocomplete: "off" });
      const port = h("input", { type: "number", min: 1, max: 65535, value: String(pend.port || 9443) });
      const arch = h("select", {}, ...AETHON_CPUS.map(([value, label]) => h("option", { value, selected: value === (pend.arch || AETHON_CPUS[0][0]) }, label)));
      modal({ title: "Set up " + d.label, body: [
        h("p", {}, "HeliOS gives you one command to run on the access point. It installs Aethon, which lets HeliOS see the AP's radios, Wi-Fi networks, connected devices and VLANs."),
        h("p", { class: "muted small" }, "Aethon is in alpha. It supports ASUS access points running Asuswrt-Merlin 388 in AP mode. HeliOS only reads from the AP until you allow changes on the AP itself. ", guide("Guide")),
        err,
        field("Access point's IPv4 address", address, "Its fixed address on one of your networks, ideally the management network."),
        field("Port", port, "Keep 9443 unless something else on the AP uses it. ASUS uses 8443 for its own web page."),
        field("Processor", arch, "The RT-AX88U and most current ASUS models are 64-bit ARM.")],
      foot: close => [
        h("button", { class: "btn btn-primary", onclick: () => { err.hidden = true;
          apiInput(JSON.stringify({ address: address.value.trim(), port: Number(port.value), arch: arch.value }), "aethon", "prepare", d.id)
            .then(r => { close(); finish(d, r); }).catch(e => hwShowErr(err, e)); } }, "Get command"),
        h("button", { class: "btn btn-link", onclick: close }, "Cancel")] });
    };
    // For agents set up by hand with `aethon setup` (it prints all four values).
    const pair = d => formDialog({
      title: "Pair " + d.label + " manually",
      intro: "For an AP set up by hand with “aethon setup”, which prints these four values. Copy the fingerprint from the AP itself, not over the network.",
      fields: [
        { key: "address", label: "Management IPv4 address" },
        { key: "port", label: "HTTPS port", placeholder: "9443" },
        { key: "pin", label: "Certificate SHA-256 (64 lowercase hex characters)", mono: true },
        { key: "token", label: "AP bearer token", type: "password", mono: true }
      ],
      okLabel: "Verify and pair",
      submit: v => apiInput(JSON.stringify({ ...v, port: Number(v.port || 9443) }), "aethon", "pair", d.id).then(load)
    });
    // Owner-granted writes (Aethon 0.1.0-alpha.4+): guest SSID → VLAN moves and SSID renames.
    const code = text => h("span", { class: "mono" }, text);
    const ssidLabel = slot => slot.ssid ? `“${ssidShown(slot.ssid)}”` : slot.slot;
    const clock = left => `${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, "0")}`;
    // Watches a staged change: HeliOS confirms once a device on the slot has a lease on the new network.
    const changeDialog = (d, change, slotName) => {
      const status = h("div", {}), footBox = h("div", { style: "display:contents" });
      let left = change.remainingSeconds, timer = null, poll = null, busy = false, finished = false, last = null;
      const m = modal({ title: `Moving ${slotName} on ${d.label}`, wide: true, body: [status], foot: () => footBox,
        onClose: () => { clearInterval(timer); clearTimeout(poll); load(); } });
      const setFoot = (...btns) => footBox.replaceChildren(...btns.filter(Boolean));
      const end = (kind, text) => {
        finished = true; clearInterval(timer); clearTimeout(poll);
        status.replaceChildren(h("div", { class: "alert alert-" + kind }, text));
        setFoot(h("button", { class: "btn btn-primary", onclick: m.close }, "Close"));
      };
      const reasons = {
        unverified: `No device on ${slotName} got an address on ${change.label} in time, so HeliOS undid the change.`,
        expired: `The time to confirm ran out, so the AP put ${slotName} back on its main LAN.`,
        "confirm-failed": `The AP refused to keep the change, so HeliOS undid it.`,
        operator: `Undone. ${slotName} is back on the AP's main LAN.`,
      };
      const outcome = r => {
        const res = r.result;
        if (res.outcome === "confirmed") return end("ok", `${slotName} is now on ${change.label} (VLAN ${change.vlan}). The AP keeps it there after reboots and Wi-Fi restarts.`);
        if (res.outcome === "rolled-back") return end("warn", (reasons[res.reason] || "The change was undone.") + (res.detail ? " " + res.detail : ""));
        last = res;
        left = res.remainingSeconds;
        draw();
      };
      const step = (action, input) => {
        if (busy || finished) return Promise.resolve();
        busy = true; clearTimeout(poll);
        return apiInput(JSON.stringify(input || {}), "aethon", action, d.id).then(outcome)
          .catch(e => { if (!finished) { last = { ...(last || {}), error: e.message }; draw(); } })
          .finally(() => { busy = false; if (!finished) poll = setTimeout(() => step("check"), 3000); });
      };
      const draw = () => {
        const ev = (last || {}).evidence;
        const ask = (last || {}).outcome === "needs-acceptance";
        const what = !ev ? "Checking…"
          : ask ? `No devices are connected to ${slotName}, so HeliOS can't check that ${change.label} works for it.`
          : !ev.available ? `The AP can't list the devices on ${slotName}, so HeliOS can't check the new network.`
          : ev.stations ? `${ev.stations} device${ev.stations === 1 ? "" : "s"} connected; waiting for one to get an address on ${change.label}…`
          : "Waiting for devices to reconnect…";
        status.replaceChildren(...[
          h("div", { class: "countdown" }, h("div", { class: "big" }, clock(Math.max(0, left))),
            h("div", {}, h("strong", {}, `${slotName} is on ${change.label} (VLAN ${change.vlan}) for now.`),
              h("div", { class: "small" }, what),
              h("div", { class: "small" }, "If HeliOS can't confirm it in time, the AP puts the network back on its main LAN by itself. Closing this dialog leaves that to the AP."))),
          (last || {}).error ? h("div", { class: "alert alert-bad small" }, last.error) : null].filter(Boolean));
        setFoot(
          ask ? h("button", { class: "btn btn-primary", onclick: () => step("confirm", { acceptNoClients: true }) }, "Keep without checking") : null,
          h("button", { class: "btn btn-secondary", onclick: () => { clearTimeout(poll); busy = false;
            apiInput("{}", "aethon", "rollback", d.id).then(outcome).catch(e => { if (!finished) { last = { ...(last || {}), error: e.message }; draw(); } }); } }, "Undo now"),
          h("button", { class: "btn btn-link", onclick: m.close }, "Close"));
      };
      draw();
      timer = setInterval(() => { if (left > 0) { left -= 1; const big = status.querySelector(".big"); if (big) big.textContent = clock(left); } }, 1000);
      step("check");
    };
    // Preview first: the AP lists what it will do and anything that blocks it.
    const moveDialog = (d, slot, network, choice) => {
      const err = hwErr(), body = h("div", {}, h("p", { class: "muted" }, "Asking the AP what this would do…"));
      let ready = false;
      const go = h("button", { class: "btn btn-primary", disabled: true, onclick: () => {
        if (!ready) return;
        go.disabled = true; err.hidden = true; go.textContent = "Moving…";
        apiInput(JSON.stringify({ slot: slot.slot, network, seconds: 120 }), "aethon", "stage", d.id)
          .then(r => { m.close(); changeDialog(d, r.change, ssidLabel(slot)); })
          .catch(e => { go.textContent = "Move"; go.disabled = false; hwShowErr(err, e); });
      } }, "Move");
      const m = modal({ title: `Move ${ssidLabel(slot)}`, body: [body, err], foot: close => [go, h("button", { class: "btn btn-link", onclick: close }, "Cancel")] });
      apiInput(JSON.stringify({ slot: slot.slot, network }), "aethon", "plan", d.id).then(r => {
        const p = r.plan, sharers = (choice && choice.sharedWith) || [];
        ready = !p.conflicts.length;
        go.disabled = !ready;
        body.replaceChildren(...[
          h("p", {}, `Moves ${ssidLabel(slot)} (${slot.slot}) on ${d.label} to ${r.label} (VLAN ${p.vlan}).`),
          p.joinsExistingVlan ? h("p", {}, sharers.length
              ? `Joins the VLAN ${p.vlan} network that ${sharers.map(x => `${ssidLabel(x)} (${x.slot})`).join(" and ")} already ${sharers.length === 1 ? "uses" : "use"}; only this Wi-Fi network drops briefly.`
              : `Joins the VLAN ${p.vlan} network another Wi-Fi network on the AP already uses; only this Wi-Fi network drops briefly.`,
            p.associatedClients ? ` Its ${p.associatedClients} connected device${p.associatedClients === 1 ? " rejoins" : "s rejoin"} on ${r.label}.` : null)
          : h("p", {}, p.associatedClients ? `${p.associatedClients} connected device${p.associatedClients === 1 ? "" : "s"} drop off this network for a few seconds and rejoin on ${r.label}.`
            : `Devices on this network drop off for a few seconds and rejoin on ${r.label}.`, " Other Wi-Fi networks on the AP stay up."),
          p.conflicts.length ? h("div", { class: "alert alert-bad" }, h("strong", {}, "The AP won't make this change: "), p.conflicts.join("; ")) : null,
          h("p", { class: "muted small" }, `HeliOS then checks that a device on it gets an address from ${r.label}, and keeps the change only if one does (or, with no devices to check, if you say so). `,
            "The AP undoes it by itself within 2 minutes otherwise. ",
            p.apIsolate === true ? "The AP reports client isolation on for this network." : p.apIsolate === false ? "The AP reports client isolation off for this network." : null)].filter(Boolean));
      }).catch(e => { body.replaceChildren(); hwShowErr(err, e); });
    };
    const renameDialog = (d, slot) => {
      const err = hwErr();
      const input = h("input", { type: "text", value: slot.ssid || "", maxlength: 32, autocomplete: "off", spellcheck: "false" });
      modal({ title: `Rename ${ssidLabel(slot)}`, body: [
        h("div", { class: "alert alert-warn" }, h("strong", {}, `All Wi-Fi on ${d.label} restarts. `),
          "Every device on every network of this AP drops off for 10 to 30 seconds. Devices on this network must then rejoin it by its new name: ones that only know the old name won't reconnect by themselves."),
        err, h("label", { class: "field" }, h("span", {}, `New name for ${slot.slot}`), input,
          h("span", { class: "help" }, "1 to 32 bytes of visible text, with no space at either end. The password stays the same.")),
        h("p", { class: "muted small" }, "If this network is in the AP's desired SSID mappings, update its name there too.")],
      foot: close => [
        h("button", { class: "btn btn-danger", onclick: () => {
          const ssid = input.value; err.hidden = true;
          const problem = ssidProblem(ssid);
          if (problem) return hwShowErr(err, new Error(problem));
          if (ssid === slot.ssid) return hwShowErr(err, new Error("That's already its name."));
          apiInput(JSON.stringify({ slot: slot.slot, ssid }), "aethon", "rename", d.id)
            .then(() => { close(); toast(`Renamed to “${ssidShown(ssid)}”. Wi-Fi on ${d.label} is restarting.`); load(); })
            .catch(e => hwShowErr(err, e));
        } }, "Rename and restart Wi-Fi"),
        h("button", { class: "btn btn-link", onclick: close }, "Cancel")] });
    };
    // The commands only the AP's owner can run, over SSH on the AP, filled in from what HeliOS knows.
    // Nothing here is sent anywhere: grants can't be made over the network.
    const SAFE_WORD = /^[A-Za-z0-9._-]{1,32}$/;
    const commandsDialog = (d, status, preselect) => {
      const home = status.apHome || null;
      const management = status.managementVlan || null;          // fixed by the AP's first grant
      const slots = [...new Set([...(status.slots || []).map(x => x.slot), ...(status.knownSlots || [])])].sort();
      const rows = Object.fromEntries((status.slots || []).map(x => [x.slot, x]));
      const grants = status.grants || [];
      const targets = (status.apNetworks || []).filter(n => n.vlan !== (management || (home && home.vlan)));
      const login = h("input", { type: "text", value: "admin", class: "mono", autocomplete: "off", spellcheck: "false" });
      const uplink = h("input", { type: "text", class: "mono", autocomplete: "off", spellcheck: "false", placeholder: "eth0" });
      const slotSel = slots.length ? h("select", {}, ...slots.map(x => h("option", { value: x }, x))) : null;
      if (slotSel && preselect && slots.includes(preselect)) slotSel.value = preselect;
      const netSel = h("select", {}, ...targets.map(n => h("option", { value: String(n.vlan) }, `${n.label} (VLAN ${n.vlan})`)));
      const out = h("div", {});
      const step = (text, command) => h("div", { class: "field" }, h("span", {}, text),
        h("div", { class: "key-row" }, h("span", { class: "mono small key" }, command), copy(command)));
      const word = (input, fallback) => SAFE_WORD.test(input.value.trim()) ? input.value.trim() : fallback;
      const render = () => {
        const slot = slotSel ? slotSel.value : "SLOT", row = rows[slot];
        const guest = slot.includes("."), vlan = Number(netSel.value) || null;
        const items = [step("1. Sign in to the AP from a computer on your network:", `ssh ${word(login, "LOGIN")}@${home ? home.address : "AP_ADDRESS"}`)];
        let n = 2;
        if (guest && row && row.assignment) {
          items.push(step(`${n++}. ${slot} is on VLAN ${row.assignment.vlan}. To move it elsewhere or back to the AP's main LAN, first:`, `aethon unassign /jffs/aethon ${slot}`));
        }
        if (guest && vlan) {
          const granted = grants.some(g => g.slot === slot && g.vlan === vlan);
          if (granted) {
            items.push(h("p", { class: "muted small" }, `Moving ${slot} to VLAN ${vlan} is already allowed. To take that back:`),
              step(`${n++}. Revoke it:`, `aethon revoke /jffs/aethon ${slot} ${vlan}`));
          } else if (management) {
            items.push(step(`${n++}. Allow HeliOS to move ${slot} to VLAN ${vlan}:`, `aethon grant /jffs/aethon ${slot} ${vlan}`));
          } else {
            items.push(step(`${n++}. Find the AP's cable to HeliOS (its uplink). It prints the uplink's name:`, `aethon uplink-proof ${home ? home.helios : "HELIOS_ADDRESS"}`),
              h("label", { class: "field" }, h("span", {}, "Uplink it printed"), uplink),
              step(`${n++}. Allow HeliOS to move ${slot} to VLAN ${vlan}. This first grant also fixes the uplink and the AP's own management VLAN${home ? ` (${home.label}, VLAN ${home.vlan})` : ""}:`,
                `aethon grant /jffs/aethon --uplink ${word(uplink, "UPLINK")} --management-vlan ${home ? home.vlan : "MGMT_VLAN"} ${slot} ${vlan}`));
          }
        } else if (!guest) {
          items.push(h("p", { class: "muted small" }, `${slot} is a main Wi-Fi network: it stays on the AP's main LAN. Only renaming it can be allowed.`));
        }
        const renamable = (status.renameSlots || []).includes(slot);
        items.push(renamable ? step(`${n++}. Renaming ${slot} is allowed. To take that back:`, `aethon revoke /jffs/aethon --ssid-name ${slot}`)
          : step(`${n++}. Optional: allow HeliOS to rename ${slot}:`, `aethon grant /jffs/aethon --ssid-name ${slot}`));
        items.push(step(`${n++}. Check what's allowed and assigned:`, "aethon assignments /jffs/aethon"));
        out.replaceChildren(...items);
      };
      for (const x of [login, uplink]) x.oninput = render;
      for (const x of [slotSel, netSel].filter(Boolean)) x.onchange = render;
      render();
      modal({ title: `Commands for ${d.label}`, wide: true, body: [
        h("p", {}, "Run these on the AP over SSH. Photosphere fills in what HeliOS knows; nothing is sent to the AP from here. ",
          "These commands need Aethon 0.1.0-alpha.4 or later on the AP", status.sharedVlans ? "." : " (several Wi-Fi networks on one VLAN need 0.1.0-alpha.5)."),
        h("div", { class: "grid g-3" },
          h("label", { class: "field" }, h("span", {}, "AP login"), login),
          slotSel ? h("label", { class: "field" }, h("span", {}, "Wi-Fi network (slot)"), slotSel) : h("p", { class: "muted small" }, "Survey the AP to list its Wi-Fi networks."),
          h("label", { class: "field" }, h("span", {}, "HeliOS network"), netSel)),
        out,
        h("p", { class: "muted small" }, "Then choose Survey here to see the change.")],
        foot: close => [h("button", { class: "btn btn-secondary", onclick: close }, "Close")] });
    };
    // One row per SSID slot of a writable AP: its network, where it may move, and what only the AP's owner can change.
    const wifiTable = (d, status) => {
      const slots = status.slots || [], change = status.change;
      const pendingElsewhere = status.state && status.state.pending && status.state.pending.pending && !change;
      const row = slot => {
        const a = slot.assignment;
        const select = slot.choices.length ? h("select", { "aria-label": `Network for ${slot.ssid ? ssidShown(slot.ssid) : slot.slot}` },
          h("option", { value: "" }, "Choose a network…"), ...slot.choices.map(c => h("option", { value: c.network }, `${c.label} (VLAN ${c.vlan})`))) : null;
        const move = select ? h("button", { class: "btn btn-secondary btn-sm", disabled: !!(change || pendingElsewhere), onclick: () => {
          if (!select.value) return toast("Choose a network first", true);
          moveDialog(d, slot, select.value, slot.choices.find(c => c.network === select.value));
        } }, "Move") : null;
        const hint = a
          ? ["Managed on the AP: to move it elsewhere or back to the main LAN, run ", code(`aethon unassign /jffs/aethon ${slot.slot}`), " on the AP first."]
          : !slot.choices.length && slot.unmatchedGrants.length
            ? [`Granted on the AP for VLAN ${slot.unmatchedGrants.join(", ")}, but HeliOS has no applied network with ${slot.unmatchedGrants.length === 1 ? "that VLAN" : "those VLANs"}.`]
          : !slot.choices.length && !slot.slot.includes(".")
            ? ["A main Wi-Fi network: it stays on the AP's main LAN. Aethon moves guest networks only."]
          : !slot.choices.length
            ? ["Managed on the AP: HeliOS may not move it yet. ",
              h("button", { class: "btn btn-link btn-sm", onclick: () => commandsDialog(d, status, slot.slot) }, "Commands to allow it")]
          : null;
        const state = !a ? "Main LAN" : `${a.label || "VLAN " + a.vlan} (VLAN ${a.vlan})`;
        return h("tr", {},
          h("td", {}, h("div", {}, h("strong", {}, slot.ssid ? ssidShown(slot.ssid) : "(no name)"), slot.enabled === false ? h("span", { class: "muted small" }, " · off") : null),
            h("div", { class: "muted small mono" }, slot.slot),
            slot.renamable ? h("button", { class: "btn btn-link btn-sm", disabled: !!change, onclick: () => renameDialog(d, slot) }, "Rename") : null),
          h("td", {}, state, a ? h("div", { class: "small" }, h("span", { class: `dot ${a.state === "active" ? "ok" : "bad"}` }), " ",
            a.state === "active" ? "Active" : a.state === "drift" ? "Drifted: the AP is restoring it" : "Error" + (a.error ? ": " + a.error : "")) : null),
          h("td", {}, select ? h("div", { class: "chips" }, select, move) : null, hint ? h("div", { class: "muted small" }, ...hint) : null));
      };
      return h("div", {},
        change ? h("div", { class: "alert alert-warn small" }, `A move of ${change.slot} to ${change.label} is waiting for HeliOS to confirm it. `,
          h("button", { class: "btn btn-link btn-sm", onclick: () => changeDialog(d, change, change.slot) }, "Show")) : null,
        pendingElsewhere ? h("div", { class: "alert alert-info small" }, "A change started on the AP itself is pending. Wait for it to finish, then Survey.") : null,
        h("div", { class: "table-wrap" }, h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Wi-Fi network"), h("th", {}, "On"), h("th", {}, "Change"))),
          h("tbody", {}, slots.map(row)))),
        h("p", { class: "muted small" }, "The AP's owner decides what HeliOS may change, on the AP itself. Moving a network back to the main LAN always needs ",
          code("aethon unassign"), " on the AP. To allow renaming a network, run ", code("aethon grant /jffs/aethon --ssid-name SLOT"), " there. ", guide("How it works")));
    };
    return {
      setUp: aethonSetUp,
      radius: h("p", { class: "muted small" }, "RADIUS: " + (!radius.enabled ? "Disabled" : radius.running ? "Running" : "Not running") + ". Dynamic VLAN forwarding requires independent AP qualification."),
      // The Aethon part of an access point's entry in Switches and access points
      device: d => {
        const status = (hw.aethon || {})[d.id] || {};
        const paired = status.paired, pending = status.pending;
        const forget = () => confirmDialog("Forget pairing?", "HeliOS deletes its access token for this AP. To stop Aethon on the AP too, remove /jffs/aethon and its line in /jffs/scripts/services-start.", "Forget", true)
          .then(ok => ok && api("aethon", "forget", d.id).then(load)).catch(e => toast(e.message, true));
        const writable = paired && status.writeSupported && status.health === "reachable";
        return { paired, writable,
          badge: h("span", { class: "badge", title: "Aethon" }, writable ? "Paired" : paired && status.health === "reachable" ? "Paired (read-only)" : paired ? "Paired" : pending ? "Waiting for fingerprint" : "Not set up"),
          body: h("div", { class: "hw-aethon" },
            paired ? h("p", { class: "muted small" }, "Aethon survey: " + (status.health || "unknown") + (status.surveyedAt ? " · " + fmtAgo(status.surveyedAt) : ""))
              : h("p", { class: "muted small" }, pending ? "Run the setup command on the AP, then paste the fingerprint it prints. "
                : "Set up installs Aethon on the AP with one command, so HeliOS can see it and change what you allow on it. Until then, follow the checklist below. ", guide("Guide")),
            writable ? wifiTable(d, status)
              : paired && status.change ? h("div", { class: "alert alert-warn small" }, "A network change on this AP is waiting. Survey to see it.")
              : paired && status.health !== "reachable" ? h("p", { class: "muted small" },
                status.health === "stale" ? "The last survey is more than 5 minutes old. Press Survey to see this AP's Wi-Fi networks and move or rename them."
                  : status.health === "unreachable" ? "The last survey couldn't reach the AP. Check that it's on and Aethon is running, then press Survey."
                  : "Press Survey to see this AP's Wi-Fi networks and any changes its owner allows.") : null,
            h("div", { class: "card-actions" },
              pending ? h("button", { class: "btn btn-primary btn-sm", onclick: () => finish(d, pending) }, "Finish pairing") : null,
              !paired && !pending ? h("button", { class: "btn btn-primary btn-sm", onclick: () => aethonSetUp(d) }, "Set up") : null,
              paired ? h("button", { class: "btn btn-secondary btn-sm", onclick: () => survey(d) }, "Survey") : null,
              paired ? h("button", { class: "btn btn-secondary btn-sm", onclick: () => commandsDialog(d, status) }, "AP commands") : null,
              paired || pending ? h("button", { class: "btn btn-secondary btn-sm", onclick: () => aethonSetUp(d) }, "Set up again") : null,
              h("button", { class: "btn btn-link btn-sm", onclick: () => pair(d) }, paired ? "Re-pair manually" : "Pair manually"),
              paired || pending ? h("button", { class: "btn btn-link btn-sm", onclick: forget }, "Forget") : null)) };
      },
    };
  }

  /* --- 1. Found on your network */
  function suggestionsCard(hw) {
    const det = hw.detected;
    const scan = h("button", { class: "btn btn-secondary btn-sm", onclick: ev => {
      ev.target.disabled = true; ev.target.textContent = "Scanning…";
      api("detect").then(() => load()).then(() => toast("Scan finished")).catch(e => { toast(e.message, true); load(); });
    } }, "Scan again");
    const title = sg => sg.kind === "ups" ? "UPS" : sg.driver === "local-ports" ? "Router ports"
      : `${(sg.device || {}).label || "Device"} (${(HW_KIND[sg.device && sg.device.kind] || "device").toLowerCase()})`;
    const list = h("ul", { class: "list" });
    const sorter = sortableTable("gear", [
      { id: "name", label: "Name", value: sg => title(sg) },
      { id: "type", label: "Type", value: sg => HW_KIND[sg.device && sg.device.kind] || sg.kind },
      { id: "address", label: "Address", value: sg => ipKey((/\b(?:\d{1,3}\.){3}\d{1,3}\b/.exec(sg.reason) || [])[0]) },
    ], () => drawList());
    const item = sg => h("li", {},
      h("span", { class: "lhs" }, h("span", { class: "dot warn" }), h("span", {}, h("strong", {}, title(sg)), h("div", { class: "muted small" }, sg.reason))),
      sg.guess
        // Network gear of unknown kind: let the user say which
        ? h("span", {}, h("button", { class: "btn btn-primary btn-sm", onclick: () => setUp(sg, hw) }, "Set up as switch"), " ",
            h("button", { class: "btn btn-secondary btn-sm", onclick: () => setUp({ ...sg, device: { ...sg.device, kind: "ap", ssids: [],
              ports: [{ port: "uplink", mode: "access", network: sg.network }] } }, hw) }, "as access point"))
        : h("button", { class: "btn btn-primary btn-sm", onclick: () => setUp(sg, hw) }, "Set up"));
    const drawList = () => list.replaceChildren(...sorter.rows(hw.suggestions).map(item));
    drawList();
    return card("Found on your network", scan,
      h("div", { class: "muted small", style: "margin-bottom:8px" }, det && det.time ? `Last scan ${fmtAgo(det.time)} (${fmtTime(det.time)}).` : "The scan hasn't run yet — press “Scan again”."),
      det && det.lldpError ? h("div", { class: "alert alert-bad" }, `LLDP query failed. ${det.lldpError}`) : null,
      hw.suggestions.length > 1 ? h("div", {}, sorter.select()) : null,
      hw.suggestions.length ? list
        : h("div", { class: "empty" }, det ? "No new hardware suggestions." : "No scan results yet."));
  }
  function setUp(sg, hw) {
    const dev = sg.device;
    if (sg.kind === "ups" || (dev && dev.kind === "ups")) {
      confirmDialog("Set up this UPS?", `This turns on the UPS driver (Network UPS Tools) and adds “${dev.label}”. The router will watch the battery, send you alerts, and shut down cleanly when the battery runs low (by default at 20% charge or 3 minutes of runtime; you can change that afterwards).`, "Enable UPS driver")
        .then(ok => ok && api("hardware-set", JSON.stringify(dev)).then(() => hwSaved("UPS added", load)).catch(e => toast(e.message, true)));
    } else if (sg.driver === "local-ports" || (dev && dev.kind === "router")) {
      routerDraft = { device: dev, fresh: true };
      draw(hw);
      const c = $("#hw-ports"); if (c) { c.scrollIntoView({ behavior: "smooth", block: "start" }); c.classList.add("flash"); }
      toast("Choose what each port does, then press Save ports");
    } else editManual(dev, hw, load);
  }

  /* --- 2. This router's ports */
  function portsCard(hw) {
    const det = hw.detected;
    const existing = hw.devices.find(d => d.kind === "router");
    const device = routerDraft ? routerDraft.device : existing;
    const wanVlan = (hw.catalog && hw.catalog.wanVlan) || hw.wanVlan || 10;
    const err = hwErr();
    const matches = (e, p) => (e.match.mac && p.bus !== "dsa" && e.match.mac.toLowerCase() === (p.mac || "").toLowerCase()) || (e.match.name && e.match.name === p.name);
    const rows = [];                                   // draft rows for configurable ports
    const fixed = [];                                  // trunk / rescue ports (read-only)
    const entries = (device && device.ports) || [];
    const used = new Set();
    for (const p of (det && det.ports) || []) {
      if (p.role === "trunk" || p.role === "rescue") { fixed.push(p); continue; }
      const e = entries.find(x => matches(x, p));
      if (e) used.add(e);
      const r = e ? { ...deep(e), det: p } : { det: p, match: p.bus === "dsa" ? { name: p.name } : { mac: p.mac }, mode: "unused" };
      if (r.mode === "trunk" && !r.networks) r.networks = "all";
      rows.push(r);
    }
    for (const e of entries) if (!used.has(e)) rows.push({ ...deep(e), det: null });   // configured but not currently present
    const body = h("tbody");
    const drawRows = () => body.replaceChildren(
      ...fixed.map(p => h("tr", {}, ...portCells(p), h("td", {}, h("span", { class: "badge" }, p.role === "trunk" ? "Trunk to the switch" : "Rescue port")),
        h("td", { class: "muted small" }, p.role === "trunk" ? "Carries every network; can't be remapped." : "Always-on emergency access; can't be remapped."))),
      ...rows.map(r => h("tr", {}, ...portCells(r.det || { name: r.match.name || (r.label || "port"), mac: r.match.mac }, !r.det),
        h("td", {}, hwSelect(HW_MODES, r.mode, v => { hwSetMode(r, v); drawRows(); })),
        h("td", {}, hwPortSettings(r, drawRows, `This port is the internet connection (WAN VLAN ${wanVlan})`)))));
    function portCells(p, missing) {
      return [
        h("td", {}, h("strong", {}, p.name), missing ? h("div", { class: "secondary small" }, "not currently present") : null),
        h("td", { class: "mono small" }, p.mac || "shared (switch chip)"),
        h("td", { class: "small" }, p.bus ? `${p.bus.toUpperCase()}${p.driver ? " · " + p.driver : ""}` : "—"),
        h("td", { class: "small" }, p.carrier === undefined ? "—" : p.carrier ? statusEl("ok", p.speed ? hwSpeed(p.speed) : "Link up") : h("span", { class: "muted" }, "No link")),
      ];
    }
    drawRows();
    const save = () => {
      err.hidden = true;
      const ports = rows.filter(r => r.mode !== "unused").map(r => hwCleanPort({ ...r, det: undefined }));
      if (ports.filter(p => p.mode === "wan").length > 1) return hwShowErr(err, new Error("Only one port can be the WAN port."));
      const dev = { ...(existing || {}), id: "router", kind: "router", driver: "local-ports", label: (existing && existing.label) || "This router", ports };
      api("hardware-set", JSON.stringify(dev)).then(() => { routerDraft = null; return hwSaved("Router ports saved", load); }).catch(e => hwShowErr(err, e));
    };
    return h("div", { id: "hw-ports" }, card("This router's ports", routerDraft ? h("button", { class: "btn btn-link btn-sm", onclick: () => { routerDraft = null; draw(hw); } }, "Discard edits") : null,
      h("div", { class: "alert alert-warn small" }, h("strong", {}, "Careful: "), "changing a port can cut off whatever is plugged into it. Nothing changes on the router until you press Apply; after applying you have a few minutes to confirm, otherwise HeliOS rolls back automatically."),
      routerDraft && routerDraft.fresh ? h("div", { class: "alert alert-info small" }, "Found by the scan — pick a mode for the ports you want to use.") : null,
      err,
      !det ? h("div", { class: "empty" }, "No scan results yet — press “Scan again” above to find this router's ports.")
        : h("div", { class: "table-wrap" }, h("table", {}, h("thead", {}, h("tr", {},
          h("th", {}, "Port"), h("th", {}, "MAC"), h("th", {}, "Bus · driver"), h("th", {}, "Link"), h("th", {}, "Mode"), h("th", {}, "Settings"))), body)),
      det ? h("div", { class: "card-foot", style: "margin:12px -18px -16px" }, h("button", { class: "btn btn-primary", onclick: save }, "Save ports"),
        h("span", { class: "muted small" }, "Access: one network, untagged. Trunk: tagged networks. WAN: the internet connection (only one).")) : null));
  }

  /* --- 3. Switches and access points: one entry per device. Access points carry their
   * Aethon controls; the checklist covers what HeliOS can't change on the device itself. */
  function manualCard(hw) {
    const aethon = aethonTools(hw);
    const devs = hw.devices.filter(d => d.driver === "manual" || d.kind === "ap");
    const list = devs.map(d => {
      const lines = (hw.checklists || {})[d.id] || [];
      const ap = d.kind === "ap" ? aethon.device(d) : null;
      // checklist() lists ports first, then SSIDs. A writable AP's Wi-Fi networks are in its table instead.
      const todo = ap && ap.writable ? lines.slice(0, (d.ports || []).length) : lines;
      return h("div", { class: "hw-dev" },
        h("div", { class: "hw-dev-head" },
          h("div", {}, h("strong", {}, d.label), " ", h("span", { class: "badge" }, HW_KIND[d.kind] || d.kind), " ", ap ? ap.badge : null, " ", h("span", { class: "muted mono small" }, d.id)),
          h("div", {}, h("button", { class: "btn btn-secondary btn-sm", onclick: () => editManual(d, hw, load) }, "Edit"), " ",
            h("button", { class: "btn btn-link btn-sm", style: "color:var(--bad)", onclick: () => confirmDialog(`Remove ${d.label}?`,
              "HeliOS forgets this device and its checklist. The device itself isn't touched.", "Remove", true).then(ok => ok &&
              api("hardware-remove", d.id).then(() => hwSaved(`${d.label} removed`, load)).catch(e => toast(e.message, true))) }, "Remove"))),
        d.notes ? h("div", { class: "muted small", style: "margin:2px 0 6px" }, d.notes) : null,
        ap ? ap.body : null,
        todo.length ? h("div", {}, h("div", { class: "small", style: "font-weight:600;margin-top:6px" }, ap && ap.writable ? "Set up its wired ports on the AP" : "Set this up on the device"),
          h("ul", { class: "checklist" }, todo.map(l => h("li", {}, l))))
          : ap && ap.writable ? null
          : h("div", { class: "muted small" }, "No ports or SSIDs described yet — press Edit to add them."));
    });
    return card("Switches and access points", h("div", { class: "right" },
      h("button", { class: "btn btn-secondary btn-sm", onclick: () => editManual({ kind: "switch" }, hw, load) }, "Add switch"),
      h("button", { class: "btn btn-secondary btn-sm", onclick: () => editManual({ kind: "ap" }, hw, load, aethon.setUp) }, "Add access point")),
      h("div", { class: "alert alert-info small" }, "HeliOS changes an access point paired with Aethon where the AP's owner allows it on the AP: moving a guest Wi-Fi network onto one of your networks, or renaming one. ",
        "Switches, wired ports and anything not allowed get a checklist to follow in the device's own web page. ", h("a", { href: AETHON_GUIDE, target: "_blank", rel: "noopener noreferrer" }, "How Aethon works")),
      list.length ? list : h("div", { class: "empty" }, "No switches or access points described yet."),
      devs.some(d => d.kind === "ap") ? aethon.radius : null);
  }

  /* --- 4. UPS */
  function upsCard(hw) {
    const devs = hw.devices.filter(d => d.kind === "ups");
    const nut = hw.drivers.find(d => d.name === "nut") || {};
    if (!devs.length && !nut.enabled) return null;
    const cat = (hw.catalog && hw.catalog.nutDefaults) || {};
    const st = deep({ shutdown: { charge: 20, runtime: 180 }, server: { enabled: false, networks: [] }, ...cat, ...(nut.settings || {}) });
    const err = hwErr(), netBox = h("div");
    const num = (obj, key, attrs) => h("input", { type: "number", class: "mono", style: "width:6em", value: obj[key], ...attrs,
      oninput: ev => { obj[key] = ev.target.value === "" ? null : Number(ev.target.value); } });
    const drawNets = () => netBox.replaceChildren(st.server.enabled ? h("div", { class: "suggest" }, ...NETWORKS.map(n => h("label", { class: "switch", style: "margin-right:14px" },
      h("input", { type: "checkbox", checked: st.server.networks.includes(n.name), onchange: ev => {
        const set = new Set(st.server.networks); ev.target.checked ? set.add(n.name) : set.delete(n.name); st.server.networks = [...set]; } }), vlanPill(n.name)))) : "");
    drawNets();
    const save = () => {
      err.hidden = true;
      const { charge, runtime } = st.shutdown;
      if (!Number.isInteger(charge) || charge < 1 || charge > 100) return hwShowErr(err, new Error("Shutdown charge must be a whole number from 1 to 100."));
      if (!Number.isInteger(runtime) || runtime < 0) return hwShowErr(err, new Error("Shutdown runtime must be a whole number of seconds (0 or more)."));
      api("driver-set", JSON.stringify({ name: "nut", enabled: true, shutdown: st.shutdown, server: st.server }))
        .then(() => hwSaved("UPS settings saved", load)).catch(e => hwShowErr(err, e));
    };
    const one = d => {
      const u = (hw.ups || {})[d.id] || {}, s = upsState(u);
      return h("div", { class: "hw-dev" },
        h("div", { class: "hw-dev-head" }, h("div", {}, h("strong", {}, d.label), " ", h("span", { class: "muted mono small" }, (d.match || {}).usb || "")),
          h("button", { class: "btn btn-link btn-sm", style: "color:var(--bad)", onclick: () => confirmDialog(`Remove ${d.label}?`,
            "HeliOS stops monitoring this UPS. The UPS itself keeps working.", "Remove UPS", true).then(ok => ok &&
            api("hardware-remove", d.id).then(() => hwSaved("UPS removed", load)).catch(e => toast(e.message, true))) }, "Remove UPS")),
        h("dl", { class: "kv" },
          h("dt", {}, "Status"), h("dd", {}, statusEl(s.kind, s.text)),
          h("dt", {}, "Battery"), h("dd", {}, u.charge === null || u.charge === undefined ? "—" : h("div", { style: "display:flex;align-items:center;gap:10px" },
            h("div", { class: "meter", style: "width:140px" }, h("i", { style: `width:${Math.max(0, Math.min(100, u.charge))}%` })), `${u.charge}%`)),
          h("dt", {}, "Runtime left"), h("dd", {}, fmtMin(u.runtime)),
          h("dt", {}, "Load"), h("dd", {}, u.load === null || u.load === undefined ? "—" : `${u.load}%`),
          h("dt", {}, "Model"), h("dd", {}, u.model || "—")));
    };
    return card("UPS", null,
      devs.length ? devs.map(one) : h("div", { class: "empty" }, "No UPS set up. Plug a USB UPS in and press “Scan again”."),
      h("h3", { style: "margin:16px 0 8px" }, "Settings"), err,
      h("div", { class: "inline-fields" },
        h("label", { class: "field" }, h("span", {}, "Shut down at charge"), h("div", { class: "input-unit" }, num(st.shutdown, "charge", { min: 1, max: 100 }), h("span", {}, "%")),
          h("span", { class: "help" }, "When on battery and charge falls to this, the router shuts down cleanly.")),
        h("label", { class: "field" }, h("span", {}, "…or when runtime is below"), h("div", { class: "input-unit" }, num(st.shutdown, "runtime", { min: 0 }), h("span", {}, "seconds")),
          h("span", { class: "help" }, "Estimated runtime reported by the UPS.")),
      ),
      h("div", { class: "field" }, h("label", { class: "switch" }, h("input", { type: "checkbox", checked: st.server.enabled, onchange: ev => { st.server.enabled = ev.target.checked; drawNets(); } }),
          h("strong", {}, "Share with other machines")),
        h("span", { class: "help", style: "display:block;color:var(--text-2);font-size:12px;margin:4px 0" }, "Lets a NAS or server on the networks you choose follow this UPS and shut down with it (NUT server, port 3493)."), netBox),
      h("button", { class: "btn btn-primary", onclick: save }, "Save UPS settings"));
  }

  root.append(h("div", { class: "loading" }, "Loading…"));
  load();
}

// Editor for a manual switch / access point. `d` is an existing device, a suggestion's
// prefilled device, or just {kind} for a new one.
// `added`, for a new access point: what to open once it is saved (Aethon setup).
function editManual(d, hw, reload, added) {
  const isNew = !d.id || !hw.devices.some(x => x.id === d.id);
  const kind = d.kind;
  const model = { from: isNew ? null : d.id, id: d.id || "", label: d.label || "", notes: d.notes || "",
    ports: deep(d.ports || (kind === "ap" ? [{ port: "uplink", mode: "trunk", networks: "all", wan: false }] : [])),
    ssids: deep(d.ssids && d.ssids.length ? d.ssids : kind === "ap" ? [{ ssid: "", network: (NETWORKS[0] || {}).name }] : []) };
  let idTouched = !isNew || (!!d.id && !!d.label && hwSlug(d.label) !== d.id);
  const err = hwErr();
  const idIn = h("input", { type: "text", class: "mono", value: model.id, autocomplete: "off", placeholder: "e.g. main-switch",
    oninput: ev => { model.id = ev.target.value.trim(); idTouched = true; } });
  const labelIn = h("input", { type: "text", value: model.label, autocomplete: "off", placeholder: kind === "ap" ? "e.g. Living room AP" : "e.g. Main switch",
    oninput: ev => { model.label = ev.target.value; if (!idTouched) { model.id = hwSlug(model.label); idIn.value = model.id; } } });
  const portBody = h("tbody"), ssidBody = h("tbody");
  const drawPorts = () => portBody.replaceChildren(...model.ports.map((p, i) => h("tr", {},
    h("td", {}, h("input", { type: "text", value: p.port || "", style: "width:7em", placeholder: "1", autocomplete: "off", oninput: ev => { p.port = ev.target.value.trim(); } })),
    h("td", {}, hwSelect(HW_MODES, p.mode, v => { hwSetMode(p, v); drawPorts(); })),
    h("td", {}, hwPortSettings(p, drawPorts, "Untagged WAN VLAN — the modem / ISP handoff plugs in here")),
    h("td", {}, h("input", { type: "text", value: p.note || "", placeholder: "optional", autocomplete: "off", oninput: ev => { p.note = ev.target.value; } })),
    h("td", { class: "actions" }, h("button", { class: "btn btn-plain btn-sm", title: "Remove port", onclick: () => { model.ports.splice(i, 1); drawPorts(); } }, "✕")))));
  const drawSsids = () => ssidBody.replaceChildren(...model.ssids.map((s, i) => h("tr", {},
    h("td", {}, h("input", { type: "text", value: s.ssid, placeholder: "Wi-Fi name", autocomplete: "off", oninput: ev => { s.ssid = ev.target.value; } })),
    h("td", {}, hwNetSelect(s.network, v => { s.network = v; })),
    h("td", {}, h("input", { type: "checkbox", checked: !!s.hidden, "aria-label": "Hide SSID", onchange: ev => { s.hidden = ev.target.checked; } })),
    h("td", { class: "actions" }, h("button", { class: "btn btn-plain btn-sm", title: "Remove SSID", onclick: () => { model.ssids.splice(i, 1); drawSsids(); } }, "✕")))));
  drawPorts(); drawSsids();
  const nextPort = () => { const nums = model.ports.map(p => Number(p.port)).filter(Number.isFinite); return String((nums.length ? Math.max(...nums) : 0) + 1); };
  const body = [err,
    h("div", { style: "display:grid;grid-template-columns:2fr 1fr;gap:0 16px" },
      h("label", { class: "field" }, h("span", {}, "Label"), labelIn),
      h("label", { class: "field" }, h("span", {}, "ID"), idIn, h("span", { class: "help" }, "Lowercase letters, digits, dashes."))),
    h("label", { class: "field" }, h("span", {}, "Notes"), h("textarea", { rows: 2, style: "width:100%", placeholder: "Where it is, its management address…",
      oninput: ev => { model.notes = ev.target.value; } }, model.notes)),
    h("div", { class: "field" }, h("span", { style: "display:block;font-weight:600;margin-bottom:6px" }, kind === "ap" ? "Ethernet ports" : "Ports"),
      h("div", { class: "table-wrap" }, h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Port"), h("th", {}, "Mode"), h("th", {}, "Networks"), h("th", {}, "Note"), h("th", {}, ""))), portBody)),
      h("button", { class: "btn btn-secondary btn-sm", style: "margin-top:8px", onclick: () => { model.ports.push({ port: nextPort(), mode: "access", network: (NETWORKS[0] || {}).name }); drawPorts(); } }, "Add port"),
      h("span", { class: "help", style: "display:block;color:var(--text-2);font-size:12px;margin-top:4px" }, "Describe how each port should be set up; the checklist is generated from this.")),
    kind === "ap" ? h("div", { class: "field" }, h("span", { style: "display:block;font-weight:600;margin-bottom:6px" }, "Wi-Fi networks (SSIDs)"),
      h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "SSID"), h("th", {}, "Network"), h("th", {}, "Hidden"), h("th", {}, ""))), ssidBody),
      h("button", { class: "btn btn-secondary btn-sm", style: "margin-top:8px", onclick: () => { model.ssids.push({ ssid: "", network: (NETWORKS[0] || {}).name }); drawSsids(); } }, "Add SSID"),
      h("span", { class: "help", style: "display:block;color:var(--text-2);font-size:12px;margin-top:4px" },
        "Which network each Wi-Fi network should be on. On an AP paired with Aethon, Survey compares this with the AP and Move changes the AP; elsewhere it becomes the checklist.")) : null,
  ];
  const title = `${isNew ? "Add" : "Edit"} ${kind === "ap" ? "access point" : "switch"}`;
  modal({ title: isNew ? title : `${title}: ${d.label}`, body, wide: true, foot: close => [
    h("button", { class: "btn btn-primary", onclick: () => {
      err.hidden = true;
      const payload = { ...(isNew ? {} : d), ...(d.mac ? { mac: d.mac } : {}), id: model.id || hwSlug(model.label), kind, driver: "manual", label: model.label.trim() || model.id, notes: model.notes,
        ports: model.ports.map(p => hwCleanPort(p)) };
      if (kind === "ap") payload.ssids = model.ssids.filter(s => s.ssid.trim()).map(s => ({ ssid: s.ssid.trim(), network: s.network, ...(s.hidden !== undefined ? { hidden: s.hidden } : {}) }));
      if (model.from && model.from !== payload.id) payload.from = model.from;
      api("hardware-set", JSON.stringify(payload)).then(() => { close(); const done = hwSaved(`${payload.label} saved`, reload); if (isNew && added) added(payload); return done; }).catch(e => hwShowErr(err, e));
    } }, isNew ? `Add ${kind === "ap" ? "access point" : "switch"}` : "Save"),
    h("button", { class: "btn btn-link", onclick: close }, "Cancel"),
  ] });
}

/* ------------------------------------------------------- Remote access */
// docs/heliosphere.md: ways in (Tailscale, WireGuard, OpenVPN, proxy) and the way out.
// Everything comes from `helios-ctl remote`; edits go through remote-* commands.
function formDialog({ title, intro, fields, okLabel, submit }) {
  const vals = {}, err = hwErr();
  const inputs = fields.map(f => { vals[f.key] = ""; return h("label", { class: "field" }, h("span", {}, f.label),
    h("input", { type: f.type || "text", class: f.mono ? "mono" : null, autocomplete: "off", placeholder: f.placeholder || "", oninput: ev => { vals[f.key] = ev.target.value; } }),
    f.help ? h("span", { class: "help" }, f.help) : null); });
  modal({ title, body: [intro ? h("p", {}, intro) : null, err, ...inputs], foot: close => [
    h("button", { class: "btn btn-primary", onclick: () => { err.hidden = true;
      Promise.resolve().then(() => submit(vals)).then(close).catch(e => hwShowErr(err, e)); } }, okLabel),
    h("button", { class: "btn btn-link", onclick: close }, "Cancel")] });
}
// Parse untrusted SVG text and import only the <svg> element, minus scripts and event handlers
function safeSvg(text) {
  const doc = new DOMParser().parseFromString(String(text || ""), "image/svg+xml");
  const root = doc.documentElement;
  if (!root || root.localName !== "svg" || doc.querySelector("parsererror")) return null;
  const node = document.importNode(root, true);
  for (const el of [node, ...node.querySelectorAll("*")]) {
    if (["script", "foreignObject", "iframe", "object"].includes(el.localName)) { el.remove(); continue; }
    for (const a of [...el.attributes]) if (/^on/i.test(a.name) || /^\s*javascript:/i.test(a.value)) el.removeAttribute(a.name);
  }
  node.removeAttribute("width"); node.removeAttribute("height");
  return node;
}
// One-time display of a freshly generated client config (contains a private key)
function secretDialog({ title, filename, config, qrSvg }) {
  const url = URL.createObjectURL(new Blob([config], { type: "text/plain" }));
  const qr = qrSvg ? safeSvg(qrSvg) : null;
  modal({ title, wide: true, onClose: () => URL.revokeObjectURL(url), body: [
    h("div", { class: "alert alert-warn" }, h("strong", {}, "This is the only time the private key is shown. "),
      "HeliOS doesn't keep it. Save the file or scan the code now; if you lose it, remove this entry and add a new one."),
    h("div", { class: "secret-grid" },
      qr ? h("div", { class: "qr", role: "img", "aria-label": "QR code of the configuration" }, qr) : null,
      h("textarea", { class: "mono", readonly: true, rows: 14, style: "width:100%", onfocus: ev => ev.target.select() }, config))],
    foot: close => [h("a", { class: "btn btn-primary", href: url, download: filename }, `Download ${filename}`),
      h("button", { class: "btn btn-link", onclick: close }, "I've saved it")] });
}

/* ------------------------------------------------- Key upgrade wizard */
// `helios-ctl key-upgrades` lists keys that are older or weaker than what HeliOS
// makes today. The banner (Overview, Remote access) and this wizard walk the owner
// through replacing them, in plain words, one device at a time. The kinds:
// "wireguard-psk", WireGuard devices made before preshared keys (remote-wg-renew), and
// "openvpn", OpenVPN clients made before their own tls-crypt-v2 key (remote-ovpn-renew).
// Nothing takes effect until Apply, so the devices keep working while you go.
const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const KEY_KINDS = {
  "wireguard-psk": { app: "WireGuard", renew: "remote-wg-renew", ext: "conf", list: i => i.peers,
    getApp: "search for “WireGuard” in the App Store or Google Play, or get it from wireguard.com/install on a computer." },
  "openvpn": { app: "OpenVPN Connect", renew: "remote-ovpn-renew", ext: "ovpn", list: i => i.clients,
    getApp: "search for “OpenVPN Connect” in the App Store or Google Play, or get it from openvpn.net on a computer." },
};
const keyUpgradeDevices = r => ((r && r.items) || []).flatMap(i => KEY_KINDS[i.id] ? (KEY_KINDS[i.id].list(i) || []).map(d => ({ ...d, kind: i.id })) : []);
function keyUpgradeBanner(r, reload) {
  const devs = keyUpgradeDevices(r);
  if (!devs.length) return "";
  return h("div", { class: "alert alert-info key-upgrade-banner", role: "status", id: "key-upgrades" },
    h("div", {}, h("strong", {}, `Security upgrade for ${plural(devs.length, "remote device")}. `),
      "They connect home with an older setup that computers of the future are expected to break. ",
      "A couple of minutes per device keeps what they send private for good."),
    h("button", { class: "btn btn-primary btn-sm", onclick: () => keyUpgradeWizard(devs, reload) }, "Upgrade devices…"));
}
function keyUpgradeWizard(list, onDone) {
  const devices = list.map(p => ({ name: p.name, ip: p.ip, kind: p.kind || "wireguard-psk", chosen: true, state: "todo" }));  // todo | made | added | skipped
  const has = kind => devices.some(d => d.kind === kind);
  const apps = [...new Set(devices.map(d => KEY_KINDS[d.kind].app))].join(" or ");
  const body = h("div", { class: "wizard" }), footBox = h("div", { style: "display:contents" });
  const chosen = () => devices.filter(d => d.chosen);
  const made = () => devices.filter(d => d.state === "made" || d.state === "added");
  let urls = [];
  const m = modal({ title: "Security upgrade for remote devices", wide: true, body, foot: () => footBox,
    onClose: () => {
      urls.forEach(u => URL.revokeObjectURL(u));
      if (made().length) { refreshPending(); toast(`${plural(made().length, "new setup")} waiting: apply to switch over`); }
      if (onDone) onDone();
    } });
  const some = list => list.filter(k => k !== null && k !== undefined && k !== false);
  const show = (kids, foot) => { body.replaceChildren(...some(kids)); footBox.replaceChildren(...some(foot)); body.scrollTop = 0; };
  const btn = (label, onclick, cls = "btn-primary", attrs = {}) => h("button", { class: "btn " + cls, onclick, ...attrs }, label);
  const cancel = () => btn(made().length ? "Finish later" : "Not now", m.close, "btn-link");

  function intro() {
    const startBtn = btn("Start", () => device(0));
    const sync = () => { startBtn.disabled = !chosen().length; };
    show([
      h("h3", {}, "What is this about?"),
      h("p", {}, "When a phone or laptop connects home, everything it sends is locked, so nobody in between " +
        "(a café's Wi-Fi, a mobile network) can read it. The lock is safe against today's computers, but quantum computers, " +
        "which are being built now, are expected to open it one day. Someone who records your traffic today could keep it " +
        "and read it then."),
      has("wireguard-psk") ? h("p", {}, h("strong", {}, "WireGuard: "), "HeliOS now gives every new device a second, extra key " +
        "that even a quantum computer can't get around. The WireGuard devices below were set up before that, so they don't have it yet.") : null,
      has("openvpn") ? h("p", {}, h("strong", {}, "OpenVPN: "), "HeliOS now gives every device a key of its own, where older " +
        "setups all share one, and asks the app to use the newest lock, which mixes in one built against quantum computers " +
        "whenever the app supports it. The OpenVPN devices below were set up before that.") : null,
      h("div", { class: "wizard-devices" }, ...devices.map(d => h("label", { class: "check" },
        h("input", { type: "checkbox", checked: d.chosen, onchange: ev => { d.chosen = ev.target.checked; sync(); } }),
        h("strong", {}, d.name), " ", h("span", { class: "muted small" }, KEY_KINDS[d.kind].app.replace(" Connect", "")),
        " ", h("span", { class: "muted small mono" }, d.ip || "")))),
      h("h3", {}, "What you'll do"),
      h("ol", { class: "wizard-steps" },
        h("li", {}, "For each device, HeliOS makes a new setup: " + [has("wireguard-psk") ? "a QR code to scan, or a file for a computer (WireGuard)" : null,
          has("openvpn") ? "a .ovpn file to import (OpenVPN)" : null].filter(Boolean).join("; ") + "."),
        h("li", {}, `You add it to the ${apps} app on that device, next to the old one. Nothing changes yet.`),
        h("li", {}, "Once they all have it, you press Apply, and switch each device over to the new one.")),
      h("div", { class: "alert alert-info small" },
        h("strong", {}, "You'll need each device in your hand, and about two minutes for each. "),
        "Everything keeps working the old way until the last step, and you can stop at any point. " +
        "Untick a device you don't have with you: you can come back to it any time."),
    ], [startBtn, cancel()]);
    sync();
  }

  // One device: get ready → make its setup → add it on the device → next
  function device(i) {
    const list = chosen();
    if (i >= list.length) return finish();
    const d = list[i], K = KEY_KINDS[d.kind];
    const head = [h("div", { class: "muted small" }, `Device ${i + 1} of ${list.length}`), h("h3", {}, d.name)];
    const next = () => device(i + 1);
    const err = h("div", { class: "alert alert-bad", hidden: true });
    if (d.state === "todo") {
      const makeBtn = btn(`Make the new setup for ${d.name}`, () => {
        makeBtn.disabled = true; err.hidden = true;
        api(K.renew, d.name).then(res => { d.state = "made"; d.res = res; device(i); })
          .catch(e => { makeBtn.disabled = false; err.hidden = false; err.textContent = e.message; });
      });
      return show([...head,
        h("p", {}, `Get ${d.name} and open the ${K.app} app on it.`),
        h("p", { class: "muted small" }, "No app? It's free: " + K.getApp),
        err, h("div", {}, makeBtn)],
        [btn("Skip this device", () => { d.state = "skipped"; next(); }, "btn-secondary"), cancel()]);
    }
    // Made: show it once, with how to add it
    const res = d.res || {};
    const url = URL.createObjectURL(new Blob([res.config || ""], { type: "text/plain" })); urls.push(url);
    const qr = res.qrSvg ? safeSvg(res.qrSvg) : null;
    const nextBtn = btn(i + 1 < list.length ? "Next device" : "Continue", () => { d.state = "added"; next(); }, "btn-primary", { disabled: d.state !== "added" });
    const what = d.kind === "openvpn" ? "file" : "code";
    // OpenVPN: no QR code (the apps can't scan a whole .ovpn), so a file to move to the device
    const how = d.kind === "openvpn" ? h("div", {},
      h("p", {}, h("a", { class: "btn btn-primary", href: url, download: `${d.name}.ovpn` }, `Download ${d.name}.ovpn`)),
      h("p", {}, h("strong", {}, "On a phone or tablet: "), "move the file onto it with AirDrop, Quick Share or a cable, not by e-mail or chat. " +
        "Then tap the file and open it with ", h("strong", {}, "OpenVPN Connect"), ", or in the app tap ", h("strong", {}, "+"), ", then ",
        h("strong", {}, "Upload File"), " and pick it. Doing this on the phone itself? Tap the button above, then open the file. " +
        "Call it something you'll recognise, like “home new”."),
      h("p", {}, h("strong", {}, "On a computer: "), "download it, then in OpenVPN Connect choose ", h("strong", {}, "Import Profile"),
        " (or in OpenVPN GUI, ", h("strong", {}, "Import file…"), ")."),
      h("p", { class: "muted small" }, "Leave the old profile where it is for now. You'll switch at the end.")) : null;
    show([...head,
      how || h("div", { class: "secret-grid" },
        qr ? h("div", { class: "qr", role: "img", "aria-label": `QR code of the new setup for ${d.name}` }, qr)
          : h("textarea", { class: "mono", readonly: true, rows: 12, style: "width:100%" }, res.config || ""),
        h("div", {},
          h("p", {}, h("strong", {}, "On a phone or tablet: "), "in the WireGuard app, tap ", h("strong", {}, "+"), ", then ",
            h("strong", {}, "Scan from QR code"), ", and point the camera at this code. Call it something you'll recognise, like “home new”."),
          h("p", {}, h("strong", {}, "On a computer: "), h("a", { href: url, download: `${d.name}.conf` }, `download ${d.name}.conf`),
            ", then in WireGuard choose ", h("strong", {}, "Import tunnel(s) from file"), "."),
          h("p", { class: "muted small" }, "Leave the old connection where it is for now. You'll switch at the end."))),
      h("div", { class: "alert alert-warn small" }, h("strong", {}, "Shown only this once. "),
        `The ${what} holds the device's secret key, and HeliOS doesn't keep it. Don't send it by e-mail or chat. ` +
        "If something goes wrong, run this upgrade again for this device."),
      h("label", { class: "check" }, h("input", { type: "checkbox", checked: d.state === "added",
        onchange: ev => { d.state = ev.target.checked ? "added" : "made"; nextBtn.disabled = !ev.target.checked; } }),
        ` It's added on ${d.name}`)],
      [nextBtn, btn("I can't finish this one now", () => confirmDialog(`Leave ${d.name} for later?`,
        `Its new setup is already made, so its old one stops working when you apply. Run this upgrade again later for ${d.name}, ` +
        "or use “New config” on the Remote access page.", "Leave it for later").then(ok => ok && next()), "btn-link")]);
  }

  function finish() {
    const ready = made(), skipped = devices.filter(d => d.chosen && d.state === "skipped").map(d => d.name);
    if (!ready.length) return show([h("p", {}, "Nothing was changed. You can start this upgrade again any time from the Overview or Remote access page.")],
      [btn("Close", m.close)]);
    show([
      h("h3", {}, "Last step: switch over"),
      h("p", {}, `New setups are ready for ${ready.map(d => d.name).join(", ")}. Until you apply, everything keeps working the old way.`),
      h("ol", { class: "wizard-steps" },
        h("li", {}, h("strong", {}, "Apply now. "), "The router switches to the new keys, which takes about a minute. The old setups stop working."),
        h("li", {}, h("strong", {}, "On each device, "), `turn on the new connection in the ${[...new Set(ready.map(d => KEY_KINDS[d.kind].app))].join(" or ")} app, and delete the old one.`)),
      skipped.length ? h("p", { class: "muted small" }, `Skipped: ${skipped.join(", ")}. They keep working the old way; ` +
        "a reminder stays on the Overview page until they're upgraded too.") : null,
      h("div", { class: "alert alert-info small" }, h("strong", {}, "Using one of these connections right now? "),
        "Then Photosphere loses its connection when you apply and asks you to confirm, which you can't. The router then undoes the change on its own. " +
        "Apply from home instead. Apply also includes any other changes waiting in the bar at the top."),
    ], [btn("Apply now", () => { m.close(); $("#pending-apply").click(); }), btn("Apply later", m.close, "btn-link")]);
  }
  intro();
}

const EGRESS_MODES = [
  ["direct", "Direct", "Out through the router's normal internet connection."],
  ["wireguard", "WireGuard VPN", "Through a VPN provider's WireGuard config (or your own server)."],
  ["openvpn", "OpenVPN", "Through a provider's .ovpn file."],
  ["proxy", "Upstream proxy", "Through a SOCKS5 or HTTP proxy you have access to."],
];

function viewRemote(root) {
  const load = () => Promise.all([loadNetworks(), api("remote"), api("key-upgrades").catch(() => null)]).then(([, r, k]) => draw(r, k))
    .catch(e => root.replaceChildren(h("div", { class: "alert alert-bad" }, e.message)));
  const num = (obj, key, attrs = {}) => h("input", { type: "number", class: "mono", style: "width:7em", min: 1, max: 65535, value: obj[key], ...attrs,
    oninput: ev => { obj[key] = ev.target.value === "" ? null : Number(ev.target.value); } });
  const toggle = (obj, label) => h("label", { class: "switch" }, h("input", { type: "checkbox", checked: !!obj.enabled, onchange: ev => { obj.enabled = ev.target.checked; } }), h("strong", {}, label));
  const fmtHs = t => t ? fmtAgo(t) : "never";

  function draw(r, keys) {
    if (!r.enabled) {
      root.replaceChildren(serviceOffCard("remote", "Heliosphere", "Use your home internet connection, with your DNS filtering, from anywhere: through Tailscale, WireGuard, OpenVPN or a proxy.", load));
      return;
    }
    const S = r.settings || {}, ing = S.ingress || {}, st = r.status || {};
    const ts = { enabled: true, ...ing.tailscale }, wg = { enabled: false, port: 51820, peers: [], ...ing.wireguard },
      ov = { enabled: false, port: 1194, proto: "udp", clients: [], ...ing.openvpn },
      px = { enabled: false, socksPort: 1080, httpPort: 3128, networks: [], users: [], ...ing.proxy };
    const save = (name, payload, label, err) => api("remote-set", JSON.stringify({ ingress: { [name]: payload } }))
      .then(() => hwSaved(label, load)).catch(e => hwShowErr(err, e));
    const remove = (title, text, okLabel, cmd, arg, msg) => confirmDialog(title, text, okLabel, true)
      .then(ok => ok && api(cmd, arg).then(() => hwSaved(msg, load)).catch(e => toast(e.message, true)));
    const saveBtn = fn => h("button", { class: "btn btn-primary btn-sm", onclick: fn }, "Save");
    const list = (items, empty) => items.length ? h("div", { class: "table-wrap" }, items) : h("div", { class: "muted small" }, empty);

    // Shared pieces: an option (switch + label, explanation underneath), a home-network
    // picker, and titled sections inside a card
    const opt = (obj, key, label, desc, onchange) => h("div", { class: "opt" },
      h("label", { class: "switch" }, h("input", { type: "checkbox", checked: !!obj[key], onchange: ev => { obj[key] = ev.target.checked; if (onchange) onchange(); } }), h("strong", {}, label)),
      desc ? h("div", { class: "opt-desc" }, desc) : null);
    const section = (title, ...kids) => h("div", { class: "card-section" }, h("h3", {}, title), ...kids);
    const netPicker = (obj, key, { only } = {}) => {
      const box = h("div"), warn = h("div");
      const draw = () => {
        const nets = NETWORKS.filter(n => !only || only(n));
        box.replaceChildren(h("div", { class: "net-grid" }, ...nets.map(n => {
          const on = obj[key].includes(n.name);
          return h("label", { class: "net-chip" + (on ? " on" : "") }, h("input", { type: "checkbox", checked: on, onchange: ev => {
            const set = new Set(obj[key]); ev.target.checked ? set.add(n.name) : set.delete(n.name); obj[key] = NETWORKS.map(x => x.name).filter(x => set.has(x)); draw(); } }),
            vlanPill(n.name));
        })));
        const admin = obj[key].filter(x => netInfo(x).access.admin);
        warn.replaceChildren(admin.length ? h("div", { class: "alert alert-warn small", style: "margin:8px 0 0" }, h("strong", {}, admin.map(x => netInfo(x).label).join(", ") + ": "),
          "an admin network. Remote devices would reach everything there, as if they were home.") : "");
      };
      draw();
      return h("div", {}, box, warn);
    };
    const copyBtn = text => h("button", { class: "btn btn-plain btn-sm", onclick: () => navigator.clipboard.writeText(text).then(() => toast("Copied")) }, "Copy");

    // Tailscale
    const tsE = hwErr(), tss = st.tailscale;
    ts.exitNode = ts.exitNode !== false; ts.hostname = ts.hostname || "heliosphere"; ts.lan = ts.lan || [];
    const tsCard = card("Heliosphere Tailscale", toggle(ts, "Enabled"),
      h("p", { class: "muted small", style: "margin-top:0" }, "For devices that run Tailscale. Nothing to forward on your router."), tsE,
      h("dl", { class: "kv" }, h("dt", {}, "Status"), h("dd", {}, tss && tss.online !== null ? statusEl(tss.online ? "ok" : "warn", tss.online ? "Online" : "Offline") : "—"),
        h("dt", {}, "Address"), h("dd", { class: "mono" }, (tss && tss.ip) || "—")),
      ing.tailscale && ing.tailscale.enabled !== false && tss ? tailscaleLoginForm(load, true).show(tss) : null,
      section("Options",
        opt(ts, "exitNode", "Exit node", `Devices can send all their internet traffic through home, with your DNS filtering. In the Tailscale app, pick “${ts.hostname}” as the exit node.`),
        h("label", { class: "field", style: "max-width:22em" }, h("span", {}, "Name on your tailnet"),
          h("input", { type: "text", class: "mono", value: ts.hostname, autocomplete: "off", oninput: ev => { ts.hostname = ev.target.value.trim().toLowerCase(); } }))),
      section("Home networks they can reach",
        h("p", { class: "muted small", style: "margin-top:0" }, "Shared as subnet routes. Approve them once in the Tailscale admin console (or with autoApprovers in your tailnet policy). None selected: internet only."),
        netPicker(ts, "lan")),
      h("div", { class: "card-actions" }, saveBtn(() => { tsE.hidden = true;
        save("tailscale", { enabled: ts.enabled, exitNode: ts.exitNode, hostname: ts.hostname, lan: ts.lan }, "Tailscale settings saved", tsE); })));

    // WireGuard
    const wgE = hwErr(), wgs = st.wireguard, wgPeers = (wgs && wgs.peers) || [];
    wg.lan = wg.lan || []; wg.tunnel = wg.tunnel || "full"; wg.keepalive = wg.keepalive ?? 25; wg.mtu = wg.mtu ?? null;
    const serverKey = (wgs && wgs.publicKey) || null;
    const tunnelBox = h("div", { class: "radio-cards" });
    const drawTunnel = () => tunnelBox.replaceChildren(...[["full", "Everything", "All internet traffic goes through home, filtered. Best on public Wi-Fi."],
      ["split", "Only home networks", "Just the home networks chosen below (and DNS); everything else uses the device's own connection."]].map(([k, l, d]) =>
      h("label", { class: "radio-card" + (wg.tunnel === k ? " on" : "") }, h("input", { type: "radio", name: "wg-tunnel", checked: wg.tunnel === k, onchange: () => { wg.tunnel = k; drawTunnel(); } }),
        h("div", {}, h("strong", {}, l), h("span", {}, d)))));
    drawTunnel();
    const wgCard = card("WireGuard", toggle(wg, "Enabled"),
      h("p", { class: "muted small", style: "margin-top:0" }, "For phones and laptops without Tailscale. HeliOS forwards the UDP port for you."), wgE,
      section("Connection",
        h("div", { class: "inline-fields" },
          h("label", { class: "field" }, h("span", {}, "UDP port"), num(wg, "port")),
          h("label", { class: "field" }, h("span", {}, "Keepalive (seconds)"), num(wg, "keepalive", { min: 0, max: 600 }), h("span", { class: "help" }, "0 = off. 25 keeps phones reachable behind NAT.")),
          h("label", { class: "field" }, h("span", {}, "MTU"), h("input", { type: "number", class: "mono", style: "width:7em", min: 1280, max: 1500, placeholder: "auto", value: wg.mtu ?? "",
            oninput: ev => { wg.mtu = ev.target.value === "" ? null : Number(ev.target.value); } }), h("span", { class: "help" }, "Leave empty unless pages stall (try 1380)."))),
        h("dl", { class: "kv" }, h("dt", {}, "Connect to"), h("dd", { class: "mono small" }, r.publicHost ? `${r.publicHost}:${wg.port}` : h("span", { class: "muted" }, "your current internet address (may change)"))),
        !r.publicHost ? h("div", { class: "alert alert-warn small", style: "margin:10px 0 0" }, "No public host name is set, so configs point at your current internet IP address, which may change. Set ",
          h("span", { class: "mono" }, "helios.heliosphere.publicHost"), " in site.nix.") : null),
      section("What goes through home", tunnelBox),
      section("Home networks they can reach", netPicker(wg, "lan")),
      h("p", { class: "muted small" }, "Tunnel, keepalive and MTU are written into each device's config: they apply to configs you create or renew after saving."),
      h("div", { class: "card-actions" }, saveBtn(() => { wgE.hidden = true;
        save("wireguard", { enabled: wg.enabled, port: wg.port, tunnel: wg.tunnel, keepalive: wg.keepalive, mtu: wg.mtu, lan: wg.lan }, "WireGuard settings saved", wgE); })),
      section("Server key",
        h("div", { class: "key-row" }, h("span", { class: "mono small key" }, serverKey || "Not created yet: enable WireGuard and apply."), serverKey ? copyBtn(serverKey) : null),
        h("div", { class: "card-actions" },
          h("button", { class: "btn btn-secondary btn-sm", disabled: !serverKey, onclick: rotateKey }, "Rotate key"),
          h("button", { class: "btn btn-link btn-sm", onclick: importKey }, "Import key…")),
        h("p", { class: "muted small", style: "margin-bottom:0" }, "Only the public key is shown; the private key never leaves the router.")),
      h("div", { class: "card-section" }, h("div", { class: "card-sub" }, h("h3", {}, "Peers"), h("button", { class: "btn btn-secondary btn-sm", onclick: () => addPeer() }, "Add peer")),
        list(wg.peers.length ? [h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Name"), h("th", {}, "Address"), h("th", {}, "Last connected"), h("th", { class: "num" }, "Down / up"), h("th", { class: "actions" }, ""))),
          h("tbody", {}, ...wg.peers.map(p => { const live = wgPeers.find(x => x.name === p.name) || {};
            return h("tr", {}, h("td", {}, h("strong", {}, p.name), p.psk ? null : [" ", h("span", { class: "badge restricted",
                title: "Set up before HeliOS added a preshared key, the extra key that keeps recorded traffic private from future quantum computers. Use “Upgrade devices” above, or “New config”." }, "Needs upgrade")]),
              h("td", { class: "mono small" }, p.ip), h("td", {}, fmtHs(live.lastHandshake)),
              h("td", { class: "num small" }, live.rx === undefined || live.rx === null ? "—" : `${fmtBytes(live.rx)} / ${fmtBytes(live.tx)}`),
              h("td", { class: "actions" },
                h("button", { class: "btn btn-link btn-sm", title: "New key pair, preshared key and config, same address (lost or reset device)", onclick: () => renewPeer(p.name) }, "New config"),
                h("button", { class: "btn btn-link btn-sm", style: "color:var(--bad)", onclick: () => remove(`Remove ${p.name}?`,
                  "This device can no longer connect. It takes effect when you apply.", "Remove peer", "remote-wg-remove", p.name, `Peer ${p.name} removed`) }, "Remove"))); })))] : [], "No peers yet.")));
    const showPeer = (name, res) => secretDialog({ title: `WireGuard config for ${name}`, filename: `${name}.conf`, config: res.config, qrSvg: res.qrSvg });
    function addPeer() {
      formDialog({ title: "Add WireGuard peer", intro: "HeliOS creates a key pair and gives the device the next free address.", okLabel: "Create peer",
        fields: [{ key: "name", label: "Device name", placeholder: "e.g. pixel", mono: true, help: "Lowercase letters, digits, dashes." }],
        submit: v => api("remote-wg-add", v.name.trim()).then(res => { showPeer(v.name.trim(), res);
          toast(`Peer ${v.name.trim()} added — apply to activate`); refreshPending(); load(); }) });
    }
    function renewPeer(name) {
      confirmDialog(`New config for ${name}?`, "The device gets a new key pair at the same address. Its old config stops working once you apply.", "Create new config")
        .then(ok => ok && api("remote-wg-renew", name).then(res => { showPeer(name, res); toast(`New config for ${name} — apply to activate`); refreshPending(); load(); })
          .catch(e => toast(e.message, true)));
    }
    const keyDone = (res, what) => { modal({ title: what, body: [
        h("p", {}, "WireGuard restarted with the new key", res.restarted === false ? " (or will, the next time Remote access starts)" : "", "."),
        h("div", { class: "key-row" }, h("span", { class: "mono small key" }, res.publicKey), copyBtn(res.publicKey)),
        h("div", { class: "alert alert-warn small", style: "margin-top:12px" }, h("strong", {}, "Every peer needs the new server key. "),
          "Peers keep their own keys: on each device, replace the [Peer] PublicKey with the key above, or use “New config” for it.")],
      foot: close => [h("button", { class: "btn btn-primary", onclick: close }, "Done")] }); load(); };
    function rotateKey() {
      confirmDialog("Rotate the server key?", "WireGuard gets a new key pair right away, and every peer must update the server's public key before it can connect again. Use this if the router's key may have leaked.", "Rotate key", true)
        .then(ok => ok && api("remote-wg-rotate").then(res => keyDone(res, "Server key rotated")).catch(e => toast(e.message, true)));
    }
    function importKey() {
      formDialog({ title: "Import server key", intro: "Moving from another WireGuard server? Paste its private key (the PrivateKey line of its [Interface] section) and existing devices keep working unchanged.", okLabel: "Import key",
        fields: [{ key: "key", label: "Private key", type: "password", mono: true, placeholder: "44 characters, ends with =" }],
        submit: v => apiInput(v.key.trim(), "remote-wg-import").then(res => keyDone(res, "Server key imported")) });
    }

    // OpenVPN
    const ovE = hwErr(), ovs = st.openvpn, ovLive = (ovs && ovs.clients) || [];
    ov.lan = ov.lan || [];
    const ovCard = card("OpenVPN", toggle(ov, "Enabled"),
      h("p", { class: "muted small", style: "margin-top:0" }, "For devices or networks that only allow OpenVPN. TCP on a common port gets through strict firewalls."), ovE,
      section("Connection", h("div", { class: "inline-fields" }, h("label", { class: "field" }, h("span", {}, "Port"), num(ov, "port")),
        h("label", { class: "field" }, h("span", {}, "Protocol"), hwSelect([["udp", "UDP"], ["tcp", "TCP"]], ov.proto, v => { ov.proto = v; })))),
      section("Home networks they can reach", h("p", { class: "muted small", style: "margin-top:0" }, "All their internet traffic goes through home; these networks are reachable too. None selected: internet only."), netPicker(ov, "lan")),
      h("div", { class: "card-actions" }, saveBtn(() => { ovE.hidden = true; save("openvpn", { enabled: ov.enabled, port: ov.port, proto: ov.proto, lan: ov.lan }, "OpenVPN settings saved", ovE); })),
      h("div", { class: "card-section" }, h("div", { class: "card-sub" }, h("h3", {}, "Clients"), h("button", { class: "btn btn-secondary btn-sm", onclick: addClient }, "Add client")),
        list(ov.clients.length ? [h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Name"), h("th", {}, "Status"), h("th", { class: "actions" }, ""))),
          h("tbody", {}, ...ov.clients.map(c => { const live = ovLive.find(x => x.name === c.name);
            return h("tr", {}, h("td", {}, h("strong", {}, c.name), c.revoked || c.tlsCryptV2 ? null : [" ", h("span", { class: "badge restricted",
                title: "Set up before HeliOS gave each client its own tls-crypt key: its file holds a key every such client shares. Use “Upgrade devices” above, or “New config”." }, "Needs upgrade")],
                h("div", { class: "secondary small mono" }, c.serial || "")),
              h("td", {}, c.revoked ? h("span", { class: "badge paused" }, "revoked") : live && live.connected !== null ? statusEl(live.connected ? "ok" : "warn", live.connected ? "Connected" : "Not connected") : "—"),
              h("td", { class: "actions" }, c.revoked ? null : [
                h("button", { class: "btn btn-link btn-sm", title: "New key, certificate and .ovpn file (lost or reset device)", onclick: () => renewClient(c.name) }, "New config"),
                h("button", { class: "btn btn-link btn-sm", style: "color:var(--bad)", onclick: () => remove(`Revoke ${c.name}?`,
                "Its certificate stops working for good. It takes effect when you apply.", "Revoke", "remote-ovpn-revoke", c.name, `Client ${c.name} revoked`) }, "Revoke")])); })))] : [], "No clients yet.")));
    function renewClient(name) {
      confirmDialog(`New config for ${name}?`, "The device gets a new .ovpn file. Its old one keeps working until you apply, then stops.", "Create new config")
        .then(ok => ok && api("remote-ovpn-renew", name).then(res => { secretDialog({ title: `OpenVPN config for ${name}`, filename: `${name}.ovpn`, config: res.config });
          toast(`New config for ${name} — apply to activate`); refreshPending(); load(); }).catch(e => toast(e.message, true)));
    }
    function addClient() {
      formDialog({ title: "Add OpenVPN client", intro: "The first client also creates the certificate authority, which can take a moment.", okLabel: "Create client",
        fields: [{ key: "name", label: "Device name", placeholder: "e.g. laptop", mono: true, help: "Lowercase letters, digits, dashes." }],
        submit: v => api("remote-ovpn-add", v.name.trim()).then(res => { secretDialog({ title: `OpenVPN config for ${v.name.trim()}`, filename: `${v.name.trim()}.ovpn`, config: res.config });
          toast(`Client ${v.name.trim()} added — apply to activate`); refreshPending(); load(); }) });
    }

    // Proxy
    const pxE = hwErr(), pxs = st.proxy;
    const pxCard = card("Proxy (SOCKS5 and HTTP)", toggle(px, "Enabled"),
      h("p", { class: "muted small", style: "margin-top:0" }, "For apps and TVs at home that can't run a VPN, for example to send them through the way out below. It reaches the internet only, never your home networks."), pxE,
      section("Address and ports",
        h("div", { class: "inline-fields" }, h("label", { class: "field" }, h("span", {}, "SOCKS5 port"), num(px, "socksPort")), h("label", { class: "field" }, h("span", {}, "HTTP port"), num(px, "httpPort"))),
        h("p", { class: "muted small", style: "margin:0" }, "In the app, set the proxy to ", h("span", { class: "mono" }, `10.60.0.2:${px.socksPort}`), " (SOCKS5) or ",
          h("span", { class: "mono" }, `10.60.0.2:${px.httpPort}`), " (HTTP), with one of the users below.")),
      section("Who can connect",
        h("p", { class: "muted small", style: "margin-top:0" }, "Devices on these home networks can use the proxy. It's never offered on the internet: it has no encryption, so use WireGuard or Tailscale when you're away."),
        netPicker(px, "networks")),
      h("div", { class: "card-actions" }, pxs && pxs.running !== null ? statusEl(pxs.running ? "ok" : "warn", pxs.running ? "Running" : "Not running") : null,
        saveBtn(() => { pxE.hidden = true; save("proxy", { enabled: px.enabled, socksPort: px.socksPort, httpPort: px.httpPort, networks: px.networks }, "Proxy settings saved", pxE); })),
      h("div", { class: "card-section" }, h("div", { class: "card-sub" }, h("h3", {}, "Users"), h("button", { class: "btn btn-secondary btn-sm", onclick: addUser }, "Add user")),
        list(px.users.length ? [h("ul", { class: "list" }, px.users.map(u => h("li", {}, h("strong", {}, u),
          h("button", { class: "btn btn-link btn-sm", style: "color:var(--bad)", onclick: () => remove(`Remove ${u}?`, "This login stops working. It takes effect when you apply.", "Remove user", "remote-proxy-user-remove", u, `User ${u} removed`) }, "Remove"))))] : [],
          "No users yet. The proxy needs at least one before it can be enabled.")));
    function addUser() {
      formDialog({ title: "Add proxy user", intro: "Pick a long password. The proxy login isn't encrypted, but it only ever crosses your own networks.", okLabel: "Add user",
        fields: [{ key: "name", label: "User name", mono: true, help: "Lowercase letters, digits, dashes." }, { key: "pw", label: "Password", type: "password", help: "At least 16 characters." },
          { key: "pw2", label: "Repeat password", type: "password" }],
        submit: v => {
          if (v.pw.length < 16) throw new Error("The password must be at least 16 characters.");
          if (v.pw !== v.pw2) throw new Error("The passwords don't match.");
          return apiInput(v.pw, "remote-proxy-user", v.name.trim()).then(() => hwSaved(`User ${v.name.trim()} added`, load));
        } });
    }

    // Way out
    const eg = S.egress || {}, egs = st.egress;
    const E = { mode: eg.mode || "direct", killswitch: eg.killswitch !== false, proxy: { type: "socks5", host: "", port: 1080, ...(eg.proxy || {}) } };
    const egE = hwErr(), modeBox = h("div", { class: "radio-cards" }), cfgBox = h("div");
    const drawModes = () => modeBox.replaceChildren(...EGRESS_MODES.map(([k, l, d]) => h("label", { class: "radio-card" + (E.mode === k ? " on" : "") },
      h("input", { type: "radio", name: "egress-mode", checked: E.mode === k, onchange: () => { E.mode = k; drawModes(); drawCfg(); } }), h("div", {}, h("strong", {}, l), h("span", {}, d)))));
    const sec = { text: "", user: "", pass: "", px: { user: "", pass: "" } };
    const cfgStatus = kind => { const here = egs && egs.mode === E.mode && E.mode === (eg.mode || "direct");
      return h("div", { style: "margin:6px 0 10px" }, here ? statusEl(egs.configured ? "ok" : "warn", egs.configured ? "Configured" : "Not configured yet") : statusEl("warn", "Configured status shows once this mode is saved"),
        here && egs.configured ? h("span", { class: "muted small", style: "margin-left:10px" }, egs.up ? `Up${egs.publicIp ? ` · public address ${egs.publicIp}` : ""}` : "Down") : null); };
    const up = (kind, text, label) => { if (!text.trim()) return hwShowErr(egE, new Error("Paste a config or choose a file first.")); egE.hidden = true;
      apiInput(text, "remote-egress-upload", kind).then(() => { sec.text = ""; return hwSaved(label, load); }).catch(e => hwShowErr(egE, e)); };
    const clear = (kind, label) => confirmDialog(`Remove ${label}?`, "The stored file is deleted right away. The way out can't use it any more.", "Remove", true)
      .then(ok => ok && api("remote-egress-clear", kind).then(() => hwSaved(`${label} removed`, load)).catch(e => hwShowErr(egE, e)));
    const filePick = accept => h("input", { type: "file", accept, onchange: ev => { const f = ev.target.files[0]; if (f) f.text().then(t => { sec.text = t; ta.value = t; }); } });
    const ta = h("textarea", { rows: 8, style: "width:100%", class: "mono", spellcheck: "false", autocomplete: "off", oninput: ev => { sec.text = ev.target.value; } });
    const field = (label, key, obj, attrs) => h("label", { class: "field" }, h("span", {}, label), h("input", { type: "text", autocomplete: "off", value: obj[key] ?? "", ...attrs,
      oninput: ev => { obj[key] = attrs && attrs.type === "number" ? Number(ev.target.value) : ev.target.value.trim(); } }));
    const drawCfg = () => {
      if (E.mode === "wireguard" || E.mode === "openvpn") {
        const wgm = E.mode === "wireguard", kind = wgm ? "wireguard" : "openvpn", name = wgm ? "WireGuard config" : "OpenVPN config";
        ta.value = sec.text = "";
        cfgBox.replaceChildren(cfgStatus(kind),
          h("div", { class: "field" }, h("span", { style: "display:block;font-weight:600;margin-bottom:6px" }, wgm ? "wg-quick config (.conf)" : "OpenVPN config (.ovpn)"), ta,
            h("div", { style: "display:flex;gap:10px;align-items:center;margin-top:6px;flex-wrap:wrap" }, filePick(wgm ? ".conf,.txt" : ".ovpn,.conf,.txt"),
              h("button", { class: "btn btn-secondary btn-sm", onclick: () => up(kind, sec.text, `${name} uploaded`) }, "Upload config")),
            h("span", { class: "help", style: "display:block;color:var(--text-2);font-size:12px;margin-top:4px" }, "It's stored on the router, never shown again, and cleaned of DNS and script lines. It holds your provider's key.")),
          !wgm ? h("div", { class: "field" }, h("span", { style: "display:block;font-weight:600;margin-bottom:6px" }, "Provider login (optional)"),
            h("div", { class: "inline-fields" }, field("User name", "user", sec), h("label", { class: "field" }, h("span", {}, "Password"), h("input", { type: "password", autocomplete: "off", oninput: ev => { sec.pass = ev.target.value; } }))),
            h("div", { style: "display:flex;gap:10px" }, h("button", { class: "btn btn-secondary btn-sm", onclick: () => { if (!sec.user || !sec.pass) return hwShowErr(egE, new Error("Enter both a user name and a password."));
                up("auth", `${sec.user}\n${sec.pass}\n`, "Provider login saved"); } }, "Save login"),
              h("button", { class: "btn btn-link btn-sm", onclick: () => clear("auth", "provider login") }, "Remove login"))) : null,
          h("button", { class: "btn btn-link", style: "color:var(--bad);padding-left:0", onclick: () => clear(kind, name) }, "Remove config"));
      } else if (E.mode === "proxy") {
        cfgBox.replaceChildren(cfgStatus("proxy"),
          h("div", { class: "inline-fields" }, h("label", { class: "field" }, h("span", {}, "Type"), hwSelect([["socks5", "SOCKS5"], ["http", "HTTP"]], E.proxy.type, v => { E.proxy.type = v; })),
            field("Host", "host", E.proxy, { placeholder: "proxy.example.net" }), field("Port", "port", E.proxy, { type: "number", min: 1, max: 65535, style: "width:7em" })),
          h("div", { class: "field" }, h("span", { style: "display:block;font-weight:600;margin-bottom:6px" }, "Login (optional)"),
            h("div", { class: "inline-fields" }, field("User name", "user", sec.px), h("label", { class: "field" }, h("span", {}, "Password"), h("input", { type: "password", autocomplete: "off", oninput: ev => { sec.px.pass = ev.target.value; } }))),
            h("div", { style: "display:flex;gap:10px" }, h("button", { class: "btn btn-secondary btn-sm", onclick: () => { if (!sec.px.user) return hwShowErr(egE, new Error("Enter a user name."));
                up("auth", JSON.stringify({ user: sec.px.user, password: sec.px.pass }), "Proxy login saved"); } }, "Save login"),
              h("button", { class: "btn btn-link btn-sm", onclick: () => clear("auth", "proxy login") }, "Remove login")),
            h("span", { class: "help", style: "display:block;color:var(--text-2);font-size:12px;margin-top:4px" }, "Host, port and type are saved with “Save way out”. The login is stored separately and never shown again.")));
      } else cfgBox.replaceChildren(h("div", { class: "muted small" }, "Nothing to configure."));
    };
    drawModes(); drawCfg();
    const egSave = () => { egE.hidden = true;
      const egress = { mode: E.mode, killswitch: E.killswitch }; if (E.mode === "proxy") egress.proxy = { type: E.proxy.type, host: E.proxy.host, port: E.proxy.port };
      api("remote-set", JSON.stringify({ egress })).then(() => hwSaved("Way out saved", load)).catch(e => hwShowErr(egE, e)); };
    const outCard = card("Way out", egs ? h("span", { class: "small" }, statusEl(egs.up === false ? "warn" : "ok", `${egs.mode || "direct"}${egs.up === false ? " · down" : ""}${egs.publicIp ? ` · ${egs.publicIp}` : ""}`)) : null,
      h("p", { class: "muted small", style: "margin-top:0" }, "Where traffic from remote devices leaves for the internet. One at a time."), egE, modeBox,
      h("div", { style: "margin-top:4px" }, opt(E, "killswitch", "Kill switch", "If the way out goes down, remote traffic is dropped instead of leaking out through your normal connection. Recommended whenever you use a VPN or proxy.")),
      cfgBox, h("div", { style: "margin-top:14px" }, h("button", { class: "btn btn-primary", onclick: egSave }, "Save way out")));

    root.replaceChildren(h("div", { class: "grid" }, keyUpgradeBanner(keys, load) || null,
      h("div", { class: "alert alert-info small", style: "margin:0" }, h("strong", {}, "Remote devices can reach the internet, not your home network. "),
        "Their DNS goes through your filter, and all of them share one filtering profile: set it in AdGuard on the client ", h("span", { class: "mono" }, "10.60.0.2"), "."),
      tsCard, wgCard, ovCard, pxCard, outCard));
  }
  root.append(h("div", { class: "loading" }, "Loading…"));
  load();
}

/* ------------------------------------------------------------ Filtering */
// Magnetosphere (AdGuard Home) as people see it: profiles, network defaults, AdGuard itself
function viewFiltering(root) {
  const load = () => loadNetworks().then(({ dns }) => {
    const profiles = dnsTierManager(dns || {}, load);
    root.replaceChildren(profiles || h("div", { class: "empty" }, "DNS Profiles are unavailable."));
  }).catch(e => root.replaceChildren(h("div", { class: "alert alert-bad" }, e.message)));
  root.append(h("div", { class: "loading" }, "Loading..."));
  load();
}

// The Services card: what runs, what's on by default, what can be added later
const SIZE_TEXT = { small: "small download", medium: "medium download", large: "large download" };
function servicesCard(r, reload) {
  const unitDot = units => { const v = Object.values(units || {}); if (!v.length) return null;
    const bad = v.some(x => x === "failed"), up = v.every(x => x === "active");
    return h("span", { class: "dot " + (bad ? "bad" : up ? "ok" : "idle"), title: Object.entries(units).map(([u, x]) => `${u}: ${x}`).join("\n") }); };
  const set = (x, state) => api("service-set", x.id, state).then(() => { toast(state === "default" ? `${x.label} follows site.nix again — apply to activate` : `${x.label} turned ${state} — apply to ${state === "on" ? "download and start it" : "stop and remove it"}`);
    refreshPending(); reload(); }).catch(e => toast(e.message, true));
  const row = x => h("div", { class: "svc-row" },
    h("label", { class: "switch" }, h("input", { type: "checkbox", checked: x.enabled, onchange: ev => set(x, ev.target.checked ? "on" : "off") }), h("strong", {}, x.label)),
    h("div", { class: "svc-meta" }, unitDot(x.units), h("span", { class: "muted small" }, SIZE_TEXT[x.size] || ""),
      x.override === null ? h("span", { class: "muted small" }, "· site.nix default") : h("span", { class: "small" }, "· set here ",
        h("button", { class: "btn btn-link btn-sm", style: "padding:0 4px", title: `Go back to the site.nix default (${x.default ? "on" : "off"})`, onclick: () => set(x, "default") }, "reset")),
      x.tab && x.enabled ? h("a", { class: "small", href: `#${x.tab}`, style: "margin-left:8px" }, "Settings →") : null),
    h("div", { class: "opt-desc", style: "grid-column:1 / -1" }, x.desc));
  const group = g => r.services.filter(x => x.group === g).map(row);
  return card("Services", null,
    h("p", { class: "muted small", style: "margin-top:0" }, "Turning a service on downloads its software at the next apply; turning it off removes it at the next apply. Both can be rolled back like any other change."),
    h("div", { class: "card-section", style: "margin-top:0;border-top:0;padding-top:0" }, h("h3", {}, "Core: always on"),
      h("ul", { class: "list" }, r.core.map(c => h("li", {}, h("span", { class: "lhs" }, unitDot(c.units), h("strong", {}, c.label)), h("span", { class: "muted small", style: "text-align:right" }, c.desc))))),
    h("div", { class: "card-section" }, h("h3", {}, "On by default"), ...group("default")),
    h("div", { class: "card-section" }, h("h3", {}, "Optional extras"), ...group("optional")),
    h("div", { class: "card-section" }, h("h3", {}, "Switched elsewhere"),
      h("ul", { class: "list" }, r.elsewhere.map(e => h("li", {}, e.tab ? h("a", { href: `#${e.tab}` }, e.label) : h("strong", {}, e.label), h("span", { class: "muted small", style: "text-align:right" }, e.desc))))));
}

// AI log triage settings (System → Log AI, while the service is on)
const GB = b => `${(b / 2 ** 30).toFixed(b >= 2 ** 30 * 10 ? 0 : 1)} GB`;
function logwatchCard(r, reload) {
  const S = JSON.parse(JSON.stringify(r.settings)), err = hwErr(), hw = r.hardware;
  const opt = (obj, key, label, desc) => h("div", { class: "opt" }, h("label", { class: "switch" }, h("input", { type: "checkbox", checked: !!obj[key], onchange: ev => { obj[key] = ev.target.checked; } }), h("strong", {}, label)),
    h("div", { class: "opt-desc" }, desc));
  const section = (title, ...kids) => h("div", { class: "card-section" }, h("h3", {}, title), ...kids);
  const numIn = (obj, key, attrs = {}) => h("input", { type: "number", class: "mono", style: "width:7em", value: obj[key] ?? "", ...attrs, oninput: ev => { obj[key] = ev.target.value === "" ? null : Number(ev.target.value); } });
  const dl = r.download && r.download.state === "running" ? r.download : null;
  // Models
  const modelBox = h("div");
  const drawModels = () => modelBox.replaceChildren(h("div", { class: "radio-cards auto" },
    ...r.presets.map(pr => h("label", { class: "radio-card" + (S.model === pr.id ? " on" : "") },
      h("input", { type: "radio", name: "lw-model", checked: S.model === pr.id, onchange: () => { S.model = pr.id; drawModels(); } }),
      h("div", {}, h("strong", {}, `${pr.label} · ${pr.params}`),
        h("span", {}, `${GB(pr.bytes)} download, needs ~${(pr.ramMB / 1024).toFixed(1)} GB RAM. ${pr.desc}`),
        h("div", { class: "chips", style: "margin-top:6px" },
          r.recommended === pr.id ? h("span", { class: "badge new" }, "recommended") : null,
          pr.downloaded ? h("span", { class: "badge" }, "downloaded") : null,
          !pr.fits ? h("span", { class: "badge paused", title: "More than half of this router's spare memory" }, "too big here") : null)))),
    h("label", { class: "radio-card" + (S.model === "site" ? " on" : "") }, h("input", { type: "radio", name: "lw-model", checked: S.model === "site", onchange: () => { S.model = "site"; drawModels(); } }),
      h("div", {}, h("strong", {}, "From site.nix"), h("span", {}, h("span", { class: "mono" }, (r.site && r.site.model) || "—"), " — a file you put there yourself."))),
    h("label", { class: "radio-card" + (S.model === "custom" ? " on" : "") }, h("input", { type: "radio", name: "lw-model", checked: S.model === "custom", onchange: () => { S.model = "custom"; drawModels(); } }),
      h("div", {}, h("strong", {}, "Custom file"), h("span", {}, "Any GGUF model on the router.")))),
    // The path under the cards, full width (inside the card it was cut off)
    S.model === "custom" ? h("label", { class: "field" }, h("span", {}, "Custom model file"),
      h("input", { type: "text", class: "mono", style: "width:100%", placeholder: "/var/lib/llm/my-model.gguf", value: S.customPath || "", spellcheck: "false", autocapitalize: "off",
        oninput: ev => { S.customPath = ev.target.value.trim() || null; } }),
      h("span", { class: "help" }, "A .gguf file directly in /var/lib/llm.")) : null);
  drawModels();
  const chosen = r.presets.find(x => x.id === S.model);
  const downloadBox = h("div", { class: "card-actions" },
    dl ? h("div", { style: "flex:1" }, h("div", { class: "small" }, `Downloading ${dl.file}: ${GB(dl.done)}${dl.bytes ? ` of ${GB(dl.bytes)}` : ""}`),
      dl.bytes ? h("div", { class: "meter", style: "margin-top:4px" }, h("i", { style: `width:${Math.min(100, 100 * dl.done / dl.bytes).toFixed(1)}%` })) : null)
      : h("button", { class: "btn btn-secondary btn-sm", disabled: !r.presets.length, onclick: () => {
          const target = r.presets.find(x => x.id === S.model) || r.presets.find(x => x.id === r.recommended);
          if (!target) return toast("Pick one of the presets to download", true);
          confirmDialog(`Download ${target.label} (${target.params})?`, `${GB(target.bytes)} from Qwen on Hugging Face. HeliOS checks the file against its published checksum before using it. It runs in the background at the lowest priority.`, "Download")
            .then(ok => ok && api("logwatch-model-get", target.id).then(() => { toast("Download started"); setTimeout(reload, 1500); }).catch(e => toast(e.message, true))); } }, "Download selected model"),
    r.download && r.download.state === "failed" ? h("span", { class: "small", style: "color:var(--bad)" }, `Last download failed: ${r.download.error}`) : null,
    chosen && !chosen.downloaded && !dl ? h("span", { class: "muted small" }, "The selected model isn't downloaded yet: triage waits until it is.") : null);
  const added = new Set((r.userModels || []).map(m => m.file));
  const files = Object.entries(r.files || {}).filter(([f]) => !added.has(f));
  const filesBox = files.length ? h("ul", { class: "list" }, files.map(([f, b]) => h("li", {}, h("span", { class: "mono small" }, f), h("span", { class: "small muted" }, GB(b),
    h("button", { class: "btn btn-link btn-sm", style: "color:var(--bad)", onclick: () => confirmDialog(`Delete ${f}?`, "Frees the disk space. You can download it again later.", "Delete", true)
      .then(ok => ok && api("logwatch-model-remove", f).then(() => { toast(`${f} deleted`); reload(); }).catch(e => toast(e.message, true))) }, "Delete"))))) : null;
  // Where it runs
  const bk = [["site", "site.nix default", `Currently: ${(r.site && r.site.backend) || "?"}`],
    ["vulkan", "Vulkan", "llama.cpp container for Vulkan-capable GPUs (including Intel and AMD)."],
    ["cuda", "CUDA (NVIDIA)", "llama.cpp CUDA container. Requires NVIDIA drivers and a Podman CDI device."],
    ["rocm", "ROCm (AMD)", "llama.cpp ROCm container for supported AMD GPUs on x86-64."],
    ["cpu", "CPU", "llama.cpp container that runs without a GPU."],
    ["remote", "Another machine", "A llama.cpp server elsewhere (set helios.logwatch.remoteUrl in site.nix). Lets you run big models on a PC with a GPU."]];
  const bkBox = h("div"); const drawBk = () => bkBox.replaceChildren(h("div", { class: "radio-cards auto" }, ...bk.map(([k, l, d]) => h("label", { class: "radio-card" + (S.backend === k ? " on" : "") },
    h("input", { type: "radio", name: "lw-backend", checked: S.backend === k, onchange: () => { S.backend = k; drawBk(); } }), h("div", {}, h("strong", {}, l), h("span", {}, d)))))); drawBk();
  const pz = r.pressure || {};
  const status = r.paused ? statusEl("warn", "Paused") : r.units["logwatch.timer"] === "active" ? statusEl("ok", "Running on schedule") : statusEl("idle", "Not running");
  return card("AI log triage", status,
    h("p", { class: "muted small", style: "margin-top:0" }, `This router: ${(hw.memoryMB / 1024).toFixed(0)} GB RAM, ${hw.cpus} CPU cores, ${hw.gpu ? "a GPU" : "no GPU"}. `,
      r.recommended ? ["Recommended model: ", h("strong", {}, (r.presets.find(x => x.id === r.recommended) || {}).label)] : "Too little memory for a local model: use another machine."),
    r.paused ? h("div", { class: "alert alert-warn small" }, h("strong", {}, "Paused: "), `the router was busy (${r.paused.reason}). Resumes ${fmtAgo(r.paused.until).replace(" ago", "")}`.replace("Resumes in in", "Resumes in"), " ",
      h("button", { class: "btn btn-link btn-sm", onclick: () => api("logwatch-resume").then(() => { toast("Resumed"); reload(); }) }, "Resume now")) : null,
    err,
    section("Model", modelBox, downloadBox, filesBox,
      r.thinking ? h("p", { class: "muted small" }, `The selected model ${THINKING_TEXT[r.thinking] || "has an unknown chat template"}.`) : null),
    section("Your models", userModelsList(r, reload), addModelForm(r, reload),
      opt(S, "lanMirrors", "Allow LAN mirrors", "Also accept a link to a server on your own network (plain http allowed there). Off: internet https links only.")),
    section("Daily summary",
      r.timeZone && r.timeZone.applied === "UTC" && browserTz() && browserTz() !== "UTC"
        ? h("div", { class: "alert alert-warn small" }, `The router's clock is on UTC, so these times are UTC, not ${browserTz()}. `,
          h("a", { href: "#advanced", onclick: () => setAdvanced(true) }, "Set its time zone"), " (System → Advanced).") : null,
      opt(S.digest, "enabled", "Send a daily summary", "Once a day, Log AI looks at the whole day before for connections a single check can't see: one warning starting right after another, a unit failing at the same hour, one address in several units' lines. Your regular checks pause while it runs."),
      h("div", { class: "inline-fields" },
        h("label", { class: "field" }, h("span", {}, "At (local time)"), h("input", { type: "time", class: "mono", value: S.digest.time || "10:00", oninput: ev => { S.digest.time = ev.target.value; } }),
          h("span", { class: "help" }, "Plus up to 20 minutes; changing it needs Apply. Keep it in the daytime: an \u201cact now\u201d only goes to Flare between 08:00 and 22:00.")),
        h("div", { class: "field" }, h("span", { style: "display:block;font-weight:600;margin-bottom:6px" }, "On"), dayPicker(S.digest, "days", "Summary days"))),
      h("div", { class: "inline-fields" },
        h("label", { class: "field" }, h("span", {}, "Answer length (tokens)"), numIn(S.digest, "maxTokens", { min: 300, max: 4000 }), h("span", { class: "help" }, "Thinking and answer together."))),
      opt(S.digest, "thinking", "Let the model think first", "Better at spotting connections, but slow on a small GPU (several minutes). Off: a quicker, plainer summary."),
      h("label", { class: "field" }, h("span", {}, "Send it to"), h("select", { onchange: ev => { S.digest.notify = ev.target.value; } },
        h("option", { value: "photon", selected: S.digest.notify !== "off" }, "The Log AI topic (photon), and Flare too if it says act now"),
        h("option", { value: "off", selected: S.digest.notify === "off" }, "Nowhere: only on this page")))),
    section("Where it runs", bkBox),
    section("Schedule and limits",
      h("div", { class: "inline-fields" },
        h("label", { class: "field" }, h("span", {}, "Check every (minutes)"), numIn(S, "interval", { min: 5, max: 240 })),
        h("label", { class: "field" }, h("span", {}, "CPU threads"), numIn(S, "threads", { min: 1, max: 64 })),
        h("label", { class: "field" }, h("span", {}, "CPU limit (%)"), numIn(S, "cpuPercent", { min: 25, max: 6400 }), h("span", { class: "help" }, "100% = one core.")),
        h("label", { class: "field" }, h("span", {}, "Memory cap (MB)"), numIn(S, "memoryMB", { min: 512, placeholder: chosen ? String(chosen.ramMB) : "auto" }), h("span", { class: "help" }, "Empty = what the model needs."))),
      opt(S.schedule, "enabled", "Only check at set times", "Off: checks run all day, every day. On: only between these times, on these days. Outside them nothing runs, nothing is sent (not even severe lines: they wait for the first check inside the window), and the lines are read then."),
      h("div", { class: "inline-fields" },
        h("label", { class: "field" }, h("span", {}, "From"), h("input", { type: "time", class: "mono", value: S.schedule.from, "aria-label": "Checks from", oninput: ev => { S.schedule.from = ev.target.value; } })),
        h("label", { class: "field" }, h("span", {}, "To"), h("input", { type: "time", class: "mono", value: S.schedule.to, "aria-label": "Checks to", oninput: ev => { S.schedule.to = ev.target.value; } }),
          h("span", { class: "help" }, "Later than From for a daytime window; earlier for one across midnight."))),
      h("div", { class: "field" }, h("span", { style: "display:block;font-weight:600;margin-bottom:6px" }, "On"), dayPicker(S.schedule, "days", "Check days")),
      h("p", { class: "muted small" }, "Takes effect from the next check, no Apply needed."),
      opt(S, "keepLoaded", "Keep the model loaded", "Faster checks, but holds its memory all the time. Off: the model loads for each check and is unloaded after."),
      opt(S, "shadow", "Shadow mode", "The model also says, per new warning, whether it would go to Flare or Aurora. Only recorded, to judge it against what you mute (System → Mutes): it never changes where a notification goes. Makes each answer a little longer."),
      opt(S, "verdicts", "Send each run's verdict", "After every check, a short low-priority note on the admin-only Log AI topic (photon by default): what the model made of the new warnings, or why the check was skipped. It never goes to Flare.")),
    promptSection(S, r, err, reload),
    section("Protection",
      opt(S.guard, "enabled", "Pause when the router is busy", "Checked every minute. If routing has to wait for CPU or memory beyond these levels, log triage stops for a while and you get a notification."),
      h("div", { class: "inline-fields" },
        h("label", { class: "field" }, h("span", {}, "CPU pressure (%)"), numIn(S.guard, "cpuPressure", { min: 5, max: 95 }), h("span", { class: "help" }, `Now: ${pz.cpu ?? "—"}%`)),
        h("label", { class: "field" }, h("span", {}, "Memory pressure (%)"), numIn(S.guard, "memoryPressure", { min: 5, max: 95 }), h("span", { class: "help" }, `Now: ${pz.memory ?? "—"}%`)),
        h("label", { class: "field" }, h("span", {}, "Pause for (hours)"), numIn(S.guard, "pauseHours", { min: 1, max: 72 }))),
      h("p", { class: "muted small" }, "Always on regardless: it runs at the lowest CPU and disk priority, can't use more memory than its cap, and is the first thing stopped if memory runs out.")),
    section("Warm-up",
      opt(S.warmup, "enabled", "Warm up new warnings", "A warning Log AI hasn't seen before goes to Aurora (no alert sound) first, and to Flare only if it comes back. Severe lines (crashes, disk and memory errors, sign-ins, the trap) always go to Flare at once."),
      h("div", { class: "inline-fields" },
        h("label", { class: "field" }, h("span", {}, "Flare after (times)"), numIn(S.warmup, "count", { min: 2, max: 1000 }), h("span", { class: "help" }, "Lines within the window.")),
        h("label", { class: "field" }, h("span", {}, "or after (checks)"), numIn(S.warmup, "runs", { min: 2, max: 100 }), h("span", { class: "help" }, "Checks it shows up in.")),
        h("label", { class: "field" }, h("span", {}, "Window (minutes)"), numIn(S.warmup, "windowMinutes", { min: 30, max: 10080 })),
        h("label", { class: "field" }, h("span", {}, "or growing (×)"), numIn(S.warmup, "growth", { min: 2, max: 100 }), h("span", { class: "help" }, "A check with this many times the last one's lines."))),
      h("p", { class: "muted small" }, "To silence a line for good, tap Mute on its notification, or see ", h("a", { href: "#mutes" }, "Mutes"), ".")),
    h("div", { class: "card-actions" },
      h("button", { class: "btn btn-primary", onclick: () => { err.hidden = true;
        if ((S.prompt || "").trim() === (r.defaultPrompt || "").trim()) S.prompt = null;      // unchanged: keep following the default
        api("logwatch-set", JSON.stringify(S)).then(() => hwSaved("AI log triage settings saved", reload)).catch(e => hwShowErr(err, e)); } }, "Save"),
      h("button", { class: "btn btn-link", onclick: () => confirmDialog("Reset AI log triage?", "Back to the defaults: the Small model, every 10 minutes, loaded on demand, with the busy-router pause on.", "Reset")
        .then(ok => ok && api("logwatch-reset").then(() => hwSaved("Back to defaults", reload)).catch(e => hwShowErr(err, e))) }, "Reset to defaults"),
      h("span", { class: "spacer" }), h("span", { class: "muted small" }, "Switch it off under Services above.")));
}

// Day chips (Mon–Sun) bound to obj[key], like the reboot window's
const dayPicker = (obj, key, label) => h("div", { class: "net-grid", role: "group", "aria-label": label }, ...DAY_LABELS.map(([k, l]) => h("label", { class: "net-chip" + (obj[key].includes(k) ? " on" : "") },
  h("input", { type: "checkbox", checked: obj[key].includes(k), onchange: ev => { const set = new Set(obj[key]); ev.target.checked ? set.add(k) : set.delete(k);
    obj[key] = DAY_LABELS.map(([d]) => d).filter(d => set.has(d)); ev.target.parentElement.classList.toggle("on", ev.target.checked); } }), l)));
const THINKING_TEXT = { switch: "can think before answering: HeliOS turns that off for each check and on for the daily summary",
  always: "always thinks before answering (slower checks)", none: "doesn't think first: the daily summary asks it to reason in its answer" };
const fmtParams = n => n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${Math.round(n / 1e6)}M` : String(n || "?");
// Models added from a link (helios-ctl logwatch-model-add): what their GGUF header says,
// whether a source vouched for the file's hash, and Use / Delete
function userModelsList(r, reload) {
  const ms = r.userModels || [];
  if (!ms.length) return h("p", { class: "muted small", style: "margin-top:0" }, "None yet. Add one from a Hugging Face or ModelScope link, or any https link to a .gguf file.");
  return h("ul", { class: "list" }, ms.map(m => h("li", {},
    h("div", {}, h("strong", {}, m.name || m.file), " ", h("span", { class: "mono small muted" }, m.file),
      h("div", { class: "small muted" }, [m.architecture, m.params ? `${fmtParams(m.params)} parameters` : null, m.quant, m.bytes ? GB(m.bytes) : null,
        m.ramMB ? `needs ~${(m.ramMB / 1024).toFixed(1)} GB RAM` : null, m.license ? `licence ${m.license}` : null].filter(Boolean).join(" · ")),
      h("div", { class: "chips", style: "margin-top:4px" },
        m.inUse ? h("span", { class: "badge new" }, "in use") : null,
        m.verified ? h("span", { class: "badge", title: `sha256 ${m.sha256}` }, m.verifiedBy === "you" ? "checksum matched yours" : "checksum matched the source")
          : h("span", { class: "badge paused", title: `sha256 ${m.sha256}` }, "unverified"),
        m.thinking ? h("span", { class: "badge", title: THINKING_TEXT[m.thinking] || "" }, m.thinking === "switch" ? "thinking switch" : m.thinking === "always" ? "always thinks" : "no thinking") : null,
        !m.fits ? h("span", { class: "badge paused" }, "big for this router") : null)),
    h("span", {},
      m.inUse ? null : h("button", { class: "btn btn-link btn-sm", onclick: () => api("logwatch-model-use", m.file).then(() => hwSaved(`${m.name || m.file} selected: apply to use it`, reload)).catch(e => toast(e.message, true)) }, "Use"),
      h("button", { class: "btn btn-link btn-sm", style: "color:var(--bad)", onclick: () => confirmDialog(`Delete ${m.file}?`, "Frees the disk space. You can add it again from its link.", "Delete", true)
        .then(ok => ok && api("logwatch-model-remove", m.file).then(() => { toast(`${m.file} deleted`); reload(); }).catch(e => toast(e.message, true))) }, "Delete")))));
}
// "Add a model": paste a link → (a repo: pick a file) → size, RAM, licence, hash → Download
function addModelForm(r, reload) {
  const err = h("div", { class: "alert alert-bad small", hidden: true });
  const out = h("div");
  const link = h("input", { type: "text", class: "mono", style: "width:100%", spellcheck: "false", autocapitalize: "off",
    placeholder: "https://huggingface.co/<org>/<repo>/blob/main/<file>.gguf, <org>/<repo>, or any https link to a .gguf", "aria-label": "Model link" });
  const sha = h("input", { type: "text", class: "mono", style: "width:100%", spellcheck: "false", placeholder: "optional: the file's sha256", "aria-label": "sha256" });
  const fail = e => { err.textContent = e.message; err.hidden = false; };
  const show = (res, file) => {
    if (res.files) return out.replaceChildren(h("p", { class: "small" }, `Pick a file from ${res.repo}`, res.license ? ` (licence ${res.license})` : "", ":"),
      h("ul", { class: "list" }, res.files.map(f => h("li", {}, h("span", { class: "mono small" }, f.path),
        h("span", { class: "small muted" }, [f.quant, f.bytes ? GB(f.bytes) : "size unknown"].filter(Boolean).join(" · "), " ",
          h("button", { class: "btn btn-link btn-sm", onclick: () => resolve(f.path) }, "Choose"))))));
    const f = res.file;
    out.replaceChildren(h("div", { class: "card-section" },
      h("p", { class: "small" }, h("strong", { class: "mono" }, f.file), res.repo ? ` from ${res.repo}` : ""),
      h("ul", { class: "small" },
        h("li", {}, f.bytes ? `${GB(f.bytes)} download; needs about ${(f.ramMB / 1024).toFixed(1)} GB of RAM to run.` : "The server didn't say how big it is."),
        h("li", {}, f.sha256 ? "The source publishes its checksum: HeliOS checks the file against it." : "No published checksum: paste one above, or it's kept as unverified."),
        res.license ? h("li", {}, `Licence: ${res.license}`) : null,
        f.tooBig ? h("li", { style: "color:var(--bad)" }, "Too big for this router.") : !f.fits ? h("li", {}, "Bigger than half of this router's spare memory: it may be slow or squeeze other services.") : null,
        !f.diskOk ? h("li", { style: "color:var(--bad)" }, `Not enough disk space (${f.freeMB} MB free).`) : null),
      h("div", { class: "alert alert-warn small" }, "Community models aren't checked by HeliOS: only add ones you trust. The model only ever reads your log lines; it can't run anything."),
      h("div", { class: "card-actions" }, h("button", { class: "btn btn-primary btn-sm", disabled: f.tooBig || !f.diskOk, onclick: ev => {
        ev.target.disabled = true; err.hidden = true;
        apiInput(JSON.stringify({ link: link.value.trim(), file: file || null, sha256: sha.value.trim() || null }), "logwatch-model-add")
          .then(() => { toast("Download started"); setTimeout(reload, 1500); }).catch(e => { ev.target.disabled = false; fail(e); }); } }, "Download"))));
  };
  const resolve = file => { err.hidden = true; out.replaceChildren(h("p", { class: "muted small" }, "Looking it up…"));
    apiInput(JSON.stringify({ link: link.value.trim(), file: file || null }), "logwatch-model-resolve").then(res => show(res, file)).catch(e => { out.replaceChildren(); fail(e); }); };
  const tokenBox = h("details", {}, h("summary", { class: "small" }, r.hfToken ? "Hugging Face token: stored" : "A gated repository? Add a Hugging Face token"),
    (() => { const t = h("input", { type: "password", class: "mono", autocomplete: "off", placeholder: "hf_…", "aria-label": "Hugging Face token" });
      return h("div", { class: "inline-fields" }, t,
        h("button", { class: "btn btn-secondary btn-sm", onclick: () => apiInput(JSON.stringify({ token: t.value.trim() }), "logwatch-hf-token")
          .then(x => { t.value = ""; toast(x.hfToken ? "Token stored (encrypted)" : "Token removed"); reload(); }).catch(fail) }, "Save"),
        h("span", { class: "help" }, "A read token. Kept encrypted on the router; never in state.json, git or logs. Save it empty to remove it.")); })());
  return h("details", { class: "add-model" }, h("summary", {}, "Add a model from a link"),
    h("label", { class: "field" }, h("span", {}, "Link"), link), h("label", { class: "field" }, h("span", {}, "sha256 (optional)"), sha),
    h("div", { class: "card-actions" }, h("button", { class: "btn btn-secondary btn-sm", onclick: () => resolve(null) }, "Look it up")),
    err, out, tokenBox);
}
// The daily summary (helios-ctl logwatch-digests): the latest in full, the 14 days
// before, Useful / Wrong per finding (the shadow check keeps the tally), Run now
const FEEDBACK_MARKS = { useful: "Useful", wrong: "Wrong", led: "Wrong, but led to a fix" };
const VERDICT_KIND = { quiet: "ok", "worth a look": "warn", "act now": "bad" };
function digestCard(d, reload) {
  const L = d.latest;
  const status = d.running ? statusEl("idle", "Running…") : L ? statusEl(VERDICT_KIND[(L.model || {}).verdict] || "idle", (L.model || {}).verdict || "no model verdict") : statusEl("idle", "None yet");
  const byId = {};
  for (const it of ((L || {}).deterministic || {}).items || []) byId[it.id] = it;
  const mark = (i, m, comment) => api("logwatch-digest-feedback", L.day, String(i), m, ...(comment !== undefined ? [comment] : []))
    .then(() => { toast(m === "clear" ? "Cleared" : "Thanks: noted"); reload(); }).catch(e => toast(e.message, true));
  const findings = L && L.model ? (L.model.findings.length ? h("ol", { class: "digest-findings" }, L.model.findings.map((f, i) => {
    const curMark = (L.feedback || {})[i];
    const curComment = (L.feedbackComments || {})[i] || "";
    const note = h("input", { type: "text", class: "small", maxlength: 280, placeholder: "Optional note (why useful/wrong)…",
      value: curComment, "aria-label": `Note for finding ${i + 1}`, style: "margin-top:4px;width:100%;max-width:36rem",
      onkeydown: ev => { if (ev.key === "Enter" && curMark) { ev.preventDefault(); mark(i, curMark, note.value); } },
      onblur: () => { if (curMark && note.value.trim() !== curComment) mark(i, curMark, note.value); } });
    return h("li", {},
      h("strong", {}, f.what), f.fact ? h("div", { class: "small mono" }, `“${f.fact}”`) : null, h("div", { class: "small" }, f.cause),
      f.action && f.action !== "none" ? h("div", { class: "small" }, h("em", {}, "Suggested: "), f.action) : null,
      h("div", { class: "small muted" }, `Confidence ${f.confidence}. Evidence: `,
        ...f.evidence.flatMap((id, k) => [k ? ", " : "", byId[id] ? h("a", { href: `#mutes/${byId[id].hash}`, title: byId[id].pattern }, id) : id])),
      h("div", { class: "chips" },
        Object.entries(FEEDBACK_MARKS).map(([m, label]) => h("button", { class: "btn btn-link btn-sm" + (curMark === m ? " on" : ""), "aria-pressed": String(curMark === m),
          title: m === "led" ? "The model's reading was wrong, but it pointed at something worth fixing" : null,
          onclick: () => mark(i, curMark === m ? "clear" : m, curMark === m ? undefined : note.value) }, label))),
      note);
  })) : h("p", { class: "small" }, "No notable findings."))
    : L ? h("p", { class: "small muted" }, `Log AI didn't run: ${(L.meta || {}).error || (L.meta || {}).skipped || "unknown"}.`) : null;
  const items = L ? ((L.deterministic || {}).items || []) : [];
  return card("Daily summary", status,
    h("p", { class: "muted small", style: "margin-top:0" }, "Once a day Log AI looks at the whole day for connections one check can't see. Code finds the candidates (new, spikes, one after another, a shared address); the model only reasons over that list."),
    L ? h("div", {}, h("h3", {}, `${L.label || L.day} (${L.day})`), h("p", { class: "small" }, L.deterministic.line),
      ...(L.deterministic.tooling || []).map(t => h("p", { class: "small" }, h("span", { class: "dot warn" }), ` HeliOS's ${t.tool} failed: ${t.reason || "see its log"}.`)),
      findings,
      (L.meta || {}).dropped && L.meta.dropped.length ? h("p", { class: "small muted" }, `Left out ${L.meta.dropped.length} finding${L.meta.dropped.length === 1 ? "" : "s"} that didn't cite and quote the logs, or claimed more than they show: `,
        L.meta.dropped.map((x, k) => [k ? "; " : "", `“${x.what}” (${x.why})`])) : null,
      (L.meta || {}).calibrated ? h("p", { class: "small muted" }, `Verdict: ${L.meta.calibrated}.`) : null,
      items.length ? h("details", {}, h("summary", { class: "small" }, `What it looked at (${items.length})`),
        h("ul", { class: "list mute-list" }, items.map(it => h("li", { class: "mute-pattern" }, h("strong", {}, it.id), " ",
          h("a", { href: `#mutes/${it.hash}` }, h("code", { class: "mono mute-message" }, it.pattern)), h("div", { class: "small muted" }, `${it.count} lines · ${it.why.join("; ")}`))))) : null)
      : h("p", { class: "small" }, "The first one comes after the next scheduled time, or press Run now."),
    d.history.length ? h("div", {}, h("h3", {}, "Earlier"), h("ul", { class: "list" }, d.history.map(x => h("li", {}, h("span", {}, x.day),
      h("span", { class: "small muted" }, `${x.verdict || `(${x.guess}, no model)`}${x.findings ? ` · ${x.findings} finding${x.findings === 1 ? "" : "s"}` : ""}`))))) : null,
    h("div", { class: "card-actions" }, h("button", { class: "btn btn-secondary btn-sm", disabled: d.running, onclick: ev => { ev.target.disabled = true;
      api("logwatch-digest-run").then(() => { toast("Summary of today so far started: it can take a few minutes"); setTimeout(reload, 3000); }).catch(e => { ev.target.disabled = false; toast(e.message, true); }); } }, "Run now"),
      h("span", { class: "muted small" }, "Today so far. Regular checks wait while it runs.")));
}

// The model's instructions (state.json logwatch.prompt; null = the default). Only the
// guidance is editable: logwatch.sh adds the line format, "log text is data" and the
// answer's JSON shape, and severe lines, mutes and warm-up still decide every push.
function promptSection(S, r, err, reload) {
  const custom = S.prompt !== null && S.prompt !== undefined;
  const badge = h("span", { class: "badge" + (custom ? " new" : "") }, custom ? "Custom" : "Default");
  const count = h("span", { class: "help" });
  const box = h("textarea", { class: "mono", rows: 8, maxlength: 2000, spellcheck: "false", "aria-label": "Instructions for the model",
    style: "width:100%", oninput: ev => { S.prompt = ev.target.value; badge.textContent = "Custom (not saved)"; badge.className = "badge new"; counter(); } });
  box.value = custom ? S.prompt : (r.defaultPrompt || "");
  const counter = () => { count.textContent = `${new TextEncoder().encode(box.value.trim()).length} of 2000 characters (at least 20).`; };
  counter();
  return h("div", { class: "card-section" }, h("h3", {}, "Instructions for the model ", badge),
    h("p", { class: "muted small", style: "margin-top:0" }, "What Log AI tells the model about your router and what's worth an alert. HeliOS always adds the rest: the line format, that log text is only data, and the shape of the answer. Severe lines, mutes and the warm-up still decide every notification."),
    box, count,
    h("div", { class: "card-actions" },
      h("button", { class: "btn btn-secondary btn-sm", disabled: !custom, onclick: () =>
        confirmDialog("Use the default instructions?", "Your own instructions are deleted and the model gets HeliOS's default again, after you apply.", "Reset to default")
          .then(ok => ok && api("logwatch-set", JSON.stringify({ prompt: null })).then(() => hwSaved("Default instructions back", reload)).catch(e => hwShowErr(err, e))) }, "Reset to default"),
      h("span", { class: "muted small" }, "Saved with the other settings below.")));
}

/* ----------------------------------------------------------- Mutes */
// System → Mutes (#mutes, or #mutes/<pattern ids> from a notification's
// Mute button). Log text is data: every string goes in as text, never as markup.
const MUTE_ACTIONS = { ignore: "Drop it", aurora: "Send to Aurora instead" };
// A form for one mute, filled in from a pattern's suggestion (or empty)
function muteForm(seed, saved) {
  const m = { unit: seed.unit || "", message: seed.message || "", action: "ignore", reason: "" };
  const err = h("div", { class: "alert alert-bad small", hidden: true });
  const field = (label, key, help, attrs = {}) => h("label", { class: "field" }, h("span", {}, label),
    h("input", { type: "text", class: "mono", value: m[key], spellcheck: "false", autocapitalize: "off", ...attrs, oninput: ev => { m[key] = ev.target.value; } }),
    help ? h("span", { class: "help" }, help) : null);
  const actions = h("div", { class: "radio-cards auto" }, Object.entries(MUTE_ACTIONS).map(([k, label]) =>
    h("label", { class: "radio-card" + (m.action === k ? " on" : "") },
      h("input", { type: "radio", name: "mute-action-" + (seed.hash || "new"), checked: m.action === k, onchange: () => {
        m.action = k; for (const c of actions.children) c.classList.toggle("on", c.querySelector("input").checked); } }),
      h("div", {}, h("strong", {}, label), h("span", {}, k === "ignore" ? "Never notify about it." : "A quiet note on Aurora, no alert.")))));
  const save = () => {
    err.hidden = true;
    const body = { unit: m.unit.trim() || null, message: m.message, action: m.action, reason: m.reason.trim() || null };
    confirmDialog("Mute this line?", `${body.action === "ignore" ? "Log AI will drop" : "Log AI will send to Aurora"} every line that matches, from its next check. Severe lines (crashes, disk and memory errors, sign-ins, the trap) still alert.`, "Mute")
      .then(ok => ok && api("logwatch-mute-add", JSON.stringify(body)).then(r => {
        toast("Muted from the next check");
        if (r.dirty) refreshPending();
        saved(r);
      }).catch(e => { err.textContent = e.message; err.hidden = false; }));
  };
  return h("div", { class: "mute-form" },
    h("div", { class: "inline-fields" },
      field("Unit (regex, whole name)", "unit", "Empty: any unit."),
      field("Message (regex, anywhere in the line)", "message", "Numbers show as #. Keep the part that names the problem.", { style: "min-width:min(100%,28em)" })),
    actions,
    field("Why (optional)", "reason", null, { class: "", maxlength: 160 }),
    err,
    h("div", { class: "card-actions" }, h("button", { class: "btn btn-primary btn-sm", onclick: save }, "Mute…")));
}
// One pattern from logwatch's records: what it was, and a way to mute it
function mutePattern(p, reload, open) {
  if (!p.found) return h("li", { class: "mute-pattern" }, h("span", { class: "muted small" },
    "This alert isn't in Log AI's records any more (they're kept for 7 days)."));
  const state = { flare: "Sent to Flare", warm: "Warming up (on Aurora)", aurora: "Sent to Aurora", quiet: "Judged harmless", new: "New", muted: "Muted (still in photon)" }[p.state] || "Seen";
  const box = h("div", {});
  const body = p.severe ? h("p", { class: "small" }, "This kind of line (a crash, a disk or memory error, a sign-in, the trap) always alerts and can't be muted.")
    : p.mutedBy ? h("p", { class: "small" }, "Already muted by ", h("code", { class: "mono" }, p.mutedBy), ".")
    : box;
  const show = () => box.replaceChildren(muteForm({ ...p.suggestion, hash: p.hash }, reload));
  if (!p.severe && !p.mutedBy) {
    if (open) show();
    else box.append(h("button", { class: "btn btn-secondary btn-sm", onclick: show }, "Mute…"));
  }
  return h("li", { class: "mute-pattern" },
    h("div", { class: "chips" }, h("span", { class: "badge" + (p.state === "flare" ? " paused" : "") }, state),
      p.lastSeen ? h("span", { class: "muted small" }, `last seen ${fmtAgo(p.lastSeen)}`) : null),
    h("code", { class: "mono mute-message" }, p.pattern),
    p.summary ? h("p", { class: "small muted" }, p.summary) : null,
    body);
}
// Every mute in one table: the built-in ones and the user's, with a filter
const muteFilter = { q: "", source: "all", state: "all" };
function allMutesCard(r, reload) {
  const rows = [...r.mutes, ...r.defaults];
  const body = h("tbody");
  const count = h("span", { class: "muted small" });
  const done = (r2, msg) => { toast(msg); if (r2.dirty) refreshPending(); };
  const row = x => h("tr", { "data-mute": x.id },
    h("td", {}, h("span", { class: "badge" + (x.default ? "" : " new") }, x.default ? "Default" : "Yours")),
    h("td", {}, x.unit ? h("code", { class: "mono" }, x.unit) : h("span", { class: "muted" }, "any")),
    h("td", {}, h("code", { class: "mono mute-message" }, x.message)),
    h("td", {}, x.action === "aurora" ? "Aurora" : "Ignore"),
    h("td", { class: "small" }, x.reason || ""),
    h("td", { class: "small" }, x.hits ? [`${x.hits.lines}×`, h("br"), h("span", { class: "muted" }, fmtAgo(x.hits.last))] : h("span", { class: "muted" }, "never")),
    h("td", {}, x.default
      ? h("label", { class: "switch" }, h("input", { type: "checkbox", checked: x.enabled, "aria-label": `Mute ${x.id}`, onchange: ev =>
          api(ev.target.checked ? "logwatch-mute-enable" : "logwatch-mute-disable", x.id)
            .then(r2 => { x.enabled = ev.target.checked; done(r2, x.enabled ? "Muted again" : "Default mute off"); })
            .catch(e => { ev.target.checked = !ev.target.checked; toast(e.message, true); }) }))
      : h("button", { class: "btn btn-link btn-sm", style: "color:var(--bad)", "aria-label": `Remove ${x.id}`, onclick: () =>
          confirmDialog("Remove this mute?", "Lines like this can alert again from Log AI's next check.", "Remove", true)
            .then(ok => ok && api("logwatch-mute-remove", x.id).then(r2 => { done(r2, "Mute removed"); reload(); }).catch(e => toast(e.message, true))) }, "Remove")));
  const sorter = sortableTable("mutes", [
    { id: "source", label: "Source", value: x => x.default ? 1 : 0 },
    { id: "unit", label: "Unit", value: x => x.unit },
    { id: "pattern", label: "Pattern", value: x => x.message },
    { id: "action", label: "Action", value: x => x.action === "aurora" ? "Aurora" : "Ignore" },
    { id: "reason", label: "Reason", value: x => x.reason },
    { id: "last", label: "Last matched", value: x => x.hits ? -x.hits.last : null },   // most recent first
    { id: "on", label: "On", value: x => x.default && !x.enabled ? 1 : 0 },
  ], () => draw());
  const draw = () => {
    const q = muteFilter.q.toLowerCase();
    const shown = rows.filter(x => (muteFilter.source === "all" || (muteFilter.source === "default") === x.default)
      && (muteFilter.state === "all" || (muteFilter.state === "on") === x.enabled)
      && (!q || [x.id, x.unit, x.message, x.reason].some(v => (v || "").toLowerCase().includes(q))));
    body.replaceChildren(...(shown.length ? sorter.rows(shown).map(row) : [h("tr", {}, h("td", { colspan: 7, class: "muted small" }, "No mutes match."))]));
    count.textContent = `${shown.length} of ${rows.length} · yours: ${r.mutes.length} of ${r.limits.userMutes}`;
  };
  const select = (key, label, opts) => h("select", { "aria-label": label, onchange: ev => { muteFilter[key] = ev.target.value; draw(); } },
    opts.map(([v, text]) => h("option", { value: v, selected: muteFilter[key] === v }, text)));
  draw();
  return card("All mutes", count,
    h("p", { class: "muted small", style: "margin-top:0" }, "Lines that match a mute are dropped, or sent to Aurora, from Log AI's next check. Severe lines (crashes, disk and memory errors, sign-ins, the trap) always alert."),
    r.invalid.length ? h("div", { class: "alert alert-warn small" }, "Left out (edited by hand?): ", r.invalid.map((x, i) => [i ? "; " : "", x.error])) : null,
    h("div", { class: "toolbar" },
      select("source", "Source", [["all", "All sources"], ["yours", "Yours"], ["default", "Defaults"]]),
      select("state", "State", [["all", "On and off"], ["on", "On"], ["off", "Off"]]),
      h("span", { class: "spacer" }),
      h("input", { type: "search", placeholder: "Search unit, pattern, reason…", "aria-label": "Search mutes", value: muteFilter.q,
        oninput: ev => { muteFilter.q = ev.target.value; draw(); } })),
    h("div", { class: "table-wrap" }, h("table", { class: "small mutes-table" },
      h("thead", {}, h("tr", {}, ["source", "unit", "pattern", "action", "reason", "last", "on"].map(id => sorter.th(id)))), body)),
    h("details", {}, h("summary", { class: "small" }, "Add a mute by hand"), muteForm({}, reload)));
}
// Shadow mode: would the model have routed Flare well? Its per-pattern routes, compared
// with what happened (helios-ctl logwatch-shadow-report). Only recorded, never acted on.
function shadowCard(s) {
  const pct = s.agreement === null ? "—" : `${Math.round(s.agreement * 100)}%`;
  const list = (title, rows, what) => rows.length ? h("div", {}, h("h3", {}, title),
    h("ul", { class: "list mute-list" }, rows.map(x => h("li", { class: "mute-pattern" },
      h("code", { class: "mono mute-message" }, x.pattern),
      h("div", { class: "small muted" }, `Model: ${x.verdict}${x.reason ? ` (“${x.reason}”)` : ""}. ${what(x)}`))))) : null;
  return card("Log AI shadow check", h("span", { class: "muted small" }, s.enabled ? "Recording" : "Off"),
    h("p", { class: "muted small", style: "margin-top:0" }, "Each check, the model also says whether each new warning should go to Flare or Aurora. That's only recorded: the rules, mutes and warm-up decide. This compares its answers with what happened."),
    s.judged ? h("div", { class: "shadow-stats" },
      ...[["Agreement", pct], ["Patterns judged", s.judged], ["False alarms", s.falseAlarms], ["Misses", s.misses], ["No answer", s.unknown]]
        .map(([k, v]) => h("div", {}, h("span", { class: "muted small" }, k), h("strong", {}, String(v)))))
      : h("p", { class: "small" }, s.enabled ? "Nothing recorded yet: it fills in as Log AI sees new warnings." : "Shadow mode is off (System → Log AI)."),
    list("False alarms (it said Flare)", s.examples.falseAlarms, x => x.mutedBy ? `Muted by ${x.mutedBy}.` : "The rules judged it quiet."),
    list("Misses (it said Aurora)", s.examples.misses, () => "It went to Flare and is still unmuted."),
    s.models.length ? h("p", { class: "muted small" }, `Model: ${s.models.join(", ")}.`) : null,
    Object.keys(s.digest || {}).length ? h("div", {}, h("h3", {}, "Daily summary findings you marked"),
      h("div", { class: "table-wrap" }, h("table", { class: "table small" }, h("thead", {}, h("tr", {}, ...["Model", "Days", "Findings", "Useful", "Wrong", "Wrong, led to a fix"].map(c => h("th", {}, c)))),
        h("tbody", {}, Object.entries(s.digest).map(([m, t]) => h("tr", {}, h("td", { class: "mono" }, m), ...[t.days, t.findings, t.useful, t.wrong, t.led || 0].map(v => h("td", {}, String(v))))))))) : null);
}
function viewMutes(root) {
  const host = h("div", { class: "grid" });
  root.append(host);
  // Pattern ids from a Mute button's link: copied character by character from a fixed
  // alphabet, so nothing from the address itself reaches helios-ctl
  const HEX = "0123456789abcdef";
  const ids = (location.hash.split("/")[1] || "").split("-").filter(x => /^[0-9a-f]{16}$/.test(x)).slice(0, 10)
    .map(x => Array.from(x, c => HEX.charAt(HEX.indexOf(c))).join(""));
  const load = () => api("logwatch-mutes", ...(ids.length ? ["--patterns", ids.join("-")] : [])).then(r => {
    const reload = () => { if (ids.length) history.replaceState(null, "", "#mutes"); viewMutes(root.replaceChildren() || root); };
    const w = r.warmup || {};
    const cards = [];
    if (!r.enabled) cards.push(h("div", { class: "alert alert-warn small" }, "Log AI is off, so nothing is muted or sent right now. Turn it on under System → Log AI."));
    if (ids.length) cards.push(card(ids.length === 1 ? "Mute this alert" : "Mute these alerts", null,
      h("p", { class: "muted small", style: "margin-top:0" }, "From the notification you tapped. Check the regex before you save: it mutes every line that matches."),
      h("ul", { class: "list mute-list" }, r.patterns.map(p => mutePattern(p, reload, r.patterns.length === 1)))));
    const recent = r.recent.filter(p => !ids.includes(p.hash));
    const recentCard = card("Recent alerts", h("span", { class: "muted small" }, "Last 7 days"),
      h("p", { class: "muted small", style: "margin-top:0" }, w.enabled === false
        ? "Warm-up is off: a warning the model rates high goes straight to Flare."
        : `A new warning goes to Aurora first, and to Flare once it comes back: ${w.count} times or in ${w.runs} checks within ${Math.round(w.windowMinutes / 60)} hours (System → Log AI).`),
      recent.length ? h("ul", { class: "list mute-list" }, recent.map(p => mutePattern(p, reload, false)))
        : h("p", { class: "muted small" }, "Nothing has alerted lately."));
    const shadowBox = h("div");
    cards.push(allMutesCard(r, reload), recentCard, shadowBox);
    host.replaceChildren(...cards);
    api("logwatch-shadow-report").then(s => shadowBox.replaceChildren(shadowCard(s))).catch(() => shadowBox.replaceChildren());
  }).catch(e => host.replaceChildren(h("div", { class: "alert alert-bad" }, e.message)));
  load();
}

// Shown by a service's own tab when the service is off (or on but not applied yet)
function serviceOffCard(id, title, pitch, reload) {
  const x = SERVICES[id];
  if (x && x.enabled) return card(title, statusEl("warn", "Not started yet"), h("p", {}, pitch), h("p", {}, "It's turned on and starts when you apply the pending changes."));
  return card(title, null, h("p", {}, pitch),
    h("div", { class: "card-actions" }, h("button", { class: "btn btn-primary btn-sm", onclick: () => api("service-set", id, "on").then(() => {
      toast(`${x ? x.label : title} turned on — apply to download and start it`); refreshPending(); return loadServices(); }).then(reload).catch(e => toast(e.message, true)) }, "Turn on"),
      h("span", { class: "muted small" }, `Optional extra${x && x.size ? ` · ${SIZE_TEXT[x.size]}` : ""}. Also under System → Services.`)));
}

/* ----------------------------------------------------------- Reboots */
const DAY_LABELS = [["mon", "Mon"], ["tue", "Tue"], ["wed", "Wed"], ["thu", "Thu"], ["fri", "Fri"], ["sat", "Sat"], ["sun", "Sun"]];
const fmtWhen = t => new Date(t * 1000).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });
function rebootNow() {
  return confirmDialog("Reboot the router now?", "Everything on your network loses internet for a minute or two while it restarts.", "Reboot now", true)
    .then(ok => ok && api("reboot").then(() => toast("Rebooting — this page reconnects when the router is back")).catch(e => toast(e.message, true)));
}
// Overview banner: only when an installed update waits for a reboot
function rebootBanner(r) {
  if (!r.needed) return "";
  const warn = r.level === "warn";
  return h("div", { id: "reboot-notice", class: `alert ${warn ? "alert-warn" : "alert-info"}`, style: "display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin-bottom:16px" },
    h("div", { style: "flex:1;min-width:16em" }, warn ? h("strong", {}, "Reboot to finish an update. ") : null,
      r.message, r.nextWindow ? ` It reboots by itself ${fmtWhen(r.nextWindow)}.` : null),
    h("button", { class: `btn ${warn ? "btn-primary" : "btn-secondary"} btn-sm`, onclick: rebootNow }, "Reboot now"),
    r.nextWindow ? null : h("a", { class: "btn btn-secondary btn-sm", href: "#updates" }, "Schedule…"));
}
// System → Updates: Maintenance card (reboot window)
function maintenanceCard(r, reload) {
  const w = { ...r.maintenance.rebootWindow, days: [...r.maintenance.rebootWindow.days] }, err = hwErr();
  const days = h("div", { class: "net-grid" }, ...DAY_LABELS.map(([k, l]) => h("label", { class: "net-chip" + (w.days.includes(k) ? " on" : "") },
    h("input", { type: "checkbox", checked: w.days.includes(k), onchange: ev => { const set = new Set(w.days); ev.target.checked ? set.add(k) : set.delete(k);
      w.days = DAY_LABELS.map(([d]) => d).filter(d => set.has(d)); ev.target.parentElement.classList.toggle("on", ev.target.checked); } }), l)));
  const status = r.level === "info" ? h("span", { class: "muted" }, "Early-boot update pending")
    : r.needed ? statusEl("warn", "Reboot needed") : statusEl("ok", "Up to date");
  return card("Maintenance", status,
    h("dl", { class: "kv" }, h("dt", {}, "Running kernel"), h("dd", { class: "mono" }, r.running || "—"),
      h("dt", {}, "Installed kernel"), h("dd", { class: "mono" }, r.installed || "—"),
      h("dt", {}, "Next reboot window"), h("dd", {}, r.nextWindow ? fmtWhen(r.nextWindow) : "None")),
    r.message ? h("p", { class: "muted small" }, r.message) : null,
    err,
    h("div", { class: "opt" }, h("label", { class: "switch" }, h("input", { type: "checkbox", checked: w.enabled, onchange: ev => { w.enabled = ev.target.checked; } }), h("strong", {}, "Reboot automatically when an update needs it")),
      h("div", { class: "opt-desc" }, "Reboots only in this window when an update is pending and no change is being applied. A missed window is skipped. Kernel and module updates send a notification first.")),
    h("div", { class: "inline-fields", style: "align-items:flex-end" },
      h("div", { class: "field" }, h("span", { style: "display:block;font-weight:600;margin-bottom:6px" }, "Days"), days),
      h("label", { class: "field" }, h("span", {}, "Time"), h("input", { type: "time", value: w.time, oninput: ev => { w.time = ev.target.value; } }))),
    h("div", { class: "card-actions" },
      h("button", { class: "btn btn-primary btn-sm", onclick: () => { err.hidden = true;
        api("maintenance-set", JSON.stringify({ rebootWindow: w })).then(() => hwSaved("Reboot window saved", reload)).catch(e => hwShowErr(err, e)); } }, "Save"),
      h("button", { class: "btn btn-secondary btn-sm", onclick: rebootNow }, "Reboot now")));
}

const applyBusy = () => ["running", "confirm", "ready", "restarting", "returning"].includes((pendingState.apply || {}).state);
const updateVersion = x => x ? `${x.rev.slice(0, 7)}${x.date ? ` (${new Date(x.date * 1000).toLocaleDateString()})` : ""}` : "—";
// Only the NixOS packages moved when the HeliOS revision stays the same
const updateIsPackages = r => !!r.nixpkgs && r.available.rev === r.current.rev;
const installUpdate = (r, err) => confirmDialog(updateIsPackages(r) ? "Install newer NixOS packages?" : `Install HeliOS ${r.available.rev.slice(0, 7)}?`,
  "The router switches to it now, and you have two minutes to confirm it works. Without a confirm, it goes back to the HeliOS it has now; a restart before you confirm does too.", "Install update")
  .then(ok => ok && api("update", "--rev", r.available.rev).then(() => openApplyModal()).catch(e => hwShowErr(err, e)));

// System → Updates: HeliOS updates. Same confirm-or-rollback window as Apply; only a confirm
// makes the update what the router boots (helios-ctl update)
function updateCard(r, reload) {
  if (!r.supported) return card("HeliOS updates", null, h("p", { class: "muted" },
    "This router isn't set up from the HeliOS flake (no helios input in flake.lock), so it is updated by hand. See Updates and Security in the wiki."));
  const err = hwErr(), busy = applyBusy();
  const run = r.checkRun || {}, checking = run.state === "running";
  const check = ev => { err.hidden = true; ev.target.disabled = true;
    api("update-check-start").then(reload).catch(e => { hwShowErr(err, e); ev.target.disabled = false; }); };
  // A check runs in the background (helios-ctl update-check-start): show what nix is doing
  const logBox = lines => { const pre = h("pre", { class: "log", "aria-label": "Update check log" }, lines.join("\n"));
    requestAnimationFrame(() => { pre.scrollTop = pre.scrollHeight; }); return pre; };
  const elapsed = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  const progress = checking ? h("div", { class: "update-progress" },
      h("div", {}, h("strong", {}, "Checking for updates… "), h("span", { class: "muted small" }, elapsed(Math.max(0, Date.now() / 1000 - (run.started || 0))))),
      h("div", { class: "muted small" }, "Downloading the newest HeliOS and the one you run, to compare their changelogs. Nothing is installed. The first check can take a few minutes; it keeps going if you leave this page."),
      h("div", { class: "progress" }, h("i")), logBox(r.log || []))
    : run.state === "failed" ? h("div", {}, h("div", { class: "alert alert-bad small" }, h("strong", {}, "The check failed. "), run.error || ""),
      h("details", {}, h("summary", { class: "small" }, "Show the log"), logBox(r.log || []))) : null;
  const groups = [];
  for (const e of r.entries || []) {
    const key = `${e.release}${e.section ? " · " + e.section : ""}`;
    if (!groups.length || groups[groups.length - 1][0] !== key) groups.push([key, []]);
    groups[groups.length - 1][1].push(e.text);
  }
  return card("HeliOS updates", r.available ? statusEl("warn", "Update available") : r.checked ? statusEl("ok", "Up to date") : null,
    h("dl", { class: "kv" }, h("dt", {}, "Running"), h("dd", { class: "mono" }, updateVersion(r.current)),
      r.available ? [h("dt", {}, "Available"), h("dd", { class: "mono" }, updateVersion(r.available))] : null,
      h("dt", {}, "Last checked"), h("dd", {}, r.checked ? fmtAgo(r.checked) : "Never")),
    r.available ? h("div", { class: "update-notes" }, h("strong", {}, "What's new"),
      groups.length ? groups.map(([key, items]) => h("div", {}, h("div", { class: "muted small", style: "margin-top:8px" }, key),
        h("ul", { class: "small" }, items.map(t => h("li", {}, t)))))
        : h("p", { class: "muted small" }, updateIsPackages(r) ? "The same HeliOS, with newer NixOS packages." : "No CHANGELOG entries since your version."),
      r.nixpkgs ? h("p", { class: "small" }, `Includes the NixOS packages this HeliOS was tested with${r.nixpkgs.to.date ? `, from ${new Date(r.nixpkgs.to.date * 1000).toLocaleDateString()}` : ""}. That's where security fixes for the rest of the system come from.`) : null,
      r.truncated ? h("p", { class: "muted small" }, "…and more: see CHANGELOG.md.") : null) : null,
    h("p", { class: "muted small" }, "Nothing updates by itself. Installing works like Apply: the new HeliOS runs at once, and it only becomes what the router boots, and is saved to flake.lock, when you confirm."),
    progress, err,
    r.blocked ? h("div", { class: "alert alert-warn small" }, h("strong", {}, "Upgrade NixOS first. "),
      `The newest HeliOS isn't tested on NixOS ${r.release.current}. It comes with the release upgrade below.`) : null,
    pendingState.dirty && r.available ? h("div", { class: "alert alert-warn small" }, "Apply or discard the pending changes before installing an update.") : null,
    h("div", { class: "card-actions" },
      r.available && !r.blocked ? h("button", { class: "btn btn-primary btn-sm", disabled: busy || checking || pendingState.dirty, onclick: () => installUpdate(r, err) }, "Install update") : null,
      h("button", { class: "btn btn-secondary btn-sm", disabled: busy || checking, onclick: check }, checking ? "Checking…" : "Check for updates")));
}

/* ------------------------------------------------- NixOS release upgrade */
const fmtDay = d => new Date(`${d}T12:00:00`).toLocaleDateString([], { year: "numeric", month: "long", day: "numeric" });
const supportText = r => !r.eol ? "Unknown" : r.support === "ended" ? `Ended ${fmtDay(r.eol)}` : `Until ${fmtDay(r.eol)}`;
// Overview: a release that waits for a decision, or support that ends soon or has ended
function releaseBanner(r) {
  if (!r) return "";
  const st = r.progress || {};
  const box = (level, title, text, action) => h("div", { id: "release-notice", class: `alert alert-${level}`, role: "status",
    style: "display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin-bottom:16px" },
    h("div", { style: "flex:1;min-width:16em" }, h("strong", {}, title), text),
    h("a", { class: "btn btn-secondary btn-sm", href: "#updates" }, action));
  if (st.state === "confirm") {
    return box("warn", `NixOS ${st.to} is running, but not kept yet. `, `Check that everything works. Until you keep it, any restart goes back to ${st.from}.`, "Keep or go back");
  }
  if (st.state === "ready") {
    return box("info", `NixOS ${st.to} is ready. `, "Restart into it when a few minutes without internet are fine.", "Continue");
  }
  if (!r.current || (r.support !== "ended" && r.support !== "soon")) return "";
  return box(r.support === "ended" ? "bad" : "warn",
    r.support === "ended" ? `NixOS ${r.current} no longer gets security fixes. ` : `NixOS ${r.current} stops getting security fixes on ${fmtDay(r.eol)}. `,
    r.target ? `Upgrade to NixOS ${r.target.release} when you can be near the router.` : "HeliOS doesn't have a newer release to move to yet. Check for updates now and then.",
    r.target ? "See the upgrade" : "Updates");
}

// System → Updates: the separate path to the next NixOS release (helios-ctl release-*).
// `acks` lives in the view, so a redraw doesn't clear the ticks
function releaseCard(r, st, log, acks, reload) {
  const title = "NixOS release upgrade", err = hwErr();
  const act = (args, ok) => ev => { err.hidden = true; ev.target.disabled = true;
    return api(...args).then(() => { if (ok) toast(ok); return refreshPending(); }).then(reload)
      .catch(e => { hwShowErr(err, e); ev.target.disabled = false; }); };
  const logBox = open => h("details", { open }, h("summary", { class: "small" }, "Show the log"),
    h("pre", { class: "log", "aria-label": "Release upgrade log" }, (log || []).join("\n")));
  if (st.kind === "release" && st.state && st.state !== "done") {
    const { from, to } = st.release;
    if (st.state === "running") return card(title, h("span", { class: "muted" }, "Building"),
      h("p", {}, h("strong", {}, `Building NixOS ${to}… `), "Nothing on the router has changed. This can take from ten minutes to a few hours, and keeps going if you leave this page."),
      h("div", { class: "progress" }, h("i")), logBox(true));
    if (st.state === "ready") return card(title, statusEl("ok", "Ready to start"),
      h("p", {}, h("strong", {}, `NixOS ${to} is built and ready. `), "Nothing has changed yet. The next step restarts the router: everyone loses internet for a few minutes."),
      h("ul", { class: "small" },
        h("li", {}, `The router starts NixOS ${to} once. NixOS ${from} stays what it boots by default until you select Keep.`),
        h("li", {}, "If you can't reach the router afterwards, turn its power off and on. That goes back."),
        h("li", {}, "Don't change settings before the restart, or the release has to be built again.")),
      err, h("div", { class: "card-actions" },
        h("button", { class: "btn btn-danger btn-sm", onclick: ev => { const button = ev.target;
          confirmDialog(`Restart into NixOS ${to}?`, "Everything on your network loses internet for a few minutes. Come back to this page afterwards to keep the new release or go back.", "Restart now", true)
            .then(ok => ok && act(["release-restart"], "Restarting — sign in again when the router is back")({ target: button })); } }, `Restart into NixOS ${to}`),
        h("button", { class: "btn btn-link", onclick: act(["rollback"], "Upgrade cancelled") }, "Cancel the upgrade")), logBox(false));
    if (st.state === "restarting" || st.state === "returning") return card(title, h("span", { class: "muted" }, "Restarting"),
      h("p", {}, `The router is restarting into NixOS ${st.state === "returning" ? from : to}. Sign in again in a few minutes.`), h("div", { class: "progress" }, h("i")));
    if (st.state === "confirm") return card(title, statusEl("warn", "Waiting for you"),
      h("p", {}, h("strong", {}, `NixOS ${to} is running, but not kept yet. `), `Until you keep it, any restart or power cut goes back to NixOS ${from}.`),
      h("p", { class: "small" }, "Check these first:"),
      h("ul", { class: "small" }, h("li", {}, "The internet works on a phone and a computer, on Wi-Fi and by cable."),
        h("li", {}, "Websites open by name, and the DNS filtering you expect is on."),
        h("li", {}, "Remote access, printing and anything you added in site.nix.")),
      h("p", { class: "muted small" }, "Settings can't be applied until you decide. Going back also puts AdGuard's settings back as they were before the upgrade."),
      err, h("div", { class: "card-actions" },
        h("button", { class: "btn btn-primary btn-sm", onclick: act(["confirm"], `NixOS ${to} is kept`) }, `Keep NixOS ${to}`),
        h("button", { class: "btn btn-secondary btn-sm", onclick: ev => { const button = ev.target;
          confirmDialog(`Go back to NixOS ${from}?`, "The router restarts, and everything on your network loses internet for a few minutes.", "Restart and go back", true)
            .then(ok => ok && act(["rollback"], "Going back — sign in again when the router is back")({ target: button })); } }, `Go back to ${from}`)), logBox(false));
    return card(title, st.state === "failed" ? statusEl("bad", "Upgrade failed") : null,
      h("div", { class: `alert ${st.state === "failed" ? "alert-bad" : "alert-warn"}` }, st.message || ""),
      err, h("div", { class: "card-actions" }, h("button", { class: "btn btn-secondary btn-sm", onclick: act(["apply-dismiss"]) }, "Close")), logBox(false));
  }
  if (!r.current) return card(title, null, h("p", { class: "muted" }, `${r.reason}. HeliOS leaves its NixOS version alone, so change releases by hand. See Updates and Security in the wiki.`));
  const head = r.support === "ended" ? statusEl("bad", "No security fixes") : r.support === "soon" ? statusEl("warn", "Support ends soon")
    : r.target ? h("span", { class: "muted" }, "New release available") : statusEl("ok", "Current release");
  const facts = h("dl", { class: "kv" }, h("dt", {}, "This router"), h("dd", {}, `NixOS ${r.current}`),
    h("dt", {}, "Security fixes"), h("dd", {}, supportText(r)),
    r.target ? [h("dt", {}, "Available"), h("dd", {}, `NixOS ${r.target.release}`, r.target.eol ? h("span", { class: "muted" }, ` (fixes until ${fmtDay(r.target.eol)})`) : null)] : null);
  if (!r.target) return card(title, head, facts, h("p", { class: "muted small" },
    "NixOS is the system under HeliOS. A new release comes out twice a year and is installed separately from regular updates. This card offers it once HeliOS is tested on it."));
  const to = r.target.release;
  const intro = h("p", {}, h("strong", {}, "This is a major upgrade, not a regular update. "),
    "It replaces the whole system under HeliOS at once and restarts the router. Pick a time when you're home and nobody needs the internet.");
  const risks = h("div", { class: "grid g-2" },
    h("div", {}, h("h3", {}, "If you upgrade"), h("ul", { class: "small" },
      h("li", {}, "Everyone loses internet for a few minutes, twice if you go back."),
      h("li", {}, "Something may not work on the new release. In the worst case the router doesn't come up, and you have to turn its power off and on."),
      h("li", {}, "Your own additions in site.nix may need changes. If so, the build usually stops before anything changes."),
      h("li", {}, "If you go back, AdGuard's settings are restored, but changes you made to them on the new release are lost. Other services keep what they changed."))),
    h("div", {}, h("h3", {}, `If you stay on ${r.current}`), h("ul", { class: "small" },
      h("li", {}, r.support === "ended" ? `Security fixes stopped on ${fmtDay(r.eol)}. Holes found since then stay open on the device that guards your whole network, and more are found every week.`
        : r.eol ? `Nothing changes until ${fmtDay(r.eol)}. After that, security holes stay open on the device that guards your whole network.` : "Security fixes will stop at some point, and holes found after that stay open."),
      r.blocked ? h("li", {}, "The newest HeliOS isn't tested on this release, so regular updates wait until you upgrade.")
        : h("li", {}, "HeliOS updates will stop once a new HeliOS isn't tested on this release any more."),
      h("li", {}, "The longer you wait, the more changes at once."))));
  const go = h("button", { class: "btn btn-primary btn-sm", onclick: act(["release-upgrade", "--to", to, "--accept-risks", "--on-site"]) }, `Build NixOS ${to}`);
  const dirty = pendingState.dirty;
  const sync = () => { go.disabled = !acks.risks || !acks.onSite || dirty || applyBusy(); };
  const tick = (key, text) => h("label", { class: "switch" }, h("input", { type: "checkbox", checked: acks[key], onchange: ev => { acks[key] = ev.target.checked; sync(); } }), " ", text);
  sync();
  return card(title, head, facts, intro, risks,
    r.target.checked ? [
      h("div", { style: "display:grid;gap:8px;margin:12px 0" }, tick("risks", "I've read the risks of upgrading and of staying."),
        tick("onSite", "I can reach the router in person, to turn its power off and on if needed.")),
      h("p", { class: "muted small" }, "Building comes first and changes nothing. You choose when to restart."),
      dirty ? h("div", { class: "alert alert-warn small" }, "Apply or discard the pending changes first.") : null,
      err, h("div", { class: "card-actions" }, go)]
      : h("p", { class: "small" }, h("strong", {}, "Check for updates first. "), "Use the button in HeliOS updates above: the upgrade is built from the newest HeliOS."));
}

/* -------------------------------------------------------------- Printing */
function viewPrinting(root) {
  let data = null;
  const load = () => Promise.all([loadNetworks().catch(() => {}), api("printing")]).then(([, r]) => { data = r; draw(); })
    .catch(e => root.replaceChildren(h("div", { class: "alert alert-bad" }, e.message)));
  const act = (p, msg) => p.then(() => { toast(msg); load(); }).catch(e => toast(e.message, true));
  const stateEl = x => !x.live ? h("span", { class: "muted small" }, data.running ? "Not set up yet: apply" : "—")
    : statusEl(x.live.state === "paused" ? "warn" : "ok", x.live.state === "paused" ? "Paused" : x.live.state === "printing" ? "Printing" : "Ready");
  const draw = () => {
    // CUPS itself and driver details are for Advanced mode; the rest is everyday
    const advanced = advancedOn();
    printersExist = data.printers.length > 0;
    syncCategorySections();
    const drvState = Object.fromEntries(data.drivers.map(d => [d.id, d.enabled]));
    const drivers = card("Drivers", null,
      h("p", { class: "muted small", style: "margin-top:0" }, "Enable any driver packages your printers need. Apply installs the selected packages in the CUPS container. For printers that support IPP Everywhere, choose “Driverless” when adding the queue."),
      h("div", {}, ...data.drivers.map(d => h("div", { class: "opt" }, h("label", { class: "switch" }, h("input", { type: "checkbox", checked: d.enabled, onchange: ev => { drvState[d.id] = ev.target.checked; } }), h("strong", {}, d.label)),
        h("div", { class: "opt-desc" }, d.desc)))),
      data.siteDrivers.length ? h("div", { class: "muted small", style: "margin:0 0 10px" }, "Also installed from site.nix: ", data.siteDrivers.map(x => h("span", { class: "mono", style: "margin-right:8px" }, x))) : null,
      h("div", { class: "card-actions" }, h("button", { class: "btn btn-primary btn-sm", onclick: () =>
        api("printing-drivers", JSON.stringify(Object.keys(drvState).filter(k => drvState[k]))).then(() => { toast("Drivers saved"); refreshPending(); load(); }).catch(e => toast(e.message, true)) }, "Save drivers")));
    if (!data.enabled) {
      root.replaceChildren(h("div", { class: "grid" },
        serviceOffCard("printing", "Print server", "Share USB and network printers with your networks, including AirPrint for phones and tablets.", load),
        ...(advanced ? [drivers] : [])));
      return;
    }
    const a = NETWORKS.find(n => n.access && n.access.admin), cupsUrl = a ? `http://${a.prefix}.1:631/` : null;
    const nets = (data.networks || []).map(n => netInfo(n).label);
    const server = card("Print server", data.running ? statusEl("ok", "Running") : statusEl("bad", "Not running"),
      h("p", { class: "muted small", style: "margin-top:0" }, nets.length ? `Shared with ${nets.join(", ")}. Phones, tablets and computers there find the printers on their own (AirPrint / IPP).`
        : "No network has printing access yet (Networks → access)."),
      !advanced ? null : h("div", { class: "card-actions", style: "margin-top:4px" },
        cupsUrl ? h("a", { class: "btn btn-secondary btn-sm", href: cupsUrl, target: "_blank", rel: "noopener noreferrer" }, "Open CUPS ↗") : null,
        h("span", { class: "muted small" }, "CUPS has every advanced option (paper, trays, quality, access lists). Sign in as print-admin with the password in /var/lib/helios/cups-password.")));
    const prow = x => h("tr", {},
      h("td", {}, h("strong", {}, x.description || x.name), x.default ? h("span", { class: "badge", style: "margin-left:6px" }, "default") : null,
        h("div", { class: "secondary mono small" }, x.name), x.location ? h("div", { class: "secondary small" }, x.location) : null),
      !advanced ? null : h("td", { class: "small" }, x.model === "everywhere" ? "Driverless" : h("span", { class: "mono", title: x.model }, x.model.length > 34 ? x.model.slice(0, 32) + "…" : x.model),
        h("div", { class: "secondary mono small", title: x.deviceUri }, x.deviceUri.split("://")[0])),
      h("td", {}, stateEl(x), x.jobs && x.jobs.length ? h("div", { class: "secondary small" }, `${x.jobs.length} in queue`) : null,
        x.live && x.live.message ? h("div", { class: "small", style: x.live.state === "paused" ? "color:var(--bad)" : null }, x.live.message) : null),
      h("td", { class: "actions" },
        h("button", { class: "btn btn-secondary btn-sm", disabled: !x.live, onclick: () => act(api("printer-test", x.name), `Test page sent to ${x.description || x.name}`) }, "Test page"),
        x.live ? h("button", { class: "btn btn-link btn-sm", onclick: () => act(api("printer-pause", x.name, x.live.state === "paused" ? "off" : "on"), x.live.state === "paused" ? "Resumed" : "Paused") },
          x.live.state === "paused" ? "Resume" : "Pause") : null,
        h("button", { class: "btn btn-link btn-sm", onclick: () => editPrinter(x) }, "Edit")));
    const printers = card("Printers", h("button", { class: "btn btn-primary btn-sm", onclick: () => editPrinter(null) }, "Add printer"),
      data.printers.length ? h("div", { class: "table-wrap" }, h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Printer"), advanced ? h("th", {}, "Driver") : null, h("th", {}, "Status"), h("th", { class: "actions" }, ""))),
        h("tbody", {}, ...data.printers.map(prow)))) : h("div", { class: "empty" }, "No printers yet. Plug one in by USB or connect it to your network, then add it below."));
    const found = card("Found on your network", h("button", { class: "btn btn-link btn-sm", onclick: load }, "Look again"),
      data.discovered.length ? h("ul", { class: "list" }, data.discovered.map(d => h("li", {},
        h("div", { class: "name-cell" }, h("div", { class: "primary" }, d.label || d.uri, d.driverless ? h("span", { class: "badge", style: "margin-left:6px" }, "driverless") : null),
          h("div", { class: "secondary mono small" }, d.uri)),
        h("button", { class: "btn btn-secondary btn-sm", onclick: () => editPrinter(null, d) }, "Add"))))
        : h("div", { class: "muted small" }, data.running ? "Nothing new. USB printers show up when plugged in; network printers when they're on and announce themselves." : "CUPS isn't running."));
    const queue = card("Print queue", null, data.jobs.length ? h("div", { class: "table-wrap" }, h("table", { class: "small" }, h("thead", {}, h("tr", {}, h("th", {}, "Job"), h("th", {}, "Printer"), h("th", {}, "From"), h("th", {}, "Size"), h("th", {}, "Sent"), h("th", { class: "actions" }, ""))),
      h("tbody", {}, ...data.jobs.map(j => h("tr", {}, h("td", { class: "mono" }, j.id), h("td", {}, j.printer, j.status ? h("div", { class: "secondary small" }, j.status) : null), h("td", {}, j.user), h("td", {}, j.size ? fmtBytes(j.size) : "—"), h("td", { class: "muted" }, j.submitted),
        h("td", { class: "actions" }, h("button", { class: "btn btn-link btn-sm", style: "color:var(--bad)", onclick: () => act(api("print-cancel", j.id), `${j.id} cancelled`) }, "Cancel")))))))
      : h("div", { class: "muted small" }, "Nothing waiting."));
    // Jobs CUPS gave up on, with the reason its filters or backend reported.
    const failedJobs = data.failed || [];
    const failed = failedJobs.length ? card("Failed jobs", null,
      h("p", { class: "muted small", style: "margin-top:0" }, advanced ? "The most recent jobs that did not print. Open CUPS for the full log." : "The most recent jobs that did not print."),
      h("div", { class: "table-wrap" }, h("table", { class: "small" }, h("thead", {}, h("tr", {}, h("th", {}, "Job"), h("th", {}, "Printer"), h("th", {}, "From"), h("th", {}, "Sent"), h("th", {}, "Error"))),
        h("tbody", {}, ...failedJobs.map(j => h("tr", {}, h("td", { class: "mono" }, j.id), h("td", {}, j.printer), h("td", {}, j.user), h("td", { class: "muted" }, j.submitted),
          h("td", { style: "color:var(--bad)" }, j.status || "Stopped by CUPS"))))))) : null;
    root.replaceChildren(h("div", { class: "grid" }, server, printers, found, queue, failed, advanced ? drivers : null));
  };
  function editPrinter(x, found) {
    const isNew = !x, err = hwErr();
    const slug = t => (t || "").replace(/%20/g, "-").replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "printer";
    const m = x ? { ...x } : { name: slug(found ? found.label.split(" ").slice(-2).join("-") : ""), description: found ? found.label : "", location: "",
      deviceUri: found ? found.uri : "", model: found && found.driverless ? "everywhere" : "", default: !data.printers.length };
    const uris = [...data.discovered, ...data.printers.map(p => ({ uri: p.deviceUri, label: p.description || p.name }))];
    const modelBox = h("div"), results = h("div", { class: "svc-list", style: "flex-direction:column;align-items:stretch;max-height:220px" });
    const drawModel = () => modelBox.replaceChildren(h("div", { class: "muted small" }, "Selected: ", h("strong", {}, m.model === "everywhere" ? "Driverless (IPP Everywhere)" : (m.model || "none yet"))));
    const search = q => api("printer-models", q).then(r => results.replaceChildren(...r.models.map(md => h("button", { type: "button", style: "text-align:left", onclick: () => { m.model = md.model; drawModel(); } }, md.desc || md.model))))
      .catch(e => results.replaceChildren(h("span", { class: "muted small" }, e.message)));
    drawModel(); search(found ? (found.label.split(" ")[0] || "") : "");
    const text = (key, attrs = {}) => h("input", { type: "text", value: m[key] || "", autocomplete: "off", ...attrs, oninput: ev => { m[key] = ev.target.value.trim(); } });
    let uriIn;   // the connection field; the picker above it fills it in
    modal({ title: isNew ? "Add printer" : `Edit ${x.description || x.name}`, wide: true, body: [err,
      h("div", { style: "display:grid;grid-template-columns:2fr 1fr;gap:0 16px" },
        h("label", { class: "field" }, h("span", {}, "Name people see"), text("description", { placeholder: "e.g. Office laser" })),
        h("label", { class: "field" }, h("span", {}, "Queue name"), text("name", { class: "mono" }), h("span", { class: "help" }, "Letters, digits, - and _."))),
      h("label", { class: "field" }, h("span", {}, "Location"), text("location", { placeholder: "e.g. Upstairs office" })),
      h("label", { class: "field" }, h("span", {}, "Connection"),
        uris.length ? hwSelect([["", "Pick a detected printer…"], ...uris.map(u => [u.uri, `${u.label} — ${u.uri.split("://")[0]}`])], uris.some(u => u.uri === m.deviceUri) ? m.deviceUri : "",
          v => { if (v) { m.deviceUri = v; uriIn.value = v; } }) : null,
        h("div", { style: "margin-top:6px" }), (uriIn = text("deviceUri", { class: "mono", placeholder: "usb://…, ipp://printer.local/ipp/print, socket://10.30.0.50" }))),
      h("div", { class: "card-section" }, h("h3", {}, "Driver"),
        h("p", { class: "muted small", style: "margin-top:0" }, "Driverless works for most printers. Otherwise search for your model; if it's missing, turn on a driver package under Drivers (shown in Advanced mode) and apply first."),
        h("input", { type: "search", placeholder: "Search models, e.g. Brother HL-L2350", style: "width:100%", oninput: ev => { clearTimeout(results._t); results._t = setTimeout(() => search(ev.target.value), 250); } }),
        results, modelBox),
      h("label", { class: "switch", style: "margin-top:12px" }, h("input", { type: "checkbox", checked: !!m.default, onchange: ev => { m.default = ev.target.checked; } }), h("strong", {}, "Default printer"))],
      foot: close => [
        h("button", { class: "btn btn-primary", onclick: () => { err.hidden = true;
          const body = { name: m.name, description: m.description || m.name, location: m.location, deviceUri: m.deviceUri, model: m.model, default: !!m.default, ...(x ? { from: x.name } : {}) };
          api("printer-set", JSON.stringify(body)).then(() => { close(); hwSaved(`${body.description} saved`, load); }).catch(e => hwShowErr(err, e)); } }, isNew ? "Add printer" : "Save"),
        h("button", { class: "btn btn-link", onclick: close }, "Cancel"),
        h("span", { class: "spacer" }),
        !isNew ? h("button", { class: "btn btn-link", style: "color:var(--bad)", onclick: () => confirmDialog(`Remove ${x.description || x.name}?`, "The printer disappears from every device when you apply.", "Remove printer", true)
          .then(ok => ok && api("printer-remove", x.name).then(() => { close(); hwSaved(`${x.description || x.name} removed`, load); }).catch(e => hwShowErr(err, e))) }, "Remove printer") : null] });
  }
  root.append(h("div", { class: "loading" }, "Loading…"));
  load();
}

/* ------------------------------------------------------------- Advanced */
/* ------------------------------------------------------- Admin account */
// The router login (Cockpit, sudo): change its password, and two-factor sign-in
// for Cockpit with an authenticator app (TOTP). Takes effect at once: no apply.
function accountCard(r, reload, g) {
  const err = hwErr();
  const on = r.totp, enforced = r.totpEnforced !== false;
  const gated = g && g.enforced;   // the passkey gate asks for the second factor instead
  return card("Admin account", gated ? statusEl("ok", "Passkey sign-in") : on && enforced ? statusEl("ok", "Two-factor on") : on ? statusEl("bad", "Two-factor not enforced") : statusEl("warn", "Password only"),
    h("dl", { class: "kv" },
      h("dt", {}, "Login"), h("dd", { class: "mono" }, r.user),
      h("dt", {}, "Password set"), h("dd", {}, r.passwordChanged ? new Date(r.passwordChanged * 1000).toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" }) : "—"),
      h("dt", {}, "Second factor"), h("dd", {}, gated ? "At the sign-in gate: passkey (or code fallback)" : !on ? "None" : enforced ? "A code from your app, at Cockpit sign-in" : "Code set up, but not asked for"),
      h("dt", {}, "SSH keys"), h("dd", {}, `${r.sshKeys || 0} (set in site.nix)`)),
    gated ? null : h("div", { class: "alert alert-info small" }, h("strong", {}, "Recommended: a passkey. "),
      "Use Passkey sign-in (below) for the strongest second factor with the fewest prompts. A code at Cockpit sign-in (here) is the simpler fallback."),
    h("p", { class: "muted small" }, "The second factor covers these pages. SSH only takes keys, and the console, the rescue port and Cockpit's administrative access keep the password alone, so a lost key or phone can't lock you out of the router itself."),
    on && !enforced ? h("div", { class: "alert alert-bad small" }, h("strong", {}, "Cockpit isn't asking for the code. "),
      "This system version doesn't have two-factor sign-in (a rollback to an older generation?). Update or roll forward to turn it back on.") : null,
    r.mutableUsers === false ? h("div", { class: "alert alert-info small" }, "Passwords on this router are set in its Nix configuration (users.mutableUsers = false), so change them there.") : null,
    err,
    h("div", { class: "card-actions" },
      r.mutableUsers === false ? null : h("button", { class: "btn btn-secondary btn-sm", onclick: () => passwordDialog(r.user, reload) }, "Change password"),
      gated ? null : on
        ? [h("button", { class: "btn btn-secondary btn-sm", onclick: () => currentCodeDialog({ title: "Move to a new phone",
              intro: "First, a current code from the app on your old phone (or a recovery code).", okLabel: "Next",
              submit: code => totpSetup(r.user, reload, code) }) }, "Move to a new phone"),
           h("button", { class: "btn btn-danger btn-sm", onclick: () => currentCodeDialog({ title: "Turn off two-factor sign-in?",
              intro: "Cockpit will ask for the password only. The app's codes and the recovery codes stop working. Enter a current code from the app (or a recovery code) to confirm.",
              okLabel: "Turn off", danger: true,
              submit: code => apiInput(code, "account-2fa-disable").then(() => { toast("Two-factor sign-in is off"); reload(); }) }) }, "Turn off")]
        : h("button", { class: "btn btn-secondary btn-sm", onclick: () => totpSetup(r.user, reload, null) }, "Use a code at Cockpit sign-in")));
}

/* -------------------------------------------------- Passkey sign-in (gate) */
// Authelia in front of Cockpit (modules/gate.nix). Passkeys are the preferred
// second factor: one that checks its PIN gets you past the gate on its own, so the
// admin password is typed once (in Cockpit). A code is the fallback: password and
// code at the gate, then the password again in Cockpit.
const PASSKEY_WHY = [h("strong", {}, "Passkeys are HeliOS's recommended second factor. "),
  "Any passkey works: the one built into your phone or computer, a password manager like Bitwarden, or a hardware key (YubiKey, pico-fido…). It can't be phished and lets you type the admin password just once. ",
  "A 6-digit code works as a fallback, but then you type the password twice (at the gate and in Cockpit), and codes can be phished."];

function askPassword({ title, intro, okLabel, danger = false, submit }) {
  const pw = h("input", { type: "password", autocomplete: "current-password" });
  const err = hwErr();
  const m = modal({ title, body: [intro ? h("p", {}, intro) : null, err, h("label", { class: "field" }, h("span", {}, "Admin password"), pw)],
    foot: close => [
      h("button", { class: "btn " + (danger ? "btn-danger" : "btn-primary"), onclick: ev => {
        err.hidden = true; ev.target.disabled = true;
        Promise.resolve().then(() => submit(pw.value)).then(close).catch(e => hwShowErr(err, e))
          .finally(() => { ev.target.disabled = false; });
      } }, okLabel),
      h("button", { class: "btn btn-link", onclick: close }, "Cancel")] });
  pw.addEventListener("keydown", ev => { if (ev.key === "Enter") m.root.querySelector(".modal-foot .btn").click(); });
  pw.focus();
}

function downloadText(text, filename, type = "application/x-x509-ca-cert") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h("a", { href: url, download: filename });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function gateStep(done, title, ...body) {
  return h("li", { class: "gate-step" + (done ? " done" : "") },
    statusEl(done ? "ok" : "warn", title), h("div", { class: "gate-step-body" }, body));
}

const GATE_GUIDE = "https://github.com/helios-router/helios/wiki/Passkey-Sign-In";
const AETHON_GUIDE = "https://github.com/helios-router/helios/wiki/Access-Points-and-Aethon";
// Characters Aethon refuses in an SSID (pkgs/aethon.py SSID_REFUSED, Aethon src/assign.rs valid_ssid).
// Keep the three tables identical: controls, invisible and direction-changing characters, special spaces,
// private use, variation selectors other than U+FE0F, plane 14 tags and planes 15-16.
const SSID_REFUSED = /[\u0000-\u001f\u007f-\u00a0\u00ad\u034f\u061c\u115f\u1160\u1680\u17b4\u17b5\u180b-\u180f\u2000-\u200f\u2028-\u202f\u205f-\u206f\u3000\u3164\ue000-\uf8ff\ufe00-\ufe0e\ufeff\uffa0\ufff0-\ufffb\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0000}-\u{e0fff}\u{f0000}-\u{10ffff}]/u;
const SSID_HIDDEN_ERROR = "Wi-Fi names must be visible text: no invisible, direction-changing or special spaces, and no space at either end.";
// Why Aethon would refuse this SSID, or null. Lone surrogates can't be sent as UTF-8.
const ssidProblem = text => {
  if (typeof text !== "string" || /[\ud800-\udfff]/u.test(text)) return "The name must be valid text.";
  const size = new TextEncoder().encode(text).length;
  if (!size || size > 32) return "The name must be 1 to 32 bytes.";
  if (text.startsWith(" ") || text.endsWith(" ") || SSID_REFUSED.test(text)) return SSID_HIDDEN_ERROR;
  return null;
};
// An SSID as an AP reports it, with hidden characters shown as ⟨U+XXXX⟩: any neighbour can broadcast any name.
const ssidShown = text => {
  const out = Array.from(String(text), c => {
    const code = c.codePointAt(0);
    return SSID_REFUSED.test(c) || (code >= 0xd800 && code <= 0xdfff) ? `⟨U+${code.toString(16).toUpperCase().padStart(4, "0")}⟩` : c;
  });
  if (out[0] === " ") out[0] = "⟨U+0020⟩";
  if (out.length > 1 && out[out.length - 1] === " ") out[out.length - 1] = "⟨U+0020⟩";
  return out.join("");
};
// Aethon release binaries offered by the AP setup command (pkgs/aethon.py RELEASE_ASSETS).
const AETHON_CPUS = [
  ["aarch64-unknown-linux-musl", "64-bit ARM (RT-AX88U and most current ASUS models)"],
  ["armv7-unknown-linux-musleabihf", "32-bit ARMv7 with hardware floating point"],
  ["armv7-unknown-linux-musleabi", "32-bit ARMv7, soft-float"],
  ["x86_64-unknown-linux-musl", "x86-64"]];
const guideLink = text => h("a", { href: GATE_GUIDE, target: "_blank", rel: "noopener noreferrer" }, text);

function passkeyCard(g, reload, user) {
  const err = hwErr();
  const show = e => hwShowErr(err, e);
  if (!g.enabled) {
    return card("Passkey sign-in", h("span", { class: "muted small" }, "Off"),
      h("div", { class: "alert alert-info small" }, PASSKEY_WHY),
      h("p", {}, "Adds a sign-in page in front of these pages. Optional: it downloads Authelia (about 50 MB) at the next Apply; then set it up here, step by step."),
      h("p", { class: "muted small" }, h("strong", {}, "You'll need: "), "somewhere to keep a passkey: your phone or computer (Windows Hello, Apple, Google), a password manager (Bitwarden, 1Password…), or a hardware key with a PIN. About 10 minutes. ", guideLink("Read the full guide")),
      err,
      h("div", { class: "card-actions" }, h("button", { class: "btn btn-primary btn-sm", onclick: () =>
        api("service-set", "gate", "on").then(() => { toast("Passkey sign-in turned on — apply to download and start it"); refreshPending(); reload(); }).catch(show) },
        "Turn on passkey sign-in")));
  }
  const keys = g.passkeys || [], gatePage = `${g.url}/auth/`;
  const pwAct = (title, intro, okLabel, cmd, extra = {}, after = null, danger = false) => askPassword({ title, intro, okLabel, danger,
    submit: pw => apiInput(JSON.stringify({ current: pw, ...extra }), cmd).then(r => { if (after) after(r); reload(); }) });
  const canEnforce = g.synced && (keys.length > 0 || g.totp);
  return card("Passkey sign-in",
    g.enforced ? statusEl("ok", "Required at sign-in") : statusEl("warn", "Set up, not required yet"),
    h("div", { class: "alert alert-info small" }, PASSKEY_WHY),
    h("p", { class: "muted small" }, "Work through the steps in order; each turns green when it's done. ", guideLink("Full guide, with screenshots of each step and what to do if something goes wrong.")),
    g.error ? h("div", { class: "alert alert-warn small" }, `The sign-in service isn't answering yet (${g.error}). If you just applied, give it a minute.`) : null,
    err,
    h("ol", { class: "gate-steps" },
      gateStep(g.synced, "The gate knows the admin password",
        h("p", { class: "muted small" }, "The sign-in page uses the same admin password as Cockpit. Copy it there once; changing the password here keeps both in step."),
        g.synced ? null : h("button", { class: "btn btn-secondary btn-sm", onclick: () =>
          pwAct("Copy the admin password to the sign-in page", "Enter the current admin password.", "Copy", "gate-sync", {}, () => toast("Password copied to the sign-in page")) }, "Copy password")),
      certStep(g, reload, show),
      gateStep(keys.length > 0, `Passkeys (${keys.length}) — recommended`,
        keys.length ? h("ul", { class: "list" }, keys.map(k => h("li", {},
          h("span", {}, k.description, k.discoverable ? null : h("span", { class: "muted small" }, " (not stored on the key)")),
          h("span", { class: "muted small" }, k.lastUsed ? `last used ${fmtAgo(Date.parse(k.lastUsed) / 1000)}` : "not used yet"),
          h("button", { class: "btn btn-link btn-sm", onclick: () => pwAct(`Remove "${k.description}"?`, "It won't open the sign-in page any more.", "Remove", "gate-passkey-remove", { kid: k.kid }, () => toast("Passkey removed"), true) }, "Remove"))))
          : h("p", { class: "muted small" }, "None yet. Register two if you can (two devices, or a key and your phone), so losing one isn't a problem."),
        h("button", { class: "btn btn-primary btn-sm", disabled: !g.synced, title: g.synced ? null : "Copy the password first",
          onclick: () => addPasskeyDialog(gatePage, reload, user) }, "Add passkey")),
      gateStep(!!g.totp, "Code from an app — fallback",
        h("p", { class: "muted small" }, "For when you don't have a passkey to hand. With a code you type the admin password twice: at the gate and in Cockpit."),
        g.totp
          ? h("button", { class: "btn btn-link btn-sm", onclick: () => pwAct("Remove the code?", "The gate will only take passkeys.", "Remove", "gate-totp-remove", {}, () => toast("Code removed"), true) }, "Remove code")
          : h("button", { class: "btn btn-secondary btn-sm", disabled: !g.synced, onclick: () => askPassword({ title: "Set up a code (fallback)", intro: "Enter the current admin password.", okLabel: "Next",
              submit: pw => apiInput(JSON.stringify({ current: pw }), "gate-totp-begin").then(b => gateTotpDialog(b, reload)) }) }, "Set up code")),
      gateStep(g.enforced, "Try it",
        h("p", { class: "muted small" }, "Before requiring it, check your passkey works: open the ",
          h("a", { href: gatePage, target: "_blank", rel: "noopener noreferrer" }, "sign-in page"),
          " in a private window, choose “Sign in with a passkey” and confirm it (fingerprint, face, PIN or master password). If you land on a “signed in” page, you're ready.")),
      gateStep(g.enforced, "Require it at sign-in",
        h("p", { class: "muted small" }, `Then sign in at ${g.url} (other addresses go there).`, g.rescue ? " The rescue port skips it: admin password only." : "",
          g.legacyTotp ? " The code Cockpit asks for now is retired at the same time; the gate takes over." : ""),
        g.enforced
          ? h("button", { class: "btn btn-danger btn-sm", onclick: () => pwAct("Stop requiring passkey sign-in?", "Cockpit will ask for the admin password only. Your passkeys and code stay registered.", "Stop requiring", "gate-enforce", { on: false }, () => toast("No longer required"), true) }, "Stop requiring")
          : h("button", { class: "btn btn-primary btn-sm", disabled: !canEnforce, title: canEnforce ? null : "Copy the password and add a passkey (or code) first",
              onclick: () => pwAct("Require passkey sign-in?", "Make sure you've signed in at the gate once with your passkey. If anything goes wrong: the rescue port, or `sudo helios-ctl gate-off` over SSH or on the console.", "Require", "gate-enforce", { on: true },
                r => toast(r.retiredCockpitCode ? "Required — the old Cockpit code is retired" : "Required at sign-in")) }, "Require at sign-in"))),
    h("p", { class: "muted small" }, `Authelia ${g.autheliaVersion || ""}. Locked out? Use the rescue port, or run sudo helios-ctl gate-off over SSH or on the console.`));
}

// Browsers only allow passkeys on a page with a trusted certificate: either the
// owner's domain (Let's Encrypt, nothing to install) or the router's own (install once)
const DNS_HELP = {
  cloudflare: ["Cloudflare", [
    "In the Cloudflare dashboard: My Profile → API Tokens → Create Token.",
    "Next to “Edit zone DNS”, choose Use template. Keep Zone · DNS · Edit and add a line: Zone · Zone · Read.",
    "Zone Resources: Include · Specific zone · your domain (only that one).",
    "TTL (expiry): leave it empty, so the token never expires. A token that runs out stops the certificate renewing.",
    "Continue to summary → Create Token, and copy it (it starts with cfut_; Cloudflare shows it once)."]],
  desec: ["deSEC", [
    "At desec.io (free names like yourname.dedyn.io, or your own domain): log in → Token management → create a token and copy it.",
    "Safer: give it a policy that only allows writing TXT records under _acme-challenge (see the guide).",
    "deSEC is slow to publish records, so the first certificate takes about 4 minutes."]],
};
const PROVIDERS = [["cloudflare", "Cloudflare"], ["desec", "deSEC (free yourname.dedyn.io names)"]];
const TOKEN_MIN_DAYS = 120;   // helios-ctl warns below this too: renewals start ~30 days before expiry

// "Your own name" (Let's Encrypt) or "the router's own certificate": saved to
// state.json by gate-domain, applied with the usual Apply (confirm or roll back)
function gateNameForm(g, reload, show) {
  const n = g.name || { applied: {}, saved: {}, site: {}, readOnly: [] };
  const ro = k => (n.readOnly || []).includes(k);
  const val = k => (ro(k) ? n.site[k] : n.saved[k]) ?? n.applied[k] ?? "";
  const m = { choice: val("domain") ? "own" : "router" };
  const name = h("input", { type: "text", class: "mono", autocomplete: "off", spellcheck: "false", maxlength: 253,
    placeholder: "helios.example.com", value: val("domain"), disabled: ro("domain") });
  const prov = h("select", { disabled: ro("dnsProvider") }, PROVIDERS.map(([k, l]) => h("option", { value: k, selected: (val("dnsProvider") || "cloudflare") === k }, l)));
  const email = h("input", { type: "email", autocomplete: "off", maxlength: 254, placeholder: "optional", value: val("acmeEmail"), disabled: ro("acmeEmail") });
  const site = k => ro(k) ? h("span", { class: "help" }, "Set in site.nix, so it can only be changed there.") : null;
  const fields = h("div", { class: "gate-name-fields" },
    h("label", { class: "field" }, h("span", {}, "Name for the sign-in page"), name, site("domain") ||
      h("span", { class: "help" }, "A name under a domain whose DNS is at the provider, like helios.example.com or yourname.dedyn.io. Nothing is exposed to the internet.")),
    h("label", { class: "field" }, h("span", {}, "DNS provider"), prov, site("dnsProvider")),
    h("label", { class: "field" }, h("span", {}, "E-mail for Let's Encrypt"), email, site("acmeEmail") || h("span", { class: "help" }, "Optional: Let's Encrypt writes if the certificate isn't renewing.")));
  const choices = [["own", "Your own name", "Recommended: a Let's Encrypt certificate every browser trusts, nothing to install."],
    ["router", "The router's own certificate", "Install the router's certificate once on each device that signs in."]];
  const cardsEl = h("div", { class: "radio-cards auto" });
  const draw = () => {
    cardsEl.replaceChildren(...choices.map(([k, l, d]) => h("label", { class: "radio-card" + (m.choice === k ? " on" : "") },
      h("input", { type: "radio", name: "gate-cert-choice", value: k, checked: m.choice === k, disabled: ro("domain"),
        onchange: () => { m.choice = k; draw(); } }), h("div", {}, h("strong", {}, l), h("span", {}, d)))));
    fields.hidden = m.choice !== "own";
  };
  draw();
  const save = (confirmed = false) => {
    let args;
    if (m.choice === "router") {
      if (!n.saved.domain && !n.applied.domain) return Promise.resolve(toast("Already using the router's own certificate"));
      args = ["--clear"];
    } else {
      args = [];
      if (!ro("domain")) args.push(`--domain=${name.value.trim()}`);
      if (!ro("dnsProvider")) args.push(`--provider=${prov.value}`);
      if (!ro("acmeEmail") && email.value.trim()) args.push(`--email=${email.value.trim()}`);
    }
    if (confirmed) args.push("--confirm-rename");
    return api("gate-domain", ...args).then(r => {
      toast(r.changed ? "Saved — apply to switch the sign-in page's certificate" : "Nothing changed");
      refreshPending(); reload();
    }, e => {
      if (e.confirm !== "rename") throw e;
      return confirmDialog("Change the sign-in page's name?", e.message, "Change name", true).then(ok => ok ? save(true) : null);
    });
  };
  const err = hwErr();
  const savedName = n.saved.domain || null, appliedName = n.applied.domain || null;
  const pending = savedName !== appliedName && !ro("domain")
    ? h("div", { class: "alert alert-info small" }, savedName ? `Saved ${savedName}: apply to use it. ` : "Saved: apply to go back to the router's own certificate. ",
      "After the apply, the router's address for this page changes, and passkeys registered for the old name need adding again.")
    : null;
  return h("div", { class: "gate-name" }, cardsEl, fields, pending, err,
    ro("domain") ? null : h("div", { class: "card-actions" },
      h("button", { class: "btn btn-secondary btn-sm", onclick: ev => { err.hidden = true; ev.target.disabled = true;
        save().catch(e => hwShowErr(err, e)).finally(() => { ev.target.disabled = false; }); } }, "Save")));
}

function providerHelp(provider) {
  const [prov, steps] = DNS_HELP[provider] || [provider, []];
  return [prov, h("ol", { class: "muted small gate-help" }, steps.map(t => h("li", {}, t)))];
}

function certStep(g, reload, show) {
  const c = g.certificate || {};
  const dl = h("button", { class: "btn btn-secondary btn-sm", onclick: () => api("gate-ca").then(r => downloadText(r.pem, r.filename)).catch(show) },
    c.domain ? "Download router certificate (backup)" : "Download certificate");
  if (!c.domain) {
    return gateStep(!!g.ca, "Your browser trusts the sign-in page",
      h("p", { class: "muted small" }, "Browsers only allow passkeys on pages with a trusted certificate. Choose how:"),
      gateNameForm(g, reload, show),
      h("p", { class: "muted small", style: "margin-top:8px" }, "Router's own certificate: download it and install it as a trusted authority, once per device (on a phone: Settings → Security → install a certificate). With your own name, the next step after the apply is the provider's API token."),
      dl);
  }
  const [prov, help] = providerHelp(c.provider);
  const le = c.issuer === "letsencrypt";
  const fallback = !le && c.tokenSet && g.enforced;
  const daysLeft = c.tokenExpires ? Math.floor((c.tokenExpires - Date.now() / 1000) / 86400) : null;
  const change = h("details", { class: "gate-change" }, h("summary", {}, "Change the name or provider"), gateNameForm(g, reload, show));
  return gateStep(le, `Certificate for ${c.domain}`,
    fallback ? h("div", { class: "alert alert-warn small" }, h("strong", {}, "Using the router's own certificate for now. "),
      "Devices that haven't installed it can't use passkeys until Let's Encrypt works again; the code fallback still works on them. Check the token and the internet connection.") : null,
    daysLeft !== null && daysLeft < TOKEN_MIN_DAYS ? h("div", { class: "alert alert-warn small" }, h("strong", {}, `The ${prov} token expires in ${Math.max(0, daysLeft)} days. `),
      "Renewal stops working then. Make a new token with no expiry and set it here.") : null,
    h("p", { class: "muted small" }, le
      ? `Let's Encrypt, renewed automatically (valid until ${new Date(c.expires * 1000).toLocaleDateString()}). Browsers trust it: nothing to install.`
      : c.tokenSet
        ? "Waiting for Let's Encrypt (usually a minute). Until then, and if renewal keeps failing, the router's own certificate is used."
        : `Needs a ${prov} API token so the router can prove the domain with a DNS record. Nothing is exposed to the internet; the token stays on the router.`),
    c.tokenSet && le ? null : help,
    !le && c.log && c.log.length ? h("div", {}, h("div", { class: "muted small" }, "Latest from the certificate service:"),
      h("pre", { class: "mono small gate-log" }, c.log.join("\n"))) : null,
    h("div", { class: "card-actions" },
      h("button", { class: "btn btn-" + (c.tokenSet ? "secondary" : "primary") + " btn-sm", onclick: () => dnsTokenDialog(prov, reload) }, c.tokenSet ? `Replace ${prov} token` : `Set ${prov} token`),
      dl),
    change);
}

function dnsTokenDialog(prov, reload) {
  const pw = h("input", { type: "password", autocomplete: "current-password" });
  const tok = h("input", { type: "password", autocomplete: "off", spellcheck: false, class: "mono" });
  const err = hwErr();
  modal({ title: `${prov} API token`, body: [
    h("p", {}, "Stored on the router only (root-only), never in git or backups."),
    err,
    h("label", { class: "field" }, h("span", {}, `${prov} API token`), tok),
    h("label", { class: "field" }, h("span", {}, "Admin password"), pw)],
  foot: close => [
    h("button", { class: "btn btn-primary", onclick: ev => { err.hidden = true; ev.target.disabled = true;
      apiInput(JSON.stringify({ current: pw.value, token: tok.value.trim() }), "gate-dns-token")
        .then(r => { close();
          toast(r.warning || (r.issuer === "letsencrypt" ? "Token saved — Let's Encrypt certificate in place" : "Token saved — the certificate usually arrives within a minute"), !!r.warning);
          reload(); })
        .catch(e => hwShowErr(err, e)).finally(() => { ev.target.disabled = false; }); } }, "Save"),
    h("button", { class: "btn btn-link", onclick: close }, "Cancel")] });
  tok.focus();
}

function addPasskeyDialog(gatePage, reload, user) {
  const codeBox = h("div", { class: "mono", style: "font-size:1.3em;letter-spacing:.1em;margin:6px 0" }, "—");
  const err = hwErr();
  const fetchCode = () => api("gate-code").then(r => {
    codeBox.textContent = r.code || "—";
    if (!r.code && r.text) codeBox.textContent = r.text;
  }).catch(e => hwShowErr(err, e));
  modal({ title: "Add a passkey", wide: true, onClose: reload, body: [
    h("p", {}, "Keep this window open: you'll need the code from step 3."),
    h("ol", { class: "steps" },
      h("li", {}, "Open the ", h("a", { href: gatePage, target: "_blank", rel: "noopener noreferrer" }, "sign-in page"),
        " (it opens in a new tab). Sign in with username ", h("strong", { class: "mono" }, user || "your admin login"), " and the admin password."),
      h("li", {}, "Open ", h("strong", {}, "Settings"), " (top right) → ", h("strong", {}, "Two-Factor Authentication"),
        ". Under ", h("strong", {}, "WebAuthn Credentials"), " (that's what Authelia calls passkeys), choose ", h("strong", {}, "Add"),
        " and give it a name you'll recognise, like “Bitwarden”, “Pixel” or “pico-fido”."),
      h("li", {}, "It asks for a one-time code to confirm it's you. Press the button and type in the code:", codeBox,
        h("button", { class: "btn btn-secondary btn-sm", onclick: fetchCode }, "Show latest code"),
        h("div", { class: "muted small" }, "Codes last 5 minutes. No code? Ask for a new one on the sign-in page, then press the button again.")),
      h("li", {}, "Your browser offers where to save it: this device, your password manager, your phone, or a security key (plug it in, enter its PIN, touch it). Confirm with your fingerprint, face, PIN or master password."),
      h("li", {}, "Back here, press ", h("strong", {}, "Done"), ". The passkey shows in the list. Then do “Try it”.")),
    h("p", { class: "muted small" }, "Your PIN, fingerprint or master password is checked by your device, password manager or key; the router never sees it. Browser says passkeys aren't available? The certificate step isn't done on this device."),
    err],
  foot: close => [h("button", { class: "btn btn-primary", onclick: close }, "Done")] });
}

function gateTotpDialog(b, reload) {
  const qr = b.qrSvg ? safeSvg(b.qrSvg) : null;
  const code = h("input", { type: "text", inputmode: "numeric", autocomplete: "one-time-code", maxlength: 7, class: "mono", placeholder: "123456" });
  const err = hwErr();
  modal({ title: "Code (fallback)", wide: true, onClose: reload, body: [
    h("p", {}, "Scan this into an authenticator app (or type the key), then enter the code it shows to check it worked."),
    h("div", { class: "secret-grid" },
      qr ? h("div", { class: "qr", role: "img", "aria-label": "QR code for the authenticator app" }, qr) : null,
      h("div", {}, h("div", { class: "muted small" }, "Key"), h("div", { class: "mono", style: "word-break:break-all" }, b.secret.replace(/(.{4})/g, "$1 ").trim()))),
    err, h("label", { class: "field" }, h("span", {}, "Code"), code)],
  foot: close => [
    h("button", { class: "btn btn-primary", onclick: () => { err.hidden = true;
      apiInput(code.value.trim(), "gate-totp-check").then(() => { close(); toast("Code works — it's ready as a fallback"); }).catch(e => hwShowErr(err, e)); } }, "Check"),
    h("button", { class: "btn btn-link", onclick: close }, "Close")] });
}

// Asks for a current app code (or recovery code); submit(code) returns a promise,
// and its error is shown in the dialog
function currentCodeDialog({ title, intro, okLabel, danger = false, submit }) {
  const code = h("input", { type: "text", inputmode: "numeric", autocomplete: "one-time-code", maxlength: 9, class: "mono", placeholder: "123456" });
  const err = hwErr();
  const m = modal({ title, body: [h("p", {}, intro), err, h("label", { class: "field" }, h("span", {}, "Code"), code)],
    foot: close => [
      h("button", { class: "btn " + (danger ? "btn-danger" : "btn-primary"), onclick: ev => {
        err.hidden = true; ev.target.disabled = true;
        Promise.resolve().then(() => submit(code.value.trim())).then(close).catch(e => hwShowErr(err, e))
          .finally(() => { ev.target.disabled = false; });
      } }, okLabel),
      h("button", { class: "btn btn-link", onclick: close }, "Cancel")] });
  code.addEventListener("keydown", ev => { if (ev.key === "Enter") m.root.querySelector(".modal-foot .btn").click(); });
  code.focus();
}

function passwordDialog(user, reload) {
  const cur = h("input", { type: "password", autocomplete: "current-password" });
  const pw = h("input", { type: "password", autocomplete: "new-password" });
  const pw2 = h("input", { type: "password", autocomplete: "new-password" });
  const err = hwErr();
  modal({ title: `New password for ${user}`, body: [
    h("p", {}, "Used to sign in to Cockpit, for sudo and on the console. It changes right away; this session stays signed in."),
    err,
    h("label", { class: "field" }, h("span", {}, "Current password"), cur),
    h("label", { class: "field" }, h("span", {}, "New password"), pw, h("span", { class: "help" }, "12–128 characters. A passphrase of a few words works well.")),
    h("label", { class: "field" }, h("span", {}, "Confirm"), pw2)],
  foot: close => [
    h("button", { class: "btn btn-primary", onclick: ev => {
      err.hidden = true;
      if (pw.value !== pw2.value) return hwShowErr(err, new Error("The two passwords don't match"));
      ev.target.disabled = true;
      apiInput(JSON.stringify({ current: cur.value, new: pw.value }), "account-password")
        .then(() => { close(); toast("Password changed"); reload(); })
        .catch(e => hwShowErr(err, e))
        .finally(() => { ev.target.disabled = false; });
    } }, "Change password"),
    h("button", { class: "btn btn-link", onclick: close }, "Cancel")] });
}

// currentCode: null when turning it on, a current code when moving to a new phone.
// Returns the begin call's promise, so a wrong current code shows in the caller's dialog.
function totpSetup(user, reload, currentCode) {
  const replacing = currentCode != null;
  return apiInput(replacing ? currentCode : "", "account-2fa-begin").then(b => {
    const qr = b.qrSvg ? safeSvg(b.qrSvg) : null;
    const code = h("input", { type: "text", inputmode: "numeric", autocomplete: "one-time-code", maxlength: 7, class: "mono", placeholder: "123456" });
    const err = hwErr();
    const body = h("div", {},
      h("p", {}, "1. In an authenticator app (Aegis, 2FAS, Google Authenticator, a password manager…), add an account by scanning this code, or type in the key."),
      replacing ? h("div", { class: "alert alert-info small" }, "The current app keeps working until you finish here.") : null,
      h("div", { class: "secret-grid" },
        qr ? h("div", { class: "qr", role: "img", "aria-label": "QR code for the authenticator app" }, qr) : null,
        h("div", {},
          h("div", { class: "muted small" }, "Key"), h("div", { class: "mono", style: "word-break:break-all;font-size:1.05em;margin:4px 0 12px" }, b.secret.replace(/(.{4})/g, "$1 ").trim()),
          h("div", { class: "muted small" }, `Account: ${user} · time-based · 6 digits · 30 s`))),
      h("p", { style: "margin-top:14px" }, "2. Enter the code the app shows now."),
      err,
      h("label", { class: "field" }, h("span", {}, "Code"), code));
    const m = modal({ title: "Two-factor sign-in", wide: true, body, foot: close => [
      h("button", { class: "btn btn-primary", onclick: ev => {
        err.hidden = true; ev.target.disabled = true;
        apiInput(code.value.trim(), "account-2fa-enable")
          .then(r => { close(); recoveryDialog(r.recoveryCodes); reload(); })
          .catch(e => hwShowErr(err, e))
          .finally(() => { ev.target.disabled = false; });
      } }, "Turn on"),
      h("button", { class: "btn btn-link", onclick: close }, "Cancel")] });
    code.addEventListener("keydown", ev => { if (ev.key === "Enter") m.root.querySelector(".btn-primary").click(); });
    code.focus();
  }, e => { if (replacing) throw e; toast(e.message, true); });
}

function recoveryDialog(codes) {
  const text = `HeliOS recovery codes (each works once, in place of an app code):\n${codes.join("\n")}\n`;
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  modal({ title: "Two-factor sign-in is on", onClose: () => URL.revokeObjectURL(url), body: [
    h("div", { class: "alert alert-warn" }, h("strong", {}, "Save these recovery codes now. "),
      "Each one signs you in once without the phone. They aren't shown again."),
    h("pre", { class: "mono", style: "font-size:1.1em;line-height:1.6" }, codes.join("\n")),
    h("p", { class: "muted small" }, "Lost the phone and the codes? Sign in with SSH or on the console and delete /var/lib/helios/totp/<login>, or boot the installer's Recovery shell.")],
  foot: close => [h("a", { class: "btn btn-primary", href: url, download: "helios-recovery-codes.txt" }, "Download"),
    h("button", { class: "btn btn-link", onclick: close }, "I've saved them")] });
}

function mountPodman(host, reloadServices) {
  const live = h("div"), settings = h("div"), notice = h("div", { role: "status", class: "small muted" });
  const refresh = h("button", { class: "btn btn-secondary btn-sm", onclick: () => load(true) }, "Refresh");
  let loading = false, request = 0;
  host.replaceChildren(card("Podman", refresh, notice, live, settings));

  const logs = x => {
    const output = h("pre", { class: "log", tabindex: 0 }, "Loading…");
    const loadLogs = () => api("podman-logs", x.name).then(r => {
      output.textContent = r.text || "No journal entries.";
      output.scrollTop = output.scrollHeight;
    }).catch(e => { output.textContent = e.message; });
    modal({ title: `${x.label} logs`, wide: true, body: [output], foot: close => [
      h("button", { class: "btn btn-secondary", onclick: loadLogs }, "Refresh"),
      h("button", { class: "btn btn-link", onclick: close }, "Close")] });
    loadLogs();
  };
  const restart = (button, x) => {
    button.disabled = true;
    api("podman-restart", x.name).then(() => {
      toast(`Restart requested for ${x.label}`);
      load();
    }).catch(e => toast(e.message, true)).finally(() => { button.disabled = false; });
  };
  const select = (options, value, label, change) => {
    const input = hwSelect(options, value, next => {
      input.disabled = true;
      change(next).then(() => {
        refreshPending();
        return load(true);
      }).catch(e => { input.value = value; toast(e.message, true); }).finally(() => { input.disabled = false; });
    });
    input.setAttribute("aria-label", label);
    return input;
  };
  const table = (headers, rows) => h("div", { class: "table-wrap" }, h("table", {},
    h("thead", {}, h("tr", {}, headers.map(label => h("th", {}, label)))), h("tbody", {}, rows)));

  const render = (r, includeSettings) => {
    notice.textContent = r.available ? "" : "Podman status is unavailable.";
    const rows = r.containers.map(x => {
      const active = x.state?.toLowerCase() === "running";
      const failed = x.unitState === "failed" || x.state?.toLowerCase() === "exited";
      const status = x.state || (!x.applied ? "Off" : x.unitState === "failed" ? "Failed"
        : (x.service === "logwatch" || x.name === "helios-llama") && x.unitState === "inactive" ? "Idle between runs" : "Waiting for container");
      return h("tr", {}, h("td", {}, h("strong", {}, x.label), h("div", { class: "small muted mono" }, x.image || x.name)),
        h("td", {}, statusEl(failed ? "bad" : active ? "ok" : "warn", status)),
        h("td", { class: "mono" }, x.cpu || "—"), h("td", { class: "mono" }, x.memory || "—"),
        h("td", { class: "actions" },
          h("button", { class: "btn btn-secondary btn-sm", onclick: () => logs(x) }, "Logs"),
          x.applied && x.service !== "logwatch" ? h("button", { class: "btn btn-secondary btn-sm",
            onclick: ev => restart(ev.currentTarget, x) }, "Restart") : null));
    });
    live.replaceChildren(rows.length ? table(["Container", "Status", "CPU", "Memory", "Actions"], rows) : "",
      r.providers?.length ? h("ul", { class: "list" }, r.providers.map(p =>
        h("li", {}, `${p.label} DNS forwarder`, statusEl(p.state === "active" ? "ok" : p.state === "failed" ? "bad" : "warn", p.state || "Unknown")))) : null);
    if (!includeSettings || !rows.length) return;
    const overrides = r.containers.filter(x => x.configuration).map(x => {
      const service = x.configuration;
      return h("li", {}, h("label", {}, x.label, x.applied !== service.enabled ? h("span", { class: "muted small" }, " · Pending apply") : null),
        select([["default", "Follow site.nix"], ["on", "On"], ["off", "Off"]],
          service.override == null ? "default" : service.override ? "on" : "off", x.label,
          next => api("service-set", x.service, next).then(reloadServices)));
    });
    settings.replaceChildren(
      h("div", { class: "card-section" }, h("h3", {}, "Optional containers"), h("ul", { class: "list" }, overrides)),
      h("a", { href: "#filtering" }, "Manage DNS Profiles in DNS & filtering"));
  };
  async function load(includeSettings = false) {
    if (loading && !includeSettings) return;
    loading = true;
    const current = ++request;
    refresh.disabled = true;
    try {
      const data = await api("podman");
      if (current === request) render(data, includeSettings);
    } catch (e) {
      if (current === request) notice.textContent = e.message;
    } finally {
      if (current === request) {
        loading = false;
        refresh.disabled = false;
      }
    }
  }
  load(true);
  every(15000, () => {
    if (!loading && !host.contains(document.activeElement) && !document.querySelector(".modal")) load(true);
  });
}

const loadError = host => e => host.replaceChildren(h("div", { class: "alert alert-bad" }, e.message));

// The router's time zone (helios-ctl timezone-set): every schedule (the reboot window,
// Log AI's checks and its daily summary) runs on the router's clock, UTC until set
const browserTz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch (e) { return null; } };
function timeZoneCard(tz, reload) {
  const err = hwErr(), mine = browserTz();
  const set = z => { err.hidden = true; api("timezone-set", z).then(() => hwSaved(z === "default" ? "Time zone back to the default" : `Time zone set to ${z}`, reload)).catch(e => hwShowErr(err, e)); };
  const box = h("input", { type: "text", class: "mono", placeholder: "e.g. America/Chicago", "aria-label": "Time zone", spellcheck: "false", autocapitalize: "off", value: tz.saved || "" });
  return card("Time zone", h("span", { class: "muted small" }, `${tz.applied} · ${tz.now}`),
    h("p", { class: "muted small", style: "margin-top:0" }, "The router's clock. Every schedule runs on it: the reboot window, Log AI's checks and its daily summary, and its 08:00\u201322:00 \u201cdaytime\u201d for sending you anything."),
    tz.site ? h("p", { class: "small" }, "Set in site.nix: ", h("span", { class: "mono" }, tz.site), ". Change it there.")
      : h("div", {},
        tz.applied === "UTC" && mine && mine !== "UTC" ? h("div", { class: "alert alert-warn small" }, `The router is on UTC, so its times are off from yours (${mine}).`) : null,
        h("div", { class: "card-actions" },
          mine && mine !== tz.applied ? h("button", { class: "btn btn-primary btn-sm", onclick: () => set(mine) }, `Use this device's time zone (${mine})`) : null,
          tz.saved ? h("button", { class: "btn btn-link btn-sm", onclick: () => set("default") }, "Back to UTC") : null),
        h("details", {}, h("summary", { class: "small" }, "Another time zone"),
          h("div", { class: "inline-fields" }, box, h("button", { class: "btn btn-secondary btn-sm", onclick: () => set(box.value.trim()) }, "Set")))),
    err);
}

function viewUpdates(root) {
  const upd = h("div"), rel = h("div", { id: "release" }), mt = h("div");
  root.append(h("div", { class: "grid" }, upd, rel, mt));
  // While a check runs, follow it (elapsed time + log) until it finishes
  const acks = { risks: false, onSite: false };
  let relShown = "", relTimer = null;
  // Redrawn only when something changed, so a refresh doesn't take the focus from a tick box
  const drawRelease = r => api("apply-status").then(({ apply, log }) => {
    if (!r.release || !document.body.contains(rel)) return rel.replaceChildren();
    const st = apply || {}, mine = st.kind === "release";
    const key = JSON.stringify([r.release, st.state, st.message, mine && st.state === "running" ? log : null, pendingState.dirty]);
    if (key !== relShown) {
      relShown = key;
      const open = rel.querySelector("details[open]") !== null, shut = rel.querySelector("details:not([open])") !== null;
      rel.replaceChildren(releaseCard(r.release, st, log, acks, loadUpd));
      const details = rel.querySelector("details"), pre = rel.querySelector("pre.log");
      if (details && (open || shut)) details.open = open;
      if (pre) pre.scrollTop = pre.scrollHeight;
    }
    clearTimeout(relTimer);
    if (mine && ["running", "restarting", "returning"].includes(st.state)) relTimer = setTimeout(() => { if (document.body.contains(rel)) loadUpd(); }, 2000);
  }).catch(() => {
    // The router is restarting: keep the card and try again
    clearTimeout(relTimer);
    relTimer = setTimeout(() => { if (document.body.contains(rel)) loadUpd(); }, 5000);
  });
  const loadUpd = () => api("update-status").then(r => {
    drawRelease(r);
    const open = upd.querySelector("details[open]") !== null;
    upd.replaceChildren(updateCard(r, loadUpd));
    if (open) upd.querySelector("details")?.setAttribute("open", "");
    if ((r.checkRun || {}).state === "running") setTimeout(() => { if (document.body.contains(upd)) loadUpd(); }, 1500);
  }).catch(loadError(upd));
  loadUpd();
  const loadMt = () => api("reboot-status").then(r => mt.replaceChildren(maintenanceCard(r, loadMt))).catch(loadError(mt));
  loadMt();
}

function viewAccount(root) {
  const acct = h("div", { class: "acct-stack" });
  root.append(h("div", { class: "grid" }, acct));
  const loadAcct = () => Promise.all([api("account"), api("gate").catch(() => null)])
    .then(([r, g]) => acct.replaceChildren(accountCard(r, loadAcct, g), g ? passkeyCard(g, loadAcct, r.user) : ""))
    .catch(loadError(acct));
  loadAcct();
}

function viewServices(root) {
  const svc = h("div"), containers = h("div");
  root.append(h("div", { class: "grid" }, svc, containers));
  const loadSvc = () => loadServices().then(r => svc.replaceChildren(servicesCard(r, loadSvc))).catch(loadError(svc));
  loadSvc();
  mountPodman(containers, loadSvc);
}

function viewLogAi(root) {
  const lw = h("div"), dg = h("div");
  root.append(h("div", { class: "grid" }, dg, lw));
  const loadDg = () => api("logwatch-digests").then(d => {
    dg.replaceChildren(digestCard(d, loadDg));
    if (d.running) setTimeout(() => { if (document.body.contains(dg)) loadDg(); }, 5000);
  }).catch(() => dg.replaceChildren());
  const loadLw = () => api("logwatch").then(r => {
    lw.replaceChildren(logwatchCard(r, loadLw));
    // Follow a running download; skip a refresh while someone is typing in the card
    if (r.download && r.download.state === "running") setTimeout(function tick() {
      if (!document.body.contains(lw)) return;
      if (lw.contains(document.activeElement) && document.activeElement.tagName === "INPUT" || document.querySelector(".modal")) return setTimeout(tick, 2000);
      loadLw();
    }, 2000);
  }).catch(loadError(lw));
  const load = () => loadServices().then(() => SERVICES.logwatch && SERVICES.logwatch.enabled ? (loadDg(), loadLw())
    : lw.replaceChildren(serviceOffCard("logwatch", "AI log triage", "A local language model reads warnings in the logs and notifies you when something needs attention.", load)))
    .catch(loadError(lw));
  load();
}

function viewAdvanced(root) {
  const sys = h("div"), tzb = h("div");
  const loadTz = () => api("status").then(st => tzb.replaceChildren(timeZoneCard(st.timeZone || { applied: "UTC", now: "" }, loadTz))).catch(loadError(tzb));
  loadTz();
  root.append(h("div", { class: "alert alert-info small" }, "System details and the tools underneath HeliOS. Hide this page again with the Basic/Advanced switch."), h("div", { class: "grid" }, sys, tzb));
  const link = (href, label, ext) => h("a", { href, target: ext ? "_blank" : null, rel: ext ? "noopener noreferrer" : null,
    onclick: ev => { if (!ext && window.cockpit && cockpit.jump) { ev.preventDefault(); cockpit.jump(href.replace(/^\.\./, "")); } } }, label);
  api("status").then(st => {
    const admin = NETWORKS.find(n => n.access && n.access.admin);
    sys.replaceChildren(card("System", null,
      h("dl", { class: "kv" }, h("dt", {}, "Hostname"), h("dd", { class: "mono" }, st.hostname || "—"), h("dt", {}, "Domain"), h("dd", { class: "mono" }, st.domain || "—"), h("dt", {}, "Uptime"), h("dd", {}, fmtDur(st.uptime))),
      h("h3", { style: "margin:14px 0 6px" }, "More tools"),
      h("ul", { class: "list" },
        h("li", {}, link("../system", "System overview"), h("span", { class: "muted small" }, "Cockpit: hardware, time, shutdown")),
        h("li", {}, link("../system/logs", "Logs"), h("span", { class: "muted small" }, "Cockpit: the journal")),
        h("li", {}, link("../system/services", "Services"), h("span", { class: "muted small" }, "Cockpit: start, stop, restart")),
        h("li", {}, link("../updates", "Software updates"), h("span", { class: "muted small" }, "Cockpit")),
        admin ? h("li", {}, link(`http://${admin.prefix}.1:3000`, "AdGuard Home", true), h("span", { class: "muted small" }, "DNS filter settings, query log (admin networks only)")) : null)));
  }).catch(loadError(sys));
}

/* ---------------------------------------------------------- More (phones) */
// What the phone's bottom bar has no room for: Remote access, Insights and System
function viewMore(root) {
  const adv = advancedOn();
  const group = (title, items) => card(title, null, h("ul", { class: "more-list" }, items.filter(Boolean).map(([href, label, note]) =>
    h("li", {}, h("a", { href, onclick: href.startsWith("..") && window.cockpit && cockpit.jump
      ? ev => { ev.preventDefault(); cockpit.jump(href.replace(/^\.\./, "")); } : null }, label),
      note ? h("span", { class: "muted small" }, note) : null))));
  root.append(h("div", { class: "grid g-2" },
    remoteAccessAvailable() ? group("Remote access", [["#remote", "Heliosphere"], adv ? ["#admin-tailscale", "Admin Tailscale"] : null]) : null,
    group("Insights", [["#traffic", "Traffic"], ["#history", "Activity & history"]]),
    group("System", [["#notifications", "Notifications"], ["#mutes", "Mutes"], ["#logai", "Log AI"], ["#updates", "Updates"], ["#account", "Account & sign-in"],
      ["#services", "Services", adv ? null : "Advanced"],
      ["#hardware", "Hardware & drivers", adv ? null : "Advanced"],
      ["#advanced", "Advanced settings", adv ? null : "Advanced"], ["../system/logs", "Logs", "Cockpit"], ["../system/terminal", "Terminal", "Cockpit"]])));
}

/* ---------------------------------------------------------- Advanced mode */
const ADV_KEY = "photosphere-advanced";
// Top tabs: Overview, Devices, Networks, Firewall, Remote access, Insights (traffic), System (notifications)
const CHILD_PAGES = {
  hardware: { parent: "devices", label: "Hardware", advanced: true },
  filtering: { parent: "networks", label: "DNS & filtering", advanced: true },
  printing: { parent: "devices", label: "Printing", shown: () => printingRelevant() },
  qos: { parent: "networks", label: "Internet & QoS" },
  "admin-tailscale": { parent: "remote", label: "Admin Tailscale", advanced: true },
  history: { parent: "traffic", label: "Activity & history" },
  mutes: { parent: "notifications", label: "Mutes" },
  logai: { parent: "notifications", label: "Log AI" },
  updates: { parent: "notifications", label: "Updates" },
  account: { parent: "notifications", label: "Account & sign-in" },
  services: { parent: "notifications", label: "Services", advanced: true },
  advanced: { parent: "notifications", label: "Advanced", advanced: true },
};
// A tab's own page, where its label differs from the tab's
const LANDING_LABELS = { devices: "Clients", remote: "Heliosphere", traffic: "Traffic", notifications: "Notifications" };
// Phones: tabs past the first four live under More
const MORE_TABS = ["remote", "traffic", "notifications", "more"];
const advancedOn = () => { try { return localStorage.getItem(ADV_KEY) === "1"; } catch (e) { return false; } };
function setAdvanced(on) { try { on ? localStorage.setItem(ADV_KEY, "1") : localStorage.removeItem(ADV_KEY); } catch (e) { /* storage blocked */ } applyAdvanced(); }
// Switchable services (System → Services)
let SERVICES = {};
let adminTailscaleEnabled = false;
const loadServices = () => api("services").then(r => { SERVICES = Object.fromEntries(r.services.map(x => [x.id, x])); applyAdvanced(); checkPrinters(); return r; });
const serviceOff = id => SERVICES[id] && !SERVICES[id].enabled;
// Printing has a page under Devices while the print server is on, or a printer (queue)
// is still set up. null: not asked yet (only needed while the service is off)
let printersExist = null;
const printingRelevant = () => Boolean(SERVICES.printing && (SERVICES.printing.enabled || printersExist));
const printingHintWanted = () => Boolean(serviceOff("printing") && printersExist === false);
function checkPrinters() {
  if (!serviceOff("printing")) return;
  api("printing").then(r => { printersExist = r.printers.length > 0; syncCategorySections(); }).catch(() => {});
}
const remoteAccessAvailable = () => adminTailscaleEnabled || Boolean(SERVICES.remote && !serviceOff("remote"));
function syncTabMenu() {
  const category = categoryOf(currentTab());
  const active = MORE_TABS.includes(category) ? "more" : category;
  for (const a of document.querySelectorAll("#bottom-tabs a")) {
    a.classList.toggle("active", a.dataset.tab === active);
    if (a.dataset.tab === active) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  }
  // Phones show the page's name in the header instead of the router's
  $("#head-page").textContent = category === "more" ? "More" : tabLabel($(`#tabs a[data-tab="${category}"]`));
  const badge = $("#tab-new"), bottom = $("#bottom-new");
  bottom.hidden = badge.hidden; bottom.textContent = badge.textContent;
  $('#tabs a[data-tab="remote"]').hidden = !remoteAccessAvailable();
}
const tabLabel = link => link.firstChild.textContent.trim();
const categoryOf = page => CHILD_PAGES[page]?.parent || page;
function syncCategorySections() {
  const page = currentTab(), category = categoryOf(page);
  const nav = $("#category-sections");
  const mode = $("#category-mode");
  const advanced = advancedOn();
  const label = category === "more" ? "More" : tabLabel($(`#tabs a[data-tab="${category}"]`));
  const children = Object.entries(CHILD_PAGES).filter(([, child]) => child.parent === category);
  // (a deep link to a page that isn't listed right now still shows its own entry)
  const visible = children.filter(([id, child]) => (!child.advanced || advanced) && (!child.shown || child.shown() || id === page));
  const hint = $("#printing-hint");
  if (hint) hint.hidden = !printingHintWanted();
  const isFirewall = category === "firewall";
  const items = isFirewall ? firewallSectionLinks(advanced) : [[category, LANDING_LABELS[category] || label], ...visible.map(([id, child]) => [id, child.label])];
  const active = isFirewall ? currentFirewallSection() : page;
  const prefix = isFirewall ? "#firewall/" : "#";
  nav.hidden = !isFirewall && visible.length === 0 && page === category;
  nav.setAttribute("aria-label", `${label} sections`);
  nav.replaceChildren(...(nav.hidden ? [] : items.map(([id, text]) =>
    h("a", { href: prefix + id, "aria-current": id === active ? "page" : null }, text))));
  mode.hidden = !isFirewall && !children.some(([, child]) => child.advanced);
  for (const b of mode.querySelectorAll("button")) b.setAttribute("aria-pressed", String((b.dataset.mode === "advanced") === advanced));
  $("#category-toolbar").hidden = nav.hidden && mode.hidden;
  // Phones: the section row scrolls sideways, so bring the current page's link into it
  const current = nav.querySelector("[aria-current]");
  if (current) {
    const row = nav.getBoundingClientRect(), link = current.getBoundingClientRect();
    nav.scrollLeft += link.left - row.left - (row.width - link.width) / 2;
  }
}
function applyAdvanced() {
  const on = advancedOn();
  syncTabMenu();
  syncCategorySections();
  document.documentElement.classList.toggle("advanced", on);
}
function changeAdvancedMode(on) {
  const page = currentTab();
  setAdvanced(on);
  if (!on && CHILD_PAGES[page]?.advanced) location.hash = "#" + categoryOf(page);
  else rerender();
}
for (const button of document.querySelectorAll("#category-mode button")) {
  button.addEventListener("click", () => { const on = button.dataset.mode === "advanced"; if (on !== advancedOn()) changeAdvancedMode(on); });
}
const VIEWS = new Map(Object.entries({ overview: viewOverview, devices: viewDevices, networks: viewNetworks, firewall: viewFirewall, printing: viewPrinting, hardware: viewHardware, remote: viewRemote, "admin-tailscale": viewAdminTailscale, traffic: viewTraffic, qos: viewQos, notifications: viewSolarWind, history: viewHistory, mutes: viewMutes, logai: viewLogAi, updates: viewUpdates, account: viewAccount, services: viewServices, advanced: viewAdvanced, filtering: viewFiltering, more: viewMore }));
function currentTab() { const t = (location.hash || "#overview").slice(1).split("/")[0]; return VIEWS.has(t) ? t : "overview"; }
function rerender() {
  const oldFirewallLinks = { "#firewall/filtering": "#filtering", "#upnp": "#firewall/forwarding",
    "#firewall/services": "#firewall/rules" };
  if (oldFirewallLinks[location.hash]) history.replaceState(null, "", oldFirewallLinks[location.hash]);
  cleanupView();
  const tab = currentTab();
  for (const a of document.querySelectorAll("#tabs a")) {
    const active = a.dataset.tab === categoryOf(tab);
    a.classList.toggle("active", active);
    if (active) a.setAttribute("aria-current", a.dataset.tab === tab ? "page" : "location");
    else a.removeAttribute("aria-current");
  }
  syncTabMenu();
  syncCategorySections();
  // Each render owns its container so a slow response from the previous tab
  // cannot replace the current view.
  const root = h("div", {});
  $("#view").replaceChildren(root);
  if (CHILD_PAGES[tab]?.advanced && !advancedOn()) {
    root.append(card("Advanced setting", null, h("p", {}, "This page is part of the advanced settings, which are hidden by default."),
      h("button", { class: "btn btn-primary", onclick: () => changeAdvancedMode(true) }, "Show advanced settings")));
    return;
  }
  VIEWS.get(tab)(root);
}
syncTabMenu();
applyAdvanced();
loadServices().catch(() => {});
// Sessions end after helios.admin.session.maxMinutes (admin-session.nix): warn for the last 5
const checkSession = () => spawn(["helios-session-left"], { err: "ignore" }).then(out => {
  const s = JSON.parse(out), warn = $("#session-warn");
  warn.hidden = !(typeof s.remaining === "number" && s.remaining <= 300);
  if (!warn.hidden) warn.textContent = `You'll be signed out in ${Math.max(1, Math.ceil(s.remaining / 60))} min (sign-ins last ${s.maxMinutes} min). Staged changes are kept; sign in again to carry on.`;
}).catch(() => {});
checkSession();
setInterval(checkSession, 30000);
window.addEventListener("hashchange", rerender);
let resizeT = null;
window.addEventListener("resize", () => { clearTimeout(resizeT); resizeT = setTimeout(() => document.dispatchEvent(new CustomEvent("helios-samples")), 150); });

/* After a HeliOS update, Cockpit can keep serving this package under the old
 * checksum URL, which browsers cache for a long time: the page would run the
 * old Photosphere against the new helios-ctl until a hard refresh. Compare the
 * cached copies of Photosphere's own files with what the router serves now;
 * if any differ, replace the cached copies and reload, at most once a minute. */
const STALE_KEY = "photosphere-stale-reload";
function refreshStaleAssets() {
  const files = [location.pathname, "photosphere.js", "photosphere.css", "firewall.js"];
  const body = (url, cache) => fetch(url, { cache, credentials: "same-origin" })
    .then(r => r.ok ? r.text() : Promise.reject(new Error(`${url}: HTTP ${r.status}`)));
  return Promise.all(files.map(url => Promise.all([body(url, "force-cache"), body(url, "no-store")])
    .then(([cached, current]) => cached !== current))).then(changed => {
    if (!changed.includes(true)) return;
    try {
      const last = Number(sessionStorage.getItem(STALE_KEY)) || 0;
      if (Date.now() - last < 60000) return;
      sessionStorage.setItem(STALE_KEY, String(Date.now()));
    } catch (e) { return; }   // storage blocked: no loop guard, so never reload
    console.info("Photosphere: HeliOS was updated since this browser cached the page; reloading");
    return Promise.all(files.map(url => fetch(url, { cache: "reload", credentials: "same-origin" })))
      .then(() => location.reload());
  }).catch(e => console.warn(`Photosphere: could not check for an updated page (${e && e.message})`));
}
setTimeout(refreshStaleAssets, 2000);

const initialStatus = api("status").then(st => {
  adminTailscaleEnabled = Boolean(st.tailscale && st.tailscale.enabled !== false);
  firewallPolicy = st.firewall?.policy === true;
  firewallDemo = st.firewall?.demo === true;
  RESERVED = ["heliosphere", ...(st.reservedNames || [])];
  if (st.domain) DOMAIN = st.domain;
  $("#head-title").textContent = `HeliOS on ${st.hostname}`; $("#head-sub").textContent = `Up ${fmtDur(st.uptime)}`; document.title = `HeliOS on ${st.hostname}`;
  const tb = $("#tab-new"); tb.hidden = !st.devices.new; tb.textContent = st.devices.new; syncTabMenu();
}).catch(() => {});
refreshPending();
Promise.all([initialStatus, loadNetworks().catch(e => toast(e.message, true))]).then(rerender);
