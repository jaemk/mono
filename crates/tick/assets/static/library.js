// What a signed in account keeps on the main page (spec/tick-accounts.md):
// settings saved as they change, the watches panel with its timings, and,
// for an account allowed them, uploaded recordings.
//
// `createLibrary(win, tick, account)` takes the window, the page from
// app.js, and the account from account.js, so tests can drive it under
// jsdom; a browser starts it at the bottom of this file.
(function (root) {
  "use strict";

  const API = "/tick/api";
  const NEW = "new";
  const POSITIONS = {
    DU: "dial up",
    DD: "dial down",
    CU: "crown up",
    CD: "crown down",
    CL: "crown left",
    CR: "crown right",
  };

  const signed = (v) => (Math.abs(v) < 0.05 ? "0.0" : (v > 0 ? "+" : "-") + Math.abs(v).toFixed(1));

  /** Mean rate and beat error, and the fastest less the slowest rate. */
  function stats(rows) {
    const rates = rows.map((r) => r.rate);
    return {
      rate: rates.reduce((a, b) => a + b, 0) / rows.length,
      beatError: rows.reduce((a, r) => a + r.beatError, 0) / rows.length,
      delta: Math.max(...rates) - Math.min(...rates),
    };
  }

  /** A timing's day and time, as the browser writes them. */
  function when(iso) {
    const d = new Date(iso);
    const p = (v) => String(v).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function createLibrary(win, tick, account) {
    const doc = win.document;
    const $ = (id) => doc.getElementById(id);
    const api = account.api;
    let me = null;
    let watches = [];
    let timings = [];
    let recordings = [];
    // the picked watch's id, NEW for a new one, or null with none yet
    let picked = null;
    let uploading = false;

    const note = (text) => ($("watch-note").textContent = text);

    // -------------------------------------------------------------------
    // settings (TACCT-18)
    // -------------------------------------------------------------------

    async function saveSettings(settings) {
      try {
        await api("POST", `${API}/settings`, { settings });
      } catch {
        // kept in this browser either way; the next change tries again
      }
    }

    // -------------------------------------------------------------------
    // watches and timings (TACCT-19, TACCT-20, TACCT-25)
    // -------------------------------------------------------------------

    function renderPick() {
      const opts = watches.map((w) => {
        const o = doc.createElement("option");
        o.value = String(w.id);
        o.textContent = w.timings ? `${w.name} (${w.timings})` : w.name;
        return o;
      });
      const fresh = doc.createElement("option");
      fresh.value = NEW;
      fresh.textContent = "new watch...";
      $("watch-pick").replaceChildren(...opts, fresh);
      if (picked === null || (picked !== NEW && !watches.some((w) => w.id === picked))) {
        picked = watches.length ? watches[0].id : NEW;
      }
      $("watch-pick").value = String(picked);
      $("watch-name").hidden = picked !== NEW;
      $("watch-manage").hidden = picked === NEW;
      renderSave();
    }

    function renderSave() {
      const rows = tick.positions().length;
      $("watch-save").disabled = !rows;
      $("watch-save").title = rows ? "save the positions table under this watch" : "save a position first";
    }

    function renderTimings() {
      const body = $("timings-body");
      if (picked === NEW || !timings.length) {
        const tr = doc.createElement("tr");
        const td = doc.createElement("td");
        td.colSpan = 7;
        td.className = "empty";
        td.textContent = picked === NEW ? "name the watch, then save the positions table under it" : "no timings saved yet";
        tr.append(td);
        body.replaceChildren(tr);
        return;
      }
      body.replaceChildren(
        ...timings.map((t) => {
          const s = stats(t.positions);
          const tr = doc.createElement("tr");
          const cell = (text, title) => {
            const td = doc.createElement("td");
            td.textContent = text;
            if (title) td.title = title;
            return td;
          };
          const th = doc.createElement("th");
          th.textContent = when(t.taken);
          const buttons = doc.createElement("td");
          const load = doc.createElement("button");
          load.className = "remove";
          load.textContent = "load";
          load.title = "put these positions back in the table";
          load.addEventListener("click", () => loadTiming(t));
          const del = doc.createElement("button");
          del.className = "remove";
          del.textContent = "delete";
          del.addEventListener("click", () => deleteTiming(t));
          buttons.append(load, " ", del);
          tr.append(
            th,
            cell(
              t.positions.map((r) => r.pos).join(" "),
              t.positions.map((r) => `${POSITIONS[r.pos]} ${signed(r.rate)} s/d, ${r.beatError.toFixed(1)} ms`).join("\n"),
            ),
            cell(signed(s.rate)),
            cell(s.beatError.toFixed(1)),
            cell(s.delta.toFixed(1)),
            cell(t.note),
            buttons,
          );
          return tr;
        }),
      );
    }

    async function loadWatches() {
      const r = await api("GET", `${API}/watches`);
      watches = r.watches;
      renderPick();
      await loadTimings();
    }

    async function loadTimings() {
      timings = picked === NEW ? [] : (await api("GET", `${API}/watches/${picked}/timings`)).timings;
      renderTimings();
    }

    async function onPick() {
      const v = $("watch-pick").value;
      picked = v === NEW ? NEW : Number(v);
      note("");
      renderPick();
      // an upload goes under the picked watch
      renderUpload();
      try {
        await loadTimings();
      } catch (err) {
        note(err.message);
      }
    }

    /** Save the positions table under the picked watch, made first if new. */
    async function saveTiming() {
      const positions = tick.positions();
      if (!positions.length) return;
      $("watch-save").disabled = true;
      try {
        if (picked === NEW) {
          const w = await api("POST", `${API}/watches`, { name: $("watch-name").value });
          picked = w.id;
          $("watch-name").value = "";
        }
        await api("POST", `${API}/watches/${picked}/timings`, { positions, note: $("timing-note").value });
        $("timing-note").value = "";
        await loadWatches();
        const w = watches.find((x) => x.id === picked);
        note(`saved ${positions.length === 1 ? "1 position" : `${positions.length} positions`} to ${w.name}`);
      } catch (err) {
        note(err.message);
      }
      renderSave();
    }

    function loadTiming(t) {
      tick.setPositions(t.positions);
      note(`loaded the timing from ${when(t.taken)} into the positions table`);
    }

    async function deleteTiming(t) {
      if (!win.confirm(`delete the timing from ${when(t.taken)}?`)) return;
      try {
        await api("POST", `${API}/timings/${t.id}/delete`);
        await loadWatches();
        note("timing deleted");
      } catch (err) {
        note(err.message);
      }
    }

    async function renameWatch() {
      const w = watches.find((x) => x.id === picked);
      const name = win.prompt("rename the watch", w.name);
      if (name === null || name === w.name) return;
      try {
        await api("POST", `${API}/watches/${w.id}`, { name });
        await loadWatches();
        note(`renamed to ${name.trim()}`);
      } catch (err) {
        note(err.message);
      }
    }

    async function deleteWatch() {
      const w = watches.find((x) => x.id === picked);
      const count = `${w.timings} timing${w.timings === 1 ? "" : "s"}`;
      if (!win.confirm(`delete ${w.name} and its ${count}? its recordings stay.`)) return;
      try {
        await api("POST", `${API}/watches/${w.id}/delete`);
        picked = null;
        await loadWatches();
        await loadRecordings();
        note(`${w.name} deleted`);
      } catch (err) {
        note(err.message);
      }
    }

    // -------------------------------------------------------------------
    // recordings (TACCT-21, TACCT-22, TACCT-26)
    // -------------------------------------------------------------------

    const recNote = (text) => ($("recordings-note").textContent = text);

    function renderUpload() {
      const rec = tick.recording();
      $("upload").hidden = !(me && me.recordings && rec);
      $("upload").disabled = uploading;
      const w = watches.find((x) => x.id === picked);
      $("upload").title = w ? `upload the recording to your account, under ${w.name}` : "upload the recording to your account";
    }

    function renderRecordings() {
      $("recordings-panel").hidden = !(me && me.recordings);
      const body = $("recordings-body");
      if (!recordings.length) {
        const tr = doc.createElement("tr");
        const td = doc.createElement("td");
        td.colSpan = 5;
        td.className = "empty";
        td.textContent = "no recordings uploaded yet: record 30 s, then upload it";
        tr.append(td);
        body.replaceChildren(tr);
        return;
      }
      body.replaceChildren(
        ...recordings.map((r) => {
          const tr = doc.createElement("tr");
          const cell = (text) => {
            const td = doc.createElement("td");
            td.textContent = text;
            return td;
          };
          const th = doc.createElement("th");
          th.textContent = r.name;
          th.title = `uploaded ${when(r.created)}`;
          const w = watches.find((x) => x.id === r.watch);
          const buttons = doc.createElement("td");
          const analyze = doc.createElement("button");
          analyze.className = "remove";
          analyze.textContent = "analyze";
          analyze.addEventListener("click", () => analyzeRecording(r));
          const download = doc.createElement("a");
          download.className = "button remove";
          download.textContent = "download";
          download.href = `${API}/recordings/${r.id}`;
          download.setAttribute("download", r.name);
          const del = doc.createElement("button");
          del.className = "remove";
          del.textContent = "delete";
          del.addEventListener("click", () => deleteRecording(r));
          buttons.append(analyze, " ", download, " ", del);
          tr.append(
            th,
            cell(w ? w.name : ""),
            cell(`${r.secs.toFixed(1)} s`),
            cell(`${(r.bytes / 1e6).toFixed(1)} MB`),
            buttons,
          );
          return tr;
        }),
      );
    }

    async function loadRecordings() {
      if (!me.recordings) return;
      recordings = (await api("GET", `${API}/recordings`)).recordings;
      renderRecordings();
    }

    async function upload() {
      const rec = tick.recording();
      if (!rec || uploading) return;
      uploading = true;
      renderUpload();
      const q = new win.URLSearchParams({ name: rec.name });
      if (typeof picked === "number") q.set("watch", String(picked));
      try {
        const resp = await win.fetch(`${API}/recordings?${q}`, {
          method: "POST",
          headers: { "content-type": "audio/wav" },
          body: new win.Blob([rec.bytes], { type: "audio/wav" }),
          credentials: "same-origin",
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(data.message || `upload failed (${resp.status})`);
        await loadRecordings();
        recNote(`uploaded ${data.name}`);
      } catch (err) {
        recNote(err.message);
      }
      uploading = false;
      renderUpload();
    }

    /** Fetch an uploaded recording and analyze it as a dropped file (TICK-25). */
    async function analyzeRecording(r) {
      recNote(`fetching ${r.name}...`);
      try {
        const resp = await win.fetch(`${API}/recordings/${r.id}`, { credentials: "same-origin" });
        if (!resp.ok) throw new Error(`could not fetch ${r.name} (${resp.status})`);
        const bytes = await resp.arrayBuffer();
        recNote("");
        await tick.analyzeFile({ name: r.name, arrayBuffer: () => Promise.resolve(bytes) });
      } catch (err) {
        recNote(err.message);
      }
    }

    async function deleteRecording(r) {
      if (!win.confirm(`delete ${r.name} for good?`)) return;
      try {
        await api("POST", `${API}/recordings/${r.id}/delete`);
        await loadRecordings();
        recNote(`${r.name} deleted`);
      } catch (err) {
        recNote(err.message);
      }
    }

    // -------------------------------------------------------------------
    // wiring
    // -------------------------------------------------------------------

    /** Show what the account keeps; signed out, nothing changes. */
    async function start(signedIn) {
      me = signedIn;
      if (!me) return;
      // the account's settings win; one with none yet takes this browser's
      if (me.settings) tick.applySettings(me.settings);
      else saveSettings(tick.state().settings);
      tick.on("settings", saveSettings);
      tick.on("positions", renderSave);
      tick.on("recording", renderUpload);
      $("watches-panel").hidden = false;
      $("watch-pick").addEventListener("change", onPick);
      $("watch-save").addEventListener("click", saveTiming);
      $("watch-rename").addEventListener("click", renameWatch);
      $("watch-delete").addEventListener("click", deleteWatch);
      $("upload").addEventListener("click", upload);
      try {
        await loadWatches();
        await loadRecordings();
      } catch (err) {
        note(err.message);
      }
      renderUpload();
    }

    return {
      start,
      // for tests
      state: () => ({ me, watches, timings, recordings, picked }),
    };
  }

  if (typeof module === "object" && module.exports) {
    module.exports = { createLibrary, stats, when };
  } else {
    const account = root.TickAccount.createAccount(root);
    const library = createLibrary(root, root.tickApp, account);
    account.start();
    account.load().then((me) => library.start(me));
  }
})(typeof window === "undefined" ? globalThis : window);
