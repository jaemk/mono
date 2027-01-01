// komino client. The server owns all state and sends a redacted view; this
// page renders it, turns taps into a select-then-confirm action, and sends
// the confirmed action over the room websocket. On a watch page it only
// renders.
//
// `createKomino(win)` takes the window (document, location, fetch, WebSocket,
// timers, confirm, navigator) so tests can drive it under jsdom; a browser
// starts it at the bottom of this file.
(function (root) {
  "use strict";

  const MOVES = { 7: "peek_own", 8: "peek_own", 9: "peek_other", 10: "peek_other", 11: "blind_swap", 12: "blind_swap", 13: "look_swap" };
  const MOVE_INFO = {
    peek_own: { color: "#2f6fd6", label: "peek own" },
    peek_other: { color: "#e07a1f", label: "peek other" },
    blind_swap: { color: "#7b4bc9", label: "blind swap" },
    look_swap: { color: "#d0393b", label: "look and swap" },
  };
  const MIN_BACKOFF = 500;
  const MAX_BACKOFF = 10000;
  // the server beats every 10s (handlers.rs HEARTBEAT); a socket quiet for
  // this long is dead, even if the browser hasn't noticed (RT-22)
  const QUIET_MS = 25000;
  // how long a card stays marked after an event, and a flying card's trip
  const FX_MS = 1400;
  const FLY_MS = 700;
  const CAPTION_MS = 3000;
  // how long a missed card shows its value, in rooms that show misses
  const MISS_SHOW_MS = 3000;
  // how long a matcher has to give a card (game.rs GIVE_MS)
  const GIVE_SECS = 15;
  const SOUND_KEY = "komino.sound";
  const FAST_KEY = "komino.fast";
  const ALERTS_KEY = "komino.alerts";
  const TIPS_KEY = "komino.tips";
  const MARKS_KEY = "komino.marks";
  const COOKIES_KEY = "komino.cookies";
  // how long a press on a card opens the mark picker (SET-17)
  const LONG_PRESS_MS = 450;
  // how long a fresh discard glows, fading as it ages (UI-41)
  const GLOW_MS = 6000;
  // one color per seat, in seat order (UI-36)
  const SEAT_COLORS = ["#e8a23a", "#4fb3e8", "#e0607e", "#7fd16b", "#b48cf2", "#f07d4a", "#46c9b4", "#d8d05a"];
  const TITLE = "komino";
  const ICON = "data:image/svg+xml," + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect x="5" y="2" width="22" height="28" rx="4" fill="#29466b"/>` +
    `<path d="M16 8 L22 16 L16 24 L10 16 Z" fill="#3c5f8c"/></svg>`);
  // the icon with a red dot, while a hidden page waits on this player (UI-35)
  const ICON_ALERT = "data:image/svg+xml," + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect x="5" y="2" width="22" height="28" rx="4" fill="#29466b"/>` +
    `<path d="M16 8 L22 16 L16 24 L10 16 Z" fill="#3c5f8c"/><circle cx="24" cy="8" r="7" fill="#e0443a"/></svg>`);
  // first game tips, shown once each (UI-37)
  const TIPS = {
    peek: "tip: these face up cards are yours. memorize them, then press ready. they turn face down for the rest of the game.",
    start: "tip: on your turn, draw from the deck or take the face up discard. the lowest total wins, so keep low cards.",
    drawn: "tip: only you see the drawn card. tap one of your cards to swap it in, or discard it.",
    match: "tip: when the discard pile says matchable, tap any face down card you think has the same value. right sends it to the pile; wrong costs a penalty card.",
    earned: "tip: you discarded a special card, so you earned its move. press use to start it, or end turn. tapping a card first is a match attempt.",
    owe: "tip: you matched another player's card, so give them one of yours. pick your highest.",
    komino: "tip: when you think your total is the lowest, call KOMINO on your turn. everyone else gets one more turn.",
  };
  // keys for the controls (UI-39), matched against the control labels
  const KEYS = {
    d: (l) => l === "draw",
    t: (l) => l.startsWith("take "),
    x: (l) => l.startsWith("discard") || l.startsWith("put back "),
    u: (l) => l.startsWith("use "),
    e: (l) => l === "end turn" || l === "skip move" || l === "keep my cards",
    m: (l) => l.startsWith("match ") || l === "cancel match",
    h: (l) => l === "hide card",
    r: (l) => l === "ready",
    k: (l) => l === "KOMINO",
  };

  // browser storage can be missing or throw; it only holds conveniences
  function loadPref(win, key, fallback) {
    try {
      const v = win.localStorage.getItem(key);
      return v === null ? fallback : v;
    } catch (_) {
      return fallback;
    }
  }
  function savePref(win, key, value) {
    try {
      win.localStorage.setItem(key, value);
    } catch (_) {
      // the choice still holds for this page
    }
  }

  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  // a short name for a session's device from its user agent (ACCT-19)
  function deviceName(agent) {
    const a = String(agent || "");
    const browser =
      [
        [/Edg\//, "Edge"],
        [/OPR\/|Opera/, "Opera"],
        [/Firefox\/|FxiOS/, "Firefox"],
        [/Chrome\/|CriOS/, "Chrome"],
        [/Safari\//, "Safari"],
      ].find(([re]) => re.test(a)) || [];
    const os =
      [
        [/iPhone|iPad|iPod/, "iOS"],
        [/Android/, "Android"],
        [/Windows/, "Windows"],
        [/Mac OS X|Macintosh/, "macOS"],
        [/CrOS/, "ChromeOS"],
        [/Linux/, "Linux"],
      ].find(([re]) => re.test(a)) || [];
    if (browser[1] && os[1]) return `${browser[1]} on ${os[1]}`;
    return browser[1] || os[1] || (a ? a.slice(0, 40) : "unknown device");
  }

  // how long ago `then` was, roughly
  function ago(then, now) {
    const s = Math.max(0, Math.round((now - then) / 1000));
    if (s < 3600) return "within the hour";
    const h = Math.floor(s / 3600);
    if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
    const d = Math.floor(h / 24);
    return `${d} day${d === 1 ? "" : "s"} ago`;
  }

  // ---------------------------------------------------------------- cards

  function eye(cx, cy, color) {
    return `<path d="M${cx - 15} ${cy} Q${cx} ${cy - 12} ${cx + 15} ${cy} Q${cx} ${cy + 12} ${cx - 15} ${cy} Z" fill="#fff" stroke="${color}" stroke-width="2.5"/>` +
      `<circle cx="${cx}" cy="${cy}" r="4.5" fill="${color}"/>`;
  }
  function outline(x, y, w, h, color, filled) {
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2.5" fill="${filled ? color : "#fff"}" stroke="${color}" stroke-width="2.5"/>`;
  }
  function crossing(y1, y2, color) {
    return `<path d="M22 ${y1} Q35 ${y1 - 12} 48 ${y1}" fill="none" stroke="${color}" stroke-width="2.5"/>` +
      `<polygon points="51,${y1 + 3} 42,${y1} 47,${y1 - 6}" fill="${color}"/>` +
      `<path d="M48 ${y2} Q35 ${y2 + 12} 22 ${y2}" fill="none" stroke="${color}" stroke-width="2.5"/>` +
      `<polygon points="19,${y2 - 3} 28,${y2} 23,${y2 + 6}" fill="${color}"/>`;
  }
  function symbol(mv) {
    const c = MOVE_INFO[mv].color;
    switch (mv) {
      case "peek_own":
        return outline(26, 48, 18, 25, c, false) + eye(35, 36, c);
      case "peek_other":
        return eye(35, 42, c) +
          `<line x1="20" y1="64" x2="46" y2="64" stroke="${c}" stroke-width="3"/>` +
          `<polygon points="45,57 55,64 45,71" fill="${c}"/>`;
      case "blind_swap":
        return outline(13, 40, 16, 22, c, true) + outline(41, 40, 16, 22, c, true) + crossing(34, 68, c);
      case "look_swap":
        return eye(35, 32, c) + crossing(56, 72, c);
    }
    return "";
  }

  // the bottom corner is the top corner turned about the card's center, so
  // both sit the same distance inside the edge
  function corner(v, ink, turned) {
    return `<text class="corner" x="7" y="17" font-size="14" font-weight="700" fill="${ink}"` +
      (turned ? ` transform="rotate(180 35 50)"` : "") + `>${v}</text>`;
  }

  function face(v) {
    const mv = MOVES[v];
    const ink = mv ? MOVE_INFO[mv].color : "#1f1d1a";
    const bg = mv ? "#fff" : v <= 0 ? "var(--card-low)" : "var(--card)";
    const center = mv
      ? symbol(mv)
      : `<text x="35" y="62" text-anchor="middle" font-size="34" font-weight="700" fill="${ink}">${v}</text>`;
    return `<svg viewBox="0 0 70 100" aria-hidden="true" font-family="system-ui, sans-serif">` +
      `<rect x="1" y="1" width="68" height="98" rx="7" fill="${bg}" stroke="${mv ? ink : "#bdb6a6"}" stroke-width="2"/>` +
      corner(v, ink, false) + corner(v, ink, true) + center + `</svg>`;
  }

  // a small face too narrow for corners or a symbol shows just the value,
  // since several values share a move (UI-44)
  function miniFace(v) {
    const mv = MOVES[v];
    const ink = mv ? MOVE_INFO[mv].color : "#1f1d1a";
    const bg = mv ? "#fff" : v <= 0 ? "var(--card-low)" : "var(--card)";
    return `<svg viewBox="0 0 70 100" aria-hidden="true" font-family="system-ui, sans-serif">` +
      `<rect x="1" y="1" width="68" height="98" rx="7" fill="${bg}" stroke="${mv ? ink : "#bdb6a6"}" stroke-width="${mv ? 5 : 2}"/>` +
      `<text x="35" y="66" text-anchor="middle" font-size="44" font-weight="700" fill="${ink}">${v}</text></svg>`;
  }

  function back() {
    return `<svg viewBox="0 0 70 100" aria-hidden="true">` +
      `<rect x="1" y="1" width="68" height="98" rx="7" fill="var(--back)" stroke="#0003" stroke-width="2"/>` +
      `<rect x="7" y="7" width="56" height="86" rx="4" fill="none" stroke="var(--back-2)" stroke-width="2"/>` +
      `<path d="M35 20 L52 50 L35 80 L18 50 Z" fill="var(--back-2)"/></svg>`;
  }

  function cardLabel(v) {
    const mv = MOVES[v];
    return mv ? `${v}, ${MOVE_INFO[mv].label}` : String(v);
  }

  // ---------------------------------------------------------------- sealing
  //
  // Private card values arrive sealed to a short-lived client ECDH key
  // (spec SEAL-*): AES-256-GCM under HKDF-SHA256 of the P-521 shared secret
  // with the server's static key. Mirrors crates/komino/src/sealed.rs.

  const CURVE = { name: "ECDH", namedCurve: "P-521" };
  const INFO = new TextEncoder().encode("komino reveal v2");
  // the full 66 byte x coordinate of the shared point
  const SHARED_BITS = 528;
  // how long one client key pair is used before a fresh one is made
  const KEY_MS = 5 * 60 * 1000;

  function b64d(s) {
    return Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  }
  function b64e(buf) {
    return btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function importServerKey(subtle, b64) {
    return subtle.importKey("raw", b64d(b64), CURVE, false, []);
  }

  async function openSealed(subtle, serverKey, privateKey, aad, sealed) {
    const bits = await subtle.deriveBits({ name: "ECDH", public: serverKey }, privateKey, SHARED_BITS);
    const hkdf = await subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
    const aes = await subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: b64d(sealed.salt), info: INFO },
      hkdf, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    const plain = await subtle.decrypt({ name: "AES-GCM", iv: b64d(sealed.iv), additionalData: new TextEncoder().encode(aad) },
      aes, b64d(sealed.ct));
    return JSON.parse(new TextDecoder().decode(plain));
  }

  // ---------------------------------------------------------------- sound
  //
  // Cues are synthesized with Web Audio (UI-27): filtered noise for card
  // snaps and slides, short tones for everything else.

  function envelope(ctx, at, dur, peak) {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(peak, at + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    return g;
  }
  // a burst of noise swept through a band-pass, from f1 to f2 hz
  function noise(ctx, at, dur, f1, f2, peak) {
    const len = Math.ceil(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const band = ctx.createBiquadFilter();
    band.type = "bandpass";
    band.Q.value = 1.2;
    band.frequency.setValueAtTime(f1, at);
    band.frequency.exponentialRampToValueAtTime(f2, at + dur);
    src.connect(band).connect(envelope(ctx, at, dur, peak)).connect(ctx.destination);
    src.start(at);
    src.stop(at + dur);
  }
  function tone(ctx, at, dur, freq, peak, type, to) {
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, at);
    if (to) osc.frequency.exponentialRampToValueAtTime(to, at + dur);
    osc.connect(envelope(ctx, at, dur, peak)).connect(ctx.destination);
    osc.start(at);
    osc.stop(at + dur);
  }
  const SOUNDS = {
    flip: (ctx, t) => noise(ctx, t, 0.07, 3200, 1400, 0.5),
    slide: (ctx, t) => noise(ctx, t, 0.18, 600, 2400, 0.3),
    swap: (ctx, t) => {
      noise(ctx, t, 0.18, 600, 2400, 0.3);
      noise(ctx, t + 0.16, 0.18, 2400, 600, 0.3);
    },
    peek: (ctx, t) => {
      noise(ctx, t, 0.05, 2600, 1800, 0.25);
      tone(ctx, t + 0.03, 0.18, 880, 0.08, "sine");
    },
    match: (ctx, t) => {
      tone(ctx, t, 0.12, 660, 0.15, "sine");
      tone(ctx, t + 0.1, 0.22, 990, 0.15, "sine");
    },
    miss: (ctx, t) => tone(ctx, t, 0.28, 180, 0.12, "sawtooth", 110),
    komino: (ctx, t) => [523, 659, 784, 1047].forEach((f, i) => tone(ctx, t + i * 0.09, 0.28, f, 0.14, "triangle")),
    shuffle: (ctx, t) => {
      for (let i = 0; i < 6; i++) noise(ctx, t + i * 0.06, 0.06, 3000, 1600, 0.3);
    },
    turn: (ctx, t) => {
      tone(ctx, t, 0.35, 880, 0.12, "sine");
      tone(ctx, t + 0.12, 0.45, 1320, 0.08, "sine");
    },
  };

  // turn actions carry the turn token they were chosen against, so a stale
  // or repeated confirm is refused instead of applied to a moved-on turn
  const TURN_ACTIONS = ["draw", "take", "swap", "discard", "use_special", "komino", "peek", "blind_swap", "look_swap", "skip"];

  // ---------------------------------------------------------------- guide
  //
  // The rules as the room plays them (UI-34): the settings fill in hand
  // size, timers, peek time, and misses; without a room (the lobby) the
  // guide names them as room choices.

  const MOVE_TEXT = {
    peek_own: "look at one of your own cards.",
    peek_other: "look at one card in another player's hand.",
    blind_swap: "swap one of your cards with another player's card, without seeing either.",
    look_swap: "look at any one card, then swap it with one of yours or keep your cards.",
  };

  function guideHtml(s) {
    const hand = s ? s.hand_size : null;
    const near = hand ? Math.floor(hand / 2) : null;
    const dealt = hand ? `${hand} cards` : "the room's hand size of cards (4 to 10)";
    const nearRow = near ? `cards 1 to ${near}` : "the half nearest you";
    const turnLimit = !s ? "A room can set a turn limit; a turn that runs past it is skipped."
      : s.turn_limit_secs ? `Each turn must end within ${s.turn_limit_secs} seconds or it is skipped.` : "Turns have no time limit.";
    const away = s ? `${s.away_grace_secs} seconds` : "the room's away grace";
    const peek = !s ? "for the room's peek time, or until you press hide card"
      : s.reveal_secs ? `for ${s.reveal_secs} seconds, or until you press hide card` : "until you press hide card";
    const miss = !s ? "A room can also show everyone the card's value."
      : s.show_misses === false ? "Nobody learns that card's value, you included." : "Everyone sees that card's value.";
    const moves = [[7, 8], [9, 10], [11, 12], [13]].map((vals) => {
      const mv = MOVES[vals[0]];
      return `<li><span class="guide-cards">${vals.map((v) => `<span class="card">${face(v)}</span>`).join("")}</span>` +
        `<span><strong>${vals.join(", ")}: ${MOVE_INFO[mv].label}</strong>. ${MOVE_TEXT[mv]}</span></li>`;
    }).join("");
    return `<h3>goal</h3><p>Finish with the lowest total. Each game is one round.</p>` +
      `<h3>setup</h3><p>Everyone is dealt ${dealt} face down in two rows. You see your near row (${nearRow}) ` +
      `until you press ready or 30 seconds pass, so memorize it.</p>` +
      `<p>The host can add bots to fill seats, at easy, normal, or hard. A bot sees only what its seat may see. ` +
      `Easier bots forget more, react slower, misremember cards, and misjudge when to call.</p>` +
      `<h3>your turn</h3><ol><li>Draw from the deck (only you see it) or take the top discard (everyone sees it).</li>` +
      `<li>A drawn card is swapped into one of your slots, discarding the card it replaces, or discarded. ` +
      `A taken card must be swapped in.</li></ol><p>${turnLimit} If you are away when your turn comes, it is skipped after ${away}.</p>` +
      `<h3>special cards</h3><p>Discarding one of these straight from the deck earns its move. Taking it from the ` +
      `discard pile, or swapping it out of your hand, does not.</p><ul class="guide-moves">${moves}</ul>` +
      `<p>The move does not start on its own. After the discard, everyone (you included) can still match it, ` +
      `and tapping a card is a match attempt. Press <strong>use &lt;move&gt;</strong> to start the move, or ` +
      `<strong>end turn</strong> to pass it up. A peeked card stays face up ${peek}.</p>` +
      `<h3>matching</h3><p>Whenever the discard pile says matchable, anyone can tap a face-down card in any hand ` +
      `that they think has the same value, then confirm. The fastest reaction wins.</p>` +
      `<ul><li>Right: the card goes onto the discard pile. If it was another player's card, you then tap one of ` +
      `your own cards to give them in its place. You have ${GIVE_SECS} seconds, then your highest card is given for you.</li>` +
      `<li>Wrong: the card stays, and you take a penalty card from the deck face down. ${miss}</li></ul>` +
      `<h3>komino</h3><p>Once everyone has had a turn, you can call KOMINO on your turn. Everyone else gets one ` +
      `more turn and your cards are locked: nobody can swap, peek at, or match them. If you do not have the ` +
      `strictly lowest total, you cannot win.</p>` +
      `<h3>scoring</h3><p>Each card counts its value, so -1 is the best card and 13 the worst. The lowest total ` +
      `wins and ties share the win. With many players or large hands a second deck is added, so there are ` +
      `always at least 20 cards to draw.</p>` +
      `<h3>matches over several games</h3><p>${matchText(s)}</p>` +
      `<h3>memory marks</h3><p>${!s ? "A room can let players mark cards: press and hold a card (or right click it) " +
        "to note the value you think it has. Only you see your marks."
        : s.memory_marks ? "Press and hold a card (or right click it) to note the value you think it has. Only you " +
          "see your marks, and they follow the card when it is swapped or given."
          : "This room does not allow memory marks."}</p>` +
      `<h3>keyboard</h3><p><kbd>d</kbd> draw, <kbd>t</kbd> take, <kbd>x</kbd> discard, <kbd>1</kbd>-<kbd>9</kbd> ` +
      `your cards (<kbd>0</kbd> is 10), <kbd>u</kbd> use the move, <kbd>e</kbd> end turn or skip, <kbd>m</kbd> match, ` +
      `<kbd>h</kbd> hide card, <kbd>r</kbd> ready, <kbd>k</kbd> KOMINO, <kbd>?</kbd> this guide. Enter confirms, Escape cancels.</p>`;
  }

  // the running totals and match rules as a room sets them (SET-14 - SET-16)
  function matchText(s) {
    if (!s) {
      return "Each player's scores add up to a running total from game to game. A room can play to a target: " +
        "once a total reaches it, the lowest total wins the match. A room can also add points to a caller who " +
        "does not win, and halve a total that lands exactly on the target.";
    }
    const parts = [s.target_score
      ? `Scores add up to running totals. Once a total reaches ${s.target_score}, the lowest total wins the match ` +
        `and the next game starts a new one. Someone joining partway starts level with the highest total.`
      : "Scores add up to running totals from game to game, with no target."];
    if (s.caller_penalty) parts.push(`A caller who does not win adds ${s.caller_penalty} points to their score.`);
    if (s.target_score && s.exact_reset) parts.push(`A total that lands exactly on ${s.target_score} is halved.`);
    return parts.join(" ");
  }

  function createKomino(win) {
    const doc = win.document;
    const $ = (id) => doc.getElementById(id);

    const path = win.location.pathname.match(/^\/komino\/r\/([A-Za-z0-9]{6})(\/watch)?\/?$/) || [];
    // codes are case-insensitive, but the server seals reveals to the
    // canonical upper-case code, so it must match the decrypt aad
    const code = path[1] && path[1].toUpperCase();
    const watching = Boolean(path[2]);
    const title = code ? `room ${code} - ${TITLE}` : TITLE;
    const accountPage = /^\/komino\/account\/?$/.test(win.location.pathname);
    let view = null;
    let me = null;
    // the account's username, null when anonymous, and the default name
    // (ACCT-11)
    let username = null;
    let defaultName = "";
    let accountMode = "signin";
    let ws = null;
    let backoff = MIN_BACKOFF;
    // the pending reconnect, and whether the socket is down (RT-8)
    let retry = null;
    let offline = false;
    // when this socket last carried anything, once it has carried a beat
    let heard = null;
    let sel = null; // pending selection: { key, kind, ...fields }
    let matchMode = false;
    let opener = null; // where the keyboard was when the dialog opened: { root, key }
    let ticker = null;
    let closed = false;
    let skew = 0; // server clock minus this clock, from the last view
    let refCounter = 0;
    // when this page first showed the current discard, to report a match's
    // reaction time (RT-18): { game, seq, at }
    let shown = null;
    // a sent match waiting for its window to settle (RT-16): { ref, seq, seat, slot }
    let claiming = null;
    const clock = () => (win.performance ? win.performance.now() : Date.now());
    // the newest event played, { game, id }; null until the first view (UI-23)
    let seenEvent = null;
    // cards and piles marked by recent events: "s:<seat>:<slot>", "deck",
    // "discard", "status" -> { cls, at }
    const fx = new Map();
    // cards flying between two places, launched once the table is drawn
    let flights = [];
    let audio = null;
    let sound = loadSound();
    // per-browser choices (UI-35, UI-37, UI-40)
    let fast = loadPref(win, FAST_KEY, "off") === "on";
    let alerts = loadPref(win, ALERTS_KEY, "off") === "on";
    let tipsSeen = loadTips();
    // this player's memory marks for the current game (SET-17):
    // { game, at: { "<seat>:<slot>": value } }
    let marks = { game: null, at: {} };
    // the slot a mark is being picked for, and a press that became one
    let marking = null;
    let pressed = null;
    // whether a hidden page is waiting on this player (UI-35)
    let waiting = false;
    // the last markup written per element, so an unchanged render leaves the
    // buttons in place and a tap that spans it still lands
    const painted = new Map();
    let controlHandlers = [];

    const subtle = win.crypto.subtle;
    let serverKey = null; // { kid, key }, fetched once per page (SEAL-4)
    let clientKey = null; // { pair, pub, born }, replaced every KEY_MS (SEAL-5)
    // decrypted private values, only while they are shown (SEAL-9):
    // "o:<game>" opening, "d:<game>:<turn_seq>" drawn, "p:<id>" a peek
    const secrets = new Map();
    const asked = new Set(); // secret keys already requested

    // ---------------------------------------------------------------- helpers

    function nameOf(id) {
      const m = ((view && view.members) || []).find((p) => p.id === id);
      return m ? m.name : "someone";
    }
    function game() {
      return view && view.game;
    }
    function inPlay(g) {
      return g && (g.status === "playing" || g.status === "final");
    }
    function myTurn(g) {
      return inPlay(g) && g.me !== null && g.turn === g.me;
    }
    function seatOfPlayer(g, id) {
      return g && id ? g.seats.findIndex((s) => s.player === id) : -1;
    }
    // each seat's color (UI-36), as a style attribute
    function seatStyle(seat) {
      return seat >= 0 ? ` style="--seat: ${SEAT_COLORS[seat % SEAT_COLORS.length]}"` : "";
    }
    function seatOwner(g, seat) {
      return seat === g.me ? "your" : `${nameOf(g.seats[seat].player)}'s`;
    }
    function canMatch(g) {
      return g && g.me !== null && !g.seats[g.me].forfeited && g.matchable && g.discard_top !== null &&
        ["playing", "final", "scoring"].includes(g.status);
    }
    // whether anyone may match the top discard now
    function canMatchAny(g) {
      return g.matchable && g.discard_top !== null && ["playing", "final", "scoring"].includes(g.status);
    }
    // the discard's glow picks up where it was, so a re-render doesn't
    // restart it (UI-41)
    function glow() {
      const d = $("discard");
      if (d && shown) d.style.animationDelay = d.classList.contains("live") ? `-${Math.max(0, Date.now() - shown.wall)}ms` : "";
    }
    function filled(g, seat, slot) {
      const s = g.seats[seat] && g.seats[seat].slots[slot];
      return s !== null && s !== undefined;
    }
    // with no card left there is nothing to swap or give
    function holdsCard(g) {
      return g.seats[g.me].slots.some((s) => s !== null);
    }
    // a taken discard has to be swapped in (RULE-11)
    function canTake(g) {
      return g.discard_top !== null && holdsCard(g);
    }
    function turnKey(g) {
      return `t:${g.id}:${g.turn_seq}:${g.status}:${g.turn}:${JSON.stringify(g.stage)}`;
    }
    function matchKey(g) {
      return `m:${g.id}:${g.discard_seq}:${g.matchable}`;
    }
    // the card this player owes for a right match on another hand (RULE-19)
    function myOwe(g) {
      if (watching || !g || g.me === null) return null;
      return (g.owed || []).find((o) => o.from === g.me) || null;
    }
    function oweKey(g) {
      const o = myOwe(g);
      return o ? `o:${g.id}:${o.seat}:${o.slot}` : "o:none";
    }
    // a pending selection still applies while its key is unchanged
    function keyNow(g, key) {
      if (key.startsWith("m:")) return matchKey(g);
      if (key.startsWith("o:")) return oweKey(g);
      return turnKey(g);
    }
    // peeks end at the server's deadline, read against the server clock; a
    // peek with no deadline lasts until hidden (SET-11)
    function live(until) {
      return until === null || until === undefined || Date.now() + skew < until;
    }
    // hands are two rows, the second nearest the player (SET-5)
    function columns(g) {
      return Math.ceil((g.hand_size || 4) / 2);
    }
    // the row players see while peeking (RULE-7)
    function nearRow(g) {
      const near = (g.hand_size || 4) - columns(g);
      return near === 2 ? "bottom two cards" : `bottom ${near} cards`;
    }
    // ---------------------------------------------------------------- secrets

    async function loadServerKey() {
      const k = await api("GET", "/komino/api/key");
      serverKey = { kid: k.kid, key: await importServerKey(subtle, k.public_key) };
    }
    async function myKey() {
      if (!clientKey || Date.now() - clientKey.born >= KEY_MS) {
        // non-extractable: the private half never leaves WebCrypto
        const pair = await subtle.generateKey(CURVE, false, ["deriveBits"]);
        clientKey = { pair, pub: b64e(await subtle.exportKey("raw", pair.publicKey)), born: Date.now() };
      }
      return clientKey;
    }
    // ask for one private value and open it with this page's key
    async function reveal(body) {
      let ck = await myKey();
      const ask = () => api("POST", `/komino/api/rooms/${code}/reveal`, Object.assign({ client_key: ck.pub }, body));
      let sealed;
      try {
        sealed = await ask();
      } catch (err) {
        if (err.code !== "key_expired") throw err;
        clientKey = null;
        ck = await myKey();
        sealed = await ask();
      }
      if (!serverKey) await loadServerKey();
      try {
        return await openSealed(subtle, serverKey.key, ck.pair.privateKey, code, sealed);
      } catch (_) {
        // the server key may have changed since this page loaded (SEAL-8)
        await loadServerKey();
        return await openSealed(subtle, serverKey.key, ck.pair.privateKey, code, sealed);
      }
    }

    // the private values this player may see right now
    function wanted(g) {
      const want = [];
      if (watching || !g || g.me === null) return want;
      if (g.status === "peeking" && !g.seats[g.me].ready) want.push([`o:${g.id}`, { what: "opening" }]);
      if (myTurn(g) && g.stage.kind === "drawn") want.push([`d:${g.id}:${g.turn_seq}`, { what: "drawn" }]);
      for (const r of g.reveals || []) {
        if (live(r.until)) want.push([`p:${r.id}`, { what: "peek", id: r.id }, r.until]);
      }
      return want;
    }

    // drop values no longer shown and fetch newly allowed ones
    function syncSecrets(g) {
      const want = wanted(g);
      const keys = new Set(want.map((w) => w[0]));
      for (const k of [...secrets.keys()]) if (!keys.has(k)) secrets.delete(k);
      for (const [k, body, until] of want) {
        if (asked.has(k)) continue;
        asked.add(k);
        reveal(body)
          .then((value) => {
            if (closed) return;
            if (wanted(game()).some((w) => w[0] === k)) secrets.set(k, Object.assign({ until }, value));
            render();
          })
          .catch((err) => {
            if (closed) return;
            // a peek is revealed once, so only one the server never answered
            // is worth asking for again
            if (!k.startsWith("p:") || !["already_revealed", "forbidden"].includes(err.code)) asked.delete(k);
            if (err.code !== "already_revealed") toast(err.message || "could not reveal the card");
          });
      }
    }

    function visibleValue(g, seat, slot) {
      const s = g.seats[seat].slots[slot];
      if (!s) return null;
      if (s.v !== undefined) return s.v; // public, once scored
      for (const sec of secrets.values()) {
        const c = (sec.cards || []).find((c) => c.seat === seat && c.slot === slot);
        if (c) return c.v;
      }
      return null;
    }
    function drawnCard(g) {
      const sec = secrets.get(`d:${g.id}:${g.turn_seq}`);
      return sec ? sec.card : null;
    }
    // the card in hand mid turn: drawn (private) or taken (public)
    function heldName(g) {
      const card = g.stage.kind === "taken" ? g.stage.card : drawnCard(g);
      return card === null ? "the drawn card" : `the ${card}`;
    }
    function shownPeeks() {
      return [...secrets.keys()].filter((k) => k.startsWith("p:"));
    }

    function toast(msg) {
      const t = $("toast");
      t.textContent = msg;
      t.hidden = false;
      win.clearTimeout(toast.timer);
      toast.timer = win.setTimeout(() => (t.hidden = true), 3000);
    }

    async function api(method, url, body) {
      let resp;
      try {
        resp = await win.fetch(url, {
          method,
          headers: body ? { "content-type": "application/json" } : {},
          body: body ? JSON.stringify(body) : undefined,
          credentials: "same-origin",
        });
      } catch (_) {
        // the browser's own message differs by browser and says little
        throw Object.assign(new Error("can't reach komino, check your connection"), { code: "offline" });
      }
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw Object.assign(new Error(data.message || "request failed"), { code: data.code });
      return data;
    }

    function go(url) {
      win.location.href = url;
    }

    // write markup only when it changed, so buttons a tap is landing on are
    // not swapped out from under it; true when it was written
    function paint(el, html) {
      if (painted.get(el.id) === html) return false;
      painted.set(el.id, html);
      const at = focusIn(el);
      el.innerHTML = html;
      refocus(el, at);
      return true;
    }

    // a repaint or a closing dialog takes the button the keyboard is on with
    // it, so the focus goes to the one that took its place (UI-49): the same
    // id, card, player, or words
    function focusKey(el) {
      const d = el.dataset;
      return el.id || (d.slot ? `${d.seat}:${d.slot}` : d.member || el.textContent);
    }
    function focusIn(root) {
      const el = doc.activeElement;
      return el && el !== root && root.contains(el) ? focusKey(el) : null;
    }
    function refocus(root, key) {
      if (key === null) return;
      const all = [...root.querySelectorAll("button")].filter((b) => !b.disabled);
      // a step's buttons make way for the next step's
      const next = all.find((b) => focusKey(b) === key) || (root.id === "controls" ? all[0] : null);
      if (next) next.focus({ preventScroll: true });
    }
    // where the keyboard is as a dialog opens, and back to it as it closes
    function keepPlace() {
      const root = [$("table"), $("controls")].find((el) => focusIn(el) !== null);
      opener = root ? { root, key: focusIn(root) } : null;
    }
    function backToPlace() {
      if (opener) refocus(opener.root, opener.key);
      opener = null;
    }

    // ---------------------------------------------------------------- effects

    function loadSound() {
      return loadPref(win, SOUND_KEY, "on") !== "off";
    }
    function setSound(on) {
      sound = on;
      savePref(win, SOUND_KEY, on ? "on" : "off");
      renderSound();
      unlock();
    }
    function toggle(id, on, label) {
      $(id).textContent = `${label} ${on ? "on" : "off"}`;
      $(id).setAttribute("aria-pressed", String(on));
    }
    function renderSound() {
      toggle("sound", sound, "sound");
      toggle("fast", fast, "fast match");
      toggle("alerts", alerts, "alerts");
    }
    // a fast match sends on the first tap, without the confirm (UI-40)
    function setFast(on) {
      fast = on;
      savePref(win, FAST_KEY, on ? "on" : "off");
      renderSound();
      toast(on ? "fast match on: a tap on a card sends the match at once" : "fast match off: matches ask to confirm");
    }
    // alerts ask for notification permission once they are turned on
    function setAlerts(on) {
      alerts = on;
      savePref(win, ALERTS_KEY, on ? "on" : "off");
      renderSound();
      const N = win.Notification;
      if (on && N && N.permission === "default") N.requestPermission();
    }

    // ---------------------------------------------------------------- alerts
    //
    // While the page is hidden and the game waits on this player, the title
    // and icon say so and an opted-in notification fires (UI-35).

    function pageHidden() {
      return doc.visibilityState === "hidden";
    }
    function setIcon(href) {
      const link = $("favicon");
      if (link && link.getAttribute("href") !== href) link.setAttribute("href", href);
    }
    function alertOn(text) {
      if (navigatorOf().vibrate) navigatorOf().vibrate([120, 60, 120]);
      if (!pageHidden()) return;
      waiting = true;
      doc.title = `(!) ${text} - ${TITLE}`;
      setIcon(ICON_ALERT);
      const N = win.Notification;
      if (alerts && N && N.permission === "granted") {
        try {
          new N(TITLE, { body: text, tag: `komino-${code}` });
        } catch (_) {
          // some browsers only notify from a service worker
        }
      }
    }
    function alertOff() {
      if (!waiting) return;
      waiting = false;
      doc.title = title;
      setIcon(ICON);
    }
    function navigatorOf() {
      return win.navigator || {};
    }

    // ---------------------------------------------------------------- tips

    function loadTips() {
      const raw = loadPref(win, TIPS_KEY, "[]");
      if (raw === "off") return null;
      try {
        return new Set(JSON.parse(raw));
      } catch (_) {
        return new Set();
      }
    }
    function saveTips() {
      savePref(win, TIPS_KEY, tipsSeen ? JSON.stringify([...tipsSeen]) : "off");
    }
    // the first unseen tip that fits what this player can do now (UI-37)
    function tipFor(g) {
      if (!tipsSeen || watching || !g || g.me === null || g.seats[g.me].forfeited) return null;
      const want = [];
      if (g.status === "peeking" && !g.seats[g.me].ready) want.push("peek");
      if (myOwe(g)) want.push("owe");
      if (myTurn(g)) {
        const k = g.stage.kind;
        if (k === "start") want.push("start");
        if (k === "drawn") want.push("drawn");
        if (k === "earned") want.push("earned");
        if (g.can_call) want.push("komino");
      }
      if (canMatch(g) && !myTurn(g)) want.push("match");
      return want.find((t) => !tipsSeen.has(t)) || null;
    }
    function renderTip(g) {
      const t = tipFor(g);
      const el = $("tip");
      el.hidden = !t;
      el.dataset.tip = t || "";
      $("tip-text").textContent = t ? TIPS[t] : "";
    }

    // ---------------------------------------------------------------- marks
    //
    // Memory marks (SET-17) live in this browser only, per game, and follow
    // their card as it moves.

    function marksOn() {
      return !watching && Boolean(view && view.room && view.room.settings && view.room.settings.memory_marks);
    }
    function loadMarks(g) {
      if (!g || marks.game === g.id) return;
      marks = { game: g.id, at: {} };
      try {
        const saved = JSON.parse(loadPref(win, `${MARKS_KEY}.${code}`, "null"));
        if (saved && saved.game === g.id) marks.at = saved.at || {};
      } catch (_) {
        // a bad saved value starts the game unmarked
      }
    }
    function saveMarks() {
      savePref(win, `${MARKS_KEY}.${code}`, JSON.stringify(marks));
    }
    function markAt(seat, slot) {
      const v = marks.at[`${seat}:${slot}`];
      return v === undefined ? null : v;
    }
    function setMark(seat, slot, v) {
      if (v === null) delete marks.at[`${seat}:${slot}`];
      else marks.at[`${seat}:${slot}`] = v;
      saveMarks();
    }
    // move marks with the cards an event moved
    function followMarks(e) {
      const p = e.payload || {};
      const k = (s, n) => `${s}:${n}`;
      const at = marks.at;
      const move = (from, to) => {
        if (at[from] === undefined) delete at[to];
        else at[to] = at[from];
        delete at[from];
      };
      switch (e.kind) {
        case "swap":
          delete at[k(p.seat, p.slot)];
          break;
        case "blind_swap":
        case "look_swap": {
          const a = at[k(p.seat, p.slot)];
          move(k(p.target_seat, p.target_slot), k(p.seat, p.slot));
          if (a === undefined) delete at[k(p.target_seat, p.target_slot)];
          else at[k(p.target_seat, p.target_slot)] = a;
          break;
        }
        case "match":
          if (p.ok) {
            delete at[k(p.seat, p.slot)];
            if (typeof p.give_slot === "number") {
              const seat = game().seats.findIndex((s) => s.player === e.player);
              move(k(seat, p.give_slot), k(p.seat, p.slot));
            }
          }
          break;
        case "give":
          move(k(p.seat, p.slot), k(p.target_seat, p.target_slot));
          break;
        default:
          return;
      }
      saveMarks();
    }
    function openMarks(seat, slot) {
      const g = game();
      if (!marksOn() || !g || !filled(g, seat, slot)) return;
      marking = { seat, slot };
      $("marks-title").textContent = `mark ${seatOwner(g, seat)} card ${slot + 1}`;
      const values = [];
      for (let v = -1; v <= 13; v++) values.push(v);
      const cur = markAt(seat, slot);
      $("marks-values").innerHTML = values.map((v) =>
        `<button class="mark-value${cur === v ? " primary" : ""}" data-v="${v}">${v}</button>`).join("");
      $("marks-values").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => pickMark(Number(b.dataset.v))));
      keepPlace();
      $("marks").hidden = false;
      $("marks-values").querySelector("button").focus();
    }
    function pickMark(v) {
      if (marking) setMark(marking.seat, marking.slot, v);
      closeMarks();
    }
    function closeMarks() {
      marking = null;
      $("marks").hidden = true;
      backToPlace();
      render();
    }
    // browsers only start audio after a gesture, so the context is made on
    // the first tap or key press (UI-27)
    function unlock() {
      const AC = win.AudioContext || win.webkitAudioContext;
      if (!sound || !AC) return;
      if (!audio) audio = new AC();
      if (audio.state === "suspended") audio.resume();
    }
    function play(name, delay) {
      if (sound && audio) SOUNDS[name](audio, audio.currentTime + delay);
    }

    // `shown` is a value the slot shows face up while marked
    function mark(key, cls, shown = null, ms = FX_MS) {
      fx.set(key, { cls, at: Date.now(), shown, ms });
    }
    function fxShown(key) {
      const f = fx.get(key);
      return f ? f.shown : null;
    }
    function fxClass(key) {
      const f = fx.get(key);
      return f ? ` ${f.cls}` : "";
    }
    // the seat whose event is being played, which colors its flights
    let actor = -1;
    function fly(from, to, html) {
      flights.push({ from, to, html, seat: actor });
    }
    // a slot "s:<seat>:<slot>", a hand "h:<seat>", or a pile
    function spot(key) {
      const [kind, a, b] = key.split(":");
      if (kind === "h") return doc.querySelector(`#table .hand[data-hand="${a}"]`);
      if (kind === "s") return doc.querySelector(`#table [data-seat="${a}"][data-slot="${b}"]`);
      return $(key);
    }
    // each flight is a card-sized ghost over the target, started at the
    // source's offset and animated home by css
    function launch() {
      for (const f of flights) {
        const a = spot(f.from);
        const b = spot(f.to);
        if (!a || !b) continue;
        const from = a.getBoundingClientRect();
        const to = b.getBoundingClientRect();
        const size = f.from.startsWith("h:") ? to : from;
        const el = doc.createElement("div");
        el.className = "ghost";
        el.innerHTML = f.html;
        el.style.left = `${to.left + (to.width - size.width) / 2}px`;
        el.style.top = `${to.top + (to.height - size.height) / 2}px`;
        el.style.width = `${size.width}px`;
        el.style.height = `${size.height}px`;
        el.style.setProperty("--dx", `${from.left + from.width / 2 - (to.left + to.width / 2)}px`);
        el.style.setProperty("--dy", `${from.top + from.height / 2 - (to.top + to.height / 2)}px`);
        if (f.seat >= 0) el.style.setProperty("--seat", SEAT_COLORS[f.seat % SEAT_COLORS.length]);
        $("fx").append(el);
        win.setTimeout(() => el.remove(), FLY_MS);
      }
      flights = [];
    }

    // marks, flights, and the sound for one new event (UI-24, UI-27); `at`
    // staggers the sounds of several events arriving in one view
    function effect(e, g, at) {
      const p = e.payload || {};
      const seat = g.seats.findIndex((s) => s.player === e.player);
      actor = seat;
      const slot = (s, n) => `s:${s}:${n}`;
      switch (e.kind) {
        case "start":
          return play("shuffle", at);
        case "draw":
          mark("deck", "fx-pulse");
          fly("deck", `h:${seat}`, back());
          return play("slide", at);
        case "take":
          mark("discard", "fx-pulse");
          fly("discard", `h:${seat}`, face(p.value));
          return play("slide", at);
        case "swap":
          mark(slot(p.seat, p.slot), "fx-flip");
          fly(slot(p.seat, p.slot), "discard", face(p.discarded));
          return play("flip", at);
        case "discard":
          mark("discard", "fx-land");
          fly(`h:${seat}`, "discard", face(p.value));
          return play("flip", at);
        case "peek":
          mark(slot(p.seat, p.slot), "fx-peek");
          return play("peek", at);
        case "blind_swap":
        case "look_swap": {
          const a = slot(p.seat, p.slot);
          const b = slot(p.target_seat, p.target_slot);
          mark(a, "fx-swap");
          mark(b, "fx-swap");
          fly(a, b, back());
          fly(b, a, back());
          return play("swap", at);
        }
        case "match": {
          const target = slot(p.seat, p.slot);
          if (!p.ok) {
            // a room that shows misses names the card's value (SET-13)
            if (typeof p.value === "number") mark(target, "fx-miss", p.value, MISS_SHOW_MS);
            else mark(target, "fx-miss");
            if (p.penalty) {
              const added = slot(seat, g.seats[seat].slots.length - 1);
              mark(added, "fx-flip");
              fly("deck", added, back());
            }
            return play("miss", at);
          }
          mark("discard", "fx-land");
          fly(target, "discard", face(p.value));
          if (typeof p.give_slot === "number") {
            mark(target, "fx-flip");
            fly(slot(seat, p.give_slot), target, back());
          }
          return play("match", at);
        }
        case "give": {
          const target = slot(p.target_seat, p.target_slot);
          mark(target, "fx-flip");
          fly(slot(p.seat, p.slot), target, back());
          return play("slide", at);
        }
        case "komino":
          mark("status", "fx-flash");
          return play("komino", at);
        case "scored":
          g.seats.forEach((s, i) => s.slots.forEach((c, n) => c && mark(slot(i, n), "fx-flip")));
          return play("shuffle", at);
      }
    }

    // whether another player's event touched one of your cards (UI-26)
    function aboutMe(e, g) {
      const p = e.payload || {};
      if (g.me === null) return false;
      if (e.kind === "blind_swap" || e.kind === "look_swap" || e.kind === "give") return p.target_seat === g.me;
      return (e.kind === "peek" || e.kind === "match") && p.seat === g.me;
    }

    function caption(lines) {
      const c = $("caption");
      c.innerHTML = lines.map((l) => `<div${l.mine ? ` class="about-you"` : ""}${seatStyle(l.seat)}>${esc(l.text)}</div>`).join("");
      c.hidden = false;
      win.clearTimeout(caption.timer);
      caption.timer = win.setTimeout(() => (c.hidden = true), CAPTION_MS);
    }

    // effects for the events newer than the last one seen in this game; the
    // first view only records where it starts (UI-23)
    function playEvents(before, g) {
      const events = view.events || [];
      const last = seenEvent;
      seenEvent = { game: g ? g.id : null, id: events.length ? events[0].id : 0 };
      if (!last || !g) return;
      const started = last.game !== g.id;
      const fresh = events.filter((e) => started || e.id > last.id).reverse();
      // marks follow every move, even ones too many to animate
      if (!started && marksOn()) fresh.forEach(followMarks);
      const lines = [];
      const said = [];
      let at = 0;
      for (const e of fresh.slice(-6)) {
        effect(e, g, at);
        at += 0.25;
        if (e.kind !== "ready") said.push(describe(e, g));
        if (e.player !== me && e.kind !== "ready") lines.push({ text: describe(e, g), mine: aboutMe(e, g), seat: seatOfPlayer(g, e.player) });
        if (e.player === me && e.kind === "match" && !(e.payload || {}).ok && navigatorOf().vibrate) navigatorOf().vibrate(200);
      }
      if (lines.length) caption(lines);
      // the steps no event tells of
      if (started && g.status === "peeking" && g.me !== null) said.push(`memorize your ${nearRow(g)}, then press ready`);
      if (!started && g.status === "scoring" && before.status !== g.status) said.push("last chance to match");
      // a chime when your turn starts, and an alert if the page is hidden
      if (!started && myTurn(g) && !(inPlay(before) && before.turn === g.turn)) {
        play("turn", at);
        said.push("your turn");
        alertOn("your turn");
      }
      if (said.length) announce(said.join(". "));
      if (!myOwe(before) && myOwe(g)) alertOn("give a card for your match");
      if (started && g.me !== null) alertOn("a new game started");
    }

    // screen readers hear each new event, your own included, in one message
    // per view, since a second would cut off the first (UI-42)
    function announce(text) {
      const el = $("announce");
      // a changed text is read again even when it repeats
      el.textContent = el.textContent === text ? `${text}.` : text;
    }

    // ---------------------------------------------------------------- selection

    function setSel(next, text) {
      sel = next;
      if (text) showConfirm(text);
      render();
    }
    function hideConfirm() {
      $("confirm").hidden = true;
      backToPlace();
    }
    function clearSel() {
      sel = null;
      matchMode = false;
      hideConfirm();
      render();
    }
    function showConfirm(text) {
      $("confirm-text").textContent = text;
      if ($("confirm").hidden) keepPlace();
      $("confirm").hidden = false;
      $("confirm-ok").focus();
    }
    function confirmAction(action, text, key) {
      const g = game();
      if (g && TURN_ACTIONS.includes(action.type)) action = Object.assign({ turn_seq: g.turn_seq }, action);
      setSel({ key, action }, text);
    }

    function send(action) {
      if (!ws || ws.readyState !== win.WebSocket.OPEN) {
        toast("reconnecting, try again in a moment");
        return;
      }
      const msg = Object.assign({ ref: ++refCounter }, action);
      if (action.type === "match") {
        // the server bounds this by what it saw, so it only helps an honest page
        if (shown && shown.seq === action.seq) msg.reaction_ms = Math.max(0, Math.round(clock() - shown.at));
        claiming = { ref: msg.ref, seq: action.seq, seat: action.seat, slot: action.slot };
      }
      ws.send(JSON.stringify(msg));
    }

    function onResult(data) {
      if (claiming && data.ref === claiming.ref) {
        claiming = null;
        render();
      }
      if (data.ok) return;
      // a match that lost to a faster one says by how much (UI-43)
      if (data.code === "too_late") {
        return toast(/^too late: /.test(data.message || "") ? data.message : "too late, someone matched first");
      }
      toast(data.code === "stale" ? "the turn moved on; check the table and choose again" : data.message);
    }

    function onSlot(seat, slot) {
      const g = game();
      if (watching || !g || g.me === null) return;
      const mine = seat === g.me;
      const st = g.stage;

      // a right match on another hand waits for the card to give (RULE-19)
      const owe = myOwe(g);
      if (owe) {
        if (!mine || !filled(g, seat, slot)) return toast("tap one of your own cards to give");
        return confirmAction({ type: "give", slot },
          `give your card ${slot + 1} to ${seatOwner(g, owe.seat)} card ${owe.slot + 1}?`, oweKey(g));
      }
      // the second half of a blind swap
      if (sel && sel.blind) {
        if (mine) return setSel({ key: sel.key, blind: true, slot });
        return confirmAction({ type: "blind_swap", slot: sel.slot, seat, target_slot: slot },
          `blind swap your card ${sel.slot + 1} with ${seatOwner(g, seat)} card ${slot + 1}?`, sel.key);
      }

      if (!matchMode && myTurn(g)) {
        const k = turnKey(g);
        if ((st.kind === "drawn" || st.kind === "taken") && mine) {
          return confirmAction({ type: "swap", slot }, `swap ${heldName(g)} into your card ${slot + 1}?`, k);
        }
        if (st.kind === "special") {
          if (st.mv === "peek_own" && mine) return confirmAction({ type: "peek", seat, slot }, `peek at your card ${slot + 1}?`, k);
          if (st.mv === "peek_other" && !mine) return confirmAction({ type: "peek", seat, slot }, `peek at ${seatOwner(g, seat)} card ${slot + 1}?`, k);
          if (st.mv === "look_swap") return confirmAction({ type: "peek", seat, slot }, `look at ${seatOwner(g, seat)} card ${slot + 1}?`, k);
          if (st.mv === "blind_swap" && mine) return setSel({ key: k, blind: true, slot });
          return toast("that card can't be used for this move");
        }
        if (st.kind === "looked" && mine) {
          return confirmAction({ type: "look_swap", slot }, `swap your card ${slot + 1} with ${seatOwner(g, st.seat)} card ${st.slot + 1}?`, k);
        }
      }

      if (canMatch(g)) {
        const k = matchKey(g);
        const a = { type: "match", seq: g.discard_seq, seat, slot };
        // a waiting move is not used by a tap; say so where it could be
        // mistaken for one (UI-22)
        const earned = myTurn(g) && g.stage.kind === "earned" ? ` this is a match attempt, not ${MOVE_INFO[g.stage.mv].label}.` : "";
        if (!mine && !holdsCard(g)) return toast("you have no card to give");
        // fast match sends on the tap, with no confirm (UI-40)
        if (fast) {
          send(a);
          matchMode = false;
          return render();
        }
        if (!mine) {
          return confirmAction(a, `match ${seatOwner(g, seat)} card ${slot + 1} with the ${g.discard_top}?${earned} ` +
            `if you're right, you then give them one of your cards.`, k);
        }
        return confirmAction(a, `match your card ${slot + 1} with the ${g.discard_top}?${earned}`, k);
      }
    }

    // ---------------------------------------------------------------- render

    function isChosen(g, seat, slot) {
      if (!sel) return false;
      if (sel.blind) return seat === g.me && sel.slot === slot;
      const a = sel.action;
      switch (a.type) {
        case "swap":
        case "look_swap":
        case "give":
          return seat === g.me && a.slot === slot;
        case "peek":
          return a.seat === seat && a.slot === slot;
        case "blind_swap":
          return (seat === g.me && a.slot === slot) || (a.seat === seat && a.target_slot === slot);
        case "match":
          return (a.seat === seat && a.slot === slot) || (seat === g.me && a.give_slot === slot);
      }
      return false;
    }

    // own reveals light up while face up; anyone else's peek lights the slot
    // for everyone else until the same deadline, without the value
    function isPeeked(g, seat, slot, v) {
      const at = (r) => r.seat === seat && r.slot === slot;
      if ((g.reveals || []).some(at)) return v !== null;
      const p = (g.peeked || []).find(at);
      return Boolean(p) && live(p.until);
    }

    // someone else is looking at this card right now (UI-25)
    function othersPeek(g, seat, slot) {
      const at = (r) => r.seat === seat && r.slot === slot;
      if ((g.reveals || []).some(at)) return false;
      const p = (g.peeked || []).find(at);
      return Boolean(p) && live(p.until);
    }

    // `pos` places the card in its hand's grid; every card shows its slot
    // number, the one the log and confirms use (UI-31)
    function slotButton(g, seat, slot, pos) {
      const s = g.seats[seat].slots[slot];
      const fxc = fxClass(`s:${seat}:${slot}`);
      const no = `<span class="slot-no">${slot + 1}</span>`;
      if (s === null) {
        // a slot a right match emptied, waiting for the matcher's card
        const o = (g.owed || []).find((o) => o.seat === seat && o.slot === slot);
        const label = o ? `${seatOwner(g, seat)} card ${slot + 1}, waiting for ${o.from === g.me ? "your" : `${nameOf(g.seats[o.from].player)}'s`} card` : "empty slot";
        return `<span class="card empty${o ? " owed" : ""}${fxc}"${pos} data-seat="${seat}" data-slot="${slot}" aria-label="${esc(label)}">${no}</span>`;
      }
      const own = visibleValue(g, seat, slot);
      const missed = own === null ? fxShown(`s:${seat}:${slot}`) : null;
      const v = own === null ? missed : own;
      const chosen = isChosen(g, seat, slot);
      const peeked = isPeeked(g, seat, slot, v);
      const watched = othersPeek(g, seat, slot);
      const pending = Boolean(claiming) && claiming.seat === seat && claiming.slot === slot;
      let label = v === null ? `${seatOwner(g, seat)} card ${slot + 1}, face down` : `${seatOwner(g, seat)} card ${slot + 1}: ${cardLabel(v)}`;
      if (missed !== null) label += ", missed match";
      if (watched) label += ", being peeked at";
      if (pending) label += ", matching";
      // your own note of what a face down card is (SET-17)
      const noted = v === null && marksOn() ? markAt(seat, slot) : null;
      if (noted !== null) label += `, marked ${noted}`;
      const lock = g.seats[seat].locked ? `<span class="lock">locked</span>` : "";
      const badge = watched ? `<span class="eye-badge"><svg viewBox="0 0 34 16" aria-hidden="true">${eye(17, 8, "#2f6fd6")}</svg></span>` : "";
      const mark = noted !== null ? `<span class="mark">${noted}?</span>` : "";
      return `<button class="card${v === null ? " down" : ""}${chosen ? " sel" : ""}${pending ? " claiming" : ""}${peeked ? " peeked" : ""}${fxc}"${pos} data-seat="${seat}" data-slot="${slot}" aria-label="${esc(label)}">` +
        (v === null ? back() : face(v)) + no + lock + badge + mark + `</button>`;
    }

    // the near row holds slots 1 to floor(n / 2), the rows behind it the
    // rest, penalty slots farthest back (SET-5). Owners see the near row at
    // the bottom; a seated viewer sees other players across the table,
    // turned 180 degrees: near row on top, slot 1 top right (UI-30).
    function slotPos(g, seat, slot, count) {
      const cols = columns(g);
      const near = (g.hand_size || 4) - cols;
      // row back from the owner's near edge, and column from their left
      const [back, col] = slot < near ? [0, slot] : [1 + Math.floor((slot - near) / cols), (slot - near) % cols];
      if (seat !== g.me && g.me !== null) return ` style="grid-area: ${back + 1} / ${cols - col}"`;
      const rows = 1 + Math.ceil(Math.max(0, count - near) / cols);
      return ` style="grid-area: ${rows - back} / ${col + 1}"`;
    }

    function hand(g, seat, mine) {
      const s = g.seats[seat];
      const p = (view.members || []).find((m) => m.id === s.player) || {};
      let tag = "";
      if (s.forfeited) tag = " <span>(out)</span>";
      else if (g.status === "peeking") tag = ` <span>${s.ready ? "(ready)" : "(peeking)"}</span>`;
      if (s.score !== null && s.score !== undefined) tag = ` <span class="score${s.won ? " won" : ""}">${s.score}${s.won ? " won" : ""}</span>`;
      // the running total coming into this game, in a room playing to a target (SET-14)
      const target = view.room.settings && view.room.settings.target_score;
      const total = target && s.score === null ? ` <span class="total" title="running total">${s.carry || 0}/${target}</span>` : "";
      const slots = s.slots.map((_, i) => slotButton(g, seat, i, slotPos(g, seat, i, s.slots.length))).join("");
      const cols = columns(g);
      return `<div class="hand${mine ? " mine" : ""}${g.turn === seat && inPlay(g) ? " turn" : ""}" data-hand="${seat}"${seatStyle(seat)}>` +
        `<div class="who"><span class="dot${p.present ? " on" : ""}"></span><span class="who-name">${esc(mine ? "you" : p.name || "?")}</span>${tag}${total}</div>` +
        `<div class="slots${cols > 3 ? " wide" : ""}" style="--cols: ${cols}">${slots}</div></div>`;
    }

    // other hands around the table, clockwise from your left (UI-36): a
    // wide screen seats them on the left, across, and right; a narrow one
    // stacks them above the piles
    function opponents(g) {
      const n = g.seats.length;
      const from = g.me === null ? 0 : g.me + 1;
      const order = [];
      for (let i = 0; i < n; i++) if ((from + i) % n !== g.me) order.push((from + i) % n);
      const side = order.length < 3 ? 0 : Math.floor(order.length / 3);
      const left = order.slice(0, side);
      const right = order.slice(order.length - side);
      const top = order.slice(side, order.length - side);
      const group = (cls, seats) => `<div class="side ${cls}">${seats.map((i) => hand(g, i, false)).join("")}</div>`;
      return `<div class="opponents">${group("left", left)}${group("top", top)}${group("right", right)}</div>`;
    }

    // the newest discards under the top card, all of them public (RULE-28)
    function recentDiscards(g) {
      const older = (g.discard_recent || []).slice(1);
      if (!older.length) return "";
      return `<div class="recent" aria-label="earlier discards, newest first: ${older.join(", ")}">` +
        `<span>before</span>${older.map((v) => `<span class="card mini">${miniFace(v)}</span>`).join("")}</div>`;
    }

    // the handlers read the current view, since an unchanged table keeps
    // the buttons (and their handlers) from an earlier render
    function renderTable(g) {
      const t = $("table");
      if (!g) {
        paint(t, `<p>No game yet. The host starts one once at least two players are here.</p>`);
        return;
      }
      const top = g.discard_top;
      const card = g.stage.kind === "drawn" && myTurn(g) ? drawnCard(g) : null;
      const drawn = card === null ? ""
        : `<div class="pile"><span class="card" id="drawn">${face(card)}</span><span>drawn</span></div>`;
      // a matchable discard glows, fading as it ages (UI-41)
      const live = g.matchable && top !== null && canMatchAny(g) ? " live" : "";
      const fresh = paint(t,
        opponents(g) +
        `<div class="center"><div class="piles">` +
        `<div class="pile"><button class="card${fxClass("deck")}" id="deck" aria-label="draw pile, ${g.deck_count} cards">${back()}</button><span>${g.deck_count} left</span></div>` +
        `<div class="pile"><button class="card${live}${fxClass("discard")}" id="discard" data-seq="${g.discard_seq}" aria-label="discard pile${top === null ? ", empty" : ", " + cardLabel(top)}">${top === null ? "" : face(top)}</button><span>${g.matchable ? "matchable" : "discard"}</span></div>` +
        drawn + `</div>${recentDiscards(g)}</div>` +
        (g.me !== null ? hand(g, g.me, true) : ""));
      glow();
      if (!fresh) return;
      t.querySelectorAll("button[data-seat]").forEach((b) => {
        const seat = Number(b.dataset.seat);
        const slot = Number(b.dataset.slot);
        b.addEventListener("click", () => {
          // the click that ends a long press is not a tap
          const held = pressed && pressed.seat === seat && pressed.slot === slot && Date.now() - pressed.at < 1000;
          pressed = null;
          if (!held) onSlot(seat, slot);
        });
        // a long press or right click marks the card (SET-17)
        b.addEventListener("contextmenu", (e) => {
          if (!marksOn()) return;
          e.preventDefault();
          openMarks(seat, slot);
        });
        b.addEventListener("pointerdown", () => {
          if (!marksOn()) return;
          const timer = win.setTimeout(() => {
            pressed = { seat, slot, at: Date.now() };
            openMarks(seat, slot);
          }, LONG_PRESS_MS);
          const cancel = () => win.clearTimeout(timer);
          b.addEventListener("pointerup", cancel, { once: true });
          b.addEventListener("pointerleave", cancel, { once: true });
        });
      });
      $("deck").addEventListener("click", () => {
        const g = game();
        if (myTurn(g) && g.stage.kind === "start") confirmAction({ type: "draw" }, "draw from the deck?", turnKey(g));
      });
      $("discard").addEventListener("click", () => {
        const g = game();
        if (!myTurn(g) || g.stage.kind !== "start" || g.discard_top === null) return;
        if (!canTake(g)) return toast("you have no card to swap it for");
        confirmAction({ type: "take" }, `take the ${g.discard_top} from the discard pile?`, turnKey(g));
      });
      // a mark redrawn mid animation picks up where it was (UI-24)
      for (const [key, f] of fx) {
        const el = key === "status" ? null : spot(key);
        if (el) el.style.animationDelay = `-${Date.now() - f.at}ms`;
      }
    }

    // deadlines are server times, read against the corrected clock
    function secondsLeft(deadline) {
      return deadline ? Math.max(0, Math.ceil((deadline - Date.now() - skew) / 1000)) : null;
    }

    function renderStatus(g) {
      const el = $("status");
      el.classList.toggle("offline", offline);
      el.classList.toggle("fx-flash", fx.has("status"));
      if (offline) return paint(el, "reconnecting...");
      if (!g) return paint(el, watching ? "watching. no game yet." : "");
      const seated = g.me !== null;
      const turnName = g.turn === g.me ? "your" : `${nameOf(g.seats[g.turn].player)}'s`;
      let text = "";
      if (g.status === "peeking") {
        const wait = `play starts in ${secondsLeft(g.ready_deadline)}s or when everyone is ready.`;
        if (!seated) text = `players are memorizing their ${nearRow(g)}. ${wait}`;
        else if (g.seats[g.me].ready) text = `waiting for the others. ${wait}`;
        else text = `memorize your ${nearRow(g)}. ${wait}`;
      } else if (g.paused && watching) {
        // a player back in the room sets it going again at once (ROOM-21)
        text = "paused until a player is back";
      } else if (inPlay(g)) {
        text = `${turnName} turn`;
        if (g.turn_deadline) text += ` (${secondsLeft(g.turn_deadline)}s left)`;
        if (g.away_deadline) text += ` (away, skipping in ${secondsLeft(g.away_deadline)}s)`;
      } else if (g.status === "scoring") {
        text = `scoring in ${secondsLeft(g.score_at)}s, last chance to match`;
      } else {
        const w = g.seats.filter((s) => s.won).map((s) => (s.player === me && seated ? "you" : nameOf(s.player)));
        text = w.length ? `game over. winner: ${w.join(", ")}` : "game over";
      }
      let banner = g.caller !== null && g.status !== "scored"
        ? `<span class="komino">KOMINO called by ${esc(g.caller === g.me ? "you" : nameOf(g.seats[g.caller].player))}, ${plural(g.final_remaining.length, "turn")} left. </span>` : "";
      if (g.calling) banner = `<span class="komino">you called KOMINO; it takes effect when your turn ends. </span>`;
      paint(el, banner + esc(text));
    }

    // what to do next, shown above the action buttons (UI-33); a card owed
    // for a match comes first, since it can fall due on anyone's turn
    function hint(g) {
      const owe = myOwe(g);
      if (owe) {
        return { owe: true, text: `your match was right: tap one of your cards to give to ${seatOwner(g, owe.seat)} card ${owe.slot + 1}`,
          left: ` (${secondsLeft(owe.deadline)}s, then your highest card is given)` };
      }
      if (!myTurn(g)) return null;
      const st = g.stage;
      const say = (text) => ({ text });
      if (sel && sel.blind) return say("now tap another player's card");
      if (st.kind === "start") return say(canTake(g) ? "draw from the deck or take the discard" : "draw from the deck");
      if (st.kind === "drawn") return say(holdsCard(g) ? "tap one of your cards to swap, or discard" : "discard the card you drew");
      if (st.kind === "taken") return say(holdsCard(g) ? "tap one of your cards to swap" : "you have no card left to swap, so put it back");
      if (st.kind === "earned") {
        const label = MOVE_INFO[st.mv].label;
        return say(`${label} is earned but not started: press use ${label} to start it, or end turn. ` +
          `tapping a card now is a match attempt on the ${g.discard_top}`);
      }
      if (st.kind === "special") {
        return say({
          peek_own: "tap one of your cards to peek",
          peek_other: "tap another player's card to peek",
          blind_swap: "tap your card, then another player's card",
          look_swap: "tap any card to look at it",
        }[st.mv] + ", or skip");
      }
      if (st.kind === "looked") return say("tap your card to swap with it, or keep yours");
      return null;
    }

    // the words are a live region, so the seconds sit outside it (UI-42)
    function renderPrompt(g) {
      const h = !watching && g && g.me !== null && g.status !== "scored" ? hint(g) : null;
      paint($("prompt-text"), h ? esc(h.text) : "");
      paint($("prompt-left"), h && h.left ? esc(h.left) : "");
      $("prompt").classList.toggle("owe", Boolean(h && h.owe));
    }

    function button(label, onClick, opts) {
      const b = doc.createElement("button");
      b.textContent = label;
      if (opts && opts.cls) b.className = opts.cls;
      if (opts && opts.disabled) b.disabled = true;
      if (opts && opts.title) b.title = opts.title;
      b.addEventListener("click", onClick);
      return b;
    }

    // the buttons are rebuilt only when their labels or states change, and
    // each press runs the handler from the latest render
    function renderControls(g) {
      const specs = [];
      const add = (label, onClick, opts) => specs.push({ label, onClick, opts: opts || {} });
      if (!watching && g && g.me !== null) controlSpecs(g, add);
      controlHandlers = specs.map((s) => s.onClick);
      const sig = JSON.stringify(specs.map((s) => [s.label, s.opts]));
      if (painted.get("controls") === sig) return;
      painted.set("controls", sig);
      const c = $("controls");
      const at = focusIn(c);
      c.innerHTML = "";
      specs.forEach((s, i) => c.append(button(s.label, () => controlHandlers[i](), s.opts)));
      refocus(c, at);
    }

    function controlSpecs(g, add) {
      const seat = g.seats[g.me];
      const k = turnKey(g);
      if (g.status === "peeking" && !seat.ready) {
        add("ready", () => confirmAction({ type: "ready" }, "done memorizing your cards?", k), { cls: "primary" });
      }
      if (myTurn(g)) {
        const st = g.stage;
        if (st.kind === "start") {
          add("draw", () => confirmAction({ type: "draw" }, "draw from the deck?", k));
          if (canTake(g)) add(`take ${g.discard_top}`, () => confirmAction({ type: "take" }, `take the ${g.discard_top} from the discard pile?`, k));
        }
        // the last card it could go in for was given away (RULE-11)
        if (st.kind === "taken" && !holdsCard(g)) {
          add(`put back ${st.card}`, () => confirmAction({ type: "discard" }, `put ${heldName(g)} back and end your turn?`, k));
        }
        if (st.kind === "drawn") {
          const card = drawnCard(g);
          const move = card !== null && MOVES[card]
            ? `? ${MOVE_INFO[MOVES[card]].label} does not start on its own: press use ${MOVE_INFO[MOVES[card]].label} after, or end turn` : "?";
          add(card === null ? "discard" : `discard ${card}`,
            () => confirmAction({ type: "discard" }, `discard ${heldName(g)}${move}`, k));
        }
        if (st.kind === "earned") {
          const label = MOVE_INFO[st.mv].label;
          add(`use ${label}`, () => confirmAction({ type: "use_special" }, `start ${label} now? you then pick its card${st.mv === "blind_swap" ? "s" : ""}.`, k),
            { cls: `primary move-${st.mv}` });
          add("end turn", () => confirmAction({ type: "skip" }, `end your turn without using ${label}?`, k));
        }
        if (st.kind === "special") add("skip move", () => confirmAction({ type: "skip" }, "skip the special move?", k));
        if (st.kind === "looked") add("keep my cards", () => confirmAction({ type: "look_swap", slot: null }, "keep your cards and end the turn?", k));
      }
      // while a move waits to be used, taps on cards already match
      if (canMatch(g) && myTurn(g) && !["start", "earned"].includes(g.stage.kind)) {
        add(matchMode ? "cancel match" : `match ${g.discard_top}`, () => {
          matchMode = !matchMode;
          sel = null;
          hideConfirm();
          if (matchMode) toast(`tap a card you think is a ${g.discard_top}`);
          render();
        });
      }
      // a live peek the server still holds shows the button too, so a peek
      // whose value was lost to a reload can still be ended (SET-12)
      const held = (g.reveals || []).some((r) => live(r.until));
      if (held || shownPeeks().length) {
        add("hide card", () => {
          // forget the values; a peek can't be fetched again
          for (const k of shownPeeks()) secrets.delete(k);
          if (held) send({ type: "hide" });
          render();
        });
      }
      // komino can be called any time in your own turn; mid turn it lands
      // when the turn ends (RULE-22)
      const why = g.status !== "playing" ? "only during play" : !myTurn(g) ? "only on your turn"
        : g.calling ? "called; it takes effect when your turn ends" : "everyone must take a turn first";
      const ask = g.stage.kind === "start" ? "call KOMINO? everyone else gets one more turn."
        : "call KOMINO? it takes effect when this turn ends, then everyone else gets one more turn.";
      add(g.calling ? "KOMINO called" : "KOMINO", () => confirmAction({ type: "komino" }, ask, k),
        { cls: "komino-btn", disabled: !g.can_call, title: g.can_call ? "end the round" : why });
    }

    function renderMembers() {
      const ul = $("members");
      const host = view.room.host;
      const amHost = !watching && host === me;
      const g = game();
      const seats = g ? g.seats.map((s) => s.player) : [];
      const sig = JSON.stringify([host, amHost, view.members, seats]);
      if (painted.get("members") === sig) return;
      painted.set("members", sig);
      const at = focusIn(ul);
      ul.innerHTML = "";
      for (const m of view.members) {
        if (m.left && !m.removed) continue;
        const li = doc.createElement("li");
        const tags = [m.id === host ? "host" : "", m.id === me ? "you" : "", m.bot ? `bot, ${m.bot_level || "normal"}` : "", m.removed ? "removed" : ""].filter(Boolean).join(", ");
        const seat = seats.indexOf(m.id);
        li.innerHTML = `<span class="dot${m.present ? " on" : ""}"></span>${seat >= 0 ? `<span class="chip"${seatStyle(seat)}></span>` : ""}` +
          `<span>${esc(m.name)}</span><span class="tag">${esc(tags)}</span>`;
        if (amHost && m.id !== me) {
          if (m.removed) {
            li.append(button("unban", () => api("POST", `/komino/api/rooms/${code}/unban`, { player: m.id }).then(applyView).catch((e) => toast(e.message)), { cls: "small" }));
          } else {
            li.append(button("remove", () => {
              if (win.confirm(`remove ${m.name} from the room?`)) {
                api("POST", `/komino/api/rooms/${code}/remove`, { player: m.id }).then(applyView).catch((e) => toast(e.message));
              }
            }, { cls: "small" }));
          }
          li.lastChild.dataset.member = m.id;
        }
        ul.append(li);
      }
      refocus(ul, at);
    }

    function describe(e, g) {
      const p = e.payload || {};
      const who = e.player ? (e.player === me ? "you" : nameOf(e.player)) : "";
      const owner = (seat) => (g && g.seats[seat] ? (g.seats[seat].player === me ? "your" : `${nameOf(g.seats[seat].player)}'s`) : "a");
      switch (e.kind) {
        case "start": return `${who} started a game`;
        case "ready": return `${who} ${e.player === me ? "are" : "is"} ready`;
        case "play": return "play begins";
        case "draw": return `${who} drew a card`;
        case "take": return `${who} took the ${p.value}`;
        case "swap": return `${who} swapped into card ${p.slot + 1}, discarding ${p.discarded}`;
        case "discard": return `${who} discarded ${p.value}`;
        case "peek": return `${who} peeked at ${owner(p.seat)} card ${p.slot + 1}`;
        case "blind_swap": return `${who} blind swapped with ${owner(p.target_seat)} card ${p.target_slot + 1}`;
        case "look_swap": return `${who} swapped with ${owner(p.target_seat)} card ${p.target_slot + 1}`;
        case "skip": return `${who} skipped the move`;
        case "match": {
          // how fast the match was, as the server timed it (UI-43)
          const fast = typeof p.reaction_ms === "number" ? ` in ${p.reaction_ms}ms` : "";
          if (p.ok) return `${who} matched ${owner(p.seat)} ${p.value}${fast}`;
          const value = typeof p.value === "number" ? `, a ${p.value},` : "";
          return `${who} missed a match on ${owner(p.seat)} card ${p.slot + 1}${value} and took a penalty`;
        }
        case "give": return `${who} gave card ${p.slot + 1} to ${owner(p.target_seat)} card ${p.target_slot + 1}`;
        case "komino": return `${who} called KOMINO`;
        case "forfeit": return `${who} left the game`;
        case "away_skip": return `${who} ${e.player === me ? "were" : "was"} away; turn skipped`;
        case "timeout_skip": return `${who} ran out of time; turn skipped`;
        case "scored": {
          const names = (ids) => (ids || []).map((w) => (w === me ? "you" : nameOf(w))).join(", ");
          const match = p.match_over ? `; match won by ${names(p.match_winners)}` : "";
          return `game over: ${names(p.winners) || "no winner"}${match}`;
        }
      }
      return e.kind;
    }

    function renderLog(g) {
      paint($("log"), (view.events || []).map((e) => {
        const seat = seatOfPlayer(g, e.player);
        return `<li${seatStyle(seat)}${seat >= 0 ? ` class="by"` : ""}>${esc(describe(e, g))}</li>`;
      }).join(""));
    }

    // ---------------------------------------------------------------- summary
    //
    // At the end of a game: each player's score, running total, and what
    // they did, with the match so far as a chart (UI-38).

    function renderSummary(g) {
      const el = $("summary");
      if (!g || g.status !== "scored") {
        el.hidden = true;
        return paint(el, "");
      }
      el.hidden = false;
      const s = view.room.settings || {};
      const history = view.room.history || [];
      const name = (seat) => (g.seats[seat].player === me && g.me !== null ? "you" : nameOf(g.seats[seat].player));
      const totals = Boolean(s.target_score) || history.length > 1;
      const order = g.seats.map((_, i) => i).sort((a, b) => {
        const sa = g.seats[a].forfeited ? Infinity : g.seats[a].score;
        const sb = g.seats[b].forfeited ? Infinity : g.seats[b].score;
        return sa - sb || a - b;
      });
      const rows = order.map((i) => {
        const seat = g.seats[i];
        const t = seat.tally || {};
        const won = [seat.won ? "won" : "", seat.match_won ? "won the match" : ""].filter(Boolean).join(", ");
        return `<tr${seatStyle(i)}><td><span class="chip"></span>${esc(name(i))}${won ? ` <span class="won">${won}</span>` : ""}</td>` +
          `<td>${seat.forfeited ? "out" : seat.score}</td>${totals ? `<td>${seat.total === null || seat.total === undefined ? "" : seat.total}</td>` : ""}` +
          `<td>${t.matches || 0}</td><td>${t.misses || 0}</td><td>${t.penalties || 0}</td><td>${t.specials || 0}</td></tr>`;
      }).join("");
      let result = "";
      if (g.match_over) {
        const w = g.seats.map((x, i) => i).filter((i) => g.seats[i].match_won).map(name);
        result = `match over: ${w.join(", ")} won the match. the next game starts a new one.`;
      } else if (s.target_score) {
        result = `playing to ${s.target_score}. the match goes on.`;
      }
      paint(el, `<h2>game over</h2>${result ? `<p class="match-result">${esc(result)}</p>` : ""}` +
        `<div class="scroll"><table class="stats"><tr><th>player</th><th>score</th>${totals ? "<th>total</th>" : ""}` +
        `<th>matches</th><th>missed</th><th>penalties</th><th>specials</th></tr>${rows}</table></div>` +
        chart(g, history, s.target_score));
    }

    // running totals game by game, one line per player
    function chart(g, history, target) {
      if (history.length < 2) return "";
      const players = [];
      for (const e of history) for (const p of Object.keys(e.totals || {})) if (!players.includes(p)) players.push(p);
      const values = history.flatMap((e) => Object.values(e.totals || {}));
      const top = Math.max(target || 0, ...values, 1);
      const W = 320;
      const H = 140;
      const pad = 18;
      const x = (i) => pad + (i * (W - 2 * pad)) / (history.length - 1);
      const y = (v) => H - pad - (Math.max(0, v) * (H - 2 * pad)) / top;
      const color = (p) => {
        const seat = seatOfPlayer(g, p);
        return seat >= 0 ? SEAT_COLORS[seat % SEAT_COLORS.length] : "#999";
      };
      const lines = players.map((p) => {
        const pts = history.map((e, i) => (e.totals && typeof e.totals[p] === "number" ? `${x(i).toFixed(1)},${y(e.totals[p]).toFixed(1)}` : null))
          .filter(Boolean).join(" ");
        return `<polyline points="${pts}" fill="none" stroke="${color(p)}" stroke-width="2.5"/>`;
      }).join("");
      const goal = target
        ? `<line x1="${pad}" x2="${W - pad}" y1="${y(target)}" y2="${y(target)}" stroke="currentColor" stroke-dasharray="4 4" opacity=".5"/>` +
          `<text x="${W - pad}" y="${y(target) - 4}" text-anchor="end" font-size="10" fill="currentColor">${target}</text>` : "";
      const legend = players.map((p) => `<span style="--seat: ${color(p)}"><span class="chip"></span>${esc(p === me ? "you" : nameOf(p))}</span>`).join("");
      return `<figure class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="running totals over ${history.length} games">` +
        `<line x1="${pad}" x2="${W - pad}" y1="${H - pad}" y2="${H - pad}" stroke="currentColor" opacity=".3"/>${goal}${lines}</svg>` +
        `<figcaption>${legend}</figcaption></figure>`;
    }

    // e.g. "6 cards, 60s turns, 30s away grace, peeks until hidden" (SET-4)
    function settingsText(s) {
      if (!s) return "";
      return [
        `${s.hand_size} cards`,
        s.turn_limit_secs ? `${s.turn_limit_secs}s turns` : "no turn limit",
        `${s.away_grace_secs}s away grace`,
        s.reveal_secs ? `${s.reveal_secs}s peeks` : "peeks until hidden",
        s.show_misses === false ? "misses hidden" : "misses shown",
        s.target_score ? `play to ${s.target_score}` : "",
        s.caller_penalty ? `+${s.caller_penalty} for a losing call` : "",
        s.target_score && s.exact_reset ? "exact target halves" : "",
        s.memory_marks ? "marks allowed" : "",
      ].filter(Boolean).join(", ");
    }

    function renderStats() {
      const cols = [["games_played", "games"], ["wins", "wins"], ["komino_calls", "calls"], ["komino_wins", "call wins"],
        ["matches", "matches"], ["failed_matches", "missed"], ["special_moves", "specials"], ["cards_interacted", "cards"], ["forfeits", "forfeits"]];
      const rows = view.stats || [];
      if (!rows.length) return paint($("stats"), "<tr><td>no games yet</td></tr>");
      const gone = new Set(view.members.filter((m) => m.left || m.removed).map((m) => m.id));
      paint($("stats"), `<tr><th>player</th>${cols.map((c) => `<th>${c[1]}</th>`).join("")}</tr>` +
        rows.map((r) => `<tr><td>${esc(r.name)}${gone.has(r.player) ? " (gone)" : ""}</td>${cols.map((c) => `<td>${r[c[0]]}</td>`).join("")}</tr>`).join(""));
    }

    function render() {
      if (!view) return;
      const g = game();
      // every render (each view and each second) drops expired values
      syncSecrets(g);
      for (const [k, f] of fx) if (Date.now() - f.at >= f.ms) fx.delete(k);
      $("code").textContent = view.room.code;
      $("settings").textContent = settingsText(view.room.settings);
      const amHost = !watching && view.room.host === me;
      const canStart = amHost && (!g || g.status === "scored");
      // bots join the next game (BOT-1)
      $("bots").hidden = !amHost;
      $("start").hidden = !canStart;
      $("start").textContent = g ? "next game" : "start game";
      const n = view.observers || 0;
      $("observers").hidden = n === 0;
      $("observers").textContent = `${n} watching`;
      renderStatus(g);
      renderTable(g);
      renderPrompt(g);
      renderControls(g);
      renderTip(g);
      $("actionbar").hidden = !$("prompt").textContent && !$("controls").children.length && $("tip").hidden;
      renderSummary(g);
      renderMembers();
      renderLog(g);
      renderStats();
      renderName();
      renderAwake(g);
    }

    function applyView(v) {
      const before = game();
      view = v;
      if (typeof v.server_now === "number") skew = v.server_now - Date.now();
      const g = game();
      if (g && (!shown || shown.game !== g.id || shown.seq !== g.discard_seq)) {
        shown = { game: g.id, seq: g.discard_seq, at: clock(), wall: Date.now() };
      }
      // a pending match ends with its result, or once its discard is gone
      if (claiming && (!g || g.discard_seq !== claiming.seq)) claiming = null;
      if (!watching) loadMarks(g);
      // a pending action that no longer applies is dropped, with the reason
      if (!myOwe(before) && myOwe(g)) toast("your match was right: now tap one of your cards to give");
      if (sel && g) {
        if (keyNow(g, sel.key) !== sel.key) {
          sel = null;
          matchMode = false;
          hideConfirm();
          toast(before && before.discard_seq !== g.discard_seq ? "too late: the discard changed" : "that move is no longer available");
        }
      }
      playEvents(before, g);
      render();
      if (g && g.me !== null && g.status !== "scored" && !(before && before.id === g.id)) showHand();
      launch();
    }

    // a phone shows the other hands first, so a new game scrolls until your
    // own is clear of the action bar: the opening peek is timed (UI-45)
    function showHand() {
      const under = spot(`h:${game().me}`).getBoundingClientRect().bottom - $("actionbar").getBoundingClientRect().top;
      if (under <= 0) return;
      const calm = win.matchMedia("(prefers-reduced-motion: reduce)").matches;
      win.scrollBy({ top: under + 12, behavior: calm ? "auto" : "smooth" });
    }

    // a phone that locks its screen counts as away (ROOM-12), so the screen
    // stays on while you are in a game (UI-46). `wake` is a promise of the
    // lock, or of null when the browser refused
    let wake = null;
    function renderAwake(g) {
      const locks = navigatorOf().wakeLock;
      const want = Boolean(locks && g && g.me !== null && g.status !== "scored" && !closed && !pageHidden());
      if (want === Boolean(wake)) return;
      if (!want) {
        wake.then((lock) => lock && lock.release());
        wake = null;
        return;
      }
      const mine = locks.request("screen").then((lock) => {
        // the browser lets go of it when the page is hidden
        lock.addEventListener("release", () => {
          if (wake === mine) wake = null;
        });
        return lock;
      }).catch(() => null);
      wake = mine;
    }

    // ---------------------------------------------------------------- socket

    // the status line and the live region both say when the socket is down
    function setOffline(on) {
      if (offline === on) return;
      offline = on;
      announce(on ? "connection lost, reconnecting" : "connected again");
      renderStatus(game());
    }

    // why the room can't be had, when asking again won't help
    function refused(err) {
      if (err.code === "removed") gone("removed", "The host removed you from this room.");
      else if (err.code === "not_found") gone("room not found", `There is no room with code ${code}.`);
      else return false;
      return true;
    }

    // a refused socket looks the same as a lost connection, so ask over http
    // whether the room is still there for this player (RT-8)
    async function checkRoom() {
      try {
        await api("GET", `/komino/api/rooms/${code}${watching ? "/watch" : ""}`);
      } catch (err) {
        if (closed || refused(err)) return;
        if (err.code === "forbidden") gone("you're not in this room", "You left it, or you are signed in as another player now. Try again to join it.", true);
      }
    }

    function connect() {
      const proto = win.location.protocol === "https:" ? "wss" : "ws";
      ws = new win.WebSocket(`${proto}://${win.location.host}/komino/r/${code}${watching ? "/watch" : ""}/ws`);
      heard = null;
      let opened = false;
      ws.onopen = () => {
        opened = true;
        backoff = MIN_BACKOFF;
        setOffline(false);
      };
      ws.onmessage = (msg) => {
        const data = JSON.parse(msg.data);
        if (heard !== null || data.type === "beat") heard = Date.now();
        if (data.type === "view") applyView(data.view);
        else if (data.type === "removed") refused({ code: "removed" });
        else if (data.type === "full") gone("room is full", `${data.message}. Try again later.`);
        else if (data.type === "result") onResult(data);
        else if (data.type === "error") toast(data.message);
      };
      ws.onclose = () => {
        if (closed) return;
        setOffline(true);
        if (!opened) checkRoom();
        retry = win.setTimeout(connect, backoff);
        backoff = Math.min(backoff * 2, MAX_BACKOFF);
      };
    }

    function dropSocket() {
      win.clearTimeout(retry);
      if (!ws) return;
      ws.onclose = null;
      ws.close();
    }

    function quiet() {
      return heard !== null && Date.now() - heard > QUIET_MS;
    }

    // connect now instead of waiting out the backoff, once the page is back in
    // view or online, or its socket has gone quiet (RT-8, RT-22)
    function revive() {
      if (closed || !ws || pageHidden() || !(offline || quiet())) return;
      setOffline(true);
      dropSocket();
      backoff = MIN_BACKOFF;
      connect();
    }

    function disconnect() {
      closed = true;
      dropSocket();
      renderAwake(null);
    }

    // ---------------------------------------------------------------- account

    // in a room the name field edits this room's name (ACCT-12); anywhere
    // else, the default name (ACCT-11)
    function roomName() {
      return Boolean(code && !watching);
    }

    function myMember() {
      return ((view && view.members) || []).find((m) => m.id === me);
    }

    function renderName() {
      const input = $("name");
      if (doc.activeElement === input) return;
      const m = roomName() ? myMember() : null;
      const value = m ? m.name : defaultName;
      if (input.value !== value) input.value = value;
    }

    function renderAccount() {
      $("account-user").hidden = !username;
      $("account-user").textContent = username ? `signed in as ${username}` : "";
      $("account-btn").textContent = username ? "sign out" : "sign in";
    }

    // signin, signup, or recover (ACCT-18)
    function setAccountMode(next) {
      accountMode = next;
      const up = next === "signup";
      const recover = next === "recover";
      $("account-title").textContent = up ? "create an account" : recover ? "use a recovery code" : "sign in";
      $("account-submit").textContent = up ? "create account" : recover ? "set password and sign in" : "sign in";
      $("account-switch").textContent = up || recover ? "have an account? sign in" : "new here? create an account";
      $("account-forgot").hidden = next !== "signin";
      $("account-name-row").hidden = !up;
      $("account-code-row").hidden = !recover;
      $("account-code").required = recover;
      $("account-password-label").textContent = recover ? "new password" : "password";
      $("account-password").setAttribute("autocomplete", up || recover ? "new-password" : "current-password");
      $("account-about").textContent = up
        ? "Your player, rooms, and stats so far become the account's, so you can sign in on any device. Passwords are at least 8 characters."
        : recover
          ? "Enter the recovery code you saved and a new password. Your other devices are signed out."
          : "";
      $("account-error").textContent = "";
    }

    function openAccount() {
      setAccountMode("signin");
      $("account").hidden = false;
      $("account-username").focus();
    }

    function closeAccount() {
      $("account").hidden = true;
      $("account-password").value = "";
      $("account-code").value = "";
    }

    const ACCOUNT_URLS = {
      signin: "/komino/api/login",
      signup: "/komino/api/signup",
      recover: "/komino/api/account/recover",
    };

    async function submitAccount(e) {
      e.preventDefault();
      const body = { username: $("account-username").value, password: $("account-password").value };
      if (accountMode === "signup") body.name = $("account-name").value;
      if (accountMode === "recover") body.code = $("account-code").value;
      $("account-submit").disabled = true;
      try {
        const signed = await api("POST", ACCOUNT_URLS[accountMode], body);
        // a new identity: load the page again so the room and its socket
        // follow it, once a new recovery code is saved
        const reload = () => go(win.location.pathname);
        if (signed && signed.recovery_code) {
          closeAccount();
          showRecovery(signed.recovery_code, reload);
        } else {
          reload();
        }
      } catch (err) {
        $("account-error").textContent = err.message;
        $("account-submit").disabled = false;
      }
    }

    // a recovery code, shown once until the player says it is saved (ACCT-18).
    // `replaced` says that the one they had no longer works, when they didn't
    // ask for a new one
    let recoveryDone = null;
    function showRecovery(code, done, replaced = false) {
      recoveryDone = done;
      $("recovery-code").textContent = code;
      // absent from a page served before a deploy
      const note = $("recovery-replaced");
      if (note) note.hidden = !replaced;
      $("recovery").hidden = false;
      $("recovery-done").focus();
    }

    function closeRecovery() {
      $("recovery").hidden = true;
      $("recovery-code").textContent = "";
      const done = recoveryDone;
      recoveryDone = null;
      if (done) done();
    }

    async function signOut() {
      try {
        await api("POST", "/komino/api/logout");
        go(win.location.pathname);
      } catch (err) {
        toast(err.message);
      }
    }

    // the account page (ACCT-17): rooms and stats for anyone, the rest for
    // an account
    function showAccountPage() {
      $("account-page").hidden = false;
      $("acct-anon").hidden = Boolean(username);
      $("acct-who").hidden = !username;
      $("acct-body").hidden = !username;
      $("acct-username").textContent = username || "";
      // lets a password manager file the new password under this account
      $("pw-username").value = username || "";
      loadAccount();
      loadStats();
    }

    const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

    async function loadAccount() {
      let a;
      try {
        a = await api("GET", "/komino/api/account");
      } catch (err) {
        $("rooms-error").textContent = err.message;
        return;
      }
      $("rooms-error").textContent = "";
      const rooms = a.rooms || [];
      $("acct-rooms").innerHTML = rooms.length
        ? rooms
            .map((r) => {
              const about = [
                r.host ? "host" : null,
                plural(r.members, "player"),
                r.playing ? "playing" : null,
                r.games ? `you played ${plural(r.games, "game")}, won ${r.wins}` : null,
              ]
                .filter(Boolean)
                .join(", ");
              const c = esc(r.code);
              return `<li><a href="/komino/r/${c}">${c}</a> <span class="about">${esc(about)}</span></li>`;
            })
            .join("")
        : "<li>none right now</li>";
      if (!username) return;
      $("acct-sessions").textContent = `(${plural(a.sessions, "device")})`;
      $("sessions-text").textContent = `Signed in on ${plural(a.sessions, "device")}, including this one.`;
      $("sessions-submit").disabled = a.sessions <= 1;
      const now = Date.now();
      $("acct-devices").innerHTML = (a.devices || [])
        .map((d) => {
          const used = d.current ? "this device" : `last used ${ago(Date.parse(d.last_used), now)}`;
          const out = d.current
            ? ""
            : ` <button type="button" class="link" data-device="${esc(d.id)}">sign out</button>`;
          return `<li title="${esc(d.agent)}">${esc(deviceName(d.agent))} <span class="about">${esc(used)}</span>${out}</li>`;
        })
        .join("");
      $("recovery-status").textContent = a.recovery
        ? "You have a recovery code. If you forget your password, it lets you set a new one."
        : "You have no recovery code, so a forgotten password can't be reset. Make one now.";
    }

    // a match time in seconds, "-" before any timed match
    function seconds(ms) {
      if (ms === null || ms === undefined) return "-";
      // rounded in whole hundredths first, so a band middle like 725 reads
      // 0.73s and not whatever toFixed makes of 0.725
      return `${(Math.round(ms / 10) / 100).toFixed(2)}s`;
    }

    // lifetime stats (STAT-11)
    async function loadStats() {
      let s;
      try {
        s = await api("GET", "/komino/api/account/stats");
      } catch (err) {
        $("stats-error").textContent = err.message;
        return;
      }
      const t = s.match_time || {};
      const rate = s.games_played ? ` (${Math.round((100 * s.wins) / s.games_played)}%)` : "";
      const items = [
        ["games played", s.games_played],
        ["games won", `${s.wins}${rate}`],
        ["cards drawn", s.draws],
        ["cards swapped", s.swaps],
        ["cards viewed", s.views],
        ["matches", s.matches],
        ["matched from others", s.others_matched],
        ["missed matches", s.failed_matches],
        ["average match time", seconds(t.average_ms)],
        // the top band holds everything from 5s up (STAT-9)
        ["median match time", t.median_ms >= 5000 ? "5s+" : seconds(t.median_ms)],
        ["games with bots", s.bot_games],
      ];
      $("stats-totals").innerHTML = items
        .map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(String(value))}</dd></div>`)
        .join("");
      const partners = s.partners || [];
      // games with partners since forgotten or deleted (STAT-10)
      const gone = s.partners_gone || 0;
      $("stats-partners").innerHTML = partners.length
        ? partners
            .map((p) => {
              const who = p.username && p.username !== p.name ? `${esc(p.name)} (${esc(p.username)})` : esc(p.name);
              return `<li>${who} <span class="games">${p.games} game${p.games === 1 ? "" : "s"}</span></li>`;
            })
            .join("")
        : gone
          ? ""
          : "<li>nobody yet</li>";
      $("stats-partners-gone").hidden = !gone;
      $("stats-partners-gone").textContent = gone
        ? `${partners.length ? "and " : ""}${plural(gone, "game")} with players no longer here`
        : "";
    }

    async function submitPassword(e) {
      e.preventDefault();
      $("pw-submit").disabled = true;
      $("pw-error").textContent = "";
      try {
        const r = await api("POST", "/komino/api/account/password", { current: $("pw-current").value, new: $("pw-new").value });
        $("pw-current").value = "";
        $("pw-new").value = "";
        toast("password changed; other devices are signed out");
        if (r && r.recovery_code) showRecovery(r.recovery_code, null, true);
        // the other devices are gone from the list
        loadAccount();
      } catch (err) {
        $("pw-error").textContent = err.message;
      }
      $("pw-submit").disabled = false;
    }

    async function submitUsername(e) {
      e.preventDefault();
      $("un-submit").disabled = true;
      $("un-error").textContent = "";
      try {
        const account = await api("POST", "/komino/api/account/username", {
          username: $("un-new").value,
          password: $("un-password").value,
        });
        username = account.username;
        defaultName = account.name;
        $("un-new").value = "";
        $("un-password").value = "";
        renderAccount();
        renderName();
        $("acct-username").textContent = username;
        $("pw-username").value = username;
        toast(`username is now ${username}`);
      } catch (err) {
        $("un-error").textContent = err.message;
      }
      $("un-submit").disabled = false;
    }

    async function submitRecovery(e) {
      e.preventDefault();
      $("recovery-submit").disabled = true;
      $("recovery-error").textContent = "";
      try {
        const r = await api("POST", "/komino/api/account/recovery", { password: $("recovery-password").value });
        $("recovery-password").value = "";
        showRecovery(r.recovery_code, loadAccount);
      } catch (err) {
        $("recovery-error").textContent = err.message;
      }
      $("recovery-submit").disabled = false;
    }

    async function signOutDevice(id) {
      $("sessions-error").textContent = "";
      try {
        await api("POST", "/komino/api/account/sign-out-device", { id });
        toast("signed out that device");
        await loadAccount();
      } catch (err) {
        $("sessions-error").textContent = err.message;
      }
    }

    async function signOutOthers() {
      $("sessions-error").textContent = "";
      try {
        const r = await api("POST", "/komino/api/account/sign-out-others");
        toast(`signed out ${plural(r.ended, "other device")}`);
        await loadAccount();
      } catch (err) {
        $("sessions-error").textContent = err.message;
      }
    }

    async function submitDelete(e) {
      e.preventDefault();
      if (!win.confirm("delete your account for good? this cannot be undone.")) return;
      $("delete-submit").disabled = true;
      $("delete-error").textContent = "";
      try {
        await api("POST", "/komino/api/account/delete", { password: $("delete-password").value });
        go("/komino");
      } catch (err) {
        $("delete-error").textContent = err.message;
        $("delete-submit").disabled = false;
      }
    }

    // the rules as this room plays them, read when opened (UI-34)
    function openGuide() {
      const s = view && view.room ? view.room.settings : null;
      $("guide-body").innerHTML = guideHtml(s || null);
      $("guide-room").textContent = s ? "as this room plays" : "rooms choose the hand size, timers, and peek time";
      $("guide").hidden = false;
      $("guide-close").focus();
    }
    function closeGuide() {
      $("guide").hidden = true;
    }

    // nothing more to show here; `again` offers another try when it may pass
    function gone(title, text, again = false) {
      $("lobby").hidden = true;
      $("room").hidden = true;
      $("gone").hidden = false;
      $("gone-title").textContent = title;
      $("gone-text").textContent = text;
      $("gone-retry").hidden = !again;
      disconnect();
    }

    // keyboard shortcuts (UI-39): letters press the matching control, digits
    // tap your own cards; nothing fires while typing or with a dialog open
    function onKey(e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target;
      if (t && /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName || "")) return;
      if (e.key === "?") {
        if ($("guide").hidden) openGuide();
        return;
      }
      const dialog = ["confirm", "guide", "marks", "account", "recovery"].some((id) => !$(id).hidden);
      if (dialog || !code) return;
      const g = game();
      const key = e.key.toLowerCase();
      if (KEYS[key]) {
        const b = [...$("controls").querySelectorAll("button")].find((b) => KEYS[key](b.textContent));
        if (b && !b.disabled) {
          e.preventDefault();
          b.click();
        }
        return;
      }
      if (/^[0-9]$/.test(e.key) && g && g.me !== null && !watching) {
        const slot = e.key === "0" ? 9 : Number(e.key) - 1;
        if (filled(g, g.me, slot) || myOwe(g)) {
          e.preventDefault();
          onSlot(g.me, slot);
        }
      }
    }

    // ---------------------------------------------------------------- lobby

    // the settings chosen for a new room (SET-1)
    function chosenSettings() {
      // an empty choice is off (turn limit) or until hidden (peek time)
      const secs = (id) => ($(id).value === "" ? null : Number($(id).value));
      return {
        hand_size: Number($("set-hand").value),
        turn_limit_secs: secs("set-turn"),
        away_grace_secs: Number($("set-away").value),
        reveal_secs: secs("set-reveal"),
        show_misses: $("set-misses").value === "shown",
        target_score: secs("set-target"),
        caller_penalty: Number($("set-penalty").value),
        exact_reset: $("set-exact").value === "on",
        memory_marks: $("set-marks").value === "on",
      };
    }
    function renderChoices() {
      $("set-summary").textContent = settingsText(chosenSettings());
    }

    // a hand as the opening peek shows it, with the best and the worst card
    // face up (UI-47)
    function showLobby() {
      $("lobby-hand").innerHTML = [back(), back(), face(-1), face(13)].map((c) => `<span class="card">${c}</span>`).join("");
      renderChoices();
      $("lobby").hidden = false;
    }

    // ---------------------------------------------------------------- wiring

    function wire() {
      $("confirm-cancel").addEventListener("click", clearSel);
      $("confirm-ok").addEventListener("click", () => {
        if (sel && sel.action) send(sel.action);
        clearSel();
      });
      // a tap outside the dialog is a cancel
      $("confirm").addEventListener("click", (e) => {
        if (e.target === $("confirm")) clearSel();
      });
      doc.addEventListener("keydown", (e) => {
        if (e.key !== "Escape") return;
        // a recovery code stays until the player says it is saved
        if (!$("recovery").hidden) return;
        if (!$("account").hidden) return closeAccount();
        if (!$("marks").hidden) return closeMarks();
        if (!$("guide").hidden) return closeGuide();
        clearSel();
      });
      doc.addEventListener("keydown", onKey);
      $("guide-btn").addEventListener("click", openGuide);
      $("marks-clear").addEventListener("click", () => pickMark(null));
      $("marks-cancel").addEventListener("click", closeMarks);
      $("marks").addEventListener("click", (e) => {
        if (e.target === $("marks")) closeMarks();
      });
      $("fast").addEventListener("click", () => setFast(!fast));
      $("alerts").addEventListener("click", () => setAlerts(!alerts));
      $("tip-ok").addEventListener("click", () => {
        const t = $("tip").dataset.tip;
        if (t && tipsSeen) tipsSeen.add(t);
        saveTips();
        render();
      });
      $("tip-off").addEventListener("click", () => {
        tipsSeen = null;
        saveTips();
        render();
      });
      doc.addEventListener("visibilitychange", () => {
        if (pageHidden()) return;
        alertOff();
        revive();
      });
      win.addEventListener("online", revive);
      $("gone-retry").addEventListener("click", () => go(win.location.pathname));
      $("guide-close").addEventListener("click", closeGuide);
      $("guide").addEventListener("click", (e) => {
        if (e.target === $("guide")) closeGuide();
      });
      doc.addEventListener("pointerdown", unlock, true);
      doc.addEventListener("keydown", unlock, true);
      renderSound();
      $("sound").addEventListener("click", () => setSound(!sound));

      $("name").addEventListener("change", async (e) => {
        try {
          if (roomName()) {
            // a blank room name shows the default again
            applyView(await api("POST", `/komino/api/rooms/${code}/name`, { name: e.target.value }));
            const m = myMember();
            e.target.value = m ? m.name : defaultName;
          } else {
            const r = await api("POST", "/komino/api/me", { name: e.target.value });
            defaultName = r.name;
            e.target.value = r.name;
          }
        } catch (err) {
          toast(err.message);
        }
      });

      $("account-btn").addEventListener("click", () => (username ? signOut() : openAccount()));
      $("account-close").addEventListener("click", closeAccount);
      $("account").addEventListener("click", (e) => {
        if (e.target === $("account")) closeAccount();
      });
      $("account-switch").addEventListener("click", () => setAccountMode(accountMode === "signin" ? "signup" : "signin"));
      $("account-forgot").addEventListener("click", () => setAccountMode("recover"));
      $("account-form").addEventListener("submit", submitAccount);
      $("recovery-done").addEventListener("click", closeRecovery);
      $("recovery-copy").addEventListener("click", async () => {
        try {
          await win.navigator.clipboard.writeText($("recovery-code").textContent);
          toast("recovery code copied");
        } catch (_) {
          toast("select the code to copy it");
        }
      });
      $("acct-signin").addEventListener("click", openAccount);
      $("sessions-submit").addEventListener("click", signOutOthers);
      $("acct-devices").addEventListener("click", (e) => {
        const b = e.target.closest("[data-device]");
        if (b) signOutDevice(Number(b.dataset.device));
      });
      $("username-form").addEventListener("submit", submitUsername);
      $("password-form").addEventListener("submit", submitPassword);
      $("recovery-form").addEventListener("submit", submitRecovery);
      $("delete-form").addEventListener("submit", submitDelete);

      // only needed cookies are set, so this is a notice, not a choice (ACCT-14)
      $("cookies").hidden = loadPref(win, COOKIES_KEY, "") === "ok";
      $("cookies-ok").addEventListener("click", () => {
        savePref(win, COOKIES_KEY, "ok");
        $("cookies").hidden = true;
      });

      $("settings-form").addEventListener("change", renderChoices);
      // one press makes one room
      $("create").addEventListener("click", async () => {
        $("create").disabled = true;
        try {
          const v = await api("POST", "/komino/api/rooms", chosenSettings());
          go(`/komino/r/${v.room.code}`);
        } catch (err) {
          $("create").disabled = false;
          toast(err.message);
        }
      });
      // going back from the room can show this page as it was left
      win.addEventListener("pageshow", () => ($("create").disabled = false));
      $("join-form").addEventListener("submit", (e) => {
        e.preventDefault();
        const c = $("join-code").value.trim().toUpperCase();
        if (c) go(`/komino/r/${c}`);
      });
      const copy = (url) => async () => {
        try {
          await win.navigator.clipboard.writeText(url());
          toast("link copied");
        } catch (_) {
          toast(url());
        }
      };
      $("copy").addEventListener("click", copy(() => view.room.url));
      $("copy-watch").addEventListener("click", copy(() => view.room.watch_url));
      $("start").addEventListener("click", () => send({ type: "start" }));
      $("add-bot").addEventListener("click", () =>
        api("POST", `/komino/api/rooms/${code}/bots`, { level: $("bot-level").value }).then((v) => {
          applyView(v);
          const g = game();
          toast(g && g.status !== "scored" ? "bot added; it plays from the next game" : "bot added");
        }).catch((e) => toast(e.message)));
      $("leave").addEventListener("click", async () => {
        if (!win.confirm("leave this room? if you are in a game you forfeit it.")) return;
        try {
          await api("POST", `/komino/api/rooms/${code}/leave`);
        } catch (err) {
          // already out of it, or the room is gone: nothing left to leave
          if (!["forbidden", "removed", "not_found"].includes(err.code)) return toast(err.message);
        }
        disconnect();
        go("/komino");
      });
    }

    async function start() {
      doc.title = title;
      wire();
      // countdowns, peek timeouts, and a socket that died quietly
      ticker = win.setInterval(() => {
        if (quiet()) revive();
        if (view && game() && game().status !== "scored") render();
      }, 1000);
      try {
        const who = await api("GET", "/komino/api/me");
        me = who.id;
        username = who.username || null;
        defaultName = who.name;
        $("name").value = who.name;
      } catch (err) {
        return gone("komino didn't load", err.message, true);
      }
      renderAccount();
      if (roomName()) {
        $("name-label").textContent = "name here";
        $("name").title = "your name in this room; leave blank for your default name";
      }
      if (accountPage) return showAccountPage();
      if (!code) return showLobby();
      $("room").hidden = false;
      if (watching) {
        doc.body.classList.add("watching");
        $("join-link").href = `/komino/r/${code}`;
      } else {
        // cached for the page; a failure here is retried at the first reveal
        await loadServerKey().catch(() => {});
      }
      try {
        applyView(watching
          ? await api("GET", `/komino/api/rooms/${code}/watch`)
          : await api("POST", `/komino/api/rooms/${code}/join`));
      } catch (err) {
        if (refused(err)) return;
        return gone("the room didn't load", err.message, true);
      }
      connect();
    }

    function stop() {
      win.clearInterval(ticker);
      disconnect();
    }

    return { start, stop };
  }

  if (typeof module === "object" && module.exports) {
    module.exports = {
      createKomino,
      face,
      back,
      cardLabel,
      guideHtml,
      openSealed,
      importServerKey,
      b64d,
      b64e,
      deviceName,
      ago,
    };
  } else {
    createKomino(root).start();
  }
})(typeof window === "undefined" ? globalThis : window);
