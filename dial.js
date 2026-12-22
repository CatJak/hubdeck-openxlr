// Drawing the round dial screen (240 x 240): a name, a level and whether it is muted. Pure functions: data in, an SVG
// data URI out.

"use strict";

const SIZE = 240;
const C = SIZE / 2;
const R = 106;
const BG = "#14121a";
const FG = "#f2f0f7";
const DIM = "#a8a4b5";
const ACCENT = "#c4b5fd";
const TRACK = "#3a3646";
const RED = "#f87171";

const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);

function cut(s, n) {
  s = String(s ?? "").replace(/\s+/g, " ").trim();
  return s.length > n ? s.slice(0, Math.max(1, n - 1)).trimEnd() + "…" : s;
}

function text(y, px, color, s, weight = 400) {
  return `<text x="${C}" y="${y}" font-size="${px}" font-weight="${weight}" fill="${color}" text-anchor="middle">${esc(s)}</text>`;
}

function svg(body) {
  const doc = `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}"><rect width="${SIZE}" height="${SIZE}" fill="${BG}"/>${body}</svg>`;
  return "data:image/svg+xml;base64," + Buffer.from(doc).toString("base64");
}

/** A point of the gauge: 0 at the lower left, 1 at the lower right, over three quarters of a circle. */
function point(at) {
  const a = ((135 + at * 270) * Math.PI) / 180;
  return `${(C + R * Math.cos(a)).toFixed(1)} ${(C + R * Math.sin(a)).toFixed(1)}`;
}

function arc(to, color) {
  return `<path d="M ${point(0)} A ${R} ${R} 0 ${to * 270 > 180 ? 1 : 0} 1 ${point(to)}" fill="none" stroke="${color}" stroke-width="10" stroke-linecap="round"/>`;
}

/** A level: its name, a gauge filled to `value` (0 to 1) and the level as text; all red while muted. */
function level({ name, value, text: shown, muted }) {
  const at = Math.min(1, Math.max(0, value));
  const label = cut(name, 16);
  return svg(
    arc(1, TRACK) +
      (at > 0.005 ? arc(at, muted ? RED : ACCENT) : "") +
      text(80, label.length <= 9 ? 26 : label.length <= 12 ? 21 : 17, DIM, label, 600) +
      (muted ? text(136, 38, RED, "MUTED", 700) + text(172, 22, DIM, shown) : text(142, 52, FG, shown, 600)),
  );
}

/** A short message, one line of text per line. */
function notice(s) {
  const lines = String(s).split("\n").slice(0, 3);
  return svg(lines.map((l, i) => text(C + 8 + (i - (lines.length - 1) / 2) * 30, 22, FG, cut(l, 17), 600)).join(""));
}

module.exports = { level, notice };
