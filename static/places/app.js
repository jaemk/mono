// The page of the places API (PLACE-11): asks the API what is typed or clicked, and shows the request,
// the answer, and where the places are.

import { addressOf, ask, distanceOf, nameOf, pathOf, spotText } from "./ask.js";
import { layOut } from "./panels.js";
import { unpack } from "./towns.js";

/** Milliseconds after the last key before a search is sent. */
const WAIT = 150;

/** How large a dot is for each group of towns, as a share of the map's width. */
const SIZES = [0.0009, 0.0013, 0.0024, 0.0048];

const $ = (id) => document.getElementById(id);
const [input, canvas, sign, said, list, request, answer, copy] = ["q", "map", "sign", "said", "list", "request", "answer", "copy"].map($);

let towns = [];
let map = null;
/** What is shown: the places found, which of them is on the sign, and the spot that was asked for. */
let places = [];
let chosen = 0;
let spot = null;

/** The map without marks, kept so that a new answer only draws those. */
const ground = document.createElement("canvas");

function drawGround() {
  const width = canvas.clientWidth;
  // it isn't laid out: there is nothing to draw on until it has a size
  if (!width) return;
  const sharp = devicePixelRatio || 1;
  map = layOut(width);
  canvas.style.height = `${map.height}px`;
  for (const c of [canvas, ground]) {
    c.width = Math.round(width * sharp);
    c.height = Math.round(map.height * sharp);
  }
  const style = getComputedStyle(canvas);
  const pen = ground.getContext("2d");
  pen.scale(sharp, sharp);
  pen.fillStyle = style.getPropertyValue("--dot");
  towns.forEach((group, i) => {
    const size = Math.max(SIZES[i] * width, 0.7);
    for (const [lat, long] of group) {
      const at = map.point(lat, long);
      if (at) pen.fillRect(at[0] - size / 2, at[1] - size / 2, size, size);
    }
  });
  pen.fillStyle = style.getPropertyValue("--soft");
  pen.font = `${width < 500 ? 11 : 14}px ${style.fontFamily}`;
  pen.textAlign = "center";
  for (const [name, x, y] of map.names) pen.fillText(name, x, y);
  draw();
}

function draw() {
  if (!map) return;
  const sharp = devicePixelRatio || 1;
  const style = getComputedStyle(canvas);
  const pen = canvas.getContext("2d");
  pen.setTransform(1, 0, 0, 1, 0, 0);
  pen.clearRect(0, 0, canvas.width, canvas.height);
  pen.drawImage(ground, 0, 0);
  pen.scale(sharp, sharp);
  const mark = (lat, long, radius, fill) => {
    const at = map.point(lat, long);
    if (!at) return null;
    pen.beginPath();
    pen.arc(...at, radius, 0, 2 * Math.PI);
    pen.fillStyle = fill;
    pen.fill();
    pen.lineWidth = 2;
    pen.strokeStyle = style.getPropertyValue("--ground");
    pen.stroke();
    return at;
  };
  // the one on the sign is drawn last, over the others
  places.forEach((place, i) => i !== chosen && mark(place.lat, place.long, 5, style.getPropertyValue("--mark")));
  const town = places[chosen];
  const to = town && map.point(town.lat, town.long);
  const from = spot && map.point(...spot);
  if (from && to) {
    pen.beginPath();
    pen.moveTo(...from);
    pen.lineTo(...to);
    pen.lineWidth = 2;
    pen.strokeStyle = style.getPropertyValue("--mark");
    pen.stroke();
  }
  if (town) mark(town.lat, town.long, 8, style.getPropertyValue("--sign"));
  if (spot) mark(...spot, 4, style.getPropertyValue("--mark"));
}

function showSign() {
  const town = places[chosen];
  sign.hidden = !town;
  if (!town) return;
  sign.querySelector("strong").textContent = nameOf(town);
  sign.querySelector(".county").textContent = town.county ?? "";
  sign.querySelector(".people").textContent = town.population ? `Population ${town.population.toLocaleString("en-US")}` : "";
  sign.querySelector(".distance").textContent = distanceOf(town);
}

function showList() {
  const rows = places.map((place, i) => {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("aria-pressed", String(i === chosen));
    const name = document.createElement("b");
    name.textContent = nameOf(place);
    button.append(name, ` ${place.county ?? ""}`);
    button.addEventListener("click", () => {
      chosen = i;
      [...list.querySelectorAll("button")].forEach((b, k) => b.setAttribute("aria-pressed", String(k === i)));
      showSign();
      draw();
    });
    const row = document.createElement("li");
    row.append(button);
    return row;
  });
  // one place is all on the sign
  list.replaceChildren(...(rows.length > 1 ? rows : []));
}

let sent = 0;
let timer = 0;

async function find(path, from = null) {
  clearTimeout(timer);
  sent += 1;
  const mine = sent;
  request.textContent = `GET ${addressOf(path)}`;
  const found = await ask(path);
  // something else was asked for since
  if (mine !== sent) return;
  places = found.places;
  chosen = 0;
  spot = from;
  const none = path.includes("?at=") ? "No town within 50 miles." : "No place found.";
  said.textContent = found.trouble ?? (places.length === 0 ? none : places.length === 1 ? "1 place found" : `${places.length} places found`);
  answer.textContent = found.answer;
  answer.scrollTop = 0;
  showSign();
  showList();
  draw();
}

function findText() {
  const path = pathOf(input.value);
  const at = /\?at=(.*),(.*)$/.exec(path);
  find(path, at && [Number(at[1]), Number(at[2])]);
}

input.addEventListener("input", () => {
  clearTimeout(timer);
  timer = setTimeout(findText, WAIT);
});
input.form.addEventListener("submit", (event) => {
  event.preventDefault();
  findText();
});
for (const example of document.querySelectorAll(".examples button")) {
  example.addEventListener("click", () => {
    input.value = example.dataset.text;
    findText();
  });
}

canvas.addEventListener("click", (event) => {
  const at = map?.spot(event.offsetX, event.offsetY);
  if (!at) return;
  input.value = spotText(...at);
  findText();
});

copy.addEventListener("click", async () => {
  const text = request.textContent.replace("GET ", "");
  try {
    await navigator.clipboard.writeText(text);
    copy.textContent = "Copied";
  } catch {
    copy.textContent = "Couldn't copy";
  }
  setTimeout(() => (copy.textContent = "Copy address"), 1500);
});

let width = 0;
new ResizeObserver(() => {
  if (canvas.clientWidth === width) return;
  width = canvas.clientWidth;
  drawGround();
}).observe(canvas);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", drawGround);

findText();
const response = await fetch("towns.bin");
if (response.ok) towns = unpack(new Uint8Array(await response.arrayBuffer()));
// the names on the map are in the page's typeface
await document.fonts.ready;
drawGround();
