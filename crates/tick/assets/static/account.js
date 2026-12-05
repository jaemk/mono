// tick accounts in the page (spec/tick-accounts.md): the header's sign in,
// the sign in and recovery code dialogs, and the account page.
//
// `createAccount(win)` takes the window (document, fetch, location) so tests
// can drive it under jsdom; `createAccountPage(win, account)` runs the
// account page's forms. A browser on the account page starts both at the
// bottom of this file; the main page starts its account from library.js.
(function (root) {
  "use strict";

  const API = "/tick/api";

  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

  /** A short name for a session's device from its user agent (TACCT-14). */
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

  /** How long ago `then` was, roughly (both in ms). */
  function ago(then, now) {
    const s = Math.max(0, Math.round((now - then) / 1000));
    if (s < 3600) return "within the hour";
    const h = Math.floor(s / 3600);
    if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
    const d = Math.floor(h / 24);
    return `${d} day${d === 1 ? "" : "s"} ago`;
  }

  const MODES = {
    signin: {
      title: "sign in",
      submit: "sign in",
      url: `${API}/login`,
      about: "",
    },
    signup: {
      title: "create an account",
      submit: "create account",
      url: `${API}/signup`,
      about:
        "Your settings, and the watches and timings you save, are kept on your account so you can sign in on any device. Usernames are 3-24 letters, digits, '_', '-', or '.'; passwords are at least 8 characters.",
    },
    recover: {
      title: "use a recovery code",
      submit: "set password and sign in",
      url: `${API}/account/recover`,
      about: "Enter the recovery code you saved and a new password. Your other devices are signed out.",
    },
  };

  /** `opts.go` replaces navigation, for tests (jsdom can't navigate). */
  function createAccount(win, opts = {}) {
    const doc = win.document;
    const $ = (id) => doc.getElementById(id);
    let enabled = false;
    let me = null;
    let mode = "signin";
    let recoveryDone = null;

    /** A json api call; a failure throws with the server's message and code. */
    async function api(method, url, body) {
      const resp = await win.fetch(url, {
        method,
        headers: body ? { "content-type": "application/json" } : {},
        body: body ? JSON.stringify(body) : undefined,
        credentials: "same-origin",
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw Object.assign(new Error(data.message || `request failed (${resp.status})`), {
          code: data.code,
          status: resp.status,
        });
      }
      return data;
    }

    const go = opts.go || ((url) => win.location.assign(url));
    const reload = () => go(win.location.pathname);

    function openDialog(d) {
      if (d.showModal) d.showModal();
      else d.setAttribute("open", "");
    }

    function closeDialog(d) {
      if (d.close) d.close();
      else d.removeAttribute("open");
    }

    function renderBar() {
      $("account-bar").hidden = !enabled;
      $("account-user").hidden = !me;
      $("account-user").textContent = me ? `signed in as ${me.username}` : "";
      $("account-btn").textContent = me ? "sign out" : "sign in";
    }

    function setMode(next) {
      mode = next;
      const m = MODES[next];
      const recover = next === "recover";
      $("account-title").textContent = m.title;
      $("account-submit").textContent = m.submit;
      $("account-switch").textContent = next === "signin" ? "new here? create an account" : "have an account? sign in";
      $("account-forgot").hidden = next !== "signin";
      $("account-code-row").hidden = !recover;
      $("account-code").required = recover;
      $("account-password-label").textContent = recover ? "new password" : "password";
      $("account-password").setAttribute("autocomplete", next === "signin" ? "current-password" : "new-password");
      $("account-about").textContent = m.about;
      $("account-error").textContent = "";
    }

    function openSignIn() {
      setMode("signin");
      $("account-submit").disabled = false;
      openDialog($("account"));
      $("account-username").focus();
    }

    function closeSignIn() {
      closeDialog($("account"));
      clearSecrets();
    }

    /** The password and code never outlive the dialog (TACCT-24). */
    function clearSecrets() {
      $("account-password").value = "";
      $("account-code").value = "";
    }

    async function submit(e) {
      e.preventDefault();
      const body = { username: $("account-username").value, password: $("account-password").value };
      if (mode === "recover") body.code = $("account-code").value;
      $("account-submit").disabled = true;
      try {
        const signed = await api("POST", MODES[mode].url, body);
        closeSignIn();
        // a new identity: load the page again, once a new code is saved
        if (signed.recovery_code) showRecovery(signed.recovery_code, reload);
        else reload();
      } catch (err) {
        $("account-error").textContent = err.message;
        $("account-submit").disabled = false;
      }
    }

    /** A new recovery code, shown until the player says it is saved (TACCT-13). */
    function showRecovery(code, done) {
      recoveryDone = done;
      $("recovery-code").textContent = code;
      $("recovery-copied").textContent = "";
      openDialog($("recovery"));
      $("recovery-done").focus();
    }

    function closeRecovery() {
      closeDialog($("recovery"));
      $("recovery-code").textContent = "";
      const done = recoveryDone;
      recoveryDone = null;
      if (done) done();
    }

    async function copyRecovery() {
      try {
        await win.navigator.clipboard.writeText($("recovery-code").textContent);
        $("recovery-copied").textContent = "copied";
      } catch {
        $("recovery-copied").textContent = "copy failed: select the code and copy it by hand";
      }
    }

    async function signOut() {
      try {
        await api("POST", `${API}/logout`);
        reload();
      } catch (err) {
        $("account-user").hidden = false;
        $("account-user").textContent = `sign out failed: ${err.message}`;
      }
    }

    /**
     * Find out whether accounts are on and who is signed in. Accounts off
     * (no api) or unreachable leave the page as it is without them.
     */
    async function load() {
      try {
        const body = await api("GET", `${API}/me`);
        enabled = true;
        me = body.username ? body : null;
      } catch {
        enabled = false;
        me = null;
      }
      renderBar();
      return me;
    }

    function start() {
      $("account-btn").addEventListener("click", () => (me ? signOut() : openSignIn()));
      $("account-form").addEventListener("submit", submit);
      $("account-close").addEventListener("click", closeSignIn);
      $("account").addEventListener("close", clearSecrets);
      $("account").addEventListener("click", (e) => {
        if (e.target === $("account")) closeSignIn();
      });
      $("account-switch").addEventListener("click", () => setMode(mode === "signin" ? "signup" : "signin"));
      $("account-forgot").addEventListener("click", () => setMode("recover"));
      $("recovery-done").addEventListener("click", closeRecovery);
      $("recovery-copy").addEventListener("click", copyRecovery);
      // escape must not dismiss a code the player has not saved yet
      $("recovery").addEventListener("cancel", (e) => e.preventDefault());
      renderBar();
    }

    return {
      start,
      load,
      api,
      go,
      openSignIn,
      showRecovery,
      me: () => me,
      enabled: () => enabled,
      // for tests
      state: () => ({ enabled, me, mode }),
    };
  }

  /** The account page's devices and forms (TACCT-27). */
  function createAccountPage(win, account) {
    const doc = win.document;
    const $ = (id) => doc.getElementById(id);
    const api = account.api;

    function note(id, text) {
      $(id).textContent = text;
    }

    function renderDevices(info) {
      const now = Date.now();
      $("acct-username").textContent = info.username;
      // lets a password manager file the new password under this account
      $("pw-username").value = info.username;
      $("acct-summary").textContent = `(${plural(info.watches, "watch")}, ${plural(info.timings, "timing")}, ${plural(info.uploads, "recording")})`;
      $("sessions-text").textContent = `Signed in on ${plural(info.sessions, "device")}, including this one.`;
      $("sessions-submit").disabled = info.sessions <= 1;
      $("recovery-status").textContent = info.recovery
        ? "You have a recovery code. If you forget your password, it lets you set a new one."
        : "You have no recovery code, so a forgotten password can't be reset. Make one now.";
      $("acct-devices").replaceChildren(
        ...info.devices.map((d) => {
          const li = doc.createElement("li");
          li.title = d.agent;
          li.append(deviceName(d.agent), " ");
          const about = doc.createElement("span");
          about.className = "hint";
          about.textContent = d.current ? "this device" : `last used ${ago(Date.parse(d.last_used), now)}`;
          li.append(about);
          if (!d.current) {
            const b = doc.createElement("button");
            b.type = "button";
            b.className = "link";
            b.textContent = "sign out";
            b.dataset.device = String(d.id);
            b.addEventListener("click", () => signOutDevice(d.id));
            li.append(" ", b);
          }
          return li;
        }),
      );
    }

    async function refresh() {
      try {
        renderDevices(await api("GET", `${API}/account`));
        note("acct-error", "");
      } catch (err) {
        note("acct-error", err.message);
      }
    }

    async function signOutDevice(id) {
      note("sessions-error", "");
      try {
        await api("POST", `${API}/account/sign-out-device`, { id });
        await refresh();
      } catch (err) {
        note("sessions-error", err.message);
      }
    }

    async function signOutOthers() {
      note("sessions-error", "");
      try {
        const r = await api("POST", `${API}/account/sign-out-others`);
        note("sessions-error", `signed out ${plural(r.ended, "other device")}`);
        await refresh();
      } catch (err) {
        note("sessions-error", err.message);
      }
    }

    /** Wire a form: `send` returns a promise, its error shows under the form. */
    function form(id, error, send) {
      const f = $(id);
      f.addEventListener("submit", async (e) => {
        e.preventDefault();
        const button = f.querySelector("button");
        button.disabled = true;
        note(error, "");
        try {
          await send();
        } catch (err) {
          note(error, err.message);
        }
        button.disabled = false;
      });
    }

    function start(me) {
      $("acct-anon").hidden = !!me;
      $("acct-body").hidden = !me;
      $("acct-signin").addEventListener("click", account.openSignIn);
      if (!me) return;
      $("sessions-submit").addEventListener("click", signOutOthers);
      form("username-form", "un-error", async () => {
        const a = await api("POST", `${API}/account/username`, {
          username: $("un-new").value,
          password: $("un-password").value,
        });
        $("un-new").value = "";
        $("un-password").value = "";
        note("un-error", `username is now ${a.username}`);
        // the header names the account too
        $("account-user").textContent = `signed in as ${a.username}`;
        await refresh();
      });
      form("password-form", "pw-error", async () => {
        await api("POST", `${API}/account/password`, { current: $("pw-current").value, new: $("pw-new").value });
        $("pw-current").value = "";
        $("pw-new").value = "";
        note("pw-error", "password changed; other devices are signed out");
        await refresh();
      });
      form("recovery-form", "recovery-error", async () => {
        const r = await api("POST", `${API}/account/recovery`, { password: $("recovery-password").value });
        $("recovery-password").value = "";
        account.showRecovery(r.recovery_code, refresh);
      });
      form("delete-form", "delete-error", async () => {
        if (!win.confirm("delete your account, watches, timings, and recordings for good? this cannot be undone.")) return;
        await api("POST", `${API}/account/delete`, { password: $("delete-password").value });
        account.go("/tick");
      });
      return refresh();
    }

    return { start, refresh };
  }

  if (typeof module === "object" && module.exports) {
    module.exports = { createAccount, createAccountPage, deviceName, ago, plural };
  } else {
    root.TickAccount = { createAccount, createAccountPage, deviceName, ago, plural };
    if (root.document.getElementById("account-page")) {
      const account = createAccount(root);
      account.start();
      account.load().then((me) => createAccountPage(root, account).start(me));
    }
  }
})(typeof window === "undefined" ? globalThis : window);
