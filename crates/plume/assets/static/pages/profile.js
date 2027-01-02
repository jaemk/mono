// One's own profile (PLUME-8).

import { get, post } from "../api.js";
import { check, choice, field, form, h } from "../dom.js";
import { countries, STATES } from "../places.js";
import { t } from "../words.js";

export const LANGUAGES = ["fr", "en"];
export const LEVELS = ["A1", "A2", "B1", "B2", "C1", "C2", "native"];
export const INTERESTS = [
  "animals", "art", "books", "cooking", "cycling", "film", "games", "gardening", "hiking", "history",
  "languages", "music", "nature", "news", "photography", "science", "sewing", "sport", "theatre", "travel",
];
const MOST_INTERESTS = 10;

export default async function profile({ query, go }) {
  const mine = await get("/profile");
  const first = query.has("first");
  const name = field(t("name"), { value: mine.name, maxlength: 40, autocomplete: "name" });
  const level = (language) => mine.languages.find((l) => l.language === language)?.level ?? "";
  const levels = LANGUAGES.map((l) =>
    choice(
      t(`profile.level_${l}`),
      [["", t("profile.no_level")], ...LEVELS.map((v) => [v, t(`level.${v}`)])],
      { value: level(l) },
    ),
  );
  const bio = field(t("profile.bio"), { tag: "textarea", value: mine.bio, rows: 5, maxlength: 1000 });
  const interests = chooseInterests(mine.interests);
  const where = choosePlace(mine);
  const said = h("span", { role: "status", class: "hint" });
  const save = async () => {
    said.textContent = "";
    await post("/profile", {
      name: name.control.value,
      bio: bio.control.value,
      interests: interests.chosen(),
      ...where.chosen(),
      languages: LANGUAGES.map((language, i) => ({ language, level: levels[i].control.value })).filter(
        (l) => l.level,
      ),
    });
    if (first) await go("/plume/groups");
    else said.textContent = t("saved");
  };
  return {
    title: t("profile"),
    parts: [
      h("h1", {}, t("profile.title")),
      h("p", {}, t("profile.text")),
      form([name, levels, where.parts, interests, bio], t("save"), save, { more: said }),
    ],
  };
}

function chooseInterests(mine) {
  const boxes = INTERESTS.map((i) => check(t(`interest.${i}`), { value: i, checked: mine.includes(i) }));
  const hint = h("p", { class: "hint" }, t("profile.interests_hint", { n: MOST_INTERESTS }));
  const shown = h("fieldset", { class: "interests" }, h("legend", {}, t("profile.interests")), hint, boxes);
  const chosen = () => boxes.filter((b) => b.control.checked).map((b) => b.control.value);
  const limit = () => {
    const full = chosen().length >= MOST_INTERESTS;
    for (const { control } of boxes) control.disabled = full && !control.checked;
  };
  shown.addEventListener("change", limit);
  limit();
  shown.chosen = chosen;
  return shown;
}

/** A country, and a state in the US or a region elsewhere. */
function choosePlace(mine) {
  const country = choice(t("profile.country"), [["", t("profile.no_country")], ...countries()], {
    value: mine.country ?? "",
  });
  const region = mine.country === "US" ? "" : mine.region;
  const state = choice(t("profile.state"), [["", t("profile.no_state")], ...STATES.map((s) => [s, s])], {
    value: mine.country === "US" ? mine.region : "",
  });
  const elsewhere = field(t("profile.region"), { value: region, maxlength: 60 });
  const which = () => {
    state.hidden = country.control.value !== "US";
    elsewhere.hidden = !country.control.value || !state.hidden;
  };
  country.control.addEventListener("change", which);
  which();
  const chosen = () => ({
    country: country.control.value || null,
    region: (country.control.value === "US" ? state : elsewhere).control.value,
  });
  return { parts: [country, state, elsewhere], chosen };
}
