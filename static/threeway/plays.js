// What was played, kept in the browser, and for a player who signed in also on
// the server. The browser's copy is always written first, so nothing is lost
// without a connection. No DOM in here.

const GUEST = "threeway";
/** How many days are sent at once. */
const BATCH = 50;

function read(storage, key) {
  try {
    return JSON.parse(storage.getItem(key)) ?? {};
  } catch {
    // Private windows can refuse storage. The game works without it.
    return {};
  }
}

function write(storage, key, plays) {
  try {
    storage.setItem(key, JSON.stringify(plays));
  } catch {
    // As above.
  }
}

/** Which of two plays of a day to keep: the server's rule too (WAY-10 in mono's spec). */
export function better(mine, theirs) {
  if (!mine || !theirs) return mine ?? theirs;
  if (theirs.done || mine.done) return theirs.done ? theirs : mine;
  return theirs.tries.length > mine.tries.length ? theirs : mine;
}

/**
 * The plays of `login`, or of whoever uses the browser when that is null.
 * `ask(method, plays)` is the server's side: "GET" gives every play, "PUT"
 * takes some and gives them back as they are kept now.
 */
export function playsOf(login, { storage, ask }) {
  const key = login ? `${GUEST}:${login}` : GUEST;
  let all = read(storage, key);
  let sending = null;
  const keep = () => write(storage, key, all);

  const own = {
    get all() {
      return all;
    },

    save(number, change) {
      const { unsent, ...before } = { tries: [], ...all[number] };
      all[number] = { ...before, ...change, ...(login && { unsent: true }) };
      keep();
    },

    /** Takes in what was played before signing in, and what the server has. */
    async load() {
      if (!login) return;
      const guest = read(storage, GUEST);
      for (const [number, play] of Object.entries(guest)) {
        const best = better(play, all[number]);
        if (best === play) all[number] = { ...play, tries: play.tries ?? [], unsent: true };
      }
      keep();
      write(storage, GUEST, {});

      const kept = await ask("GET");
      const unsent = Object.entries(all).filter(([, play]) => play.unsent);
      for (const [number, play] of unsent) kept[number] = better(play, kept[number]);
      all = kept;
      keep();
      await own.send();
    },

    /** Sends what the server does not have yet. One at a time, in order. */
    send() {
      if (!login) return Promise.resolve();
      const next = async () => {
        const unsent = Object.entries(all).filter(([, play]) => play.unsent);
        for (let i = 0; i < unsent.length; i += BATCH) {
          const some = unsent.slice(i, i + BATCH);
          const plain = some.map(([number, { unsent, ...play }]) => [number, play]);
          const kept = await ask("PUT", Object.fromEntries(plain));
          // One that was changed meanwhile is sent again the next time.
          for (const [number, play] of some)
            if (all[number] === play && kept[number]) all[number] = kept[number];
          keep();
        }
      };
      sending = (sending ?? Promise.resolve()).catch(() => {}).then(next);
      return sending;
    },

    /** Forgets the plays in this browser. */
    forget() {
      all = {};
      try {
        storage.removeItem(key);
      } catch {
        // As above.
      }
    },
  };
  return own;
}
