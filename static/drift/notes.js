// The notes (`About this`): the static text of index.html, with its two switches, the date of the
// moving lines, and its distances (`data-km`) in the units shown filled in.

import { glue } from "./dom.js";
import { isoDate } from "./words.js";

/** The content of the notes panel. `water` has `enabled` and `setEnabled`; `units` is from units.js. */
export function notesContent({ units, water, flowDate, onLines = () => {} }) {
  const node = document.getElementById("about").content.firstElementChild.cloneNode(true);
  const date = isoDate(flowDate);
  node.querySelector("[data-flow-date]").textContent = date ? `The lines now on the chart are those of ${date}.` : "There are no moving lines to show at the moment.";

  const lines = node.querySelector("[data-lines]");
  lines.checked = water.enabled;
  lines.addEventListener("change", () => {
    water.setEnabled(lines.checked);
    onLines(lines.checked);
  });

  const distances = () => {
    for (const span of node.querySelectorAll("[data-km]")) span.textContent = glue(units.distance(Number(span.dataset.km), 1));
  };
  distances();
  for (const radio of node.querySelectorAll('input[name="units"]')) {
    radio.checked = radio.value === units.system;
    radio.addEventListener("change", () => {
      if (!radio.checked) return;
      units.set(radio.value);
      distances();
    });
  }
  return node;
}
