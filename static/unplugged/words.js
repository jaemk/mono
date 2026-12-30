// What the page says: about each puzzle, and at each moment what happened and what to do next.
// The lists are in the order of `puzzles()` in crates/unplugged/src/puzzles.rs.

/** What each version of the database does that it should not. */
export const ABOUT = [
  "This version tells the customer that the payment is done, and syncs the log after that.",
  "This version doesn't use the log. It writes each payment straight to the data file.",
  "This version writes each payment to the data file first, and to the log after that.",
  "This version does everything in the right order, but it can't tell whether a record in the log is complete.",
  "This version starts the log over before the copies in the data file are synced.",
  "This version can't tell the new records in the log from old ones that were there before it started over.",
  "This version doesn't sync the log after starting it over.",
];

export const BREAK =
  "Go through the steps and find a moment to pull the plug so that a confirmed payment is gone, or the accounts are wrong.";
export const FIX =
  "Change the steps so that no power failure can do any harm, then press Check it. The checker tries every way to lose power.";
export const BENCH =
  "This version has no mistake. Add payments of your own, change any of the steps, and pull the plug when you like. The checker tries your payments first and then six lists of its own.";

/** What each repair changes. */
export const REPAIR = [
  "The log is now synced before the payment is confirmed.",
  "Each payment now goes to the log, with a commit record, and is confirmed after a sync. The data file is written later, when the log is emptied.",
  "A payment no longer writes to the data file. That happens later, when the log is emptied.",
  "The records in the log now have checksums.",
  "The data file is now synced before the log starts over.",
  "The log now gets a new number each time it starts over.",
  "The log is now synced after it starts over.",
];

export const WHY = [
  "The log was still waiting to be written when the payment was confirmed.",
  "A payment changes two pages. When only one of them reaches the disk, the coins are gone from one account and never arrive in the other.",
  "The data file already had part of the payment, and nothing on the disk said that the rest was missing.",
  "The commit record reached the disk before the pages it stands for, and the database took what it found in their place. PostgreSQL and SQLite put checksums on their log records for this.",
  "The old log was already gone while the data file was still being written.",
  "The log is written over from the start, and older records stay behind the new ones. SQLite changes two numbers in the log's header each time so that it can tell them apart.",
  'The new header did not reach the disk, so the old records counted again, and some of them had been written over. SQLite syncs the header for this reason. Its source says that otherwise "an out-of-order write following a WAL restart could result in database corruption".',
];

export const ALL_SOLVED =
  "You have solved all seven. On the workbench you can add payments of your own and try other orders of the steps.";

/** In the first puzzle, what to do after each step of a payment. */
const GUIDE = {
  "log-pages": "The striped blocks are written, but may not be on the disk yet. Go on to the next step.",
  "log-commit": "This record marks the payment as complete. It is striped as well. Go on to the next step.",
  confirm: "The customer has been told, but the blocks with the payment are still striped. Pull the plug now.",
};

const waiting = (n) => {
  if (n === 0) return "Everything written so far is on the disk.";
  if (n === 1) return "The striped block may not be on the disk yet. A power failure now can lose it.";
  return `The ${n} striped blocks may not be on the disk yet. A power failure now can lose any of them.`;
};

/** With the power out, which of the writes reached the disk. */
function choices({ groups, reached, guided, cut, playing }) {
  if (!groups) {
    return playing ? "Everything written was on the disk already." : "Everything written was on the disk already. Plug it back in.";
  }
  const all = groups === 1 ? "The block with an orange edge" : `The ${groups} blocks with an orange edge`;
  if (playing === "cut") return `${all} may or may not have reached the disk.`;
  if (playing) {
    if (!reached) return groups === 1 ? "The write didn't reach the disk." : `None of the ${groups} writes reached the disk.`;
    return `${reached} of the ${groups} writes reached the disk.`;
  }
  if (reached) return `${reached} of the ${groups} writes reached the disk. Press more of them, or plug it back in.`;
  if (guided && cut?.told) {
    return `${all} may or may not have reached the disk, and you decide. For now, leave them as they are and plug it back in.`;
  }
  return `${all} may or may not have reached the disk. Press the ones that did, then plug it back in.`;
}

/** After a power failure that did no harm. */
function harmless({ editing, guided, cut }) {
  if (editing) return "Try another moment, or press Check it to try them all.";
  if (!guided) return "Start again and try another moment, or other blocks.";
  if (!cut?.told) {
    return "The customer had not been told that the payment is done. Start again and pull the plug right after that step.";
  }
  if (!cut.groups) return "The log was on the disk already. Start again and pull the plug one step sooner.";
  return "You let the whole payment reach the disk. Start again and leave the blocks as they are.";
}

/**
 * What to say of the machine: what happened, what to do now, and the id of the button to press,
 * if there is one.
 */
export function coach(at) {
  const { state, verdict, striped, next, last, editing, bench, guided, playing } = at;
  const press = (id) => (playing || editing ? null : id);
  if (verdict?.fine) return { say: verdict.text, now: harmless(at), press: press("again") };
  if (verdict) {
    return editing
      ? { say: verdict.text, now: "Change the steps and check them again.", press: null }
      : { say: verdict.text, now: "That breaks it. Now change the steps so that this can't happen.", press: "result-fix" };
  }
  if (!state.power) {
    return {
      say: "The power is out, and everything in memory is gone.",
      now: choices(at),
      press: playing ? null : "plug-in",
    };
  }
  if (state.task === "recovery") {
    return {
      say: state.text,
      now: "The database puts back the payments that it finds in the log. Then it empties the log.",
      press: null,
    };
  }
  if (state.steps === 0) {
    if (!next) return { say: state.text, now: "Add a payment of your own to begin.", press: null };
    let now = "Press Next step to begin.";
    if (playing) now = "";
    else if (editing && !bench) now = "You can try the steps here, or press Check it.";
    else if (guided) now = "Press Next step to see what the database does first.";
    return { say: `Next: ${next}.`, now, press: press("step") };
  }
  if (state.task !== "idle") {
    if (guided && !playing && GUIDE[last]) {
      return { say: state.text, now: GUIDE[last], press: last === "confirm" ? "pull" : "step" };
    }
    return { say: state.text, now: waiting(striped), press: press("step") };
  }
  if (playing) return { say: state.text, now: waiting(striped), press: null };
  if (guided) {
    return {
      say: state.text,
      now: next
        ? "This payment is safe now. Go on to the next one, and pull the plug right after it is confirmed."
        : "This payment is safe now. Start again, and pull the plug right after a payment is confirmed.",
      press: next ? "step" : "again",
    };
  }
  if (next) return { say: state.text, now: `${waiting(striped)} Next: ${next}.`, press: press("step") };
  return {
    say: state.text,
    now: "That was the last payment. You can pull the plug here, or start again.",
    press: press("again"),
  };
}
