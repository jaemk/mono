// Small helpers for building the page's panels. Text always goes in as text, never as markup.

import { GLASS, INK } from "./bottles.js";

/** Keeps a number and its unit on one line. */
export const glue = (text) => text.replace(/(\d) (miles?|km\/h|km|mph|feet|foot|m|days?|hours?)\b/g, "$1\u00a0$2");

/** `el("button", { type: "button", class: "x" }, "Text", child)`. Properties that start with `on` are listeners. */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (value === true) node.setAttribute(key, "");
    else node.setAttribute(key, value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(glue(String(child))));
  }
  return node;
}

const BODY = "M-1.7 -8.6H1.7V-4.4C1.7 -2.6 4.5 -2.6 4.5 0.6V7Q4.5 10 1.5 10H-1.5Q-4.5 10 -4.5 7V0.6C-4.5 -2.6 -1.7 -2.6 -1.7 -4.4Z";

/**
 * A bottle drawn in its glass: 14 x 30 and upright, or lying down (30 x 14, paler) when it is ashore.
 * `scale` makes it smaller or larger.
 */
export function bottleIcon(glass, { ashore = false, scale = 1 } = {}) {
  const color = GLASS[glass] ?? GLASS.clear;
  const [w, h] = ashore ? [30, 14] : [14, 30];
  const turn = ashore ? "rotate(90) " : "";
  const wrap = document.createElement("span");
  wrap.className = "bottle";
  wrap.innerHTML =
    `<svg viewBox="0 0 ${w} ${h}" width="${w * scale}" height="${h * scale}" aria-hidden="true" focusable="false"${ashore ? ' opacity="0.6"' : ""}>` +
    `<g transform="translate(${w / 2} ${h / 2 + 0.3}) ${turn}scale(1.45)" stroke="${INK}" stroke-width="0.8" stroke-linejoin="round">` +
    `<path d="${BODY}" fill="${color}"/><rect x="-2" y="-10.4" width="4" height="2.2" fill="#6F6547"/>` +
    (ashore ? "" : '<path d="M-2.9 1.4V6.6" stroke="rgba(255,255,255,0.55)" stroke-width="1.1" stroke-linecap="round"/>') +
    "</g></svg>";
  return wrap;
}

/** An x drawn as SVG, for a close button. */
export function crossIcon() {
  const wrap = document.createElement("span");
  wrap.innerHTML = '<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" focusable="false"><path d="M5 5l10 10M15 5L5 15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square"/></svg>';
  return wrap.firstChild;
}
