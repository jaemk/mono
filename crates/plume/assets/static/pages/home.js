// What plume is, for someone who isn't signed in.

import { h } from "../dom.js";
import { sheet } from "../letter.js";
import { t } from "../words.js";

// A letter as it looks with corrections. It is French in every language that the page is in.
const LETTER = `Chère Claire,

Merci pour ta lettre. Ici, il neige pour trois jours et je reste à la maison. Samedi, j'ai essayé ta recette de gratin. J'ai oublié le sel, mais mes amis ont tout mangé.

Je cherche pour un livre facile à lire en français. Qu'est-ce que tu me conseilles\u00a0?

À bientôt,
Sam`;

/** A correction of the first `text` in the letter, of its last `wrong` characters. */
function corrected(text, wrong, replacement, comment) {
  const to = LETTER.indexOf(text) + text.length;
  return { from: to - wrong.length, to, replacement, comment };
}

const CORRECTIONS = [
  corrected("il neige pour", "pour", "depuis", "Il neige encore, donc «\u00a0depuis\u00a0»."),
  corrected("Je cherche pour", " pour", "", "On cherche quelque chose, sans «\u00a0pour\u00a0»."),
];

export default function home() {
  const steps = [1, 2, 3, 4].map((n) => h("li", {}, t(`home.step_${n}`)));
  return {
    title: "",
    parts: [
      h(
        "section",
        { class: "intro" },
        h("h1", {}, t("home.title")),
        h("p", { class: "lead" }, t("home.lead")),
        h("a", { class: "button", href: "/plume/sign-in" }, t("sign_in")),
        h("p", { class: "hint" }, t("home.join")),
      ),
      h(
        "figure",
        { class: "sample" },
        sheet({ body: LETTER, language: "fr", corrections: CORRECTIONS }),
        h("figcaption", { class: "hint" }, t("home.sample")),
      ),
      h("section", { class: "how" }, h("h2", {}, t("home.how")), h("ol", {}, steps)),
    ],
  };
}
