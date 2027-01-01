// spotie's player: what Spotify is playing, a passage of it on repeat, and the
// listening history (spec/spotie.md).
//
// `createSpot(win)` takes the window (document, fetch, timers) so tests can
// drive it under jsdom; a browser starts it at the bottom of this file.
(function (root) {
  "use strict";

  const PLAYER = "https://api.spotify.com/v1/me/player";
  const SIGN_IN = "/spot/login?redirect=/spot";
  const POLL_MS = 5000;
  const CALL_MS = 10000;
  // an answer asked for this soon after a command may be from before it
  const SETTLE_MS = 1000;
  // the playhead moves about a third of a pixel in this time
  const TICK_MS = 100;
  const SKIP_MS = 5000;
  const MAX_PASSES = 10;
  // a new song starts with a passage this long, from where it is
  const PASSAGE_SECS = 10;
  const MIN_SECS = 2;
  // a passage that ends with the song jumps back this much early, or the next
  // song would have started
  const END_MARGIN_MS = 1000;
  // a jump takes effect once it got to Spotify, so while looping its answers
  // are this much behind, or less
  const DRIFT_MS = 1500;
  const HISTORY_DAYS = 14;
  const HISTORY_MS = 60000;
  const RECENT = 5;

  // what Spotify's reasons for refusing a command mean for the listener
  const REASONS = {
    PREMIUM_REQUIRED: "Spotify only lets Premium accounts do that from here.",
    NO_ACTIVE_DEVICE: "Nothing is playing. Start a song in Spotify first.",
    DEVICE_NOT_CONTROLLABLE: "This device can't be controlled from here.",
    REMOTE_CONTROL_DISALLOW: "This device can't be controlled from here.",
    CONTEXT_DISALLOW: "Spotify doesn't allow that with what is playing.",
  };

  const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
  const plays = (n) => `${n} ${n === 1 ? "play" : "plays"}`;

  /** Seconds as m:ss. */
  function clock(seconds) {
    const s = Math.max(0, Math.floor(seconds));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }

  /** Seconds from `1:11` or `71`, or null for anything else. */
  function parseClock(text) {
    const m = /^\s*(?:(\d{1,3}):)?(\d{1,5})\s*$/.exec(text);
    return m && Number(m[1] || 0) * 60 + Number(m[2]);
  }

  /** A passage in whole seconds, at least MIN_SECS long and inside the song. */
  function fit(start, end, total) {
    const from = clamp(Math.round(start), 0, Math.max(0, total - MIN_SECS));
    return { start: from, end: clamp(Math.round(end), from + MIN_SECS, Math.max(total, from + 1)) };
  }

  function hslToRgb(h, s, l) {
    const a = s * Math.min(l, 1 - l);
    return [0, 8, 4].map((n) => {
      const k = (n + h / 30) % 12;
      return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    });
  }

  function luminance(rgb) {
    const [r, g, b] = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  /**
   * The loop color for an album cover: the hue of its most colorful pixel, at a
   * lightness that button text reads on (4.5:1). Null for a cover without much
   * color. `pixels` is rgba bytes.
   */
  function accentOf(pixels, dark) {
    let best = { score: -1, h: 0, s: 0 };
    for (let i = 0; i < pixels.length; i += 4) {
      const [r, g, b] = [pixels[i] / 255, pixels[i + 1] / 255, pixels[i + 2] / 255];
      const max = Math.max(r, g, b);
      const d = max - Math.min(r, g, b);
      const l = max - d / 2;
      const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
      // near black and near white pixels look gray whatever their saturation
      const score = s * (1 - Math.abs(l - 0.5) * 1.6);
      if (score <= best.score) continue;
      let h = 0;
      if (d) h = max === r ? (g - b) / d : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      best = { score, h: (h * 60 + 360) % 360, s };
    }
    if (best.s < 0.25) return null;
    const s = Math.round(clamp(best.s, 0.5, 0.8) * 100);
    // the text on it: --on-loop in app.css
    const on = dark ? luminance([0x16 / 255, 0x13 / 255, 0x2a / 255]) : 1;
    let l = dark ? 60 : 50;
    // yellows have to go much darker than blues to get there
    for (; l > 10 && l < 90; l += dark ? 1 : -1) {
      const lum = luminance(hslToRgb(best.h, s / 100, l / 100));
      if ((Math.max(lum, on) + 0.05) / (Math.min(lum, on) + 0.05) >= 4.5) break;
    }
    return { h: Math.round(best.h), s, l };
  }

  /** The cover to show: the smallest that is sharp at its size here. */
  function coverOf(item) {
    const images = (item.album ? item.album.images : item.images) || [];
    const big = images.filter((i) => i.width >= 200).sort((a, b) => a.width - b.width);
    return (big[0] || images[0] || { url: "" }).url;
  }

  /** Who a song is by, or the show a podcast episode is from. */
  function creditOf(item) {
    if (item.artists) return item.artists.map((a) => a.name).join(", ");
    return item.show ? item.show.name : "";
  }

  class SignedOut extends Error {}
  /** An answer other than a success, with a message to show. */
  class Refused extends Error {}

  function createSpot(win) {
    const doc = win.document;
    const $ = (id) => doc.getElementById(id);
    const time = () => win.Date.now();
    const darkMode = win.matchMedia("(prefers-color-scheme: dark)");

    const el = {};
    for (const id of [
      "art", "at", "axis-from", "back", "band", "count", "day-note", "days", "device", "artists",
      "end", "end-here", "end-less", "end-more", "fwd", "handle-end", "handle-start", "loop-span",
      "loop-toggle", "minutes", "notice", "pips", "recent", "region", "save-note", "save-plays", "scrub",
      "songs", "start",
      "start-here", "start-less", "start-more", "title", "toggle", "top", "total",
    ]) el[id] = $(id);

    // what Spotify last said, and when, so the playhead can run between answers
    const song = { id: undefined, device: null, playing: false, progressMs: 0, durationMs: 0, at: 0 };
    // the part to loop, in seconds; null without a song
    let passage = null;
    const loop = { active: false, done: 0, timer: null };
    let signedOut = false;

    // ---- calls -----------------------------------------------------------

    const limit = () => (win.AbortSignal.timeout ? win.AbortSignal.timeout(CALL_MS) : undefined);

    /** Read from this site, or post `body` to it. It sends whoever isn't signed in to do that. */
    async function api(path, body) {
      const post = body && {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      };
      const res = await win.fetch(path, { credentials: "same-origin", redirect: "manual", signal: limit(), ...post });
      if (res.type === "opaqueredirect") throw new SignedOut();
      if (!res.ok) throw new Refused("Something went wrong here. Trying again in a moment.");
      return res.json();
    }

    // a promise of the Spotify token, shared by calls made at the same time
    let token = null;
    function getToken() {
      if (!token) {
        token = api("/spot/api/token").then((body) => body.token);
        token.catch(() => {
          token = null;
        });
      }
      return token;
    }

    // when Spotify takes calls again, after it said there were too many
    let heldUntil = 0;

    async function spotify(method, path, params, body) {
      const url = `${PLAYER}${path}?${new win.URLSearchParams(params)}`;
      const send = async () => {
        const headers = { Authorization: `Bearer ${await getToken()}` };
        if (body) headers["Content-Type"] = "application/json";
        return win.fetch(url, { method, headers, body: body && JSON.stringify(body), signal: limit() });
      };
      let res = await send();
      if (res.status === 401) {
        // it ran out early; the next one is fresh
        token = null;
        res = await send();
      }
      if (!res.ok) {
        if (res.status === 429) {
          heldUntil = time() + (Number(res.headers.get("retry-after")) || 30) * 1000;
          throw new Refused("Spotify is busy. Trying again in a moment.");
        }
        const { error = {} } = await res.json().catch(() => ({}));
        throw new Refused(REASONS[error.reason] || error.message || `Spotify answered ${res.status}.`);
      }
      // only reads carry data: a command may answer with an id that isn't json
      const text = method === "GET" ? await res.text() : "";
      return text ? JSON.parse(text) : null;
    }

    // ---- notices ---------------------------------------------------------

    // whose the notice on show is: "poll" ones go once Spotify answers again,
    // "press" ones once something that was pressed works
    let noticeFrom = null;
    function notify(text, from = null, isError = false) {
      noticeFrom = from;
      el.notice.hidden = !text;
      el.notice.textContent = text;
      el.notice.classList.toggle("error", isError);
    }

    function failed(e, from) {
      if (e instanceof SignedOut) {
        signedOut = true;
        notify("Your Spotify sign in ran out. ", "poll", true);
        const a = doc.createElement("a");
        a.href = SIGN_IN;
        a.textContent = "Sign in again";
        el.notice.append(a);
        return;
      }
      // a fetch that never got an answer says so in the browser's own words
      notify(e instanceof Refused ? e.message : "Can't reach Spotify. Trying again in a moment.", from, true);
    }

    // ---- commands --------------------------------------------------------

    function positionMs() {
      const ran = song.playing ? time() - song.at : 0;
      return clamp(song.progressMs + ran, 0, song.durationMs);
    }
    function moveTo(ms) {
      song.progressMs = ms;
      song.at = time();
    }

    // commands Spotify hasn't answered, and when the last answer had settled
    let out = 0;
    let settled = 0;

    /** Send a command. The page already shows what it will do. */
    async function command(path, params = {}, { body, device = song.device } = {}) {
      out += 1;
      try {
        const id = device && device.id;
        await spotify("PUT", path, id ? { ...params, device_id: id } : params, body);
        settled = time() + SETTLE_MS;
      } catch (e) {
        // it didn't happen, so the next answer is right
        settled = 0;
        throw e;
      } finally {
        out -= 1;
      }
    }

    function seek(ms) {
      moveTo(clamp(Math.round(ms), 0, song.durationMs));
      tick();
      scheduleBack();
      return command("/seek", { position_ms: song.progressMs });
    }

    function play() {
      moveTo(positionMs());
      song.playing = true;
      paintDevice();
      paintTransport();
      tick();
      scheduleBack();
      return command("/play");
    }

    function pause() {
      moveTo(positionMs());
      song.playing = false;
      paintDevice();
      paintTransport();
      tick();
      return command("/pause");
    }

    /** Do what was pressed, and say so when Spotify won't. */
    async function act(run) {
      try {
        await run();
        if (noticeFrom === "press") notify("");
      } catch (e) {
        failed(e, "press");
        poll();
      }
    }

    // the song that was picked from a list and whether Spotify took it, until
    // it says what is playing
    let starting = null;

    /** Where to play when nothing is: a device that has Spotify open. */
    async function idleDevice() {
      const { devices = [] } = (await spotify("GET", "/devices")) || {};
      const usable = devices.filter((d) => d.id && !d.is_restricted);
      if (!usable.length) throw new Refused("Spotify isn't open on any device. Open it, then pick the song again.");
      return usable.find((d) => d.is_active) || usable[0];
    }

    /** Play a song from a list, from its beginning. */
    async function startSong(uri) {
      if (starting && starting.uri === uri && !starting.sent) return;
      if (loop.active) stopLoop();
      const pick = { uri, sent: false };
      starting = pick;
      paintCurrent();
      let refused = false;
      await act(async () => {
        try {
          const device = song.device || (await idleDevice());
          // another one was picked meanwhile
          if (starting !== pick) return;
          await command("/play", {}, { body: { uris: [uri] }, device });
          pick.sent = true;
          // see it as soon as an answer counts
          win.clearTimeout(pollTimer);
          pollTimer = win.setTimeout(poll, SETTLE_MS + 100);
        } catch (e) {
          refused = true;
          if (starting === pick) starting = null;
          paintCurrent();
          throw e;
        }
      });
      // the lists are far below the notice on a phone
      if (refused) el.notice.scrollIntoView({ block: "center" });
    }

    // ---- now playing -----------------------------------------------------

    /** Take in what Spotify says is playing. */
    function update(body) {
      const item = (body && body.item) || null;
      // a local file has no id
      const id = item ? item.uri || item.id : null;
      const changed = id !== song.id;
      const counted = positionMs();
      const reported = item ? body.progress_ms || 0 : 0;
      song.id = id;
      song.device = (body && body.device) || null;
      song.playing = !!(body && body.is_playing);
      song.durationMs = item ? item.duration_ms : 0;
      // a loop goes by the count since its last jump, unless something else
      // moved the song
      const steady = loop.active && song.playing && !changed && Math.abs(reported - counted) < DRIFT_MS;
      if (!steady) moveTo(reported);
      if (changed) {
        paintSong(item, body);
        const from = Math.floor(song.progressMs / 1000);
        passage = item && fit(from, from + PASSAGE_SECS, Math.floor(song.durationMs / 1000));
        paintPassage();
      }
      if (loop.active) {
        if (!song.device) stopLoop("Stopped looping: nothing is playing.");
        else if (changed) stopLoop("Stopped looping: the song changed.");
        else if (!song.playing) stopLoop("Stopped looping: it was paused in Spotify.");
        else scheduleBack();
      }
      if (starting && starting.sent) starting = null;
      paintCurrent();
      paintDevice();
      paintTransport();
      tick();
    }

    /** Ask Spotify what is playing. Returns how long to wait to ask again. */
    async function refresh() {
      const asked = time();
      let body;
      try {
        body = await spotify("GET", "", { additional_types: "track,episode" });
      } catch (e) {
        failed(e, "poll");
        return POLL_MS;
      }
      // the history may have found out about the sign in meanwhile
      if (noticeFrom === "poll" && !signedOut) notify("");
      if (!out && asked >= settled) update(body);
      // soon after a song ends, the next one is there to show
      return passage && song.playing ? Math.min(POLL_MS, song.durationMs - positionMs() + 1000) : POLL_MS;
    }

    let asking = false;
    let pollTimer = null;
    // out of sight, only a loop needs to know what is playing
    const resting = () => signedOut || (doc.hidden && !loop.active);

    async function poll() {
      win.clearTimeout(pollTimer);
      if (asking || resting()) return;
      let wait = heldUntil - time();
      if (wait <= 0) {
        asking = true;
        wait = await refresh();
        asking = false;
        if (resting()) return;
      }
      if (!doc.hidden && time() - historyAt >= HISTORY_MS) history();
      pollTimer = win.setTimeout(poll, wait);
    }

    // ---- looping ---------------------------------------------------------

    /** Jump back once the passage ends, by where the song is now. */
    function scheduleBack() {
      win.clearTimeout(loop.timer);
      if (!loop.active || !song.playing) return;
      const end = Math.min(passage.end * 1000, song.durationMs - END_MARGIN_MS);
      // the position counts from when the last jump was sent, so its way to
      // Spotify isn't added to every pass
      loop.timer = win.setTimeout(pass, Math.max(0, end - positionMs()));
    }

    async function pass() {
      if (loop.done >= MAX_PASSES) {
        stopLoop();
        return;
      }
      loop.done += 1;
      paintLoop();
      try {
        await seek(passage.start * 1000);
        if (loop.active && !song.playing) await play();
      } catch (e) {
        stopLoop();
        failed(e, "press");
        poll();
      }
    }

    function startLoop() {
      loop.active = true;
      loop.done = 0;
      notify("");
      keepAwake();
      return pass();
    }

    function stopLoop(why = "") {
      loop.active = false;
      loop.done = 0;
      win.clearTimeout(loop.timer);
      letSleep();
      paintLoop();
      if (why) notify(why, "press");
    }

    // a phone that locks its screen would stop the jumps back
    let wake = null;
    async function keepAwake() {
      if (wake || !win.navigator.wakeLock) return;
      try {
        const lock = await win.navigator.wakeLock.request("screen");
        if (!loop.active || wake) {
          lock.release();
          return;
        }
        wake = lock;
        // the browser lets go when the tab is hidden
        lock.addEventListener("release", () => {
          if (wake === lock) wake = null;
        });
      } catch {
        // denied, for a low battery say: the screen may dim
      }
    }
    function letSleep() {
      const lock = wake;
      wake = null;
      if (lock) lock.release();
    }

    /** Move one end of the passage, up to the other. */
    function move(end, secs) {
      if (!passage) return;
      const total = Math.floor(song.durationMs / 1000);
      passage =
        end === "start"
          ? fit(Math.min(secs, passage.end - MIN_SECS), passage.end, total)
          : fit(passage.start, secs, total);
      paintPassage();
      scheduleBack();
    }

    /** Put one end where the song is now, taking the other along if it's passed. */
    function here(end) {
      const total = Math.floor(song.durationMs / 1000);
      const secs = positionMs() / 1000;
      const length = passage.end - passage.start;
      if (end === "start") {
        const start = Math.floor(secs);
        passage = fit(start, start + MIN_SECS <= passage.end ? passage.end : start + length, total);
      } else {
        const stop = Math.ceil(secs);
        passage = fit(stop - MIN_SECS >= passage.start ? passage.start : stop - length, stop, total);
      }
      paintPassage();
      scheduleBack();
    }

    // ---- painting --------------------------------------------------------

    const pct = (ms) => `${song.durationMs ? (ms / song.durationMs) * 100 : 0}%`;

    function paintSong(item, body) {
      const ad = body && body.currently_playing_type === "ad";
      el.title.textContent = item ? item.name : ad ? "An ad" : "Nothing playing";
      el.artists.textContent = item
        ? creditOf(item)
        : ad
          ? "The next song shows up here."
          : "Start a song in Spotify on any device and it shows up here.";
      doc.title = item ? `${item.name} - spotie` : "spotie";
      const url = item ? coverOf(item) : "";
      el.art.hidden = !url;
      if (url) el.art.src = url;
      else el.art.removeAttribute("src");
      el.art.alt = item && item.album ? `Cover of ${item.album.name}` : "";
      if (!url) paintAccent();

      el.minutes.replaceChildren();
      const step = song.durationMs > 5400000 ? 900000 : song.durationMs > 900000 ? 300000 : 60000;
      for (let ms = step; ms < song.durationMs; ms += step) {
        const mark = doc.createElement("div");
        mark.className = "minute";
        mark.style.left = pct(ms);
        el.minutes.append(mark);
      }
    }

    /** Take the loop color from the cover, or go back to the page's own. */
    function paintAccent() {
      let color = null;
      if (!el.art.hidden) {
        try {
          const canvas = doc.createElement("canvas");
          canvas.width = canvas.height = 24;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(el.art, 0, 0, 24, 24);
          color = accentOf(ctx.getImageData(0, 0, 24, 24).data, darkMode.matches);
        } catch {
          // a cover served without cors can be shown, but not read
        }
      }
      const { style } = doc.documentElement;
      for (const [name, alpha] of [["--loop", ""], ["--loop-wash", " / 0.26"]]) {
        if (color) style.setProperty(name, `hsl(${color.h} ${color.s}% ${color.l}%${alpha})`);
        else style.removeProperty(name);
      }
    }

    function paintDevice() {
      el.device.replaceChildren();
      if (!song.device) return;
      const name = doc.createElement("strong");
      name.textContent = song.device.name;
      el.device.append(song.playing ? "Playing on " : "Paused on ", name);
    }

    function paintTransport() {
      const ready = !!passage && !!song.device;
      el.toggle.textContent = song.playing ? "Pause" : "Play";
      for (const id of [
        "toggle", "back", "fwd", "start", "start-less", "start-more", "start-here",
        "end", "end-less", "end-more", "end-here",
      ]) el[id].disabled = !ready;
      el["loop-toggle"].disabled = !ready && !loop.active;
    }

    // where the song would go, in ms, while a finger or mouse is on the band
    let scrubbing = null;

    function paintTime() {
      const now = scrubbing === null ? positionMs() : scrubbing;
      el.band.style.setProperty("--now", pct(now));
      const at = clock(now / 1000);
      if (el.at.textContent === at && el.total.textContent === clock(song.durationMs / 1000)) return;
      el.at.textContent = at;
      el.total.textContent = clock(song.durationMs / 1000);
      el.scrub.setAttribute("aria-valuemax", Math.floor(song.durationMs / 1000));
      el.scrub.setAttribute("aria-valuenow", Math.floor(now / 1000));
      el.scrub.setAttribute("aria-valuetext", `${at} of ${el.total.textContent}`);
    }

    let tickTimer = null;
    /** Keep the playhead moving while there is something to see. */
    function tick() {
      win.clearTimeout(tickTimer);
      paintTime();
      if (song.playing && !doc.hidden) tickTimer = win.setTimeout(tick, TICK_MS);
    }

    function paintPassage() {
      for (const id of ["region", "handle-start", "handle-end"]) el[id].hidden = !passage;
      el["loop-span"].textContent = passage ? `Loop ${clock(passage.start)} to ${clock(passage.end)}` : "";
      for (const end of ["start", "end"]) {
        el[end].value = passage ? clock(passage[end]) : "";
        if (!passage) continue;
        el.band.style.setProperty(`--${end}`, pct(passage[end] * 1000));
        const handle = el[`handle-${end}`];
        const total = Math.floor(song.durationMs / 1000);
        handle.setAttribute("aria-valuemin", end === "start" ? 0 : passage.start + MIN_SECS);
        handle.setAttribute("aria-valuemax", end === "start" ? passage.end - MIN_SECS : total);
        handle.setAttribute("aria-valuenow", passage[end]);
        handle.setAttribute("aria-valuetext", clock(passage[end]));
      }
      paintLoop();
    }

    function paintLoop() {
      el["loop-toggle"].textContent = loop.active ? "Stop looping" : "Start looping";
      const left = MAX_PASSES - loop.done;
      el.pips.hidden = !passage;
      el.pips.replaceChildren(
        ...Array.from({ length: MAX_PASSES }, (_, i) => {
          const pip = doc.createElement("span");
          pip.className = i < left ? "pip left" : "pip";
          return pip;
        }),
      );
      const secs = passage ? passage.end - passage.start : 0;
      el.count.textContent = loop.active
        ? left
          ? `${left} more after this one`
          : "Last time around"
        : secs
          ? `Plays these ${secs} seconds ${MAX_PASSES} times`
          : "";
    }

    // ---- history ---------------------------------------------------------

    let historyAt = 0;
    // the day and the last songs that the chart and the lists were loaded for,
    // or null when one of them is missing
    let loadedFor = null;

    /** Load the last songs and the setting, and the rest when there is something
     * new. What fails leaves what it showed before. */
    async function history() {
      historyAt = time();
      const day = new win.Date(time()).toDateString();
      const tz = encodeURIComponent(win.Intl.DateTimeFormat().resolvedOptions().timeZone);
      const load = (path, paint, box) =>
        api(path)
          .then((body) => {
            paint(body);
            return body;
          })
          .catch((e) => {
            if (e instanceof SignedOut) failed(e);
            else if (!el[box].children.length) empty(box, "Couldn't load this. Trying again in a minute.");
            return null;
          });
      const loadRest = () =>
        Promise.all([
          load(`/spot/api/summary?days=${HISTORY_DAYS}&tz=${tz}`, paintDays, "days"),
          load("/spot/api/songs", paintSongs, "songs"),
          load("/spot/api/top", paintTop, "top"),
        ]);
      loadSetting();
      const last = load(`/spot/api/recent?days=${HISTORY_DAYS}&limit=${RECENT}`, paintRecent, "recent");
      let rest = loadedFor === null ? loadRest() : null;
      const songs = await last;
      const now = songs && [day, ...songs.recent.map((p) => p.played_at)].join();
      if (!rest) {
        if (!songs || now === loadedFor) return;
        rest = loadRest();
      }
      loadedFor = (await rest).every(Boolean) ? now : null;
    }

    // whether songs are saved: a change on its way, and how many there were, so
    // that an answer from before one doesn't undo it
    let saving = false;
    let saves = 0;

    function paintSetting(on) {
      el["save-plays"].checked = on;
      el["save-plays"].disabled = false;
      const note = on
        ? "Songs you play on any device are saved, even when this page is closed."
        : "New songs aren't saved. The ones saved before are kept.";
      // it is read out when it changes, not every minute
      if (el["save-note"].textContent !== note) el["save-note"].textContent = note;
    }

    async function loadSetting() {
      if (saving) return;
      const before = saves;
      try {
        const settings = await api("/spot/api/settings");
        if (saves === before) paintSetting(settings.save_plays);
      } catch (e) {
        if (e instanceof SignedOut) failed(e);
        else if (el["save-plays"].disabled) {
          el["save-note"].textContent = "Couldn't load this. Trying again in a minute.";
        }
      }
    }

    /** Send what the box says, again if it was changed meanwhile. */
    async function saveSetting() {
      saves += 1;
      if (saving) return;
      saving = true;
      let on;
      try {
        do {
          on = el["save-plays"].checked;
          await api("/spot/api/settings", { save_plays: on });
        } while (el["save-plays"].checked !== on);
        paintSetting(on);
      } catch (e) {
        paintSetting(!on);
        if (e instanceof SignedOut) failed(e);
        else el["save-note"].textContent = "Couldn't change this. Try again.";
      }
      saving = false;
    }

    function empty(box, text) {
      const note = doc.createElement(box === "days" ? "p" : "li");
      note.className = "empty";
      note.textContent = text;
      el[box].replaceChildren(note);
    }

    /** A row of a list, from its class names and texts. With a `song`, its name
     * is a button that plays it. */
    function row(parts, song) {
      const li = doc.createElement("li");
      for (const [name, text] of parts) {
        const press = song && name === "name";
        const part = doc.createElement(press ? "button" : "span");
        part.className = name;
        part.textContent = text;
        if (press) {
          part.type = "button";
          part.dataset.uri = `spotify:track:${song.spotify_id}`;
          part.setAttribute("aria-label", `Play ${song.name} by ${song.artist_names.join(", ")}`);
        }
        li.append(part);
      }
      return li;
    }

    /** Put songs in a list, leaving the keyboard on the one it was on. */
    function fill(box, rows) {
      const held = el[box].contains(doc.activeElement) && doc.activeElement.dataset.uri;
      el[box].replaceChildren(...rows);
      paintCurrent();
      const again = held && [...el[box].querySelectorAll("button")].find((b) => b.dataset.uri === held);
      if (again) again.focus({ preventScroll: true });
    }

    /** Mark the song that plays, or is about to, in the lists. */
    function paintCurrent() {
      const current = starting ? starting.uri : song.id;
      for (const button of doc.querySelectorAll(".rows button")) {
        if (button.dataset.uri === current)button.setAttribute("aria-current", "true");
        else button.removeAttribute("aria-current");
      }
    }

    function paintDays({ summary }) {
      const counts = new Map(summary.map((s) => [s.date, s.count]));
      const today = new win.Date(time());
      const days = Array.from({ length: HISTORY_DAYS }, (_, i) => {
        const day = new win.Date(today.getFullYear(), today.getMonth(), today.getDate() - (HISTORY_DAYS - 1 - i));
        const pad = (n) => String(n).padStart(2, "0");
        const key = `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
        const name = day.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
        return { day, name, n: counts.get(key) || 0 };
      });
      const total = days.reduce((sum, d) => sum + d.n, 0);
      const rest = () => {
        el["day-note"].textContent = total ? `${plays(total)} in ${HISTORY_DAYS} days` : "";
      };
      rest();
      if (!total) {
        empty("days", `No songs saved in the last ${HISTORY_DAYS} days.`);
        return;
      }
      const max = Math.max(...days.map((d) => d.n));
      const chart = doc.createElement("div");
      chart.className = "bars";
      chart.setAttribute("role", "img");
      chart.setAttribute("aria-label", days.map((d) => `${d.name}: ${plays(d.n)}`).join(", "));
      for (const d of days) {
        // the column takes the pointer, as a short bar is hard to hit
        const column = doc.createElement("div");
        column.className = "day";
        const bar = doc.createElement("div");
        bar.className = d.n ? "bar" : "bar none";
        bar.style.height = `${(d.n / max) * 100}%`;
        column.append(bar);
        const show = () => {
          el["day-note"].textContent = `${d.name}: ${plays(d.n)}`;
        };
        column.addEventListener("pointerenter", show);
        column.addEventListener("pointerdown", show);
        chart.append(column);
      }
      chart.addEventListener("pointerleave", rest);
      el.days.replaceChildren(chart);
      el["axis-from"].textContent = days[0].day.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    }

    /** When a play was: the time today, the day too this week, or the date. */
    function when(at) {
      const day = new win.Date(at);
      const hour = day.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
      if (day.toDateString() === new win.Date(time()).toDateString()) return hour;
      if (time() - day.getTime() > 6 * 86400000) {
        return day.toLocaleDateString(undefined, { month: "short", day: "numeric" });
      }
      return `${day.toLocaleDateString(undefined, { weekday: "short" })} ${hour}`;
    }

    function paintRecent({ recent }) {
      if (!recent.length) {
        empty("recent", "No songs yet.");
        return;
      }
      fill(
        "recent",
        recent.map((p) => row([["name", p.name], ["by", p.artist_names.join(", ")], ["when", when(p.played_at)]], p)),
      );
    }

    function paintSongs({ songs }) {
      if (!songs.length) {
        empty("songs", "No songs yet.");
        return;
      }
      fill(
        "songs",
        songs.map((s, i) =>
          row([["rank", i + 1], ["name", s.name], ["by", s.artist_names.join(", ")], ["when", plays(s.count)]], s),
        ),
      );
    }

    function paintTop({ top }) {
      if (!top.length) {
        empty("top", "No artists yet.");
        return;
      }
      el.top.replaceChildren(
        ...top.map((t, i) => row([["rank", i + 1], ["name", t.artist_names.join(", ")], ["when", plays(t.count)]])),
      );
    }

    // ---- wiring ----------------------------------------------------------

    /** The time in the song under a point on the screen, in ms. */
    function msAt(clientX) {
      const box = el.band.getBoundingClientRect();
      return clamp((clientX - box.left) / box.width, 0, 1) * song.durationMs;
    }

    /** Calls `down`, `move`, and `up` for a drag; `cancel` when it turns out to
     * be the page scrolling. */
    function onDrag(node, { down, move, up, cancel }) {
      let held = false;
      node.addEventListener("pointerdown", (e) => {
        if (!passage || e.button) return;
        held = true;
        node.setPointerCapture(e.pointerId);
        down(msAt(e.clientX));
      });
      node.addEventListener("pointermove", (e) => {
        if (held) move(msAt(e.clientX));
      });
      node.addEventListener("pointerup", () => {
        if (held && up) up();
        held = false;
      });
      node.addEventListener("pointercancel", () => {
        if (held && cancel) cancel();
        held = false;
      });
    }

    /** Calls `step` with the arrow and page keys' size, `by` and `page`. */
    function onKeys(node, by, page, step) {
      const keys = {
        ArrowLeft: -by, ArrowDown: -by, ArrowRight: by, ArrowUp: by, PageDown: -page, PageUp: page,
      };
      node.addEventListener("keydown", (e) => {
        if (!passage || !Object.hasOwn(keys, e.key)) return;
        e.preventDefault();
        step(keys[e.key]);
      });
    }

    function start() {
      const scrub = (ms) => {
        scrubbing = ms;
        paintTime();
      };
      onDrag(el.scrub, {
        down: scrub,
        move: scrub,
        up() {
          const to = scrubbing;
          scrubbing = null;
          act(() => seek(to));
        },
        cancel: () => scrub(null),
      });
      onKeys(el.scrub, SKIP_MS, 30000, (by) => act(() => seek(positionMs() + by)));

      for (const end of ["start", "end"]) {
        // the end moves with the finger, not to it
        let grip = 0;
        onDrag(el[`handle-${end}`], {
          down(ms) {
            grip = ms - passage[end] * 1000;
          },
          move: (ms) => move(end, (ms - grip) / 1000),
        });
        onKeys(el[`handle-${end}`], 1, 5, (by) => move(end, passage[end] + by));
        el[`${end}-less`].addEventListener("click", () => move(end, passage[end] - 1));
        el[`${end}-more`].addEventListener("click", () => move(end, passage[end] + 1));
        el[`${end}-here`].addEventListener("click", () => here(end));
        el[end].addEventListener("change", () => {
          const secs = parseClock(el[end].value);
          if (secs === null) paintPassage();
          else move(end, secs);
        });
      }

      el.toggle.addEventListener("click", () => {
        if (song.playing) {
          stopLoop();
          act(pause);
        } else {
          act(play);
        }
      });
      el.back.addEventListener("click", () => act(() => seek(positionMs() - SKIP_MS)));
      el.fwd.addEventListener("click", () => act(() => seek(positionMs() + SKIP_MS)));
      el["loop-toggle"].addEventListener("click", () => {
        if (loop.active) stopLoop();
        else startLoop();
      });
      el["save-plays"].addEventListener("change", saveSetting);
      for (const list of ["recent", "songs"]) {
        el[list].addEventListener("click", (e) => {
          const button = e.target.closest("button");
          if (button) startSong(button.dataset.uri);
        });
      }

      // the color is read from the cover's pixels
      el.art.crossOrigin = "anonymous";
      el.art.addEventListener("load", paintAccent);
      el.art.addEventListener("error", paintAccent);
      darkMode.addEventListener("change", paintAccent);

      doc.addEventListener("visibilitychange", () => {
        if (doc.hidden) return;
        // they may have signed in again in another tab
        signedOut = false;
        poll();
        tick();
        if (loop.active) keepAwake();
      });

      paintPassage();
      paintTransport();
      history();
      poll();
    }

    return { start };
  }

  if (typeof module === "object" && module.exports) {
    module.exports = { createSpot, clock, parseClock, fit, accentOf, coverOf, creditOf };
  } else {
    createSpot(root).start();
  }
})(typeof window === "undefined" ? globalThis : window);
