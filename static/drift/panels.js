// The panel that things are opened in: one at a time, at the right of a wide window and as a sheet at
// the bottom of a narrow one. It has a title (an `h2` that gets the focus when the panel opens), a
// Close button, and a body that scrolls. Escape closes it and the focus goes back to where it came from.

import { crossIcon, el } from "./dom.js";

export const NARROW = "(max-width: 719px)";
/** The share of the window that a sheet may take at first, and when it is pulled up. */
export const SHEET_LOW = 0.45;
export const SHEET_HIGH = 0.88;

/**
 * `root` is the `aside` of index.html. `onLayout()` is called when the panel has opened, closed, or
 * changed size, so that the page can fit the chart into what is left.
 */
export function createPanels({ root, onLayout = () => {}, focusOnClose = null }) {
  const title = root.querySelector("#panel-title");
  const body = root.querySelector("#panel-body");
  const close = root.querySelector("#panel-close");
  const handle = root.querySelector("#panel-handle");
  const narrow = matchMedia(NARROW);
  let current = null;
  let opener = null;
  let tall = false;

  close.replaceChildren(crossIcon());

  const state = {
    get name() {
      return current?.name ?? null;
    },
    get open() {
      return current !== null;
    },
    get body() {
      return body;
    },
    get title() {
      return title;
    },
    get sheet() {
      return narrow.matches;
    },
    /** The panel's box in the window, or null when it is closed. */
    rect: () => (current ? root.getBoundingClientRect() : null),
    /**
     * Opens a panel and replaces the one that is open. `content` is a node; `icon` goes before the title;
     * `onClose(why)` is called when it goes ("closed" or "replaced").
     */
    open(name, { title: text, content, icon = null, onClose = null, focus = true }) {
      const replaced = current;
      if (replaced) replaced.onClose?.("replaced");
      else opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
      current = { name, onClose };
      root.hidden = false;
      root.dataset.panel = name;
      document.documentElement.dataset.panel = name;
      state.setTitle(text, icon);
      body.replaceChildren(content);
      body.scrollTop = 0;
      if (!replaced) setTall(false);
      if (focus) title.focus({ preventScroll: true });
      onLayout();
      return state;
    },
    setTitle(text, icon = null) {
      title.replaceChildren(...(icon ? [icon] : []), el("span", {}, text));
    },
    /** Puts new content in the open panel, keeping its title. */
    setContent(content) {
      body.replaceChildren(content);
      onLayout();
    },
    close(why = "closed") {
      if (!current) return;
      const gone = current;
      current = null;
      root.hidden = true;
      delete root.dataset.panel;
      delete document.documentElement.dataset.panel;
      gone.onClose?.(why);
      const back = opener;
      opener = null;
      if (back?.isConnected && back.getClientRects().length) back.focus({ preventScroll: true });
      else focusOnClose?.()?.focus({ preventScroll: true });
      onLayout();
    },
  };

  function setTall(on) {
    tall = on;
    root.classList.toggle("tall", on);
    root.style.maxHeight = "";
    handle.setAttribute("aria-label", on ? "Make this lower" : "Make this higher");
    handle.setAttribute("aria-expanded", String(on));
  }

  close.addEventListener("click", () => state.close());
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && current && !e.defaultPrevented && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      state.close();
    }
  });

  // the handle of a sheet: a press moves it between low and high, and so does dragging it
  let drag = null;
  let draggedAt = -Infinity;
  handle.addEventListener("pointerdown", (e) => {
    drag = { y0: e.clientY, h0: root.getBoundingClientRect().height, moved: false, id: e.pointerId };
    handle.setPointerCapture(e.pointerId);
  });
  handle.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dy = e.clientY - drag.y0;
    if (Math.abs(dy) > 6) drag.moved = true;
    if (!drag.moved) return;
    const max = innerHeight * SHEET_HIGH;
    root.style.maxHeight = `${Math.max(120, Math.min(max, drag.h0 - dy))}px`;
    onLayout();
  });
  const finish = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const moved = drag.moved;
    const height = root.getBoundingClientRect().height;
    drag = null;
    if (!moved) return;
    draggedAt = performance.now();
    const middle = innerHeight * ((SHEET_LOW + SHEET_HIGH) / 2);
    setTall(e.type === "pointercancel" ? tall : height > middle);
    onLayout();
  };
  handle.addEventListener("pointerup", finish);
  handle.addEventListener("pointercancel", finish);
  handle.addEventListener("click", () => {
    // the click that ends a drag is not a press
    if (performance.now() - draggedAt < 400) return;
    setTall(!tall);
    onLayout();
  });

  narrow.addEventListener("change", onLayout);
  new ResizeObserver(() => onLayout()).observe(root);
  return state;
}
