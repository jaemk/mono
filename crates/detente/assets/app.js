// The pages of detente for phones (spec/detente-web.md): the pull requests waiting, and one of
// them with its files in one scroll. Text from GitHub is put in as text, but for the HTML it
// renders from Markdown, which it has cleaned; the page's policy runs no script in it.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory;
  else factory(root);
})(typeof self === "undefined" ? this : self, function (window) {
  "use strict";
  const { document, location } = window;
  const LARGE = 600;
  const $ = (id) => document.getElementById(id);

  /** An element: `el("a", { href }, ...children)`. Children are nodes, text, or nothing. */
  function el(tag, attrs, ...children) {
    const made = document.createElement(tag);
    for (const [name, value] of Object.entries(attrs || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (name === "on") for (const [event, f] of Object.entries(value)) made.addEventListener(event, f);
      else made.setAttribute(name, value === true ? "" : value);
    }
    made.append(...present(children));
    return made;
  }
  const present = (children) => children.flat(2).filter((c) => c !== undefined && c !== null && c !== false);

  function ago(when, now) {
    const minutes = Math.floor((now - Date.parse(when)) / 60000);
    if (!(minutes >= 1)) return "now";
    if (minutes < 60) return `${minutes}m ago`;
    if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h ago`;
    return `${Math.floor(minutes / 60 / 24)}d ago`;
  }

  /** A patch's rows: `@` between hunks with the unchanged lines `skipped`, else the lines. */
  function parsePatch(patch) {
    const rows = [];
    let oldLine = 1;
    let newLine = 1;
    for (const line of patch.split("\n")) {
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(line);
      if (hunk) {
        const start = Number(hunk[2]);
        // A side without lines starts at the line before it.
        rows.push({ kind: "@", skipped: Math.max(start - newLine, 0), text: hunk[3] });
        [oldLine, newLine] = [Number(hunk[1]), start];
        continue;
      }
      const text = line.slice(1);
      if (line[0] === "+") rows.push({ kind: "+", now: newLine++, text });
      else if (line[0] === "-") rows.push({ kind: "-", was: oldLine++, text });
      else if (line[0] === " ") rows.push({ kind: " ", was: oldLine++, now: newLine++, text });
    }
    return rows;
  }

  /** The index of the row `thread` is under, or -1. */
  function rowOf(thread, rows) {
    if (thread.isOutdated || thread.subjectType === "FILE" || !thread.line) return -1;
    const side = thread.diffSide === "LEFT" ? "was" : "now";
    return rows.findIndex((row) => row[side] === thread.line);
  }

  async function ask(path) {
    const answer = await window.fetch(path, { headers: { accept: "application/json" } });
    const body = await answer.json().catch(() => ({}));
    if (answer.ok) return body;
    const error = new Error(body.error || `the server said ${answer.status}`);
    error.signedOut = answer.status === 401;
    throw error;
  }

  const signIn = () => `/login?next=${encodeURIComponent(location.pathname)}`;

  function show(...children) {
    $("view").replaceChildren(...present(children));
  }

  function fail(error) {
    $("bar").hidden = true;
    if (error.signedOut) {
      show(el("div", { class: "center" },
        el("h1", {}, "detente"),
        el("p", { class: "muted" }, "Review pull requests on your phone."),
        el("p", {}, el("a", { class: "button", href: signIn() }, "Sign in with GitHub"))));
      return;
    }
    show(el("div", { class: "center" },
      el("p", { role: "alert" }, error.message),
      el("p", {}, el("button", { on: { click: start } }, "Try again")),
      location.pathname !== "/" && el("p", {}, el("a", { href: "/" }, "All pull requests"))));
  }

  const STATES = {
    SUCCESS: ["good", "passed"], NEUTRAL: ["muted", "neutral"], SKIPPED: ["muted", "skipped"],
    FAILURE: ["bad", "failed"], ERROR: ["bad", "failed"], TIMED_OUT: ["bad", "timed out"],
    CANCELLED: ["bad", "cancelled"], ACTION_REQUIRED: ["bad", "needs action"],
    STARTUP_FAILURE: ["bad", "failed to start"], STALE: ["muted", "stale"],
    PENDING: ["wait", "running"], EXPECTED: ["wait", "waiting"],
    APPROVED: ["good", "approved"], CHANGES_REQUESTED: ["bad", "changes requested"],
    REVIEW_REQUIRED: ["wait", "review required"], COMMENTED: ["muted", "commented"],
    DISMISSED: ["muted", "dismissed"],
  };
  function state(name, before = "") {
    if (!name) return null;
    const [color, said] = STATES[name] || ["muted", name.toLowerCase().replaceAll("_", " ")];
    return el("span", { class: color }, before + said);
  }

  const counts = (of) => [
    el("span", { class: "good" }, `+${of.additions}`),
    el("span", { class: "bad" }, `-${of.deletions}`),
  ];
  const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
  const who = (user) => (user && user.login) || "ghost";
  const rollup = (pull) => pull.commits?.nodes?.[0]?.commit?.statusCheckRollup;

  // -------------------------------------------------------------------------
  // The pull requests
  // -------------------------------------------------------------------------

  /** The page of the pull request `text` names: its URL or `owner/name#12`. */
  function named(text) {
    const name = /^(?:https:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+)(?:#|\/pull\/)(\d+)(?:[/?#].*)?$/
      .exec(text.trim());
    return name && `/pr/${name[1]}/${name[2]}/${name[3]}`;
  }

  function pullRow(pull) {
    const repo = pull.repository.nameWithOwner;
    return el("a", { class: "row", href: `/pr/${repo}/${pull.number}` },
      el("span", { class: "muted small" }, `${repo} #${pull.number}`),
      el("b", {}, pull.title),
      el("span", { class: "facts small" },
        el("span", { class: "muted" }, `${who(pull.author)}, ${ago(pull.updatedAt, Date.now())}`),
        pull.isDraft && el("span", { class: "muted" }, "draft"),
        counts(pull),
        state(rollup(pull)?.state, "checks "),
        state(pull.reviewDecision)));
  }

  function section(title, found, none) {
    const pulls = found.nodes.filter((pull) => pull && pull.number);
    if (!pulls.length && !none) return [];
    const more = found.issueCount - pulls.length;
    return [
      el("h2", {}, `${title} (${found.issueCount})`),
      pulls.length ? pulls.map(pullRow) : el("p", { class: "pad muted" }, none),
      more > 0 && el("p", { class: "pad muted small" }, `${more} more on GitHub`),
    ];
  }

  async function home() {
    const [me, pulls] = await Promise.all([ask("/api/me"), ask("/api/pulls")]);
    const input = el("input", {
      name: "pull", placeholder: "PR URL or owner/repo#12", "aria-label": "Pull request",
      autocapitalize: "off", autocorrect: "off", spellcheck: "false",
    });
    const open = (event) => {
      event.preventDefault();
      const page = named(input.value);
      if (page) location.assign(page);
      else input.setCustomValidity("Not a pull request's URL or owner/repo#12");
      input.reportValidity();
    };
    input.addEventListener("input", () => input.setCustomValidity(""));
    const signOut = async () => {
      await window.fetch("/logout", { method: "POST" });
      start();
    };
    show(
      el("header", { class: "pad top" },
        el("h1", {}, "detente"),
        el("button", { on: { click: signOut } }, `Sign out ${me.login}`)),
      el("form", { class: "open", on: { submit: open } }, input, el("button", {}, "Open")),
      section("Waiting for your review", pulls.requested, "Nothing is waiting for you."),
      section("Yours", pulls.mine),
      section("Reviewed by you", pulls.reviewed),
      me.repositories && el("p", { class: "pad small" },
        el("a", { href: me.repositories, rel: "noopener" }, "Choose the repositories shown")));
  }

  // -------------------------------------------------------------------------
  // One pull request
  // -------------------------------------------------------------------------

  function text(html) {
    const body = el("div", { class: "text" });
    body.innerHTML = html;
    for (const link of body.querySelectorAll("a[href]")) {
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    }
    return body;
  }

  function said(comment, now) {
    return el("div", { class: "said" },
      el("div", { class: "small muted" },
        `${who(comment.author)}, ${ago(comment.createdAt || comment.submittedAt, now)} `,
        comment.state && comment.state !== "COMMENTED" && state(comment.state)),
      comment.bodyHTML && text(comment.bodyHTML));
  }

  function card(title, open, ...body) {
    return el("details", { class: "card", open },
      el("summary", {}, title), el("div", { class: "body" }, ...body));
  }

  function checks(pull) {
    const found = rollup(pull);
    if (!found) return null;
    const order = { bad: 0, wait: 1, good: 2, muted: 3 };
    const rows = (found.contexts?.nodes || []).filter(Boolean).map((check) => {
      const done = check.__typename !== "CheckRun" || check.status === "COMPLETED";
      const name = check.name || check.context;
      const how = state(done ? check.conclusion || check.state : "PENDING") || state("NEUTRAL");
      const url = check.detailsUrl || check.targetUrl;
      const link = url && el("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, name);
      return { order: order[how.className], row: el("div", { class: "check" }, link || name, " ", how) };
    });
    rows.sort((a, b) => a.order - b.order);
    return card(el("span", {}, "Checks ", state(found.state)), false, ...rows.map((r) => r.row));
  }

  function reviewers(pull) {
    const rows = (pull.latestReviews?.nodes || [])
      .map((review) => el("div", { class: "check" }, `${who(review.author)} `, state(review.state)));
    for (const request of pull.reviewRequests?.nodes || []) {
      const asked = request.requestedReviewer;
      if (asked) rows.push(el("div", { class: "check" }, `${asked.login || asked.name} `, el("span", { class: "wait" }, "requested")));
    }
    if (!rows.length) return null;
    return card(el("span", {}, "Reviewers ", state(pull.reviewDecision)), false, ...rows);
  }

  function conversation(pull, now) {
    // A review without text says nothing its threads or state do not.
    const reviews = pull.reviews.nodes.filter((r) => r.bodyHTML || r.state !== "COMMENTED");
    const all = [...pull.comments.nodes, ...reviews]
      .sort((a, b) => Date.parse(a.createdAt || a.submittedAt) - Date.parse(b.createdAt || b.submittedAt));
    const older = pull.comments.totalCount > pull.comments.nodes.length
      || pull.reviews.totalCount > pull.reviews.nodes.length;
    if (!all.length) return null;
    return card(`Conversation (${all.length})`, false,
      older && el("p", { class: "muted small" }, "Older comments are on GitHub."),
      ...all.map((comment) => said(comment, now)));
  }

  function threadBox(thread, now) {
    const found = thread.comments.nodes;
    const more = thread.comments.totalCount - found.length;
    const at = thread.line ? `line ${thread.line}` : thread.subjectType === "FILE" ? "file" : "";
    const about = [at, thread.isOutdated && "outdated", thread.isResolved ? "resolved" : "open",
      plural(thread.comments.totalCount, "comment")].filter(Boolean).join(", ");
    return el("details", { class: thread.isResolved ? "thread done" : "thread", open: !thread.isResolved },
      el("summary", {}, about),
      ...found.map((comment) => said(comment, now)),
      more > 0 && el("p", { class: "muted small" }, `${more} more on GitHub`));
  }

  /** A file's section, whose rows are made when it is first near the screen or opened. */
  function fileSection(file, threads, viewed, now) {
    const boxes = new Map();
    const body = el("div", { class: "diff" });
    const lines = file.additions + file.deletions;
    const unresolved = threads.filter((t) => !t.isResolved).length;
    const rows = file.patch ? parsePatch(file.patch) : [];
    let open = !viewed && Boolean(file.patch) && lines <= LARGE;
    let made = false;

    function make() {
      if (made) return;
      made = true;
      const under = new Map();
      const apart = [];
      for (const thread of threads) {
        const box = threadBox(thread, now);
        boxes.set(thread, box);
        const row = rowOf(thread, rows);
        if (row < 0) apart.push(box);
        else under.set(row, [...(under.get(row) || []), box]);
      }
      body.append(...apart);
      if (!file.patch) {
        const why = file.status === "renamed" && !lines
          ? "Renamed without changes." : "GitHub gives no diff: the file is binary or too large.";
        body.append(el("div", { class: "gap" }, why));
      }
      rows.forEach((row, i) => {
        if (row.kind === "@") {
          const skipped = row.skipped ? `${plural(row.skipped, "unchanged line")} ` : "";
          if (skipped || row.text) body.append(el("div", { class: "gap" }, skipped + row.text));
        } else {
          const kind = { "+": "ln add", "-": "ln del", " ": "ln" }[row.kind];
          body.append(el("div", { class: kind },
            el("span", { class: "n" }, String(row.now || row.was)),
            el("span", { class: "c" }, row.text || " ")));
        }
        body.append(...(under.get(i) || []));
      });
      body.style.minHeight = "";
    }

    const button = el("button", { "aria-expanded": String(open), on: { click: () => set(!open) } },
      el("span", { class: "path" }, file.from ? `${file.from} -> ${file.path}` : file.path),
      unresolved > 0 && el("span", { class: "wait small" }, plural(unresolved, "open comment")),
      el("span", { class: "facts small" }, counts(file), viewed && el("span", { class: "good" }, "viewed")));
    const element = el("section", { class: "file" }, button, body);

    function set(to) {
      open = to;
      if (open) make();
      body.hidden = !open;
      button.setAttribute("aria-expanded", String(open));
    }
    body.hidden = !open;
    if (open) {
      // Until its rows are made, about their height, so the scroll stays put.
      body.style.minHeight = `${rows.length * 18}px`;
      near(element, make);
    }
    return { file, viewed, threads, element, settle: () => open && make(), open: () => set(true), box: (t) => boxes.get(t) };
  }

  let watcher;
  const waiting = new Map();
  /** Calls `f` once `element` is near the screen. */
  function near(element, f) {
    if (!window.IntersectionObserver) return f();
    watcher = watcher || new window.IntersectionObserver((seen) => {
      for (const { target, isIntersecting } of seen) {
        if (!isIntersecting) continue;
        watcher.unobserve(target);
        waiting.get(target)?.();
        waiting.delete(target);
      }
    }, { rootMargin: "1500px" });
    waiting.set(element, f);
    watcher.observe(element);
  }

  /** The buttons going to the next open comment and the next file not viewed. */
  function bar(sections) {
    const open = sections.flatMap((s) => s.threads.filter((t) => !t.isResolved).map((thread) => ({ s, thread })));
    const files = sections.filter((s) => !s.viewed);
    // The files before it get their rows first, as growing later they would move it away.
    const go = (s, to) => {
      for (const before of sections.slice(0, sections.indexOf(s))) before.settle();
      s.open();
      to().scrollIntoView({ block: "start" });
    };
    let comment = -1;
    const nextComment = () => {
      comment = (comment + 1) % open.length;
      const { s, thread } = open[comment];
      go(s, () => s.box(thread));
    };
    const nextFile = () => {
      // The first below the one at the top of the screen, else around to the first.
      const next = files.find((s) => s.element.getBoundingClientRect().top > 8) || files[0];
      go(next, () => next.element);
    };
    $("bar").replaceChildren(
      el("button", { disabled: !open.length, on: { click: nextComment } }, `Next comment (${open.length})`),
      el("button", { disabled: !files.length, on: { click: nextFile } }, `Next file (${files.length})`));
    $("bar").hidden = false;
  }

  async function pullPage(path) {
    const api = `/api/pull/${path}`;
    // Marks are no reason to show nothing.
    const marks = ask(`${api}/viewed`).catch(() => []);
    const first = ask(`${api}/files?page=1`);
    first.catch(() => {});
    const pull = await ask(api);
    const now = Date.now();
    document.title = `${pull.title} #${pull.number}`;
    const status = pull.state === "OPEN" ? (pull.isDraft ? "draft" : "open") : pull.state.toLowerCase();
    const list = el("div", {});
    const progress = el("p", { class: "pad muted", role: "status" }, "Loading files...");
    const missing = pull.reviewThreads.totalCount - pull.reviewThreads.nodes.length;
    show(
      el("header", { class: "pad" },
        el("div", { class: "top small" }, el("a", { href: "/" }, "All pull requests"),
          el("a", { href: pull.url, target: "_blank", rel: "noopener noreferrer" }, "GitHub")),
        el("h1", {}, `${pull.title} `, el("span", { class: "muted" }, `#${pull.number}`)),
        el("div", { class: "facts small" },
          el("span", {}, status),
          el("span", { class: "muted" }, `${who(pull.author)}, ${ago(pull.createdAt, now)}`),
          el("span", { class: "muted" }, `${pull.headRefName} -> ${pull.baseRefName}`),
          el("span", {}, plural(pull.changedFiles, "file")), counts(pull),
          pull.state === "OPEN" && pull.mergeable === "CONFLICTING" && el("span", { class: "bad" }, "conflicts"))),
      pull.bodyHTML && card("Description", true, text(pull.bodyHTML)),
      checks(pull), reviewers(pull), conversation(pull, now),
      missing > 0 && el("p", { class: "pad muted small" }, `${missing} more review threads are on GitHub.`),
      list, progress);

    const viewed = new Set(await marks);
    const sections = [];
    for (let page = 1; page <= 30; page++) {
      const files = await (page === 1 ? first : ask(`${api}/files?page=${page}`));
      for (const file of files) {
        const threads = pull.reviewThreads.nodes.filter((t) => t.path === file.path);
        sections.push(fileSection(file, threads, viewed.has(file.path), now));
        list.append(sections.at(-1).element);
      }
      bar(sections);
      if (files.length < 100) break;
    }
    const left = pull.changedFiles - sections.length;
    if (left > 0) progress.textContent = `${left} more files are on GitHub.`;
    else progress.remove();
  }

  function start() {
    show(el("p", { class: "center muted", role: "status" }, "Loading..."));
    const pull = /^\/pr\/([^/]+\/[^/]+\/\d+)$/.exec(location.pathname);
    return (pull ? pullPage(pull[1]) : home()).catch(fail);
  }

  const started = start();
  return { started, parsePatch, rowOf, named, ago };
});
