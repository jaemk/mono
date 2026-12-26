// Text with conflict markers in it: finding the conflicts and settling them.

/**
 * Finds the conflicts in a text. Lines count from 0; `end` is the line after
 * the closing marker. A conflict whose markers were half deleted is left out.
 */
export function conflicts(text) {
  const lines = text.split("\n");
  const found = [];
  let open = null;
  lines.forEach((line, i) => {
    if (line.startsWith("<<<<<<< ")) open = { start: i, middle: null };
    else if (line === "=======" && open && open.middle === null) open.middle = i;
    else if (line.startsWith(">>>>>>> ") && open?.middle != null) {
      found.push({
        start: open.start,
        middle: open.middle,
        end: i + 1,
        ours: lines.slice(open.start + 1, open.middle),
        theirs: lines.slice(open.middle + 1, i),
      });
      open = null;
    }
  });
  return found;
}

/** The mechanical ways to settle a conflict. */
export const WAYS = {
  ours: (c) => c.ours,
  theirs: (c) => c.theirs,
  both: (c) => [...c.ours, ...c.theirs],
};

/** Puts some lines in place of a conflict and its markers. */
export function settle(text, conflict, lines) {
  const all = text.split("\n");
  all.splice(conflict.start, conflict.end - conflict.start, ...lines);
  return all.join("\n");
}

/** What each line of a text is part of, for coloring it. */
export function sides(text) {
  const kinds = text.split("\n").map(() => "");
  for (const c of conflicts(text)) {
    for (let i = c.start; i < c.end; i++) {
      kinds[i] =
        i === c.start || i === c.middle || i === c.end - 1
          ? "marker"
          : i < c.middle
            ? "ours"
            : "theirs";
    }
  }
  return kinds;
}
