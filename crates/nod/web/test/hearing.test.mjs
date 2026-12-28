// What someone is notified of (NOD-88), and their quiet hours (NOD-51).
import { test } from "node:test";
import assert from "node:assert/strict";
import { JAMES, boot } from "../helpers.mjs";

const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const TOPIC = "POST /nod/api/hearing/topic";
const QUIET = "POST /nod/api/hearing/quiet";

/** Settings with a server that keeps what it's told about notifications. */
function settings(hearing = { quiet: null, muted: [] }, options = {}) {
  let h = hearing;
  return boot({ path: "/nod/settings", ...options, routes: {
    "GET /nod/api/hearing": () => [200, h],
    [TOPIC]: ({ topic, on }) => {
      const rest = h.muted.filter((m) => m !== topic);
      return [200, (h = { ...h, muted: on ? rest : [...rest, topic] })];
    },
    [QUIET]: ({ from, to, tz }) => [200, (h = { ...h, quiet: from ? { from, to, tz } : null })],
    ...options.routes,
  } });
}

const about = (p, id) => p.text(`#${id} summary small`);
const toggle = async (p, topic) => p.click(p.q(`[data-topic="${topic}"]`));

test("topics are turned off and on as they're tapped", async (t) => {
  const p = await settings();
  t.after(p.stop);
  assert.equal(p.qa("[data-topic]").length, 7);
  assert.ok(p.qa("[data-topic]").every((b) => b.checked));
  assert.equal(about(p, "topics"), "everything");
  // rules being edited above stay as they are
  p.$("rules-form").elements.ask_over.value = "25";
  await toggle(p, "comments");
  assert.deepEqual(p.last(TOPIC).body, { topic: "comments", on: false });
  assert.equal(about(p, "topics"), "all but comments");
  await toggle(p, "recap");
  assert.equal(about(p, "topics"), "all but comments and the monthly recap");
  await toggle(p, "answers");
  assert.equal(about(p, "topics"), "all but answers, comments, and the monthly recap");
  assert.equal(p.doc.activeElement, p.q('[data-topic="answers"]'));
  await toggle(p, "comments");
  assert.deepEqual(p.last(TOPIC).body, { topic: "comments", on: true });
  assert.equal(about(p, "topics"), "all but answers and the monthly recap");
  assert.equal(p.$("rules-form").elements.ask_over.value, "25");
});

test("a topic the server didn't save goes back to what it was", async (t) => {
  const p = await settings({ quiet: null, muted: ["recap"] }, { routes: { [TOPIC]: "offline" } });
  t.after(p.stop);
  await toggle(p, "comments");
  assert.match(p.toast(), /can't reach nod/);
  assert.equal(p.q('[data-topic="comments"]').checked, true);
  await toggle(p, "recap");
  assert.equal(p.q('[data-topic="recap"]').checked, false);
  assert.equal(about(p, "topics"), "all but the monthly recap");
});

test("with every topic off, the account's notices are said to come still", async (t) => {
  const muted = ["requests", "answers", "comments", "purchases", "reminders", "recap", "rules"];
  const p = await settings({ quiet: null, muted });
  t.after(p.stop);
  assert.equal(about(p, "topics"), "only what's about your account");
  assert.match(p.text("#topics"), /You always hear about your account/);
});

test("quiet hours are off until they're turned on", async (t) => {
  const p = await settings();
  t.after(p.stop);
  assert.equal(about(p, "quiet"), "off");
  assert.equal(p.callsTo(QUIET).length, 0);
  assert.throws(() => p.button("turn off", "#quiet"));
  assert.ok(p.button("turn on", "#quiet"));
});

test("quiet hours are set in this device's time zone, changed, and turned off", async (t) => {
  const p = await settings();
  t.after(p.stop);
  assert.equal(p.q('#quiet [name="from"]').value, "22:00");
  await p.type('#quiet [name="from"]', "21:30");
  await p.submit("#quiet form");
  assert.deepEqual(p.last(QUIET).body, { from: "21:30", to: "07:00", tz: HERE });
  assert.equal(p.toast(), "Quiet from 9:30 pm to 7 am.");
  assert.equal(about(p, "quiet"), "9:30 pm to 7 am");
  assert.equal(p.doc.activeElement, p.q("#quiet summary"));
  assert.equal(p.$("quiet-tz"), null);
  assert.equal(p.qa("[data-unsaved]").length, 0);

  await p.type('#quiet [name="to"]', "12:00");
  await p.submit("#quiet form");
  assert.equal(about(p, "quiet"), "9:30 pm to 12 pm");
  await p.click("turn off", "#quiet");
  assert.deepEqual(p.last(QUIET).body, {});
  assert.equal(p.toast(), "Quiet hours are off.");
  assert.equal(about(p, "quiet"), "off");
});

test("quiet hours need two times that differ", async (t) => {
  const p = await settings();
  t.after(p.stop);
  await p.type('#quiet [name="to"]', "");
  await p.submit("#quiet form");
  assert.equal(p.toast(), "Pick a time.");
  await p.type('#quiet [name="to"]', "22:00");
  await p.submit("#quiet form");
  assert.equal(p.toast(), "Pick an end that isn't the start.");
  assert.equal(p.q('#quiet [name="to"]').getAttribute("aria-invalid"), "true");
  assert.equal(p.callsTo(QUIET).length, 0);
});

test("quiet hours set elsewhere say which time zone they're in", async (t) => {
  const p = await settings({ quiet: { from: "00:00", to: "06:05", tz: "Pacific/Chatham" }, muted: [] });
  t.after(p.stop);
  assert.equal(about(p, "quiet"), "12 am to 6:05 am");
  assert.match(p.text("#quiet-tz"), /^These are times in Pacific\/Chatham\. Save to have them in /);
  await p.submit("#quiet form");
  assert.equal(p.last(QUIET).body.tz, HERE);
  assert.equal(p.$("quiet-tz"), null);
});

test("quiet hours that aren't saved aren't lost without asking", async (t) => {
  const p = await settings(undefined, { confirmAnswer: false });
  t.after(p.stop);
  await p.type('#quiet [name="from"]', "20:00");
  await p.click("back");
  assert.equal(p.confirms.at(-1), "Leave without saving your changes?");
  assert.equal(p.path(), "/nod/settings");
});

test("someone without a partner sets their notifications too", async (t) => {
  const p = await settings(undefined, { me: { ...JAMES, partner: null } });
  t.after(p.stop);
  await toggle(p, "recap");
  assert.equal(about(p, "topics"), "all but the monthly recap");
});

test("a server a deploy hasn't reached yet has none of this", async (t) => {
  const p = await boot({ path: "/nod/settings" });
  t.after(p.stop);
  assert.equal(p.$("hearing"), null);
  assert.ok(p.$("push"));
  // but one that can't be reached is said to be
  p.route("GET /nod/api/hearing", "offline");
  await p.app.go("/nod/settings");
  assert.match(p.text(), /can't reach nod/);
});
