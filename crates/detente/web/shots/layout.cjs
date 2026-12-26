// What is wrong with how the page shown fits a phone (DWEB-67). `layout` runs in the page.

/** Each thing wrong, in words; none when it fits. */
function layout() {
  const wrong = new Set();
  const width = document.documentElement.clientWidth;
  const label = (e) => {
    const said = (e.innerText || e.getAttribute("aria-label") || e.placeholder || "").trim().replace(/\s+/g, " ").slice(0, 40);
    return `${e.tagName.toLowerCase()}${[...e.classList].map((c) => `.${c}`).join("")} "${said}"`;
  };
  const px = (value) => Math.round(value * 10) / 10;

  /** Whether `e` is in something that scrolls sideways or cuts what does not fit. */
  const held = (e) => {
    for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) {
      if (getComputedStyle(p).overflowX !== "visible") return true;
    }
    return false;
  };

  // Colors are read back from a canvas, which knows every way of writing one.
  const canvas = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
  const rgba = (color) => {
    canvas.clearRect(0, 0, 1, 1);
    canvas.fillStyle = color;
    canvas.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const over = ([r, g, b, a], under) => [r, g, b].map((c, i) => c * a + under[i] * (1 - a));
  const light = (color) => {
    const [r, g, b] = color.map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const behind = (e) => {
    const layers = [];
    for (let p = e; p; p = p.parentElement) layers.push(rgba(getComputedStyle(p).backgroundColor));
    return layers.reverse().reduce((under, layer) => over(layer, under), [255, 255, 255]);
  };
  const contrast = (e) => {
    const back = behind(e);
    const [a, b] = [light(over(rgba(getComputedStyle(e).color), back)), light(back)].sort((x, y) => y - x);
    return (a + 0.05) / (b + 0.05);
  };

  if (document.documentElement.scrollWidth > width) wrong.add(`the page is ${document.documentElement.scrollWidth}px wide, the screen ${width}px`);
  const menu = document.querySelector(".sheet:not([hidden])");
  if (menu?.getBoundingClientRect().top < 0) wrong.add("the menu goes past the top");
  const bar = document.getElementById("bar")?.getBoundingClientRect();
  for (const e of document.querySelectorAll(".sure button")) {
    const { top, bottom } = e.getBoundingClientRect();
    if (bar?.height && top < bar.bottom && bottom > bar.top) wrong.add(`${px(bottom - bar.top)}px under the bar: ${label(e)}`);
  }
  for (const e of document.querySelectorAll("body *")) {
    const box = e.getBoundingClientRect();
    if (!box.width || !box.height || !e.checkVisibility()) continue;
    const style = getComputedStyle(e);
    if (box.right > width + 1 && !held(e)) wrong.add(`${px(box.right - width)}px past the edge: ${label(e)}`);
    // What GitHub made of someone's text is as they wrote it, and a line's number is as high as the line.
    if (e.matches("button, a, summary, select, input, textarea") && !e.closest(".text, .message, .log, .ln, p, h1, h2, .landing li")) {
      const target = (e.matches("input[type=checkbox]") && e.closest("label")) || e;
      const { height } = target.getBoundingClientRect();
      if (height < 40) wrong.add(`${px(height)}px high to tap: ${label(target)}`);
      const next = e.nextElementSibling;
      const beside = next?.matches("button, a") && !next.matches(".back") && next.checkVisibility() && next.getBoundingClientRect();
      if (beside && box.right > beside.left + 1 && beside.right > box.left + 1 && box.bottom > beside.top + 1 && beside.bottom > box.top + 1) wrong.add(`over what is beside it: ${label(e)}, ${label(next)}`);
    }
    if (e.matches("select, textarea, input:not([type=checkbox])") && parseFloat(style.fontSize) < 16) wrong.add(`iOS zooms to it, under 16px: ${label(e)}`);
    const words = [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim());
    if (words && !e.closest(":disabled, .done, .clamp, .chip, .text")) {
      if (parseFloat(style.fontSize) < 11) wrong.add(`${style.fontSize} text: ${label(e)}`);
      const ratio = contrast(e);
      if (ratio < 4.5) wrong.add(`contrast ${px(ratio)}: ${label(e)}`);
    }
  }
  return [...wrong];
}

module.exports = { layout };
