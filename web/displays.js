// The five screens for the room, all live over Supabase Realtime.
//   wall.html                 newsstand wall (default)
//   wall.html?mode=front      projector front page, rotates every 15 s
//   wall.html?mode=map        city map filling in with pins
//   wall.html?mode=thennow    then-and-now slider, sweeps by itself, rotates every 20 s
//   wall.html?mode=timeline   every cited source placed on its month of 1925
//   wall.html?mode=cycle      all five in turn, 30 s each
import { sb, h, renderCover, renderPage, renderThenNow, thenPhoto, nowPhoto, baseMap, pageUrl, placeOf } from "./app.js";
import QRCode from "https://esm.sh/qrcode@1";

const formUrl = new URL("index.html", location.href).href;
const MODES = ["wall", "front", "map", "thennow", "timeline"];

// ---------------------------------------------------------------- shared store

const store = { pages: [], listeners: new Set() };
store.on = (fn) => { store.listeners.add(fn); return () => store.listeners.delete(fn); };

function qrBox(label = "Pick your block") {
  const qr = h("canvas", { width: "96", height: "96", "aria-label": `QR code: ${label}` });
  QRCode.toCanvas(qr, formUrl, { width: 96, margin: 0 });
  return h("div", { class: "qrbox" }, h("span", {}, label), qr);
}

function topBar(sub) {
  return h("header", { class: "bar" },
    h("div", {}, h("h1", {}, "YOUR BLOCK, 1925"), h("p", {}, sub)),
    qrBox());
}

// ---------------------------------------------------------------- A. wall

function wall(root) {
  root.className = "wall";
  const grid = h("div", { class: "grid" }, store.pages.map(renderCover));
  root.replaceChildren(topBar("Every page here was written from real archive records about one New York block."), grid);
  const off = store.on((p) => { const c = renderCover(p); c.classList.add("new"); grid.prepend(c); });
  return () => off();
}

// ---------------------------------------------------------------- B. front page

function front(root) {
  root.className = "front";
  let i = 0;
  const draw = () => {
    const pages = store.pages;
    if (!pages.length) return root.replaceChildren(h("p", { class: "empty" }, "No pages yet. Pick a block at ", formUrl));
    const p = pages[i % pages.length];
    root.replaceChildren(renderPage(p),
      h("div", { class: "ticker" }, h("span", { class: "tick-head" }, "NEXT ON THE STAND"),
        pages.filter((x) => x.id !== p.id).slice(0, 8).map((x) => h("span", {}, `${placeOf(x)} · by ${x.byline || "anon"}`))));
  };
  draw();
  const t = setInterval(() => { i += 1; draw(); }, 15000);
  const off = store.on(() => { i = 0; draw(); });
  return () => { clearInterval(t); off(); };
}

// ---------------------------------------------------------------- C. city map

function map(root) {
  root.className = "mapmode";
  const mapEl = h("div", { class: "fullmap" });
  const count = h("p", {});
  const latest = h("div", { class: "latest" });
  root.replaceChildren(mapEl, h("div", { class: "overlay" }, topBar(""), latest));
  let dead = false, m = null, unsub = null;
  const markers = new Map();
  const setCount = () => (count.textContent = `${markers.size} block${markers.size === 1 ? "" : "s"} on the stand`);
  const showLatest = (p) => latest.replaceChildren(h("b", {}, "JUST IN"), renderCover(p));

  baseMap(mapEl, { zoom: 12, interactive: false }).then(({ L, map }) => {
    if (dead) return map.remove();
    m = map;
    root.querySelector(".bar p").replaceWith(count);
    const ink = { radius: 7, color: "#d0d0d0", weight: 1, fillColor: "#d0d0d0", fillOpacity: 0.6 };
    const red = { radius: 11, color: "#ffffff", weight: 3, fillColor: "#ffffff", fillOpacity: 0.5 };
    const add = (p, newest) => {
      if (p.lat == null || p.lon == null || markers.has(p.id)) return;
      const mk = L.circleMarker([p.lat, p.lon], newest ? red : ink).addTo(map);
      mk.bindTooltip(p.headline || placeOf(p));
      markers.set(p.id, mk);
    };
    [...store.pages].reverse().forEach((p, i, a) => add(p, i === a.length - 1));
    const pts = store.pages.filter((p) => p.lat != null).map((p) => [p.lat, p.lon]);
    if (pts.length > 1) map.fitBounds(pts, { padding: [80, 80], maxZoom: 14 });
    if (store.pages[0]) showLatest(store.pages[0]);
    setCount();
    unsub = store.on((p) => {
      markers.forEach((mk) => mk.setStyle(ink).setRadius(7));
      add(p, true);
      setCount();
      showLatest(p);
      if (p.lat != null) map.flyTo([p.lat, p.lon], 15, { duration: 2 });
    });
  });
  return () => { dead = true; unsub?.(); m?.remove(); };
}

// ---------------------------------------------------------------- D. then and now

function thennow(root) {
  root.className = "tnmode";
  let i = 0, slider = null;
  const both = () => store.pages.filter((p) => thenPhoto(p) && nowPhoto(p));
  const draw = (p) => {
    slider?.stop?.();
    const list = both();
    if (!p) p = list[i % Math.max(list.length, 1)];
    if (!p) {
      return root.replaceChildren(topBar(""), h("p", { class: "empty" },
        "No block has both an old photo and a recent one yet. Pages without them still show on the wall."));
    }
    slider = renderThenNow(p, { auto: true });
    root.replaceChildren(topBar(""), h("div", { class: "tn-stage" },
      slider, h("div", { class: "tn-caption" }, h("h2", {}, p.headline || ""), h("p", {}, placeOf(p)),
        h("a", { href: pageUrl(p.id) }, "Read the page"))));
  };
  draw();
  const t = setInterval(() => { i += 1; draw(); }, 20000);
  const off = store.on((p) => { if (thenPhoto(p) && nowPhoto(p)) { i = 0; draw(p); } });
  return () => { clearInterval(t); off(); slider?.stop?.(); };
}

// ---------------------------------------------------------------- E. timeline

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_RE = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\b/i;

/** 0..11 for a 1925 date with a month, -1 for "1925" alone, null otherwise. */
export function monthOf1925(d) {
  const s = String(d || "");
  if (!/1925/.test(s)) return null;
  const iso = s.match(/1925-(\d{2})/);
  if (iso) return Math.min(11, Math.max(0, +iso[1] - 1));
  const m = s.match(MONTH_RE);
  return m ? MONTHS.findIndex((x) => x.toLowerCase() === m[1].slice(0, 3).toLowerCase()) : -1;
}

/** Which paper a timeline card came from: " · Daily Worker", " · Variety", " · NYT, p. 3"; "" for the rest. */
export function paperOf(s) {
  const m = s.meta || {};
  if (s.source === "chronam") return m.paper ? ` · ${m.paper}` : " · LoC newspapers";
  if (s.source === "variety1925") return " · Variety";
  if (/^nyt/.test(s.source || "")) return ` · NYT${m.section ? `, ${m.section}` : ""}${m.page ? `, p. ${m.page}` : ""}`;
  return "";
}

function timeline(root) {
  root.className = "tlmode";
  let fresh = null;
  const draw = () => {
    const cols = MONTHS.map(() => []);
    const undated = [];
    for (const p of store.pages.slice(0, 40)) {
      const cited = (p.sources || []).map((s) => ({ ...s, cited: true }));
      const seen = new Set(cited.map((s) => s.url));
      // period text the connectors found, even if the editor did not cite it
      const extra = (p.evidence || []).filter((r) => !seen.has(r.url) && /^(newyorker1925|variety1925|nyt1925|nytlive|chronam)$/.test(r.source));
      for (const s of [...cited, ...extra]) {
        const mo = monthOf1925(s.date);
        if (mo == null) continue;
        const card = h("a", { class: `tl-card${s.cited ? "" : " uncited"}${p.id === fresh ? " new" : ""}`, href: s.url || pageUrl(p.id), target: "_blank", rel: "noopener" },
          h("b", {}, s.title || s.source), h("small", {}, `${placeOf(p)}${s.date ? ` · ${String(s.date).slice(0, 10)}` : ""}${paperOf(s)}`));
        (mo === -1 ? undated : cols[mo]).push(card);
      }
    }
    root.replaceChildren(topBar("Every source the pages cite, placed on its month of 1925."),
      h("div", { class: "tl-grid" }, MONTHS.map((m, i) =>
        h("section", { class: "tl-col" }, h("h3", {}, m.toUpperCase()),
          i === 1 ? h("div", { class: "tl-mark" }, "Feb 21: The New Yorker's first issue") : null,
          cols[i].slice(0, 7), cols[i].length > 7 ? h("small", {}, `and ${cols[i].length - 7} more`) : null))),
      undated.length ? h("div", { class: "tl-undated" }, h("b", {}, "1925, month not given: "), undated.slice(0, 12)) : null);
  };
  draw();
  const off = store.on((p) => { fresh = p.id; draw(); });
  return () => off();
}

// ---------------------------------------------------------------- start

const SCREENS = { wall, front, map, thennow, timeline };

export async function start(root, mode) {
  const { data } = await sb.from("pages").select("*").order("created_at", { ascending: false }).limit(60);
  store.pages = data || [];
  sb.channel("wall").on("postgres_changes", { event: "INSERT", schema: "public", table: "pages" }, ({ new: p }) => {
    store.pages.unshift(p);
    store.listeners.forEach((fn) => fn(p));
  }).subscribe();

  const screen = h("div", { id: "screen" });
  const nav = h("nav", { class: "modes", "aria-label": "Screens" },
    [...MODES, "cycle"].map((m) => h("a", { href: `?mode=${m}`, class: m === mode ? "on" : "" }, m)));
  root.replaceChildren(screen, nav);

  if (mode === "cycle") {
    let k = 0, stop = SCREENS[MODES[0]](screen);
    setInterval(() => { stop(); k = (k + 1) % MODES.length; stop = SCREENS[MODES[k]](screen); }, 30000);
  } else {
    (SCREENS[mode] || wall)(screen);
  }
}
