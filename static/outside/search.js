// The weather page's search field, as an editable combobox with a list (OUT-8):
// the places that /places finds are listed under the field while a search is
// typed. Without this script the field is a plain search field.

(() => {
  const input = document.querySelector(".find input[name=q]");
  if (!input) return;

  // milliseconds after the last key before a search is asked for
  const WAIT = 120;
  // letters before a search is asked for
  const LEAST = 2;
  // letters of a name that are kept, as `LONGEST_NAME` in places.rs
  const LONGEST = 60;
  const LIST = "place-list";

  const make = (tag, className) => Object.assign(document.createElement(tag), { className });
  const box = make("div", "suggestions");
  const list = make("ul", "");
  const none = make("p", "none");
  const status = make("div", "sr");
  list.id = LIST;
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Places found");
  none.textContent = "No places found";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  box.hidden = list.hidden = none.hidden = true;
  box.append(list, none);
  input.parentElement.append(box, status);

  input.setAttribute("role", "combobox");
  input.setAttribute("aria-controls", LIST);
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "false");

  // what was found for a text
  const answers = new Map();
  // the requests sent, and the one whose answer is shown
  let sent = 0;
  let shownAt = 0;
  // how often the list was closed: an answer to a request from before that is not shown
  let closes = 0;
  // the text a request is on its way for, and the timer that sends the next
  let waiting = null;
  let timer = 0;
  // the places listed, and the one that is marked
  let shown = [];
  let active = -1;
  // set when a place was chosen: the list stays until the next page is there, or until the
  // field is used again (typing, or Escape, which the browser takes to stop the load)
  let chosen = false;

  const options = () => [...list.children];
  const say = (message) => {
    if (status.textContent !== message) status.textContent = message;
  };

  const activate = (index) => {
    const all = options();
    all.forEach((option, i) => option.setAttribute("aria-selected", String(i === index)));
    active = index;
    if (index < 0) {
      input.removeAttribute("aria-activedescendant");
    } else {
      input.setAttribute("aria-activedescendant", all[index].id);
      all[index].scrollIntoView({ block: "nearest" });
    }
  };

  const hide = () => {
    box.hidden = list.hidden = none.hidden = true;
    list.replaceChildren();
    shown = [];
    input.setAttribute("aria-expanded", "false");
    activate(-1);
    say("");
  };

  const stopTimer = () => {
    clearTimeout(timer);
    timer = 0;
  };

  // closes the list, and keeps an answer that is on its way from opening it again
  const dismiss = () => {
    stopTimer();
    closes += 1;
    waiting = null;
    hide();
  };

  const choose = (place) => {
    if (chosen) return;
    chosen = true;
    stopTimer();
    closes += 1;
    waiting = null;
    const form = make("form", "");
    form.method = "post";
    form.action = "/outside/places";
    const go = make("input", "");
    go.type = "hidden";
    go.name = "go";
    go.value = `${place.at} ${place.name}`;
    form.append(go);
    document.body.append(form);
    form.submit();
  };

  const show = (places) => {
    // the place that was marked stays marked when the next answer has it too
    const kept = shown[active];
    list.replaceChildren();
    places.forEach((place, i) => {
      const option = make("li", "");
      option.id = `${LIST}-${i}`;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", "false");
      const name = make("b", "");
      name.textContent = place.name;
      option.append(name);
      if (place.county) {
        const county = make("span", "");
        county.textContent = place.county;
        option.append(" ", county);
      }
      option.addEventListener("click", () => choose(place));
      list.append(option);
    });
    shown = places;
    box.hidden = list.hidden = false;
    none.hidden = true;
    input.setAttribute("aria-expanded", "true");
    activate(kept ? places.findIndex((p) => p.at === kept.at && p.name === kept.name) : -1);
    say(`${places.length} ${places.length === 1 ? "place" : "places"} found`);
  };

  const showNone = () => {
    list.replaceChildren();
    shown = [];
    box.hidden = none.hidden = false;
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
    activate(-1);
    say("No places found");
  };

  const display = (places) => (places.length ? show(places) : showNone());

  // "Newport, RI", or "Charlestown, RI 02813" when it was found by its ZIP code, as `name_of` in
  // search.rs: a name that is too long is cut before its state
  const nameOf = ({ name, state, zip }) => {
    const tail = `, ${state}${zip ? ` ${zip}` : ""}`;
    return [...name].slice(0, LONGEST - tail.length).join("").trimEnd() + tail;
  };

  const ask = async (text) => {
    sent += 1;
    const mine = sent;
    const era = closes;
    waiting = text;
    let places;
    try {
      // what is typed is not kept by the browser
      const response = await fetch(`/places?q=${encodeURIComponent(text)}`, { cache: "no-store" });
      if (!response.ok) throw new Error(String(response.status));
      const found = await response.json();
      places = found.places.map((place) => ({
        name: nameOf(place),
        at: `${place.lat},${place.long}`,
        county: place.county,
      }));
    } catch {
      if (waiting === text) waiting = null;
      return;
    }
    answers.set(text, places);
    if (waiting === text) waiting = null;
    // closed since, or an answer for a later text is shown
    if (era !== closes || mine < shownAt) return;
    shownAt = mine;
    display(places);
  };

  // lists what there is for the text, asking for it after a wait unless `now`
  const open = (text, now) => {
    stopTimer();
    if (answers.has(text)) {
      // an answer on its way for another text is not waited for any more
      waiting = null;
      sent += 1;
      shownAt = sent;
      display(answers.get(text));
    } else if (text !== waiting) {
      if (now) ask(text);
      else timer = setTimeout(() => ((timer = 0), ask(text)), WAIT);
    }
  };

  const text = () => input.value.trim();
  // whether the text is long enough to search for: not one or two digits, the start of a ZIP code
  const enough = () => text().length >= LEAST && !/^\d{1,2}$/.test(text());

  // also while a keyboard composes a word
  input.addEventListener("input", () => {
    chosen = false;
    if (!enough()) dismiss();
    else open(text(), false);
  });

  // a click brings the list back, but not while it is there
  input.addEventListener("click", () => {
    if (!chosen && box.hidden && enough()) open(text(), true);
  });

  input.addEventListener("keydown", (event) => {
    if (chosen) {
      if (event.key === "Enter") event.preventDefault();
      // the key is the browser's, which stops the load with it: the field is free again
      if (event.key === "Escape") {
        chosen = false;
        dismiss();
      }
      return;
    }
    // the keyboard has these while it composes
    if (event.isComposing || event.keyCode === 229) return;
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp": {
        if (list.hidden) {
          if (event.key === "ArrowDown" && box.hidden && enough()) {
            event.preventDefault();
            open(text(), true);
          }
          return;
        }
        event.preventDefault();
        const down = event.key === "ArrowDown";
        const next = down ? active + 1 : active < 0 ? shown.length - 1 : active - 1;
        activate((next + shown.length) % shown.length);
        return;
      }
      case "Enter":
        // without one that is marked, the search is made as the form says
        if (!list.hidden && active >= 0) {
          event.preventDefault();
          choose(shown[active]);
        }
        return;
      case "Escape":
        // with nothing to close, the browser clears the field
        if (!box.hidden || waiting !== null || timer) {
          event.preventDefault();
          dismiss();
        }
        return;
      case "Tab":
        dismiss();
        return;
    }
  });

  // the field loses the focus when the list is pressed, unless that is stopped
  box.addEventListener("mousedown", (event) => event.preventDefault());
  input.addEventListener("blur", () => chosen || dismiss());
  input.form.addEventListener("submit", () => chosen || dismiss());

  // coming back shows the page as it was left, with a list that is old
  addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    chosen = false;
    answers.clear();
    dismiss();
  });
})();
