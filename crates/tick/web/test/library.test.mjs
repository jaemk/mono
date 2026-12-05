// What a signed in account keeps, under jsdom (spec/tick-accounts.md
// TACCT-18 and TACCT-25 to TACCT-26): settings, the watches panel with its
// timings, and uploaded recordings, against an in-memory api.
import { test } from "node:test";
import assert from "node:assert/strict";
import { boot, fakeApi, fakeAudio, settle, D, L } from "../helpers.mjs";

const rows = (tbody) => [...tbody.querySelectorAll("tr")].map((tr) => [...tr.children].map((c) => c.textContent));
const posts = (api, path) => api.calls.filter((c) => c.method === "POST" && c.path === path);

const TABLE = [
  { pos: "DU", rate: 4.2, beatError: 0.3, bph: 28800 },
  { pos: "CD", rate: -1.8, beatError: 0.5, bph: 28800 },
];

/** A page signed in as ada, with `table` in its positions; `seed` fills the api first. */
async function signedIn({ recordings = false, settings, table = TABLE, storage, seed } = {}) {
  const api = fakeApi({ me: "ada", recordings });
  if (settings) api.db.me.settings = settings;
  if (seed) seed(api.db);
  const p = boot({ api, storage });
  await p.ready;
  if (table) p.app.setPositions(table);
  return { p, api };
}

test("timing stats and dates", () => {
  const s = L.stats(TABLE);
  assert.ok(Math.abs(s.rate - 1.2) < 1e-9);
  assert.ok(Math.abs(s.beatError - 0.4) < 1e-9);
  assert.ok(Math.abs(s.delta - 6) < 1e-9);
  assert.equal(L.when(new Date(2026, 0, 2, 3, 4).toISOString()), "2026-01-02 03:04");
});

test("an account's settings apply at sign in and each change is saved (TACCT-18)", async () => {
  const saved = { bph: 21600, average: 30, span: 300, correction: 2.5, sensitivity: "high", target: "cosc" };
  const { p, api } = await signedIn({ settings: saved, storage: JSON.stringify({ average: 4 }) });
  assert.equal(p.$("set-bph").value, "21600");
  assert.equal(p.$("set-average").value, "30");
  assert.equal(p.$("set-span").value, "300");
  assert.equal(p.$("set-correction").value, "2.5");
  assert.equal(p.$("set-sensitivity").value, "high");
  assert.equal(p.$("set-target").value, "cosc");
  assert.deepEqual(JSON.parse(p.win.localStorage.getItem("tick.settings")), saved, "kept in the browser too");
  assert.deepEqual(posts(api, "/tick/api/settings"), [], "not sent straight back");

  p.change("set-average", "60");
  assert.deepEqual(posts(api, "/tick/api/settings").pop().body, { settings: { ...saved, average: 60 } });
  // a failed save is let go; the next change tries again
  api.fail["POST /tick/api/settings"] = { status: 500, json: { message: "database error" } };
  p.change("set-span", "30");
  await settle();
  delete api.fail["POST /tick/api/settings"];
  p.change("set-span", "60");
  assert.equal(posts(api, "/tick/api/settings").pop().body.settings.span, 60);
});

test("an account without settings takes this browser's", async () => {
  const { api } = await signedIn({ storage: JSON.stringify({ bph: 28800, correction: -1 }) });
  const sent = posts(api, "/tick/api/settings");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.settings.bph, 28800);
  assert.equal(sent[0].body.settings.correction, -1);
});

test("signed out, nothing is kept or sent", async () => {
  const api = fakeApi();
  const p = boot({ api });
  await p.ready;
  p.change("set-average", "30");
  assert.deepEqual(posts(api, "/tick/api/settings"), []);
  assert.equal(p.$("watches-panel").hidden, true);
  assert.equal(p.library.state().me, null);
});

test("the positions table saves to a new watch, then to the one picked (TACCT-25)", async () => {
  const { p, api } = await signedIn({ table: null });
  assert.equal(p.$("watches-panel").hidden, false);
  // no watches yet: name a new one
  assert.deepEqual([...p.$("watch-pick").options].map((o) => o.value), ["new"]);
  assert.equal(p.$("watch-name").hidden, false);
  assert.equal(p.$("watch-manage").hidden, true);
  assert.equal(p.$("watch-save").disabled, true, "nothing to save yet");
  assert.equal(p.$("watch-save").title, "save a position first");
  assert.deepEqual(rows(p.$("timings-body")), [["name the watch, then save the positions table under it"]]);
  p.app.setPositions(TABLE);
  assert.equal(p.$("watch-save").disabled, false);

  // a refused name says why and keeps the table
  api.fail["POST /tick/api/watches"] = { status: 400, json: { message: "a watch name is 1-40 characters" } };
  p.click("watch-save");
  await settle();
  assert.equal(p.$("watch-note").textContent, "a watch name is 1-40 characters");
  assert.equal(p.$("watch-save").disabled, false);
  delete api.fail["POST /tick/api/watches"];

  p.$("watch-name").value = "Seiko 5";
  p.$("timing-note").value = "fresh service";
  p.click("watch-save");
  await settle();
  await settle();
  assert.equal(p.$("watch-note").textContent, "saved 2 positions to Seiko 5");
  assert.equal(p.$("watch-name").value, "");
  assert.equal(p.$("timing-note").value, "");
  const sent = posts(api, "/tick/api/watches/10/timings")[0].body;
  assert.deepEqual(sent, { positions: TABLE, note: "fresh service" });
  assert.equal(p.$("watch-pick").value, "10");
  assert.equal(p.$("watch-pick").options[0].textContent, "Seiko 5 (1)");
  assert.equal(p.$("watch-name").hidden, true);
  assert.equal(p.$("watch-manage").hidden, false);
  const [row] = rows(p.$("timings-body"));
  assert.deepEqual(row.slice(1), ["DU CD", "+1.2", "0.4", "6.0", "fresh service", "load delete"]);
  assert.match(p.$("timings-body").querySelector("td").title, /^dial up \+4\.2 s\/d, 0\.3 ms\ncrown down -1\.8 s\/d, 0\.5 ms$/);

  // saved again, the picked watch gets a second timing, newest first
  p.app.setPositions([TABLE[0]]);
  p.click("watch-save");
  await settle();
  await settle();
  assert.equal(p.$("watch-note").textContent, "saved 1 position to Seiko 5");
  assert.equal(rows(p.$("timings-body")).length, 2);
  assert.equal(rows(p.$("timings-body"))[0][1], "DU");
  // a timing that can't be saved says why
  api.fail["POST /tick/api/watches/10/timings"] = { status: 409, json: { message: "a watch holds at most 500 timings" } };
  p.click("watch-save");
  await settle();
  assert.equal(p.$("watch-note").textContent, "a watch holds at most 500 timings");
  // a stale click with an empty table does nothing
  p.app.setPositions([]);
  assert.equal(p.$("watch-save").disabled, true);
  const before = api.calls.length;
  p.$("watch-save").disabled = false;
  p.click("watch-save");
  await settle();
  assert.equal(api.calls.length, before);
});

test("picking a watch shows its timings, and a timing loads back into the table", async () => {
  const { p, api } = await signedIn({
    seed: (db) => {
      db.watches.push({ id: 3, name: "omega", created: "" }, { id: 4, name: "Bulova", created: "" });
      db.timings.push({
        id: 5,
        watch: 3,
        taken: new Date(2026, 9, 1, 8, 0).toISOString(),
        note: "",
        positions: [{ pos: "CU", rate: -9, beatError: 2, bph: 21600 }],
      });
    },
  });
  assert.deepEqual([...p.$("watch-pick").options].map((o) => o.textContent), ["Bulova", "omega (1)", "new watch..."]);
  assert.deepEqual(rows(p.$("timings-body")), [["no timings saved yet"]]);
  p.change("watch-pick", "3");
  await settle();
  assert.deepEqual(rows(p.$("timings-body"))[0].slice(0, 5), ["2026-10-01 08:00", "CU", "-9.0", "2.0", "0.0"]);
  p.$("timings-body").querySelector("button").dispatchEvent(new p.win.MouseEvent("click"));
  assert.deepEqual(p.app.positions(), [{ pos: "CU", rate: -9, beatError: 2, bph: 21600 }]);
  assert.equal(p.$("watch-note").textContent, "loaded the timing from 2026-10-01 08:00 into the positions table");
  assert.equal(p.$("session-body").children.length, 1);
  // picking new watch asks for a name again
  p.change("watch-pick", "new");
  await settle();
  assert.equal(p.$("watch-name").hidden, false);
  assert.deepEqual(rows(p.$("timings-body")), [["name the watch, then save the positions table under it"]]);
  // a failed load says why
  api.fail["GET /tick/api/watches/4/timings"] = { status: 500, json: { message: "database error" } };
  p.change("watch-pick", "4");
  await settle();
  assert.equal(p.$("watch-note").textContent, "database error");
});

test("timings and watches are deleted after asking, and watches renamed", async () => {
  const { p, api } = await signedIn({
    seed: (db) => {
      db.watches.push({ id: 3, name: "omega", created: "" });
      db.timings.push({ id: 5, watch: 3, taken: new Date().toISOString(), note: "", positions: TABLE });
    },
  });
  const del = () => p.$("timings-body").querySelectorAll("button")[1].dispatchEvent(new p.win.MouseEvent("click"));
  p.nav.confirms.push(false);
  del();
  await settle();
  assert.equal(api.db.timings.length, 1);
  api.fail["POST /tick/api/timings/5/delete"] = { status: 500, json: { message: "database error" } };
  del();
  await settle();
  assert.equal(p.$("watch-note").textContent, "database error");
  delete api.fail["POST /tick/api/timings/5/delete"];
  del();
  await settle();
  await settle();
  assert.equal(p.$("watch-note").textContent, "timing deleted");
  assert.deepEqual(rows(p.$("timings-body")), [["no timings saved yet"]]);

  // rename: cancelled, unchanged, refused, then done
  p.nav.prompts.push(null, "omega", "Seiko", "  Omega SMP ");
  for (let i = 0; i < 2; i++) {
    p.click("watch-rename");
    await settle();
  }
  assert.deepEqual(posts(api, "/tick/api/watches/3"), []);
  api.fail["POST /tick/api/watches/3"] = { status: 409, json: { message: "you already have a watch with that name" } };
  p.click("watch-rename");
  await settle();
  assert.equal(p.$("watch-note").textContent, "you already have a watch with that name");
  delete api.fail["POST /tick/api/watches/3"];
  p.click("watch-rename");
  await settle();
  await settle();
  assert.equal(p.$("watch-note").textContent, "renamed to Omega SMP");
  assert.equal(p.$("watch-pick").options[0].textContent, "Omega SMP");

  // delete: asked first, refused, then gone
  p.nav.confirms.push(false);
  p.click("watch-delete");
  await settle();
  assert.equal(api.db.watches.length, 1);
  api.fail["POST /tick/api/watches/3/delete"] = { status: 500, json: { message: "database error" } };
  p.click("watch-delete");
  await settle();
  assert.equal(p.$("watch-note").textContent, "database error");
  delete api.fail["POST /tick/api/watches/3/delete"];
  p.click("watch-delete");
  await settle();
  await settle();
  assert.equal(p.$("watch-note").textContent, "Omega SMP deleted");
  assert.deepEqual([...p.$("watch-pick").options].map((o) => o.value), ["new"]);
});

test("a failed first load says why", async () => {
  const api = fakeApi({ me: "ada" });
  api.fail["GET /tick/api/watches"] = { status: 500, json: { message: "database error" } };
  const p = boot({ api });
  await p.ready;
  assert.equal(p.$("watch-note").textContent, "database error");
});

/** Record 30 s of a watch so the save link (and upload) appear. */
async function record(p) {
  p.win.URL.createObjectURL = () => "blob:test/1";
  p.win.URL.revokeObjectURL = () => {};
  const audio = fakeAudio(p.win);
  await p.app.record();
  audio.play({ bph: 28800, amp: 0.05 }, 31);
  p.flush();
  assert.equal(p.$("save").hidden, false);
}

test("without the allowance there is no recordings panel or upload (TACCT-26)", async () => {
  const { p, api } = await signedIn({ recordings: false });
  assert.equal(p.$("recordings-panel").hidden, true);
  await record(p);
  assert.equal(p.$("upload").hidden, true);
  assert.equal(api.calls.some((c) => c.path === "/tick/api/recordings"), false);
});

test("an allowed account uploads a finished recording under the picked watch (TACCT-26)", async () => {
  const { p, api } = await signedIn({
    recordings: true,
    seed: (db) => db.watches.push({ id: 3, name: "omega", created: "" }),
  });
  assert.equal(p.$("recordings-panel").hidden, false);
  assert.deepEqual(rows(p.$("recordings-body")), [["no recordings uploaded yet: record 30 s, then upload it"]]);
  assert.equal(p.$("upload").hidden, true, "nothing recorded yet");
  await record(p);
  assert.equal(p.$("upload").hidden, false);
  assert.equal(p.$("upload").title, "upload the recording to your account, under omega");
  const name = p.app.recording().name;
  p.click("upload");
  assert.equal(p.$("upload").disabled, true, "one upload at a time");
  p.click("upload");
  await settle();
  await settle();
  const sent = api.calls.filter((c) => c.method === "POST" && c.path === "/tick/api/recordings");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].query, `?name=${encodeURIComponent(name).replace(/%20/g, "+")}&watch=3`);
  assert.equal(sent[0].body.size, p.app.recording().bytes.length);
  assert.equal(p.$("recordings-note").textContent, `uploaded ${name}`);
  assert.equal(p.$("upload").disabled, false);
  const [row] = rows(p.$("recordings-body"));
  assert.deepEqual(row, [name, "omega", "30.0 s", "5.8 MB", "analyze download delete"]);
  const link = p.$("recordings-body").querySelector("a");
  assert.equal(link.getAttribute("href"), "/tick/api/recordings/10");
  assert.equal(link.getAttribute("download"), name);

  // a refusal says why, a bare failure says it failed
  api.fail["POST /tick/api/recordings"] = { status: 403, json: { message: "recording uploads are not enabled for this account" } };
  p.click("upload");
  await settle();
  assert.equal(p.$("recordings-note").textContent, "recording uploads are not enabled for this account");
  api.fail["POST /tick/api/recordings"] = { status: 502 };
  p.click("upload");
  await settle();
  assert.equal(p.$("recordings-note").textContent, "upload failed (502)");

  // with new watch picked, the upload is under no watch
  delete api.fail["POST /tick/api/recordings"];
  p.change("watch-pick", "new");
  await settle();
  assert.equal(p.$("upload").title, "upload the recording to your account");
  p.click("upload");
  await settle();
  await settle();
  assert.doesNotMatch(api.calls.filter((c) => c.path === "/tick/api/recordings").pop().query, /watch/);

  // a new recording starting clears the old one's upload
  const audio = fakeAudio(p.win);
  await p.app.record();
  assert.equal(p.$("upload").hidden, true);
  assert.equal(p.app.recording(), null);
  audio.play({ bph: 28800, amp: 0.05 }, 1);
});

test("an uploaded recording is analyzed, and deleted after asking", async () => {
  const created = new Date().toISOString();
  const { p, api } = await signedIn({
    recordings: true,
    seed: (db) => {
      db.watches.push({ id: 3, name: "omega", created: "" });
      db.recordings.push(
        { id: 8, name: "r.wav", bytes: 1, secs: 1, sample_rate: 48000, watch: 3, created },
        { id: 7, name: "tick-old.wav", bytes: 5760058, secs: 30, sample_rate: 48000, watch: null, created },
      );
    },
  });
  assert.deepEqual(rows(p.$("recordings-body"))[0].slice(0, 4), ["tick-old.wav", "", "30.0 s", "5.8 MB"]);
  const data = D.synth({ sampleRate: 48000, bph: 28800 }).next(10 * 48000);
  p.win.OfflineAudioContext = class {
    decodeAudioData() {
      return Promise.resolve({ sampleRate: 48000, length: data.length, numberOfChannels: 1, getChannelData: () => data });
    }
  };
  const button = (label) => [...p.$("recordings-body").querySelectorAll("button")].find((b) => b.textContent === label);
  button("analyze").dispatchEvent(new p.win.MouseEvent("click"));
  assert.equal(p.$("recordings-note").textContent, "fetching tick-old.wav...");
  await settle();
  await settle();
  assert.equal(p.$("recordings-note").textContent, "");
  assert.equal(p.$("status").textContent, "analyzed");
  assert.match(p.$("rate-label").textContent, /of tick-old\.wav$/);
  api.fail["GET /tick/api/recordings/7"] = { status: 404, json: {} };
  button("analyze").dispatchEvent(new p.win.MouseEvent("click"));
  await settle();
  assert.equal(p.$("recordings-note").textContent, "could not fetch tick-old.wav (404)");
  delete api.fail["GET /tick/api/recordings/7"];

  p.nav.confirms.push(false);
  button("delete").dispatchEvent(new p.win.MouseEvent("click"));
  await settle();
  assert.equal(api.db.recordings.length, 2);
  api.fail["POST /tick/api/recordings/7/delete"] = { status: 500, json: { message: "database error" } };
  button("delete").dispatchEvent(new p.win.MouseEvent("click"));
  await settle();
  assert.equal(p.$("recordings-note").textContent, "database error");
  delete api.fail["POST /tick/api/recordings/7/delete"];
  button("delete").dispatchEvent(new p.win.MouseEvent("click"));
  await settle();
  await settle();
  assert.equal(p.$("recordings-note").textContent, "tick-old.wav deleted");
  assert.equal(api.db.recordings.length, 1);

  // a deleted watch's recordings stay, under no watch
  assert.equal(rows(p.$("recordings-body"))[0][1], "omega");
  p.click("watch-delete");
  await settle();
  await settle();
  await settle();
  assert.equal(rows(p.$("recordings-body"))[0][1], "");
});
