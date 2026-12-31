// Calls to the server's api, and the small facts that the page takes from the sea.

/** From Cape Cod to Portugal. */
export const OPENING = { south: 26, west: -74, north: 50, east: -6 };
/** The middle of that, for a window that is higher than it is wide, where all of it would be small. */
export const OPENING_TALL = { south: 24, west: -60, north: 46, east: -15 };
export const openingFor = (width, height) => (width < height ? OPENING_TALL : OPENING);
export const FIVE_MINUTES = 5 * 60_000;
const HOUR = 3_600_000;

/** The time to ask for the sea again: in 5 minutes, or at five past the hour if that is sooner. */
export function nextRefresh(nowMs) {
  const past = (Math.floor((nowMs - 5 * 60_000) / HOUR) + 1) * HOUR + 5 * 60_000;
  return Math.min(nowMs + FIVE_MINUTES, past);
}

/** `71 bottles are at sea now.` */
export function seaSentence(count) {
  if (count === 0) return "No bottles are at sea now.";
  return count === 1 ? "1 bottle is at sea now." : `${count.toLocaleString("en-US")} bottles are at sea now.`;
}

/** The bottle that went furthest among those at sea in a box, or among all of them when none is in it. */
export function bestTraveled(list, box = OPENING) {
  const inside = (b) => b.lat >= box.south && b.lat <= box.north && b.lon >= box.west && b.lon <= box.east;
  const atSea = list.filter((b) => b.state === "sea");
  const near = atSea.filter(inside);
  return (near.length ? near : atSea).reduce((best, b) => (!best || b.km > best.km ? b : best), null);
}

/** A call to the api. An error has the sentence that the server gave, or its own, and the status (0 for none). */
export async function api(path, options) {
  let answer;
  try {
    answer = await fetch(`api/${path}`, options);
  } catch {
    throw Object.assign(new Error("The sea can't be reached right now."), { status: 0 });
  }
  if (!answer.ok) {
    const body = await answer.json().catch(() => ({}));
    throw Object.assign(new Error(body.error || "The sea can't be reached right now."), { status: answer.status, body });
  }
  return answer;
}
