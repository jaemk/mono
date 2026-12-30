import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_ID, EXTENTS, METHODS, find, prepare, rows } from "../../../../static/bells/methods.js";
import { LIMIT, course, falseText, firstRepeat, leadHeads, parse, rounds, rowName } from "../../../../static/bells/notation.js";

const name = (row, bells) => rowName(row.slice(0, bells));

test("each method is true, comes round in the changes given, and has its lead head", () => {
  for (const method of METHODS) {
    const made = prepare(method);
    const { rows: all, returned } = course(made.changes, method.bells, made.n);
    assert.ok(returned, method.name);
    assert.equal(all.length - 1, method.changes, `${method.name} changes`);
    assert.equal(firstRepeat(all), null, `${method.name} is true`);
    const first = leadHeads(all, made.lead)[0];
    if (method.head) assert.equal(name(first, method.bells), method.head, `${method.name} lead head`);
    // a cover stays where it is
    if (made.n > method.bells) assert.ok(all.every((row) => row[made.n - 1] === made.n));
  }
});

test("a lead of each method is as long as ringers know it", () => {
  const lengths = {
    "plain-hunt-five": 2,
    "plain-bob-doubles": 10,
    "grandsire-doubles": 10,
    "stedman-doubles": 12,
    "plain-hunt-six": 2,
    "plain-bob-minor": 12,
    "kent-treble-bob-minor": 24,
    "oxford-treble-bob-minor": 24,
    "st-clements-college-bob-minor": 12,
    "double-oxford-bob-minor": 12,
    "cambridge-surprise-minor": 24,
    "plain-bob-triples": 14,
    "grandsire-triples": 14,
    "stedman-triples": 12,
    "plain-bob-major": 16,
    "cambridge-surprise-major": 32,
  };
  for (const method of METHODS) assert.equal(prepare(method).lead, lengths[method.id], method.name);
});

test("the default is a method that the page offers", () => {
  assert.equal(find(DEFAULT_ID).name, "Plain Bob Minor");
  assert.equal(METHODS.length, 16);
});

const extent = (id) => rows(prepare(find(id), true));

test("Plain Bob Doubles in its extent rings every row once and ends in rounds", () => {
  const { rows: all } = extent("plain-bob-doubles");
  assert.equal(all.length - 1, 120);
  assert.equal(EXTENTS["plain-bob-doubles"].calling, "pppbpppbpppb");
  // the cover is the 6th bell
  assert.ok(all.every((row) => row[5] === 6));
  const seen = new Set(all.slice(1).map((row) => row.join("")));
  assert.equal(seen.size, 120);
  assert.deepEqual(all[120], rounds(6));
  assert.equal(firstRepeat(all), null);
});

test("Plain Bob Minor in its extent rings all 720 rows once and ends in rounds", () => {
  const { rows: all, calls } = extent("plain-bob-minor");
  assert.equal(all.length - 1, 720);
  assert.equal(new Set(all.slice(1).map((row) => row.join(""))).size, 720);
  assert.deepEqual(all[720], rounds(6));
  assert.equal(calls, "bpppbbppppbpppbbppppbpppbbpppsbpppbbppppbpppbbppppbpppbbppps");
  assert.equal(calls.length, 60);
});

test("the calling of the 720 never alters the work of the tenor", () => {
  const { rows: all } = extent("plain-bob-minor");
  const places = (list) => list.map((row) => row.indexOf(6) + 1);
  const tenor = places(all);
  // the places of the tenor are those of the plain course, round and round
  const plain = places(rows(prepare(find("plain-bob-minor"))).rows);
  assert.equal(plain.length - 1, 60);
  tenor.forEach((place, r) => assert.equal(place, plain[r % 60], `row ${r}`));
});

test("a plain course through extent methods is the plain calling", () => {
  const plain = rows(prepare(find("plain-bob-doubles")));
  assert.equal(plain.rows.length - 1, 40);
  assert.deepEqual(plain.rows[40], rounds(6));
});

test("notation of every method is read, and mirrored parts are taken backwards", () => {
  const parsed = parse("&-16-16-16,12", 6);
  assert.ok(parsed.ok);
  assert.equal(parsed.changes.length, 12);
  assert.deepEqual(parsed.changes[0], []);
  assert.deepEqual(parsed.changes[1], [0, 5]);
  assert.deepEqual(parsed.changes[10], []);
  assert.deepEqual(parsed.changes[11], [0, 1]);
  const doubles = parse("&5.1.5.1.5,125", 5);
  assert.deepEqual(doubles.changes.map((c) => c.map((p) => p + 1).join("")), ["5", "1", "5", "1", "5", "1", "5", "1", "5", "125"]);
  assert.equal(doubles.changes.length, 10);
});

test("places 0, E and T are the 10th, 11th and 12th", () => {
  const ten = parse("&-10-10,12", 10);
  assert.ok(ten.ok);
  assert.deepEqual(ten.changes[1], [0, 9]);
  assert.deepEqual(parse("1T", 12).changes, [[0, 11]]);
  assert.deepEqual(parse("12ET", 12).changes, [[0, 1, 10, 11]]);
  assert.deepEqual(parse("1E", 12).ok, false);
  assert.deepEqual(parse("T", 12).ok, false);
  assert.match(parse("1TE", 12).message, /out of order/);
  assert.match(parse("E", 10).message, /higher than the 10 bells/);
});

test("notation that cannot be read is refused with the reason and the place", () => {
  const unknown = parse("&-16x,12", 6);
  assert.equal(unknown.ok, false);
  assert.match(unknown.message, /'x' is not part of place notation/);
  assert.equal(unknown.at, 4);

  const high = parse("-17", 6);
  assert.match(high.message, /Place 7 is higher than the 6 bells/);
  assert.equal(high.at, 2);

  const order = parse("-61", 6);
  assert.match(order.message, /out of order/);
  assert.equal(order.at, 2);

  const same = parse("-11", 6);
  assert.match(same.message, /out of order/);

  const odd = parse("-1", 6);
  assert.match(odd.message, /odd number of bells/);
  assert.equal(odd.at, 1);
  assert.match(parse("5", 6).message, /odd number of bells/);
  assert.match(parse("-", 5).message, /odd number of bells/);

  for (const text of ["", "&", ",12", "12,", "12,,12", "&,12"]) {
    assert.match(parse(text, 6).message, /no changes/, JSON.stringify(text));
  }
  for (const text of ["-.", "1..2", ".1", "16."]) {
    assert.match(parse(text, 6).message, /'\.'/, JSON.stringify(text));
  }
  assert.equal(parse("-.16", 6).ok, true);
});

test("a course that repeats a row before rounds is not true, with the first repeat", () => {
  const parsed = parse("5.1.5", 5);
  assert.ok(parsed.ok);
  const { rows: all, returned } = course(parsed.changes, 5);
  assert.ok(returned);
  const repeat = firstRepeat(all);
  assert.deepEqual([repeat.first, repeat.second], [2, 4]);
  assert.equal(rowName(repeat.row), "24153");
  assert.equal(
    falseText(repeat, 5),
    "Row 24153 comes twice, as rows 2 and 4, so this is not a true method. You can still ring it.",
  );
  const bob = parse("&5.1.5.1.5,125", 5);
  assert.equal(firstRepeat(course(bob.changes, 5, 6).rows), null);
});

test("a course is followed for at most 5040 changes", () => {
  assert.equal(LIMIT, 5040);
  const parsed = parse("&-18-18-18-18,12", 8);
  const cut = course(parsed.changes, 8, 8, 100);
  assert.equal(cut.rows.length - 1, 100);
  assert.equal(cut.returned, false);
  const whole = course(parsed.changes, 8);
  assert.equal(whole.rows.length - 1, 112);
  assert.equal(whole.returned, true);
});
