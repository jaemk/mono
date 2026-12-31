// What the page asks the API, and how it shows the answer.

const HOME = "https://kominick.com";

const SPOT = /^\s*(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;

/** The path that finds what was typed: the town of a latitude and longitude, or a search for the text. */
export function pathOf(text) {
  const [, lat, long] = SPOT.exec(text) ?? [];
  if (lat && Math.abs(lat) <= 90 && Math.abs(long) <= 180) return `/places?at=${lat},${long}`;
  // as in an address that someone writes, with + for a space and commas as they are
  const q = encodeURIComponent(text.trim()).replaceAll("%20", "+").replaceAll("%2C", ",");
  return `/places?q=${q}`;
}

export const addressOf = (path) => HOME + path;

/** A spot as the page writes it: three decimals are 100 yards. */
export const spotText = (lat, long) => `${lat.toFixed(3)}, ${long.toFixed(3)}`;

/** "Newport, RI", or "Charlestown, RI 02813" when it was found by its ZIP code. */
export const nameOf = ({ name, state, zip }) => `${name}, ${state}${zip ? ` ${zip}` : ""}`;

/** How far the coordinates that were asked for are from the town, or nothing after a search. */
export function distanceOf({ distance_miles: miles }) {
  if (miles === null) return "";
  return `${miles} ${miles === 1 ? "mile" : "miles"} from these coordinates`;
}

/**
 * Asks at `path`. Gives what to show: the `answer` as text, and the `places`, or `trouble` that says
 * why there are none.
 */
export async function ask(path, get = fetch) {
  let status;
  let body;
  try {
    const response = await get(path);
    status = response.status;
    body = await response.json();
  } catch {
    return { places: [], trouble: "No answer came. Check your connection and try again.", answer: "" };
  }
  const answer = JSON.stringify(body, null, 2);
  if (status !== 200) return { places: [], trouble: body.error ?? `The server answered ${status}.`, answer };
  return { places: body.places, trouble: null, answer };
}
