// The list of all bottles: the way for keyboards and screen readers to reach every bottle. `Yours`
// first, then those at sea, then those ashore, in the order that was chosen.

import { bottleIcon, el } from "./dom.js";
import { distanceKm, rowLine } from "./words.js";

export const ORDERS = [
  { value: "far", label: "Farthest traveled" },
  { value: "long", label: "Longest at sea" },
  { value: "near", label: "Nearest to the middle of the chart" },
];

/** Bottles in an order: `far` (km), `long` (days at sea), or `near` (to a place [lat, lon]). Ties go by number. */
export function sorted(list, order, { now, middle }) {
  const key = {
    far: (b) => -b.km,
    long: (b) => -((b.ended ?? now) - b.dropped),
    near: (b) => distanceKm(middle, [b.lat, b.lon]),
  }[order];
  return [...list].sort((a, b) => key(a) - key(b) || a.id - b.id);
}

/** The groups of the list: [{ name, label, bottles }], with only those that have bottles. */
export function groupsOf(list, yours, order, ctx) {
  const mine = new Map(yours.map((id, i) => [id, i]));
  const own = list.filter((b) => mine.has(b.id)).sort((a, b) => mine.get(a.id) - mine.get(b.id));
  const rest = list.filter((b) => !mine.has(b.id));
  const make = (name, title, bottles) => ({ name, label: `${title}, ${bottles.length.toLocaleString("en-US")}`, bottles });
  return [
    own.length ? { name: "yours", label: "Yours", bottles: own } : null,
    make("sea", "At sea", sorted(rest.filter((b) => b.state === "sea"), order, ctx)),
    make("ashore", "Ashore", sorted(rest.filter((b) => b.state === "ashore"), order, ctx)),
    make("stuck", "Stuck", sorted(rest.filter((b) => b.state === "stuck"), order, ctx)),
  ].filter((g) => g && g.bottles.length);
}

/**
 * The content of the list panel. `ctx`: `units`, `now()` in seconds, `middle()` as [lat, lon],
 * `yours` (ids), `order`, `onOrder(value)`, `mark(bottle | null)` for the ring on the chart.
 */
export function listContent(list, ctx) {
  const now = ctx.now();
  const groups = groupsOf(list, ctx.yours, ctx.order, { now, middle: ctx.middle() });
  const select = el(
    "select",
    { id: "list-order", onchange: (e) => ctx.onOrder(e.target.value) },
    ORDERS.map((o) => el("option", { value: o.value, selected: o.value === ctx.order }, o.label)),
  );
  const parts = [el("div", { class: "order" }, el("label", { for: "list-order" }, "Order"), select)];
  for (const g of groups) {
    parts.push(
      el(
        "section",
        { class: "group" },
        el("h3", {}, g.label),
        el(
          "ul",
          { class: "rows" },
          g.bottles.map((b) => {
            const link = el(
              "a",
              { class: "row", href: `#b/${b.id}` },
              bottleIcon(b.glass, { ashore: b.state !== "sea", scale: 0.8 }),
              el("span", { class: "words" }, el("strong", {}, b.name), el("span", {}, rowLine(b, ctx.units, now))),
            );
            for (const type of ["pointerenter", "focus"]) link.addEventListener(type, () => ctx.mark(b));
            for (const type of ["pointerleave", "blur"]) link.addEventListener(type, () => ctx.mark(null));
            return el("li", {}, link);
          }),
        ),
      ),
    );
  }
  if (!groups.length) parts.push(el("p", {}, "There are no bottles to list yet."));
  return el("div", { class: "list" }, parts);
}
