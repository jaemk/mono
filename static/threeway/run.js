// Runs a player's file against a puzzle's tests. Used by the worker on the
// page and by the build, which checks every puzzle with it.

const AsyncFunction = (async () => {}).constructor;

const plain = (code) => code.replace(/^export /gm, "");

export function show(value) {
  if (value === undefined) return "undefined";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return String(value);
  if (typeof value === "function") return "a function";
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

export function same(a, b) {
  if (a === b || Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]))
  );
}

class Mismatch extends Error {}

const checks = {
  equal(got, expected) {
    if (!same(got, expected)) throw new Mismatch(`expected ${show(expected)}, got ${show(got)}`);
  },
  throws(fn) {
    try {
      fn();
    } catch {
      return;
    }
    throw new Mismatch("expected an error, got none");
  },
};

/**
 * Returns `{ broken }` with a message when the file does not parse, else
 * `{ results: [{ name, ok, why }] }`.
 */
export async function run(code, tests) {
  if (/^(<{7}|={7}|>{7}|\|{7})( |$)/m.test(code))
    return { broken: "There are still conflict markers in the file." };
  const source = plain(code);
  try {
    // Parsed alone first, so that a stray brace is not blamed on the tests.
    new AsyncFunction(source);
  } catch (error) {
    return { broken: `The file does not parse: ${error.message}` };
  }

  const names = Object.keys(checks);
  const load = async (test) => {
    const body = new AsyncFunction("test", ...names, `${source}\n;\n${tests}`);
    await body(test, ...Object.values(checks));
  };
  // The list comes from the tests alone, so that a file that fails while it
  // loads still shows what was going to be checked.
  const list = [...tests.matchAll(/^test\((["'])(.+?)\1/gm)].map((m) => m[2]);

  const results = [];
  for (const name of list) {
    // A fresh copy of the file for each test: some of them keep state.
    let wanted = null;
    try {
      await load((each, fn) => {
        if (each === name) wanted = fn;
      });
      await wanted();
      results.push({ name, ok: true });
    } catch (error) {
      const why = error instanceof Mismatch ? error.message : `${error.name}: ${error.message}`;
      results.push({ name, ok: false, why });
    }
  }
  return { results };
}
