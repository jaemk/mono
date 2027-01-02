// A group's name and how its rounds go, as its owner fills it in (PLUME-10, PLUME-18).

import { choice, field, form } from "./dom.js";
import { hour, t, weekday } from "./words.js";

export const CADENCES = ["weekly", "biweekly", "monthly", "manual"];
export const DELAYS = [0, 12, 24, 48];

/** Where most groups are (PLUME-2), before all others. */
const FIRST = [
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Phoenix",
  "America/Los_Angeles",
  "America/Anchorage",
  "Pacific/Honolulu",
];

/** The time zones to choose from, the one a group has and the browser's among them. */
export function zones(...those) {
  const all = Intl.supportedValuesOf?.("timeZone") ?? [];
  return [...new Set([...FIRST, ...those.filter(Boolean), ...all])];
}

/** A group that isn't made yet. */
export const fresh = () => ({
  name: "",
  description: "",
  language: "fr",
  tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  cadence: "biweekly",
  weekday: 7,
  hour: 18,
  delay_hours: 24,
});

/** A form with the settings of `group` that gives them to `send`. */
export function settingsForm(group, button, send) {
  const name = field(t("group.name"), { value: group.name, maxlength: 80 });
  const description = field(t("group.description"), {
    tag: "textarea",
    value: group.description,
    rows: 3,
    hint: t("group.description_hint"),
  });
  const cadence = choice(
    t("group.cadence"),
    CADENCES.map((c) => [c, t(`cadence.${c}`)]),
    { value: group.cadence },
  );
  const day = choice(
    t("group.weekday"),
    [1, 2, 3, 4, 5, 6, 7].map((n) => [n, weekday(n)]),
    { value: group.weekday },
  );
  const time = choice(
    t("group.hour"),
    Array.from({ length: 24 }, (_, n) => [n, hour(n)]),
    { value: group.hour },
  );
  const tz = choice(
    t("group.tz"),
    zones(group.tz).map((z) => [z, z.replaceAll("_", " ")]),
    { value: group.tz },
  );
  const delay = choice(
    t("group.delay"),
    DELAYS.map((n) => [n, t(`delay.${n}`)]),
    { value: group.delay_hours, hint: t("group.delay_hint") },
  );
  // a round that the owner starts has no time of its own
  const scheduled = () => {
    for (const part of [day, time, tz]) part.hidden = cadence.control.value === "manual";
  };
  cadence.control.addEventListener("change", scheduled);
  scheduled();
  return form([name, description, cadence, day, time, tz, delay], button, () =>
    send({
      name: name.control.value,
      description: description.control.value,
      language: group.language,
      tz: tz.control.value,
      cadence: cadence.control.value,
      weekday: Number(day.control.value),
      hour: Number(time.control.value),
      delay_hours: Number(delay.control.value),
    }),
  );
}
