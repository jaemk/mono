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
  /** The most lines of a whole file shown. */
  const WHOLE = 5000;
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

  // The site's icons, as strokes in a square of 24.
  const dot = (x, y, r) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
  const ICONS = {
    search: `${dot(11, 11, 7)}M20.5 20.5 16 16`,
    refresh: "M19.5 9A8 8 0 1 0 20 13M20 4v5h-5",
    reply: "M9 6 4 11l5 5M4 11h10a6 6 0 0 1 6 6v2",
    github: "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5",
    code: "M8 7l-5 5 5 5M16 7l5 5-5 5",
    issues: `${dot(12, 12, 9)}${dot(12, 12, 1)}`,
    pulls: `${dot(6, 6, 2.5)}${dot(6, 18, 2.5)}${dot(18, 18, 2.5)}M6 8.5v7M18 15.5V9a3 3 0 0 0-3-3h-3M14.5 3.5 12 6l2.5 2.5`,
    runs: `${dot(12, 12, 9)}M10 8.5l5.5 3.5-5.5 3.5z`,
    twist: "M9 6l6 6-6 6",
    folder: "M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
    file: "M13.5 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5zM13.5 3v5.5H19",
    branch: `${dot(7, 5.5, 2.5)}${dot(7, 18.5, 2.5)}${dot(17, 8, 2.5)}M7 8v8M17 10.5a5 5 0 0 1-5 5h-2`,
    side: "M4 5h16v14H4zM9.5 5v14",
    bell: "M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15zM10 21h4",
    up: "M12 19V5.5M6 11.5l6-6 6 6",
    above: "M6 15l6-6 6 6",
    below: "M6 9l6 6 6-6",
    done: "M5 12.5l4.5 4.5L19 7.5",
    share: "M12 15V4M8 8l4-4 4 4M5 12v7a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-7",
    ellipsis: `${dot(5, 12, 1)}${dot(12, 12, 1)}${dot(19, 12, 1)}`,
    past: "M4.5 8.5A8.3 8.3 0 1 1 3.7 13M4 3.5v5h5M12 8v4.5l3 2",
    release: `${dot(7.5, 7.5, 1)}M3 11V4a1 1 0 0 1 1-1h7l9.5 9.5a1 1 0 0 1 0 1.4l-6.6 6.6a1 1 0 0 1-1.4 0z`,
    commit: `${dot(12, 12, 3.5)}M2.5 12h6M15.5 12h6`,
    stack: "M12 3l9 5-9 5-9-5zM3.5 12.5 12 17l8.5-4.5M3.5 16.5 12 21l8.5-4.5",
    copy: "M9 9h11v11H9zM5.5 15H4V4h11v1.5",
    pencil: "M4 20v-4L15.5 4.5l4 4L8 20zM13 7l4 4",
    close: "M6 6l12 12M18 6 6 18",
    talk: "M4 5h16v11h-9l-4.5 4v-4H4z",
    quote: "M10 7H5v5h5zM10 12c0 3-1.5 4.5-4 5M19 7h-5v5h5zM19 12c0 3-1.5 4.5-4 5",
    list: `${dot(5, 6.5, 1)}${dot(5, 12, 1)}${dot(5, 17.5, 1)}M10 6.5h10M10 12h10M10 17.5h10`,
    link: "M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7L12 5M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7L12 19",
    suggest: "M5 3h14v18H5zM12 6.5v6M9 9.5h6M9 16.5h6",
    read: "M5 3h14v18H5zM8.5 8h7M8.5 12h7M8.5 16h4",
    "new-file": "M13.5 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5zM12 10.5v6M9 13.5h6",
    bin: "M5 7h14M9 7V4.5h6V7M7 7l1 13h8l1-13",
    after: "M4 5h16M12 9.5V20M7 15l5 5 5-5",
    before: "M4 19h16M12 14.5V4M7 9l5-5 5 5",
  };
  /** An icon, which says nothing: what it is on has a name. */
  function icon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    for (const [k, v] of Object.entries({ class: `icon ${name}`, viewBox: "0 0 24 24", "aria-hidden": "true" })) svg.setAttribute(k, v);
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", ICONS[name]);
    svg.append(path);
    return svg;
  }

  /** `n` bytes, in the unit it is read in. */
  const sized = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);

  function ago(when, now) {
    const minutes = Math.floor((now - Date.parse(when)) / 60000);
    if (!(minutes >= 1)) return "now";
    if (minutes < 60) return `${minutes}m ago`;
    if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h ago`;
    const days = Math.floor(minutes / 60 / 24);
    if (days < 14) return `${days}d ago`;
    if (days < 63) return `${Math.floor(days / 7)}w ago`;
    if (days < 730) return `${Math.floor(days / 30.44)}mo ago`;
    return `${Math.floor(days / 365.25)}y ago`;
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
        rows.push({ kind: "@", skipped: Math.max(start - newLine, 0), text: hunk[3], after: newLine });
        [oldLine, newLine] = [Number(hunk[1]), start];
        continue;
      }
      const text = line.slice(1);
      if (line[0] === "+") rows.push({ kind: "+", now: newLine++, text });
      else if (line[0] === "-") rows.push({ kind: "-", was: oldLine++, text });
      else if (line[0] === " ") rows.push({ kind: " ", was: oldLine++, now: newLine++, text });
      // "\\ No newline at end of file" is about the line before it.
      else if (line[0] === "\\" && rows.length) rows.at(-1).cut = true;
    }
    return rows;
  }

  /** The line a hunk starts at before the change, by its header's number and count: without lines it is the next one. */
  const startsAt = ([, line, count]) => Number(line) + (count === "0" ? 1 : 0);
  /** Gives where a line of the file that `patch` changes is after that. */
  function shifted(patch) {
    const moves = [];
    let at = 0;
    for (const line of patch.split("\n")) {
      const hunk = /^@@ -(\d+)(?:,(\d+))? /.exec(line);
      if (hunk) at = startsAt(hunk);
      else if (line[0] === "+") moves.push([at, 1]);
      else if (line[0] === "-") moves.push([at++, -1]);
      else if (line[0] === " ") at += 1;
    }
    return (number) => moves.reduce((to, [from, by]) => to + (from <= number ? by : 0), number);
  }

  /**
   * Which of the files that changed `since` a review changed by the pull request: the others are the base's
   * (DWEB-132). Given are its changes when it was reviewed (`was`) and `now`, and the files the base changed
   * between where those two start (`base`, null when that is not known). One whose changes say the same is left out only
   * when they are where the base's own put them. With `more` files now than are listed, one that is not is not told of.
   */
  function ownSince(since, { was, base }, now, more = false) {
    const [old, theirs] = [was, base || []].map((files) => new Map(files.map((file) => [file.path, file])));
    const says = (file) => file?.patch?.replace(/^@@.*$/gm, "@@");
    const starts = (file) => [...file.patch.matchAll(/^@@ -(\d+)(?:,(\d+))? /gm)].map(startsAt);
    // GitHub lists 300 of a range at most, so one that is not listed is not known then.
    const known = ({ path }) => base && (theirs.has(path) ? theirs.get(path).patch : base.length < 300);
    const stays = (before, after) => {
      const to = shifted(theirs.get(after.path)?.patch || "");
      const then = starts(before).map(to);
      return starts(after).every((at, i) => at === then[i]);
    };
    return since.filter(({ path }) => {
      const [before, after] = [old.get(path), now.get(path)];
      if (!before && !after) return more || was.length >= 300;
      return !says(after) || says(before) !== says(after) || !known(after) || !stays(before, after);
    });
  }

  /** What a line says without its white space. */
  const bare = ({ text }) => text.replace(/\s+/g, "");

  /** Whether `rows` of a patch have a line that changed only in white space. */
  function spacedIn(rows) {
    let gone = new Set();
    return rows.some((row) => {
      if (row.kind === "+") return gone.has(bare(row));
      if (row.kind === "-") gone.add(bare(row));
      else if (gone.size) gone = new Set();
      return false;
    });
  }

  /**
   * `rows` of a patch with the lines that changed only in white space as ones that did not change, and
   * without its parts where nothing else did (DWEB-129). A row that is `held` stays as it is.
   */
  function withoutSpaces(rows, held) {
    /** A run of removed lines, and of those added in their place. */
    const merged = (was, now) => compared(was.map(bare), now.map(bare)).flatMap((row) => {
      const [old, made] = [was[row.was - 1], now[row.now - 1]];
      return row.kind === " " && !held(old) && !held(made) ? { ...made, kind: " ", was: old.was } : present([old, made]);
    });
    const parts = [];
    for (let i = 0; i < rows.length;) {
      if (rows[i].kind === "@") parts.push([]);
      if ("@ ".includes(rows[i].kind)) {
        parts.at(-1).push(rows[i++]);
        continue;
      }
      const run = { "-": [], "+": [] };
      for (const kind of "-+") while (rows[i]?.kind === kind) run[kind].push(rows[i++]);
      parts.at(-1).push(...merged(run["-"], run["+"]));
    }
    // What is left out goes to the unchanged lines before the next part.
    let from = null;
    return parts.flatMap(([at, ...lines]) => {
      const after = from ?? at.after;
      const shows = lines.some((row) => row.kind !== " " || held(row));
      from = shows ? null : after;
      return shows ? [{ ...at, after, skipped: at.after + at.skipped - after }, ...lines] : [];
    });
  }

  const words = (list) => new Set(list.split(" "));
  /** Each family of languages' keywords, by the extensions written in it. */
  const KEYWORDS = [
    [/\.rs$/, words("as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod "
      + "move mut pub ref return self Self static struct super trait true type unsafe use where while")],
    [/\.(js|mjs|cjs|ts|tsx|jsx)$/, words("as async await break case catch class const continue debugger default delete do else "
      + "enum export extends false finally for from function if implements import in instanceof interface let new null of "
      + "return static super switch this throw true try type typeof undefined var void while with yield")],
    [/\.go$/, words("break case chan const continue default defer else fallthrough false for func go goto if import interface "
      + "map nil package range return select struct switch true type var")],
    [/\.py$/, words("and as assert async await break class continue def del elif else except False finally for from global if "
      + "import in is lambda None nonlocal not or pass raise return True try while with yield")],
    [/\.(rb|ex|exs)$/, words("alias and begin break case class def defmodule defp do else elsif end ensure false fn for if in "
      + "module next nil not or redo rescue retry return self super then true undef unless until when while yield")],
    [/(\.(sh|bash|zsh)|(^|\/)(Makefile|Dockerfile))$/, words("case do done elif else esac export fi for function if in local return then while")],
    [/\.sql$/, words("alter and as by create delete drop from group having inner insert into join left limit not null on or "
      + "order outer right select set table update values where")],
    [/\.(java|kt|kts|swift|c|h|cc|cpp|hpp|cs|scala|dart|php|zig|proto|lua|hs|pl|r|nix|tf)$/, words("abstract break case catch "
      + "class const continue default do else enum extends false final finally for fun func if implements import in interface "
      + "let namespace new nil null override package private protected public return static struct super switch template this "
      + "throw throws true try typename using val var virtual void when where while")],
  ];
  /** What the other kinds of file (data, markup) have of keywords. */
  const CONSTANTS = words("true false null");
  const LINE_COMMENT = { "//": /\.(rs|js|mjs|cjs|ts|tsx|jsx|go|java|kt|kts|swift|c|h|cc|cpp|hpp|cs|scala|dart|php|scss|zig|proto)$/,
    "#": /(\.(py|rb|sh|bash|zsh|ya?ml|toml|pl|r|nix|tf|conf|ex|exs)|(^|\/)(Makefile|Dockerfile|\.gitignore))$/,
    "--": /\.(sql|lua|hs)$/ };

  /** Prose has quotes and slashes of its own: only what these mark in it is told from the rest. */
  const PROSE = [
    // A heading or a list's mark, and code.
    [/\.(md|markdown|mdx)$/i, "(<!--.*?(?:-->|$))|(`+[^`]+`+)|((?!))|(^#{1,6} .*|^\\s*(?:[-*+]|\\d+[.)])(?= ))"],
    // A tag's name, and what an attribute is.
    [/\.(html?|xhtml|xml|svg)$/i, "(<!--.*?(?:-->|$))|((?<==)(?:\"[^\"]*\"?|'[^']*'?))|((?!))|((?<=<\\/?)[A-Za-z][\\w:.-]*)"],
  ];

  /**
   * How to find a file's comments, strings, numbers, and words, or null for plain text: a
   * pattern, with the file's keywords as its `words` (compared in lowercase when `lower`).
   */
  function grammar(path) {
    const prose = PROSE.find(([paths]) => paths.test(path));
    if (prose) return Object.assign(new RegExp(prose[1], "g"), { words: { has: () => true } });
    const comment = Object.keys(LINE_COMMENT).find((c) => LINE_COMMENT[c].test(path));
    if (!comment && !/\.(css|json)$/.test(path)) return null;
    const line = comment ? `${comment.replace(/[/]/g, "\\/")}.*|` : "";
    // Unquoted text of settings has apostrophes, after a letter.
    const quote = /\.rs$/.test(path) ? "'(?:\\\\.|[^'\\\\])'" : `${/\.(ya?ml|toml|conf)$/.test(path) ? "(?<!\\w)" : ""}'(?:\\\\.|[^'\\\\])*'?`;
    // A string of three quotes can go on over lines.
    const triple = /\.py$/.test(path) ? `"""[\\s\\S]*?(?:"""|$)|'''[\\s\\S]*?(?:'''|$)|` : "";
    const found = new RegExp(`(${line}\\/\\*.*?(?:\\*\\/|$))|(${triple}"(?:\\\\.|[^"\\\\])*"?|${quote}|\`[^\`]*\`?)|(\\b(?:0x[\\da-fA-F_]+|\\d[\\d_]*(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)\\b)|([A-Za-z_]\\w*)`, "g");
    found.words = (KEYWORDS.find(([paths]) => paths.test(path)) || [null, CONSTANTS])[1];
    found.lower = /\.sql$/.test(path);
    return found;
  }

  const MARKDOWN = /\.(md|markdown|mdx)$/i;
  /** What a line of each family of languages declares, as patterns of its indentation, the word for it, and its name. */
  const DECLARES = [
    [/\.rs$/, [/^(\s*)(?:pub(?:\([^)]*\))?\s+)?(?:(?:default|async|unsafe|const|extern(?:\s+"[^"]*")?)\s+)*(fn|struct|enum|union|trait|type|mod|macro_rules!)\s+([\w$]+)/,
      /^(\s*)(?:pub(?:\([^)]*\))?\s+)?(const|static)\s+(?:mut\s+)?(\w+)\s*:/,
      /^(\s*)(?:unsafe\s+)?(impl)(?:<(?:->|[^<>]|<[^<>]*>)*>)?\s+([^{]+?)\s*(?:\{.*|\bwhere\b.*)?$/]],
    [/\.(js|mjs|cjs|ts|tsx|jsx|mts|cts)$/, [/^(\s*)(?:(?:export|default|declare|abstract|async)\s+)*(function|class|interface|enum|type|namespace)\b\*?\s+([\w$]+)/,
      /^()(?:export\s+)?(const)\s+([\w$]+)\s*[:=]/, /^(\s*)(?:export\s+)?(const|let)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:function\b|\(.*=>|[\w$]+\s*=>)/,
      /^(\s+)()(?:(?:async|static|get|set|public|private|protected|readonly|override)\s+)*\*?(?!(?:if|for|while|switch|catch|with|return|function)\b)([\w$#]+)\s*\([^)]*\)\s*(?::[^{]+)?\{\s*$/]],
    [/\.py$/, [/^(\s*)(?:async\s+)?(def|class)\s+(\w+)/]],
    [/\.go$/, [/^()(func)\s+(?:\([^)]*\)\s*)?(\w+)/, /^()(type|const|var)\s+(\w+)/]],
    [/\.(rb|ex|exs)$/, [/^(\s*)(defmodule|defmacro|defp|def|class|module)\s+([\w.?!:]+)/]],
    [/\.(sh|bash|zsh)$/, [/^(\s*)()(?:function\s+)?([\w:.-]+)\s*\(\)/]],
    [/(^|\/)Makefile$/, [/^()()([\w./%-]+)\s*:(?!=)/]],
    [/\.sql$/, [/^(\s*)create\s+(?:or\s+replace\s+)?(?:unique\s+)?(table|view|function|index|type|trigger)\s+(?:if\s+not\s+exists\s+)?([\w."]+)/i]],
    [/\.(c|h|cc|cpp|hpp)$/, [/^(\s*)(?:typedef\s+)?(struct|class|enum|union|namespace)\s+(?:class\s+)?(\w+)\s*(?:[:{].*)?$/, /^()#\s*(define)\s+(\w+)/,
      /^()()(?!(?:return|else|if|for|while|switch|typedef|using)\b)[A-Za-z_][\w\s*&<>:,]*?[\s*&]([\w:~]+)\s*\([^;]*$/]],
    [/\.(java|kt|kts|swift|cs|scala|dart|php|zig|proto)$/, [new RegExp("^(\\s*)(?:(?:public|private|protected|internal|abstract|final|sealed|static|open|override|data|inline|suspend|partial|async|case"
      + "|fileprivate|mutating|pub|export)\\s+)*(class|interface|enum|record|struct|object|trait|protocol|extension|namespace|typealias|message|service|func|fun|fn|def|function)\\s+(?:<[^>]*>\\s*)?([\\w.$]+)"),
    /^(\s+)()(?:(?:public|private|protected|internal|static|final|override|abstract|async|virtual)\s+)+[\w<>[\],.? ]*?\b(\w+)\s*\([^;]*$/]],
  ];
  /**
   * What `lines` of the file at `path` declare, as each `line`, its `kind` and `name`, and how many it is in (`depth`): the
   * sections of Markdown, and of code what its lines say by themselves. None in a language that is not known.
   */
  function outline(path, lines) {
    const found = [];
    // The indentation, or the level, of each of those around the line.
    const around = [];
    const put = (at, line, kind, name) => {
      while (around.length && around.at(-1) >= at) around.pop();
      found.push({ line, kind, name, depth: around.length });
      around.push(at);
    };
    if (MARKDOWN.test(path)) {
      let fence = null;
      for (const [i, text] of lines.entries()) {
        const [, mark] = /^ {0,3}(`{3,}|~{3,})/.exec(text) || [];
        if (fence ? mark?.startsWith(fence) && !text.trim().replaceAll(fence[0], "") : mark) {
          fence = fence ? null : mark;
          continue;
        }
        const [, level, says] = (!fence && /^ {0,3}(#{1,6})[ \t]+(.*)$/.exec(text)) || [];
        const name = says?.replace(/(?:^|[ \t]+)#+[ \t]*$/, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*]/g, "").trim();
        if (name) put(level.length, i + 1, "", name);
      }
      return found;
    }
    const patterns = DECLARES.find(([paths]) => paths.test(path))?.[1] || [];
    for (const [i, text] of lines.entries()) {
      // One this long is of a file that was not written by hand.
      if (text.length > 400) continue;
      let is = null;
      for (const pattern of patterns) is = is || pattern.exec(text);
      if (is) put(is[1].replace(/\t/g, "    ").length, i + 1, is[2].toLowerCase(), is[3].trim());
    }
    return found;
  }

  /** What ends a comment or string `match` (of `kind`) left open at its line's end, if it did. */
  function leftOpen(match, kind) {
    for (const [start, end, of] of [["/*", "*/", "tc"], ["<!--", "-->", "tc"], ['"""', '"""', "ts"], ["'''", "'''", "ts"]]) {
      if (kind === of && match.startsWith(start) && !(match.length >= start.length + end.length && match.endsWith(end))) return [end, of];
    }
    return null;
  }

  /**
   * `text` as spans of its comments, strings, numbers, and keywords. `carry.open` is what
   * ends a comment or string begun on a line before, and is set to this line's.
   */
  function highlight(text, found, carry = {}) {
    if (!found || text.length > 2000) return [text];
    const parts = [];
    let at = 0;
    if (carry.open) {
      const [end, kind] = carry.open;
      const closed = text.indexOf(end);
      if (closed < 0) return text ? [el("span", { class: kind }, text)] : [];
      at = closed + end.length;
      parts.push(el("span", { class: kind }, text.slice(0, at)));
      carry.open = null;
    }
    found.lastIndex = at;
    for (let m = found.exec(text); m; m = found.exec(text)) {
      const word = m[4] && (found.lower ? m[4].toLowerCase() : m[4]);
      const kind = m[1] ? "tc" : m[2] ? "ts" : m[3] ? "tn" : found.words.has(word) ? "tk" : null;
      if (!kind) continue;
      if (m.index > at) parts.push(text.slice(at, m.index));
      parts.push(el("span", { class: kind }, m[0]));
      at = m.index + m[0].length;
      if (at === text.length) carry.open = leftOpen(m[0], kind);
    }
    if (at < text.length) parts.push(text.slice(at));
    return parts;
  }

  /** `text` cut into words, runs of spaces, and single other characters. */
  const tokens = (text) => text.match(/\w+|\s+|[^\w\s]/g) || [];

  /** Which of `a` and which of `b` are the longest run that both keep, in order. */
  function commonRun(a, b) {
    const runs = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--) {
      for (let j = b.length - 1; j >= 0; j--) {
        runs[i][j] = a[i] === b[j] ? runs[i + 1][j + 1] + 1 : Math.max(runs[i + 1][j], runs[i][j + 1]);
      }
    }
    const [same, other] = [new Set(), new Set()];
    for (let [i, j] = [0, 0]; i < a.length && j < b.length;) {
      if (a[i] === b[j]) {
        same.add(i);
        other.add(j);
        i += 1;
        j += 1;
      } else if (runs[i + 1][j] >= runs[i][j + 1]) i += 1;
      else j += 1;
    }
    return [same, other];
  }

  /**
   * All of `was` and `now`, both lists of lines, as the rows of a patch from the one to the other.
   * Between two changes too far apart to compare all is taken as changed.
   */
  function compared(was, now) {
    let start = 0;
    while (start < was.length && start < now.length && was[start] === now[start]) start += 1;
    let [a, b] = [was.length, now.length];
    while (a > start && b > start && was[a - 1] === now[b - 1]) {
      a -= 1;
      b -= 1;
    }
    const [old, made] = [was.slice(start, a), now.slice(start, b)];
    const [same, other] = old.length * made.length > 4e6 ? [new Set(), new Set()] : commonRun(old, made);
    const rows = [];
    const both = (i, j) => rows.push({ kind: " ", text: was[i], was: i + 1, now: j + 1 });
    for (let i = 0; i < start; i++) both(i, i);
    for (let [i, j] = [start, start]; i < a || j < b;) {
      if (i < a && !same.has(i - start)) {
        rows.push({ kind: "-", text: was[i], was: i + 1 });
        i += 1;
      } else if (j < b && !other.has(j - start)) {
        rows.push({ kind: "+", text: now[j], now: j + 1 });
        j += 1;
      } else {
        both(i, j);
        i += 1;
        j += 1;
      }
    }
    for (let k = 0; a + k < was.length; k++) both(a + k, b + k);
    return rows;
  }

  /** What makes `now` of `was`, as the rows of a patch, each change with 3 of the lines around it. */
  function lineChanges(was, now) {
    const rows = compared(was, now);
    const near = new Set();
    rows.forEach(({ kind }, i) => { if (kind !== " ") for (let k = i - 3; k <= i + 3; k++) near.add(k); });
    const shown = [];
    let skipped = 0;
    rows.forEach((row, i) => {
      if (!near.has(i)) {
        skipped += 1;
        return;
      }
      if (skipped) shown.push({ kind: "@", skipped, text: "" });
      skipped = 0;
      shown.push(row);
    });
    return shown;
  }

  /** The words changed in each removed line of `rows` whose place an added line takes, by its index. */
  function wordsIn(rows) {
    const differ = new Map();
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].kind !== "-") continue;
      const removed = i;
      while (rows[i + 1]?.kind === "-") i += 1;
      const added = i + 1;
      let adds = 0;
      while (rows[added + adds]?.kind === "+") adds += 1;
      for (let k = 0; k < Math.min(added - removed, adds, 50); k++) {
        const [was, now] = wordChanges(rows[removed + k].text, rows[added + k].text);
        differ.set(removed + k, was);
        differ.set(added + k, now);
      }
    }
    return differ;
  }

  /**
   * The parts of a removed line and of the added line in its place that differ, as `[start,
   * end)` ranges of characters: `[removed, added]`. None when the lines share too little to
   * be one line changed, or are too long to compare.
   */
  function wordChanges(was, now) {
    const [a, b] = [tokens(was), tokens(now)];
    if (!a.length || !b.length || a.length * b.length > 40000) return [[], []];
    const [same, other] = commonRun(a, b);
    const solid = (list) => list.filter((t) => /\S/.test(t)).length;
    const shared = solid([...same].map((i) => a[i]));
    if (shared * 3 < Math.max(solid(a), solid(b))) return [[], []];
    const ranges = (list, keep) => {
      const found = [];
      let at = 0;
      list.forEach((token, n) => {
        if (!keep.has(n)) {
          const last = found.at(-1);
          if (last && last[1] === at) last[1] += token.length;
          else found.push([at, at + token.length]);
        }
        at += token.length;
      });
      return found;
    };
    return [ranges(a, same), ranges(b, other)];
  }

  /**
   * `parts` (text and spans) with the characters in `ranges`, in order, marked as changed: one mark
   * for each range, over all of its parts.
   */
  function marked(parts, ranges) {
    if (!ranges.length) return parts;
    const made = [];
    let [at, n, mark] = [0, 0, null];
    for (const part of parts) {
      const plain = typeof part === "string";
      const text = plain ? part : part.textContent;
      for (let from = 0; from < text.length;) {
        while (n < ranges.length && ranges[n][1] <= at + from) [n, mark] = [n + 1, null];
        const [start, end] = ranges[n] || [Infinity, Infinity];
        const inside = start <= at + from;
        const to = Math.min((inside ? end : start) - at, text.length);
        const cut = text.slice(from, to);
        let piece = part;
        if (cut !== text) piece = plain ? cut : el("span", { class: part.className }, cut);
        if (inside && !mark) made.push(mark = el("mark", { class: "w" }));
        if (inside) mark.append(piece);
        else made.push(piece);
        from = to;
      }
      at += text.length;
    }
    return made;
  }

  const IMAGE = /\.(png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i;

  /** The index of the row `thread` is under, or -1. */
  function rowOf(thread, rows) {
    if (thread.isOutdated || thread.subjectType === "FILE" || !thread.line) return -1;
    const side = thread.diffSide === "LEFT" ? "was" : "now";
    return rows.findIndex((row) => row[side] === thread.line);
  }

  /** Whether `thread` starts on a line of the other side than it ends on: its first number is not one of the last's. */
  const mixed = (thread) => Boolean(thread.startDiffSide) && thread.startDiffSide !== thread.diffSide;

  /** The head's lines among a patch's `rows`, by number: the text of each and the `hunk` it is in. */
  function headLinesOf(rows) {
    const found = new Map();
    let hunk = 0;
    for (const { kind, now, text } of rows) {
      if (kind === "@") hunk += 1;
      else if (kind !== "-") found.set(now, { text, hunk });
    }
    return found;
  }

  // A thin line at the top of the page while anything is asked of the site.
  const under = el("div", { id: "progress", hidden: true });
  let asking = 0;
  const asks = (by) => {
    asking += by;
    if (!under.isConnected) document.body.append(under);
    under.hidden = asking === 0;
  };
  const UNREACHED = "The site could not be reached.";
  /**
   * `window.fetch`, saying in words when the site is not reached, or `lost` when what was sent may
   * have been. It waits a minute for an answer, as a phone's network can be slow, and two for a
   * write, which is more to GitHub.
   */
  const reach = (path, options = {}, lost = UNREACHED) => {
    asks(1);
    const off = () => window.navigator.onLine === false;
    const unsent = off();
    const patience = new window.AbortController();
    unanswered.add(patience);
    const late = window.setTimeout(() => patience.abort(), options.method === "POST" ? 120000 : 60000);
    return window.fetch(path, { ...options, signal: patience.signal }).then(versioned, () => {
      throw silent(unsent || (off() && lost === UNREACHED) ? "You are offline." : lost);
    }).finally(() => {
      window.clearTimeout(late);
      unanswered.delete(patience);
      asks(-1);
    });
  };
  /** Whether the browser was last told of someone signed in: an image's request can be the one that ended it. */
  function wasSignedIn() {
    try { return window.localStorage.getItem("detente:who") !== null; } catch { return false; }
  }
  /**
   * Has the browser drop the files it holds of a sign in that is over. Nothing waits for it, as
   * it takes a browser with much in its cache many seconds (DWEB-46).
   */
  function forgetFiles() {
    if (forgetting) return;
    forgetting = window.fetch("/forget", { method: "POST", keepalive: true }).catch(() => {}).finally(() => { forgetting = null; });
  }
  let forgetting = null;
  /** What ends each request that is not answered yet. */
  const unanswered = new Set();
  /** The version of this script, as the document names it (DWEB-41). */
  const version = new URLSearchParams(document.querySelector('script[src^="/app.js"]')?.getAttribute("src").split("?")[1]).get("v");
  /** Whether the site has a newer version than this page. */
  let outdated = false;
  /** Notes what version of the site `answer` is of: a newer one is kept for the pages after this. */
  function versioned(answer) {
    const now = answer.headers?.get("x-detente-version");
    if (now && now !== version && !outdated) {
      outdated = true;
      window.navigator.serviceWorker?.controller?.postMessage("renew");
    }
    if (answer.headers?.get("x-detente-forget") || (answer.status === 401 && wasSignedIn())) forgetFiles();
    return answer;
  }
  /** What is being sent, and what is asked before it is. */
  const sends = new Set();
  function underway(what) {
    const sent = what.finally(() => sends.delete(sent));
    sends.add(sent);
    return sent;
  }
  /**
   * Waits until what is being sent is answered, and its box emptied: boxes made before that have the text again,
   * to be sent twice.
   */
  async function answered() {
    while (sends.size) {
      await Promise.allSettled(sends);
      await new Promise((next) => { window.setTimeout(next); });
    }
  }
  /** Reads the page again, as the site has it now. What is shown stays until then, but for an error. */
  async function refreshed({ said } = {}) {
    if (sends.size) {
      const asked = visits;
      const waits = el("div", { class: "banner unread", role: "status" }, "Refreshing once what you sent is answered.");
      const late = window.setTimeout(() => $("view").append(waits), 1000);
      await answered();
      window.clearTimeout(late);
      waits.remove();
      // What was sent had the page read again itself, or another is shown.
      if (asked !== visits) return;
    }
    if (outdated) location.reload();
    else await start({ said, again: !$("view").querySelector(":scope > .skeleton, :scope > .center") });
  }
  const ask = (path) => reach(path, { headers: { accept: "application/json" } }).then((answer) => result(answer));
  /** What is said of a write that got no answer: tried again, it may be done twice. */
  const LOST = "No answer came from the site. This may have gone through: look before you try again.";
  /** The error of an answer that did not come, as `said`, which is `unsure` where what was sent may have been done. */
  const silent = (said) => Object.assign(new Error(said), { unsure: said === LOST });
  /** Who is signed in as this page has it, once that is known. */
  let sentAs = "";
  const send = (path, body, lost = path === "/api/preview" ? UNREACHED : LOST) => underway(reach(path, {
    method: "POST",
    // Another can have signed in since, in another tab.
    headers: { accept: "application/json", "content-type": "application/json", ...(sentAs && { "x-detente-login": sentAs }) },
    body: JSON.stringify(body),
  }, lost).then((answer) => {
    // What the reader does to the page shown is no news to them (DWEB-62).
    if (answer.ok && !/^\/api\/(viewed|preview)$/.test(path)) caughtUp(Date.parse(answer.headers?.get("date")) || Date.now());
    if (answer.ok && /^\/api\/(pull|repo)\//.test(path)) writable();
    return result(answer, lost);
  }));

  async function result(answer, lost = UNREACHED) {
    const body = await answer.json().catch((error) => {
      // One without a body is an answer, one cut off is not.
      if (answer.ok && error.name !== "SyntaxError") throw silent(lost);
      return {};
    });
    if (answer.ok) return body;
    // What is between the site and the browser gave up on it, and the site may go on.
    if (lost === LOST && answer.status >= 500 && !body.error) throw silent(lost);
    // The site says what is wrong of what it understood.
    const said = outdated ? "detente was updated since this page was opened: refresh it" : `the server said ${answer.status}`;
    const error = new Error(body.error || said);
    error.signedOut = answer.status === 401;
    error.status = answer.status;
    error.kind = body.kind;
    // GitHub did not answer the site either.
    error.unsure = body.kind === "unsure";
    error.retryAfter = body.retry_after;
    error.wider = body.wider;
    throw error;
  }

  /** The page shown, with the comment or line its address names, to come back to. */
  const shownAt = () => encodeURIComponent(location.pathname + location.search + location.hash);
  const signIn = () => `/login?next=${shownAt()}`;

  function show(...children) {
    const restore = stays && standing();
    stays = false;
    shownBy = visits;
    if (held) {
      held.unkey();
      held.unwatch();
      held = null;
      aim = () => {};
      readerAt = () => null;
      $("bar").hidden = true;
    }
    $("view").replaceChildren(...present(children));
    if (restore) restore();
  }

  /** What ends the keys and the timers of the page shown, until the one being read takes its place. */
  let held = null;

  /** Whether what is shown next is the page shown, read again. */
  let stays = false;
  /** How many pages of each list are shown, by its name, once more than the first are: as many are read again. */
  const deep = new Map();

  /**
   * Where the reader was on the last pages of this tab, by address: a phone drops a hidden tab, and going
   * back can read the page anew (DWEB-137).
   */
  const lastAt = {
    all() {
      try { return JSON.parse(window.sessionStorage.getItem("places")) || []; } catch { return []; }
    },
    of: (address) => lastAt.all().find(([of]) => of === address)?.[1] || null,
    keep(address, place) {
      const kept = lastAt.all();
      const others = kept.filter(([of]) => of !== address);
      if (!place && others.length === kept.length) return;
      if (place) others.push([address, place]);
      try { window.sessionStorage.setItem("places", JSON.stringify(others.slice(-20))); } catch { /* it starts at its top */ }
    },
  };
  const address = () => location.pathname + location.search;
  /** How the browser came to this document: "navigate", "reload", or "back_forward". */
  const CAME = window.performance.getEntriesByType?.("navigation")[0]?.type;
  /** Where the page being read is to be shown, until it is or the reader moved. */
  let bound = null;
  /** What the page shown has that can be found again: the rows of a list, or its cards where it is of those, and of any other page also what has an id. */
  const rowsShown = () => [...$("view").querySelectorAll(`a.row, .row a, .hit > a, summary${listed ? "" : ", [id]"}`)].filter((row) => !row.closest("[hidden], details:not([open]) > .body"));
  const rowName = (row) => row.getAttribute("href") || row.id || row.textContent;
  /** How much of the list shown is read, how far down the page is, and where its first rows on the screen are: the first may be gone by the time it is come back to. */
  function listAt() {
    if (window.scrollY < 1 && !deep.size) return null;
    const placed = rowsShown().map((row) => [row, row.getBoundingClientRect()]).filter(([, at]) => at.bottom > 0).slice(0, 5);
    return { pages: [...deep], down: window.scrollY, rows: placed.map(([row, at]) => [rowName(row), Math.round(at.top)]) };
  }
  /** Puts the page shown to where `listAt` said. */
  function backToRow({ down = 0, rows }) {
    const shown = new Map(rowsShown().reverse().map((row) => [rowName(row), row]));
    const [name, top] = rows.find(([name]) => shown.get(name)?.getBoundingClientRect().height) || [];
    const go = () => {
      const off = name ? shown.get(name).getBoundingClientRect().top - top : down - window.scrollY;
      if (off) window.scrollBy(0, off);
    };
    go();
    // What is made only now that it is near may be higher than was thought.
    if (arrive()) go();
  }
  const leaving = () => lastAt.keep(address(), bound || (ofPull ? readerAt() : listAt()));
  window.addEventListener("pagehide", leaving);

  /**
   * How the page stands: its cards open or closed, long texts shown whole, what is typed, and the focus.
   * Gives what puts the page made anew into the same state.
   */
  function standing() {
    const all = (which) => [...$("view").querySelectorAll(which)];
    const label = (node) => node.getAttribute("href") || node.getAttribute("aria-label") || node.textContent;
    // How many are in a card may change.
    const titleOf = (card) => card.querySelector("summary").textContent.replace(/ \([\d,]+\)$/, "");
    const cardsOf = () => all("details.card").map((card) => {
      const names = [];
      for (let at = card; at; at = at.parentElement.closest("details.card")) names.unshift(titleOf(at));
      return [names.join("\n"), card];
    });
    const fields = () => all("input[type=search], input[type=text]");
    const says = (card, what) => [...card.querySelectorAll("button.plain")].find((button) => button.textContent === what);
    const open = new Map(cardsOf().map(([name, card]) => [name, card.open]));
    const whole = new Set(cardsOf().filter(([, card]) => says(card, "Show less")).map(([name]) => name));
    const typed = new Map(fields().filter((field) => field.value !== field.defaultValue).map((field) => [label(field), field.value]));
    const on = $("view").contains(document.activeElement) && document.activeElement;
    const [named, from, till] = on ? [label(on), on.selectionStart, on.selectionEnd] : [];
    return () => {
      for (const [name, card] of cardsOf()) {
        if (open.has(name)) card.open = open.get(name);
        if (whole.has(name)) says(card, "Show all")?.click();
      }
      for (const field of fields()) {
        if (!typed.has(label(field))) continue;
        field.value = typed.get(label(field));
        field.dispatchEvent(new window.Event("input"));
      }
      const again = on && all(on.tagName).find((node) => label(node) === named);
      if (!again) return;
      again.focus({ preventScroll: true });
      if (typeof from === "number") again.setSelectionRange(from, till);
    };
  }

  /** What finds the pull requests that wait for the review of whom it ends with, as the first page lists them. */
  const WAITING = "is:open sort:updated-desc review-requested:";
  /** GitHub's own page of what a search for `q` finds. */
  const searchThere = (q, issues) => `https://github.com/search?${new URLSearchParams({ q, type: issues ? "issues" : "pullrequests" })}`;

  /** The page on GitHub of what the page here shows: where to go when it fails (DWEB-47). */
  function onGitHub() {
    const [, kind, owner, repo, number, ...more] = location.pathname.split("/");
    const asked = new URLSearchParams(location.search);
    const at = "https://github.com";
    if (kind === "commit" || kind === "compare") return `${at}/${owner}/${repo}/${kind}/${[number, ...more].join("/")}`;
    if (kind === "code" && asked.get("find")) return `${at}/search?${new URLSearchParams({ type: "code", q: `repo:${owner}/${repo} ${asked.get("find")}` })}`;
    if (kind === "code" || kind === "commits") {
      const path = [asked.get("ref") || "HEAD", asked.get("path")?.replace(/^\/+|\/+$/g, "")].filter(Boolean).join("/");
      return `${at}/${owner}/${repo}/${kind === "code" ? "tree" : kind}/${path.split("/").map(encodeURIComponent).join("/")}`;
    }
    if (kind === "user") return `${at}/${owner}`;
    if (kind === "releases") return `${at}/${owner}/${repo}/releases${asked.get("tag") ? `/tag/${encodeURIComponent(asked.get("tag"))}` : ""}`;
    if (kind === "run") return `${at}/${owner}/${repo}/actions/runs/${number}`;
    if (kind === "runs") return `${at}/${owner}/${repo}/actions`;
    if (kind === "branches") return `${at}/${owner}/${repo}/branches`;
    if (kind === "pr" && number === "new") return `${at}/${owner}/${repo}/compare`;
    if (kind === "pr" && number) return `${at}/${owner}/${repo}/pull/${number}${asked.get("commit") ? `/commits/${encodeURIComponent(asked.get("commit"))}` : ""}`;
    if (kind === "pr") return `${at}/${owner}/${repo}/pulls`;
    if (kind === "issue") return `${at}/${owner}/${repo}/issues/${number}`;
    if (kind === "issues") return `${at}/${owner}/${repo}/issues`;
    if (kind === "notifications") return `${at}/notifications${asked.get("repo") ? `?${new URLSearchParams({ query: `repo:${asked.get("repo")}` })}` : ""}`;
    if (kind === "search" && asked.get("q")) {
      if (asked.get("repos")) return `${at}/search?${new URLSearchParams({ type: "repositories", q: asked.get("q") })}`;
      return searchThere(asked.get("q"), Boolean(asked.get("issues")));
    }
    return `${at}/pulls`;
  }

  /** The tab of a repository each kind of page is under. */
  const UNDER = { code: "code", commit: "code", commits: "code", compare: "code", releases: "code", branches: "code", issue: "issues", issues: "issues", pr: "pulls", run: "runs", runs: "runs" };

  /**
   * The top of every page (DWEB-68): home, the repository the page is of with its code, issues,
   * pull requests, and runs, searching, reading the page again (a home screen app has no
   * reload), and the same page on GitHub. The address says it all, so it shows at once.
   */
  function masthead(github = onGitHub()) {
    const [, kind, owner, name] = location.pathname.split("/");
    const searched = kind === "search" && /(?:^|\s)repo:([\w.-]+\/[\w.-]+)/.exec(new URLSearchParams(location.search).get("q") || "")?.[1];
    const at = UNDER[kind] && owner && name ? `${owner}/${name}` : searched;
    const tab = searched ? (new URLSearchParams(location.search).get("issues") ? "issues" : "pulls") : UNDER[kind];
    const tabs = [["code", "Code", `/code/${at}`], ["issues", "Issues", `/issues/${at}`],
      ["pulls", [el("span", { class: "long" }, "Pull requests"), el("span", { class: "short" }, "PRs")], `/pr/${at}`], ["runs", "Actions", `/runs/${at}`]];
    const head = $("masthead") || el("header", { id: "masthead" });
    head.hidden = false;
    head.replaceChildren(...present([
      el("div", { class: "top" },
        el("a", { class: "brand", href: "/", "aria-label": "detente: all pull requests", title: "All pull requests" },
          el("img", { src: "/icon.svg", alt: "", width: 28, height: 28 }), !at && el("b", {}, "detente")),
        at && el("div", { class: "where" }, el("a", { href: `/user/${at.split("/")[0]}` }, el("span", { class: "muted" }, `${at.split("/")[0]}/`)),
          el("a", { href: `/code/${at}` }, el("b", {}, at.split("/")[1]))),
        el("span", { class: "tools" },
          el("a", { href: at ? searchPath(`repo:${at} `, tab === "issues") : "/search", "aria-label": "Search", title: "Search" }, icon("search")),
          el("button", { type: "button", "aria-label": "Refresh", title: "Refresh", on: { click: refreshed } }, icon("refresh")),
          el("a", { href: github, target: "_blank", rel: "noopener noreferrer", "aria-label": "Open on GitHub", title: "Open on GitHub" }, icon("github")))),
      at && el("nav", { class: "repo", "aria-label": "The repository" }, tabs.map(([is, label, href]) =>
        el("a", { href, "aria-current": is === tab ? "page" : undefined }, icon(is), label))),
      trail(),
    ]));
    if (!head.isConnected) $("view").before(head);
    // With large text not all fit.
    const on = head.querySelector("nav [aria-current]");
    if (on) inView(on);
  }

  function fail(error) {
    $("bar").hidden = true;
    if (error.signedOut) {
      $("masthead").hidden = true;
      forgetVisit();
      const [, kind, owner, repo, number] = location.pathname.split("/");
      const sought = kind === "search" && new URLSearchParams(location.search).get("q")?.trim();
      const what = UNDER[kind] && repo ? `see ${owner}/${repo}${/^\d+$/.test(number) && kind !== "run" ? ` #${number}` : ""}`
        : kind === "user" ? `see ${owner}` : kind === "notifications" ? "see your notifications" : sought && `search for ${sought}`;
      show(el("div", { class: "center" },
        el("h1", {}, "detente"),
        el("p", { class: "muted" }, what ? `Sign in to ${what}.` : "Review pull requests on your phone."),
        el("p", {}, el("a", { class: "button primary", href: signIn() }, "Sign in with GitHub")),
        error.wider && el("p", {}, el("a", { class: "button", href: signInPath(true) }, "Sign in with OAuth")),
        error.wider && el("p", { class: "small muted" }, WIDER),
        el("p", { class: "small links" }, location.pathname !== "/" && outside(onGitHub(), "Open on GitHub"), " ", el("a", { href: "/about" }, "About and privacy"))));
      return;
    }
    // Not found is most often a repository the app is not installed on: where to change that.
    const install = el("p", {});
    if ((error.status === 404 || error.kind === "not_installed") && /^\/(pr|issues?|commits?|compare|code|branches|releases|runs?)\//.test(location.pathname)) {
      ask("/api/me").then((me) => {
        const [lacks] = ofShown(me.missing);
        if (lacks) install.append(el("a", { class: "button", href: lacks.url }, "Give the app the permissions it lacks"));
        // With OAuth there is nothing to install: it is not there, or not theirs to see.
        else if (!me.wide && me.repositories) {
          install.append(el("a", { class: "button", href: me.repositories }, "Install the app on this repository"));
          if (me.wider) install.after(el("p", {}, el("a", { class: "button", href: signInPath(true) }, "Sign in with OAuth")));
        }
      }).catch(() => {});
    }
    const box = el("div", { class: "center" },
      el("p", { role: "alert" }, error.message),
      el("p", {}, el("button", { on: { click: refreshed } }, "Try again")),
      el("p", {}, outside(onGitHub(), "Open on GitHub")),
      install,
      location.pathname !== "/" && el("p", {}, el("a", { href: "/" }, "All pull requests")));
    show(box);
    // What got no answer is asked for again once there is a network.
    if (!error.status) window.addEventListener("online", () => { if (box.isConnected) refreshed(); }, { once: true });
  }

  /** Says over the page as it was that it could not be read again. */
  function unread(error) {
    $("view").querySelector(".unread")?.remove();
    const said = el("div", { class: "banner unread", role: "alert" }, el("span", {}, `${error.message.replace(/\.?$/, ".")} What is shown is from before.`),
      el("button", { type: "button", on: { click: () => {
        said.remove();
        refreshed();
      } } }, "Try again"),
      el("button", { type: "button", class: "plain", on: { click: () => said.remove() } }, "Later"));
    $("view").append(said);
  }

  /**
   * Asks `question` in place of the buttons of `row`, with `yes` and a way back, and runs `run`
   * when it is `yes`. In the page, as a dialog may be suppressed. It has the focus, so that it is
   * read out, and gives it back to the button pressed. `what` it is about shows over it.
   */
  function sure(row, question, yes, run, what = null) {
    const from = pressed;
    const back = () => {
      asked.replaceWith(row);
      from?.focus({ preventScroll: true });
    };
    const asked = el("div", { class: "buttons sure", role: "group", tabindex: "-1", "aria-label": question }, what, el("span", {}, parted(question)),
      el("button", { type: "button", class: "primary", on: { click: () => {
        back();
        run();
      } } }, yes),
      // Beside "Cancel run", "Cancel" could be either.
      el("button", { type: "button", class: "plain", on: { click: back } }, yes.startsWith("Cancel") ? "Go back" : "Cancel"));
    row.replaceWith(asked);
    asked.focus({ preventScroll: true });
    asked.scrollIntoView?.({ block: "nearest" });
  }

  /**
   * What `make` makes of the pull request, made again when it changes (`page.changed`), or
   * only when what `of` gives does: a card, and the line of quiet checks in it, stay open or
   * closed as they were.
   */
  function live(page, make, of = null) {
    const holder = el("div", {});
    let made;
    const folds = () => ["details", "details.quiet"].map((which) => holder.querySelector(which));
    const draw = () => {
      if (of && made === of()) return;
      made = of?.();
      const open = folds().map((fold) => fold?.open);
      const logs = [...holder.querySelectorAll(".log")].map((log) => [log, log.scrollTop]);
      holder.replaceChildren(...present([make()]));
      folds().forEach((fold, i) => { if (fold && open[i] !== undefined) fold.open = open[i]; });
      // One that is kept starts at its top when it is put back.
      for (const [log, at] of logs) log.scrollTop = at;
    };
    draw();
    page.parts.push(draw);
    return holder;
  }

  const STATES = {
    SUCCESS: ["good", "passed"], NEUTRAL: ["muted", "neutral"], SKIPPED: ["muted", "skipped"],
    FAILURE: ["bad", "failed"], ERROR: ["bad", "failed"], TIMED_OUT: ["bad", "timed out"],
    CANCELLED: ["muted", "cancelled"], ACTION_REQUIRED: ["bad", "needs action"],
    STARTUP_FAILURE: ["bad", "failed to start"], STALE: ["muted", "stale"],
    APPROVAL: ["wait", "waits for approval"], PENDING: ["wait", "running"], IN_PROGRESS: ["wait", "running"], QUEUED: ["wait", "queued"], WAITING: ["wait", "waiting"], EXPECTED: ["wait", "waiting"],
    APPROVED: ["good", "approved"], CHANGES_REQUESTED: ["bad", "changes requested"],
    REVIEW_REQUIRED: ["wait", "review required"], COMMENTED: ["muted", "commented"],
    DISMISSED: ["muted", "dismissed"],
  };
  function state(name, before = "") {
    if (!name) return null;
    const [color, said] = STATES[name] || ["muted", name.toLowerCase().replaceAll("_", " ")];
    return el("span", { class: color }, before + said);
  }

  /** How the check `c` stands, by its name in `STATES`. */
  const standOf = (c) => (c.__typename === "CheckRun" && c.status !== "COMPLETED" ? "PENDING" : c.conclusion || c.state || "NEUTRAL");
  /**
   * What the checks `found` of a commit come to. GitHub counts cancelled ones as failed, which here
   * they are not; where it did not give all of them it is as it says.
   */
  function outcome(found) {
    const known = present(found?.contexts?.nodes || []).map(standOf);
    if (!["FAILURE", "ERROR"].includes(found?.state) || known.length < found.contexts?.totalCount) return found?.state;
    const some = (color) => known.some((name) => STATES[name]?.[0] === color);
    return some("bad") || !known.includes("CANCELLED") ? found.state : some("wait") ? "PENDING" : "CANCELLED";
  }

  /** How many lines `of` adds and removes, which stay on one line together. */
  const counts = (of) => el("span", { class: "counts" },
    (of.additions > 0 || !of.deletions) && el("span", { class: "good" }, `+${of.additions}`),
    of.deletions > 0 && [of.additions > 0 && " ", el("span", { class: "bad" }, `-${of.deletions}`)]);
  /** A character that does not show, or turns the text around it, other than what joins two emoji. */
  const UNSHOWN = /([\u061C\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]|\u200D(?<!\p{Extended_Pictographic}[\uFE0F\u{1F3FB}-\u{1F3FF}]?\u200D)|\u200D(?!\p{Extended_Pictographic}))/u;
  /** `text`, of code or a name, with its hidden characters marked by their number, and turning nothing (DWEB-149). */
  const bared = (text) => (UNSHOWN.test(text) ? text.split(UNSHOWN).filter(Boolean) : [text]).map((part) => (UNSHOWN.test(part)
    ? el("span", { class: "by-number", "data-is": `U+${part.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}` }, part) : part));
  /** Says of a file with `lines` whether they have any: a mark of its encoding at a line's start is none. */
  const hides = (lines) => lines.some((line) => UNSHOWN.test(line.replace(/^\uFEFF/, "")))
    && el("span", { class: "wait", title: "They can make code read otherwise than it runs, and are marked by their number." }, "hidden characters");
  /** `name`, a branch's or a path's, or a sentence with one, which a line ends after a part of rather than within. */
  const parted = (name) => name.split(/(?<=[/_.-])(?!\.*$)/).flatMap((word, i) => (i ? [el("wbr", {}), ...bared(word)] : bared(word)));
  /** A file's path, its name told from its directories, which breaks where a word in it ends. */
  function filePath(path) {
    const name = path.lastIndexOf("/") + 1;
    return [name > 0 && el("span", { class: "muted" }, parted(path.slice(0, name)), el("wbr", {})), ...parted(path.slice(name))];
  }
  const LEVELS = ["READ", "TRIAGE", "WRITE", "MAINTAIN", "ADMIN"];
  /** Whether the reader may do in the repository of `of` what takes `level` there. */
  const may = (of, level) => LEVELS.indexOf(of.repository?.viewerPermission) >= LEVELS.indexOf(level);
  const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;
  /** The name GitHub shows for `user`: that of its own reviewer is not its login. */
  const who = (user) => (/^copilot-pull-request-reviewer(\[bot\])?$/.test(user?.login) ? "Copilot" : user?.login || "ghost");
  /** A user's picture, small: GitHub sizes it by the address. */
  const avatar = (user) => user?.avatarUrl && el("img", { class: "avatar", alt: "", width: 20, height: 20, loading: "lazy",
    src: `${user.avatarUrl}${user.avatarUrl.includes("?") ? "&" : "?"}s=40`,
    // One that does not load is not missed.
    on: { error: (event) => event.target.remove() } });
  /** Who did something and how long ago, with the date when pointed at or held; `did` says what when that is not plain. */
  const by = (user, when, now, leads = false, did = "") => {
    if (user?.login) met.add(user.login);
    return el("span", { class: "muted", title: new Date(when).toLocaleString() }, avatar(user), leads ? person(user) : who(user), `, ${did}${ago(when, now)}`);
  };
  /** Whose `one` of a list is, and when it was updated last, or opened where the search `q` sorts by that. */
  const whose = (one, q) => (one.createdAt && /(^|\s)sort:created/.test(q)
    ? by(one.author, one.createdAt, Date.now(), false, "opened ")
    : by(one.author, one.updatedAt, Date.now(), false, "updated "));
  /** The name of `user`, which leads to their page (DWEB-96). An app has none: its picture's address says it is one. */
  const person = (user) => (/^[\w-]+$/.test(user?.login || "") && !/\/in\/\d/.test(user.avatarUrl || "")
    ? el("a", { class: "who", href: `/user/${user.login}` }, who(user)) : who(user));
  /** The author of commit `c`, who may be no user of GitHub, and how long ago it was made. */
  const madeBy = (c) => el("span", { title: c.date && new Date(c.date).toLocaleString() }, avatar(c),
    [c.author || "ghost", c.date && ago(c.date, Date.now())].filter(Boolean).join(", "));
  /** Commit `c` in a list, which leads to `href`, with `more` said of it. */
  const commitRow = (c, href, ...more) => el("a", { class: "row", href }, el("b", {}, titled(c.message)),
    el("span", { class: "facts small muted" }, madeBy(c), el("code", {}, c.sha.slice(0, 7)), more));
  /** Who the page shown names, to be mentioned in what is written on it. */
  const met = new Set();
  /** A title, with what it has between backticks as code, and what it names as links where `linking`. */
  const titled = (text, linking = false) => text.split(/(`[^`]+`)/).filter(Boolean)
    .flatMap((part) => (/^`[^`]+`$/.test(part) ? el("code", {}, part.slice(1, -1)) : linking ? leading(part) : part));
  /** Address `name` without what ends the sentence, or shuts the brackets it is in. */
  function addressIn(name) {
    let unopened = name.split(")").length - name.split("(").length;
    let end = name.length;
    for (;;) {
      while (".,;:!?*".includes(name[end - 1])) end -= 1;
      if (unopened <= 0 || name[end - 1] !== ")") return name.slice(0, end);
      unopened -= 1;
      end -= 1;
    }
  }
  /**
   * Plain `text` with its addresses as links and, unless `only` those, what it names of the
   * repository shown: `#12`, `owner/name#12`, and commits by their whole SHA (DWEB-95).
   */
  function leading(text, only = false) {
    const found = only ? /\bhttps?:\/\/[^\s<>"'`]+/g
      : /\bhttps?:\/\/[^\s<>"'`]+|(?<![\w/#&.-])(?:[\w-]+\/[\w.-]+)?#[1-9]\d{0,6}\b|(?<![\w/-])[0-9a-f]{40}\b/g;
    const parts = [];
    let from = 0;
    for (const { 0: name, index } of text.matchAll(found)) {
      const address = name.startsWith("http");
      // None that anybody goes to is this long.
      if (name.length > 2000) continue;
      const said = address ? addressIn(name) : name;
      const at = repoShown();
      const path = address ? here(said) : /^[0-9a-f]{40}$/.test(said) ? `/commit/${at}/${said}` : named(said.startsWith("#") ? `${at}${said}` : said);
      parts.push(text.slice(from, index), path ? el("a", { href: path }, said) : outside(said, said));
      from = index + said.length;
    }
    return [...parts, text.slice(from)].filter(Boolean);
  }
  /** A pull request's or issue's state, as a colored word. */
  function chip(of) {
    const state = of.state || "OPEN";
    const word = state === "OPEN" ? (of.isDraft ? "draft" : "open") : state.toLowerCase();
    // An issue closed as done is not one refused.
    const how = { COMPLETED: "done", NOT_PLANNED: "not planned", DUPLICATE: "duplicate" }[state === "CLOSED" && of.stateReason];
    return el("span", { class: `chip ${how ? how.replace(" ", "-") : word}` }, how ? `closed, ${how}` : word);
  }
  /** Scrolls the row of tabs `tab` is in, if it must, so it shows. */
  function inView(tab) {
    const row = tab.parentElement;
    if (!row) return;
    const [left, right] = [tab.offsetLeft - row.offsetLeft - 16, tab.offsetLeft - row.offsetLeft + tab.offsetWidth + 16];
    if (left < row.scrollLeft) row.scrollLeft = left;
    else if (right > row.scrollLeft + row.clientWidth) row.scrollLeft = right - row.clientWidth;
  }
  const rollup = (pull) => pull.commits?.nodes?.[0]?.commit?.statusCheckRollup;
  /** How many commits `pull` has, in words, or nothing where that is not known. */
  /** Whether one who can push asks for changes to `pull` where its branch's rules ask for no review: it can be merged all the same. */
  const unruled = (pull) => !pull.reviewDecision
    && (pull.latestOpinionatedReviews?.nodes || []).some((r) => r.state === "CHANGES_REQUESTED" && r.authorCanPushToRepository);
  /** How the reviews of `pull` stand. */
  const decisionOf = (pull) => (unruled(pull) ? "CHANGES_REQUESTED" : pull.reviewDecision);
  const commitsOf = (pull) => (pull.commits?.totalCount >= 0 ? plural(pull.commits.totalCount, "commit") : "");

  // -------------------------------------------------------------------------
  // The pull requests
  // -------------------------------------------------------------------------

  /** What names a comment in an address, here as on GitHub. */
  const COMMENT = /^#(issuecomment-|discussion_r|pullrequestreview-|commitcomment-)\d+$/;
  /** What names a changed file, by the SHA-256 of its path, and lines of its old (L) or new (R) side. */
  const CHANGE = /#diff-([0-9a-f]{64})(?:([LR])(\d+)(?:-[LR](\d+))?)?$/;
  /** The end of the address `url` that names a comment, or "". GitHub's files tab writes a thread's shorter, and a commit's page one on a line. */
  const commentIn = (url) => {
    const hash = url.trim().replace(/^[^#]*/, "").replace(/^#r(\d+)$/, "#discussion_r$1");
    return COMMENT.test(hash) ? hash : "";
  };

  /** Pages of GitHub's own, which no account is named. */
  const OWN = new Set(["about", "account", "apps", "codespaces", "collections", "contact", "copilot", "customer-stories", "dashboard", "enterprise",
    "events", "explore", "features", "issues", "join", "login", "logout", "marketplace", "mobile", "new", "organizations", "orgs", "pricing", "projects",
    "pulls", "search", "security", "sessions", "settings", "site", "sponsors", "stars", "team", "topics", "trending", "watching"]);
  /** The address at GitHub, or of a gist, that `text` is, or null. */
  function atGitHub(text) {
    const [, address] = /^(?:https?:\/\/)?((?:(?:www|gist)\.)?github\.com(?:\/\S*)?)$/i.exec(text.trim()) || [];
    return address ? `https://${address}` : null;
  }
  /** The search here for what `path` at GitHub finds: a search, or a list with a filter. Null when it is neither. */
  function soughtAt(path) {
    const [, repo, list, asks] = /^(?:([\w.-]+\/[\w.-]+)\/)?(pulls|issues|search)\/?\?([^#]*)/.exec(path) || [];
    const { q, type = list } = Object.fromEntries(new URLSearchParams(asks));
    // One of a repository is of its code, when it does not say of what.
    const kind = { pulls: false, pullrequests: false, issues: true, repositories: "repos", search: repo ? undefined : "repos" }[type];
    return q && kind !== undefined ? searchPath(repo ? `repo:${repo} ${q}` : q, kind && !/\bis:pr\b/.test(q) && kind) : null;
  }
  /**
   * The page here of what `text` names: a GitHub URL of a pull request, an issue, a commit, a
   * comparison, code, a workflow run, a repository, an account, or a search, or `owner/name#12`,
   * `owner/name`, or `@login`. Null when it names none, or what has no page here.
   */
  function named(text) {
    const url = /^(?:https?:\/\/)?(?:www\.)?github\.com(?:\/|$)(.*)$/i.exec(text.trim());
    if (url && /^notifications(?:[/?#]|$)/.test(url[1])) return "/notifications";
    const search = url && soughtAt(url[1]);
    if (search) return search;
    const [, login] = (url ? /^(?:orgs\/)?([A-Za-z\d][\w-]*)\/?(?:[?#].*)?$/.exec(url[1]) : /^@([A-Za-z\d][\w-]*)$/.exec(text.trim())) || [];
    if (login) return OWN.has(login.toLowerCase()) ? null : `/user/${login}`;
    const name = /^([\w.-]+)\/([\w.-]+)(?:(?:#|\/pull\/)(\d+)(?:[/?#].*)?|\/(.*)|[?#].*)?$/.exec(url ? url[1] : text.trim());
    if (!name || OWN.has(name[1].toLowerCase())) return null;
    const [, owner, repo, number, rest = ""] = name;
    const at = `${owner}/${repo.replace(/\.git$/, "")}`;
    // One of its commits is shown on its page (DWEB-93).
    const [, one] = /\/pull\/\d+\/(?:commits|changes)\/([0-9a-f]{7,40})(?![^/?#])/.exec(text) || [];
    if (number) return `/pr/${at}/${number}${one ? `?commit=${one}` : ""}${commentIn(text) || (CHANGE.exec(text.trim()) || [""])[0]}`;
    const [, kind, what] = /^(\w+)\/([^?#]+)/.exec(rest) || [];
    const fresh = kind === "issues" && /^new\/?$/.test(what);
    if (fresh) return `/issue/${at}/new${/\?[^#]+/.exec(rest)?.[0] || ""}`;
    if (kind === "issues" && /^\d+/.test(what)) return `/issue/${at}/${parseInt(what, 10)}${commentIn(text)}`;
    const pushed = kind === "pull" && /^new\/(.+)/.exec(what);
    if (pushed) return `/pr/${at}/new?${new URLSearchParams({ head: decoded(pushed[1]) })}`;
    const run = kind === "actions" && /^runs\/(\d+)/.exec(what);
    if (run) return `/run/${at}/${run[1]}`;
    const workflow = kind === "actions" && /^workflows\/([^/]+)\/?$/.exec(what);
    if (workflow) return `/runs/${at}?${new URLSearchParams({ workflow: decoded(workflow[1]) })}`;
    if (/^actions\/?(?:[?#].*)?$/.test(rest)) return `/runs/${at}`;
    if (/^issues\/?(?:[?#].*)?$/.test(rest)) return `/issues/${at}`;
    if (kind === "commit" && !/\/|\.(?:diff|patch)$/.test(what)) return `/commit/${at}/${what}${commentIn(text)}`;
    if (kind === "compare") return `/compare/${at}/${what}`;
    const tag = kind === "releases" && /^tag\/(.+)/.exec(what);
    if (tag) return `/releases/${at}?${new URLSearchParams({ tag: decoded(tag[1]) })}`;
    // The latest is the first of them.
    if (/^(releases(?:\/latest)?|tags)\/?(?:[?#].*)?$/.test(rest)) return `/releases/${at}`;
    if (/^branches\/?(?:[?#].*)?$/.test(rest)) return `/branches/${at}`;
    if (/^commits\/?(?:[?#].*)?$/.test(rest)) return `/commits/${at}`;
    if (["blob", "tree", "blame", "edit", "commits"].includes(kind)) {
      // A branch with a slash is not told from its path: the page looks for it (DWEB-58).
      const [ref, ...path] = what.split("/").map(decoded);
      const lines = /#L(\d+)(?:C\d+)?(?:-L(\d+))?/.exec(rest);
      const query = new URLSearchParams({ ref, ...(path.length && { path: path.join("/") }), ...(kind === "blame" && { blame: "1" }), ...(kind === "edit" && { edit: "1" }) });
      return `/${kind === "commits" ? kind : "code"}/${at}?${query}${lines ? `#L${lines[1]}${lines[2] ? `-L${lines[2]}` : ""}` : ""}`;
    }
    return /^(?:pulls\/?)?(?:[?#].*)?$/.test(rest) ? `/pr/${at}` : null;
  }
  /** Goes to `path`, or else to the search for `wanted`: an address at GitHub without a page here `says` so (DWEB-143). */
  function goFor(wanted, path, says, kind) {
    const there = !path && atGitHub(wanted);
    if (there) says.replaceChildren(...unpaged(there));
    else location.assign(path || searchPath(wanted, kind));
  }
  const unpaged = (there) => ["That has no page here. ", outside(there, "Open on GitHub")];
  /** The issue `text` names, as `#12`, `owner/name#12`, or by its address on GitHub or here. */
  function issueNamed(text) {
    const said = text.trim();
    const [, own] = /^#?(\d+)$/.exec(said) || [];
    const path = own ? `/issue/${repoShown()}/${own}` : said.startsWith(`${location.origin}/`) ? said.slice(location.origin.length) : named(said);
    const [, owner, repo, number] = /^\/(?:issue|pr)\/([^/]+)\/([^/]+)\/(\d+)/.exec(path) || [];
    if (!number) throw new Error("Name the issue as #12, owner/name#12, or by its address.");
    return { owner, repo, number: Number(number) };
  }
  /** `part` of a URL as text, or as it is when it is not encoded right. */
  function decoded(part) {
    try { return decodeURIComponent(part); } catch { return part; }
  }

  /** The dot of a row updated since the reader last opened what it leads to, or false (DWEB-62). */
  function news(path, updated) {
    const seen = opened.get(path);
    return seen !== undefined && Date.parse(updated) > seen
      && el("span", { class: "news", role: "img", "aria-label": "Updated since you opened it", title: "Updated since you opened it" });
  }

  /** Where a pull request is in its stack, 1 the first to be merged (DWEB-69). */
  function stackMark({ stackEntry: at }) {
    if (!at?.stack) return null;
    const said = `${at.position} of ${at.stack.size} in a stack`;
    return el("span", { class: "stacked muted", role: "img", "aria-label": said, title: said }, icon("stack"), `${at.position}/${at.stack.size}`);
  }

  /** Whether the open pull request `one` is into the branch of `other`, of the same repository (DWEB-97). */
  function onto(one, other) {
    const of = other.repository.nameWithOwner;
    // A fork's branch is not the one of that name here, and what is from the default one is a release.
    return one.baseRefName && one.baseRefName === other.headRefName && one !== other && !other.isCrossRepository
      && one.state === "OPEN" && other.state === "OPEN" && one.repository.nameWithOwner === of
      && other.headRefName !== other.repository.defaultBranchRef?.name;
  }

  /** `pulls` with those of a stack together where its first was, each before the one it is into (DWEB-97). */
  function stacked(pulls) {
    const below = new Map(pulls.map((pull) => [pull, pulls.find((other) => onto(pull, other))]));
    const placed = new Set();
    // One that goes in a circle ends anywhere in it.
    const add = (pull) => {
      if (placed.has(pull)) return [];
      placed.add(pull);
      return [...pulls.filter((other) => below.get(other) === pull).flatMap(add), pull];
    };
    return pulls.flatMap((pull) => {
      let lowest = pull;
      for (const seen = new Set(); below.get(lowest) && !seen.has(lowest); lowest = below.get(lowest)) seen.add(lowest);
      return add(lowest);
    });
  }

  /** A label's name with a dot of its color. */
  const tagged = ({ name, color }) => {
    const tag = el("span", { class: "tag" }, name);
    if (/^[0-9a-f]{6}$/i.test(color)) tag.style.setProperty("--label", `#${color}`);
    return tag;
  };
  const tags = (labels) => (labels?.nodes || []).map(tagged);

  /**
   * A pull request in a list; in one `waiting` for a review, or of one repository, that is not said
   * of each. The one it is into is joined to it when that is the next of `all`, else named.
   */
  function pullRow(pull, { waiting, within, q } = {}, all = [pull]) {
    const repo = pull.repository.nameWithOwner;
    const path = `/pr/${repo}/${pull.number}`;
    const at = all.indexOf(pull);
    const below = all.find((other) => onto(pull, other));
    const joined = below && below === all[at + 1];
    const under = at > 0 && onto(all[at - 1], pull);
    const reviewed = pull.state === "OPEN" && !pull.viewerDidAuthor && pull.viewerLatestReview?.commit?.oid;
    return el("a", { class: ["row", joined && "over", under && "under"].filter(Boolean).join(" "), href: path },
      el("span", { class: "muted small" }, news(path, pull.updatedAt), `${within ? "" : `${repo} `}#${pull.number}`),
      el("b", {}, titled(pull.title)),
      el("span", { class: "facts small" },
        whose(pull, q),
        (pull.isDraft || (pull.state && pull.state !== "OPEN")) && chip(pull),
        stackMark(pull),
        below && el("span", { class: joined ? "unseen" : "muted" }, `on #${below.number}`),
        counts(pull),
        state(rollup(pull)?.state, "checks "),
        !(waiting && pull.reviewDecision === "REVIEW_REQUIRED") && state(pull.reviewDecision),
        reviewed && reviewed !== pull.headRefOid && el("span", { class: "wait" }, "pushed since your review"),
        tags(pull.labels)));
  }

  function issueRow(issue, { within, q } = {}) {
    const repo = issue.repository.nameWithOwner;
    const path = `/issue/${repo}/${issue.number}`;
    return el("a", { class: "row", href: path },
      el("span", { class: "muted small" }, news(path, issue.updatedAt), `${within ? "" : `${repo} `}#${issue.number}`),
      el("b", {}, titled(issue.title)),
      el("span", { class: "facts small" },
        whose(issue, q),
        issue.state !== "OPEN" && chip(issue),
        issue.comments.totalCount > 0 && el("span", { class: "muted" }, plural(issue.comments.totalCount, "comment")),
        tags(issue.labels)));
  }

  /** The page here for GitHub's address `href`, or null: only what surely has one is led to it. */
  function here(href) {
    let url;
    try { url = new URL(href); } catch { return null; }
    const [, owner, repo, kind, what = "", sub] = url.pathname.replace(/\/$/, "").split("/");
    // What a new issue starts as is in its address.
    if (url.hostname !== "github.com" || (url.search && !(kind === "issues" && what === "new"))) return null;
    const numbered = /^\d+$/.test(what);
    const known = {
      pull: () => numbered && (!sub || ["files", "changes", "commits", "checks"].includes(sub)),
      pulls: () => !what,
      commit: () => !sub && !url.hash && /^[0-9a-f]{7,40}$/.test(what),
      compare: () => what.includes(".."),
      blob: () => what,
      tree: () => what,
      blame: () => what,
      edit: () => what,
      commits: () => true,
      releases: () => !what || (what === "tag" && sub),
      branches: () => !what,
      tags: () => !what,
      issues: () => !what || (!sub && (numbered || what === "new")),
      actions: () => !what || (what === "runs" && /^\d+$/.test(sub)),
    }[kind];
    return known?.() ? named(url.href) : null;
  }

  /** A link to GitHub, in a new tab. */
  const outside = (href, ...children) => el("a", { href, target: "_blank", rel: "noopener noreferrer" }, ...children);

  /**
   * A list of pull requests or issues under `title`. With `search` (GitHub's qualifiers that
   * find the same list, and whether issues), the rest is read by "Load more".
   */
  async function section(title, found, none, search) {
    // Those of a stack are together, unless the reader chose another order.
    const together = / sort:updated-desc( |$)/.test(search?.q);
    const rows = (nodes) => {
      const some = nodes.filter((p) => p && p.number);
      const all = together ? stacked(some) : some;
      return all.map((p) => (p.__typename === "Issue" ? issueRow(p, search) : pullRow(p, search, all)));
    };
    // A list an older answer does not have is an empty one.
    const pulls = rows(found?.nodes || []);
    if (!pulls.length && !none) return [];
    let page = 1;
    let after = found?.pageInfo?.hasNextPage ? found.pageInfo.endCursor : null;
    const readOn = async () => {
      const params = new URLSearchParams({ q: search.q, after, ...(search.issues ? { issues: "true" } : {}) });
      const next = (await ask(`/api/search?${params}`)).found;
      const read = rows(next.nodes);
      pulls.push(...read);
      foot.before(...read);
      after = next.pageInfo?.hasNextPage ? next.pageInfo.endCursor : null;
      page += 1;
    };
    const status = el("span", { class: "small", role: "status" });
    const further = () => act([more], status, async () => {
      await readOn();
      deep.set(search.q, page);
      draw();
    });
    const more = el("button", { type: "button", on: { click: further } });
    const foot = el("p", { class: "pad muted small buttons" });
    const draw = () => {
      const left = Math.max(found.issueCount - pulls.length, 0);
      more.textContent = `Load more (${left} left)`;
      foot.replaceChildren(...present([after && search ? [more, status]
        // GitHub gives the first 1000 of a search.
        : left > 0 && (search ? outside(searchThere(search.q, search.issues), `${left} more on GitHub`) : `${left} more on GitHub`)]));
      foot.hidden = !foot.childNodes.length;
    };
    while (after && page < deep.get(search?.q)) await readOn();
    draw();
    // GitHub takes long for a repository's pull requests: few are read at first, and more once those are nearly read.
    if (after && page === 1 && search && !search.issues && /(^|\s)repo:/.test(search.q)) near(foot, further);
    return [
      el("h2", {}, `${title} (${found.issueCount})`),
      pulls.length ? pulls : el("p", { class: "pad muted" }, none),
      foot,
    ];
  }

  /** What `words` of a search are, with one in quotes whole. */
  const partsOf = (words) => words.match(/(?:[^\s"]|"[^"]*")+/g) || [];

  /** How a list can be sorted, by GitHub's qualifier for it. */
  const SORTS = [["updated-desc", "Updated last"], ["created-desc", "Newest"], ["created-asc", "Oldest"], ["comments-desc", "Most comments"], ["updated-asc", "Longest quiet"]];
  const REPO_SORTS = [["stars-desc", "Most stars"], ["updated-desc", "Updated last"], ["forks-desc", "Most forks"]];
  /** The order of what `parts` find: `usual` is what it is when they do not say. `go` is given the parts with the one chosen. */
  function sorter(parts, usual, go, sorts = SORTS) {
    const on = parts.find((part) => part.startsWith("sort:"));
    const is = on?.slice(5);
    const known = sorts.some(([sort]) => sort === is);
    const pick = el("select", { class: "quick", "aria-label": "Order", "aria-current": on ? "true" : undefined, on: { change: () =>
      go([...parts.filter((part) => part !== on), ...(pick.value ? [`sort:${pick.value}`] : [])]) } },
    el("option", { value: "" }, usual), sorts.filter(([, label]) => label !== usual).map(([sort, label]) => el("option", { value: sort }, label)), on && !known && el("option", { value: is }, is));
    pick.value = known && !pick.querySelector(`option[value="${is}"]`) ? "" : is || "";
    return pick;
  }

  /** A repository's pull requests or issues, open or closed, and those of them a search finds. */
  async function listPage(owner, repo, issues) {
    const at = `${owner}/${repo}`;
    const asked = new URLSearchParams(location.search);
    const closed = asked.get("state") === "closed";
    const words = (asked.get("q") || "").trim();
    const parts = partsOf(words);
    // Of two orders GitHub takes the first.
    const q = [`repo:${at}`, `is:${closed ? "closed" : "open"}`, !parts.some((p) => p.startsWith("sort:")) && "sort:updated-desc", words].filter(Boolean).join(" ");
    // The list does not wait for it, and shows as well without.
    const pushed = el("div", {});
    if (!issues && !closed && !words) ask(`/api/repo/${at}/pushed`).then((branch) => {
      if (branch) pushed.append(pushedTo(at, branch));
    }, () => {});
    const labels = ask(`/api/repo/${at}/labels`);
    // The list shows as well without them.
    labels.catch(() => {});
    const [found, user] = await Promise.all([ask(`/api/search?${new URLSearchParams(issues ? { q, issues: "true" } : { q })}`), login()]);
    // A search finds nothing in a repository that is not there, or out of reach: asked for its labels, GitHub says so.
    if (!found.found.issueCount) await labels.catch((error) => { if (error.kind === "not_found") throw error; });
    opened = lastSeen(user);
    const kind = issues ? "Issues" : "Pull requests";
    document.title = `${kind} - ${at}`;
    const to = (state, text) => {
      const query = new URLSearchParams({ ...(state && { state }), ...(text && { q: text }) });
      return `/${issues ? "issues" : "pr"}/${at}${String(query) && `?${query}`}`;
    };
    const input = el("input", { type: "search", name: "q", value: words, placeholder: "Filter, e.g. label:bug", "aria-label": `Filter the ${kind.toLowerCase()}`,
      autocapitalize: "off", autocorrect: "off", spellcheck: "false" });
    const go = (event) => {
      event.preventDefault();
      const [, number] = /^#(\d+)$/.exec(input.value.trim()) || [];
      location.assign(number ? `/${issues ? "issue" : "pr"}/${at}/${number}` : to(closed && "closed", input.value.trim()));
    };
    // What a list is most often cut down to is a tap: each adds its qualifier to the filter, or
    // takes it out (DWEB-75).
    const without = (part) => parts.filter((p) => p !== part);
    const turn = (part) => to(closed && "closed", (parts.includes(part) ? without(part) : [...parts, part]).join(" "));
    const quick = !user ? [] : [
      !issues && ["To review", `review-requested:${user}`], ["Yours", `author:${user}`], ["Assigned", `assignee:${user}`],
    ].filter(Boolean).map(([label, part]) => el("a", { class: "quick", href: turn(part), "aria-current": parts.includes(part) ? "true" : undefined }, label));
    const label = parts.find((p) => p.startsWith("label:"));
    const named = label?.slice(6).replace(/^"(.*)"$/, "$1");
    const pick = el("select", { class: "quick", "aria-label": "Label", hidden: !label, on: { change: () => {
      const rest = without(label);
      location.assign(to(closed && "closed", (pick.value ? [...rest, `label:"${pick.value}"`] : rest).join(" ")));
    } } }, el("option", { value: "" }, label ? "Any label" : "Label"), label && el("option", { value: named, selected: true }, named));
    if (label) pick.setAttribute("aria-current", "true");
    labels.then((all) => {
      pick.append(...all.filter(({ name }) => name !== named && !name.includes('"')).map(({ name }) => el("option", { value: name }, name)));
      pick.hidden = pick.options.length < 2;
    }, () => {});
    const which = el("nav", { class: "tabs", "aria-label": "Which" }, [["", "Open"], ["closed", "Closed"]].map(([state, label]) => {
      const shown = (state === "closed") === closed;
      return el("a", { href: to(state, words), "aria-current": shown ? "page" : undefined }, shown ? `${label} (${found.found.issueCount})` : label);
    }), label ? [pick, quick] : [quick, pick], sorter(parts, "Updated last", (some) => location.assign(to(closed && "closed", some.join(" ")))));
    show(
      el("header", { class: "pad heading" }, el("h1", {}, kind),
        el("a", { class: "button primary", href: `/${issues ? "issue" : "pr"}/${at}/new`, "aria-label": issues ? undefined : "New pull request" }, issues ? "New issue" : "New")),
      el("form", { class: "open", role: "search", on: { submit: go } }, input, el("button", {}, "Filter")),
      which, pushed,
      el("div", { class: "listed" }, await section(closed ? "Closed" : "Open", found.found, `No ${closed ? "closed" : "open"} ${kind.toLowerCase()}${words ? " match" : ""}.`, { q, issues, within: true })));
    const on = which.querySelector("[aria-current=true]");
    if (on) inView(on);
  }

  /** Offers a pull request from `branch` of `at`, which the reader pushed to (DWEB-124). */
  const pushedTo = (at, { name, at: when }) => el("p", { class: "row pushed" },
    el("span", {}, el("b", {}, name), el("span", { class: "small muted" }, `You pushed ${ago(when, Date.now())}`)),
    el("a", { class: "button", href: `/pr/${at}/new?${new URLSearchParams({ head: name })}`, "aria-label": `Open a pull request from ${name}` }, "Open PR"));

  /** Where `q` is searched for: among pull requests, issues where `kind` is true, or "repos". */
  const searchPath = (q, kind = false) => `/search?${new URLSearchParams({ q, ...(kind === "repos" ? { repos: "true" } : kind && { issues: "true" }) })}`;

  /**
   * The search box: GitHub's search with its qualifiers, of pull requests, issues, or
   * repositories (`kind`), which another tap has instead. What names one of them, or its address,
   * is opened.
   */
  function searchForm(q = "", kind = false) {
    const input = el("input", {
      type: "search", name: "q", value: q, placeholder: "Search, e.g. repo:owner/name is:open fix",
      "aria-label": "Search", autocapitalize: "off", autocorrect: "off", spellcheck: "false",
    });
    const go = (event) => {
      event.preventDefault();
      const wanted = input.value.trim();
      if (wanted) goFor(wanted, /github\.com\/|#\d+$|^@/.test(wanted) && named(wanted), said, kind);
    };
    const said = el("p", { class: "pad small wait", role: "status" });
    const parts = partsOf(q);
    // Nothing is open and closed: the one tapped takes the other's place.
    const turn = (part) => searchPath([...parts.filter((p) => !/^(is|state):(open|closed)$/i.test(p)), ...(parts.includes(part) ? [] : [part])].join(" "), kind);
    const repos = kind === "repos";
    const which = el("nav", { class: "tabs", "aria-label": "Which" }, [["Pull requests", false], ["Issues", true], ["Repositories", "repos"]].map(([label, is]) =>
      // With what is typed by then.
      el("a", { href: searchPath(q, is), "aria-current": is === kind ? "page" : undefined, on: { click: function () { this.href = searchPath(input.value.trim(), is); } } }, label)),
    q && !repos && [["Open", "is:open"], ["Closed", "is:closed"]].map(([label, part]) => el("a", { class: "quick", href: turn(part), "aria-current": parts.includes(part) ? "true" : undefined }, label)),
    q && sorter(parts, "Best match", (some) => location.assign(searchPath(some.join(" "), kind)), repos ? REPO_SORTS : SORTS));
    return { input, said, element: el("div", {}, el("form", { class: "open", role: "search", on: { submit: go } }, input, el("button", {}, "Search")), said, which) };
  }

  /** What `user` searched for lately, the last first. */
  function searches(user) {
    try { return JSON.parse(window.localStorage.getItem(own(user, "searches"))) || []; } catch { return []; }
  }
  const keepSearches = (user, kept) => {
    try { window.localStorage.setItem(own(user, "searches"), JSON.stringify(kept)); } catch { /* not kept */ }
  };
  /** The searches of `user` to do again, or nothing. */
  function searched(user) {
    const kept = searches(user);
    if (!kept.length) return null;
    const box = el("section", { class: "again" }, el("div", { class: "pad heading" }, el("h2", {}, "Recent searches"),
      el("button", { type: "button", on: { click: () => {
        keepSearches(user, []);
        box.remove();
      } } }, "Clear")),
    kept.map(({ q, issues }) => el("a", { class: "row", href: searchPath(q, issues) }, el("span", {}, q),
      el("span", { class: "facts small muted" }, issues === "repos" ? "Repositories" : issues ? "Issues" : "Pull requests"))));
    return box;
  }

  /**
   * The link at GitHub that `params` ask for when it is no search: given as all there is to search for, or by
   * another app that shares it (DWEB-91).
   */
  function shared(params) {
    const link = (text) => /https?:\/\/(?:(?:www|gist)\.)?github\.com\/\S+/i.exec(text || "")?.[0];
    const q = (params.get("q") || "").trim();
    return (link(q) === q && q) || link(params.get("url")) || link(params.get("text")) || link(params.get("title"));
  }

  async function searchPage() {
    const params = new URLSearchParams(location.search);
    const link = shared(params);
    const leads = link && named(link);
    if (leads) return location.replace(leads);
    const q = params.get("q") || params.get("text") || params.get("title") || "";
    const issues = params.get("repos") === "true" ? "repos" : params.get("issues") === "true";
    document.title = q ? `${q} - search` : "Search";
    const header = el("header", { class: "pad" },
      el("h1", {}, "Search"));
    if (link || !q.trim()) {
      const form = searchForm("", issues);
      if (link) form.said.append(...unpaged(link));
      const user = await login();
      return show(header, form.element, places(form.input, user, true), searched(user));
    }
    const repos = issues === "repos";
    const read = (after) => ask(`/api/${repos ? "repositories" : "search"}?${new URLSearchParams({ q, ...(!repos && issues && { issues: "true" }), ...(after && { after }) })}`);
    const [found, user] = await Promise.all([read(), login()]);
    opened = lastSeen(user);
    // The way here from a repository is no search yet.
    if (!/^repo:\S+$/.test(q.trim())) keepSearches(user, [{ q: q.trim(), issues }, ...searches(user).filter((kept) => kept.q !== q.trim() || kept.issues !== issues)].slice(0, 8));
    if (repos) {
      const { totalCount } = found.found;
      return show(header, searchForm(q, issues).element, el("h2", {}, `Found (${totalCount.toLocaleString()})`),
        await repositoryList(found.found, async (after) => (await read(after)).found, "No repositories found."));
    }
    return show(header, searchForm(q, issues).element,
      await section("Found", found.found, issues ? "No issues found." : "No pull requests found.", { q, issues }));
  }

  /** What a repository is, with `more`: in a list, or on its own page, where what it is a fork of is named. */
  function repositoryFacts(repo, ...more) {
    const { primaryLanguage: language, stargazerCount: stars, parent } = repo;
    return [repo.description && el("span", { class: "small about-repo" }, repo.description),
      el("span", { class: "facts small muted" }, language && tagged({ name: language.name, color: language.color?.slice(1) }),
        stars > 0 && el("span", { title: plural(stars, "star") }, `${stars < 1000 ? stars : `${(stars / 1000).toFixed(stars < 10000 ? 1 : 0)}k`} ${stars === 1 ? "star" : "stars"}`),
        repo.isPrivate && el("span", {}, "private"),
        repo.isFork && el("span", {}, "fork", parent && [" of ", el("a", { href: `/code/${parent.nameWithOwner}` }, parent.nameWithOwner)]),
        repo.isArchived && el("span", { class: "wait" }, "archived"), more)];
  }

  /** A repository in a list, which leads to its code. */
  const repositoryRow = (repo) => el("a", { class: "row", href: `/code/${repo.nameWithOwner}` }, el("b", {}, repo.nameWithOwner),
    repositoryFacts(repo, repo.pushedAt && el("span", {}, `pushed ${ago(repo.pushedAt, Date.now())}`)));

  /** The repositories `found`, with the rest by "Load more": `read` gives those after a place in the list. */
  function repositoryList(found, read, none) {
    let next = found;
    return paged(async (page) => {
      if (page > 1) next = await read(next.pageInfo.endCursor);
      return { rows: next.nodes.filter((repo) => repo?.nameWithOwner), more: next.pageInfo?.hasNextPage };
    }, repositoryRow, none);
  }

  /** Says that there is no page of the address, as the site does of those that are not the app's (DWEB-98). */
  const nowhere = async () => show(el("div", { class: "center" }, el("p", { role: "alert" }, `There is no page here for ${decoded(location.pathname)}`),
    el("p", {}, el("a", { class: "button", href: "/" }, "To the first page"))));

  /** A person or an organization: who they are, their repositories, and what they have open (DWEB-96). */
  async function accountPage(login) {
    const read = (after) => ask(`/api/user/${login}${after ? `?${new URLSearchParams({ after })}` : ""}`);
    const found = await read();
    const { login: own, repositories: repos } = found;
    const org = found.__typename === "Organization";
    document.title = found.name && found.name !== own ? `${own} (${found.name})` : own;
    const input = el("input", { type: "search", name: "q", placeholder: "Find a repository", "aria-label": `Find a repository of ${own}`,
      autocapitalize: "off", autocorrect: "off", spellcheck: "false" });
    const go = (event) => {
      event.preventDefault();
      const wanted = input.value.trim();
      if (wanted) location.assign(searchPath(`user:${own} ${wanted}`, "repos"));
    };
    const open = `${org ? "org" : "author"}:${own} is:open sort:updated-desc`;
    show(
      el("header", { class: "pad" },
        el("div", { class: "account" }, found.avatarUrl && el("img", { class: "avatar", alt: "", width: 56, height: 56, src: `${found.avatarUrl}${found.avatarUrl.includes("?") ? "&" : "?"}s=112` }),
          el("div", {}, el("h1", {}, found.name || own),
            el("div", { class: "facts small muted" }, el("span", {}, own), org && el("span", {}, "organization"), found.pronouns && el("span", {}, found.pronouns)))),
        found.bio && el("p", {}, found.bio),
        (found.company || found.location) && el("div", { class: "facts small muted" }, [found.company, found.location].filter(Boolean).map((said) => el("span", {}, said))),
        el("div", { class: "buttons leads" }, el("a", { class: "button", href: searchPath(open) }, icon("pulls"), " Pull requests"), el("a", { class: "button", href: searchPath(open, true) }, icon("issues"), " Issues"))),
      el("h2", {}, `Repositories (${repos.totalCount.toLocaleString()})`),
      repos.totalCount > 10 && el("form", { class: "open", role: "search", on: { submit: go } }, input, el("button", {}, "Find")),
      await repositoryList(repos, async (after) => (await read(after)).repositories, "No repositories that you can see."));
  }

  /** What the reader set for this browser (DWEB-53), each with the values it takes; the first is the default. */
  const SETTINGS = {
    theme: ["system", "light", "dark"],
    size: ["12", "13", "14", "16"],
    tab: ["", "2", "4", "8"],
  };
  const setting = (name) => {
    let kept = null;
    try { kept = window.localStorage.getItem(`detente:${name}`); } catch { /* the default */ }
    return SETTINGS[name].includes(kept) ? kept : SETTINGS[name][0];
  };
  /** Makes the page look as the settings say. */
  function applySettings() {
    const root = document.documentElement.style;
    const theme = setting("theme");
    root.setProperty("color-scheme", theme === "system" ? "light dark" : theme);
    root.setProperty("--code-size", `${setting("size")}px`);
    if (setting("tab")) root.setProperty("--tab-width", setting("tab"));
    else root.removeProperty("--tab-width");
  }
  applySettings();

  /** The settings, to change. */
  function settings() {
    const choice = (name, label, words) => {
      const pick = el("select", { "aria-label": label }, SETTINGS[name].map((value) => el("option", { value }, words(value))));
      pick.value = setting(name);
      pick.addEventListener("change", () => {
        try { window.localStorage.setItem(`detente:${name}`, pick.value); } catch { /* until the page is left */ }
        applySettings();
      });
      return el("label", { class: "small" }, `${label} `, pick);
    };
    return card("Settings", false, el("div", { class: "settings" },
      choice("theme", "Theme", (v) => v),
      choice("size", "Code size", (v) => `${v}px`),
      choice("tab", "Tab width", (v) => v || "by screen")));
  }

  /** The pull requests and issues `user` opened here lately, the last first. */
  function recent(user) {
    try { return JSON.parse(window.localStorage.getItem(own(user, "recent"))) || []; } catch { return []; }
  }

  const keepRecent = (user, kept) => {
    try { window.localStorage.setItem(own(user, "recent"), JSON.stringify(kept)); } catch { /* not kept */ }
  };

  /**
   * Keeps `seen` (a pull request or issue, by its `path` here) as the last one `user` opened,
   * with when it was last `updated` then.
   */
  function remember(user, seen) {
    const updated = Date.parse(seen.updated) || Date.now();
    keepRecent(user, [{ ...seen, updated, at: Date.now() }, ...recent(user).filter((r) => r.path !== seen.path)].slice(0, 30));
    caughtUp = (when) => keepRecent(user, recent(user).map((r) => (r.path === seen.path ? { ...r, updated: Math.max(r.updated || 0, when) } : r)));
  }
  /** Takes what the page shows as seen up to a time. */
  let caughtUp = () => {};

  /** When what `user` opened lately was last updated as they saw it, by its path here. */
  const lastSeen = (user) => new Map(recent(user).map((seen) => [seen.path, seen.updated ?? seen.at]));
  /** `lastSeen` of who is signed in, set by the pages with lists. */
  let opened = new Map();

  /** The names of the repositories the sign in reaches, kept until the browser is closed. */
  async function reached() {
    try {
      const kept = JSON.parse(window.sessionStorage.getItem("repos"));
      if (kept) return kept;
    } catch { /* asked for */ }
    return keepReached(await ask("/api/repos"));
  }
  function keepReached(found) {
    const names = found.map((repo) => repo.name);
    try { window.sessionStorage.setItem("repos", JSON.stringify(names)); } catch { /* asked for again */ }
    return names;
  }

  /**
   * The repositories what is typed in `input` may mean, to go to one without writing it out:
   * the ones `user` was in last, then the others reached. From when it is tapped, or `now`.
   */
  function places(input, user, now = false) {
    const list = el("nav", { class: "places", "aria-label": "Repositories", hidden: true });
    const lately = [...new Set(recent(user).map((seen) => seen.repo))];
    let others = [];
    const draw = () => {
      const wanted = input.value.trim().toLowerCase();
      const found = [...new Set([...lately, ...others])].filter((name) => name.toLowerCase().includes(wanted));
      // One whose own name starts so is meant before one that has it somewhere.
      const starts = (name) => name.toLowerCase().split("/")[1].startsWith(wanted);
      found.sort((a, b) => starts(b) - starts(a));
      list.replaceChildren(...found.slice(0, 6).map((name) => el("a", { class: "row", href: `/pr/${name}` },
        el("span", {}, el("span", { class: "muted" }, `${name.split("/")[0]}/`), el("b", {}, name.split("/")[1])))));
      list.hidden = !found.length;
    };
    let asked = false;
    const wake = () => {
      draw();
      if (asked) return;
      asked = true;
      reached().then((names) => {
        others = names;
        draw();
      }, () => { asked = false; });
    };
    input.addEventListener("focus", wake);
    input.addEventListener("input", draw);
    if (now) wake();
    return list;
  }

  /** The card of the repositories on the first page, and what reads them. */
  let reachable = null;
  /** The repositories the sign in reaches, read when the card is opened. */
  function repositories() {
    // The page read again keeps it with its rows, or it would be shorter until they are there.
    if (reachable?.box.isConnected) {
      if (reachable.box.open) reachable.read();
      return reachable.box;
    }
    const list = el("div", {});
    const status = el("p", { class: "muted small", role: "status" });
    const box = card("Repositories", false, list, status);
    let asked = false;
    const read = () => {
      asked = true;
      ask("/api/repos").then((found) => {
        status.textContent = found.length ? "" : "None yet.";
        keepReached(found);
        list.replaceChildren(...found.map((repo) => el("a", { class: "row", href: `/pr/${repo.name}` },
          el("b", {}, repo.name),
          el("span", { class: "facts small muted" }, repo.private && el("span", {}, "private"), repo.pushedAt && el("span", {}, `pushed ${ago(repo.pushedAt, Date.now())}`)))));
      }).catch((error) => {
        asked = false;
        status.textContent = error.message;
      });
    };
    box.addEventListener("toggle", () => {
      if (!box.open || asked) return;
      status.textContent = "Loading...";
      read();
    });
    reachable = { box, read };
    return box;
  }

  async function home() {
    // Once the app is seen to have all it needs it is not asked about again: one call to
    // GitHub fewer.
    const [me, pulls] = await Promise.all([ask(appSeen() === "1" ? "/api/me?installed=true" : "/api/me"), ask("/api/pulls")]);
    noteApp(me);
    const lately = recent(me.login);
    opened = lastSeen(me.login);
    // Those also in a list are known to have changed since.
    const updates = new Map(Object.values(pulls).flatMap((list) => list?.nodes || []).filter((p) => p?.number)
      .map((p) => [`/${p.__typename === "Issue" ? "issue" : "pr"}/${p.repository.nameWithOwner}/${p.number}`, p.updatedAt]));
    // One box: what names a pull request or a repository opens it, anything else is searched.
    const input = el("input", {
      type: "search", name: "q", placeholder: "Search, or owner/repo#12", "aria-label": "Search or open a pull request",
      autocapitalize: "off", autocorrect: "off", spellcheck: "false",
    });
    const open = (event) => {
      event.preventDefault();
      const wanted = input.value.trim();
      if (wanted) goFor(wanted, named(wanted), said);
    };
    const said = el("p", { class: "pad small wait", role: "status" });
    const leaving = el("span", { role: "status" });
    /** What the browser keeps for them under `key`, also from when it was not known who they are, or null. */
    const theirs = (key) => (key.startsWith(`${me.login}/`) ? key.slice(me.login.length + 1)
      : /^(?:(?:pending|writing):|(?:recent|searches|list|permissions-later)$)/.test(key) ? key : null);
    /** What is kept that was not sent yet, here or by another tab: it goes with the sign in. */
    const unsent = () => {
      try {
        const kept = Object.entries(window.localStorage).filter(([, kept]) => !/^(?:\[\]|\{\}|null)$/.test(kept))
          .map(([key]) => theirs(key)).filter((key) => /^(?:pending|writing):/.test(key));
        // One of a file has its repository, branch, and path after this.
        const files = kept.filter((key) => /^writing:edit\/[^/]+\/[^/]+\//.test(key)).length;
        return [kept.length > files && "comments you have not sent", files > 0 && "changes to files you have not committed"].filter(Boolean).join(" and ");
      } catch { return ""; }
    };
    const out = el("button", { type: "button", class: "plain", on: { click: () => {
      const goes = unsent();
      if (goes) sure(out, `${goes[0].toUpperCase()}${goes.slice(1)} are deleted.`, "Sign out", leave);
      else leave();
    } } }, "Sign out");
    const leave = () => act([out], leaving, async () => {
      // An answer that comes after it can sign in again: what is sent is waited for, what is read is not.
      await answered();
      for (const patience of unanswered) patience.abort();
      const answer = await reach("/logout", { method: "POST" }, "No answer came from the site. You may still be signed in: try again.");
      // Still signed in, so what is kept stays too.
      if (!answer.ok) throw new Error("Could not sign out. Try again.");
      // What the browser kept for them goes with the sign in, and so does what it learned of
      // their installations.
      try {
        for (const key of Object.keys(window.localStorage)) {
          if (theirs(key) !== null) window.localStorage.removeItem(key);
        }
        // Tells the other tabs, and leaves nothing of it.
        window.localStorage.setItem(LEFT, "1");
        window.localStorage.removeItem(LEFT);
      } catch { /* nothing was kept */ }
      forgetVisit();
      whoIs = null;
      start();
    });
    // What finds each list again, to read more of it.
    const listed = "is:open sort:updated-desc";
    // One list shows at a time, the one last chosen or else the first with anything in it,
    // so the page stays short (DWEB-59).
    const lists = (await Promise.all([
      ["requested", "To review", section("Waiting for your review", pulls.requested, "Nothing is waiting for you.", { q: `${WAITING}${me.login}`, waiting: true })],
      ["mine", "Yours", section("Yours", pulls.mine, null, { q: `${listed} author:${me.login}` })],
      ["issues", "Issues", section("Issues you are part of", pulls.issues, null, { q: `${listed} involves:${me.login}`, issues: true })],
      ["mentioned", "Mentions", section("Mentioning you", pulls.mentioned, null, { q: `${listed} mentions:${me.login} -author:${me.login}` })],
      ["assigned", "Assigned", section("Assigned to you", pulls.assigned, null, { q: `${listed} assignee:${me.login}` })],
      ["reviewed", "Reviewed", section("Reviewed by you", pulls.reviewed, null, { q: `${listed} reviewed-by:${me.login} -author:${me.login} -review-requested:${me.login}` })],
    ].map(async ([name, label, made]) => [name, label, await made]))).filter(([, , made]) => made.length).map(([name, label, made]) => {
      const count = pulls[name]?.issueCount || 0;
      const panel = el("div", { role: "tabpanel", id: `list-${name}`, "aria-label": label }, made);
      const tab = el("button", { type: "button", role: "tab", "aria-controls": panel.id, on: { click: () => choose(name) } },
        count ? `${label} (${count})` : label);
      return { name, count, panel, tab };
    });
    function choose(name, keep = true) {
      for (const list of lists) {
        list.panel.hidden = list.name !== name;
        list.tab.setAttribute("aria-selected", String(list.name === name));
        list.tab.tabIndex = list.name === name ? 0 : -1;
      }
      inView(lists.find((l) => l.name === name).tab);
      if (keep) try { window.localStorage.setItem(own(me.login, "list"), name); } catch { /* not kept */ }
    }
    /** The arrow keys go from tab to tab, around. */
    function turn(event) {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      const at = lists.findIndex((l) => l.tab === event.target);
      const next = lists[(at + step + lists.length) % lists.length];
      choose(next.name);
      next.tab.focus();
    }
    let last = null;
    try { last = window.localStorage.getItem(own(me.login, "list")); } catch { /* the first */ }
    // Read again, it stays the one that shows.
    const on = $("view").querySelector("[role=tab][aria-selected=true]")?.getAttribute("aria-controls");
    const first = lists.find((l) => l.panel.id === on) || lists.find((l) => l.name === last) || lists.find((l) => l.count) || lists[0];
    choose(first.name, false);
    show(
      el("h1", { class: "unseen" }, "Pull requests"),
      me.installed === false && me.repositories && el("section", { class: "install", role: "alert" },
        el("h2", {}, "Install the GitHub App"),
        el("p", {}, "It is not installed on any repository yet. Until it is, private repositories "
          + "do not show, and commenting and reviewing fail."),
        el("a", { class: "button primary", href: me.repositories }, "Choose repositories on GitHub"),
        me.wider && el("p", { class: "small" }, el("a", { href: signInPath(true) }, "Or sign in with OAuth"), `. ${WIDER}`)),
      permissionsBox(me.login, notPutOff(me.login, me.missing)),
      el("form", { class: "open", role: "search", on: { submit: open } }, input, el("button", {}, "Go")),
      said,
      places(input, me.login),
      lists.length > 1 && el("div", { class: "tabs", role: "tablist", "aria-label": "Lists", on: { keydown: turn } }, lists.map((l) => l.tab)),
      lists.map((l) => l.panel),
      lately.length > 0 && card(`Recently viewed (${lately.length})`, false, ...lately.map((seen) => el("a", { class: "row", href: seen.path },
        el("span", { class: "muted small" }, news(seen.path, updates.get(seen.path)), `${seen.repo} #${seen.number}`),
        el("b", {}, titled(seen.title)),
        el("span", { class: "facts small muted" }, ago(new Date(seen.at).toISOString(), Date.now()))))),
      repositories(), settings(),
      el("footer", { class: "pad small muted" },
        el("span", {}, `Signed in as ${me.login} with ${me.wide ? "OAuth (all your repositories)" : "the GitHub App (where it is installed)"}`),
        me.wider && el("a", { href: signInPath(!me.wide) }, me.wide ? "Switch to the GitHub App" : "Switch to OAuth"),
        !me.wide && me.repositories && el("a", { href: me.repositories, rel: "noopener" }, "Choose the repositories shown"),
        outside("https://jaemk.github.io/detente/guide/install.html", "Install the desktop app"),
        el("a", { href: "/about" }, "About"), " ",
        out, " ", leaving));
    if (me.wide) bell();
    if (location.hash === "#settings") unfolded("Settings").scrollIntoView();
  }

  /** Puts the way to the notifications at the top of the page, with how many are not read. */
  function bell() {
    const link = el("a", { class: "bell", href: "/notifications", "aria-label": "Notifications", title: "Notifications" }, icon("bell"));
    const tools = $("masthead").querySelector(".tools");
    tools.querySelector(".bell")?.remove();
    tools.prepend(link);
    ask("/api/notifications?brief=true").then(({ rows, more }) => {
      if (!rows.length) return;
      const count = `${rows.length}${more ? "+" : ""}`;
      link.append(el("span", { "aria-hidden": "true" }, count));
      link.setAttribute("aria-label", `Notifications (${count} unread)`);
    }, () => {});
  }

  /** Why GitHub tells of something, as it is said, and whether it asks something of the reader. */
  const REASONS = {
    review_requested: ["wants your review", true], approval_requested: ["waits for your approval", true], mention: ["mentions you", true],
    team_mention: ["mentions your team", true], assign: ["assigned to you", true], security_alert: ["security alert", true], invitation: ["invitation", true],
    author: ["yours"], comment: ["you commented"], state_change: ["you changed it"], ci_activity: ["Actions"], manual: ["subscribed"], subscribed: ["watching"],
  };

  /** What a notification is of, by GitHub's name for it, where that is no pull request and the reason does not say it. */
  const SUBJECTS = { Issue: "issue", Release: "release", Discussion: "discussion", Commit: "commit", CheckSuite: "run", WorkflowRun: "run" };

  /**
   * Marks the notifications `ids` as `action` says ("read", or "done"), and gives those it was done to
   * to `each`. GitHub takes them one by one, so it can be some of them.
   */
  async function several(action, ids, each) {
    let taken = 0;
    for (let at = 0; at < ids.length; at += 50) {
      const some = ids.slice(at, at + 50).map(Number);
      const { done } = await send("/api/notifications/several", { action, ids: some });
      done.map(String).forEach(each);
      taken += done.length;
      if (done.length < some.length) throw new Error(`GitHub took ${taken} of ${ids.length}. Try again for the others.`);
    }
  }

  /**
   * What was done with notifications in this tab, by their ids: those `read` since the inbox was opened, as
   * they were listed, and when those `done` with were updated last. Also the one opened last (`at`), and
   * those to go on to from it (`next`).
   */
  const inbox = {
    get: () => {
      try { return { read: {}, done: {}, ...JSON.parse(window.sessionStorage.getItem("inbox")) }; } catch { return { read: {}, done: {} }; }
    },
    set: (part) => {
      try { window.sessionStorage.setItem("inbox", JSON.stringify({ ...inbox.get(), ...part })); } catch { /* they are as GitHub says */ }
    },
    read: (note) => inbox.set({ read: { ...inbox.get().read, [note.id]: { ...note, unread: false } } }),
    /** Notes that `note` is done with, or `not`. */
    done: ({ id, updatedAt }, not = false) => inbox.set({ done: { ...inbox.get().done, [id]: not ? undefined : updatedAt } }),
  };

  /** Notes that `note` is opened, with those to go on to `next`, and marks it read when it is not. */
  function opens(note, next) {
    inbox.set({ at: note, next });
    if (!note.unread) return;
    inbox.read(note);
    // Sent though the page is left for what it is about.
    reach(`/api/notifications/${note.id}`, { method: "POST", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "read" }) }).catch(() => {});
  }

  /** On the page a notification led to: being done with that one, and the page of the next (DWEB-126). */
  function trail() {
    const { at, next = [], done } = inbox.get();
    if (at?.path?.split(/[?#]/)[0] !== location.pathname) return null;
    const status = el("span", { class: "small", role: "status" });
    const ended = () => el("span", { class: "muted" }, "Done with it");
    const finish = el("button", { type: "button", on: { click: () => act([finish], status, async () => {
      inbox.done(at);
      await send(`/api/notifications/${at.id}`, { action: "done" }).catch((error) => {
        inbox.done(at, true);
        throw error;
      });
      finish.replaceWith(ended());
    }) } }, icon("done"), "Done");
    const [to, ...others] = next.filter(({ id, updatedAt }) => !(done[id] >= updatedAt));
    return el("div", { class: "trail" }, el("a", { href: "/notifications", "aria-label": "Notifications" }, icon("bell"), el("span", {}, "Notifications")), status,
      done[at.id] >= at.updatedAt ? ended() : finish,
      to && el("a", { class: "button", href: to.path, title: to.title, "aria-label": `Next: ${to.title}`, on: { click: () => opens(to, others) } }, `Next (${others.length + 1})`));
  }

  /** The notifications (DWEB-83), or them come back to (`again`): then those read meanwhile are still where they were. */
  async function inboxPage(current, again) {
    document.title = "Notifications";
    const { login: user, wide, wider } = await account();
    if (user && !wide) {
      return show(el("header", { class: "pad" }, el("h1", {}, "Notifications")),
        el("section", { class: "pad" }, el("p", {}, "GitHub gives notifications only to an OAuth sign in, not to the GitHub App."),
          el("div", { class: "buttons" }, wider && el("a", { class: "button primary", href: signInPath(true) }, "Sign in with OAuth"),
            el("a", { class: "button", href: onGitHub(), target: "_blank", rel: "noopener noreferrer" }, "Open on GitHub")),
          wider && el("p", { class: "small muted" }, WIDER)));
    }
    const which = new URLSearchParams(location.search).get("show") || "";
    const of = new URLSearchParams(location.search).get("repo") || "";
    const asks = `${{ mine: "participating=true&", all: "all=true&" }[which] || ""}${of && `${new URLSearchParams({ repo: of })}&`}`;
    const to = (is, repo) => {
      const query = new URLSearchParams({ ...(is && { show: is }), ...(repo && { repo }) });
      return `/notifications${String(query) && `?${query}`}`;
    };
    // Those of one repository, of the ones listed.
    const repos = new Set(of && [of]);
    const only = el("select", { class: "quick", "aria-label": "Repository", "aria-current": of ? "true" : undefined, on: { change: () => location.assign(to(which, only.value)) } });
    if (!again) inbox.set({ read: {} });
    const until = new Date().toISOString();
    const first = await ask(`/api/notifications?${asks}page=1`);
    if (!current()) return null;
    const status = el("span", { class: "small", role: "status" });
    /** The notifications listed, by their id, and whether each is still in the list at GitHub. */
    const listed = new Map();
    const settle = (id) => { if (which !== "all") listed.set(id, false); };
    /** The notification of each row. */
    const notes = new Map();
    /** What draws each that is not read as read, by its id. */
    const unseen = new Map();
    const list = el("div", {});
    /** Takes the row `made` away, as its notification is done with: GitHub lists it no more. */
    const drop = (made) => {
      const { id } = notes.get(made);
      listed.set(id, false);
      unseen.delete(id);
      notes.delete(made);
      made.remove();
    };
    const row = (note) => {
      const { id, title, repo, number, kind, reason, updatedAt, path, url, author } = note;
      const [why, asked] = REASONS[reason] || [String(reason).replaceAll("_", " ")];
      const said = el("span", { class: "small bad", role: "status" });
      const dot = note.unread && el("span", { class: "news", role: "img", "aria-label": "Unread", title: "Unread" });
      if (note.unread) unseen.set(id, () => {
        unseen.delete(id);
        made.classList.add("seen");
        dot.remove();
        settle(id);
        draw();
      });
      const seen = () => {
        const rows = [...list.children].map((row) => notes.get(row));
        const next = rows.slice(rows.findIndex((of) => of.id === id) + 1).filter((of) => of.path && unseen.has(of.id));
        opens({ ...notes.get(made), unread: unseen.has(id) }, next);
        unseen.get(id)?.();
      };
      const done = el("button", { type: "button", class: "tick", "aria-label": `Done with ${title}`, title: "Done", on: { click: async () => {
        done.disabled = true;
        said.textContent = "";
        // By now, as a list that is on its way may still have it.
        inbox.done(note);
        try {
          await send(`/api/notifications/${id}`, { action: "done" });
          const next = made.nextElementSibling || made.previousElementSibling;
          drop(made);
          next?.querySelector(".tick").focus({ preventScroll: true });
          draw();
        } catch (error) {
          inbox.done(note, true);
          said.textContent = error.message;
          done.disabled = false;
        }
      } } }, icon("done"));
      const made = el("div", { class: note.unread ? "row note" : "row note seen" },
        el("a", { href: path || url, target: !path && "_blank", rel: !path && "noopener noreferrer", on: { click: seen } },
          el("span", { class: "muted small" }, dot, `${repo}${number ? ` #${number}` : ""}`),
          el("b", {}, titled(title)),
          el("span", { class: "facts small" }, author ? by(author, updatedAt, Date.now()) : el("span", { class: "muted" }, ago(updatedAt, Date.now())),
            note.state && (note.isDraft || note.state !== "OPEN") && chip(note), el("span", { class: asked ? "wait" : "muted" }, why),
            SUBJECTS[kind] && el("span", { class: "muted" }, SUBJECTS[kind]))),
        said, done);
      notes.set(made, { ...note, from: asks });
      return made;
    };
    let longer = false;
    const add = (found) => {
      const { read, done } = inbox.get();
      const shows = ({ id, updatedAt }) => !listed.has(id) && !(done[id] >= updatedAt);
      const fresh = found.rows.filter(shows).map((note) => (read[note.id]?.updatedAt >= note.updatedAt ? { ...note, unread: false } : note));
      // GitHub no longer lists those that were read: they go before the first that is older.
      for (const note of Object.values(read)) {
        if (note.from !== asks || !shows(note) || fresh.some(({ id }) => id === note.id)) continue;
        const at = fresh.findIndex(({ updatedAt }) => updatedAt < note.updatedAt);
        if (at >= 0 || !found.more) fresh.splice(at < 0 ? fresh.length : at, 0, note);
      }
      for (const { id, unread } of fresh) listed.set(id, unread || which === "all");
      list.append(...fresh.map(row));
      for (const { repo } of fresh) repos.add(repo);
      only.replaceChildren(el("option", { value: "" }, of ? "Every repository" : "Repository"), ...[...repos].sort().map((repo) => el("option", { value: repo, selected: repo === of }, repo)));
      only.hidden = !of && repos.size < 2;
      longer = found.more;
      draw();
    };
    const further = async () => {
      // Those read or done with left GitHub's list, so the rest moved up in it.
      const there = [...listed.values()].filter(Boolean).length;
      const before = list.childNodes.length;
      // Past a page that has only those done with, which GitHub may still list.
      for (let page = Math.floor(there / 50) + 1; ; page++) {
        add(await ask(`/api/notifications?${asks}page=${page}`));
        deep.set("", page);
        if (list.childNodes.length > before || !longer) break;
      }
    };
    const more = el("button", { type: "button", on: { click: () => act([more], status, further) } }, "Load more");
    // GitHub marks all there are at once, but not those one takes part in: these are the ones listed.
    const mine = which === "mine";
    const asking = el("div", {});
    const said = el("div", { class: "small", role: "status" });
    const confirm = (...asked) => {
      const row = el("div", {});
      asking.replaceChildren(row);
      sure(row, ...asked);
    };
    const readAll = () => {
      const ids = [...unseen.keys()];
      confirm(`Mark ${mine ? plural(ids.length, "notification") : `all${of && ` of ${of}`}`} as read?`, "Mark as read", () => act([clean], said, async () => {
        if (mine) await several("read", ids, (id) => unseen.get(id)?.());
        else await send("/api/notifications", { until, ...(of && { repo: of }) });
        await refreshed();
      }));
    };
    /** The rows that can be done with at once, by what they are. */
    const kinds = () => [
      ["read notification", ({ id }) => !unseen.has(id)],
      ["merged or closed one", ({ state }) => state === "MERGED" || state === "CLOSED"],
      ["release", ({ kind }) => kind === "Release"],
    ].map(([what, is]) => [what, [...notes].filter(([, note]) => is(note)).map(([row]) => row)]).filter(([, rows]) => rows.length);
    const doneAll = (what, rows) => {
      const news = rows.filter((row) => unseen.has(notes.get(row).id)).length;
      confirm(`Done with ${plural(rows.length, what)}?${news ? ` ${news} unread.` : ""}`, "Done", () => act([clean], said, async () => {
        // Some may have been done with while it was asked.
        const left = new Map(rows.filter((row) => notes.has(row)).map((row) => [notes.get(row).id, row]));
        for (const row of left.values()) inbox.done(notes.get(row));
        try {
          await several("done", [...left.keys()], (id) => {
            drop(left.get(id));
            left.delete(id);
          });
        } finally {
          for (const row of left.values()) inbox.done(notes.get(row), true);
          draw();
        }
        if (!list.childNodes.length && longer) await further();
      }));
    };
    const clean = el("select", { "aria-label": "Clean up", on: { change: () => {
      const { value } = clean;
      clean.value = "";
      // Cancelled, it is come back to.
      pressed = clean;
      if (value === "seen") readAll();
      else doneAll(...kinds().find(([what]) => what === value));
    } } });
    const nothing = el("p", { class: "pad muted" }, which === "all" ? "No notifications." : "Nothing unread.");
    const draw = () => {
      nothing.hidden = list.childNodes.length > 0 || longer;
      more.hidden = !longer;
      const ways = [unseen.size > 0 && ["seen", mine ? "Mark these as read" : "Mark all as read"], ...kinds().map(([what, rows]) => [what, `Done with ${plural(rows.length, what)}`])].filter(Boolean);
      clean.replaceChildren(el("option", { value: "" }, "Clean up"), ...ways.map(([value, label]) => el("option", { value }, label)));
      clean.hidden = !ways.length;
    };
    const tabs = [["", "Unread"], ["mine", "Participating"], ["all", "All"]].map(([is, label]) =>
      el("a", { href: to(is, of), "aria-current": is === which ? "page" : undefined }, label));
    add(first);
    for (let page = 2; longer && page <= deep.get(""); page++) add(await ask(`/api/notifications?${asks}page=${page}`));
    if (!current()) return null;
    // Come back to, it shows at once what was done from the page of one.
    const back = ({ persisted }) => {
      const { read, done } = persisted ? inbox.get() : { read: {}, done: {} };
      for (const [row, { id, updatedAt }] of notes) {
        if (read[id]) unseen.get(id)?.();
        if (done[id] >= updatedAt) drop(row);
      }
      draw();
    };
    window.addEventListener("pageshow", back);
    unwatch = () => window.removeEventListener("pageshow", back);
    return show(el("header", { class: "pad heading" }, el("h1", {}, "Notifications"), clean), el("nav", { class: "tabs", "aria-label": "Which" }, tabs, only),
      el("div", { class: "pad cleaning" }, asking, said), list, nothing, el("div", { class: "pad" }, el("div", { class: "buttons" }, more), status));
  }

  // -------------------------------------------------------------------------
  // One pull request
  // -------------------------------------------------------------------------

  function text(html) {
    const body = el("div", { class: "text" });
    body.innerHTML = html;
    for (const link of body.querySelectorAll("a[href]")) {
      const path = here(link.href) || (link.classList.contains("user-mention") && named(link.href));
      if (path) {
        link.setAttribute("href", path);
        continue;
      }
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    }
    // A name or a flag is on one line: `--dry-run` would be cut at its dashes.
    for (const code of body.querySelectorAll(":not(pre) > code")) if (code.textContent.length < 24) code.classList.add("whole");
    for (const code of body.querySelectorAll("pre")) {
      const held = el("div", { class: "held" });
      code.replaceWith(held);
      held.append(code, copying(code));
    }
    return body;
  }

  /** The button that copies `code`, and says so for two seconds (DWEB-94). */
  function copying(code) {
    const button = el("button", { type: "button", class: "copy", "aria-label": "Copy", title: "Copy", on: { click: async () => {
      try {
        await window.navigator.clipboard.writeText(code.textContent.replace(/\n$/, ""));
      } catch {
        // Not allowed here: chosen, it can be copied by hand.
        window.getSelection().selectAllChildren(code);
        return;
      }
      button.replaceChildren(icon("done"));
      button.setAttribute("aria-label", "Copied");
      window.setTimeout(() => {
        button.replaceChildren(icon("copy"));
        button.setAttribute("aria-label", "Copy");
      }, 2000);
    } } }, icon("copy"));
    return button;
  }

  /**
   * `body` (Markdown) with its `at`th task ticked or not, and how many it has: those in code are
   * none. Null when there is no such task.
   */
  function ticked(body, at, on) {
    let fence = null;
    let count = 0;
    const lines = body.split("\n").map((line) => {
      const [, mark] = /^\s*(?:>\s*)*(?:[-*+]\s+|\d+[.)]\s+)*(`{3,}|~{3,})/.exec(line) || [];
      if (fence) {
        if (mark?.startsWith(fence) && !line.trim().slice(mark.length).trim()) fence = null;
        return line;
      }
      if (mark) {
        fence = mark;
        return line;
      }
      const task = /^(\s*(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+)+\[)[ xX](\]\s+\S[^]*)$/.exec(line);
      if (!task) return line;
      count += 1;
      return count === at + 1 ? `${task[1]}${on ? "x" : " "}${task[2]}` : line;
    });
    return { body: lines.join("\n"), count };
  }

  /** The description, whose tasks one who may change it ticks where they are (DWEB-81). */
  function description(page) {
    const { pull } = page;
    const drawn = text(pull.bodyHTML);
    const boxes = [...drawn.querySelectorAll("li.task-list-item input[type=checkbox]")];
    const status = el("p", { class: "small", role: "status" });
    // Only when each box is surely one line of what was written.
    if (pull.viewerCanUpdate && boxes.length && ticked(pull.body || "", -1).count === boxes.length) {
      boxes.forEach((box, at) => {
        box.disabled = false;
        const label = el("label", { class: "task" });
        box.replaceWith(label);
        label.append(box);
        box.setAttribute("aria-label", label.parentElement.textContent.trim().split("\n")[0] || "Task");
        box.addEventListener("change", async () => {
          const { checked } = box;
          const { body } = ticked(pull.body, at, checked);
          let done = false;
          // The others wait: each is a change to the whole description.
          await act(boxes, status, async () => {
            await send(`${page.api}/act`, { action: "edit", body, was: pull.body, issue: page.issue });
            pull.body = body;
            done = true;
          });
          if (!done) box.checked = !checked;
        });
      });
    }
    if (!pull.reactionGroups) return card("Description", true, clamped(drawn), status);
    const { shown, pick } = reactions(pull, status);
    return card("Description", true, clamped(drawn), el("div", { class: "buttons acts" }, shown, pick), status);
  }

  const EMOJI = {
    THUMBS_UP: "\u{1F44D}", THUMBS_DOWN: "\u{1F44E}", LAUGH: "\u{1F604}", HOORAY: "\u{1F389}",
    CONFUSED: "\u{1F615}", HEART: "\u{2764}\u{FE0F}", ROCKET: "\u{1F680}", EYES: "\u{1F440}",
  };

  const COMMENTED = /-->/;
  /**
   * What starts lines that are HTML and not Markdown, and what ends them. Browsers end some later than
   * GitHub's Markdown does, and what they do not draw could stand after it.
   */
  const HTML = [
    [/^<(?:pre|script|style|textarea|iframe|noembed|noframes|noscript|select|svg|template|title|xmp)(?=[\s/>]|$)(?!.*<\/)/i,
      /<\/(?:pre|script|style|textarea|iframe|noembed|noframes|noscript|select|svg|template|title|xmp)/i],
    [/^<\?(?!.*\?>)/, /\?>/], [/^<![a-z](?!.*>)/i, />/], [/^<!\[CDATA\[(?!.*\]\]>)/, /\]\]>/],
    // Those of a block, or a tag alone on its line, up to an empty line.
    [new RegExp("^</?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|"
      + "fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6r]|head|header|html|legend|li|link|main|menu|menuitem|nav|ol|optgroup|"
      + "option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|tr|track|ul)(?=[\\s/>]|$)|^</?[a-z][\\w-]*(?:\\s[^<>]*)?/?>\\s*$", "i"), /^\s*$/],
  ];

  /**
   * The text of the suggestion in a comment's markdown, "" when it removes the lines, or null: where there is more
   * than one, and where it does not show, as one in an HTML comment.
   */
  function suggestionOf(body) {
    // Read as Markdown is: a block ends at a fence as long as its own, so one of four
    // backticks can hold one of three.
    let [block, until, count, text] = [null, null, 0, null];
    for (const line of (body || "").replace(/\r\n/g, "\n").split("\n")) {
      const fence = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line);
      if (block) {
        if (fence && fence[2].startsWith(block.fence) && !fence[3].trim()) {
          if (block.ours) text = block.lines.map((l) => `${l}\n`).join("");
          block = null;
        } else block.lines.push(line.replace(new RegExp(`^ {0,${block.indent}}`), ""));
        continue;
      }
      // One that is hidden, or in a list, is another too.
      if (/^(?:\s|[-*+]\s|\d{1,9}[.)]\s)*(?:`{3,}|~{3,})\s*suggestion\b/.test(line)) count += 1;
      // Backticks after the fence make it code in a line of text.
      if (!until && fence && !(fence[2][0] === "`" && fence[3].includes("`"))) {
        block = { indent: fence[1].length, fence: fence[2], ours: /^\s*suggestion\b/.test(fence[3]), lines: [] };
        continue;
      }
      const bare = line.replace(/^(?:[\s>]|[-*+]\s|\d{1,9}[.)]\s)+/, "");
      const raw = until || HTML.find(([from]) => from.test(bare))?.[1];
      const read = raw ? line : line.replace(/`[^`]+`/g, "");
      // A comment goes on over an empty line, also one begun in what that ends.
      if (read.lastIndexOf("<!--") > read.lastIndexOf("-->")) until = COMMENTED;
      else until = until?.test(line) ? null : raw || null;
    }
    return count === 1 ? text : null;
  }

  /** `code` as a block of `kind`, in a fence longer than any it holds. */
  function fenced(code, kind = "") {
    const longest = Math.max(2, ...(code.match(/`{3,}/g) || []).map((run) => run.length));
    const fence = "`".repeat(longest + 1);
    return `${fence}${kind}\n${code}\n${fence}`;
  }

  /**
   * The suggestions of a page to commit, one by one or several as one commit (DWEB-25). The
   * page goes on showing the commit it was read at, so a suggestion below lines already
   * committed is moved by what those added or removed.
   */
  function suggestionsOf(page) {
    const committed = [];
    /** Those to commit together, by their comment: the files are made again for another range. */
    const waiting = new Map();
    const label = el("span", {});
    const status = el("span", { class: "small", role: "status" });
    const moved = ({ path, start, end, text }) => {
      const before = committed.filter((c) => c.path === path);
      if (before.some((c) => c.start <= end && start <= c.end)) {
        throw new Error("Another suggestion for these lines was committed. Reload to see it.");
      }
      const by = before.filter((c) => c.end < start).reduce((sum, c) => sum + c.by, 0);
      return { path, start: start + by, end: end + by, text };
    };
    const commit = async (all) => {
      const sent = { commit: page.tip || page.pull.headRefOid, items: all.map((s) => moved(s)) };
      page.committing = true;
      const done = await send(`${page.api}/suggestions`, sent).finally(() => { page.committing = false; });
      page.tip = done.commit;
      for (const s of all) {
        const lines = s.text ? s.text.replace(/\n$/, "").split("\n").length : 0;
        committed.push({ ...s, by: lines - (s.end - s.start + 1) });
        waiting.delete(s.id);
        s.done();
      }
      draw();
      page.committed();
    };
    const spot = ({ start, end }) => (start === end ? `line ${start}` : `lines ${start}-${end}`);
    /** Asks in place of `row` whether to commit `some`, whose lines it shows as they will be, and where unless it is at them. */
    const ask = (row, some, run, there = false) => {
      const [one, more] = some;
      const puts = some.map((s) => [!there && el("div", { class: "small" }, `${s.path}, ${spot(s)}${s.text ? "" : ", removed"}`),
        s.text && el("pre", { class: "put" }, bared(s.text)), s.text && hides(s.text.split("\n"))]);
      sure(row, more ? `Commit these ${some.length} suggestions?` : one.text ? `Put this in place of ${spot(one)}?` : `Remove ${spot(one)}?`,
        "Commit", run, el("div", { class: "puts" }, puts));
    };
    const all = el("button", { type: "button", class: "primary", on: { click: () => {
      const some = [...waiting.values()];
      ask(row, some, () => act([all], status, () => commit(some)));
    } } });
    const row = el("div", { class: "buttons" }, label, all);
    const box = el("div", { class: "batch", hidden: true }, row, status);
    const draw = () => {
      // What was asked was of those there were.
      box.replaceChildren(row, status);
      box.hidden = !waiting.size;
      label.textContent = `${plural(waiting.size, "suggestion")} to commit`;
      all.textContent = "Commit as one";
    };
    return {
      box, commit, ask,
      has: (s) => waiting.has(s.id),
      toggle(s) {
        if (!waiting.delete(s.id)) waiting.set(s.id, s);
        draw();
      },
      /** Takes `s` for the one its comment had when the files were made before, or before it was edited. */
      shown(s) {
        if (waiting.has(s.id)) {
          waiting.set(s.id, s);
          draw();
        }
        if (committed.some((c) => c.id === s.id)) s.done();
      },
      /** Leaves out the one of comment `id`, which has none any more. */
      drop(id) {
        if (waiting.delete(id)) draw();
      },
    };
  }

  /** Why a comment is hidden, and as it is said. */
  const HIDDEN = ["OUTDATED", "RESOLVED", "OFF_TOPIC", "DUPLICATE", "SPAM", "ABUSE"];
  const folded = (why) => String(why || "hidden").toLowerCase().replaceAll("_", " ").replace("-", " ");

  /** Gives `url` to the device's share sheet, or the clipboard where there is none. */
  async function shareLink(url) {
    if (window.navigator.share) return window.navigator.share({ title: document.title, url }).then(() => "");
    await window.navigator.clipboard.writeText(url);
    return "Link copied.";
  }

  /** Who left the reaction of `group`, as GitHub lists them: the first ones, and how many more. */
  function whoReacted(group) {
    const logins = (group?.reactors.nodes || []).map((user) => user?.login).filter(Boolean);
    const more = (group?.reactors.totalCount || 0) - logins.length;
    const all = logins.map((login) => (login === sentAs ? "you" : login));
    if (more > 0) all.push(all.length ? `${more} more` : `${more} whose accounts are gone`);
    if (!all.length) return "Nobody any more";
    return all.length < 2 ? all[0] : `${all.slice(0, -1).join(", ")}${all.length > 2 ? "," : ""} and ${all.at(-1)}`;
  }

  /**
   * The reactions to `of`, a comment or a description: those there are, each to be joined or
   * taken back, and one to `pick`. What fails is said in `status`. Who left one shows while it
   * is pointed at or has the keys, and once it is held.
   */
  function reactions(of, status, after = () => {}) {
    const shown = el("span", { class: "reactions" });
    const names = el("span", { class: "reactors small", role: "status", hidden: true });
    /** Who reacted, asked for once until it changes; the reaction it is shown of; and when it will be. */
    let read = null;
    let at = null;
    let soon = 0;
    const leave = () => {
      window.clearTimeout(soon);
      document.removeEventListener("pointerdown", leave, true);
      at = null;
      names.hidden = true;
    };
    const tell = async (content) => {
      at = content;
      names.textContent = "...";
      names.hidden = false;
      read = read || ask(`/api/comment/${of.id}/reactors`);
      const said = await read.then((groups) => whoReacted(groups.find((g) => g.content === content)), (error) => {
        read = null;
        return error.message;
      });
      if (at === content) names.textContent = said;
    };
    const chip = (g) => {
      let pressed = false;
      let held = false;
      const touch = (event) => event.pointerType !== "mouse";
      return el("button", { type: "button", class: "react", "aria-pressed": String(g.viewerHasReacted), on: {
        pointerenter: (event) => { if (!touch(event)) soon = window.setTimeout(tell, 300, g.content); },
        // A finger that is lifted leaves too: what it held open stays until the next tap.
        pointerleave: (event) => { if (!touch(event)) leave(); },
        pointerdown: (event) => {
          pressed = true;
          held = false;
          if (touch(event)) soon = window.setTimeout(() => {
            held = true;
            document.addEventListener("pointerdown", leave, true);
            tell(g.content);
          }, 450);
        },
        pointerup: (event) => { if (touch(event)) window.clearTimeout(soon); },
        // It was the start of a scroll.
        pointercancel: () => window.clearTimeout(soon),
        contextmenu: (event) => { if (pressed && held) event.preventDefault(); },
        focus: () => { if (!pressed) tell(g.content); },
        blur: () => { pressed = false; leave(); },
        keydown: (event) => {
          held = false;
          if (event.key === "Escape") leave();
        },
        click: () => {
          pressed = false;
          if (held) held = false;
          else react(g.content, !g.viewerHasReacted);
        },
      } }, `${EMOJI[g.content] || g.content} ${g.reactors.totalCount}`);
    };
    const draw = () => {
      leave();
      read = null;
      const groups = (of.reactionGroups || []).filter((g) => g.reactors.totalCount);
      shown.replaceChildren(...groups.map(chip), ...(groups.length ? [names] : []));
    };
    const react = (content, on) => act([], status, async () => {
      of.reactionGroups = await send(`/api/comment/${of.id}/react`, { content, on });
      draw();
    });
    draw();
    const pick = el("select", { "aria-label": "React", on: { change: () => {
      if (pick.value) react(pick.value, true);
      pick.value = "";
      after();
    } } }, el("option", { value: "" }, "React"),
    Object.entries(EMOJI).map(([content, emoji]) => el("option", { value: content }, emoji)));
    return { shown, pick };
  }

  /**
   * A comment, with what the user may do to it: react, edit, delete, and commit its suggestion
   * when it is on a `thread` of the head's lines.
   */
  function said(comment, now, { page, thread, deleted, quote = page?.quote, suggest } = {}) {
    // A long comment is cut until it is asked for, so the ones after it are in reach.
    const shown = (html) => el("div", {}, clamped(html ? text(html) : el("div", {})));
    let body = shown(comment.bodyHTML);
    const status = el("span", { class: "small", role: "status" });
    const about = el("div", { class: "small muted about-it" }, el("span", {},
        by(comment.author, comment.createdAt || comment.submittedAt, now, true), " ",
        // One of a review begun on GitHub, which only its author sees.
        [comment.state, comment.commentState].includes("PENDING") ? el("span", { class: "wait" }, "pending, not submitted on GitHub")
          : comment.state && comment.state !== "COMMENTED" && state(comment.state)));
    const element = el("div", { class: "said" }, about, body);
    const name = commentIn(comment.url || "").slice(1);
    if (name) element.id = name;
    if (!comment.id) return element;
    const of = `/api/comment/${comment.id}`;
    // One hidden on GitHub is a line saying why, until it is asked for.
    const why = el("span", {});
    const shows = el("button", { type: "button", class: "plain shows", on: { click: () => folds(!element.classList.contains("folded")) } });
    const folds = (on) => {
      element.classList.toggle("folded", on);
      shows.textContent = on ? "Show" : "Fold";
      shows.setAttribute("aria-expanded", String(!on));
    };
    let hiding = () => {};
    const fold = () => {
      hiding();
      folds(Boolean(comment.isMinimized));
      why.textContent = `hidden as ${folded(comment.minimizedReason)}`;
      if (comment.isMinimized) {
        about.firstChild.append(why);
        more.before(shows);
      } else for (const part of [why, shows]) part.remove();
    };
    const { shown: reacted, pick } = reactions(comment, status, () => shut());
    // What is done less often is behind one button beside who said it.
    const menu = el("div", { class: "buttons menu", hidden: true }, pick);
    const more = el("button", { type: "button", class: "dots", "aria-label": "More actions", "aria-expanded": "false", on: { click: () => shut(!menu.hidden) } }, icon("ellipsis"));
    const shut = (hidden = true) => {
      menu.hidden = hidden;
      more.setAttribute("aria-expanded", String(!hidden));
    };
    about.append(more);
    about.after(menu);
    const acts = el("div", { class: "buttons acts" }, reacted);
    if (quote && comment.body) {
      menu.append(el("button", { type: "button", on: { click: () => {
        shut();
        quote(comment.body);
      } } }, "Quote reply"));
    }
    if (comment.viewerCanUpdate) {
      const edit = el("button", { type: "button", on: { click: () => {
        const cancel = () => {
          box.clear();
          box.element.replaceWith(body);
        };
        const kept = editing(page, comment.id, comment.body || "");
        const box = composer("Edit", [["Save", async (written) => {
          const done = await send(`${of}/edit`, { body: written, was: kept.from }).catch(unedited);
          comment.body = done.body ?? written;
          comment.bodyHTML = done.bodyHTML;
          const made = shown(done.bodyHTML);
          box.element.replaceWith(made);
          body = made;
          suggesting();
        }]], [], kept, { cancel, suggest, was: comment.body || "" });
        body.replaceWith(box.element);
        box.text.focus();
        shut();
      } } }, "Edit");
      menu.append(edit);
    }
    if (comment.viewerCanDelete && !comment.id.startsWith("PRR_")) {
      const remove = el("button", { type: "button", on: { click: () => {
        shut();
        sure(acts, "Delete this comment?", "Delete", () => act([remove], status, async () => {
          await send(`${of}/delete`, {});
          editing(page, comment.id, "").clear();
          page?.suggestions?.drop(comment.id);
          comment.deleted = true;
          element.remove();
          deleted?.();
        }));
      } } }, "Delete");
      menu.append(remove);
    }
    if (comment.viewerCanMinimize) {
      const hide = async (why) => {
        shut();
        await act([], status, async () => {
          Object.assign(comment, await send(`${of}/hide`, { why }));
          fold();
        });
      };
      const as = el("select", { "aria-label": "Hide as", on: { change: () => {
        const why = as.value;
        as.value = "";
        if (why) hide(why);
      } } }, el("option", { value: "" }, "Hide as"), HIDDEN.map((why) => el("option", { value: why }, folded(why))));
      const back = el("button", { type: "button", on: { click: () => hide(null) } }, "Unhide");
      hiding = () => { [as.hidden, back.hidden] = [comment.isMinimized, !comment.isMinimized]; };
      menu.append(as, back);
    }
    if (element.id) {
      const share = el("button", { type: "button", on: { click: () => {
        shut();
        act([share], status, () => shareLink(`${location.origin}${location.pathname}#${element.id}`));
      } } }, "Share");
      menu.append(share);
    }
    if (comment.url && comment.body) {
      const issue = el("a", { class: "button" }, "New issue");
      more.addEventListener("click", () => { issue.href = issueFrom(comment); });
      menu.append(issue);
    }
    if (comment.url) menu.append(el("a", { class: "button", href: comment.url, target: "_blank", rel: "noopener noreferrer" }, "Open on GitHub"));
    const both = el("span", { class: "buttons" });
    /** Offers to commit what the comment suggests, which an edit of it changes. */
    const suggesting = () => {
      if (!thread || !page || (page.read && !page.whole) || thread.diffSide !== "RIGHT" || mixed(thread) || thread.isOutdated || !thread.line
        || page.pull.state !== "OPEN") return;
      const batch = page.suggestions;
      const suggested = suggestionOf(comment.body);
      // What was asked was of the lines there were.
      element.querySelector(":scope > .sure")?.replaceWith(acts);
      if (suggested === null) {
        both.replaceChildren();
        batch.drop(comment.id);
        return;
      }
      const suggestion = {
        id: comment.id, path: thread.path, start: thread.startLine || thread.line, end: thread.line, text: suggested,
        done: () => {
          both.replaceChildren(el("button", { type: "button", disabled: true }, "Committed"));
        },
      };
      const batched = () => {
        later.setAttribute("aria-pressed", String(batch.has(suggestion)));
        later.textContent = batch.has(suggestion) ? "Remove from batch" : "Add to batch";
      };
      const later = el("button", { type: "button", on: { click: () => {
        batch.toggle(suggestion);
        batched();
      } } });
      batched();
      const apply = el("button", { type: "button", on: { click: () =>
        batch.ask(acts, [suggestion], () => act([apply, later], status, () => batch.commit([suggestion])), true) } }, "Commit suggestion");
      both.replaceChildren(apply, later);
      batch.shown(suggestion);
    };
    acts.append(both, status);
    element.append(acts);
    suggesting();
    fold();
    return element;
  }


  /**
   * Where an issue is begun from `comment`: named by its first line, it quotes the comment, as much of it as an
   * address should hold, and links to it (DWEB-133).
   */
  function issueFrom(comment) {
    const body = comment.body.trim().replace(/\r\n/g, "\n");
    const first = body.split("\n").find((line) => /[^\s>#*`~-]/.test(line) && !/^\s*(>|```)/.test(line)) || "";
    const plain = first.replace(/^[\s#*+-]+/, "").replace(/\*\*|__/g, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").trim();
    const title = plain.length > 100 ? `${plain.slice(0, 100).replace(/\s+\S*$/, "")}...` : plain;
    const at = (n) => {
      const cut = n < body.length ? `${body.slice(0, n)}...` : body;
      const quoted = cut.split("\n").map((line) => `> ${line}`.trimEnd()).join("\n");
      return `/issue/${repoShown()}/new?${new URLSearchParams({ title, body: `${quoted}\n\nFrom ${comment.url}` })}`;
    };
    let n = body.length;
    while (at(n).length > 6000) n = Math.floor(n * 0.8);
    return at(n);
  }

  /** A long description, cut to about 12 lines until "Show all" (text and blocks counted). */
  function clamped(body) {
    const long = body.textContent.length > 900 || body.querySelectorAll("p, li, pre, tr, img, br, h1, h2, h3").length > 12;
    if (!long) return body;
    body.classList.add("clamp");
    const all = el("button", { type: "button", class: "plain", "aria-expanded": "false", on: { click: () => {
      const cut = body.classList.toggle("clamp");
      all.textContent = cut ? "Show all" : "Show less";
      all.setAttribute("aria-expanded", String(!cut));
    } } }, "Show all");
    return [body, all];
  }

  function card(title, open, ...body) {
    return el("details", { class: "card", open },
      el("summary", {}, title), el("div", { class: "body" }, ...body));
  }

  /** The card of the page whose title starts with one of `names`. */
  const cardOf = (...names) => [...$("view").querySelectorAll("details.card")].find((c) => !c.hidden && names.some((name) => c.querySelector("summary")?.textContent.startsWith(name)));
  /** The same, opened. */
  function unfolded(...names) {
    const found = cardOf(...names);
    if (found) found.open = true;
    return found;
  }

  /** What goes to the part of the page that `find` gives. */
  const leads = (page, find) => () => {
    const to = find();
    if (page.go) page.go(to);
    else to?.scrollIntoView({ block: "start" });
  };

  /**
   * Whether `thread` waits for the reader (DWEB-130): they took part in it, or the pull request is theirs,
   * and what was said last is another's.
   */
  function forReader(page, thread) {
    const me = page.user?.toLowerCase();
    const by = thread.comments.nodes.filter((c) => !c.deleted).map((c) => c.author?.login?.toLowerCase());
    return Boolean(me) && !thread.isResolved && by.length > 0 && by.at(-1) !== me && (page.pull.viewerDidAuthor || by.includes(me));
  }

  /**
   * How an open pull request stands, under its title: its checks, review, open threads, and
   * whether it can be merged, each leading to where that is shown (DWEB-72).
   */
  function glance(page) {
    const { pull } = page;
    const holder = el("div", { class: "glance" });
    const go = (find) => leads(page, find);
    const pill = (color, label, run) => el("button", { type: "button", class: color, on: { click: run } }, label);
    const draw = () => {
      if (pull.state !== "OPEN") {
        holder.replaceChildren();
        return;
      }
      const found = rollup(pull);
      const went = outcome(found);
      const [color, word] = STATES[went] || [];
      const all = present(found?.contexts?.nodes || []).map(standOf);
      const bad = all.filter((name) => STATES[name]?.[0] === "bad").length;
      const some = bad ? `${plural(bad, "check")} failed`
        : went === "CANCELLED" && `${plural(all.filter((name) => name === went).length, "check")} cancelled`;
      const decision = decisionOf(pull);
      const decided = { APPROVED: "Approved", CHANGES_REQUESTED: "Changes requested", REVIEW_REQUIRED: "Review required" }[decision];
      const ready = ["good", unruled(pull) ? "Can be merged" : "Ready to merge"];
      const threads = (pull.reviewThreads?.nodes || []).filter((t) => !t.isResolved && !t.isOutdated);
      // With other changes shown it is of the threads there, as the bar's button is, or leads to the rest.
      const here = page.range ? page.threads() : threads;
      const waiting = here.filter((t) => forReader(page, t)).length;
      const theirs = !waiting ? "" : waiting === here.length ? " for you" : `, ${waiting} for you`;
      const stacked = stackedMerge(page);
      // That it is a draft its chip says, and GitHub does not say it here.
      const merge = pull.isInMergeQueue ? ["wait", "In the merge queue"]
        : pull.autoMergeRequest ? ["wait", "Auto-merge on"]
          : pull.mergeable === "CONFLICTING" ? ["bad", "Conflicts"]
            : stacked?.lag?.length ? ["bad", "Stack needs a rebase"]
              : pull.isDraft ? null : pull.mergeStateStatus === "CLEAN" && stacked?.held?.length ? ["wait", "Held up below"]
                : { CLEAN: ready, HAS_HOOKS: ready, UNSTABLE: ["good", "Can be merged"],
                  BEHIND: ["wait", `Behind ${pull.baseRefName}`], BLOCKED: ["wait", "Merging blocked"] }[pull.mergeStateStatus];
      const seen = deployed(pull).filter(({ url }) => url);
      // Reviewed since on this page, there is nothing new.
      const since = !pull.viewerDidAuthor && page.since?.of === pull.viewerLatestReview?.commit?.oid && page.since;
      holder.replaceChildren(...present([
        since && pill("wait", since.commits ? `${plural(since.commits, "new commit")} since your review` : "Changed since your review", since.show),
        word && pill(color, some || `Checks ${word}`, go(() => unfolded("Checks"))),
        decided && pill(STATES[decision][0], decided, go(() => unfolded("Details"))),
        (here.length || threads.length) > 0 && page.nextThread
          && pill("wait", here.length ? plural(here.length, "open thread") + theirs : `${plural(threads.length, "open thread")} in all changes`, () => page.nextThread()),
        merge && pill(...merge, go(() => $("view").querySelector("#merge"))),
        seen.length === 1 ? el("a", { href: seen[0].url, target: "_blank", rel: "noopener noreferrer", title: seen[0].name }, "Preview")
          : seen.length > 1 && pill("", plural(seen.length, "preview"), go(() => unfolded("Deployments"))),
      ]));
    };
    draw();
    page.glance = draw;
    page.parts.push(draw);
    page.stacked.push(draw);
    return holder;
  }

  /**
   * Whether `job`, which failed, began when another of the `failed` jobs of its run had: one that waits for the
   * others and fails for them, which says less than they do.
   */
  const failedFor = (job, failed) => failed.some((other) => other !== job && Date.parse(other.completedAt) <= Date.parse(job.startedAt));

  function checks(pull, page) {
    const found = rollup(pull);
    if (!found) return null;
    const order = { bad: 0, wait: 1, good: 3, muted: 4 };
    const placeOf = (stands) => (stands === "CANCELLED" ? 2 : order[STATES[stands]?.[0]] ?? order.muted);
    // Those the base branch asks for, by their id or name.
    const required = new Set((rollup({ commits: pull.required })?.contexts?.nodes || []).filter((c) => c?.isRequired).map((c) => c.databaseId || c.context));
    const all = present(found.contexts?.nodes || []).map((check) => {
      const stands = standOf(check);
      return { check, stands, place: placeOf(stands), needed: required.has(check.databaseId || check.context), run: check.checkSuite?.workflowRun?.databaseId };
    });
    const bad = all.filter(({ place }) => place === order.bad);
    const late = new Set(bad.filter((one) => one.run && failedFor(one.check, bad.filter(({ run }) => run === one.run).map(({ check }) => check))));
    all.sort((a, b) => a.place - b.place || late.has(a) - late.has(b) || b.needed - a.needed);
    const going = new Set(all.filter(({ place }) => place === order.wait).map(({ run }) => run));
    // What is done to a run is offered once, at the first of its checks.
    const offered = new Set();
    const first = (what, run) => Boolean(run) && !offered.has(what + run) && Boolean(offered.add(what + run));
    // What was opened or said under a check stays under it while it is shown.
    const under = new Map();
    const kept = (name, make) => {
      under.set(name, page.under?.get(name) || make());
      return under.get(name);
    };
    const rows = all.map(({ check, stands, place, needed, run }) => {
      const name = check.name || check.context;
      const how = state(stands);
      const url = check.detailsUrl || check.targetUrl;
      const link = run && page ? el("a", { href: `/run/${repoShown()}/${run}` }, name)
        : url && el("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, name);
      const row = el("div", { class: "check with" }, el("span", {}, link || name, " ", how, needed && [" ", el("span", { class: "muted small" }, "required")]));
      const waits = stands === "ACTION_REQUIRED";
      // A run under way can be stopped, and one waiting for leave to run given it.
      if (page && may(page.pull, "WRITE") && (waits || place === order.wait) && first("run", run)) {
        const [action, label, said] = waits ? ["approve_run", "Approve and run", "Approved."] : ["cancel_run", "Cancel run", "Cancelling."];
        row.append(kept(`${action} ${run}`, () => {
          const status = el("span", { class: "small", role: "status" });
          const press = el("button", { type: "button", on: { click: () => act([press], status, async () => {
            await send(`${page.api}/act`, { action, run });
            page.changed();
            return said;
          }) } }, label);
          return el("div", { class: "beside" }, press, status);
        }));
      } else if ((place === order.bad || stands === "CANCELLED") && check.databaseId && page) {
        row.append(kept(check.databaseId, () => failed(check, page)));
        // GitHub starts none of a run again while others of it go on.
        if (may(page.pull, "WRITE") && !going.has(run) && first("again", run)) row.append(kept(`again ${run}`, () => rerun(run, page)));
      }
      return { place, row, word: how.textContent };
    });
    if (page) page.under = under;
    // What failed or runs is what is looked for: many that passed, or were cancelled or skipped, are a line.
    const quiet = rows.filter((r) => r.place > order.wait);
    const loud = rows.filter((r) => r.place <= order.wait).map((r) => r.row);
    const left = found.contexts?.totalCount - rows.length;
    const more = left > 0 && el("p", { class: "muted small" }, outside(`${pull.url}/checks`, `${plural(left, "more check")} on GitHub`));
    const title = el("span", {}, "Checks ", state(outcome(found)));
    if (quiet.length <= 5) return card(title, false, more, ...rows.map((r) => r.row));
    const words = new Map();
    for (const r of quiet) words.set(r.word, (words.get(r.word) || 0) + 1);
    const tally = [...words].map(([word, count]) => `${count} ${word}`).join(", ");
    return card(title, false, more, ...loud,
      el("details", { class: "quiet" }, el("summary", { class: "small muted" }, tally), ...quiet.map((r) => r.row)));
  }

  /** Whether `text` is as `glob` says, in which `*` is any characters and `?` one. */
  function globbed(glob, text) {
    let [g, t, star, from] = [0, 0, -1, 0];
    while (t < text.length) {
      if (glob[g] === "*") [star, from, g] = [g, t, g + 1];
      else if (g < glob.length && (glob[g] === "?" || glob[g] === text[t])) [g, t] = [g + 1, t + 1];
      else if (star >= 0) [from, t, g] = [from + 1, from + 1, star + 1];
      else return false;
    }
    return /^\**$/.test(glob.slice(g));
  }

  /**
   * Who owns a file as the `CODEOWNERS` file `text` says (DWEB-154): what gives the owners of a path, those of the last
   * rule that matches it, which may name none. GitHub skips a line it does not take, and so does this.
   */
  function ownersIn(text) {
    const rules = [];
    for (const line of text.split("\n")) {
      const [whole, written] = /^\s*((?:\\.|[^\\\s])*)/.exec(line);
      const pattern = written.replace(/\\(.)/g, "$1");
      if (!pattern || /^[#!]/.test(pattern) || /[[\]]/.test(pattern)) continue;
      const names = line.slice(whole.length).split(/\s+/).filter(Boolean);
      const said = names.findIndex((name) => name.startsWith("#"));
      const name = pattern.replace(/\/+$/, "");
      const parts = name.replace(/^\//, "").split("/");
      rules.unshift({
        owners: said < 0 ? names : names.slice(0, said),
        folder: pattern.endsWith("/"),
        // `docs/*` is of the files right in it.
        only: name.endsWith("/*"),
        // With a slash before its end it is from the root, else in any folder.
        parts: name.includes("/") ? parts : ["**", ...parts],
      });
    }
    const matches = ({ folder, only, parts }, path) => {
      // How much of the path the parts so far can take.
      let at = new Set([0]);
      for (const part of parts) {
        const next = new Set();
        if (part === "**") for (let i = Math.min(...at); i <= path.length; i++) next.add(i);
        else for (const i of at) if (i < path.length && globbed(part, path[i])) next.add(i + 1);
        if (!next.size) return false;
        at = next;
      }
      return only ? at.has(path.length) : !folder || Math.min(...at) < path.length;
    };
    return (path) => {
      const parts = path.split("/");
      return rules.find((rule) => matches(rule, parts))?.owners || [];
    };
  }

  /** What the last commit was deployed to, the latest of each environment, with where it is to be seen (DWEB-153). */
  function deployed(pull) {
    const all = pull.deployed?.nodes?.[0]?.commit?.deployments?.nodes || [];
    const latest = new Map(present(all).map(({ environment, latestStatus }) => [environment, latestStatus]));
    return [...latest].filter(([, status]) => status && status.state !== "INACTIVE").map(([name, { state: stands, environmentUrl }]) => {
      const url = stands === "SUCCESS" && /^https?:\/\//.test(environmentUrl) ? environmentUrl : null;
      return { name: name || "deployment", stands, url };
    });
  }

  function deployments(pull) {
    const all = deployed(pull);
    if (!all.length) return null;
    return card(`Deployments (${all.length})`, false, all.map(({ name, stands, url }) =>
      el("div", { class: "check" }, url ? outside(url, name) : name, " ", stands === "SUCCESS" ? el("span", { class: "good" }, "deployed") : state(stands))));
  }

  /** Says `what` could not be read of a page that shows without it, which `again` asks for (DWEB-145). */
  function lacking(what, again) {
    const status = el("span", { role: "status" });
    const retry = el("button", { type: "button", on: { click: () => act([retry], status, again) } }, "Try again");
    return el("p", { class: "pad small" }, el("span", { class: "wait" }, what), " ", retry, " ", status);
  }

  /**
   * The runs of a pull request's head that wait for a person, which its checks do not say: read
   * after the page shows, and nothing when there are none.
   */
  function waitingRuns(pull, page) {
    const holder = el("div", {});
    const at = (run) => `/run/${repoShown()}/${run.id}`;
    /** Those that wait for approval to run: one box, and one button for all of them. */
    const approval = (runs) => {
      const many = `${runs.length} workflows wait for`;
      const only = runs.length === 1 && [el("a", { href: at(runs[0]) }, runs[0].workflow), " waits for"];
      if (!may(pull, "WRITE")) return el("p", { class: "pad small muted" }, only || many, " a maintainer's approval.");
      const left = [...runs];
      const status = el("p", { class: "small", role: "status" });
      const press = el("button", { type: "button", class: "primary", on: { click: () => act([press], status, async () => {
        // One after the other: when one is refused, those before it are not asked for again.
        for (; left.length; left.shift()) await send(`${page.api}/act`, { action: "approve_run", run: left[0].id });
        box.replaceWith(el("p", { class: "pad small", role: "status" }, "Approved."));
        page.changed();
      }) } }, runs.length === 1 ? "Approve and run" : "Approve and run all");
      const box = el("section", { class: "install", "aria-label": "Waiting for approval" },
        only ? el("p", {}, only, " approval to run.") : el("details", { class: "quiet" }, el("summary", {}, `${many} approval`),
          runs.map((run) => el("div", { class: "check" }, el("a", { href: at(run) }, run.workflow)))),
        el("p", { class: "small muted" }, "Look at what changed in the workflows first."),
        el("div", { class: "buttons" }, press), status);
      return box;
    };
    let of = null;
    const draw = () => {
      const head = page.tip || pull.headRefOid;
      if (pull.state !== "OPEN" || !head || of === head + rollup(pull)?.state) return null;
      of = head + rollup(pull)?.state;
      return ask(`/api/repo/${repoShown()}/runs?head=${head}`).then(({ runs }) => {
        const [unapproved, deploys] = [true, false].map((is) => runs.filter((run) => (run.state === "ACTION_REQUIRED") === is));
        holder.replaceChildren(...present([unapproved.length > 0 && approval(unapproved), ...deploys.map((run) => el("p", { class: "pad waits" },
          el("b", {}, run.workflow), " waits to deploy. ", el("a", { class: "button", href: at(run) }, "Review")))]));
      }).catch((error) => {
        of = null;
        // One who may not read them has none to approve.
        if (![403, 404].includes(error.status)) holder.replaceChildren(lacking("Whether workflows wait for approval could not be read.", draw));
      });
    };
    draw();
    page.parts.push(draw);
    return holder;
  }

  /** How many lines of a log are shown before its first error, until the earlier ones are asked for. */
  const BEFORE = 60;
  /** A line of a log that the runner, a compiler, or a run of tests says is an error, and a warning. */
  const WRONG = /^(?:error(?:\[\w+\])?: |E {3}|FAIL(?:ED)?\b|\s*--- FAIL: |test .+ \.\.\. FAILED$|test result: FAILED)/;
  const WARNS = /^warning(?:\[\w+\])?: /;
  /**
   * A job's log, from a little before the first error of the step that failed (it ends at `failed`,
   * a line of it), which `aim` scrolls to. `titles` are the lines that name a step or a group.
   */
  function logBox({ lines, titles = [], failed = null }) {
    if (!lines.length) return { element: el("p", { class: "small muted" }, "The log is empty."), aim() {} };
    const step = titles.findLast((at) => at < failed && lines[at].startsWith("Run ")) ?? 0;
    const first = failed === null ? -1 : lines.findIndex((line, at) => at >= step && (at === failed || WRONG.test(line)));
    const from = Math.max(0, (first < 0 ? lines.length : first) - BEFORE);
    const named = new Set(titles);
    /** What each line is drawn as. */
    const rows = [];
    const drawn = (start, end) => lines.slice(start, end).flatMap((line, i) => {
      const said = line.includes("://") ? leading(line, true) : [line];
      const kind = WRONG.test(line) ? "bad" : WARNS.test(line) ? "wait" : null;
      rows[start + i] = kind ? el("span", { class: kind }, said) : el(named.has(start + i) ? "b" : "span", {}, said);
      return [i > 0 && "\n", rows[start + i]];
    });
    // Those before it are asked for where they are missed: at its top.
    const earlier = from > 0 && el("button", { type: "button", class: "plain", on: { click: () => {
      const below = log.scrollHeight - log.scrollTop;
      earlier.replaceWith(...present([drawn(0, from), "\n"]));
      log.scrollTop = log.scrollHeight - below;
    } } }, plural(from, "earlier line"));
    const log = el("pre", { class: "log", tabindex: "0", "aria-label": "Log" }, earlier, drawn(from, lines.length));
    // It is put a few lines down: what led to it is above, and what it says of itself below.
    const to = (line) => { log.scrollTop += line.getBoundingClientRect().top - log.getBoundingClientRect().top - log.clientHeight / 5; };
    let shown = 0;
    const errors = [...log.querySelectorAll(".bad")];
    const error = rows[first];
    const next = first >= 0 && errors.length > 1 && el("button", { type: "button", on: { click: () => {
      shown = (shown + 1) % errors.length;
      to(errors[shown]);
      count.textContent = `${shown + 1} of ${errors.length}`;
    } } }, "Next error ");
    const count = el("span", { class: "small muted" }, `1 of ${errors.length}`);
    const aim = () => {
      shown = Math.max(0, errors.indexOf(error));
      count.textContent = `${shown + 1} of ${errors.length}`;
      if (error) to(error);
      else log.scrollTop = log.scrollHeight;
    };
    // Its lines wrap as the code's do, and are elsewhere once that is turned.
    const wraps = wrapToggle(log, "short");
    wraps.addEventListener("change", aim);
    const find = finderIn(log, lines, (i) => {
      if (!rows[i]) earlier.click();
      return rows[i];
    }, "the log");
    return { element: el("div", { class: "logged" }, el("div", { class: "buttons" }, next, next && count, findButton(find), wraps), log), aim };
  }

  /**
   * What the check `id` says besides its log (DWEB-84): what it noted on lines, each leading to
   * its line in the changes where `toLine` finds it, else in the file as of `ref`.
   */
  async function noted(id, ref, toLine = () => false) {
    const { title, summaryHTML, notes } = await ask(`/api/repo/${repoShown()}/check/${id}`);
    const rows = notes.map(({ path, line, level, title, message }) => {
      const href = path && `/code/${repoShown()}?${new URLSearchParams({ ref, path })}${line ? `#L${line}` : ""}`;
      return el("div", { class: `noted ${level === "failure" ? "bad" : "wait"}` },
        path && el("a", { href, on: { click: (event) => { if (toLine(path, line)) event.preventDefault(); } } }, filePath(path), line && `:${line}`),
        title && el("b", {}, title), el("span", { class: "message" }, leading(message, true)));
    });
    return present([title && el("p", { class: "small" }, el("b", {}, title)), rows, summaryHTML && text(summaryHTML)]);
  }

  /** The button `label` that shows what `read` gives in `holder`, or takes it away again. */
  function shows(label, holder, status, read) {
    const button = el("button", { type: "button", "aria-expanded": String(holder.childNodes.length > 0), on: { click: () => {
      if (holder.childNodes.length) {
        holder.replaceChildren();
        button.setAttribute("aria-expanded", "false");
        return null;
      }
      return act([button], status, async () => {
        await read();
        button.setAttribute("aria-expanded", "true");
      });
    } } }, label);
    return button;
  }

  /** Said under what a job noted when its log is not to be had, as of one that no machine took. */
  const logless = (url) => el("p", { class: "small muted" }, "There is no log to show. ", outside(url, "Open on GitHub"));

  /** What a check that failed or was cancelled says, and its job's log if it is one. */
  function failed(check, page) {
    const status = el("span", { class: "small", role: "status" });
    const holder = el("div", { class: "said-by" });
    const there = (error) => { throw Object.assign(error, { github: check.detailsUrl }); };
    const notes = () => noted(check.databaseId, page.pull.headRefOid, (path, line) => page.toLine?.(path, line));
    if (!check.checkSuite?.workflowRun?.databaseId) {
      // Another app's has no log here, only what it says.
      return el("div", { class: "beside" }, shows("Details", holder, status, async () => {
        const said = await notes().catch(there);
        holder.replaceChildren(...(said.length ? said : [el("p", { class: "small muted" }, "It says nothing more.")]));
      }), status, holder);
    }
    const show = shows("Log", holder, status, async () => {
      const [said, read] = await Promise.all([notes().catch(() => []), ask(`${page.api}/log/${check.databaseId}`).catch((error) => ({ error }))]);
      if (read.error) return holder.replaceChildren(...(said.length ? [...said, logless(check.detailsUrl)] : there(read.error)));
      const log = logBox(read);
      holder.replaceChildren(...said, log.element);
      return log.aim();
    });
    return el("div", { class: "beside" }, show, status, holder);
  }

  /** The button that runs the failed jobs of `run` again. */
  function rerun(run, page) {
    const status = el("span", { class: "small", role: "status" });
    const again = el("button", { type: "button", on: { click: () => act([again], status, async () => {
      await send(`${page.api}/act`, { action: "rerun", run });
      page.changed();
      return "Started again.";
    }) } }, "Re-run failed jobs");
    return el("div", { class: "beside" }, el("div", { class: "buttons" }, again, status));
  }

  const offered = new Map();
  /** The users who can be asked to review or assigned at `api`, asked for once. */
  function people(api) {
    if (!offered.has(api)) {
      offered.set(api, ask(`${api}/people`).catch(() => {
        offered.delete(api);
        return [];
      }));
    }
    return offered.get(api);
  }

  /** Editing the pull request's title and description under its header, in place of both. */
  function editPull(page) {
    const { pull } = page;
    const holder = el("div", {});
    let edited = [];
    const open = el("button", { type: "button", class: "plain", on: { click: () => {
      const named = editing(page, "title", pull.title);
      const described = editing(page, "description", pull.body || "");
      const title = el("input", { type: "text", "aria-label": "Title", value: named.get(), on: { input: () => named.set(title.value) } });
      const close = () => {
        named.clear();
        write.clear();
        holder.replaceChildren(open);
        for (const part of edited) part.hidden = false;
      };
      const was = (pull.body || "").replaceAll("\r\n", "\n");
      const cancel = el("button", { type: "button", class: "plain", on: { click: () => {
        if (title.value === pull.title && write.text.value === was && (!into || into.value === pull.baseRefName)) close();
        else sure(cancel.parentElement, "Discard your edit?", "Discard", close);
      } } }, "Cancel");
      // The branch it goes into can be another: what it changes is then read again.
      const into = !page.issue && pull.state === "OPEN" && el("select", { "aria-label": "Into" }, el("option", { value: pull.baseRefName }, pull.baseRefName));
      if (into) {
        ask(`/api/repo/${repoShown()}/branches`).then(({ branches }) => {
          into.append(...branches.filter(({ name }) => ![pull.baseRefName, pull.headRefName].includes(name)).map(({ name }) => el("option", { value: name }, name)));
        }, () => {});
      }
      const write = composer("Description", [["Save", async (body) => {
        const base = into && into.value !== pull.baseRefName ? into.value : undefined;
        title.readOnly = true;
        // What someone else wrote meanwhile is not written over: a title not changed here is not sent.
        const retitled = title.value !== pull.title && { title: title.value, title_was: named.from };
        const done = await send(`${page.api}/act`, { action: "edit", ...retitled, body, was: described.from, issue: page.issue, base }).catch((error) => {
          title.readOnly = false;
          return unedited(error);
        });
        close();
        if (base) return page.reload();
        Object.assign(pull, done);
        document.title = `${pull.title} #${pull.number}`;
        for (const draw of page.parts) draw();
      }, true]], [cancel], described);
      write.text.rows = 8;
      holder.replaceChildren(el("div", { class: "edit" }, title,
        into && el("div", { class: "ends" }, el("label", {}, el("span", { class: "muted small" }, "into"), " ", into)), write.element));
      // What is made anew when something else changes is in these, which stay.
      edited = present([$("view").querySelector("h1"), cardOf("Description")]).map((part) => part.parentElement);
      for (const part of edited) part.hidden = true;
      title.focus();
      return null;
    } } }, page.issue || pull.state !== "OPEN" ? "Edit title and description" : "Edit title, description, or base");
    holder.append(open);
    return holder;
  }

  /** A row of the details: its name, what sets it at the end of its line, and what is set under both. */
  const detail = (name, control, ...set) => el("div", { class: "detail" }, el("b", {}, name), control, ...set);

  /**
   * What is set on a pull request or an issue, and setting it: a fold whose line says what is, with
   * a row for each. A part gives its `row`, what the line says of it by `set`, and by `offer`
   * reads what can be picked once the fold opens.
   */
  function details(page, ...parts) {
    const rows = present(parts);
    if (!rows.length) return null;
    const title = el("span", {});
    const box = card(title, false, rows.map(({ row }) => row));
    page.detailed = () => {
      const said = present(rows.map(({ set }) => set && set()));
      title.replaceChildren("Details", ...(said.length ? [" ", el("span", { class: "muted small within" }, said.flatMap((one, i) => (i ? [", ", one] : [one])))] : []));
      box.hidden = rows.every(({ row }) => row.hidden);
    };
    box.addEventListener("toggle", () => { if (box.open) for (const { offer } of rows) if (offer) offer(); });
    page.detailed();
    page.parts.push(page.detailed);
    return box;
  }

  /** Gives `use` what `url` answers, once: what goes wrong `status` says, and then it is asked for again the next time. */
  function once(url, status, use) {
    let asked = false;
    return () => {
      if (asked) return;
      asked = true;
      ask(url).then((found) => {
        status.textContent = "";
        use(found);
      }).catch((error) => {
        asked = false;
        status.textContent = error.message;
      });
    };
  }

  /** Who the pull request is assigned to, and changing that. */
  function assignees(pull, page) {
    let names = (pull.assignees?.nodes || []).map((a) => a.login);
    const faces = new Map((pull.assignees?.nodes || []).map((a) => [a.login, a]));
    const can = may(pull, "TRIAGE");
    if (!names.length && !can) return null;
    let all = [];
    const chips = el("div", { class: "labels" });
    const status = el("span", { class: "small", role: "status" });
    const options = el("datalist", { id: "assignees-offered" });
    const login = el("input", { type: "text", placeholder: "GitHub user", "aria-label": "User to assign", autocapitalize: "none", list: options.id });
    const save = (buttons, name, on) => act(buttons, status, async () => {
      names = await send(`${page.api}/act`, { action: "assignee", login: name, on });
      login.value = "";
      draw();
      return on && !names.includes(name) ? `${name} can not be assigned.` : "";
    });
    const add = el("button", { type: "button", on: { click: () => {
      const name = login.value.trim().replace(/^@/, "");
      return name ? save([add], name, true) : null;
    } } }, "Assign");
    enters(login, add);
    const self = el("button", { type: "button", class: "plain", on: { click: () => save([self], page.user, true) } }, "Assign yourself");
    function draw() {
      const mine = names.some((name) => name.toLowerCase() === page.user?.toLowerCase());
      chips.replaceChildren(...names.map((name) => el("span", { class: can ? "label" : "label only" }, avatar(faces.get(name)), name,
        can && el("button", { type: "button", "aria-label": `Unassign ${name}`, on: { click: function () { save([this], name, false); } } }, "x"))),
      ...present([can && page.user && !mine && self]));
      options.replaceChildren(...all.filter((name) => !names.includes(name)).map((name) => el("option", { value: name })));
      page.detailed?.();
    }
    draw();
    return {
      row: detail("Assignees", can && el("div", { class: "buttons" }, login, options, add), status, chips),
      set: () => names.length > 0 && (names.length > 1 ? plural(names.length, "assignee") : `assigned to ${names[0]}`),
      offer: can && (() => people(page.api).then((found) => {
        all = found;
        draw();
      })),
    };
  }

  /** Each reviewer's review that counts: one approving or refusing stands though they said more since. */
  function reviewsOf(pull) {
    const stands = new Map((pull.latestOpinionatedReviews?.nodes || []).filter((r) => r.author).map((r) => [r.author.login, r]));
    const latest = (pull.latestReviews?.nodes || []).map((review) => {
      const counts = stands.get(review.author?.login);
      stands.delete(review.author?.login);
      return counts || review;
    });
    return [...latest, ...stands.values()];
  }

  /**
   * How many review threads there are that `began` says to be meant, and how many of them are open, as
   * a button to the first of those; not shown where there are none (DWEB-138).
   */
  function tally(page, began) {
    const all = () => (page.pull.reviewThreads?.nodes || []).filter((t) => t.comments.totalCount > 0 && began(t));
    const element = el("button", { type: "button", class: "plain", on: { click: () => {
      const threads = all();
      const open = threads.filter((t) => !t.isResolved);
      page.toThread(open.find((t) => !t.isOutdated) || open[0] || threads[0]);
    } } });
    const says = () => {
      const threads = all();
      const open = threads.filter((t) => !t.isResolved).length;
      element.hidden = !threads.length;
      element.textContent = !threads.length ? "" : plural(threads.length, "comment") + (open ? `, ${open} open` : "");
    };
    says();
    page.tallies.push({ element, says });
    return element;
  }

  function reviewers(pull, page) {
    /** How `review` stands, which leads to what its author wrote with it, or else with their last. */
    const standing = (review) => {
      const wrote = (pull.reviews?.nodes || []).filter((r) => r.bodyHTML && r.url && r.author && r.author.login === review.author?.login);
      const { url } = wrote.find((r) => r.url.endsWith(`-${review.databaseId}`)) || wrote.at(-1) || {};
      return url ? el("button", { type: "button", class: "plain", on: { click: leads(page, () => {
        const said = document.getElementById(url.split("#")[1]);
        if (said) unfolds(said);
        return said;
      }) } }, state(review.state)) : state(review.state);
    };
    const open = () => pull.state === "OPEN" && may(pull, "TRIAGE");
    const status = el("span", { class: "small", role: "status" });
    /** Asks `name` to review, or with `remove` takes the request back. */
    const request = (buttons, name, remove = false) => act(buttons, status, async () => {
      await send(`${page.api}/act`, { action: "reviewers", reviewers: [name], ...(remove ? { remove: true } : {}) });
      if (!remove) login.value = "";
      await page.changed();
    });
    const reviewer = (user, name, stands, ...acts) => el("div", { class: "check with" }, el("span", {}, avatar(user), `${name} `, stands), el("div", { class: "beside" }, ...acts));
    const requested = (login, user, face) => reviewer(face, login, el("span", { class: "wait" }, "requested"),
      open() && user && el("button", { type: "button", class: "plain", "aria-label": `Take back the request to ${login}`,
        on: { click: function () { request([this], login, true); } } }, "Take back"));
    /** Whether it is being asked why a review is dismissed: what is written for it is not taken away. */
    let dismissing = false;
    /** Asks why `review` is dismissed, which GitHub shows on the pull request. */
    const dismissal = (review) => {
      const why = el("input", { type: "text", placeholder: "Why is it dismissed?", "aria-label": "Why the review is dismissed",
        on: { input: () => { yes.disabled = !why.value.trim(); } } });
      const yes = el("button", { type: "button", class: "primary", disabled: true, on: { click: () => act([yes], status, async () => {
        await send(`${page.api}/act`, { action: "dismiss", review: review.databaseId, message: why.value.trim() });
        dismissing = false;
        await page.changed();
      }) } }, "Dismiss review");
      enters(why, yes);
      return el("div", { class: "buttons" }, why, yes, el("button", { type: "button", class: "plain", on: { click: () => {
        dismissing = false;
        draw();
      } } }, "Cancel"));
    };
    const list = el("div", {});
    const names = el("datalist", { id: "reviewers-offered" });
    const login = el("input", { type: "text", placeholder: "User or org/team", "aria-label": "Reviewer to request", autocapitalize: "none", list: names.id });
    const ask = el("button", { type: "button", on: { click: () => {
      const name = login.value.trim().replace(/^@/, "");
      if (!name) return null;
      return request([ask], name);
    } } }, "Request");
    enters(login, ask);
    const adding = el("div", { class: "buttons" }, login, names, ask);
    const row = detail("Reviewers", adding, status, list);
    let many = 0;
    // Only who reviews is drawn anew when it changes: the box to ask one in may be being written in.
    const draw = () => {
      if (dismissing) return;
      const asked = (pull.reviewRequests?.nodes || []).map((r) => r.requestedReviewer).filter(Boolean);
      const rows = reviewsOf(pull).map((review) => {
        // An app is asked as `NAME[bot]`; of those, GitHub takes only Copilot.
        const app = review.author?.__typename === "Bot";
        const again = open() && review.author && (!app || review.author.login === "copilot-pull-request-reviewer")
          && !asked.some((a) => a.login === review.author.login);
        const stands = open() && may(pull, "WRITE") && review.databaseId && ["APPROVED", "CHANGES_REQUESTED"].includes(review.state);
        const asks = el("div", {});
        return reviewer(review.author, who(review.author),
          [standing(review), review.author && tally(page, (t) => t.comments.nodes[0]?.author?.login === review.author.login)],
          stands && el("button", { type: "button", class: "plain", "aria-label": `Dismiss the review of ${who(review.author)}`,
            on: { click: () => {
              dismissing = true;
              const why = dismissal(review);
              asks.replaceChildren(why);
              why.querySelector("input").focus();
            } } }, "Dismiss"),
          again && el("button", { type: "button", class: "plain", "aria-label": `Ask ${who(review.author)} to review again`,
            on: { click: function () { request([this], `${review.author.login}${app ? "[bot]" : ""}`); } } }, "Re-request"), asks);
      });
      // A team is asked, and the request taken back, as `OWNER/TEAM`.
      for (const a of asked) {
        rows.push(requested((a.login && who(a)) || a.combinedSlug || a.name || (a.__typename === "Team" ? "a team" : "someone"), Boolean(a.login || a.combinedSlug) && !["Bot", "Mannequin"].includes(a.__typename), a));
      }
      many = rows.length;
      list.replaceChildren(...rows);
      adding.hidden = !open();
      row.hidden = !rows.length && !open();
    };
    draw();
    page.parts.push(draw);
    page.reviewed = draw;
    return {
      row,
      set: () => state(decisionOf(pull)) || (many > 0 && plural(many, "reviewer")),
      // Offered as the name is typed.
      offer: () => open() && people(page.api).then((found) => names.replaceChildren(
        ...found.filter((name) => name !== who(pull.author)).map((name) => el("option", { value: name })))),
    };
  }

  /** The pull request's labels, and changing them. */
  function labels(pull, page) {
    let names = (pull.labels?.nodes || []).map((l) => l.name);
    const chips = el("div", { class: "labels" });
    const status = el("span", { class: "small", role: "status" });
    const pick = el("select", { "aria-label": "Label to add" });
    const colors = new Map((pull.labels?.nodes || []).map((l) => [l.name, l.color]));
    let all = [];
    // One label at a time, so those not read here (past the first 30) stay.
    const save = (name, on) => act([pick], status, async () => {
      await send(`${page.api}/act`, { action: "label", name, on });
      names = on ? [...names, name] : names.filter((n) => n !== name);
      draw();
    });
    const can = may(pull, "TRIAGE");
    if (!names.length && !can) return null;
    function draw() {
      chips.replaceChildren(...names.map((name) => el("span", { class: can ? "label" : "label only" }, tagged({ name, color: colors.get(name) }),
        can && el("button", { type: "button", "aria-label": `Remove ${name}`, on: { click: () => save(name, false) } }, "x"))));
      // Rebuilt, as a phone's picker lists hidden options too.
      const left = all.filter((name) => !names.includes(name));
      pick.replaceChildren(el("option", { value: "" }, "Add a label"),
        ...left.map((name) => el("option", { value: name }, name)));
      page.detailed?.();
    }
    pick.addEventListener("change", () => {
      const name = pick.value;
      pick.value = "";
      if (name) save(name, true);
    });
    draw();
    return {
      row: detail("Labels", can && el("div", { class: "buttons" }, pick), status, chips),
      set: () => names.length > 0 && (names.length > 1 ? plural(names.length, "label") : tagged({ name: names[0], color: colors.get(names[0]) })),
      offer: can && once(`${page.api}/labels`, status, (listed) => {
        all = listed.map((l) => l.name);
        for (const l of listed) if (l.color) colors.set(l.name, l.color);
        draw();
      }),
    };
  }

  /** A name for a branch of `issue`, as GitHub gives it one: its number and the words of its title. */
  const branchFor = ({ number, title }) => [number, ...title.normalize("NFKD").replace(/[\u0300-\u036f'\u2019]/g, "").toLowerCase().match(/[a-z0-9]+/g) || []]
    .reduce((name, word) => (`${name}-${word}`.length > 60 ? name : `${name}-${word}`));

  /** The branches made for an issue, and making one (DWEB-157). */
  function development(issue, page) {
    const can = may(issue, "WRITE");
    // One that was deleted since has no ref.
    const refs = present((issue.linkedBranches?.nodes || []).map((branch) => branch?.ref));
    if (!refs.length && !can) return null;
    const status = el("span", { class: "small", role: "status" });
    const list = el("div", { class: "branches" });
    const name = el("input", { type: "text", "aria-label": "Name of the branch", autocapitalize: "off", autocorrect: "off", spellcheck: "false",
      on: { keydown: (event) => { if (event.key === "Enter") make.click(); } } });
    const make = el("button", { type: "button", class: "primary", on: { click: () => act([make, name], status, async () => {
      const called = name.value.trim();
      if (!called) throw new Error("Name the branch first.");
      const { ref, from } = await send(`${page.api}/act`, { action: "begin_branch", name: called });
      refs.push(ref);
      asks(false);
      draw();
      return `Made from ${from}.`;
    }) } }, "Create");
    const form = el("div", { class: "buttons naming", hidden: true }, name, make,
      el("button", { type: "button", class: "plain", on: { click: () => asks(false) } }, "Cancel"));
    const begin = can && el("button", { type: "button", on: { click: () => {
      status.textContent = "";
      name.value = branchFor(issue);
      asks(true);
      name.focus();
    } } }, "New branch");
    const asks = (on) => {
      form.hidden = !on;
      begin.hidden = on;
    };
    const draw = () => {
      list.replaceChildren(...refs.map((ref) => el("a", { href: `/code/${ref.repository.nameWithOwner}?${new URLSearchParams({ ref: ref.name })}` }, icon("branch"), parted(ref.name))));
      list.hidden = !refs.length;
      page.detailed?.();
    };
    draw();
    return {
      row: detail("Branches", el("div", { class: "buttons" }, begin), list, form, status),
      set: () => refs.length > 0 && (refs.length > 1 ? `${refs.length} branches` : `branch ${refs[0].name}`),
    };
  }

  /** How issues or pull requests beside the one shown are called and stand. */
  const besides = (nodes, kind) => nodes.map((of) => el("div", { class: "check" }, chip(of), " ",
    el("a", { href: `/${kind}/${of.repository.nameWithOwner}/${of.number}` }, numbered(of)), " ", titled(of.title)));
  const numbered = ({ repository: { nameWithOwner: repo }, number }) => (repo.toLowerCase() === repoShown().toLowerCase() ? `#${number}` : `${repo}#${number}`);

  /** The issues that merging the pull request closes. */
  function closes(pull) {
    const nodes = present(pull.linked?.nodes || []);
    if (!nodes.length) return null;
    return {
      row: detail("Linked issues", null, el("div", {}, besides(nodes, "issue"))),
      set: () => `closes ${nodes.length > 1 ? plural(nodes.length, "issue") : numbered(nodes[0])}`,
    };
  }

  /** Issues or pull requests beside the one shown, by `title`, with how each stands. */
  function linked(title, found, kind, total) {
    const nodes = present(found?.nodes || []);
    return nodes.length > 0 && card(`${title} (${total ?? nodes.length})`, false, besides(nodes, kind));
  }

  /** The milestone it is in. */
  function milestone(pull, page) {
    const can = may(pull, "TRIAGE");
    if (!pull.milestone && !can) return null;
    const status = el("span", { class: "small", role: "status" });
    let all = [];
    const pick = el("select", { "aria-label": "Milestone", on: { change: () => act([pick], status, async () => {
      const done = await send(`${page.api}/act`, { action: "milestone", number: pick.value ? Number(pick.value) : null });
      pull.milestone = done.milestone;
    }).then(draw) } });
    function draw() {
      const offered = [...(pull.milestone && !all.some((m) => m.number === pull.milestone.number) ? [pull.milestone] : []), ...all];
      pick.replaceChildren(el("option", { value: "" }, "No milestone"), ...offered.map((m) => el("option", { value: m.number }, m.title)));
      pick.value = pull.milestone?.number ?? "";
      page.detailed?.();
    }
    draw();
    return {
      row: detail("Milestone", can ? el("div", { class: "buttons" }, pick) : el("span", {}, pull.milestone.title), status),
      set: () => pull.milestone && `milestone ${pull.milestone.title}`,
      offer: can && once(`${page.api}/milestones`, status, (found) => {
        all = found;
        draw();
      }),
    };
  }

  /** Whether its reader is told of what happens on it. */
  function notified(pull, page) {
    if (!pull.viewerCanSubscribe) return null;
    const status = el("span", { class: "small", role: "status" });
    const turn = el("button", { type: "button", on: { click: () => act([turn], status, async () => {
      Object.assign(pull, await send(`${page.api}/act`, { action: "subscribe", id: pull.id, on: pull.viewerSubscription !== "SUBSCRIBED" }));
      draw();
    }) } });
    const draw = () => { turn.textContent = pull.viewerSubscription === "SUBSCRIBED" ? "Unsubscribe" : "Subscribe"; };
    draw();
    return { row: detail("Notifications", el("div", { class: "buttons" }, turn), status) };
  }

  /** Whether only those with write access may comment. */
  function locking(pull, page) {
    const can = may(pull, "WRITE");
    if (!can && !pull.locked) return null;
    const status = el("span", { class: "small", role: "status" });
    const turn = () => act([lock], status, async () => {
      Object.assign(pull, await send(`${page.api}/act`, { action: "lock", on: !pull.locked }));
      draw();
    });
    const lock = el("button", { type: "button", on: { click: () => {
      if (pull.locked) turn();
      else sure(row, "Lock the conversation? Only those with write access can comment.", "Lock", turn);
    } } });
    const row = el("div", { class: "buttons" }, lock);
    const draw = () => {
      lock.textContent = pull.locked ? "Unlock" : "Lock";
      page.detailed?.();
    };
    draw();
    return { row: detail("Conversation", can ? row : el("span", { class: "muted" }, "locked"), status), set: () => pull.locked && "locked" };
  }

  /** What a pull request's branch rules wait for, of its review and checks. */
  const wanted = (decision, checks) => [
    { REVIEW_REQUIRED: "a review is required", CHANGES_REQUESTED: "changes were requested" }[decision],
    { FAILURE: "checks failed", ERROR: "checks failed", CANCELLED: "checks were cancelled", PENDING: "checks are running", EXPECTED: "checks are awaited" }[checks],
  ].filter(Boolean);

  /**
   * Reads the stack `page`'s pull request is in, or the others its branch chains it to, into
   * `page.stack` (DWEB-69): undefined until it is here, null when it is alone or can not be read.
   */
  async function readStack(page, asked = ask(`${page.api}/stack`)) {
    const { pull } = page;
    page.stack = await asked.catch(() => page.stack || null);
    const at = page.stack?.layers.find((layer) => layer.number === pull.number);
    if (at) pull.stackEntry = at.stack ? { position: at.position, stack: { number: at.stack, size: at.size } } : null;
    for (const draw of page.stacked) draw();
  }

  /**
   * The stack of `page`'s pull request, its top first and the branch it is merged into last,
   * with what can be made of it (DWEB-69, DWEB-70). Those only chained by their branches show
   * the same.
   */
  function stackMap(page) {
    const { pull } = page;
    const holder = el("div", { id: "stack" });
    const status = el("span", { class: "small", role: "status" });
    const to = (layer) => `/pr/${repoShown()}/${layer.number}`;
    const layerRow = (layer) => {
      const open = layer.state === "OPEN";
      return el("a", { class: "layer", href: to(layer), "aria-current": layer.number === pull.number ? "page" : undefined },
        el("span", { class: `spot ${open ? (layer.isDraft ? "draft" : "open") : layer.state.toLowerCase()}` }),
        el("span", { class: "of" },
          el("b", {}, el("span", { class: "muted" }, `#${layer.number}`), " ", titled(layer.title)),
          el("span", { class: "facts small" },
            (!open || layer.isDraft) && chip(layer),
            layer.queued && el("span", { class: "wait" }, "in the merge queue"),
            open && state(layer.checks, "checks "), open && state(layer.reviewDecision),
            open && layer.mergeable === "CONFLICTING" && el("span", { class: "bad" }, "conflicts"),
            layer.behind > 0 && layer !== page.stack.layers.find((one) => one.state === "OPEN") && el("span", { class: "bad" }, "needs a rebase"))));
    };
    const change = (label, body, done) => {
      const button = el("button", { type: "button", on: { click: () => act([button], status, async () => {
        await send(`${page.api}/stack`, body);
        await readStack(page);
        return done;
      }) } }, label);
      return button;
    };
    const draw = () => {
      const { stack } = page;
      const at = pull.stackEntry;
      const alone = stack && !at && stack.layers.length < 2 && !stack.branches.length;
      if (alone || (!stack && !(at && stack === undefined))) {
        holder.replaceChildren(...(at ? [el("p", { class: "pad small" }, `${at.position} of ${at.stack.size} in a stack, which could not be read. `, outside(pull.url, "Open on GitHub"))] : []));
        return;
      }
      const was = holder.querySelector("details")?.open ?? true;
      const title = at ? `Stack, ${at.position} of ${at.stack.size}` : `${plural(stack.layers.length, "chained pull request")}`;
      if (!stack) {
        // As high as what comes, so what is under it does not move.
        const bones = el("div", { class: "layers skeleton" }, Array.from({ length: at.stack.size + 1 }, () => el("div", { class: "layer" }, el("span", { class: "bone" }))));
        holder.replaceChildren(card(title, was, bones));
        return;
      }
      const { offered, number, base, layers, branches } = stack;
      const writes = may(pull, "WRITE");
      const several = offered?.pulls.length > 1;
      const undo = el("button", { type: "button", on: { click: () => sure(undo.parentElement,
        "Take this stack apart? Its pull requests stay as they are, no longer merged together.", "Unstack",
        () => act([undo], status, async () => {
          await send(`${page.api}/stack`, { action: "unstack", stack: number });
          await readStack(page);
          return "Unstacked.";
        })) } }, "Unstack");
      holder.replaceChildren(card(title, was,
        branches.length > 0 && el("p", { class: "small muted" }, `On top of #${layers.at(-1).number}, apart from each other:`),
        el("div", { class: "layers" }, branches.map(layerRow), [...layers].reverse().map(layerRow),
          el("a", { class: "layer", href: `/code/${repoShown()}?${new URLSearchParams({ ref: base })}` },
            el("span", { class: "spot base" }), el("span", { class: "of" }, el("b", {}, base)))),
        !at && el("p", { class: "small muted" }, number ? "This one is not in the stack." : "Each is into the branch of the one below it. They are not linked as a stack, so each is merged by itself."),
        el("div", { class: "buttons" },
          writes && offered?.action === "link" && change("Link as a stack", offered, "Linked."),
          writes && offered?.action === "add" && change(`Add ${several ? `${offered.pulls.length} pull requests` : `#${offered.pulls[0]}`} to the stack`, offered, "Added."),
          writes && at && layers.some((layer) => layer.stack && layer.state !== "MERGED") && undo, status)));
      const list = holder.querySelector(".layers");
      const mine = list.querySelector("[aria-current]");
      // A tall one scrolls by itself, to this one.
      if (mine) list.scrollTop = mine.offsetTop - list.offsetTop - (list.clientHeight - mine.offsetHeight) / 2;
    };
    draw();
    page.stacked.push(draw);
    return holder;
  }

  /** The pull requests above and below in the stack, for the end of the files. */
  function stackSteps(page) {
    const holder = el("div", {});
    page.stacked.push(() => {
      const layers = page.stack?.layers || [];
      const at = layers.findIndex((layer) => layer.number === page.pull.number);
      const step = (layer, label) => layer && el("a", { class: "button", href: `/pr/${repoShown()}/${layer.number}` },
        el("span", { class: "small muted" }, label), el("span", { class: "name" }, `#${layer.number} `, titled(layer.title)));
      const steps = [step(layers[at - 1], "Below in the stack"), step(layers[at + 1], "Above in the stack")];
      holder.replaceChildren(...(steps.some(Boolean) ? [el("nav", { class: "steps", "aria-label": "Stack" }, steps)] : []));
    });
    return holder;
  }

  /**
   * What merging `page`'s pull request takes with it (DWEB-71): the open ones `below` it in its
   * stack, those of them that are `held` and why, and those that `lag` behind the one below.
   * Null when it is in no stack; without `below` when the stack could not be read.
   */
  function stackedMerge({ pull, stack }) {
    if (!pull.stackEntry) return null;
    if (!stack) return { reading: stack === undefined };
    const at = stack.layers.findIndex((layer) => layer.number === pull.number);
    const below = stack.layers.slice(0, at).filter((layer) => layer.state === "OPEN");
    const why = (layer) => {
      if (layer.isDraft) return "it is a draft";
      if (layer.mergeable === "CONFLICTING") return "it has conflicts";
      if (layer.mergeStateStatus !== "BLOCKED") return null;
      return wanted(layer.reviewDecision, layer.checks).join(", ") || "its branch's rules are not met";
    };
    const held = below.map((layer) => ({ layer, why: why(layer), rules: layer.mergeStateStatus === "BLOCKED" })).filter((of) => of.why);
    const open = [...below, stack.layers[at]];
    return { base: stack.base, below, held, count: below.length + 1, above: stack.layers.slice(at + 1).some((layer) => layer.stack && layer.state === "OPEN"),
      lag: open.slice(1).filter((layer) => layer.behind > 0), moved: open[0]?.behind || 0, all: open };
  }

  /** Asks how the merge `begun` stands until it is done, and gives how it ended. */
  async function followed(page, begun, going) {
    let now = begun;
    // GitHub merges a stack in the background, for minutes at most.
    for (let asks = 0; now.status === "pending" && begun.uuid && asks < 150 && going(); asks++) {
      await new Promise((after) => { window.setTimeout(after, asks < 10 ? 1000 : 3000); });
      now = await ask(`${page.api}/merged/${begun.uuid}`).catch((error) => {
        // One that is not answered is asked again.
        if (error.signedOut || error.kind === "not_found") throw error;
        return now;
      });
    }
    if (now.status !== "failed") return now.status;
    const failed = new Error(now.message || "GitHub could not merge it.");
    failed.github = page.pull.url;
    throw failed;
  }

  const MERGE = { MERGE: "Merge commit", SQUASH: "Squash", REBASE: "Rebase" };
  /** What each does with the commits, and to which side of the base. */
  const DOES = { MERGE: ["Merge", "into"], SQUASH: ["Squash", "into"], REBASE: ["Rebase", "onto"] };
  const worded = (...words) => words.filter(Boolean).join(" ");
  /** `names` as a sentence has them. */
  const anded = (names) => (names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`);

  /** Merging, auto-merge, draft or ready, and deleting the branch once merged or closed. */
  function mergeBox(page) {
    const { pull } = page;
    const status = el("p", { class: "small", role: "status" });
    const body = el("div", { class: "pad" });
    const onward = el("div", { class: "onward" });
    /** Runs `f` for `button`, with the others here waiting for it as well. */
    const acting = (button, f) => act([button, ...[...body.querySelectorAll("button, select")].filter((of) => of !== button && !of.disabled)], status, f).then(late);
    const repo = pull.repository || {};
    const writer = ["WRITE", "MAINTAIN", "ADMIN"].includes(repo.viewerPermission);
    /** The branch it is merged into: in a stack, what that is. */
    const into = () => stackedMerge(page)?.base || pull.baseRefName;
    /** What deleting the branch does to the open ones into it, as far as the stack that was read has them. */
    const moving = () => {
      const on = [...(page.stack?.layers || []), ...(page.stack?.branches || [])].filter((of) => of.state === "OPEN" && of.base === pull.headRefName);
      return on.length ? `, and open ${anded(on.map(({ number }) => `#${number}`))} into ${into()}` : "";
    };
    /** What is said once the branch is deleted, and what was `moved` out of its way. */
    const deleted = ({ moved = [], into: to }) => `The branch ${pull.headRefName} is deleted${moved.length ? `, and ${anded(moved)} ${moved.length > 1 ? "are" : "is"} now opened into ${to}` : ""}.`;
    const deleting = () => send(`${page.api}/act`, { action: "delete_branch" });
    /** Has those chained to it read again, which are not with what is read of it. */
    const chained = () => { if (page.stack && !pull.stackEntry) readStack(page); };
    const branch = () => pull.headRef?.id && !pull.isCrossRepository && writer && el("button", { type: "button", on: { click: function () {
      const moves = pull.state === "MERGED" ? moving() : "";
      sure(this.parentElement, `Delete the branch ${pull.headRefName}${moves}?`, "Delete", () => acting(this, async () => {
        const done = await deleting().finally(chained);
        pull.headRef = null;
        draw();
        return deleted(done);
      }));
    } } }, "Delete branch");
    /** Makes the branch again where it was, once it is gone. */
    const restore = () => !pull.headRef && !pull.isCrossRepository && writer && el("button", { type: "button", on: { click: function () {
      acting(this, async () => {
        pull.headRef = await send(`${page.api}/act`, { action: "restore_branch", branch: pull.headRefName });
        draw();
        return "Branch restored.";
      });
    } } }, "Restore branch");
    /** Opens a pull request taking this one back. */
    let reverted = null;
    const revert = () => pull.state === "MERGED" && writer && (reverted || el("button", { type: "button", on: { click: function () {
      sure(this.parentElement, "Open a pull request that reverts this one?", "Revert", () => acting(this, async () => {
        const { number } = await send(`${page.api}/act`, { action: "revert", id: pull.id });
        reverted = el("a", { class: "button", href: `/pr/${repoShown()}/${number}` }, `Go to the revert, #${number}`);
        draw();
      }));
    } } }, "Revert"));
    /** Closes the pull request, or opens it again. */
    const toggle = (open) => pull.viewerCanUpdate && el("button", { type: "button", on: { click: function () {
      const run = () => acting(this, async () => {
        await send(`${page.api}/act`, { action: "state", open });
        pull.state = open ? "OPEN" : "CLOSED";
        await page.changed();
      });
      if (open) run();
      else sure(this.parentElement, "Close this pull request?", "Close", run);
    } } }, open ? "Reopen" : "Close");
    /** How to merge, as last picked here or, at first, by the user in the repository. */
    let picked = repo.viewerDefaultMergeMethod;
    /** The commit's title and message as written, kept when it could not be merged. */
    let written = {};
    /** Whether a merge is being confirmed: what is written for it is not taken away. */
    let asking = false;
    /** Whether it is being merged, which takes a while for a stack: only that is shown then (DWEB-99). */
    let merging = false;
    /** The less common things to do, open or not. */
    let rest = null;
    /** `buttons` out of the way until they are asked for. */
    const folded = (...buttons) => {
      const all = present(buttons);
      const open = rest?.open;
      // Opened at the end of the screen, what is in it would be behind the bar. Drawn open again it stays where it is.
      let by = false;
      const fold = all.length ? el("details", { class: "rest", open, on: { toggle: () => {
        if (by && fold.open) fold.scrollIntoView?.({ block: "nearest" });
        by = false;
      } } }, el("summary", { on: { click: () => { by = true; } } }, "Other actions"), el("div", { class: "buttons" }, all)) : null;
      rest = fold;
      return rest;
    };
    // A stack's merge under way is kept, to be followed again when the page is read meanwhile.
    const kept = `merging:${page.api}`;
    const keep = (left) => {
      try {
        if (left) window.sessionStorage.setItem(kept, JSON.stringify(left));
        else window.sessionStorage.removeItem(kept);
      } catch { /* not followed again */ }
    };
    /** Follows the merge `begun` to its end, and gives how it ended. */
    const follow = async (begun, what) => {
      keep(begun.uuid && { ...what, begun });
      const how = await followed(page, begun, () => body.isConnected).catch((error) => {
        if (!error.signedOut) keep(null);
        throw error;
      });
      if (how !== "pending") keep(null);
      if (how === "enqueued") pull.isInMergeQueue = true;
      return how;
    };
    /** Says that it was merged when it was, though what asked for it was not answered; else what went wrong stands. */
    const unanswered = async (error) => {
      if (error.github || (error.status < 500 && error.kind !== "not_found")) throw error;
      const now = await ask(page.api).catch(() => null);
      if (now?.state !== "MERGED") throw error;
      return { how: "merged" };
    };
    /**
     * Shows only that it is being merged, as `doing` says, until `merge` gives `how` that ended. If the
     * branch is to go too (`tidy`), `merge` gives what came of that as well (`branch`), or it is deleted
     * then. A stack's merge is of `count` pull requests.
     */
    const through = ({ doing, count, tidy }, merge) => act([], status, async () => {
      let gone;
      merging = true;
      page.still(true);
      status.replaceChildren(...parted(doing));
      body.replaceChildren(el("div", { class: "doing" }, el("div", {}, status,
        count > 0 && el("p", { class: "small muted" }, "This can take a few minutes. GitHub goes on with it if you leave."))));
      try {
        const { how, branch } = await merge().catch(unanswered);
        gone = branch;
        if (how !== "merged") {
          merging = false;
          await page.changed();
          return how === "enqueued" ? "Added to the merge queue." : "GitHub is still merging. Refresh to see how it went.";
        }
        pull.state = "MERGED";
        goOn(page, onward);
        if (tidy && !gone && pull.headRef?.id) {
          status.textContent = "Merged. Deleting the branch...";
          gone = await deleting().catch((error) => ({ error: error.message }));
        }
      } catch (error) {
        merging = false;
        // GitHub refuses one it has other commits of than the page.
        if (error.status && !error.signedOut) await page.changed();
        draw();
        throw page.moved ? new Error("New commits were pushed, so it was not merged.") : error;
      } finally {
        merging = false;
        page.still(false);
      }
      if (gone?.deleted) pull.headRef = null;
      await page.changed();
      chained();
      // The repository may have deleted it by itself first.
      return worded(count > 1 && `Merged ${count} pull requests.`, gone?.deleted ? deleted(gone) : gone && pull.headRef && `The branch ${pull.headRefName} was not deleted. ${gone.error}`);
    });
    const stands = (tone, ...text) => el("p", { class: `stands ${tone}` }, tone === "good" || tone === "merged" ? icon("done") : null, el("span", {}, text));
    /** Whether it was to be drawn anew while a question in it was open, which stays: it is once that ends. */
    let owed = false;
    const late = () => { if (owed && !body.querySelector(".busy")) draw(); };
    body.addEventListener("click", late);
    function draw() {
      if (asking || merging) return;
      owed = Boolean(body.querySelector(".sure:not(.merging)"));
      if (owed) return;
      if (pull.state !== "OPEN") {
        const merged = pull.state === "MERGED";
        body.replaceChildren(...present([stands(merged ? "merged" : "bad", merged ? parted(`Merged into ${into()}.`) : "Closed without being merged."),
          status, el("div", { class: "buttons" }, !merged && toggle(true), revert(), branch(), restore())]));
        return;
      }
      const methods = Object.keys(MERGE).filter((m) => repo[`${m === "MERGE" ? "mergeCommit" : m.toLowerCase() + "Merge"}Allowed`]);
      const how = el("select", { "aria-label": "How to merge" }, methods.map((m) => el("option", { value: m }, MERGE[m])));
      if (methods.includes(picked)) how.value = picked;
      how.addEventListener("change", () => {
        picked = how.value;
        label();
      });
      const stacked = stackedMerge(page);
      const several = stacked?.count > 1;
      const base = into();
      const total = several && stacked.all.reduce((sum, layer) => sum + (layer.commits ?? NaN), 0);
      const commits = !several ? commitsOf(pull) : total >= 0 ? plural(total, "commit") : "";
      /** Merges it, or adds it to the queue, with nothing else to press until that has ended. */
      const run = (method, said, tidy) => {
        const doing = queues ? "Adding to the merge queue..." : worded("Merging", several ? `${stacked.count} pull requests` : commits, "into", `${base}...`);
        const what = { doing, count: stacked?.count, tidy };
        const [commit, onto] = [page.tip || pull.headRefOid, pull.baseRefName];
        through(what, async () => {
          if (stacked) return { how: await follow(await send(`${page.api}/stack`, { action: "merge", method, commit, into: onto, ...said, ...(anyway ? { bypass: true } : {}) }), what) };
          // The branch goes with it there, so also when this page is left meanwhile.
          return { how: "merged", ...await send(`${page.api}/act`, { action: "merge", method, commit, into: onto, ...said, ...(tidy && { tidy }) }) };
        });
        body.scrollIntoView?.({ block: "nearest" });
      };
      // Merging asks first, with the commit's title and message to change (a rebase keeps
      // each commit's own) and whether the branch goes too.
      const merge = el("button", { type: "button", on: { click: () => {
        const method = how.value;
        picked = method;
        asking = true;
        // With several, each has GitHub's own.
        const own = method !== "REBASE" && !several && !queues;
        const title = el("input", { type: "text", "aria-label": "Commit title", placeholder: "Title (GitHub's own when empty)",
          value: written.method === method ? written.title : method === "SQUASH" ? `${pull.title} (#${pull.number})` : "" });
        const message = el("textarea", { "aria-label": "Commit message", placeholder: "Message (GitHub's own when empty)", rows: 2 });
        message.value = written.message || "";
        // The branch of one with another on it stays until GitHub has moved that one.
        // Some repositories delete it by themselves. Whether it was ticked is kept for the next one.
        const tidy = !queues && pull.headRef?.id && !pull.isCrossRepository && !stacked?.above && !repo.deleteBranchOnMerge
          && el("input", { type: "checkbox", on: { change: () => {
            try { window.localStorage.setItem("detente:tidy", tidy.checked ? "on" : "off"); } catch { /* not kept */ }
          } } });
        try { if (tidy) tidy.checked = window.localStorage.getItem("detente:tidy") === "on"; } catch { /* not ticked */ }
        const go = el("button", { type: "button", class: "primary", on: { click: () => {
          asking = false;
          const said = own ? { title: title.value, message: message.value } : {};
          written = { method, ...said };
          run(method, said, Boolean(tidy?.checked));
        } } }, queues ? "Add" : "Merge");
        const names = several && [...stacked.below, pull].map((of) => `#${of.number}`).join(", ");
        const what = worded(commits, commits && names && "of", names);
        const [does, side] = DOES[method];
        const question = queues ? `Add ${what || "it"} to the merge queue of ${base}?`
          : several ? `Merge ${what} into ${base} (${MERGE[method].toLowerCase()})?`
            : commits ? `${does} ${commits} ${side} ${base}?` : `${MERGE[method]} into ${base}?`;
        offers.replaceChildren(el("div", { class: "sure merging", role: "group" },
          el("span", {}, parted(question)),
          own && title, own && message,
          tidy && el("label", { class: "small" }, tidy, ` Delete ${several ? pull.headRefName : "the branch"} after merging${moving()}`),
          el("div", { class: "buttons" }, go, el("button", { type: "button", on: { click: () => {
            asking = false;
            draw();
          } } }, "Cancel"))));
        offers.firstChild.scrollIntoView?.({ block: "nearest" });
      } } }, "Merge");
      const held = ["BLOCKED", "BEHIND"].includes(pull.mergeStateStatus) || Boolean(stacked?.held?.length);
      // An admin may merge past what the branch's rules ask for; no one past conflicts or a draft.
      const admin = repo.viewerPermission === "ADMIN";
      const anyway = held && admin;
      merge.disabled = pull.isDraft || pull.mergeStateStatus === "DIRTY" || (held && !admin)
        || Boolean(stacked && (stacked.reading || stacked.lag?.length || stacked.held?.some((of) => !of.rules)));
      const queues = Boolean(stacked && pull.isMergeQueueEnabled);
      function label() {
        const past = anyway && "anyway";
        const { value } = how;
        merge.textContent = several ? worded(queues ? "Queue" : "Merge", `${stacked.count} pull requests`, !queues && past)
          : queues ? worded("Queue", commits, "to merge")
            : commits ? worded(DOES[value]?.[0], commits, past || (value !== "MERGE" && "and merge")) : worded("Merge", past);
        if (toggleAuto && !auto) toggleAuto.textContent = queue ? "Enable auto-merge" : `Enable auto-merge (${MERGE[value].toLowerCase()})`;
      }
      // A branch with a merge queue is merged into by the queue alone.
      const queued = pull.isInMergeQueue;
      const queue = pull.isMergeQueueEnabled && (queued || !stacked) && el("button", { type: "button", on: { click: () => acting(queue, async () => {
        const done = await send(`${page.api}/act`, { action: "queue", id: pull.id, on: !queued, commit: page.tip || pull.headRefOid });
        Object.assign(pull, done, { isInMergeQueue: !queued });
        await page.changed();
      }) } }, queued ? "Remove from the merge queue" : worded("Add", commits, "to the merge queue"));
      const auto = pull.autoMergeRequest;
      // GitHub takes it only for one that can not be merged yet. With a queue it is how one is queued once ready.
      const toggleAuto = repo.autoMergeAllowed && (auto || (pull.viewerCanEnableAutoMerge ?? !queue)) && el("button", { type: "button", on: { click: () => acting(toggleAuto, async () => {
        const done = await send(`${page.api}/act`, { action: "auto_merge", id: pull.id, method: auto ? null : how.value });
        pull.autoMergeRequest = done.autoMergeRequest;
        await page.changed();
      }) } }, auto ? "Disable auto-merge" : "");
      label();
      const draft = pull.viewerCanUpdate && el("button", { type: "button", on: { click: () => acting(draft, async () => {
        const done = await send(`${page.api}/act`, { action: "draft", id: pull.id, draft: !pull.isDraft });
        pull.isDraft = done.isDraft;
        await page.changed();
      }) } }, pull.isDraft ? "Ready for review" : "Convert to draft");
      // One in a stack is rebased with it: a merge of its base would not leave it in a line.
      // One held for another reason, or in a repository that always offers it, may be behind too.
      const must = pull.mergeStateStatus === "BEHIND";
      const behind = !stacked && !page.moved && (must || pull.mergeStateStatus === "BLOCKED" || repo.allowUpdateBranch) && (pull.viewerCanUpdateBranch ?? (must && writer));
      const updating = (rebase) => acting(rebase ? rebased : update, async () => {
        await send(`${page.api}/act`, { action: "update_branch", commit: page.tip || pull.headRefOid, ...(rebase && { rebase: pull.id }) });
        // The new commit shows as the banner's, once GitHub has made it.
        window.setTimeout(() => page.check(), 3000);
        return rebase ? "Rebasing the branch." : "Updating the branch.";
      });
      const update = behind && el("button", { type: "button", on: { click: () => updating(false) } }, "Update branch");
      // It takes the place of the commits others may have, so it is asked first.
      const rebased = behind && el("button", { type: "button", on: { click: () => sure(rebased.parentElement,
        `Rebase ${pull.headRefName} onto ${pull.baseRefName}? Its commits are replaced.`, "Rebase", () => updating(true)) } }, "Rebase");
      // What can be done now leads, two at most. A merge that is held is only shown when nothing else is.
      const can = writer && methods.length > 0 && !pull.isDraft;
      const conflicts = pull.mergeStateStatus === "DIRTY" && pull.viewerCanUpdate && outside(`${pull.url}/conflicts`, "Resolve the conflicts on GitHub");
      conflicts && conflicts.classList.add("button");
      const anew = page.moved && el("button", { type: "button", on: { click: () => page.reload() } }, "Reload");
      const ways = anew ? [anew] : pull.isDraft ? [draft, conflicts] : [conflicts, held && must && update, can && held && !must && !auto && !queued && toggleAuto,
        can && (queue || (!merge.disabled && merge)), can && auto && !queued && toggleAuto];
      // The branch it is into was merged already, and will not be again.
      const landed = page.stack?.landed;
      const elsewhere = landed && !anew && pull.viewerCanUpdate && el("button", { type: "button", on: { click: () => acting(elsewhere, async () => {
        await send(`${page.api}/act`, { action: "edit", base: landed.base });
        await page.reload();
      }) } }, "Change base to ", parted(landed.base));
      const lead = [elsewhere, ...ways].filter(Boolean).slice(0, 2);
      if (!lead.length && can) lead.push(merge);
      if (![queued && queue, auto && toggleAuto].includes(lead[0])) lead[0]?.classList.add("primary");
      // The way to merge is picked at the side of the first that takes one.
      const taking = methods.length > 1 && !queues && lead.find((of) => !of.disabled && (of === merge || (of === toggleAuto && !auto && !queue)));
      const leading = (of) => el("div", { class: "lead" }, of === taking
        && el("span", { class: `way${of === lead[0] ? " primary" : ""}` }, how, icon("below")), of);
      const others = [can && !queued && toggleAuto, update, rebased, draft, landed && conflicts, toggle(false)].filter((of) => of && !lead.includes(of));
      const went = outcome(rollup(pull));
      const missing = wanted(pull.reviewDecision, went);
      const blocked = missing.length ? `Merging is blocked: ${missing.join(", ")}.` : "Merging is blocked by the branch's rules.";
      const checks = { PENDING: ["wait", "Some checks are still running."], CANCELLED: ["wait", "Some checks were cancelled."], SUCCESS: ["good", "Can be merged."] }[went] || ["wait", "Some checks failed."];
      const ready = unruled(pull) ? ["wait", "Can be merged, though changes were requested."] : ["good", "Ready to merge."];
      // GitHub says of a draft what would hold were it none.
      const said = anew ? ["wait", "New commits were pushed. Reload before you merge."] : pull.isDraft ? ["muted", worded("Drafts can not be merged.", pull.mergeStateStatus === "DIRTY" && "The branch has conflicts.")]
        : { CLEAN: ready, HAS_HOOKS: ready, BLOCKED: ["wait", blocked], BEHIND: ["wait", "The branch is behind its base."],
          DIRTY: ["bad", "The branch has conflicts."], UNSTABLE: checks,
          UNKNOWN: ["muted", "GitHub is working out whether it can be merged."] }[pull.mergeStateStatus];
      const offers = el("div", {}, lead.map(leading), status, folded(...others));
      body.replaceChildren(...present([
        landed && stands("wait", el("a", { href: `/pr/${repoShown()}/${landed.number}` }, `#${landed.number}`), " merged ", parted(pull.baseRefName), " into ", parted(landed.base),
          ". Merged here, this goes into ", parted(pull.baseRefName), ", not into ", parted(landed.base), "."),
        queued ? stands("wait", `In the merge queue${pull.mergeQueueEntry ? `, number ${pull.mergeQueueEntry.position}` : ""}.`)
          : said && !(landed && said[0] === "good" && !update && !auto) && stands(said[0], said[1], update && (!must || pull.isDraft) && ` The branch is behind ${pull.baseRefName}.`,
            auto && ` Auto-merge is on (${(MERGE[auto.mergeMethod] || auto.mergeMethod).toLowerCase()}).`),
        stacked && !queued && stackSaid(stacked),
        offers]));
    }
    /** What its stack has to say of merging it: what goes with it, and what is in the way. */
    function stackSaid({ reading, below, held, lag, moved, all, base }) {
      if (reading) return el("p", { class: "small muted" }, "Reading its stack...");
      if (!below) return el("p", { class: "small wait" }, "Its stack could not be read. The open pull requests below it are merged with it.");
      const on = (layer) => el("a", { href: `/pr/${repoShown()}/${layer.number}` }, `#${layer.number}`);
      const many = (n) => plural(n, "commit");
      const under = (layer) => all[all.indexOf(layer) - 1];
      return [
        below.length > 0 && el("p", { class: "small" }, "Merges with it, from the bottom: ", below.flatMap((layer, i) => [i ? ", " : "", on(layer)]), "."),
        ...held.map(({ layer, why }) => el("p", { class: "small bad" }, on(layer), ` holds this up: ${why}.`)),
        lag.length > 0 && el("p", { class: "small bad" }, "The stack is not in a line: ",
          lag.flatMap((layer, i) => [i ? ", " : "", on(layer), ` lacks ${many(layer.behind)} of `, on(under(layer))]),
          ". It must be rebased before it is merged. ", outside(pull.url, "Rebase it on GitHub")),
        !lag.length && moved > 0 && el("p", { class: "small muted" }, `${base} has ${many(moved)} the stack does not. If GitHub asks for it, `, outside(pull.url, "rebase it there"), "."),
      ];
    }
    draw();
    page.parts.push(draw);
    page.stacked.push(draw);
    let left = null;
    try { left = JSON.parse(window.sessionStorage.getItem(kept)); } catch { /* nothing was kept */ }
    // Once the page shows, as it is followed while it does.
    if (left) through(left, async () => ({ how: await follow(await left.begun, left) }));
    return el("section", { id: "merge" }, el("h2", {}, "Merge"), body, el("div", { class: "pad" }, onward));
  }

  /** Stops watching the pull request shown before. */
  let unwatch = () => {};

  /** Whether how a pull request stands is another `now` than what `pull` was read as: its review, say. */
  const turned = (now, pull) => ["isDraft", "reviewDecision", "mergeStateStatus", "isInMergeQueue"]
    .some((name) => now[name] !== undefined && now[name] !== "UNKNOWN" && (now[name] ?? null) !== (pull[name] ?? null));

  /** What others said on the pull request that is asked for as `now` and not in `heard`, by id. */
  const unheard = (now, heard) => ["comments", "reviews"].flatMap((kind) => now[kind]?.nodes || [])
    .filter((said) => !said.viewerDidAuthor && !heard.has(said.id));

  /**
   * Says when the pull request gets new commits or comments or is merged or closed while it is shown, and
   * shows its checks, review, and whether it can be merged as they change: asked every minute, and every half while checks run.
   */
  function watch(page, banner) {
    unwatch();
    // One of new comments gives way to what changes the page more, and can be put off.
    let over = false;
    const heard = new Set();
    let fresh = [];
    const later = el("button", { type: "button", class: "plain", on: { click: () => {
      for (const { id } of fresh) heard.add(id);
      banner.hidden = true;
    } } }, "Later");
    const tell = (text) => {
      banner.firstChild.textContent = text;
      if (over) later.remove();
      else banner.append(later);
      banner.hidden = false;
    };
    /** Has the reader told that there are commits after those the page shows, and what depends on that drawn. */
    page.pushed = () => {
      if (page.moved && over) return;
      [page.moved, over] = [true, true];
      tell("New commits were pushed. ");
      for (const draw of page.parts) draw();
    };
    /** Has the reader told that it is opened into another branch than the page shows. */
    page.retargeted = (into) => {
      if (over) return;
      over = true;
      tell(`It is opened into ${into} now. `);
    };
    // The state told of, until the page shows it itself.
    let told = null;
    page.parts.push(() => {
      if (!told || page.pull.state !== told) return;
      [over, told, banner.hidden] = [false, null, true];
    });
    let asking = false;
    // Not asked while GitHub's limit is used up: each asking would count against it.
    let limitedUntil = 0;
    const check = async () => {
      if (document.visibilityState === "hidden" || asking || over || Date.now() < limitedUntil) return;
      asking = true;
      const { state } = page.pull;
      const tip = () => page.tip || page.pull.headRefOid;
      const was = tip();
      try {
        const now = await ask(`${page.issue ? page.api.replace("/pull/", "/issue/") : page.api}/head`);
        const moved = !page.issue && ![was, tip()].includes(now.headRefOid);
        // It may be the reader's own commit, which the page is not told of yet.
        if (moved) {
          if (!page.committing) page.pushed();
          return;
        }
        // The reader changes it here as well: before the page knows of it, or while this was asked.
        if (!acts && ![state, page.pull.state].includes(now.state)) {
          [over, told] = [true, now.state];
          tell(`It was ${now.state === "OPEN" ? "reopened" : now.state.toLowerCase()}. `);
          return;
        }
        if (!acts && now.baseRefName && now.baseRefName !== page.pull.baseRefName) {
          page.retargeted(now.baseRefName);
          return;
        }
        // Known once the conversation is here. What the reader said from elsewhere is no news.
        for (const kind of ["comments", "reviews"]) for (const said of page.pull[kind]?.nodes || []) heard.add(said.id);
        fresh = page.pull.comments ? unheard(now, heard) : [];
        if (fresh.length) {
          const [{ state, author }] = fresh;
          const did = { APPROVED: "approved this", CHANGES_REQUESTED: "requested changes" }[state] || "commented";
          tell(fresh.length > 1 ? `${fresh.length} new comments. ` : `${who(author)} ${did}. `);
        }
        if (rollup(now)?.tally !== rollup(page.pull)?.tally || turned(now, page.pull)) await page.changed();
      } catch (error) {
        // Tried again later: after the wait, when it is the limit.
        if (error.kind === "rate_limited") limitedUntil = Date.now() + (error.retryAfter || 300) * 1000;
      } finally {
        asking = false;
      }
    };
    let ticks = 0;
    const every = window.setInterval(() => {
      ticks += 1;
      if (ticks % 2 === 0 || rollup(page.pull)?.running) check();
    }, 30000);
    document.addEventListener("visibilitychange", check);
    unwatch = () => {
      window.clearInterval(every);
      document.removeEventListener("visibilitychange", check);
    };
    return check;
  }

  /** A link to `of`, an issue or a pull request, by its number: with its repository when that is another. */
  function numberOf(of) {
    const repo = of.repository.nameWithOwner;
    return el("a", { href: `/${of.__typename === "PullRequest" ? "pr" : "issue"}/${repo}/${of.number}` }, repo.toLowerCase() === repoShown().toLowerCase() ? `#${of.number}` : `${repo}#${of.number}`);
  }

  /** Events that are said in one line when one person did them at once, by the words they share. */
  const TOGETHER = { LabeledEvent: "label", UnlabeledEvent: "label", ReviewRequestedEvent: "ask", AssignedEvent: "assign", UnassignedEvent: "unassign", HeadRefForcePushedEvent: "push" };

  /**
   * What happened to a pull request besides what was said (a commit, a force push, a label):
   * `[when, ...what]`, or null for what is not shown. `same` are the events it is said with.
   */
  function happened(item, pull, same = [item]) {
    const actor = who(item.actor);
    const commit = (c) => (c ? el("a", { href: `/commit/${c.repository?.nameWithOwner || repoShown()}/${c.oid}` }, el("code", {}, c.abbreviatedOid)) : "a commit");
    // Up to the head it is told apart what the base brought in; else it is a comparison as any (DWEB-144).
    const pushedOver = (from, to) => from && to && [" ", el("a", { href: to.oid === pull.headRefOid
      ? `/pr/${repoShown()}/${pull.number}?since=${from.oid}` : `/compare/${repoShown()}/${from.oid}...${to.oid}` }, "Compare")];
    const at = item.createdAt;
    switch (item.__typename) {
      case "PullRequestCommit": {
        const c = item.commit;
        const at = `/pr/${repoShown()}/${pull.number}?commit=${c.oid}`;
        return [c.committedDate, el("a", { href: at }, el("code", {}, c.abbreviatedOid)), " ", titled(c.messageHeadline), ` by ${c.author?.user?.login || c.author?.name || "ghost"}`];
      }
      case "HeadRefForcePushedEvent":
        return [at, `${actor} force-pushed ${same.length > 1 ? `${same.length} times ` : ""}`, commit(item.beforeCommit), " -> ", commit(same.at(-1).afterCommit), pushedOver(item.beforeCommit, same.at(-1).afterCommit)];
      case "ReviewRequestedEvent": {
        // A team the reader may not see has no name here.
        const asked = same.map(({ requestedReviewer: asked }) => (asked?.login ? who(asked) : asked?.name)).filter(Boolean);
        return [at, asked.length ? `${actor} asked ${asked.join(", ")} to review` : `${actor} asked for a review`];
      }
      case "LabeledEvent": case "UnlabeledEvent": {
        const labels = (kind) => same.filter((one) => one.__typename === kind).map((one) => one.label.name);
        const [added, removed] = [labels("LabeledEvent"), labels("UnlabeledEvent")];
        const named = (names) => `the label${names.length > 1 ? "s" : ""} ${names.join(", ")}`;
        return [at, `${actor} ${[added.length && `added ${named(added)}`, removed.length && `removed ${added.length ? removed.join(", ") : named(removed)}`].filter(Boolean).join(" and ")}`];
      }
      case "MergedEvent": return [at, `${actor} merged this into ${item.mergeRefName}`];
      case "ClosedEvent": {
        const { closer } = item;
        const by = closer?.oid ? commit(closer) : closer?.number && numberOf(closer);
        const as = { NOT_PLANNED: " as not planned", DUPLICATE: " as a duplicate" }[item.stateReason] || "";
        return [at, `${actor} closed this${as}`, ...(by ? [" by ", by] : [])];
      }
      case "AssignedEvent": case "UnassignedEvent": {
        const whom = same.map((one) => who(one.assignee)).join(", ");
        const added = item.__typename === "AssignedEvent";
        return [at, whom === actor ? `${actor} ${added ? "self-assigned this" : "removed their assignment"}` : `${actor} ${added ? "assigned" : "unassigned"} ${whom}`];
      }
      case "MilestonedEvent": return [at, `${actor} added this to the milestone ${item.milestoneTitle}`];
      case "DemilestonedEvent": return [at, `${actor} took this out of the milestone ${item.milestoneTitle}`];
      case "MarkedAsDuplicateEvent": return [at, `${actor} marked this as a duplicate`, ...(item.canonical?.number ? [" of ", numberOf(item.canonical)] : [])];
      case "TransferredEvent": return [at, `${actor} moved this here${item.fromRepository ? ` from ${item.fromRepository.nameWithOwner}` : ""}`];
      case "LockedEvent": return [at, `${actor} locked the conversation`];
      case "UnlockedEvent": return [at, `${actor} unlocked the conversation`];
      case "ReopenedEvent": return [at, `${actor} reopened this`];
      case "ReadyForReviewEvent": return [at, `${actor} marked this ready for review`];
      case "AddedToStackEvent": return [at, `${actor} added this to a stack`];
      case "RemovedFromStackEvent": return [at, `${actor} removed this from its stack`];
      case "ConvertToDraftEvent": return [at, `${actor} made this a draft`];
      case "ReviewDismissedEvent": return [at, `${actor} dismissed the review of ${who(item.review?.author)}${item.dismissalMessage ? `: ${item.dismissalMessage}` : ""}`];
      case "BaseRefChangedEvent": return [at, `${actor} changed the base from ${item.previousRefName} to ${item.currentRefName}`];
      case "AutoMergeEnabledEvent": case "AutoSquashEnabledEvent": case "AutoRebaseEnabledEvent": return [at, `${actor} enabled auto-merge`];
      case "AutoMergeDisabledEvent": return [at, `${actor} disabled auto-merge${item.reason ? `: ${item.reason}` : ""}`];
      case "AddedToMergeQueueEvent": return [at, `${actor} added this to the merge queue`];
      case "RemovedFromMergeQueueEvent": return [at, `${actor} removed this from the merge queue${item.reason ? `: ${item.reason}` : ""}`];
      case "CrossReferencedEvent": {
        const from = item.source;
        if (!from?.number) return null;
        return [at, `${actor} mentioned this in `, numberOf(from), " ", titled(from.title)];
      }
      case "RenamedTitleEvent":
        return [at, `${actor} changed the title from `, el("q", {}, titled(item.previousTitle)), " to ", el("q", {}, titled(item.currentTitle))];
      default: return null;
    }
  }

  /** `entries` of a conversation, with what one person did at once, as the ages say it, as one of them. */
  function together(entries, now) {
    const made = [];
    for (const entry of entries) {
      const last = made.at(-1);
      const [a, b] = [last?.same?.[0], entry.same?.[0]];
      if (a && b && TOGETHER[a.__typename] && TOGETHER[a.__typename] === TOGETHER[b.__typename] && who(a.actor) === who(b.actor) && ago(last.when, now) === ago(entry.when, now)) {
        Object.assign(last, { when: entry.when, same: [...last.same, b] });
      } else made.push(entry);
    }
    return made;
  }

  /** What is not folded away with the rest of what happened: how it ended. */
  const ENDS = ["MergedEvent", "ClosedEvent", "ReopenedEvent"];
  /**
   * What `make` makes of the `entries` of a conversation. Where nothing was said for more than three
   * of them, or several comments in a row are hidden, those are one line that counts them (DWEB-123).
   */
  function lulls(entries, page, make) {
    page.lulls = page.lulls || new Set();
    const all = [];
    let quiet = [];
    const end = () => {
      const made = quiet.map(make);
      const items = quiet.flatMap((entry) => entry.same || []);
      const hidden = quiet.length - quiet.filter((entry) => entry.same).length;
      if (quiet.length <= 3 && hidden < 2) all.push(...made);
      else {
        const commits = items.filter((item) => item.__typename === "PullRequestCommit").length;
        const { when } = quiet[0];
        // It stays as the reader left it when the conversation is drawn again.
        const fold = el("details", { class: "quiet lull", open: page.lulls.has(when), on: { toggle: () => page.lulls[fold.open ? "add" : "delete"](when) } }, el("summary", { class: "small muted" }, [[hidden, "hidden comment"], [commits, "commit"], [items.length - commits, "event"]]
          .filter(([count]) => count).map(([count, what]) => plural(count, what)).join(", ")), made);
        all.push(fold);
      }
      quiet = [];
    };
    for (const entry of entries) {
      if (entry.comment ? entry.comment.isMinimized : !ENDS.includes(entry.same[0].__typename)) quiet.push(entry);
      else {
        end();
        all.push(make(entry));
      }
    }
    end();
    return all;
  }

  function conversation(pull, now, page, open = false) {
    // A review without text says nothing its threads or state do not: those are counted by who reviews.
    const reviews = (pull.reviews?.nodes || []).filter((r) => r.bodyHTML || r.state !== "COMMENTED");
    const comments = [...pull.comments.nodes.filter((c) => !c.deleted), ...reviews]
      .map((comment) => ({ when: comment.createdAt || comment.submittedAt, comment }));
    const merged = Date.parse(pull.timelineItems?.nodes.find((item) => item.__typename === "MergedEvent")?.createdAt);
    const left = pull.comments.totalCount - pull.comments.nodes.length;
    const place = pull.comments.pageInfo?.hasPreviousPage && pull.comments.pageInfo.startCursor;
    // What happened among the comments not read yet comes with them.
    const since = place && page ? Math.min(...pull.comments.nodes.map((comment) => Date.parse(comment.createdAt))) : 0;
    const events = (pull.timelineItems?.nodes || [])
      // A merge closes too, at the same moment: the merge says it.
      .filter((item) => !(item.__typename === "ClosedEvent" && Math.abs(Date.parse(item.createdAt) - merged) < 5000))
      .flatMap((item) => {
        const [when] = happened(item, pull) || [];
        return !when || Date.parse(when) < since ? [] : [{ when, same: [item] }];
      });
    const inOrder = [...comments, ...events].sort((a, b) => Date.parse(a.when) - Date.parse(b.when));
    const all = lulls(together(inOrder, now), page, ({ when, same, comment }) => {
      if (comment) {
        const element = said(comment, now, { page });
        if (comment.state && comment.id) element.append(tally(page, (t) => t.hunk?.nodes?.[0]?.pullRequestReview?.id === comment.id));
        return element;
      }
      const [, ...what] = happened(same[0], pull, same);
      return el("div", { class: "event small" }, ...what, " ", el("span", { class: "muted when", title: new Date(when).toLocaleString() }, ago(when, now)));
    });
    const older = (left > 0 && !place) || pull.reviews?.totalCount > pull.reviews?.nodes.length;
    const before = pull.timelineItems?.pageInfo?.hasPreviousPage;
    if (!all.length) return null;
    const status = el("span", { class: "small", role: "status" });
    const more = place && page && el("button", { type: "button", on: { click: () => act([more], status, async () => {
      const found = await ask(`${page.api}/older?${new URLSearchParams({ before: place })}`);
      pull.comments.nodes.unshift(...found.nodes);
      pull.comments.pageInfo = found.pageInfo;
      page.adrift();
      page.unfinished();
      // They come above what was read, which stays where it is.
      const under = document.documentElement.scrollHeight - window.scrollY;
      box.replaceWith(conversation(pull, Date.now(), page, true));
      window.scrollTo(0, document.documentElement.scrollHeight - under);
    }) } }, `Load older comments (${left})`);
    // Without a word said it is only what happened.
    const box = card(comments.length || more ? `Conversation (${comments.length}${more ? ` of ${comments.length + left}` : ""})` : "Activity", open,
      more && el("p", { class: "buttons" }, more, status),
      (older || before) && el("p", { class: "muted small" },
        outside(pull.url, `Older ${older ? "comments" : "events"} are on GitHub.`)),
      ...all);
    return box;
  }

  /** How many `act`s are under way. */
  let acts = 0;

  /** The button pressed last. */
  let pressed = null;
  document.addEventListener("click", (event) => { pressed = event.target.closest?.("button"); }, true);

  /**
   * Runs `f` for `buttons`, saying in `status` that it is under way, which the one pressed shows as
   * well (DWEB-99), then what went wrong or the text `f` gives.
   */
  async function act(buttons, status, f) {
    const busy = buttons.find((button) => button === pressed) || buttons[0];
    busy?.classList.add("busy");
    for (const button of buttons) button.disabled = true;
    status.className = "small muted";
    status.textContent = "One moment...";
    acts += 1;
    try {
      const said = await f();
      status.textContent = typeof said === "string" ? said : "";
    } catch (error) {
      status.className = "small bad";
      status.textContent = error.message;
      // In another tab, so what was written here stays to be sent again.
      if (error.signedOut) {
        status.replaceChildren("Signed out. ",
          el("a", { href: "/login", target: "_blank", rel: "noopener" }, "Sign in again"), ", then send it again.");
      }
      if (error.kind === "not_installed") readOnly(true);
      // What could not be shown here is on GitHub.
      if (error.github) status.append(" ", outside(error.github, "Open on GitHub"));
      // Under a button at the end of the screen it can be behind the bar.
      status.scrollIntoView?.({ block: "nearest" });
    } finally {
      acts -= 1;
      busy?.classList.remove("busy");
      for (const button of buttons) button.disabled = false;
    }
  }

  /** Has Enter in `input` press `button`. */
  function enters(input, button) {
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      button.click();
    });
  }

  /** What is said of a text that was sent when the page was left, or in another tab, before an answer came. */
  const UNKNOWN = "This was sent, and no answer came: it may have gone through. Look before you send it again.";

  /**
   * A text box with a button for each `[label, f(text, post), optional]`, where `f` sends the text with `post`. The
   * text is kept until it is sent, and must be there unless `optional`. Over it are what marks the
   * text up, `suggest` giving the lines a suggestion would replace, Preview, and Cancel with a `cancel`, which
   * asks first when something else than `was`, which is edited, is written.
   */
  function composer(placeholder, actions, extra = [], kept = null, { cancel, suggest, was = "" } = {}) {
    const textOf = text;
    return composing(textOf, placeholder, actions, extra, kept, cancel, suggest, was);
  }

  function composing(textOf, placeholder, actions, extra, kept, cancel, suggest, was) {
    const text = el("textarea", { placeholder, "aria-label": placeholder, rows: 3 });
    // What is being written is kept until it is sent, so a reload does not lose it.
    if (kept) {
      text.value = kept.get();
      text.addEventListener("input", () => { if (!theirs) kept.set(text.value); });
      kept.follow?.((was) => { if (text.value === was) clear(); });
    }
    /** Whether what is kept was written in another tab since. */
    let theirs = false;
    // It is as high as its text, by the styles where the browser can.
    if (!window.CSS?.supports?.("field-sizing", "content")) {
      for (const when of ["input", "focus"]) {
        text.addEventListener(when, () => {
          text.style.height = "auto";
          text.style.height = `${text.scrollHeight + 2}px`;
        });
      }
    }
    /** Empties the box, as when what was in it is sent. */
    const clear = () => {
      shown(false);
      // What went wrong before was of what is sent now.
      status.textContent = "";
      const now = kept?.get();
      theirs = Boolean(now) && now !== text.value;
      text.value = "";
      text.dispatchEvent(new window.Event("input"));
      // An edit is kept though its box was emptied.
      if (!theirs) kept?.clear?.();
      else kept.note?.(null);
      theirs = false;
    };
    const status = el("span", { class: "small", role: "status" });
    /** Says under the box that what is in it was sent, where it is not known whether it went through. */
    const unsure = () => {
      if (!kept?.sent) return;
      status.className = "small wait";
      status.textContent = UNKNOWN;
    };
    unsure();
    /**
     * `send`, of what is written: until it is answered, that it was sent is kept with it, and with that what else
     * `goes`, for the page opened again in the meantime (DWEB-16).
     */
    const post = async (path, body, goes = {}) => {
      kept?.note?.({ at: Date.now(), ...goes });
      try {
        const done = await send(path, body);
        // A text goes once what was made of it shows.
        if (!text.value) kept?.note?.(null);
        return done;
      } catch (error) {
        if (!error.unsure) kept?.note?.(null);
        throw error;
      }
    };
    /** Runs `f`, which takes what is written: until that is done it can not be changed, and all buttons here wait. */
    const sending = (f) => {
      text.readOnly = true;
      return act([...element.querySelectorAll(".buttons button:not(:disabled)"), ...aids.querySelectorAll("button")], status, f).finally(() => { text.readOnly = false; });
    };
    const buttons = actions.map(([label, f, optional, kind]) => el("button", { type: "button", class: kind, on: { click: () => {
      const body = text.value.trim();
      if (!body && !(typeof optional === "function" ? optional() : optional)) {
        status.className = "small bad";
        status.textContent = "Write something first.";
        return null;
      }
      return sending(async () => {
        await f(body, post);
        // Unless what sent it did: another box may keep its text under the same name by now.
        if (text.value) clear();
      });
    } } }, label));
    // The first is what is usually meant, until another is said to be.
    const lead = (to) => buttons.forEach((b) => b.classList.toggle("primary", b === to));
    lead(buttons[0]);
    // Ctrl or Cmd with Enter presses it, but says nothing for or against a pull request unasked.
    text.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      (buttons.find((b) => b.matches(".primary:not(.good, .bad)")) || buttons[0]).click();
    });
    // What is written, as GitHub will draw it: asked for, in place of the box.
    const drawn = el("div", { class: "preview", hidden: true });
    const look = el("button", { type: "button", class: "plain", "aria-pressed": "false", on: { click: () => {
      if (!drawn.hidden) return shown(false);
      if (!text.value.trim()) {
        status.className = "small bad";
        status.textContent = "Write something first.";
        return null;
      }
      return sending(async () => {
        const made = await send("/api/preview", { body: text.value, repo: repoShown() });
        drawn.replaceChildren(textOf(made.bodyHTML));
        shown(true);
      });
    } } }, "Preview");
    const marks = markings(text, suggest);
    const shown = (on) => {
      drawn.hidden = !on;
      text.hidden = on;
      marks.hidden = on;
      look.textContent = on ? "Write" : "Preview";
      look.setAttribute("aria-pressed", String(on));
    };
    const leave = () => {
      const written = text.value.trim();
      if (!written || written === was.replace(/\r\n/g, "\n").trim()) cancel();
      else sure(aids, "Discard what you wrote?", "Discard", cancel);
    };
    const aids = el("div", { class: "aids" }, marks, look, cancel && el("button", { type: "button", class: "plain", on: { click: leave } }, "Cancel"));
    const element = el("div", { class: "compose" }, aids, text, mentions(text), drawn, el("div", { class: "buttons" }, buttons, extra, status));
    // It stays as high as it became: a button under it must not move while it is pressed.
    text.addEventListener("focus", () => element.classList.add("used"), { once: true });
    /** Adds `body` quoted under what is written, to answer it. */
    const quote = (body) => {
      shown(false);
      const lines = body.trim().split(/\r?\n/).map((line) => `> ${line}`.trimEnd()).join("\n");
      text.value = `${text.value.trim() ? `${text.value.trimEnd()}\n\n` : ""}${lines}\n\n`;
      text.dispatchEvent(new window.Event("input"));
      element.scrollIntoView({ block: "center" });
      text.focus({ preventScroll: true });
    };
    return { element, text, status, buttons, lead, quote, clear, sending, post, unsure };
  }

  /** Marks up what is written in `text`, or what is chosen of it: the signs are far away on a phone's keyboard (DWEB-108). */
  function markings(text, suggest) {
    /** Writes `made` in place of what is from `from` to `to`, to go on writing `at` characters into it. */
    const put = (made, from, to, at = made.length) => {
      text.setRangeText(made, from, to);
      text.focus();
      text.setSelectionRange(from + at, from + at);
      text.dispatchEvent(new window.Event("input"));
    };
    /** `f` given what is chosen, and from where to where that is. */
    const chosen = (f) => () => {
      const [from, to] = [text.selectionStart, text.selectionEnd];
      f(text.value.slice(from, to), from, to);
    };
    /** Starts the lines chosen with `sign`, or no longer when all do. */
    const starting = (sign) => chosen((_, start, end) => {
      const from = text.value.slice(0, start).lastIndexOf("\n") + 1;
      const rest = text.value.indexOf("\n", end);
      const to = rest < 0 ? text.value.length : rest;
      const lines = text.value.slice(from, to).split("\n");
      const have = lines.every((line) => line.startsWith(sign));
      put(lines.map((line) => (have ? line.slice(sign.length) : sign + line)).join("\n"), from, to);
    });
    const code = chosen((said, from, to) => {
      if (said.includes("\n")) put(fenced(said), from, to);
      else put(`\`${said}\``, from, to, said ? undefined : 1);
    });
    const link = chosen((said, from, to) => {
      // What is missing comes next: the address, or what to call it.
      if (/^https?:\/\/\S+$/.test(said)) put(`[](${said})`, from, to, 1);
      else put(`[${said}]()`, from, to, said ? said.length + 3 : 1);
    });
    const suggestion = () => {
      const made = `${text.value ? "\n" : ""}${fenced(suggest(), "suggestion")}`;
      put(made, text.value.length, text.value.length, made.lastIndexOf("\n"));
    };
    const mark = (name, look, f, ...said) => el("button", { type: "button", "aria-label": name, title: name, on: {
      // The keyboard stays.
      pointerdown: (event) => event.preventDefault(), click: f,
    } }, icon(look), ...said);
    return el("div", { class: "marks", role: "group", "aria-label": "Mark up" },
      mark("Code", "code", code), mark("Quote", "quote", starting("> ")), mark("List", "list", starting("- ")), mark("Link", "link", link),
      suggest && mark("Suggest a change", "suggest", suggestion, el("span", {}, "Suggest")), savedIn(text, chosen, put));
  }

  let saved = null;
  /** The replies the reader saved on GitHub, asked for once (DWEB-155). */
  const savedReplies = () => (saved ||= ask("/api/replies").catch(() => {
    // They are asked for again by what is written in next.
    saved = null;
    return [];
  }));

  /** The choice of a saved reply to write in `text`, there once it is written in and there are any. */
  function savedIn(text, chosen, put) {
    let all = [];
    const pick = el("select", { "aria-label": "Saved reply", title: "Saved reply", on: { change: () => {
      const reply = all[pick.value];
      pick.value = "";
      if (reply) chosen((_, from, to) => put(reply.body.replace(/\r\n/g, "\n"), from, to))();
    } } });
    const holder = el("span", { class: "saved", hidden: true }, icon("reply"), pick);
    text.addEventListener("focus", async () => {
      if (all.length) return;
      all = await savedReplies();
      pick.replaceChildren(el("option", { value: "" }, "Saved reply"), ...all.map(({ title }, i) => el("option", { value: i }, title)));
      pick.value = "";
      holder.hidden = !all.length;
    });
    return holder;
  }

  /** The people whose names go on from the `@` being written in `text`, each a tap to finish it (DWEB-82). */
  function mentions(text) {
    const list = el("div", { class: "mentions", role: "group", "aria-label": "People to mention", hidden: true });
    const begun = () => /(?:^|[\s(])@([A-Za-z0-9-]*)$/.exec(text.value.slice(0, text.selectionStart))?.[1];
    const finish = (name) => {
      const at = text.selectionStart;
      const before = `${text.value.slice(0, at - (begun() || "").length)}${name} `;
      text.value = before + text.value.slice(at).replace(/^ /, "");
      text.focus();
      text.setSelectionRange(before.length, before.length);
      text.dispatchEvent(new window.Event("input"));
    };
    text.addEventListener("input", async () => {
      const name = begun();
      list.hidden = true;
      if (name === undefined) return;
      const number = /^\d+$/.exec(location.pathname.split("/")[4]) || [0];
      // Those on the page first: they are most often who is answered.
      const all = new Set([...met, ...await people(`/api/pull/${repoShown()}/${number[0]}`)]);
      if (begun() !== name) return;
      const found = [...all].filter((n) => n.toLowerCase().startsWith(name.toLowerCase()) && n.length > name.length).slice(0, 8);
      list.replaceChildren(...found.map((n) => el("button", { type: "button", on: {
        // The keyboard stays.
        pointerdown: (event) => event.preventDefault(), click: () => finish(n),
      } }, `@${n}`)));
      list.hidden = !found.length;
    });
    return list;
  }

  /**
   * Who is signed in, asked for once, or who was last when there is no answer: what the browser
   * keeps is kept apart for each login.
   */
  let whoIs = null;
  const account = () => {
    whoIs = whoIs || ask("/api/who").then((signedIn) => {
      sentAs = signedIn.login || "";
      try { window.localStorage.setItem("detente:who", JSON.stringify(signedIn)); } catch { /* not kept */ }
      return signedIn;
    }, (error) => {
      whoIs = null;
      if (error.signedOut) forgetVisit();
      // Kept for nobody, what is written would not be found again.
      try { return JSON.parse(window.localStorage.getItem("detente:who")) || { login: "" }; } catch { return { login: "" }; }
    });
    return whoIs;
  };
  const login = () => account().then((signedIn) => signedIn.login);

  const WIDER = "With OAuth, detente acts wherever your account can, on all your repositories, without the app being installed, and shows your notifications.";
  /** Signs in through the OAuth app, or the GitHub App, and comes back to the page shown. */
  const signInPath = (oauth) => `/login?with=${oauth ? "oauth" : "app"}&next=${shownAt()}`;
  /** The repository of the page shown, as OWNER/NAME. */
  const repoShown = () => location.pathname.split("/").slice(2, 4).join("/");
  const wasReadOnly = () => {
    try { return window.sessionStorage.getItem(`readonly:${repoShown()}`) === "1"; } catch { return false; }
  };

  /**
   * What was last seen of the app during this visit: "1" where it is installed and has every
   * permission it needs, "0" where it is installed nowhere, and null when to be asked again.
   */
  const appSeen = () => {
    try { return window.sessionStorage.getItem("installed"); } catch { return null; }
  };
  function noteApp(me) {
    try {
      if (me.missing?.length || typeof me.installed !== "boolean") window.sessionStorage.removeItem("installed");
      else window.sessionStorage.setItem("installed", me.installed ? "1" : "0");
    } catch { /* asked again */ }
  }
  /** Drops what was learned of a sign in during this visit: the next one may reach other repositories. */
  function forgetVisit() {
    try {
      for (const key of Object.keys(window.sessionStorage)) window.sessionStorage.removeItem(key);
      window.localStorage.removeItem("detente:who");
    } catch { /* nothing was kept */ }
  }
  document.addEventListener("click", (event) => { if (event.target.closest?.('a[href^="/login"]')) forgetVisit(); });
  /** Those of `missing` that are of the owner of the repository shown. */
  const ofShown = (missing) => (missing || []).filter((m) => m.account?.toLowerCase() === repoShown().split("/")[0].toLowerCase());
  /** What is missing as it is kept once put off: when something else is, it is said again. */
  const lackOf = (m) => `${m.account}: ${m.permissions.map((p) => p.name).join(", ")}`;
  const laterFor = (user) => {
    try { return JSON.parse(window.localStorage.getItem(own(user, "permissions-later"))) || []; } catch { return []; }
  };
  /** Those of `missing` that `user` did not put off. */
  const notPutOff = (user, missing) => {
    const later = laterFor(user);
    return (missing || []).filter((m) => !later.includes(lackOf(m)));
  };

  /**
   * Says which permissions the GitHub App was not given where it is installed, with the way to
   * give them (DWEB-66): one added to the app since works only once that is accepted.
   */
  function permissionsBox(user, missing) {
    if (!missing.length) return null;
    const box = el("section", { class: "install permissions", role: "alert" },
      el("h2", {}, "The GitHub App needs more permissions"),
      missing.map(({ account: name, url, permissions }) => el("div", {},
        el("p", {}, `On ${name} it was not given:`),
        el("ul", {}, permissions.map((p) => el("li", {}, el("b", {}, p.name), `, for ${p.what}`))),
        el("a", { class: "button primary", href: url }, `Review the permissions of ${name}`))),
      el("p", { class: "small muted" }, "GitHub shows what is asked for at the top of the page. In an organization, an owner accepts it."),
      el("button", { type: "button", class: "plain", on: { click: () => {
        const later = [...new Set([...laterFor(user), ...missing.map(lackOf)])];
        try { window.localStorage.setItem(own(user, "permissions-later"), JSON.stringify(later)); } catch { /* said again */ }
        box.remove();
      } } }, "Not now"));
    return box;
  }

  /**
   * Looks for permissions missing in the repository shown and says so at the top of the page.
   * Once GitHub `refused` something it is asked afresh, and said even when put off. Whether
   * none are.
   */
  async function permitted(refused) {
    if (!repoShown().includes("/") || (!refused && appSeen())) return true;
    const me = await ask("/api/me").catch(() => null);
    if (!me) return true;
    noteApp(me);
    const missing = ofShown(me.missing);
    const said = refused ? missing : notPutOff(me.login, missing);
    if (said.length && !$("view").querySelector(".permissions")) $("view").prepend(permissionsBox(me.login, said));
    return !missing.length;
  }

  /**
   * Says at the top of the page that writing fails in this repository until the GitHub App
   * is installed on it, with the ways out: once GitHub has refused a write there (DWEB-48).
   */
  async function readOnly(refused = false) {
    if (!await permitted(refused)) return;
    const repo = repoShown();
    try { window.sessionStorage.setItem(`readonly:${repo}`, "1"); } catch { /* said this once */ }
    const signedIn = await account();
    if (signedIn.wide || $("view").querySelector(".readonly")) return;
    $("view").prepend(el("section", { class: "install readonly", role: "alert" },
      el("p", {}, `You can read this here. To comment or review, the GitHub App must be installed on ${repo}.`),
      el("div", { class: "buttons" },
        signedIn.repositories && el("a", { class: "button", href: signedIn.repositories }, "Install the app"),
        signedIn.wider && el("a", { class: "button", href: signInPath(true) }, "Sign in with OAuth")),
      signedIn.wider && el("p", { class: "small muted" }, WIDER)));
  }
  /** A write went through: whatever kept the app from writing here is over. */
  function writable() {
    try { window.sessionStorage.removeItem(`readonly:${repoShown()}`); } catch { /* it was not kept */ }
    $("view").querySelector(".readonly")?.remove();
  }
  /** `path`, OWNER/NAME/N, as GitHub writes it at `url`: it was opened in any case, or by an old name. */
  const proper = (path, url) => /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:pull|issues)\/\d+$/.exec(url)?.[1].concat("/", path.split("/")[2]) || path;
  /** The name `name` is kept under for `user`. */
  const own = (user, name) => (user ? `${user}/${name}` : name);

  /**
   * What is kept in the browser is read again when another tab changes it, or one tab would
   * write over what the other keeps: the readers by name, of the page shown last.
   */
  const rereads = new Map();
  /** What is put in the browser as one tab signs out: the others drop what they show and what they learned. */
  const LEFT = "detente:left";
  window.addEventListener("storage", ({ key, newValue }) => {
    if (key === LEFT && newValue) {
      forgetVisit();
      whoIs = null;
      for (const patience of unanswered) patience.abort();
      start();
      return;
    }
    for (const [name, read] of rereads) if (key === null || key === name) read();
  });

  /**
   * Line comments kept in the browser until they are sent with a review. Each is of the
   * `commit` it was written on, with the `text` of its lines: one of another commit is `stale`
   * unless its lines are still there with that text, and is not sent.
   */
  function pendingStore(path, head, user = "") {
    const key = own(user, `pending:${path}`);
    const read = () => {
      // Those of before each had an id have their place for one.
      try { return JSON.parse(window.localStorage.getItem(key)).map((d, i) => ({ id: `${i}`, ...d })); } catch { return []; }
    };
    let all = read();
    const watchers = [];
    const told = () => { for (const w of watchers) w(); };
    const keep = () => {
      try { window.localStorage.setItem(key, JSON.stringify(all)); } catch { /* not kept */ }
      told();
    };
    rereads.set(key, () => {
      // The ones shown here stay the same objects.
      all = read().map((d) => Object.assign(all.find((o) => o.id === d.id) || {}, d));
      told();
    });
    // One kept before commits were, is taken to be of this one.
    const stale = (d) => Boolean(d.commit) && d.commit !== head();
    return {
      get all() { return all; },
      get ready() { return all.filter((d) => !stale(d)); },
      stale,
      of: (file) => all.filter((d) => d.path === file),
      add: (d) => { all.push({ ...d, commit: head(), id: `${Date.now()}-${Math.random()}` }); keep(); return all.at(-1); },
      remove: (d) => { all = all.filter((o) => o !== d); keep(); },
      /** Drops the comments `sent`. */
      clear: (sent) => { all = all.filter((d) => !sent.includes(d)); keep(); },
      keep,
      watch: (w) => watchers.push(w),
    };
  }

  /**
   * Makes `box`, which has a file's text, keep the indent of a line on the next one, and indent with Tab as the
   * file does (with Shift, the other way). Escape gives Tab back, to leave the box, as the note given says
   * (DWEB-92).
   */
  function indents(box) {
    const tabs = box.value.match(/^\t/gm) || [];
    const spaces = box.value.match(/^ {2,}(?=\S)/gm) || [];
    const unit = tabs.length > spaces.length ? "\t" : spaces.reduce((least, indent) => (least && least.length <= indent.length ? least : indent), "") || "  ";
    const note = el("span", { id: "indents", hidden: true }, "Tab indents. To leave the text, press Escape, then Tab.");
    box.setAttribute("aria-describedby", note.id);
    /** Puts `text` in place of what is between `from` and `to`, as if typed, so that it can be undone. */
    const put = (text, from, to) => {
      box.setSelectionRange(from, to);
      if (document.execCommand?.(text ? "insertText" : "delete", false, text)) return;
      box.setRangeText(text, from, to, "end");
      box.dispatchEvent(new window.Event("input"));
    };
    /** Where the line that `at` is in starts. */
    const startOf = (at) => (at ? box.value.lastIndexOf("\n", at - 1) + 1 : 0);
    let leaving = false;
    box.addEventListener("keydown", (event) => {
      if (event.key === "Shift") return;
      const leave = leaving;
      leaving = event.key === "Escape";
      if (event.key !== "Tab" || leave || event.ctrlKey || event.altKey || event.metaKey) return;
      event.preventDefault();
      const { selectionStart: from, selectionEnd: to, value } = box;
      const several = value.slice(from, to).includes("\n");
      if (!event.shiftKey && !several) {
        put(unit, from, to);
        return;
      }
      const start = startOf(from);
      // A line that only its start is chosen of is not one of them.
      const end = `${value}\n`.indexOf("\n", several && value[to - 1] === "\n" ? to - 1 : to);
      const was = value.slice(start, end);
      const now = event.shiftKey ? was.replace(new RegExp(`^(\t| {1,${unit === "\t" ? 4 : unit.length}})`, "gm"), "") : was.replace(/^(?=.)/gm, unit);
      if (now === was) return;
      put(now, start, end);
      if (several) box.setSelectionRange(start, start + now.length);
      else box.setSelectionRange(Math.max(from + now.length - was.length, start), Math.max(to + now.length - was.length, start));
    });
    box.addEventListener("blur", () => { leaving = false; });
    box.addEventListener("input", ({ inputType }) => {
      if (inputType !== "insertLineBreak") return;
      const at = box.selectionStart;
      const from = startOf(at - 1);
      const line = box.value.slice(from, at - 1);
      const [indent] = /^[ \t]*/.exec(line);
      // A line with nothing else in it does not keep it.
      if (indent) put(indent === line ? `\n${indent}` : indent, indent === line ? from : at, at);
    });
    return note;
  }

  /** What is being written in a pull request's boxes, kept in the browser by `name`. */
  function writingStore(path, user = "") {
    const key = own(user, `writing:${path}`);
    let all = {};
    const read = () => {
      try { all = JSON.parse(window.localStorage.getItem(key)) || {}; } catch { all = {}; }
    };
    read();
    const textOf = (of) => of?.text ?? of ?? "";
    const [watchers, others] = [[], []];
    const told = () => { for (const w of watchers) w(); };
    rereads.set(key, () => {
      const before = all;
      read();
      told();
      for (const f of others) f(before);
    });
    const put = (name, text, code, sent, emptied) => {
      const had = name in all;
      if (text || sent || emptied) all[name] = code === undefined && !sent ? text : { text, code, sent };
      else delete all[name];
      try {
        if (Object.keys(all).length) window.localStorage.setItem(key, JSON.stringify(all));
        else window.localStorage.removeItem(key);
      } catch { /* not kept */ }
      if (had !== name in all) told();
    };
    const store = {
      names: () => Object.keys(all),
      /** Calls `w` when something is begun to be written, or is no longer. */
      watch: (w) => watchers.push(w),
      /** Calls `f` with the text there was under what `name` gives once another tab sent or dropped it. */
      follow: (name, f) => others.push((before) => {
        if (name() in before && !(name() in all)) f(textOf(before[name()]));
      }),
      /** Drops what is under `name`, and what the box it is written in says. */
      drop: (name) => {
        const before = { ...all };
        put(name, "");
        for (const f of others) f(before);
      },
      /** The text under `name`, kept with the `code` of the lines it is about, if given. */
      of: (name, code) => ({
        name,
        get: () => textOf(all[name]),
        /** Whether anything is kept, an emptied text too. */
        has: () => name in all,
        /** Keeps `text`: nothing is kept of an empty one, unless it was `emptied`. */
        set: (text, emptied) => put(name, text, code, text ? all[name]?.sent : undefined, emptied),
        /** When it was sent (`at`) and what went with it, until an answer comes (DWEB-16). */
        get sent() { return all[name]?.sent; },
        note: (sent) => put(name, textOf(all[name]), code ?? all[name]?.code, sent),
        follow: (f) => store.follow(() => name, f),
        /** The lines' code when it was written, undefined when that was not kept. */
        get code() { return all[name]?.code; },
      }),
    };
    return store;
  }

  /** Throws the `error` of an edit that was not saved, saying what to do where someone else edited the same. */
  function unedited(error) {
    throw error.status === 409 ? new Error("It was edited meanwhile, so nothing was saved. Copy what you wrote, cancel, and refresh.") : error;
  }

  /** What is written in place of `text`, kept on `page` as the edit of `name` while it says something else. */
  function editing(page, name, text) {
    // What it was when the edit was begun, which may have been before the page was read.
    const from = page?.writing?.of(`edit ${name}`).code ?? text;
    const kept = page?.writing?.of(`edit ${name}`, from);
    const plain = (of) => of.replace(/\r\n/g, "\n");
    const same = (now) => plain(now) === plain(text);
    // One kept without the text it was begun from is of an earlier version, which kept no empty one.
    return { from, get: () => kept?.get() || (kept?.code === undefined ? text : ""), set: (now) => kept?.set(same(now) ? "" : now, !same(now)), clear: () => kept?.set("") };
  }

  /** The edit of the pending comment `d`, which is sent as it stands (DWEB-26). */
  const draftEdit = (page, d) => editing(page, `pending ${d.id}`, d.body);

  /** Drops the pending comment `d`, and the edit of it. */
  function dropDraft(page, d) {
    draftEdit(page, d).clear();
    page.pending.remove(d);
  }

  function draftBox(d, page, suggest) {
    const at = d.start_line ? `lines ${d.start_line}-${d.line}` : `line ${d.line}`;
    const remove = el("button", { type: "button", on: { click: () => {
      dropDraft(page, d);
      box.remove();
    } } }, "Remove");
    const said = el("p", { class: "draft" }, d.body);
    const open = () => {
      const kept = draftEdit(page, d);
      const write = composer("Edit", [["Save", async (body) => {
        d.body = body;
        page.pending.keep();
        said.textContent = body;
        write.element.replaceWith(said);
      }]], [], kept, { cancel: () => {
        kept.clear();
        write.element.replaceWith(said);
      }, suggest, was: d.body });
      said.replaceWith(write.element);
      return write.text;
    };
    const edit = el("button", { type: "button", on: { click: () => (box.querySelector("textarea") || open()).focus() } }, "Edit");
    const stale = page.pending.stale(d);
    const box = el("div", { class: "thread pending" },
      el("div", { class: `small ${stale ? "wait" : "muted"}` }, stale
        ? `Written on ${at} of an older commit: its ${d.start_line ? "lines" : "line"} changed, so it is not sent`
        : `Pending on ${at}, sent with your review`),
      said, el("div", { class: "buttons" }, edit, remove));
    // Edited, removed, or sent in another tab, it is here too.
    page.pending.watch(() => {
      if (page.pending.all.includes(d)) said.textContent = d.body;
      else box.remove();
    });
    if (draftEdit(page, d).get() !== d.body) open();
    return box;
  }

  /** Text `written` for a place that is `gone`, to be copied, with `acts` and Remove, which `forget`s it. */
  function leftOver(gone, written, forget, ...acts) {
    const status = el("span", { class: "small muted", role: "status" });
    const copy = el("button", { type: "button", on: { click: () => act([copy], status, async () => {
      await window.navigator.clipboard.writeText(written);
      return "Copied.";
    }) } }, "Copy");
    const box = el("div", { class: "thread pending" }, el("div", { class: "small wait" }, gone), el("p", { class: "draft" }, written),
      el("div", { class: "buttons" }, ...acts, copy, el("button", { type: "button", on: { click: () => {
        forget();
        box.remove();
      } } }, "Remove"), status));
    return box;
  }

  /**
   * What was being written in a thread, or in place of a comment, when the page was opened, where the page
   * has that no more: it was deleted, or is among what was not read. Drawn by `page.adrift` as more is read.
   */
  function adrift(page) {
    const { writing } = page;
    const holder = el("div", {});
    const were = writing.names();
    const strays = new Set();
    const draw = () => {
      const { comments, reviews, reviewThreads } = page.pull;
      if (!comments) return;
      const threads = reviewThreads?.nodes || [];
      const said = [comments, reviews, ...threads.map((t) => t.comments)].filter(Boolean);
      const ids = new Set(said.flatMap(({ nodes }) => nodes.filter((c) => !c.deleted).map((c) => c.id)));
      const away = (...lists) => (lists.every((of) => !of || of.totalCount <= of.nodes.length) ? "is gone" : "is not shown here");
      /** Where what is under `name` belongs, when that is not here. */
      const place = (name) => {
        const [, what, id] = /^(reply|edit) ([^\n]+)$/.exec(name) || [];
        if (!what || id === "title" || id === "description") return null;
        if (what === "reply") return !threads.some((t) => t.id === id) && `Being written in a thread that ${away(reviewThreads)}`;
        const [, pending] = /^pending (.+)$/.exec(id) || [];
        if (pending) return !page.pending?.all.some((d) => String(d.id) === pending) && "Being written in place of a comment that was sent or removed";
        return !ids.has(id) && `Being written in place of a comment that ${away(reviewThreads, ...said)}`;
      };
      strays.clear();
      holder.replaceChildren(...were.flatMap((name) => {
        const { get, sent } = writing.of(name);
        const gone = get() && place(name);
        if (!gone) return [];
        strays.add(name);
        return [leftOver(`${gone}${sent ? `. ${UNKNOWN}` : ""}`, get(), () => writing.of(name).set(""))];
      }));
    };
    page.strays = { has: (name) => strays.has(name), go: leads(page, () => holder) };
    page.adrift = draw;
    writing.watch(draw);
    draw();
    return holder;
  }

  /** The file at `path`, or its lines from `start` to `line`, in words. */
  const spotIn = (path, start, line) => (line ? `${path}, ${start && start < line ? `lines ${start}-${line}` : `line ${line}`}` : path);
  const baseName = (path) => path.split("/").at(-1);

  /**
   * Drops what was sent before the page was read without an answer, where the page has it (DWEB-16): by the
   * reader, saying the same, and written since. A review goes with the pending comments that were sent with it.
   */
  function arrived({ pull, user, writing, pending }) {
    const plain = (of) => (of || "").replace(/\r\n/g, "\n").trim();
    const threads = pull.reviewThreads?.nodes || [];
    const saidIn = (path) => threads.filter((t) => t.path === path).flatMap((t) => t.comments.nodes);
    for (const name of writing.names()) {
      const { sent, get } = writing.of(name);
      if (!sent) continue;
      /** Whether one of `all` is `text`, as it was sent. The clock here may be another than GitHub's. */
      const among = (all, text) => all.some((one) => one.author?.login?.toLowerCase() === user.toLowerCase() && plain(one.body) === plain(text)
        && Date.parse(one.submittedAt || one.createdAt) > sent.at - 60_000);
      const [path, side] = name.split("\n");
      const went = (pending?.all || []).filter((d) => sent.ids?.includes(d.id));
      const all = side ? saidIn(path) : sent.event ? pull.reviews.nodes.filter((r) => r.state === GIVES[sent.event])
        : threads.find((t) => name === `reply ${t.id}`)?.comments.nodes || pull.comments.nodes;
      if (!among(all, get()) || !went.every((d) => among(saidIn(d.path), draftEdit({ writing }, d).get()))) continue;
      for (const d of went) dropDraft({ writing, pending }, d);
      writing.drop(name);
    }
  }
  /** What each event of a review makes it. */
  const GIVES = { APPROVE: "APPROVED", REQUEST_CHANGES: "CHANGES_REQUESTED", COMMENT: "COMMENTED" };

  /** `what` is being written under `name`, the lines or the file it is `on`, and what goes there, if it has a box of its own. */
  function writtenAt(page, name) {
    const [path, side, start, line] = name.split("\n");
    if (side) return { on: spotIn(baseName(path), Number(start), Number(line)), go: () => page.toComment(path, side, Number(line)) };
    if (name === "review") return { what: "your review", go: leads(page, () => $("view").querySelector("#review")) };
    if (name === "comment" && page.toWrite) return { what: "a comment", go: page.toWrite };
    if (page.strays?.has(name)) return { what: name.startsWith("reply ") ? "a reply" : "a change to a comment", go: page.strays.go };
    const thread = page.pull.reviewThreads?.nodes.find((t) => name === `reply ${t.id}`);
    return thread && { what: "a reply", on: spotIn(baseName(thread.path), thread.startLine, thread.line), go: () => page.toThread(thread) };
  }

  /** What was being written when the pull request or the issue was opened, until it is sent or removed: each leads to its box (DWEB-137). */
  function unfinished(page) {
    const holder = el("p", { class: "small muted" });
    const were = page.writing.names();
    const draw = () => {
      const kept = page.writing.names();
      const places = were.filter((name) => kept.includes(name)).map((name) => writtenAt(page, name)).filter(Boolean);
      holder.hidden = !places.length;
      holder.replaceChildren("You were writing ", ...places.flatMap(({ what, on, go }, i) =>
        [i ? "; " : "", el("button", { type: "button", class: "plain", on: { click: go } }, [what, on && `on ${on}`].filter(Boolean).join(" "))]));
    };
    draw();
    page.writing.watch(draw);
    page.unfinished = draw;
    return holder;
  }

  /** Whether the reader wrote in the thread `t`. */
  const wroteIn = ({ user }, t) => Boolean(user) && t.comments.nodes.some((c) => c.author?.login?.toLowerCase() === user.toLowerCase());

  /** What was written on files that are no longer among the `paths` changed, or in threads on them, to be read or removed. */
  function leftOvers(page, paths) {
    const pending = page.pending.all.filter((d) => !paths.has(d.path)).map((d) =>
      leftOver(`Written on ${spotIn(d.path, d.start_line, d.line)}, which is no longer changed: it is not sent`, draftEdit(page, d).get() || d.body, () => dropDraft(page, d)));
    const writing = page.writing.names().map((name) => [name, ...name.split("\n")]).filter(([, path, side]) => side && !paths.has(path))
      .map(([name, path, , start, line]) => leftOver(`Being written on ${spotIn(path, Number(start), Number(line))}, which is no longer changed`,
        page.writing.of(name).get(), () => page.writing.of(name).set("")));
    // The outdated ones the reader wrote in are shown by themselves.
    const replies = page.pull.reviewThreads.nodes.filter((t) => !paths.has(t.path) && !(t.isOutdated && wroteIn(page, t))).map((t) => [t, page.writing.of(`reply ${t.id}`)])
      .filter(([, of]) => of.get()).map(([t, of]) => leftOver(`Being written in a thread on ${t.path}, which is no longer changed`, of.get(), () => of.set("")));
    return [...pending, ...writing, ...replies];
  }

  /** What the bottom bar counts changed. */
  let refresh = () => {};

  /**
   * A review thread; `gone` is called when its last comment is deleted, which ends it. One not
   * among its file's lines is `named`: it says its file. Each closed says how it starts.
   */
  function threadBox(thread, now, page, gone, { named = false, suggest } = {}) {
    const found = thread.comments.nodes;
    const more = thread.comments.totalCount - found.length;
    const summary = el("summary", {});
    const deleted = () => {
      thread.comments.totalCount -= 1;
      update();
      if (thread.comments.totalCount > 0) return;
      box.remove();
      gone?.();
    };
    // One without its id has no box to reply in.
    const quote = thread.id ? (body) => reply.quote(body) : null;
    const comments = el("div", {}, found.filter((c) => !c.deleted).map((comment) => said(comment, now, { page, thread, deleted, quote, suggest })));
    // An outdated thread is no longer under its lines: the last of them are shown with it.
    const hunk = thread.isOutdated && thread.hunk?.nodes?.[0]?.diffHunk;
    const lines = hunk && hunk.split("\n").filter((l) => !l.startsWith("@@")).slice(-4);
    const code = lines && el("div", { class: "diff was" }, lines.map((l) => el("div", { class: { "+": "ln add", "-": "ln del" }[l[0]] || "ln" },
      el("span", { class: "s" }, l[0] === " " ? "" : l[0]), el("span", { class: "c" }, bared(l.slice(1) || " ")))));
    // One resolved, or on code that is gone, is a line until it is opened.
    const box = el("details", { class: "thread", open: !thread.isResolved && !thread.isOutdated }, summary, code, comments,
      more > 0 && el("p", { class: "muted small" }, found[0]?.url ? outside(found[0].url, `${more} more on GitHub`) : `${more} more on GitHub`));
    const resolve = el("button", { type: "button" });
    const update = () => {
      const lines = thread.startLine && thread.startLine !== thread.line ? `lines ${thread.startLine}-${thread.line}` : `line ${thread.line}`;
      const at = thread.line ? lines : thread.subjectType === "FILE" ? "file" : "";
      const stands = [at, thread.isOutdated && !named && "outdated", el("span", { class: thread.isResolved ? "good" : "wait" }, thread.isResolved ? "resolved" : "open"),
        !(named && thread.comments.totalCount === 1) && plural(thread.comments.totalCount, "comment")].filter(Boolean);
      const first = found.find((c) => !c.deleted);
      const starts = first?.bodyHTML ? text(first.bodyHTML).textContent.trim().slice(0, 200) : "";
      summary.replaceChildren(...(named ? [el("span", { class: "path" }, filePath(thread.path))] : []),
        el("span", { class: "muted" }, stands.flatMap((s, i) => (i ? [", ", s] : [s]))),
        el("span", { class: "starts" }, named || !first ? starts : [el("b", {}, who(first.author)), " ", starts]));
      box.classList.toggle("done", thread.isResolved);
      const to = thread.isResolved ? "Unresolve" : "Resolve";
      resolve.textContent = reply?.text.value.trim() ? `Reply and ${to.toLowerCase()}` : to;
    };
    let reply = null;
    update();
    if (!thread.id) {
      box.append(el("p", { class: "muted small" }, "Reload the page to reply."));
      return box;
    }
    const answer = async (body) => {
      const made = await reply.post(`/api/thread/${thread.id}/reply`, { body });
      found.push(made);
      comments.append(said(made, Date.now(), { page, thread, deleted, quote, suggest }));
      thread.comments.totalCount += 1;
      update();
      refresh();
    };
    reply = composer("Reply", [["Reply", answer]], [resolve], page?.writing?.of(`reply ${thread.id}`), { suggest });
    reply.text.addEventListener("input", update);
    update();
    // What is written goes with it, as one tap.
    resolve.addEventListener("click", () => reply.sending(async () => {
      const body = reply.text.value.trim();
      if (body) {
        await answer(body);
        reply.clear();
      }
      await box.resolve(!thread.isResolved);
    }));
    box.resolve = async (resolved) => {
      const done = await send(`/api/thread/${thread.id}/resolve`, { resolved });
      thread.isResolved = done.isResolved;
      box.open = !thread.isResolved;
      update();
      refresh();
    };
    box.append(reply.element);
    return box;
  }

  /** Whether the window is as wide as a desktop's (DWEB-60). */
  const WIDE = "(min-width: 1000px)";
  const wide = () => Boolean(window.matchMedia?.(WIDE).matches);
  /** Whether the old and new code are side by side: chosen, and only where there is room. */
  const split = () => {
    try { return wide() && window.localStorage.getItem("detente:split") === "on"; } catch { return false; }
  };
  /** Whether what changed only in white space is shown as unchanged. */
  const spaceless = () => {
    try { return window.localStorage.getItem("detente:spaces") === "off"; } catch { return false; }
  };
  /** Puts the sides of the changes shown as is chosen and there is room for. */
  let lay = () => {};
  window.matchMedia?.(WIDE).addEventListener?.("change", () => lay());
  /** The new side of a line both sides have, beside it: a copy, so not read out twice. */
  const twin = (line, number) => {
    const cell = line.querySelector(".c").cloneNode(true);
    line.append(...[el("span", { class: "n" }, String(number)), el("span", { class: "s" }), cell].map((part) => {
      part.classList.add("twin");
      part.setAttribute("aria-hidden", "true");
      return part;
    }));
  };

  /**
   * A line of code. Its indent is kept in `--tabs` and `--spaces`, so the rest of a wrapped
   * line is set in from where its code starts. An empty line is a break, which is copied as one.
   */
  function code(text, found, carry, changed = []) {
    const cell = el("span", { class: "c" }, ...(text ? marked(highlight(text, found, carry), changed) : [el("br", {})]));
    const indent = /^[\t ]*/.exec(text)[0];
    const tabs = indent.split("\t").length - 1;
    if (tabs) cell.style.setProperty("--tabs", String(tabs));
    if (indent.length > tabs) cell.style.setProperty("--spaces", String(indent.length - tabs));
    // A first word that may be longer than the line stays on it, rather than leave the indent alone there.
    if (indent && /^\s*\S*/.exec(text)[0].length > 24) {
      let first = cell;
      while (first.firstChild) first = first.firstChild;
      const held = /^[\t ]*/.exec(first.textContent)[0];
      first.before(el("span", { class: "indent" }, held));
      first.textContent = first.textContent.slice(held.length);
    }
    if (UNSHOWN.test(text)) {
      const texts = [];
      for (const walk = document.createTreeWalker(cell, 4); walk.nextNode();) texts.push(walk.currentNode);
      for (const node of texts) node.replaceWith(...bared(node.data));
    }
    return cell;
  }

  /** Tells `diff`, which shows `lines`, whether they are set in by 4 spaces a level, which a phone draws narrower (DWEB-109). */
  function byFours(diff, lines) {
    const indents = lines.map((line) => /^ */.exec(line)[0].length).filter(Boolean);
    diff.classList.toggle("fours", indents.filter((n) => n % 4 === 2).length * 5 < indents.length);
  }

  /** How many file sections were made, to name each one's body. */
  let made_files = 0;
  /** What is said of a file viewed before its last change. */
  const CHANGED = "changed since viewed";
  /** Whether a changed file is there only now, or no more, or has another name (DWEB-142), and the color of that. */
  const FILE_IS = { added: ["good", "new"], removed: ["bad", "deleted"], renamed: ["muted", "renamed"] };
  /** What is said of a changed file: that, how many lines of it changed, and that a tool wrote it (DWEB-128). */
  function changesOf(file) {
    const [color, word] = FILE_IS[file.status] || [];
    return [word && el("span", { class: color }, word), (file.additions > 0 || file.deletions > 0) && counts(file),
      file.generated && el("span", { class: "muted" }, "generated")];
  }

  /**
   * The outdated threads the reader started or commented in: what to check again after a review
   * (DWEB-87). Null when there are none.
   */
  function ownThreads(page, now) {
    const all = page.pull.reviewThreads.nodes.filter((t) => t.isOutdated && wroteIn(page, t));
    if (!all.length) return null;
    const threads = [...all.filter((t) => !t.isResolved), ...all.filter((t) => t.isResolved)];
    const title = el("span", {});
    const boxes = new Map(threads.map((t) => [t, threadBox(t, now, page, () => {
      threads.splice(threads.indexOf(t), 1);
      const nodes = page.pull.reviewThreads.nodes;
      if (nodes.includes(t)) nodes.splice(nodes.indexOf(t), 1);
      if (!threads.length) element.remove();
      refresh();
    }, { named: true })]));
    const element = card(title, threads.some((t) => !t.isResolved), ...boxes.values());
    element.classList.add("own");
    const count = () => {
      const open = threads.filter((t) => !t.isResolved).length;
      title.textContent = `Your outdated threads (${open ? `${open} open` : `${threads.length} resolved`})`;
    };
    count();
    return { threads, element, count,
      /** The box of `t`, opened. */
      box(t) {
        element.open = true;
        boxes.get(t).open = true;
        return boxes.get(t);
      } };
  }

  /**
   * A file's section, whose rows are made when it is first near the screen or opened. The lines that are
   * `linked` to are shown as they changed.
   */
  function fileSection(file, threads, viewed, now, page, linked = null) {
    const boxes = new Map();
    const body = el("div", { class: "diff" });
    const lines = file.additions + file.deletions;
    let rows = file.patch ? parsePatch(file.patch) : [];
    const spaced = spacedIn(rows);
    if (spaced && spaceless()) rows = withoutSpaces(rows, spokenOf());
    /** Tells the rows on which something was said, or is being written, and those linked to. */
    function spokenOf() {
      const about = new Set([...threads.filter((t) => !t.isOutdated).map((t) => [t.diffSide, t.line]),
        ...(page.pending?.of(file.path) || []).flatMap((d) => [[d.side, d.line], [d.side, d.start_line]]),
        ...(page.writing?.names() || []).map((name) => name.split("\n")).filter(([path]) => path === file.path)
          .flatMap(([, side, start, line]) => [[side, start], [side, line]])].map(String));
      const named = ({ was, now }) => { const n = linked?.side === "LEFT" ? was : now; return linked && n >= linked.from && n <= linked.till; };
      return (row) => about.has(`LEFT,${row.was}`) || about.has(`RIGHT,${row.now}`) || named(row);
    }
    const picture = IMAGE.test(file.path);
    const head = page.head || page.pull.headRefOid;
    // The changes since a review end at the head as all changes do, so a line of the head has
    // the same number in both, and takes a comment where all changes show it too (DWEB-86).
    const inAll = page.whole?.get(file.path);
    const allLines = page.whole && headLinesOf(parsePatch(inAll?.patch || ""));
    /** The hunk of all changes `row` is in, or 0 where no comment can be on it. */
    const allHunk = (row) => {
      const line = row.kind === "-" ? null : allLines?.get(row.now);
      return line?.text === row.text ? line.hunk : 0;
    };
    const takes = (row) => !page.read || allHunk(row) > 0;
    // Those on a removed line are of the base's lines, whose numbers are others here.
    if (page.read) threads = threads.filter((t) => t.subjectType === "FILE" || (t.diffSide !== "LEFT" && rowOf(t, rows) >= 0));
    /** Puts the threads in the order they are read in: GitHub gives them as they were begun. Without a diff it is that of their lines. */
    const order = () => {
      const at = new Map(threads.map((t) => [t, rowOf(t, rows)]));
      threads.sort((a, b) => at.get(a) - at.get(b) || a.line - b.line);
    };
    order();
    byFours(body, rows.map((row) => row.text));
    const image = picture && !file.patch;
    /** Whether it can be shown whole. */
    const viewable = file.status !== "removed" && !image;
    let open = !viewed && !file.generated && (Boolean(file.patch) || image) && lines <= LARGE;
    const found = grammar(file.path);
    const raw = (path, ref) => `${page.api}/raw?path=${encodeURIComponent(path)}&ref=${ref}`;
    /** The file at `path` of commit `ref` on GitHub. */
    const onHub = (path, ref) => `${String(page.pull.url).replace(/\/pull\/\d+$/, "")}/blob/${ref}/${path.split("/").map(encodeURIComponent).join("/")}`;
    const blob = onHub(file.path, head);
    let source = null;
    /** The head's lines of the file, asked for once. */
    const headLines = () => {
      source = source || reach(raw(file.path, head)).then(async (answer) => {
        if (!answer.ok) throw new Error((await answer.json().catch(() => ({}))).error || `GitHub said ${answer.status}`);
        const text = await answer.text();
        if (text.includes("\0")) throw new Error("This file is not text.");
        return text.split("\n");
      }).catch((error) => {
        throw Object.assign(error, { github: blob });
      });
      source.catch(() => { source = null; });
      return source;
    };
    let made = false;
    const sideOf = (row) => (row.kind === "-" ? "LEFT" : "RIGHT");
    /** Which hunk row `j` is in: also of all changes, as a comment is on lines of one of those. */
    const hunk = (j) => `${rows.slice(0, j + 1).filter((r) => r.kind === "@").length} ${page.read ? allHunk(rows[j]) : ""}`;
    /** Widens the number column to fit `number`: it is as wide as the largest shown. */
    const widest = (number) => {
      const digits = String(number).length;
      if (digits > Number(body.style.getPropertyValue("--digits") || 0)) body.style.setProperty("--digits", String(digits));
    };
    /** How many unchanged lines are shown at a time. */
    const STEP = 20;
    /** How many Markdown files of a page are read to name the sections their changes are in. */
    const TITLED = 20;
    /**
     * The row standing for the head's lines from `from` that the diff leaves out: `count` of
     * them, or with null all to the end of the file. They are shown 20 at a time, after the
     * code above or before the code below, or all at once.
     */
    function gap(from, count, heading) {
      const status = el("span", { class: "small", role: "status" });
      const row = el("div", { class: "gap" });
      let [start, end] = [from, count === null ? null : from + count - 1];
      /** Shows the lines that `take` gives the first and last of, as `label` says, or an icon does for it. */
      const shower = (label, take, look) => {
        const button = el("button", { type: "button", class: look ? "show more" : "show", "aria-label": look && label, title: look && label, on: { click: () => act([...row.querySelectorAll("button")], status, async () => {
          const all = await headLines();
          // A last line break leaves an empty last entry, which is no line.
          const last = all.length - (all.at(-1) === "" ? 1 : 0);
          end = Math.min(end ?? last, last);
          const [a, b] = take(start, end);
          widest(b);
          const shown = [];
          for (let n = a; n <= b; n++) {
            const line = el("div", { class: "ln far" }, el("span", { class: "n" }, String(n)), el("span", { class: "s" }), code(all[n - 1] ?? "", found));
            tapped(line, () => refuse(line, "This line is too far from the changes shown to take comments."));
            both.set(line, ["", n]);
            if (beside) level(line);
            shown.push(line);
          }
          if (a === start) {
            row.before(...shown);
            start = b + 1;
          } else {
            row.after(...shown);
            end = a - 1;
          }
          draw();
        }) } }, look ? icon(look) : label);
        return button;
      };
      function draw() {
        const left = end === null ? null : end - start + 1;
        if (left === null) return row.replaceChildren(shower("More of the file", (s, e) => [s, Math.min(e, s + STEP - 1)]), status);
        if (left <= 0) return heading && heading.textContent !== "" ? row.replaceChildren(heading) : row.remove();
        return row.replaceChildren(...present([
          left > STEP && [shower(`${STEP} after`, (s) => [s, s + STEP - 1], "after"),
            count !== null && shower(`${STEP} before`, (s, e) => [e - STEP + 1, e], "before")],
          shower(plural(left, count === null ? "more line" : "unchanged line"), (s, e) => [s, e]), " ",
          heading && el("span", { class: "in" }, heading), status]));
      }
      draw();
      return row;
    }

    /** What opens the file to be changed at `line`, on the branch the pull request is from, where that can be done. */
    const edits = (line, ...label) => {
      const { pull } = page;
      const can = !page.read && viewable && file.patch && pull.viewerCanEditFiles && pull.state === "OPEN" && pull.headRef && pull.headRepository;
      const of = can && new URLSearchParams({ ref: pull.headRefName, path: file.path, edit: "1" });
      return can && el("a", { href: `/code/${pull.headRepository.nameWithOwner}?${of}${line ? `#L${line}` : ""}` }, ...label);
    };

    /** The lines picked by taps, with what can be done to them. */
    let picked = null;
    const unpick = () => {
      picked?.does.remove();
      for (const line of lineAt.values()) line.classList.remove("picked");
      picked = null;
      refusal?.remove();
      refusal = null;
    };
    /** `why` the line tapped takes no comment, under it. */
    let refusal = null;
    function refuse(line, why) {
      const again = refusal?.previousSibling === line;
      unpick();
      if (again) return;
      refusal = el("div", { class: "gap note", role: "status" }, why);
      line.after(refusal);
    }
    /** The same, of row `i`. */
    const refuseRow = (i) => refuse(lineAt.get(i), page.newest?.over() ? "New commits were pushed, so this takes no comments. Reload to comment."
      : !inAll ? "This file is not in the pull request's changes, so it takes no comments."
      : rows[i].kind === "-" ? "Removed lines take comments only under All changes."
        : "This line is not in the pull request's changes, so it takes no comments.");
    /** Calls `does` when `line` is tapped; text being selected is not a tap. */
    const tapped = (line, does) => {
      if (page.read && !page.whole) return;
      line.addEventListener("click", (event) => {
        if (!event.target.closest("button, a") && !String(window.getSelection?.() || "")) does();
      });
    };
    /**
     * A tap on row `i`: it joins the comment box open on its side of its hunk; else it is
     * picked, with Comment and Edit at its end, or with the line picked before it (same side,
     * same hunk) the lines between them are. A tap on the one line picked lets it go.
     */
    function tap(i) {
      if (!takes(rows[i]) || page.newest?.over()) return refuseRow(i);
      const side = sideOf(rows[i]);
      if (drafting(i)) return comment(i, lineAt.get(i));
      const alone = picked && picked.from === i && picked.to === i;
      const joins = picked && !alone && picked.side === side && hunk(picked.from) === hunk(i);
      const [from, to] = joins ? [Math.min(picked.from, i), Math.max(picked.to, i)] : [i, i];
      unpick();
      if (alone) return null;
      for (let j = from; j <= to; j++) if (sideOf(rows[j]) === side || rows[j].kind === " ") lineAt.get(j)?.classList.add("picked");
      const button = el("button", { type: "button", class: "primary", on: { click: () => {
        unpick();
        comment(from, lineAt.get(from));
        if (to !== from) comment(to, lineAt.get(to));
      } } }, from === to ? "Comment" : `Comment on ${body.querySelectorAll(".picked").length} lines`);
      const does = el("span", { class: "pick" }, side === "RIGHT" && edits(rows[from].now, "Edit"), button);
      lineAt.get(to).append(does);
      picked = { side, from, to, does };
      return null;
    }

    /** The index of the row of `line` on `side`, or -1. */
    const rowAt = (side, line) => rows.findIndex((r) => r.kind !== "@"
      && (side === "LEFT" ? r.kind !== "+" && r.was === line : r.kind !== "-" && r.now === line));
    /** The same, of a line that takes a comment here. */
    const spot = (side, line) => {
      const i = page.read && side === "LEFT" ? -1 : rowAt(side, line);
      return i >= 0 && takes(rows[i]) ? i : -1;
    };
    /** What the lines of `side` in rows `from` to `to` say. */
    const saying = (side, from, to) => rows.slice(from, to + 1).filter((r) => r.kind !== (side === "LEFT" ? "+" : "-")).map((r) => r.text).join("\n");
    const inHead = (from, to) => saying("RIGHT", from, to);
    /** Gives the head's lines `start` to `line`, for a suggestion to replace, where they are shown. */
    const replaced = (side, start, line) => {
      const [from, to] = [rowAt("RIGHT", start || line), rowAt("RIGHT", line)];
      return side !== "LEFT" && from >= 0 && to >= 0 && (() => inHead(from, to));
    };
    // A comment written on another commit is of this one when all its lines are still together and say the same.
    if (page.pending) {
      const stands = (d) => {
        const [from, to] = [spot(d.side, d.start_line || d.line), spot(d.side, d.line)];
        return from >= 0 && to >= 0 && hunk(from) === hunk(to) && saying(d.side, from, to) === d.text;
      };
      const moved = page.pending.of(file.path).filter((d) => page.pending.stale(d) && stands(d));
      for (const d of moved) d.commit = page.pull.headRefOid;
      if (moved.length) page.pending.keep();
    }

    /** The box of the thread the comment `posted` started, which is `at` a line or the file. */
    async function started(posted, at) {
      // Its thread is asked for, to reply to and resolve it; without it, a reload gives them.
      const found = await ask(`${page.api}/threads`).catch(() => []);
      const id = found.find((t) => t.comment === posted.id)?.id;
      const thread = { id, path: file.path, isResolved: false, comments: { totalCount: 1, nodes: [posted] }, ...at };
      threads.push(thread);
      order();
      page.pull.reviewThreads?.nodes.push(thread);
      return boxOf(thread, Date.now());
    }

    /** `thread`'s box, which is no longer counted once its last comment is deleted. */
    function boxOf(thread, now) {
      const box = threadBox(thread, now, page, () => {
        for (const list of [threads, page.pull.reviewThreads?.nodes || []]) {
          if (list.includes(thread)) list.splice(list.indexOf(thread), 1);
        }
        refresh();
      }, { suggest: !mixed(thread) && replaced(thread.diffSide, thread.startLine, thread.line) });
      boxes.set(thread, box);
      return box;
    }

    /** The open box commenting on the file as a whole, if any. */
    let onFile = null;
    function commentOnFile(quiet = false, more = "") {
      const add = (box) => {
        if (!more) return;
        box.value = [box.value, more].filter(Boolean).join("\n\n");
        page.writing.of([file.path, "FILE"].join("\n")).set(box.value);
      };
      if (onFile?.parentNode) {
        const box = onFile.querySelector("textarea");
        add(box);
        return box.focus();
      }
      const kept = page.writing.of([file.path, "FILE"].join("\n"));
      const cancel = () => {
        kept.set("");
        onFile.remove();
      };
      const write = composer("Comment on the file", [["Comment", async (text, post) => {
        await page.newest?.check();
        const posted = await post(`${page.api}/file`, { body: text, path: file.path, commit: page.pull.headRefOid });
        const box = await started(posted, { subjectType: "FILE" });
        onFile.replaceWith(box);
        box.querySelector("summary").focus();
        refresh();
      }]], [], kept, { cancel });
      onFile = el("div", { class: "thread" }, write.element);
      body.prepend(onFile);
      add(write.text);
      return quiet || write.text.focus();
    }

    /** The head's whole file, shown in place of the diff. */
    let whole = null;
    /** What is being read to be shown so, until the diff is asked for again. */
    let coming = null;
    /** Shows the diff again. */
    function changes() {
      coming = null;
      whole?.remove();
      whole = null;
      body.hidden = !open;
    }
    /**
     * Shows what `read` gives in place of the diff, over and under it the way back. A reader who closed the
     * file or went to its changes meanwhile is left there, and one who went on to another file is not taken back.
     */
    async function instead(read) {
      const mine = {};
      coming = mine;
      const made = await read();
      if (coming !== mine || !open) return;
      const back = () => el("div", { class: "buttons pad" }, el("button", { type: "button", on: { click: () => {
        changes();
        element.scrollIntoView({ block: "start" });
      } } }, "View changes"));
      made.prepend(back());
      made.append(back());
      whole = made;
      const [was, head] = [element, element.firstChild].map((e) => e.getBoundingClientRect());
      body.hidden = true;
      body.after(whole);
      if (head.bottom >= 0 && head.top <= window.innerHeight) element.scrollIntoView({ block: "start" });
      else hold(element, was);
    }
    /** The head's file, which is of markup, as it reads (DWEB-134). */
    async function readFile() {
      const at = repoShown();
      const { html } = await ask(`/api/repo/${at}/rendered?${new URLSearchParams({ path: file.path, ref: head })}`);
      return el("div", { class: "reads" }, el("div", { class: "pad readme" },
        placed(html, file.path, (path) => `/code/${at}?${new URLSearchParams({ ref: head, path })}`, (path) => raw(path, head))));
    }
    async function viewFile() {
      const all = await headLines();
      // A last line break leaves an empty last entry, which is no line.
      const last = all.length - (all.at(-1) === "" ? 1 : 0);
      const shown = Math.min(last, WHOLE);
      const added = new Set(rows.filter((r) => r.kind === "+").map((r) => r.now));
      const carry = {};
      const made = el("div", { class: "diff whole" },
        all.slice(0, shown).map((line, n) => el("div", { class: added.has(n + 1) ? "ln add" : "ln" },
          el("span", { class: "n" }, String(n + 1)), el("span", { class: "s" }), code(line, found, carry))),
        last > shown && el("div", { class: "gap note" }, outside(blob, `${plural(last - shown, "more line")} on GitHub`)));
      made.style.setProperty("--digits", String(String(shown).length));
      byFours(made, all);
      return made;
    }

    /** Whether the old and new code are side by side now. */
    let beside = false;
    /** The lines both have, each with its number in the old file, where that is known, and in the new one. */
    const both = new Map();
    /** Draws `line`, which both have, once or on each side. */
    function level(line) {
      const [was, now] = both.get(line);
      if (beside) twin(line, now);
      else for (const part of line.querySelectorAll(".twin")) part.remove();
      line.firstChild.textContent = String(beside ? was : now);
    }
    /** The runs of changed lines: in each those removed, and those added in their place. */
    function runs() {
      const all = [];
      rows.forEach((row, i) => {
        if (!"+-".includes(row.kind)) return;
        const before = rows[i - 1]?.kind;
        if (row.kind !== before && !(row.kind === "+" && before === "-")) all.push({ was: [], now: [] });
        all.at(-1)[row.kind === "-" ? "was" : "now"].push(lineAt.get(i));
      });
      return all;
    }
    /** `line` with the threads and boxes under it. */
    const along = (line) => {
      const all = [line];
      while (all.at(-1).nextElementSibling?.matches(".thread, .note")) all.push(all.at(-1).nextElementSibling);
      return all;
    };
    /**
     * Puts the old and new code side by side, or in one column again, as is chosen: each line removed in
     * a row with the one added in its place, which keeps them level. A file of one side is one column.
     */
    function arrange() {
      const to = split() && !["added", "removed"].includes(file.status);
      if (!made || beside === to) return;
      beside = to;
      for (const line of both.keys()) level(line);
      for (const { was, now } of runs()) {
        const lines = [...was, ...now];
        const place = el("div", {});
        (beside ? lines[0] : lines[0].parentNode).before(place);
        place.replaceWith(...(beside ? Array.from({ length: Math.max(was.length, now.length) }, (_, n) =>
          el("div", { class: "pair" }, present([was[n], now[n]]).flatMap(along))) : lines.flatMap(along)));
      }
      for (const pair of body.querySelectorAll(".pair:empty")) pair.remove();
    }

    /** What is said of a file that GitHub lists without its diff, as it is large: reading it shows the file anew (DWEB-139). */
    function unlisted(there) {
      const status = el("span", { class: "small", role: "status" });
      const load = el("button", { type: "button", on: { click: () => act([load], status, async () => {
        const { patch, head: at } = await ask(`${page.api}/patch?${new URLSearchParams({ path: file.path })}`);
        // What is said on its lines goes to the commit the page is of, where they can be others.
        if (at !== page.pull.headRefOid) {
          load.replaceWith(el("button", { type: "button", on: { click: () => page.reload() } }, "Reload"));
          return "New commits were pushed. Reload to see its changes.";
        }
        file.patch = patch;
        const anew = fileSection(file, threads, viewed, now, page);
        anew.grow();
        page.renew(anew);
        // The keys stay at the file.
        anew.element.querySelector("button").focus({ preventScroll: true });
      }) } }, "Load the diff");
      return ["GitHub lists this file without its changes: there are too many.", el("div", { class: "buttons" }, load, there, status)];
    }

    /** The rows, made as this is gone through, a few hundred at a time. */
    const rest = making();
    const make = () => { while (!rest.next().done); };
    /** Opens the file with the first of them, and adds the others by and by: the page goes on while those of a long one are made. */
    async function grow() {
      let { done } = rest.next();
      set(true, () => {});
      while (!done) {
        await new Promise((next) => { window.setTimeout(next); });
        const was = element.getBoundingClientRect();
        ({ done } = rest.next());
        hold(element, was);
      }
    }
    function* making() {
      const was = body.getBoundingClientRect();
      const under = new Map();
      const apart = [];
      for (const thread of threads) {
        const box = boxOf(thread, now);
        const row = rowOf(thread, rows);
        if (row < 0) apart.push(box);
        else under.set(row, [...(under.get(row) || []), box]);
      }
      for (const d of page.pending?.of(file.path) || []) {
        const row = page.pending.stale(d) ? -1 : spot(d.side, d.line);
        // Those on what is not shown here are under all changes.
        if (page.read && row < 0) continue;
        const box = draftBox(d, page, row >= 0 && replaced(d.side, d.start_line, d.line));
        if (row < 0) apart.push(box);
        else under.set(row, [...(under.get(row) || []), box]);
      }
      body.append(...apart);
      const images = () => {
        const side = (label, path, ref) => {
          const img = el("img", { alt: `${label}: ${path}`, loading: "lazy" });
          // A tap shows it at its own size.
          const link = el("a", { target: "_blank", rel: "noopener", title: "Open the picture" }, img);
          const figure = el("figure", {}, el("figcaption", { class: "small muted" }, label), link);
          img.addEventListener("load", () => figure.classList.toggle("wide", img.naturalWidth > Math.max(300, img.naturalHeight)));
          Promise.resolve(ref).then((ref) => {
            img.addEventListener("error", () => link.replaceWith(outside(onHub(path, ref), "View it on GitHub")));
            // The site shows an svg by itself as its text.
            link.href = /\.svg$/i.test(path) ? onHub(path, ref) : raw(path, ref);
            img.src = raw(path, ref);
          });
          return figure;
        };
        return el("div", { class: "images" },
          file.status !== "added" && side("Before", file.from || file.path, page.base()),
          file.status !== "removed" && side("After", file.path, head));
      };
      if (image) body.append(images());
      else if (picture) {
        // An image that is text (an svg) has a diff too: the pictures are made when asked for.
        let shown = null;
        const toggle = el("button", { type: "button", "aria-expanded": "false", on: { click: () => {
          shown = shown || images();
          const on = toggle.getAttribute("aria-expanded") !== "true";
          toggle.setAttribute("aria-expanded", String(on));
          toggle.textContent = on ? "Hide image" : "Show image";
          if (on) toggle.parentElement.after(shown);
          else shown.remove();
        } } }, "Show image");
        body.append(el("div", { class: "buttons pad" }, toggle));
      } else if (!file.patch) {
        const there = outside(file.status === "removed" ? page.pull.url : blob, "Open on GitHub");
        const why = lines ? "GitHub gives no diff: too many lines changed. " : "The file is empty or binary. ";
        body.append(el("div", { class: "gap note" },
          file.status === "renamed" && !lines ? "Renamed without changes." : lines && !page.read ? unlisted(there) : [why, there]));
      } else if (!rows.length) body.append(el("div", { class: "gap note" }, "Only whitespace changed."));
      widest(rows.reduce((most, r) => Math.max(most, r.now || 0, r.was || 0), 1));
      // What a line of the old file and of the new one are in the middle of (a comment, a
      // string), within a hunk: a line both have moves both on.
      const open = { old: {}, now: {} };
      const carried = (kind) => (kind === "-" ? open.old : open.now);
      const differ = wordsIn(rows);
      // What is selected is of the side it was begun on: the other's lines are between its own.
      body.addEventListener("pointerdown", ({ target }) => { body.dataset.side = target.closest(".twin, .pair > .add") ? "new" : "old"; });
      // What git writes of a hunk in Markdown is any line that starts with a letter: its section is named once the file is here.
      const prose = MARKDOWN.test(file.path);
      const titles = [];
      for (const [i, row] of rows.entries()) {
        if (row.kind === "@") {
          open.old = {};
          open.now = {};
          const hidden = file.status === "removed" ? 0 : row.skipped;
          if (prose) {
            const title = el("span", {});
            if (hidden) titles.push([row.after + hidden, title]);
            if (hidden) body.append(gap(row.after, hidden, title));
            else if (row.skipped) body.append(el("div", { class: "gap" }, plural(row.skipped, "unchanged line")));
          } else if (hidden) body.append(gap(row.after, hidden, row.text));
          else if (row.skipped || row.text) {
            const skipped = row.skipped > 0 && `${plural(row.skipped, "unchanged line")} `;
            body.append(el("div", { class: "gap" }, skipped, el("span", { class: skipped ? "after" : undefined }, row.text)));
          }
        } else {
          const kind = { "+": "ln add", "-": "ln del", " ": "ln" }[row.kind];
          const number = row.now || row.was;
          const cell = code(row.text, found, carried(row.kind), differ.get(i));
          if (row.cut) cell.append(el("span", { class: "cut" }, " no newline at end"));
          const line = el("div", { class: kind }, !takes(row) ? el("span", { class: "n" }, String(number)) :
            el("button", {
              class: "n", type: "button", "aria-label": `Comment on ${{ "+": "added ", "-": "removed " }[row.kind] || ""}line ${number}`,
              on: { click: () => (page.newest?.over() ? refuseRow(i) : comment(i, line)) },
            }, String(number)),
            // The button says it.
            el("span", { class: "s", "aria-hidden": takes(row) && "true" }, row.kind.trim()),
            cell);
          tapped(line, () => tap(i));
          if (row.kind === " ") open.old = { open: open.now.open };
          if (row.kind === " ") both.set(line, [row.was, row.now]);
          body.append(line);
          lineAt.set(i, line);
        }
        body.append(...(under.get(i) || []));
        if (i % 300 === 299) yield;
      }
      if (titles.length && (page.titled = (page.titled || 0) + 1) <= TITLED) {
        headLines().then((all) => {
          const sections = outline(file.path, all);
          for (const [line, title] of titles) title.textContent = sections.findLast((section) => section.line < line)?.name || "";
        }, () => { /* without them it reads as well */ });
      }
      made = true;
      arrange();
      // What follows the last hunk, of unknown length until it is read.
      const below = rows.reduce((most, r) => Math.max(most, r.now || 0), 0) + 1;
      if (below > 1 && !["added", "removed"].includes(file.status) && !rows.at(-1).cut) body.append(gap(below, null, ""));
      if (tick) {
        const status = el("span", { class: "small", role: "status" });
        marker.textContent = viewed ? "Mark not viewed" : "Mark viewed";
        marker.addEventListener("click", () => act([marker], status, async () => {
          await mark(!viewed, true);
          refresh();
        }));
        body.append(el("div", { class: "buttons pad" }, marker, status));
      }
      body.style.minHeight = "";
      body.classList.remove("pending");
      hold(body, was);
      // The boxes that were being written in open again with their text.
      const written = (page.read && !inAll ? [] : page.writing?.names() || []).map((name) => [name, page.writing.of(name)]).map(([name, kept]) => [name, kept.get(), kept.code, kept.sent]);
      for (const [name, text, code, sent] of written) {
        const [path, side, start, line] = name.split("\n");
        if (path === file.path && side === "FILE") {
          commentOnFile(true);
          continue;
        }
        if (path !== file.path) continue;
        const [from, to] = [spot(side, Number(start)), spot(side, Number(line))];
        const gone = from < 0 || to < 0;
        // Those numbers can be other lines now, after a push.
        // One kept before all its lines were has the first and the last.
        const other = !gone && ((code !== undefined && ![codeOf(from, to), `${rows[from].text}\n${rows[to].text}`].includes(code)) || hunk(from) !== hunk(to));
        // What has no place in these changes is kept, and is under all of them.
        if (page.read && (gone || other || drafting(from))) continue;
        if (gone || other || drafting(from)) {
          // Its lines are gone, or another's box is open on them: the text is not.
          const forget = () => page.writing.of(name).set("");
          page.writing.of(name, code).set(text);
          const at = start === line ? `line ${line}` : `lines ${start}-${line}`;
          const move = el("button", { type: "button", on: { click: () => {
            forget();
            box.remove();
            commentOnFile(false, text);
          } } }, "Comment on file");
          const box = leftOver(`Being written on ${at}, ${gone ? "which the changes no longer show" : other ? "which changed since" : "where another box is open"}${sent ? `. ${UNKNOWN}` : ""}`, text, forget, move);
          body.prepend(box);
          continue;
        }
        page.writing.of(name).set("");
        comment(from, lineAt.get(from), true);
        const d = to === from ? drafting(from) : comment(to, lineAt.get(to), true);
        d.fill(text, sent);
      }
    }

    const lineAt = new Map();
    /** What the lines of rows `from` to `to` on their side say, to tell whether they are still the same. */
    const codeOf = (from, to) => rows.slice(from, to + 1).filter((row) => row.kind !== (sideOf(rows[from]) === "LEFT" ? "+" : "-")).map((row) => row.text).join("\n");
    /** The open boxes, each commenting on lines `from` to `to` of `side` (row indexes). */
    const drafts = new Set();
    /** The one open on row `i`'s side of its hunk, if any. */
    const drafting = (i) => [...drafts].find((d) => d.holder.parentNode && d.side === sideOf(rows[i]) && hunk(d.from) === hunk(i));

    /**
     * A box under row `i`'s line to comment on it, starting a thread. With a box open on the
     * same side of the same hunk, the row is added to its lines instead. One open elsewhere
     * stays when something is written in it.
     */
    function comment(i, after, quiet = false) {
      const side = sideOf(rows[i]);
      const at = (r) => (side === "LEFT" ? r.was : r.now);
      const draft = drafting(i);
      if (draft) {
        const text = draft.kept().get();
        draft.kept().set("");
        draft.from = Math.min(draft.from, i);
        draft.to = Math.max(draft.to, i);
        draft.kept().set(text);
        const [start, end] = [draft.box.selectionStart, draft.box.selectionEnd];
        lineAt.get(draft.to).after(draft.holder);
        draft.label();
        // Moved, it is no longer what is written in.
        if (!quiet) {
          draft.box.focus();
          draft.box.setSelectionRange(start, end);
        }
        return draft;
      }
      for (const other of drafts) {
        if (other.kept().get()) continue;
        other.holder.remove();
        drafts.delete(other);
      }
      const d = { side, from: i, to: i };
      const lines = () => {
        const [start, end] = [at(rows[d.from]), at(rows[d.to])];
        return { line: end, start_line: start < end ? start : undefined };
      };
      // Kept under the lines it is on, which change as the range grows.
      d.kept = () => page.writing.of([file.path, side, at(rows[d.from]), at(rows[d.to])].join("\n"), codeOf(d.from, d.to));
      const kept = { get: () => d.kept().get(), set: (text) => d.kept().set(text), note: (sent) => d.kept().note(sent), get sent() { return d.kept().sent; }, follow: (f) => page.writing.follow(() => d.kept().name, f) };
      const cancel = () => {
        kept.set("");
        holder.remove();
      };
      const write = composer("Comment", [["Comment", async (body, post) => {
        await page.newest?.check();
        const { line, start_line } = lines();
        const commit = page.pull.headRefOid;
        const posted = await post(`${page.api}/line`, { body, path: file.path, line, start_line, side, commit });
        const box = await started(posted, { line, startLine: start_line, diffSide: side });
        holder.replaceWith(box);
        // The keys stay where the comment now is.
        box.querySelector("summary").focus();
        refresh();
      }], ["Add to review", async (body) => {
        await page.newest?.check();
        const made = page.pending.add({ path: file.path, side, body, text: saying(side, d.from, d.to), ...lines() });
        holder.replaceWith(draftBox(made, page, replaced(made.side, made.start_line, made.line)));
      }]], [], kept, { cancel, suggest: side === "RIGHT" && (() => inHead(d.from, d.to)) });
      // With a review under way, a comment most likely joins it.
      if (page.waits()) write.lead(write.buttons[1]);
      d.label = () => {
        const { line, start_line } = lines();
        const said = start_line ? `Comment on lines ${start_line}-${line}` : `Comment on line ${line}`;
        write.text.placeholder = said;
        write.text.setAttribute("aria-label", said);
      };
      d.label();
      d.fill = (text, sent) => {
        write.text.value = text;
        kept.set(text);
        if (sent) kept.note(sent);
        write.unsure();
      };
      const holder = el("div", { class: "thread" }, write.element);
      Object.assign(d, { holder, box: write.text });
      drafts.add(d);
      after.after(holder);
      if (!quiet) write.text.focus();
      return d;
    }

    // The same at the file's head, to leave one without reading to its end.
    const tick = !page.read && page.pull.id && el("button", { type: "button", class: "tick", "aria-label": "Viewed", "aria-pressed": String(viewed), on: { click: turn } }, icon("done"));
    /** Marks it viewed, or no longer, at its head, which says when that failed. */
    async function turn() {
      if (tick.disabled) return;
      tick.disabled = true;
      wrong.className = "bad";
      wrong.textContent = "";
      try {
        await mark(!viewed, true);
        refresh();
      } catch (error) {
        wrong.textContent = error.message;
      } finally {
        tick.disabled = false;
      }
    }
    const wrong = el("span", { class: "bad", role: "status" });
    const marker = el("button", { type: "button", class: "mark" });
    /** Marks the file viewed on GitHub, or not, closing one that is and opening one that no longer is. */
    async function mark(to, here = false) {
      if (to && page.moved) throw new Error("New commits were pushed: reload to mark what they changed.");
      await send("/api/viewed", { pull: page.pull.id, path: file.path, viewed: to, ...(to && { commit: page.tip || page.pull.headRefOid }) });
      marked(to, here);
    }
    /** Shows it as marked viewed, or not. */
    function marked(to, here = false) {
      viewed = to;
      page.viewed?.[viewed ? "add" : "delete"](file.path);
      page.stale?.delete(file.path);
      stale.remove();
      marker.textContent = viewed ? "Mark not viewed" : "Mark viewed";
      if (tick) tick.setAttribute("aria-pressed", String(viewed));
      if (!viewed) {
        if (here && !open) (made ? set : grow)(true);
        return;
      }
      const was = element.getBoundingClientRect();
      set(false);
      // Its end is where it was read to, unless the page was moved on from it since.
      if (here && was.bottom >= 0 && was.top <= window.innerHeight) element.scrollIntoView({ block: "start" });
      else hold(element, was);
    }
    const unresolved = el("span", { class: "wait" });
    // GitHub takes the mark of a file viewed away when it changes, and tells that apart.
    const isStale = () => !page.read && Boolean(page.stale?.has(file.path));
    const stale = el("span", { class: "wait" }, CHANGED);
    made_files += 1;
    body.id = `file-${made_files}`;
    const button = el("button", { "aria-expanded": String(open), "aria-controls": body.id, on: { click: () => (open || made ? set(!open) : grow()) } },
      el("span", { class: "path" }, file.from && [...filePath(file.from), " -> "], filePath(file.path)),
      el("span", { class: "facts small" }, unresolved, changesOf(file), isStale() && stale, hides(rows.filter((row) => "+ ".includes(row.kind)).map((row) => row.text)), wrong));
    // What else can be done to it is behind one button at its head, made as it is asked for.
    const more = el("div", { class: "sheet", hidden: true });
    const dots = (tick || inAll || viewable) && el("button", { type: "button", class: "dots", "aria-label": "More on this file", "aria-expanded": "false", on: { click: () => {
      if (more.hidden) more.replaceChildren(...others());
      more.hidden = !more.hidden;
      dots.setAttribute("aria-expanded", String(!more.hidden));
      if (!more.hidden) more.scrollIntoView?.({ block: "nearest" });
    } } }, icon("ellipsis"));
    const element = el("section", { class: "file" }, el("div", { class: "head" }, el("h3", {}, button), dots, tick, more), body);
    function others() {
      const does = (label, look, run) => el("button", { type: "button", on: { click: () => {
        dots.click();
        run();
      } } }, icon(look), label);
      const waiting = threads.filter((t) => !t.isResolved && t.id);
      const old = waiting.filter((t) => t.isOutdated).length;
      // Several are resolved together, then the page is read again. Those before one that fails are shown resolved.
      const settle = () => act([dots], wrong, async () => {
        for (const thread of waiting) await (boxes.get(thread) || boxOf(thread, now)).resolve(true);
        await page.reload();
      });
      return present([
        (!page.read || inAll) && does("Comment on file", "talk", () => {
          changes();
          set(true);
          element.scrollIntoView({ block: "start" });
          commentOnFile();
        }),
        viewable && (whole ? does("View changes", "file", changes) : [
          MARKUP.test(file.path) && does("Preview", "read", () => {
            set(true);
            act([dots], wrong, () => instead(readFile));
          }),
          does("View file", "file", () => {
            set(true);
            act([dots], wrong, () => instead(viewFile));
          })]),
        // At what changes first: where only lines are gone, at what is there now.
        edits(rows.slice(rows.findIndex((row) => "+-".includes(row.kind))).find((row) => row.now)?.now, icon("pencil"), "Edit"),
        !page.read && waiting.length > 1 && does(`Resolve all ${waiting.length} threads`, "done",
          () => sure(more, `Resolve all ${waiting.length} threads of this file${old ? `, ${old} of them outdated` : ""}?`, "Resolve", settle)),
      ]);
    }

    /** Its rows are made once it is near the screen: until then it is about their height. */
    function later() {
      if (made) return;
      body.style.minHeight = `${rows.length * 18}px`;
      body.classList.add("pending");
      near(element, () => open && make());
    }
    /** Opens the file, with its rows by `fill`, or closes it. */
    function set(to, fill = make) {
      open = to;
      if (open) fill();
      body.hidden = !open || Boolean(whole);
      if (whole) whole.hidden = !open;
      button.setAttribute("aria-expanded", String(open));
    }
    body.hidden = !open;
    if (open) later();
    const count = () => {
      const waiting = threads.filter((t) => !t.isResolved);
      const old = waiting.filter((t) => t.isOutdated).length;
      const open = waiting.length - old;
      unresolved.textContent = [open && plural(open, "open comment"), old && `${old} outdated`].filter(Boolean).join(", ");
    };
    count();
    return {
      file, threads, element, count, spaced,
      get viewed() { return viewed; },
      get stale() { return isStale(); },
      get isOpen() { return open; },
      marked, turn, arrange, grow,
      /** Makes its rows if it is open: whether that was still to be done. */
      settle() {
        const waited = open && !made;
        if (waited) make();
        return waited;
      },
      /** Opens it at its changes. */
      open() {
        changes();
        set(true);
      },
      unfold: () => set(true, later),
      close: () => set(false),
      box: (t) => boxes.get(t),
      /** The row of line `n` of the new file, or of the old one, its file opened, if the changes show it. */
      line(n, side = "RIGHT") {
        const i = rowAt(side, n);
        if (i < 0) return null;
        this.open();
        return lineAt.get(i);
      },
      /** It made anew with the lines `from` to `till` of `side`, where "Hide whitespace" can be what leaves them out. */
      showing: (side, from, till) => spaced && spaceless() && fileSection(file, threads, viewed, now, page, { side, from, till }),
      /** The rows whose code has `text`, which is in lower case. */
      having: (text) => rows.flatMap((row, i) => (row.kind !== "@" && row.text.toLowerCase().includes(text) ? [i] : [])),
      /** The line of row `i`, its file opened. */
      lineOf(i) {
        this.open();
        return lineAt.get(i);
      },
      /** Where on the screen `inside` is, a box or a row's line, or the file while that is not shown. */
      placeOf(inside) {
        const place = (typeof inside === "number" ? lineAt.get(inside) : inside)?.getBoundingClientRect();
        return place?.height ? place : element.getBoundingClientRect();
      },
      /** The first line shown below `top` on the screen, as `line` takes it. */
      lineBelow(top) {
        for (const [i, element] of lineAt) {
          if (element.getBoundingClientRect().bottom > top) return rows[i].now ? [rows[i].now] : [rows[i].was, "LEFT"];
        }
        return null;
      },
    };
  }

  /**
   * What changes height above the screen moves what is read, where the browser does not hold
   * it: `element` was at `was`.
   */
  function hold(element, was) {
    const grew = element.getBoundingClientRect().height - was.height;
    if (grew && was.bottom < 0 && !window.CSS?.supports?.("overflow-anchor", "auto")) window.scrollBy(0, grew);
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
  /** Does at once what waits for elements that are near the screen now: whether there was any. */
  function arrive() {
    const here = [...waiting].filter(([element]) => {
      const { top, bottom } = element.getBoundingClientRect();
      return element.isConnected && bottom > -1500 && top < window.innerHeight + 1500;
    });
    for (const [element, f] of here) {
      watcher.unobserve(element);
      waiting.delete(element);
      f();
    }
    return here.length > 0;
  }

  /**
   * Scrolls to `to`. The files near it get their rows first, as growing later they would move
   * it away. Those further off are left: making all of a large pull request's takes long.
   */
  function goTo(to, sections) {
    if (!to) return;
    to.scrollIntoView({ block: "start" });
    const close = sections.filter((s) => {
      const { top, bottom } = s.element.getBoundingClientRect();
      return bottom > -2000 && top < 2000;
    });
    if (close.filter((s) => s.settle()).length) to.scrollIntoView({ block: "start" });
  }

  /** `element`, to be scrolled to under the name of its file `s`, which stays at the top and may be of several lines. */
  function belowName(s, element) {
    element.style.scrollMarginTop = `calc(${s.element.firstChild.getBoundingClientRect().height + 4}px + env(safe-area-inset-top))`;
    return element;
  }

  /** Goes to the comment the address names, on the page shown. */
  let aim = () => {};
  window.addEventListener("hashchange", () => aim());
  /** Where the reader of the pull request shown is, to go back to when it is read again, or null. */
  let readerAt = () => null;
  /** Leaves the address of the page alone, so reading it again does not go to the comment again. */
  const aimed = () => window.history.replaceState(window.history.state, "", address());
  /** Opens all that `element` is folded in. */
  function unfolds(element) {
    for (let up = element.parentElement; up; up = up.parentElement) if (up.tagName === "DETAILS") up.open = true;
  }
  /** Shows the comment the address names, which `go` scrolls to, and gives whether it is on the page. */
  function reveal(go) {
    const element = document.getElementById(commentIn(location.hash).slice(1));
    if (!element) return false;
    unfolds(element);
    $("view").querySelector(".aimed")?.classList.remove("aimed");
    $("view").querySelector(".missed")?.remove();
    element.classList.add("aimed");
    // It is what was asked for: a hidden one is shown, and a long one whole.
    if (element.classList.contains("folded")) element.querySelector(".shows").click();
    element.querySelector(".clamp + button")?.click();
    aimed();
    go(element);
    return true;
  }
  /** Says `what` the address names is not on the page of `url`, which may show it on GitHub. */
  function missed(url, what = "comment") {
    const there = url + location.hash;
    aimed();
    $("view").querySelector(".missed")?.remove();
    $("view").prepend(el("p", { class: "pad small wait missed", role: "status" }, `The ${what} linked to is not shown here. `, outside(there, "Open on GitHub")));
    $("view").scrollIntoView({ block: "start" });
  }

  /** The row of `s` in a list of the files, which goes to it, with `facts` of it. */
  const toFile = (s, go, ...facts) => el("button", { type: "button", class: "to", on: { click: go } },
    el("span", { class: "path" }, filePath(s.file.path)), el("span", { class: "facts small" }, ...facts));

  /**
   * Goes to the changed file the address names, and to the lines of it that it names, where they
   * are shown (DWEB-88): gives whether the file is there.
   */
  async function toChange(sections, page) {
    const [, name, side, from, till = from] = CHANGE.exec(location.hash) || [];
    if (!name) return true;
    const isNamed = async ({ file }) => {
      const sum = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(file.path));
      return [...new Uint8Array(sum)].map((n) => n.toString(16).padStart(2, "0")).join("") === name;
    };
    const are = await Promise.all(sections.map(isNamed)).catch(() => []);
    const i = are.indexOf(true);
    if (i < 0) return false;
    aimed();
    // The first is what the line numbers may be far from: not all of a long range is looked for.
    const named = [side === "L" ? "LEFT" : "RIGHT", Number(from), Math.min(Number(till), Number(from) + 1000)];
    const linesOf = (s) => {
      const [side, from, till] = named;
      return Array.from({ length: till - from + 1 || 0 }, (_, k) => s.line(from + k, side)).filter(Boolean);
    };
    sections[i].open();
    let lines = linesOf(sections[i]);
    const anew = lines.length <= till - from && sections[i].showing(...named);
    const all = anew ? linesOf(anew) : [];
    if (all.length > lines.length) {
      lines = all;
      page.renew(anew);
    }
    for (const old of $("view").querySelectorAll(".ln.at")) old.classList.remove("at");
    for (const line of lines) line.classList.add("at");
    page.go(lines.length ? belowName(sections[i], lines[0]) : sections[i].element);
    return true;
  }

  /**
   * Which of `all` to go on from, by `step`: the `n`th, gone to last, while it is in sight, else what is
   * before that at the top of the screen. `placeOf` gives where one is.
   */
  function stepFrom(all, n, step, placeOf) {
    const { top, bottom } = n < 0 ? { top: Infinity } : placeOf(all[n]);
    if (bottom >= 0 && top <= window.innerHeight) return n;
    const below = all.findIndex((one) => placeOf(one).top > 8);
    return (below < 0 ? all.length : below) - (step > 0 ? 1 : 0);
  }

  /** Marks where `text`, in lower case, is in `line`, where the browser can without changing it. */
  function markFound(line, text) {
    const marks = window.CSS?.highlights;
    marks?.delete("found");
    if (!marks || !line) return;
    const parts = [];
    let all = "";
    for (const walk = document.createTreeWalker(line.querySelector(".c") || line, 4); walk.nextNode();) {
      parts.push([walk.currentNode, all.length]);
      all += walk.currentNode.data.toLowerCase();
    }
    const spot = (at) => {
      const [node, start] = parts.findLast((part) => part[1] <= at);
      return [node, Math.min(at - start, node.length)];
    };
    const found = [];
    for (let at = all.indexOf(text); at >= 0; at = all.indexOf(text, at + text.length)) {
      const range = document.createRange();
      range.setStart(...spot(at));
      range.setEnd(...spot(at + text.length));
      found.push(range);
    }
    marks.set("found", new window.Highlight(...found));
  }

  /** A `finder` in the `lines` of the one text that `element` shows, each of which `lineOf` gives by its index. */
  function finderIn(element, lines, lineOf, where, closed) {
    const all = [{ element, lineOf, settle: () => false, placeOf: (i) => lineOf(i).getBoundingClientRect(),
      having: (text) => lines.flatMap((line, i) => (line.toLowerCase().includes(text) ? [i] : [])) }];
    return finder(() => all, (go) => go(), where, closed);
  }

  /** The button that opens `find`, a `finder`. */
  const findButton = (find) => el("button", { type: "button", class: "look", "aria-label": `Find in ${find.where}`, title: `Find in ${find.where}`, on: { click: find.open } }, icon("search"));

  /**
   * Finds text in the changes shown, or in `where` else, of the files `sections` gives: a row in the bar's place that goes
   * through the lines with it, by `jump`, also those of files that are closed or not drawn yet (DWEB-110). `closed` is
   * called as it is put away.
   */
  function finder(sections, jump, where = "the changes", closed = () => {}) {
    let last = null;
    const wanted = () => input.value.toLowerCase();
    const all = () => (wanted() ? sections().flatMap((s) => s.having(wanted()).map((i) => ({ s, i }))) : []);
    const says = (found, n = -1) => {
      said.textContent = !wanted() ? "" : !found.length ? "None" : n < 0 ? plural(found.length, "line") : `${n + 1} of ${found.length}`;
      for (const button of [back, on]) button.disabled = !found.length;
    };
    const point = (line) => {
      $("view").querySelector(".ln.at, .log > .at")?.classList.remove("at");
      line?.classList.add("at");
      markFound(line, wanted());
    };
    const go = (step) => {
      const found = all();
      if (!found.length) return says(found);
      // The keyboard would be over what was found.
      if (window.matchMedia?.("(pointer: coarse)").matches) input.blur();
      const was = found.findIndex(({ s, i }) => s === last?.s && i === last.i);
      const n = (stepFrom(found, was, step, ({ s, i }) => s.placeOf(i)) + step + found.length) % found.length;
      last = found[n];
      const line = last.s.lineOf(last.i);
      // With some of what is before it.
      line.style.scrollMarginTop = "30vh";
      jump(() => goTo(line, sections()));
      point(line);
      return says(found, n);
    };
    const close = () => {
      element.hidden = true;
      point(null);
      closed();
    };
    /** Takes the bar's place, which one has at a time. */
    const shows = () => {
      for (const other of $("view").querySelectorAll(".finding")) other.hidden = true;
      if (!element.isConnected) $("view").append(element);
      element.hidden = false;
    };
    const input = el("input", { type: "search", placeholder: `Find in ${where}`, "aria-label": `Find in ${where}`, enterkeyhint: "search",
      autocapitalize: "off", autocorrect: "off", spellcheck: "false", on: { input: () => {
        last = null;
        says(all());
      }, keydown: (event) => {
        if (event.key === "Enter") go(event.shiftKey ? -1 : 1);
        else if (event.key === "Escape") close();
        else return;
        event.preventDefault();
      } } });
    const said = el("span", { class: "small muted", role: "status" });
    const does = (label, look, f) => el("button", { type: "button", "aria-label": label, title: label, on: { click: f } }, icon(look));
    const [back, on] = [does("Previous line found", "above", () => go(-1)), does("Next line found", "below", () => go(1))];
    const element = el("div", { class: "finding", role: "search", hidden: true }, input, said, back, on, does("Stop finding", "close", close));
    return { element, where,
      open() {
        shows();
        says(all());
        input.focus();
        input.select();
      },
      /** Goes on from `line` to the next that has `text`. */
      from(line, text) {
        shows();
        input.value = text;
        last = all().find(({ s, i }) => s.element.contains(line) && s.lineOf(i) === line);
        go(1);
      } };
  }

  /** The finder of the pull request or the file shown. */
  let finding = null;

  /** The word selected in a line of code, and that line. */
  function wordSelected() {
    const selection = window.getSelection();
    const word = String(selection).trim();
    const line = selection.anchorNode?.parentElement?.closest(".ln > .c")?.parentElement;
    return line && /^\S{2,100}$/.test(word) && /[\p{L}\p{N}]/u.test(word) ? { word, line } : null;
  }

  /** In the bar's place while a word is selected in code: where to find it (DWEB-135). */
  function offerToFind() {
    const element = el("div", { class: "seeks", role: "group", "aria-label": "The selected word", hidden: true });
    let hiding;
    document.addEventListener("selectionchange", () => {
      window.clearTimeout(hiding);
      const selected = wordSelected();
      if (!selected) {
        // The tap on one of its buttons can take the selection away first.
        hiding = window.setTimeout(() => { element.hidden = true; }, 300);
        return;
      }
      const { word, line } = selected;
      element.replaceChildren(...present([el("span", {}, "Find ", el("b", {}, word)),
        finding && el("button", { type: "button", on: { click: () => {
          window.getSelection().removeAllRanges();
          element.hidden = true;
          finding.from(line, word);
        } } }, `In ${finding.where}`),
        el("a", { class: "button", href: finds(repoShown(), word) }, "In the code")]));
      element.hidden = false;
    });
    document.body.append(element);
  }

  const lastIn = (thread) => thread.comments.nodes.findLast((c) => !c.deleted);
  /** The threads gone to from the bar, each by its id with the id of its last comment then: one with a newer waits again. */
  const goneTo = new Map();
  const wasGoneTo = (thread) => goneTo.has(thread.id) && goneTo.get(thread.id) === lastIn(thread)?.id;

  /** The buttons going to the open comments and the files, either way, and to the review. */
  function bar(sections, review, page, index, range = null, own = null) {
    // An outdated thread is on code that is gone: it is told apart, and not gone to, but for
    // the reader's own where those are listed.
    const threads = () => [...(own?.threads || []).map((thread) => ({ thread })),
      ...sections.flatMap((s) => s.threads.filter((t) => !t.isOutdated).map((thread) => ({ s, thread })))];
    const open = () => threads().filter(({ thread }) => !thread.isResolved);
    const files = () => sections.filter((s) => !s.viewed);
    /** Those that were written by hand, or all when none of `of` was. */
    const written = (all, of = sections) => (of.some((s) => !s.file.generated) ? all.filter((s) => !s.file.generated) : all);
    // Those the Files card lists, by words of their path and by owner: the steps go through these alone.
    let listing = new Set(sections);
    const among = (all) => written(all.filter((s) => listing.has(s)), [...listing]);
    const topOf = (s) => s.element.getBoundingClientRect().top;
    // The file gone to or marked last, and where on the screen it was then.
    let gone = null;
    const stay = (s) => { gone = { s, top: topOf(s) }; };
    /** The file gone to last, until the page is scrolled on from it. */
    const still = () => (gone && Math.abs(topOf(gone.s) - gone.top) < 2 ? gone.s : null);
    /** Where the files are gone on from: the top of the screen, or the one gone to where the end of the page keeps it from there. */
    const from = () => (still() ? Math.max(0, gone.top) : 0);
    const go = (s, to) => {
      page.jump(() => {
        s.open();
        goTo(to(), sections);
      });
      stay(s);
    };
    let last;
    // Those that wait for the reader are gone to first, each once.
    const first = () => open().filter(({ thread }) => forReader(page, thread) && !wasGoneTo(thread));
    const nextComment = (step = 1) => {
      const waiting = step > 0 ? first() : [];
      // From the one gone to last also when it was resolved since.
      const all = waiting.length ? waiting : threads();
      const placeOf = ({ s, thread }) => (s ? s.placeOf(s.box(thread)) : own.box(thread).getBoundingClientRect());
      let n = stepFrom(all, all.findIndex((o) => o.thread === last), step, placeOf);
      do n = (n + step + all.length) % all.length; while (all[n].thread.isResolved);
      const { s, thread } = all[n];
      last = thread;
      goneTo.set(thread.id, lastIn(thread)?.id);
      if (!s) page.go(own.box(thread));
      else go(s, () => belowName(s, s.box(thread)));
      count();
    };
    const nextFile = () => {
      // The first below the one at the top of the screen, else around to the first.
      const [left, top] = [among(files()), from()];
      const all = left.length ? left : among(sections);
      const next = all.find((s) => topOf(s) > top + 8) || all[0];
      go(next, () => next.element);
    };
    const lastFile = () => {
      // Those above were mostly viewed on the way down, so it goes to them too. From within a
      // file it goes to its start.
      const top = from();
      const all = among(sections);
      const above = all.findLast((s) => topOf(s) < top - 8) || all.at(-1);
      go(above, () => above.element);
    };
    /**
     * Marks the one of `all` that is read viewed, or no longer, or goes to the first while none is. One a
     * tool wrote is read when it was gone to or is open.
     */
    const turn = (all) => {
      const s = all.includes(still()) ? gone.s : all.filter((s) => s.isOpen || written([s]).length).find(({ element }) => {
        const { top, bottom } = element.getBoundingClientRect();
        return bottom > 80 && top < window.innerHeight / 2;
      });
      if (s) s.turn().then(() => stay(s));
      else nextFile();
    };
    const toReview = () => page.go(review);
    /** Two buttons in one, going back and on through what `name` says, with how many there are. */
    const ways = (name, one, back, on) => {
      const [label, count] = [el("span", {}), el("b", {})];
      const before = el("button", { type: "button", "aria-label": `Previous ${one}`, on: { click: back } }, icon("above"));
      const after = el("button", { type: "button", on: { click: on } }, el("span", {}, label, " ", count), icon("below"));
      const element = el("div", { class: "ways", role: "group", "aria-label": name }, before, after);
      return { element, says: (n, next, none, called = name) => {
        label.textContent = called;
        count.textContent = n;
        after.setAttribute("aria-label", `Next ${next} (${n})`);
        element.hidden = none;
      } };
    };
    const comment = ways("Threads", "open thread", () => nextComment(-1), () => nextComment());
    /** Says how many threads the next step goes through: those that wait for the reader, or all. */
    const count = () => {
      const [waiting, all] = [first().length, open().length];
      if (waiting) comment.says(waiting, "thread that waits for you", false, "For you");
      else comment.says(all, "open thread", !all);
    };
    const file = ways("Files", "file", lastFile, nextFile);
    const { pull } = page;
    const merging = () => pull.viewerDidAuthor && pull.state === "OPEN" && may(pull, "WRITE") && !page.pending.ready.length;
    const toMerge = () => page.go($("view").querySelector("#merge"));
    const reviewing = el("button", { on: { click: () => (merging() ? toMerge() : toReview()) } });
    // Without threads to go to, the file being read is marked from here, or gone to when none is yet.
    const viewing = el("button", { type: "button", "aria-label": "Mark the file on the screen viewed", on: { click: () => turn(files()) } }, icon("done"), "Viewed");
    // The files, to see how far along the review is and to go to any of them.
    const status = el("span", { class: "small", role: "status" });
    const summary = el("summary", {});
    const all = el("div", {});
    const fold = el("button", { type: "button", on: { click: () => {
      const close = sections.some((s) => s.isOpen);
      for (const s of sections) (close ? s.close : s.unfold)();
      refresh();
    } } });
    /** Marks `some` viewed on GitHub, or not, many in a request, and keeps which were marked so that it can be undone. */
    const markThem = async (some, to) => {
      if (to && page.moved) throw new Error("New commits were pushed: reload to mark what they changed.");
      const done = [];
      try {
        for (let i = 0; i < some.length; i += MARKED_AT_ONCE) {
          const part = some.slice(i, i + MARKED_AT_ONCE);
          if (some.length > MARKED_AT_ONCE) status.textContent = `${i} of ${some.length}...`;
          const { marked, error } = await send("/api/viewed/all", {
            pull: pull.id, paths: part.map((s) => s.file.path), viewed: to, ...(to && { commit: page.tip || pull.headRefOid }),
          });
          for (const s of part.filter((s) => marked.includes(s.file.path))) {
            s.marked(to);
            done.push(s.file.path);
          }
          if (error) throw new Error(error);
        }
      } finally {
        page.marked = to ? done : page.marked.filter((path) => !done.includes(path));
      }
      return `${plural(done.length, "file")} marked ${to ? "viewed" : "not viewed"}.`;
    };
    /** Those of the files listed that are not viewed. */
    const unmarked = () => files().filter((s) => listing.has(s));
    /** Those marked together last that still are viewed. */
    const undone = () => sections.filter((s) => s.viewed && page.marked?.includes(s.file.path));
    const markAll = el("button", { type: "button", on: { click: () => act([markAll], status, () => markThem(unmarked(), true)).then(() => refresh()) } });
    const unmark = el("button", { type: "button", class: "plain", on: { click: () => act([unmark], status, () => markThem(undone(), false)).then(() => refresh()) } }, "Undo");
    // Beside the files it stays open, where there is room for it.
    const was = index.querySelector("details")?.open ?? wide();
    const wanted = el("input", { type: "search", placeholder: "Find a file", "aria-label": "Find a file", hidden: sections.length <= 10,
      autocapitalize: "off", autocorrect: "off", spellcheck: "false", on: { input: () => relist(), keydown: (event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        all.firstElementChild?.click();
      } } });
    // More of the files being read makes this anew.
    wanted.value = index.querySelector("input")?.value || "";
    const NOBODY = "(none)";
    const owned = el("select", { "aria-label": "Files of an owner", hidden: true, on: { change: () => {
      page.owner = owned.value;
      relist();
    } } });
    /** Offers the files of each of the code owners, where they do not all have the same. */
    const byOwner = () => {
      const files = new Map();
      for (const { file } of sections) {
        const own = page.owners(file.path);
        for (const name of own.length ? own : [NOBODY]) files.set(name, (files.get(name) || 0) + 1);
      }
      const mine = `@${page.reader}`.toLowerCase();
      const order = (name) => (name.toLowerCase() === mine ? 0 : name === NOBODY ? 2 : 1);
      const names = [...files.keys()].sort((a, b) => order(a) - order(b) || a.localeCompare(b));
      if (!names.includes(page.owner)) page.owner = "";
      owned.replaceChildren(el("option", { value: "" }, "Every owner"), ...names.map((name) =>
        el("option", { value: name, selected: name === page.owner }, `${name === NOBODY ? "No owner" : order(name) ? name : "You"} (${files.get(name)})`)));
      owned.hidden = names.length < 2 && !names.some((name) => files.get(name) < sections.length);
    };
    index.replaceChildren(el("details", { class: "card files", open: was }, summary,
      el("div", { class: "body" }, el("div", { class: "buttons" }, !range && pull.id && [markAll, unmark], fold, status), wanted, owned, all)));
    const drawIndex = () => {
      if (page.owners) byOwner();
      summary.textContent = `Files (${sections.length})${range ? "" : `, ${sections.length - files().length} viewed`}`;
      fold.textContent = sections.some((s) => s.isOpen) ? "Collapse all" : "Expand all";
      const words = wanted.value.toLowerCase().split(/\s+/).filter(Boolean);
      const theirs = (path) => {
        const own = page.owners(path);
        return page.owner === NOBODY ? !own.length : own.includes(page.owner);
      };
      const shown = sections.filter(({ file }) => words.every((word) => file.path.toLowerCase().includes(word)) && (!page.owner || theirs(file.path)));
      listing = new Set(shown.length ? shown : sections);
      const left = shown.filter((s) => !s.viewed).length;
      markAll.textContent = shown.length < sections.length ? `Mark ${left ? left + " " : ""}listed viewed` : "Mark all viewed";
      markAll.disabled = !left;
      unmark.hidden = !undone().length;
      all.replaceChildren(...shown.map((s) => {
        const waiting = s.threads.filter((t) => !t.isResolved && !t.isOutdated).length;
        return toFile(s, () => go(s, () => s.element), waiting > 0 && el("span", { class: "wait" }, `${waiting} open`), changesOf(s.file),
          s.viewed && el("span", { class: "good" }, "viewed"), s.stale && el("span", { class: "wait" }, CHANGED));
      }));
      entries = new Map(shown.map((s, i) => [s, all.children[i]]));
      current = null;
      here();
      if (!shown.length && words.length) all.append(el("p", { class: "small muted" }, "No changed file is named so."));
    };
    /** Draws the list anew when what it is of was changed, which the bar counts too. */
    const relist = () => {
      drawIndex();
      counted();
    };
    // The entry of each file listed, and the one of the file on the screen, which is marked where the list is beside the files.
    let entries = new Map();
    let current = null;
    const here = () => {
      const reads = wide() && index.querySelector("details")?.open;
      // The last that starts above the upper third of the screen. They are in their order, so half of those left are passed over each time.
      let [from, to] = [0, reads ? sections.length : 0];
      while (from < to) {
        const mid = (from + to) >> 1;
        if (topOf(sections[mid]) < window.innerHeight / 3) from = mid + 1;
        else to = mid;
      }
      const entry = entries.get(sections[from - 1]) || null;
      if (entry === current) return;
      current?.removeAttribute("aria-current");
      current = entry;
      if (!entry) return;
      entry.setAttribute("aria-current", "true");
      // The list scrolls by itself, and the page stays.
      const [is, box] = [entry.getBoundingClientRect(), index.getBoundingClientRect()];
      if (is.top < box.top || is.bottom > box.bottom) index.scrollTop += is.top - box.top - box.height / 2;
    };
    let soon = false;
    const scrolled = () => {
      if (soon) return;
      soon = true;
      window.requestAnimationFrame(() => {
        soon = false;
        here();
      });
    };
    page.go = (to) => page.jump(() => goTo(to, sections));
    page.nextThread = async () => {
      if (open().length) nextComment();
      // The changes shown can have none of them.
      else if (range) {
        await page.all();
        if (page.threads().length) page.nextThread();
      }
    };
    page.threads = () => open().map(({ thread }) => thread);
    page.range = range;
    /** Goes to `line` of `path`, and gives whether the changes show it. */
    page.toLine = (path, line) => {
      // The lines of an older commit are others.
      const s = (!range || range.to === page.pull.headRefOid) && sections.find((s) => s.file.path === path);
      const row = s?.element.isConnected && s.line(line);
      if (row) page.go(belowName(s, row));
      return Boolean(row);
    };
    page.count = () => drawIndex();
    /** Says in the bar how many of the files listed are not viewed. */
    const counted = () => file.says(among(files()).length, "file not viewed", !sections.length);
    refresh = () => {
      drawIndex();
      page.glance?.();
      page.hideable?.();
      page.tallies = page.tallies.filter(({ element }) => element.isConnected);
      for (const { says } of page.tallies) says();
      const [comments, unviewed] = [open().length, written(files()).length];
      for (const s of sections) s.count();
      own?.count();
      count();
      counted();
      viewing.hidden = comments > 0 || !unviewed || Boolean(range) || !pull.id;
      page.led();
    };
    /** Says what the bar's button leads to: on one's own pull request to merging it, unless comments wait to be sent. */
    page.led = () => {
      const pending = page.pending.ready.length;
      const does = merging() ? "Merge" : judged(pull) ? "Review" : "Comment";
      reviewing.replaceChildren(pending ? el("span", {}, `${does} `, el("b", {}, pending)) : does);
    };
    refresh();
    // The rest of the page, a tap away from anywhere in it.
    const said = el("span", { class: "small", role: "status" });
    const places = [];
    /** A button to `where`, there while `is` gives something. */
    const to = (label, look, where, is = where) => {
      const button = el("button", { type: "button", on: { click: () => {
        unfold(false);
        page.go(where());
      } } }, icon(look), label);
      places.push([button, is]);
      return button;
    };
    const share = el("button", { type: "button", on: { click: () => act([share], said, () => shareLink(location.href)) } }, icon("share"), "Share");
    const finds = el("button", { type: "button", on: { click: () => {
      unfold(false);
      page.finder.open();
    } } }, icon("search"), "Find in the changes");
    places.push([finds, () => sections.length > 0]);
    const sheet = el("div", { class: "sheet", hidden: true },
      to("Top", "up", () => $("view")), to("Conversation", "talk", () => unfolded("Conversation", "Activity"), () => cardOf("Conversation", "Activity")),
      to("Checks", "done", () => unfolded("Checks"), () => cardOf("Checks")), to("Commits", "commit", () => unfolded("Commits"), () => cardOf("Commits")),
      to("Files", "file", () => {
        index.querySelector("details").open = true;
        return index;
      }, () => sections.length > 0), finds, to("Stack", "stack", () => page.stack && $("view").querySelector("#stack > *")),
      // The one of these that the bar has not.
      to("Comment", "talk", () => review, merging), to("Merge", "pulls", () => $("view").querySelector("#merge"), () => !merging()), share,
      el("button", { type: "button", on: { click: () => page.reload() } }, icon("refresh"), "Refresh"),
      page.pull.url && outside(page.pull.url, icon("github"), "GitHub"),
      // Where there can be a desktop: the app's link to it is `detente://pr/OWNER/NAME/N`.
      page.pull.url && el("a", { class: "wide-only", href: `detente:/${location.pathname}` }, icon("side"), "Desktop app"), said);
    const more = el("button", { "aria-expanded": "false", "aria-label": "More places in the page", on: { click: () => unfold(sheet.hidden) } }, "More");
    const unfold = (on) => {
      for (const [button, is] of places) button.hidden = !is();
      sheet.hidden = !on;
      more.setAttribute("aria-expanded", String(on));
    };
    $("bar").replaceChildren(comment.element, file.element, viewing, reviewing, more, page.back, sheet);
    $("bar").hidden = false;

    // With a keyboard: j and k go through the files as the bar's buttons do, n and p the open
    // threads, v marks the file on the screen as viewed, or not.
    unkey();
    const keyed = (event) => {
      const typing = event.target.closest?.("input, textarea, select, [contenteditable]");
      if (typing || event.ctrlKey || event.metaKey || event.altKey || !sections.length) return;
      if (event.key === "Escape" && !sheet.hidden) {
        unfold(false);
        more.focus();
        return;
      }
      if (event.key === "/") page.finder.open();
      else if (event.key === "j") nextFile();
      else if (event.key === "k") lastFile();
      else if (event.key === "n" && open().length) nextComment();
      else if (event.key === "p" && open().length) nextComment(-1);
      else if (event.key === "v" && !range && page.pull.id) turn(sections);
      else return;
      event.preventDefault();
    };
    document.addEventListener("keydown", keyed);
    window.addEventListener("scroll", scrolled, { passive: true });
    unkey = () => {
      document.removeEventListener("keydown", keyed);
      window.removeEventListener("scroll", scrolled);
    };
  }
  /** The most files the server marks for one request. */
  const MARKED_AT_ONCE = 25;

  /** Stops the keys of the page shown before. */
  let unkey = () => {};

  /**
   * The pull requests the reader was done with in this tab of late, `name` now among them, by name: GitHub's
   * search lists each as waiting for a while after.
   */
  function doneOfLate(name) {
    let done = {};
    try { done = JSON.parse(window.sessionStorage.getItem("reviewed")) || {}; } catch { /* none was kept */ }
    done = Object.fromEntries([...Object.entries(done).filter(([, at]) => Date.now() - at < 10 * 60_000), [name, Date.now()]]);
    try { window.sessionStorage.setItem("reviewed", JSON.stringify(done)); } catch { /* the one shown is known */ }
    return done;
  }

  /**
   * Offers in `holder`, once it is known, the next of the pull requests that wait for the reader's review,
   * when they are done with the one shown (DWEB-127).
   */
  async function goOn(page, holder) {
    const nameOf = (repo, number) => `${repo}#${number}`.toLowerCase();
    const done = doneOfLate(nameOf(repoShown(), page.pull.number));
    const { found } = await ask(`/api/search?${new URLSearchParams({ q: `${WAITING}${page.user}` })}`).catch(() => ({}));
    const all = (found?.nodes || []).filter((p) => p?.number);
    const left = all.filter((p) => !(nameOf(p.repository.nameWithOwner, p.number) in done));
    if (!left.length) return;
    const next = left.find((p) => !p.isDraft) || left[0];
    const count = found.issueCount - (all.length - left.length);
    const at = next.repository.nameWithOwner;
    const near = at.toLowerCase() === repoShown().toLowerCase();
    holder.replaceChildren(el("a", { class: "button next", href: `/pr/${at}/${next.number}` },
      el("span", {}, `Next: ${near ? "" : at}#${next.number} `, titled(next.title), count > 1 && el("span", { class: "muted" }, ` (${count} left)`))));
  }

  /** Whether its reader can approve the pull request or request changes: GitHub takes neither on one's own, or once it is merged. */
  const judged = (pull) => !pull.viewerDidAuthor && pull.state !== "MERGED";

  /** The box to comment on the whole pull request, approve it, or request changes. */
  function reviewForm(page) {
    const { api, pull, pending } = page;
    const did = (said) => el("p", { class: "small" }, said);
    const posted = el("div", {});
    const onward = el("div", { class: "onward" });
    /** Says what was sent, and what there is to go on to. */
    const told = (said) => {
      posted.append(did(said));
      goOn(page, onward);
    };
    if (page.said) told(page.said);
    const awaits = el("span", {});
    // One begun on GitHub goes with what is sent here: GitHub takes no second beside it.
    const begun = () => (pull.reviews?.nodes || []).find((r) => r.state === "PENDING");
    const discard = el("button", { type: "button", class: "plain", on: { click: () => {
      const { id } = begun();
      const said = (pull.reviewThreads?.nodes || []).flatMap((t) => t.comments.nodes).filter((c) => c.commentState === "PENDING").length;
      sure(waiting, `Discard the review you began on GitHub${said ? ` and its ${plural(said, "comment")}` : ""}?`, "Discard", () => act([discard], write.status, async () => {
        await send(`${api}/act`, { action: "discard_review", id });
        await page.reload();
      }));
    } } }, "Discard it");
    const waiting = el("p", { class: "small wait" }, awaits, " ", discard);
    const waits = () => pending.ready.length > 0 || Boolean(begun());
    // What waits, the first few in sight: each leads to its place, with what it says or why it is not sent (DWEB-141).
    const [listed, others, more] = [el("ul", { class: "drafts" }), el("ul", { class: "drafts" }), el("summary", {})];
    const rest = el("details", { class: "quiet" }, more, others);
    const row = (on, go, not, says) => el("li", {}, el("button", { type: "button", on: { click: go } },
      on, not && el("span", { class: "wait" }, ` ${not}`), says && el("span", { class: "muted" }, ` ${says}`)));
    const count = () => {
      const [ready, old] = [pending.ready.length, pending.all.length - pending.ready.length];
      const begunHere = page.writing.names().map((name) => writtenAt(page, name)).filter((at) => at?.on);
      awaits.textContent = [
        ready ? `${plural(ready, "pending comment")} will be sent with it.` : "",
        begun() ? "The review you began on GitHub will be sent with it." : "",
        old ? `${plural(old, "comment")} written on an older commit will not be sent.` : "",
        begunHere.length ? `${plural(begunHere.length, "comment")} you have not finished will not be sent.` : "",
      ].filter(Boolean).join(" ");
      waiting.hidden = !awaits.textContent;
      discard.hidden = !begun();
      const rows = [
        ...begunHere.map(({ what, on, go }) => row(on, go, what ? "reply not finished" : "not finished")),
        ...pending.all.map((d) => row(spotIn(baseName(d.path), d.start_line, d.line), () => page.toComment(d.path, d.side, d.line),
          pending.stale(d) && "older commit", draftEdit(page, d).get() || d.body)),
      ];
      listed.replaceChildren(...rows.slice(0, 5));
      others.replaceChildren(...rows.slice(5));
      rest.hidden = rows.length <= 5;
      more.textContent = `${rows.length - 5} more`;
      turn();
    };
    const review = (event) => async (body, post) => {
      const sent = pending.ready;
      const comments = sent.map((d) => {
        const { path, line, side, start_line } = d;
        const body = draftEdit(page, d).get().trim();
        if (!body) throw new Error(`The pending comment on ${path}, line ${line} is empty: write it or remove it.`);
        return { path, line, side, start_line, body };
      });
      const done = await post(`${api}/review`, { event, body, commit: pull.headRefOid, comments }, { event, ids: sent.map((d) => d.id) });
      const said = { APPROVED: "You approved this.", CHANGES_REQUESTED: "You requested changes.", COMMENTED: "You reviewed this." }[done.state] || done.state;
      if (comments.length || begun()) {
        // One added while they were sent waits for the next review.
        for (const d of sent) draftEdit(page, d).clear();
        pending.clear(sent);
        // The page read again has a box of its own, which starts with what is kept.
        write.clear();
        await page.reload(said);
        // It could not be read again.
        if (posted.isConnected) told(said);
      } else {
        told(said);
        await page.changed();
      }
    };
    const write = composer("Comment", [
      ["Comment", async (body, post) => {
        if (waits()) return review("COMMENT")(body, post);
        return posted.append(said(await post(`${api}/comment`, { body }), Date.now(), { page }));
      }, waits],
      !pull.viewerDidAuthor && ["Approve", review("APPROVE"), true, "good"],
      !pull.viewerDidAuthor && ["Request changes", review("REQUEST_CHANGES"), false, "bad"],
    ].filter(Boolean), [], page.writing.of("review"));
    page.quote = write.quote;
    const [comment, ...verdicts] = write.buttons;
    /** Offers what there is to do: a merged pull request is commented on, and alone "Comment" waits for the text. */
    function turn() {
      const open = judged(pull);
      for (const button of verdicts) button.hidden = !open;
      write.text.placeholder = open ? "Comment, or say why" : "Comment";
      write.lead(open ? verdicts[0] : comment);
      write.element.classList.toggle("quiet", !open && !waits());
    }
    pending.watch(count);
    page.writing.watch(count);
    count();
    Object.assign(page, { counted: count, waits });
    page.parts.push(turn);
    const heading = el("h2", {});
    // It is of all of them, though one is shown.
    const says = () => heading.replaceChildren(...(judged(pull) ? ["Your review", el("span", { class: "muted" }, commitsOf(pull) && ` of ${commitsOf(pull)}`)] : ["Comment"]));
    says();
    page.parts.push(says);
    return el("section", { id: "review" }, heading, page.left, adrift(page), el("div", { class: "pad" }, posted, onward, waiting, listed, rest, write.element));
  }

  /** Which reading of the page is the last asked for: one before it no longer shows. */
  let visits = 0;
  let count = 0;
  /** The reading that what is shown is of. */
  let shownBy = 0;
  /**
   * Shows what `read` reads, given whether it is still what was asked for last. Read again, the page
   * shown goes on when it fails, and `kept` is given why.
   */
  function visit(read, kept = null) {
    count += 1;
    const mine = count;
    visits = mine;
    const current = () => mine === visits;
    return read(current).then(() => {
      // Not waited for: the page is there to be read. A read-only one looks itself.
      if (current() && !wasReadOnly()) permitted(false);
    }, (error) => {
      if (!current()) return;
      if (!kept || error.signedOut || shownBy === mine) {
        fail(error);
        return;
      }
      visits = shownBy;
      if (held) ({ unkey, unwatch } = held);
      held = null;
      kept(error);
    });
  }

  /**
   * The pull request at `path`, or it read `again` in place of what is shown of it: with what was `said`
   * of a review sent, and going to where the reader was (`readerAt`).
   */
  async function pullPage(path, current, again = null) {
    const api = `/api/pull/${path}`;
    const readMarks = () => ask(`${api}/viewed?changed=true`);
    // They are no reason to show nothing.
    const marks = readMarks().catch(() => ({ viewed: [], changed: [], failed: true }));
    const asked = [];
    /** Asks for a page of the files, once: one that fails is said when it is its turn. */
    const askFiles = (n) => {
      asked[n] = asked[n] || ask(`${api}/files?page=${n}`);
      asked[n].catch(() => {});
      return asked[n];
    };
    /** A page of the files, asked for again after it failed. */
    const filesOf = (n) => askFiles(n).then((files) => {
      // GitHub gives the changes of the newest commit, which may not be the one the page is of.
      if (files.some(({ at }) => at && ![pull.headRefOid, page.tip].includes(at))) {
        page.check();
        throw new Error("The branch changed while this was read.");
      }
      return files;
    }).catch((error) => {
      asked[n] = null;
      throw error;
    });
    askFiles(1);
    // The larger part, not waited for to show the rest (DWEB-61).
    const saying = ask(`${api}/said`);
    saying.catch(() => {});
    // Nor is the stack, which the page does without.
    const stacking = ask(`${api}/stack`);
    stacking.catch(() => {});
    const [pull, user] = await Promise.all([ask(api), login()]);
    if (!current()) return;
    /** Asks for a few pages of the files from `n` on at once, as many as there should be. */
    const askOn = (n) => { for (let k = n; k < n + 4 && k <= Math.min(30, Math.ceil(pull.changedFiles / 100)); k++) askFiles(k); };
    askOn(2);
    const now = Date.now();
    document.title = `${pull.title} #${pull.number}`;
    masthead(pull.url);
    const known = proper(path, pull.url);
    remember(user, { path: `/pr/${known}`, repo: known.replace(/\/\d+$/, ""), number: pull.number, title: pull.title, updated: pull.updatedAt });
    const list = el("div", {});
    const index = el("div", {});
    const unmarked = el("div", {});
    // As high as the screen, so what is over the files is gone to before they are here.
    const progress = el("p", { class: "pad muted filling", role: "status" }, "Loading files...");
    const page = { api, pull, user, pending: pendingStore(known, () => page.pull.headRefOid, user), writing: writingStore(known, user), said: again?.said,
      reload: (said) => refreshed({ said }), parts: [], stacked: [], tallies: [], left: el("div", {}) };
    page.suggestions = suggestionsOf(page);
    let sections = [];
    let shown = 0;
    // What was picked to be shown before the files could be.
    let early = null;
    let ready = false;
    let opened;
    const opening = new Promise((done) => { opened = done; });
    let base = null;
    // Where the changes start, asked for once an image shows: the base branch may have moved on.
    const start = () => {
      base = base || ask(`${api}/base?from=${pull.baseRefOid}&to=${pull.headRefOid}`).then((found) => found.base);
      return base;
    };
    page.base = () => start().catch(() => pull.baseRefOid);
    // What others see of the pull request after something was done to it: read again, but
    // for its commit, which the files shown are of.
    page.changed = () => {
      reading = readAgain(++reads);
      return reading;
    };
    // An answer may come after that of a later read, which is then the one shown and waited for.
    let reads = 0;
    let reading;
    const readAgain = async (n) => {
      // Shown as it was when it can not be read.
      const now = await ask(api).catch(() => null);
      if (n !== reads) return reading;
      if (now) {
        for (const name of ["state", "isDraft", "mergeable", "mergeStateStatus", "reviewDecision", "latestReviews", "latestOpinionatedReviews",
          "reviewRequests", "viewerLatestReview", "autoMergeRequest", "viewerCanUpdateBranch", "headRef"]) pull[name] = now[name];
        for (const name of ["isInMergeQueue", "mergeQueueEntry", "viewerCanEnableAutoMerge"]) if (now[name] !== undefined) pull[name] = now[name];
        if (now.headRefOid === (page.tip || pull.headRefOid)) [pull.commits, pull.required] = [now.commits, now.required];
        // GitHub does not have the commit made here yet.
        else if (now.headRefOid === pull.headRefOid) unknown();
        else if (!page.committing) page.pushed();
        if (now.baseRefName !== pull.baseRefName) page.retargeted(now.baseRefName);
      }
      for (const draw of page.parts) draw();
      if (pull.stackEntry) readStack(page);
      settled();
      return null;
    };
    const unknown = () => Object.assign(pull, { mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" });
    // What was known of its checks, and of whether it can be merged, was of the commit before the one made here.
    page.committed = () => {
      pull.commits = { nodes: [] };
      pull.required = null;
      unknown();
      asks = 0;
      page.changed();
    };
    // Whether it can be merged is worked out once GitHub is asked, so it is asked again soon.
    let asks = 0;
    const settled = () => {
      if (pull.state !== "OPEN" || pull.mergeStateStatus !== "UNKNOWN" || asks >= 4) return;
      asks += 1;
      window.setTimeout(() => { if (current()) page.changed(); }, asks * 2000);
    };
    page.pending.watch(() => refresh());
    const review = reviewForm(page);
    /** Keeps the review from being pressed while the pull request is merged. */
    page.still = (on) => review.toggleAttribute("inert", on);
    const topOf = (element) => element.getBoundingClientRect().top;
    /** The line, file, or review the reader is at (`at`), and what finds it again, or null above the files. */
    const whereabouts = () => {
      const half = window.innerHeight / 2;
      const s = topOf(review) > half && sections.find(({ element }) => element.getBoundingClientRect().bottom > 80);
      if (!sections.length || (s && topOf(s.element) > half)) return null;
      const line = s && s.lineBelow(80);
      return { at: line ? s.line(...line) : s ? s.element : review, path: s && s.file.path, line };
    };
    /** The same, to be kept: how far down the screen it is, in place of itself. */
    const placed = () => {
      const { at, ...found } = whereabouts() || {};
      return at ? { ...found, top: topOf(at) } : null;
    };
    /** Goes to where the reader was `placed`, or while there are no files yet to where they come. */
    const goBack = ({ path, line, top }) => {
      const s = sections.find((s) => s.file.path === path);
      const to = !path ? review : s ? (line && s.line(...line)) || s.element : ranges.element;
      goTo(to, sections);
      const off = to.getBoundingClientRect().top - top;
      if (off) window.scrollBy(0, off);
    };
    /** Where the reader was before a button led them away, with how far down the screen that was after it. */
    let left = null;
    page.back = el("button", { type: "button", class: "back", hidden: true, on: { click: () => {
      const { place } = left;
      stays();
      goBack(place);
    } } });
    /** Offers no way back any more. */
    const stays = () => {
      left = null;
      page.back.hidden = true;
      window.removeEventListener("scroll", readsOn);
    };
    /** Offers none to one who came back by themselves, or went on by two screens. */
    function readsOn() {
      const { top, bottom, height } = left.at.getBoundingClientRect();
      const seen = bottom > 0 && top < window.innerHeight;
      if (!left.at.isConnected || (height && (seen || Math.abs(top - left.top) > 2 * window.innerHeight))) stays();
    }
    /**
     * Does `go`, which a button does to lead elsewhere in the page, and offers the way back when that is
     * more than a screen away (DWEB-140): led on without reading there, it is to where they came from first.
     */
    page.jump = (go) => {
      const { at, ...place } = whereabouts() || {};
      const was = at && topOf(at);
      const stopped = !left || Math.abs(topOf(left.at) - left.top) > window.innerHeight / 2;
      go();
      if (at && stopped && Math.abs(topOf(at) - was) > window.innerHeight) {
        left = { place: { ...place, top: was }, at };
        const name = place.path ? baseName(place.path) : "the review";
        page.back.replaceChildren(icon("past"), el("b", {}, `Back to ${place.line ? `${name}:${place.line[0]}` : name}`));
        page.back.hidden = false;
        window.addEventListener("scroll", readsOn, { passive: true });
      }
      if (left) left.top = topOf(left.at);
    };
    /** Goes to what `find` gives of the changes shown, or else of all of them, once they are here, or does `without`. */
    const goFind = async (find, without = () => page.go(page.left)) => {
      await opening;
      if (page.range && !find()) await page.all();
      const to = find();
      if (to) page.go(to);
      else without();
    };
    /** Goes to `line` of `side` of the file at `path`, where something is written on it, or to that file. */
    page.toComment = (path, side, line) => goFind(() => {
      // Other commits have other lines, and what is removed shows only among all changes.
      const s = (!page.range || (page.range.to === pull.headRefOid && side !== "LEFT")) && sections.find((s) => s.file.path === path);
      if (!s) return null;
      s.open();
      const row = s.line(line, side);
      return row ? belowName(s, row) : page.range ? null : s.element;
    });
    /** Goes to `thread`, opened, or says that it is not here: its file can be one that is no longer changed. */
    page.toThread = (thread) => goFind(() => {
      const s = sections.find((s) => s.threads.includes(thread));
      if (!s) return null;
      s.open();
      s.box(thread).open = true;
      return belowName(s, s.box(thread));
    }, () => {
      // A reply to one on a file that is no longer changed is by the review.
      if (page.writing.of(`reply ${thread.id}`).get()) page.go(page.left);
      else missed(thread.comments.nodes[0]?.url || pull.url);
    });
    /** Shows `anew` in place of the section of the same file, if that is still shown. */
    page.renew = (anew) => {
      const i = sections.findIndex((s) => s.file === anew.file);
      if (i < 0) return;
      sections[i].element.replaceWith(anew.element);
      sections[i] = anew;
      refresh();
    };
    const banner = el("div", { class: "banner", role: "status", hidden: true }, el("span", {}),
      el("button", { type: "button", on: { click: () => page.reload() } }, "Reload"));
    page.check = watch(page, banner);
    page.finder = finder(() => sections, page.jump);
    finding = page.finder;
    page.parts.push(() => page.led?.());
    const talk = el("div", {}, el("p", { class: "pad muted" }, "Loading the conversation..."));
    const ranges = rangePicker(page, (range) => load(range));
    const was = bound || (again && readerAt()) || null;
    bound = was;
    show(
      el("header", { class: "pad" },
        live(page, () => el("h1", {}, titled(pull.title, true), " ", el("span", { class: "muted" }, `#${pull.number}`))),
        live(page, () => el("div", { class: "facts small" },
          chip(pull),
          by(pull.author, pull.createdAt, now, true),
          el("span", { class: "muted" }, el("a", { href: `/code/${path.split("/").slice(0, 2).join("/")}?ref=${pull.headRefOid}`, title: "Browse the code" },
            parted(pull.headRefName)), " -> ", parted(pull.baseRefName)),
          commitsOf(pull) && el("button", { type: "button", class: "plain", on: { click: leads(page, () => unfolded("Commits")) } }, commitsOf(pull)),
          el("button", { type: "button", class: "plain", on: { click: leads(page, () => unfolded("Files")) } }, plural(pull.changedFiles, "file")), counts(pull))),
        glance(page), unfinished(page),
        pull.viewerCanUpdate && editPull(page)),
      stackMap(page),
      live(page, () => pull.bodyHTML && description(page), () => pull.bodyHTML),
      talk, waitingRuns(pull, page), live(page, () => checks(pull, page), () => JSON.stringify([rollup(pull), pull.required])),
      live(page, () => deployments(pull), () => JSON.stringify(deployed(pull))),
      details(page, reviewers(pull, page), assignees(pull, page), labels(pull, page), milestone(pull, page), closes(pull), notified(pull, page), locking(pull, page)),
      ranges.commits, ranges.element,
      el("div", { class: "columns" }, index, el("div", {}, unmarked, wrapToggle(list, false, page, () => sections, () => load(early)), page.suggestions.box, list, progress)),
      ranges.steps, stackSteps(page), review, mergeBox(page), banner, page.finder.element);
    readerAt = placed;
    ranges.open(!again && !was && !location.hash);
    if (was) {
      // Again once the files are here, but for a reader who moved on meanwhile.
      for (const by of ["touchmove", "wheel", "keydown"]) window.addEventListener(by, () => { bound = null; }, { once: true, passive: true });
      goBack(was);
      opening.then(() => {
        if (bound !== was || !current()) return;
        goBack(was);
        bound = null;
      });
    }
    readStack(page, stacking);
    if (wasReadOnly()) readOnly();
    settled();
    if (pull.changedFiles > 1) {
      ask(`/api/repo/${repoShown()}/owners/${pull.baseRefOid}`).then(async ({ text: rules }) => {
        if (!rules) return;
        page.reader = await login();
        page.owners = ownersIn(rules);
        page.count?.();
      }).catch(() => {});
    }

    // The files hold the threads, so they are made once those are here.
    // Where it can not be read, what is here stays (DWEB-47).
    const talked = await saying.catch((error) => {
      if (error.signedOut) throw error;
      return { error };
    });
    if (!current()) return;
    if (talked.error) {
      progress.remove();
      talk.replaceChildren(el("p", { class: "pad" }, el("span", { role: "alert" }, `The conversation and files could not be read: ${talked.error.message}`), " ",
        el("button", { type: "button", on: { click: () => page.reload() } }, "Try again"), " ", outside(pull.url, "Open on GitHub")));
      return;
    }
    Object.assign(pull, talked);
    arrived(page);
    page.adrift();
    page.counted();
    page.unfinished();
    page.reviewed();
    const missing = pull.reviewThreads.totalCount - pull.reviewThreads.nodes.length;
    talk.replaceChildren(...present([conversation(pull, now, page),
      missing > 0 && el("p", { class: "pad muted small" }, outside(`${pull.url}/files`, `${missing} more review threads are on GitHub.`))]));
    // What was said on the whole is here before the files, whose threads may be meant.
    const found = commentIn(location.hash) && reveal((to) => goTo(to, sections));
    const marked = await marks;
    const viewed = new Set(marked.viewed);
    page.viewed = viewed;
    page.stale = new Set(marked.changed);
    if (marked.failed) {
      unmarked.append(lacking("Which files you viewed could not be read.", async () => {
        const { viewed: before, changed } = await readMarks();
        for (const path of before) viewed.add(path);
        page.stale = new Set(changed);
        unmarked.replaceChildren();
        await load(early);
      }));
    }
    // The newest commit's changes take comments while it is the newest: asked as one is sent,
    // as what was pushed is otherwise known within a minute.
    const newest = {
      over: () => Boolean(page.moved || (page.tip && page.tip !== pull.headRefOid)),
      async check() {
        if (!newest.over() && (await underway(ask(`${api}/head`))).headRefOid !== pull.headRefOid) {
          page.moved = true;
          page.check();
        }
        if (newest.over()) throw new Error("New commits were pushed, so this was not sent. Reload to comment: what you wrote is kept.");
      },
    };
    // A range's files are only read, as marks, and most lines, are of all changes: but those
    // that end at the head take comments on the lines all changes (`range.whole`) have too.
    const add = (file, range) => {
      const threads = range && !range.whole ? [] : pull.reviewThreads.nodes.filter((t) => t.path === file.path && !range?.own?.threads.includes(t));
      const of = range ? { ...page, read: true, head: range.to, base: () => range.base, whole: range.whole, newest: range.from ? null : newest } : page;
      sections.push(fileSection(file, threads, !range && viewed.has(file.path), now, of));
      list.append(sections.at(-1).element);
    };
    /** The files of all changes at `paths`, by path. */
    async function wholeOf(paths) {
      const found = new Map();
      for (let n = 1; n <= 30; n++) {
        const files = await filesOf(n);
        for (const file of files) if (paths.has(file.path)) found.set(file.path, file);
        if (files.length < 100 || found.size === paths.size) break;
      }
      return found;
    }
    /**
     * What `ownSince` tells the pull request's files by: its changes as they were at `commit`, and what the base
     * changed between where those and the ones now start, which is nothing where that is the same commit (`still`).
     */
    async function reviewedAt(commit) {
      const [was, now] = await Promise.all([ranges.read({ from: pull.baseRefOid, to: commit }), start()]);
      if (was.base === now) return { was: was.files, base: [], still: true };
      const moved = await ranges.read({ from: was.base, to: now }).catch(() => null);
      // It has the base's changes alone when it starts where those begin.
      return { was: was.files, base: moved?.base === was.base ? moved.files : null };
    }
    /** Shows the files of `range`, or all: what fails is said in their place. */
    async function load(range) {
      early = range;
      if (!ready) return opening;
      const loading = ++shown;
      const wanted = () => loading === shown && current();
      try {
        await read(range, wanted);
      } catch (error) {
        if (!wanted()) return;
        if (error.signedOut) {
          fail(error);
          return;
        }
        progress.replaceChildren(el("span", { role: "alert" }, error.message), " ",
          el("button", { type: "button", on: { click: () => load(range) } }, "Try again"), " ", outside(`${pull.url}/files`, "Open on GitHub"));
      }
      if (wanted()) progress.classList.remove("filling");
    }
    async function read(range, wanted) {
      if (sends.size) await answered();
      if (!wanted()) return;
      stays();
      sections = [];
      list.replaceChildren();
      progress.textContent = "Loading files...";
      progress.classList.add("filling");
      list.after(progress);
      if (range) {
        const reviewed = range.from ? reviewedAt(range.from).catch(() => null) : null;
        const { files: changed, diverged, base, commit } = await ranges.read(range);
        if (!wanted()) return;
        // An address may have only the start of a commit's.
        const to = commit?.sha || range.to;
        const ends = to === pull.headRefOid;
        // Without all changes they can still be read.
        const whole = ends ? await wholeOf(new Set(changed.map((f) => f.path))).catch(() => null) : null;
        const before = whole && await reviewed;
        if (!wanted()) return;
        // Where the base did not come in, all that changed is the pull request's.
        const files = before && (diverged || !before.still) ? ownSince(changed, before, whole, pull.changedFiles > 3000) : changed;
        const others = changed.filter((f) => !files.includes(f));
        // After a rebase the comparison has the files of the pull request that are as they were reviewed too.
        const same = diverged ? others.filter((f) => whole.has(f.path)).length : 0;
        const leftOut = (n, what) => n > 0 && `${plural(n, "file")} ${what} ${n === 1 ? "is" : "are"} left out.`;
        const told = [
          diverged && (!before ? "The branch was rebased since then: these changes include the base's."
            : files.length ? "The branch was rebased since then: each file shows all of its changes, the base's too." : "The branch was rebased since then."),
          range.from && !diverged && !before?.base && "Changes of the base can be among these.",
          leftOut(same, range.from === pull.viewerLatestReview?.commit?.oid ? `as you reviewed ${same === 1 ? "it" : "them"}` : `as ${same === 1 ? "it was" : "they were"} then`),
          leftOut(others.length - same, "that only the base changed"),
        ].filter(Boolean);
        if (told.length) list.append(el("p", { class: `pad small ${diverged || !before ? "wait" : "muted"}` }, told.join(" ")));
        const own = range.from ? ownThreads(page, now) : null;
        if (own) list.append(own.element);
        for (const file of files) add(file, { ...range, to, base, whole, own });
        bar(sections, review, page, index, { ...range, to }, own);
        if (ends && !whole) {
          progress.replaceChildren("No comments can be written here, as the pull request's files could not be read. ",
            el("button", { type: "button", on: { click: () => load(range) } }, "Try again"), " ", outside(`${pull.url}/files`, "Open on GitHub"));
        } else if (changed.length >= 300) progress.textContent = "GitHub lists 300 files of a range at most.";
        else if (!files.length) progress.textContent = others.length ? "Nothing else changed." : "No files changed.";
        else progress.remove();
        return;
      }
      for (let n = 1; n <= 30; n++) {
        askOn(n);
        const files = await filesOf(n);
        if (!wanted()) return;
        for (const file of files) add(file, null);
        bar(sections, review, page, index);
        if (files.length < 100) break;
      }
      const left = pull.changedFiles - sections.length;
      if (left <= 0) page.left.replaceChildren(...leftOvers(page, new Set(sections.map((s) => s.file.path))));
      if (left > 0) progress.replaceChildren(outside(`${pull.url}/files`, `${left} more files are on GitHub.`));
      else progress.remove();
    }
    ready = true;
    await load(early);
    opened();
    if (!current()) return;
    aim = () => {
      const hash = commentIn(location.hash);
      if (!hash) {
        toChange(sections, page).then((there) => { if (!there && current()) missed(pull.url, "file"); });
        return;
      }
      const s = sections.find((s) => s.threads.some((t) => t.comments.nodes.some((c) => c.url?.endsWith(hash))));
      s?.open();
      if (!reveal((to) => goTo(s ? belowName(s, to) : to, sections))) missed(pull.url);
    };
    if (!found) aim();
  }

  /**
   * Whether long lines of code wrap or scroll sideways, kept for the next visit, whether the sides of the
   * files that `sections` gives are beside each other and what changed only in white space is shown, for
   * which `again` draws them anew, and of the pull request of `page` what else is shown.
   */
  function wrapToggle(list, plain = false, page = null, sections = null, again = null) {
    const kept = () => {
      try { return window.localStorage.getItem("detente:wrap") !== "off"; } catch { return true; }
    };
    const box = el("input", { type: "checkbox" });
    const set = (wrap) => {
      box.checked = wrap;
      list.classList.toggle("nowrap", !wrap);
    };
    box.addEventListener("change", () => {
      set(box.checked);
      try { window.localStorage.setItem("detente:wrap", box.checked ? "on" : "off"); } catch { /* not kept */ }
    });
    set(kept());
    // Resolved threads can be left out, to read what is still open.
    const hide = el("input", { type: "checkbox" });
    hide.addEventListener("change", () => list.classList.toggle("hide-done", hide.checked));
    const beside = el("input", { type: "checkbox", on: { change: () => {
      try { window.localStorage.setItem("detente:split", beside.checked ? "on" : "off"); } catch { /* not kept */ }
      // What is over it can become wider too.
      const { top } = beside.getBoundingClientRect();
      lay();
      const off = beside.getBoundingClientRect().top - top;
      if (off) window.scrollBy(0, off);
    } } });
    beside.checked = split();
    if (sections) {
      lay = () => {
        beside.checked = split();
        for (const s of sections()) s.arrange();
      };
    }
    const sides = el("label", { class: "wide-only" }, beside, " Side by side");
    const hiding = el("label", {}, hide, " Hide resolved threads");
    const spaces = el("input", { type: "checkbox", checked: spaceless(), on: { change: () => {
      try { window.localStorage.setItem("detente:spaces", spaces.checked ? "off" : "on"); } catch { /* not kept */ }
      again();
    } } });
    const spacing = el("label", {}, spaces, " Hide whitespace");
    /** Offers what there is something of. */
    const offer = () => {
      hiding.hidden = !(page?.pull.reviewThreads?.nodes || []).some((t) => t.isResolved);
      spacing.hidden = !sections?.().some((s) => s.spaced);
    };
    if (page) page.hideable = offer;
    offer();
    // Beside buttons there is no room for more than a word on a phone.
    const label = plain === "short" ? el("label", { title: "Wrap long lines" }, box, " Wrap") : el("label", {}, box, " Wrap long lines");
    if (plain) return el("div", { class: "wrap small muted" }, label, " ", plain === "diff" && [sides, spacing]);
    return el("div", { class: "wrap small muted" },
      el("label", {}, box, " Wrap long lines"), " ", sides, " ",
      spacing, hiding,
      el("p", { class: "keys" }, "Keys: j and k files, n and p open threads, v viewed, / find, Ctrl+Enter sends what is written."));
  }

  /** A commit's changes, or those from one ref to another, without a pull request (DWEB-57). */
  async function changesPage(owner, repo, range) {
    const api = `/api/repo/${owner}/${repo}`;
    const found = await ask(`${api}/changes?${new URLSearchParams(range.from ? range : { to: range.to })}`);
    const now = Date.now();
    const home = `https://github.com/${owner}/${repo}`;
    document.title = `${found.title} - ${owner}/${repo}`;
    masthead(found.url || home);
    // Read as a range of a pull request is: no threads, marks, or comments.
    const page = { api, read: true, parts: [], pull: { url: home, headRefOid: found.head }, base: () => found.base };
    let sections;
    const list = el("div", {});
    const draw = () => {
      sections = found.files.map((file) => fileSection(file, [], false, now, page));
      list.replaceChildren(...sections.map((s) => s.element));
    };
    draw();
    const go = (i) => toFile(sections[i], () => {
      sections[i].open();
      goTo(sections[i].element, sections);
    }, changesOf(found.files[i]));
    const copied = el("span", { class: "small muted", role: "status" });
    const copy = el("button", { type: "button", class: "plain", on: { click: () => act([copy], copied, async () => {
      await window.navigator.clipboard.writeText(found.head);
      return "Copied.";
    }) } }, "Copy SHA");
    const facts = el("div", { class: "facts small" },
      found.author && by({ login: found.author, avatarUrl: found.avatarUrl }, found.date, now, Boolean(found.avatarUrl)),
      range.from ? el("span", {}, plural(found.total ?? found.commits.length, "commit")) : el("code", {}, String(found.head).slice(0, 7)),
      !range.from && copy, copied,
      el("span", {}, plural(found.files.length, "file")),
      // A commit's place: what it was made on, the pull request it came by, and its checks.
      !range.from && (found.parents || []).map((sha, i) => el("a", { href: `/commit/${owner}/${repo}/${sha}`, title: sha.slice(0, 7) },
        found.parents.length > 1 ? `Parent ${i + 1}` : "Parent")),
      el("a", { href: `/code/${owner}/${repo}?ref=${found.head}` }, "Browse code"));
    // What was said of a commit comes after its files (DWEB-156).
    const talk = el("div", {});
    if (!range.from) {
      const read = async () => {
        const [{ checks, pulls, comments }, user] = await Promise.all([ask(`${api}/commit/${found.head}`), login()]);
        if (!talk.isConnected) return;
        facts.append(...present([pulls.map((pull) => el("a", { href: `/pr/${owner}/${repo}/${pull.number}`, title: pull.title }, `#${pull.number}`)),
          checks && el("span", {}, "Checks: ", state(checks))]));
        talk.replaceChildren();
        if (!comments) return;
        const toLine = (comment) => {
          const i = found.files.findIndex((file) => file.path === comment.path);
          const line = i >= 0 && lineAt(found.files[i].patch, comment.position);
          return el("div", { class: "small placed" }, i < 0 ? el("code", {}, comment.path)
            : el("button", { type: "button", class: "plain", on: { click: () => {
              sections[i].open();
              const row = line && sections[i].line(line.at, line.side);
              goTo(row ? belowName(sections[i], row) : sections[i].element, sections);
            } } }, `${comment.path}${line ? `:${line.at}` : ""}`));
        };
        talk.replaceChildren(...present(commitTalk({ api: `${api}/commit/${found.head}`, home: found.url, comments, user,
          kept: writingStore(`commit/${owner}/${repo}/${found.head}`, user), toLine })));
        if (comments.totalCount) facts.append(el("button", { type: "button", class: "plain", on: { click: () => unfolded("Comments").scrollIntoView({ block: "start" }) } }, plural(comments.totalCount, "comment")));
        const there = () => {
          if (commentIn(location.hash) && !reveal((to) => to.scrollIntoView({ block: "start" }))) missed(found.url);
        };
        aim = there;
        there();
      };
      read().catch((error) => {
        if (![403, 404].includes(error.status)) talk.replaceChildren(lacking("The checks and comments of this commit could not be read.", read));
      });
    }
    // One of branches can be made a pull request, or is one (DWEB-80).
    if (range.from && found.commits.length && !/^(HEAD|[0-9a-f]{40})$/.test(range.to)) {
      ask(`${api}/branches`).then(({ branches }) => {
        const named = (name) => branches.find((b) => b.name === name);
        const { pull } = named(range.to) || {};
        if (pull) facts.append(el("a", { href: `/pr/${owner}/${repo}/${pull}` }, `Pull request #${pull}`));
        else if (named(range.from) && (named(range.to) || range.to.includes(":"))) {
          facts.append(el("a", { href: `/pr/${owner}/${repo}/new?${new URLSearchParams({ head: range.to, base: range.from })}` }, "Open a pull request"));
        }
      }, () => {});
    }
    show(
      el("header", { class: "pad" },
        el("h1", {}, titled(found.title, !range.from)), facts),
      found.body && card("Message", true, el("pre", { class: "message" }, leading(found.body))),
      found.diverged && el("p", { class: "pad small wait" }, "The two have diverged: these are the changes since their common commit."),
      found.commits.length > 0 && card(`Commits (${found.total ?? found.commits.length})`, false, found.commits.map((c) => commitRow(c, `/commit/${owner}/${repo}/${c.sha}`)),
      found.total > found.commits.length && el("p", { class: "pad muted small" },
        outside(found.url || home, `${found.total - found.commits.length} older commits are on GitHub.`))),
      sections.length > 1 && el("div", { class: "files" }, card(`Files (${sections.length})`, false, sections.map((_, i) => go(i)))),
      wrapToggle(list, "diff", null, () => sections, draw), list,
      !sections.length ? el("p", { class: "pad muted" }, "No files changed.")
        : sections.length >= 300 && el("p", { class: "pad muted" }, outside(found.url || home, "GitHub lists 300 files at most; the rest are there.")),
      talk);
  }

  /** The line, and its side, that is `position` lines below the first header of `patch`; null when there is none. */
  function lineAt(patch, position) {
    let [was, now, last] = [0, 0, null];
    for (const [i, line] of (patch || "").split("\n").entries()) {
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
      if (hunk) {
        [was, now, last] = [Number(hunk[1]), Number(hunk[2]), null];
      } else if (line[0] === "-") {
        last = { side: "LEFT", at: was++ };
      } else if (line[0] === "+" || line[0] === " ") {
        last = { side: "RIGHT", at: now++ };
        if (line[0] === " ") was += 1;
      }
      if (i === position) return last;
    }
    return null;
  }

  /** What was said of a commit, and the box to say something in (DWEB-156): `toLine` leads to what one is on. */
  function commitTalk({ api, home, comments, user, kept, toLine }) {
    const page = { writing: kept, parts: [] };
    const older = comments.totalCount - comments.nodes.length;
    const write = composer("Comment on this commit", [["Comment", async (body) => {
      add(await write.post(`${api}/comment`, { body }));
    }]], [], kept.of("comment"));
    write.element.classList.add("quiet");
    page.quote = write.quote;
    const title = el("span", {});
    const list = el("div", {});
    const box = card(title, true, older > 0 && el("p", { class: "pad muted small" }, outside(home, `${plural(older, "older comment")} on GitHub.`)), list);
    let count = 0;
    const counted = (by) => {
      count += by;
      title.textContent = `Comments (${count + older})`;
      box.hidden = !(count + older);
    };
    const add = (comment) => {
      const element = said(comment, Date.now(), { page, deleted: () => counted(-1) });
      if (comment.path) element.prepend(toLine(comment));
      list.append(element);
      counted(1);
    };
    counted(0);
    for (const comment of comments.nodes) add(comment);
    return [box, user && el("div", { class: "pad ending" }, write.element)];
  }

  const RUNS = [["", "All"], ["waiting", "Waiting"], ["going", "Running"], ["failed", "Failed"]];
  /** How long it took from `from` to `to`, or till now. */
  function took(from, to) {
    const seconds = Math.max(0, Math.round(((to ? Date.parse(to) : Date.now()) - Date.parse(from)) / 1000));
    const [h, m, s] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
    return h ? `${h}h ${m}m` : m ? `${m}m ${s}s` : `${s}s`;
  }

  /** Whether a run or job in `state` has not ended. */
  const underWay = (state) => ["QUEUED", "IN_PROGRESS", "WAITING", "REQUESTED", "PENDING"].includes(state);
  /** How `run` stands: to GitHub one that waits for approval to run needs action, as a check that failed does. */
  const stands = (run) => state(run.state === "ACTION_REQUIRED" ? "APPROVAL" : run.state);
  /** Whether one in `state` went wrong by itself: one cancelled was stopped, most often for another. */
  const broke = (state) => state !== "CANCELLED" && STATES[state]?.[0] === "bad";
  /** What started a run, by the name GitHub has for it. */
  const STARTED = { workflow_dispatch: "started by hand", schedule: "on a schedule", pull_request: "for a pull request",
    pull_request_target: "for a pull request", merge_group: "for the merge queue", repository_dispatch: "started by an app" };
  const startedBy = (event) => STARTED[event] || `on ${String(event).replaceAll("_", " ")}`;

  /** Which run of which workflow `run` is, but for the name of the workflow when that is all its title says. */
  const runNumber = (run) => `${run.title && run.title !== run.workflow ? `${run.workflow} ` : ""}#${run.number}`;

  /** A repository's workflow runs, the latest first (DWEB-64). */
  async function runsPage(owner, repo) {
    const at = `${owner}/${repo}`;
    const api = `/api/repo/${at}`;
    const asked = new URLSearchParams(location.search);
    const kept = Object.fromEntries(["state", "workflow", "branch"].flatMap((name) => (asked.get(name) ? [[name, asked.get(name)]] : [])));
    // The address of the runs shown, but for what `other` changes.
    const to = (other) => {
      const of = new URLSearchParams(Object.entries({ ...kept, ...other }).filter(([, value]) => value));
      return `/runs/${at}${String(of) && `?${of}`}`;
    };
    const read = async (page) => {
      const of = new URLSearchParams({ ...kept, ...(page > 1 && { page }) });
      const { runs, more } = await ask(`${api}/runs${String(of) && `?${of}`}`);
      return { rows: runs, more };
    };
    const rows = await paged(read, (run) => el("a", { class: "row", href: `/run/${at}/${run.id}` },
      el("span", { class: "muted small" }, runNumber(run)),
      el("b", {}, titled(run.title || run.workflow)),
      el("span", { class: "facts small" }, by(run.actor, run.startedAt, Date.now()), stands(run),
        !underWay(run.state) && run.state !== "ACTION_REQUIRED" && el("span", { class: "muted" }, took(run.startedAt, run.updatedAt)),
        el("span", { class: "muted" }, run.branch && parted(run.branch)))), "No runs.");
    document.title = `Actions - ${at}`;
    // The choices are read once the runs show: until then a list has what is chosen.
    const pick = (name, usual, any, label) => {
      const on = kept[name];
      return el("select", { class: "quick", "aria-label": usual, "aria-current": on ? "true" : undefined, hidden: !on,
        on: { change: (event) => location.assign(to({ [name]: event.target.value })) } },
      el("option", { value: "" }, on ? any : usual), on && el("option", { value: on, selected: true }, label || on));
    };
    const workflow = pick("workflow", "Workflow", "Every workflow", "One workflow");
    const branch = pick("branch", "Branch", "Every branch");
    const fill = (list, options) => {
      const on = list.value;
      list.replaceChildren(list.firstChild, ...options.map(([value, label]) => el("option", { value, selected: String(value) === on }, label)));
      list.hidden = !on && options.length < 2;
    };
    const starter = startByHand(at, kept);
    show(
      el("header", { class: "pad heading" }, el("h1", {}, "Actions"), starter.button),
      el("nav", { class: "tabs", "aria-label": "Which runs" }, RUNS.map(([state, label]) =>
        el("a", { href: to({ state }), "aria-current": state === (kept.state || "") ? "page" : undefined }, label)), workflow, branch),
      starter.holder, rows);
    // GitHub's address of its runs names a workflow by its file.
    const listed = ask(`${api}/workflows`).then(({ workflows }) => {
      fill(workflow, workflows.map(({ id, name, file }) => [file === kept.workflow ? file : id, name]));
      return workflows.find(({ id, file }) => [String(id), file].includes(kept.workflow))?.file;
    }).catch(() => {});
    ask(`${api}/refs`).then(async (refs) => {
      fill(branch, [...new Set([...refs.branches, ...(kept.branch ? [kept.branch] : [])])].map((name) => [name, name]));
      await starter.offer(refs);
      starter.choose(await listed);
    }).catch(() => {});
  }

  /**
   * Starting a workflow of `at` by hand (DWEB-152): its button, there once one can be started by the reader, and
   * where its form shows. The workflow and branch the runs shown are of (`kept`) are chosen in it at first.
   */
  function startByHand(at, kept) {
    const api = `/api/repo/${at}/startable`;
    const holder = el("div", {});
    const status = el("p", { class: "small", role: "status" });
    const button = el("button", { type: "button", class: "primary", hidden: true, "aria-expanded": "false" }, "Run workflow");
    let read = null;
    const which = el("select", { "aria-label": "Workflow to run" });
    const from = el("select", { "aria-label": "Branch or tag to run it from" });
    const fields = el("div", {});
    // What was filled in stays when another branch or workflow is looked at, for the inputs of the same name.
    const filled = new Map();
    const chosen = () => read.workflows.find((w) => w.file === which.value);

    /** The box for `input`, with what it gives: null for GitHub to take the default. */
    const field = (input) => {
      const { name, description, required, options } = input;
      const kind = input.kind === "environment" && !read.environments.length ? "string" : input.kind || "string";
      const was = filled.get(name) ?? input.default ?? "";
      const keeps = (value) => filled.set(name, value);
      const label = [description || name, required && kind !== "boolean" && el("span", { class: "muted" }, " (required)")];
      if (kind === "boolean") {
        const box = el("input", { type: "checkbox", name, checked: was === "true", on: { change: () => keeps(String(box.checked)) } });
        return { row: el("label", { class: "tick-row" }, box, el("span", {}, ...present(label))), gives: () => String(box.checked) };
      }
      const choices = kind === "choice" ? options : kind === "environment" ? read.environments : null;
      const box = choices
        ? el("select", { name, required, on: { change: () => keeps(box.value) } },
          !(kind === "choice" && (required || input.default)) && el("option", { value: "" }, "None"),
          choices.map((value) => el("option", { value, selected: value === was }, value)))
        : el("input", { type: "text", name, required, value: was, inputmode: kind === "number" ? "decimal" : undefined, on: { input: () => keeps(box.value) } });
      return { row: el("label", {}, el("span", {}, ...present(label)), box), gives: () => (box.value || input.default ? box.value : null) };
    };
    let boxes = [];
    const draw = () => {
      const inputs = chosen()?.inputs || [];
      boxes = inputs.map((input) => [input.name, field(input)]);
      fields.replaceChildren(...boxes.map(([, { row }]) => row));
      go.disabled = !chosen();
    };
    const list = () => {
      const on = which.value || kept.workflow;
      which.replaceChildren(...read.workflows.map(({ file, name }) => el("option", { value: file, selected: file === on }, name)));
      which.hidden = !read.workflows.length;
      draw();
    };
    const go = el("button", { class: "primary" }, "Run");
    const close = el("button", { type: "button", class: "plain", on: { click: () => { toggle(false); button.focus(); } } }, "Cancel");
    const form = el("form", { class: "install starts", "aria-label": "Run workflow", on: { submit: (event) => {
      event.preventDefault();
      const inputs = Object.fromEntries(boxes.map(([name, { gives }]) => [name, gives()]).filter(([, value]) => value !== null));
      act([go, close], status, async () => {
        const { run } = await send(api, { file: which.value, ref: from.value, inputs });
        if (run) location.assign(`/run/${at}/${run}`);
        return "Started. It shows here in a moment.";
      });
    } } }, el("label", {}, el("span", {}, "Workflow"), which), el("label", {}, el("span", {}, "From"), from), fields, el("div", { class: "buttons" }, go, close), status);
    const toggle = (on) => {
      button.setAttribute("aria-expanded", String(on));
      holder.replaceChildren(...(on ? [form] : []));
      if (on) (which.hidden ? from : which).focus();
    };
    button.addEventListener("click", () => toggle(!holder.childNodes.length));
    which.addEventListener("change", draw);
    from.addEventListener("change", () => act([go], status, async () => {
      const at = from.value;
      const now = await ask(`${api}?${new URLSearchParams({ ref: at })}`);
      if (from.value !== at) return "";
      read = now;
      list();
      return read.workflows.length ? "" : `None can be started by hand from ${at}.`;
    }).then(() => { go.disabled = !chosen(); }));
    const offer = async (refs) => {
      const names = [refs.default, ...refs.branches.filter((name) => name !== refs.default), ...refs.tags];
      if (!refs.canWrite || !refs.default) return;
      const on = names.includes(kept.branch) ? kept.branch : refs.default;
      from.replaceChildren(...names.map((name) => el("option", { value: name, selected: name === on }, name)));
      read = await ask(`${api}?${new URLSearchParams({ ref: on })}`);
      list();
      button.hidden = !read.workflows.length;
    };
    return { button, holder, offer, choose: (file) => { if (file && read) { which.value = file; draw(); } } };
  }

  /** A workflow run: its jobs, and what it waits for a person to approve (DWEB-64). */
  async function runPage(owner, repo, id, current) {
    const api = `/api/repo/${owner}/${repo}`;
    let found = await ask(`${api}/run/${id}`);
    if (!current()) return;
    const at = `${owner}/${repo}`;
    const page = { parts: [] };
    const status = el("p", { class: "small", role: "status" });
    /** How the run stood when it was last said what was done to it: that is over once it stands otherwise. */
    let stood = null;
    const comment = el("input", { type: "text", placeholder: "Comment (optional)", "aria-label": "Comment", maxlength: 1000 });
    const goes = () => underWay(found.run.state);
    // As a run of a workflow file with a mistake does. One that waits for approval ends when its pull request is closed.
    const atOnce = () => Date.parse(found.run.updatedAt) - Date.parse(found.run.startedAt) < 60e3;
    // Reads that follow what was done here, though the run ended: GitHub takes a moment.
    let follow = 0;
    const read = async () => {
      const now = await ask(`${api}/run/${id}`);
      if (!current()) return;
      found = now;
      document.title = `${found.run.workflow} #${found.run.number} - ${at}`;
      if (stood && stood !== found.run.state) {
        status.textContent = "";
        stood = null;
      }
      for (const draw of page.parts) draw();
    };
    const does = (label, sent, said, kind) => el("button", { type: "button", class: kind, on: { click: function () { run([this], sent, said); } } }, label);
    const run = (buttons, sent, said) => act(buttons, status, async () => {
      stood = null;
      await send(`${api}/run/${id}/act`, sent).catch((error) => { throw Object.assign(error, { github: found.run.url }); });
      if (sent.action === "deploy") comment.value = "";
      follow = 3;
      // It went through whether or not the run is read again now.
      await read().catch(() => {});
      stood = found.run.state;
      return sent.action === "cancel" && !goes() ? "" : said;
    });
    // `sent` gives what is sent once it is sure: a comment is as it is then.
    const asked = (label, question, sent, said, kind) => el("button", { type: "button", class: kind, on: { click: function () {
      const row = this.parentElement;
      sure(row, question, label, () => run([...row.querySelectorAll("button")], sent(), said));
    } } }, label);

    /** What the run waits for: approval to start, or to deploy to each environment. */
    const waits = () => {
      if (found.run.state === "ACTION_REQUIRED") {
        return found.canWrite ? el("section", { class: "install", "aria-label": "Waiting for approval" },
          el("p", {}, "Look at what changed in the workflows before it runs."),
          el("div", { class: "buttons" }, does("Approve and run", { action: "approve" }, "Approved.", "primary")))
          : el("p", { class: "pad small muted" }, "A maintainer has to approve it.");
      }
      if (!found.gates.length) return null;
      return el("section", { class: "install", "aria-label": "Waiting for approval" },
        // Those the reader can approve first, with the comment that goes with it.
        ...[true, false].flatMap((mine) => [found.gates.filter((gate) => gate.canApprove === mine).map((gate) => {
          const deploy = (approve) => () => ({ action: "deploy", environment: gate.environment, approve, comment: comment.value });
          return el("div", {},
            el("p", {}, "Waits to deploy to ", el("b", {}, gate.name),
              !gate.canApprove && (gate.reviewers.length ? `, which needs ${gate.reviewers.join(" or ")}` : gate.wait ? `, ${gate.wait} minutes after it got there` : ", by its rules"), "."),
            gate.canApprove && el("div", { class: "buttons" },
              asked("Approve", `Deploy to ${gate.name}?`, deploy(true), "Approved: it goes on.", "good"),
              asked("Reject", `Refuse deploying to ${gate.name}? The run fails.`, deploy(false), "Rejected.", "bad")));
        }), mine && found.gates.some((gate) => gate.canApprove) && comment]));
    };

    const buttons = () => found.canWrite && el("div", { class: "pad" }, el("div", { class: "buttons" },
      goes() && asked("Cancel run", "Cancel this run? Its jobs stop where they are.", () => ({ action: "cancel" }), "Cancelling."),
      found.jobs.length > 0 && ["FAILURE", "TIMED_OUT", "CANCELLED", "STARTUP_FAILURE"].includes(found.run.state) && does("Re-run failed jobs", { action: "rerun_failed" }, "Started again."),
      !goes() && found.run.state !== "ACTION_REQUIRED" && does("Re-run all jobs", { action: "rerun" }, "Started again.")));

    /** What the buttons go by: one that starts while the reader is asked whether to cancel it goes on asking. */
    const offers = () => JSON.stringify([found.canWrite, goes(), goes() || [found.run.state, found.jobs.length > 0]]);

    /** How the run stands, and how many of its jobs say so. */
    const standing = () => {
      const { run: { state: is }, jobs: all } = found;
      const how = stands(found.run);
      const failed = all.filter((job) => broke(job.state)).length;
      const of = (n, what = "") => `: ${n} of ${all.length} jobs${what}`;
      const count = all.length < 2 ? "" : failed ? of(failed, broke(is) ? "" : " failed")
        : is === "IN_PROGRESS" ? of(all.filter((job) => !underWay(job.state)).length, " done") : "";
      return el("span", { class: `chip ${how.className}` }, how.textContent, count);
    };

    // What failed is why one looks: those jobs are first, then those still to finish.
    const order = (job) => (broke(job.state) ? 0 : underWay(job.state) ? 1 : job.state === "CANCELLED" ? 2 : 3);
    const inOrder = () => {
      const bad = found.jobs.filter((job) => broke(job.state));
      const late = new Set(bad.filter((job) => failedFor(job, bad)));
      return [...found.jobs].sort((a, b) => order(a) - order(b) || late.has(a) - late.has(b));
    };
    /** How a step stands: one that waits for those before it is pending to GitHub. */
    const stateOf = (step) => (step.state === "PENDING" ? "QUEUED" : step.state);
    /** Whether there is nothing to look at in a step. */
    const calm = (step) => ["SUCCESS", "SKIPPED", "NEUTRAL", "QUEUED"].includes(stateOf(step));
    const stepRow = (step) => el("div", { class: "check" }, step.name, " ", state(stateOf(step)), " ",
      step.completedAt && step.state !== "SKIPPED" && el("span", { class: "muted small" }, took(step.startedAt, step.completedAt)));
    /** Whether a job was cancelled before a machine took it: what it noted says why. */
    const unstarted = (job) => job.state === "CANCELLED" && !job.steps.length;
    /** A job's card, which stays on the page with the log read in it while the run is read again. */
    const jobCard = () => {
      let [job, drawn, asked] = [null, null, false];
      const [title, steps, holder, tools] = [el("span", {}), el("div", {}), el("div", {}), el("div", { class: "buttons" })];
      const said = el("span", { class: "small", role: "status" });
      const [tally, others] = [el("summary", { class: "small muted" }), el("div", {})];
      const rest = el("details", { class: "quiet" }, tally, others);
      const ran = () => job.completedAt && job.state !== "SKIPPED";
      /** Shows the job's log, with its place kept until it is here. */
      const readLog = () => act([], said, async () => {
        asked = true;
        show.hidden = true;
        holder.replaceChildren(el("pre", { class: "log" }));
        try {
          const [notes, read] = await Promise.all([
            broke(job.state) || job.state === "CANCELLED" ? noted(job.id, found.run.head).catch(() => []) : [],
            ask(`${api}/job/${job.id}/log`).catch((error) => ({ error }))]);
          if (read.error && notes.length) {
            holder.replaceChildren(...notes, logless(job.url));
            return;
          }
          if (read.error) throw Object.assign(read.error, { github: job.url });
          const log = logBox(read);
          holder.replaceChildren(...notes, log.element);
          log.aim();
          if (pressed === show) holder.querySelector(".log")?.focus({ preventScroll: true });
        } catch (error) {
          holder.replaceChildren();
          show.hidden = false;
          throw error;
        }
      });
      const show = el("button", { type: "button", on: { click: readLog } }, "Log");
      const box = card(title, false, steps, said, holder, tools, rest);
      /** Reads the log of one that failed once its card is open: that is what one opens it for. */
      const look = () => { if (box.open && (broke(job.state) || unstarted(job)) && ran() && !asked) readLog(); };
      box.addEventListener("toggle", look);
      const draw = (now) => {
        const is = JSON.stringify([now, goes(), found.canWrite]);
        if (is === drawn) return;
        const first = !drawn;
        [job, drawn] = [now, is];
        title.replaceChildren(...present([job.name, " ", state(job.state), " ",
          job.startedAt && job.state !== "SKIPPED" && job.state !== "QUEUED" && el("span", { class: "muted small" }, took(job.startedAt, job.completedAt))]));
        steps.replaceChildren(...(job.steps.length ? job.steps.filter((step) => !calm(step)).map(stepRow) : [el("p", { class: "muted small" }, unstarted(job) ? "It did not start." : "No steps.")]));
        const quiet = job.steps.filter(calm);
        const counted = new Map();
        for (const step of quiet) counted.set(stateOf(step), (counted.get(stateOf(step)) || 0) + 1);
        tally.textContent = [...counted].map(([is, count], at) => `${at ? count : plural(count, "step")} ${STATES[is][1]}`).join(", ");
        others.replaceChildren(...quiet.map(stepRow));
        rest.hidden = !quiet.length;
        // Of one where nothing else is to be seen they are what it is opened for.
        if (first) rest.open = quiet.length === job.steps.length;
        tools.replaceChildren(...present([ran() && show, !goes() && ran() && found.canWrite && does("Re-run job", { action: "rerun_job", job: job.id }, "Started again.")]));
        look();
      };
      return { box, draw, place: () => order(job) };
    };
    const jobs = el("div", {});
    /** The job whose card was opened for the reader: the first that failed, as the others often say the same. */
    let led = null;
    const cards = new Map();
    // A card that is moved loses its log's place, so only those of jobs that come elsewhere are.
    const drawJobs = () => {
      const on = document.activeElement;
      for (const [id, { box, place }] of cards) {
        const now = found.jobs.find((job) => job.id === id);
        if (now && order(now) === place()) continue;
        box.remove();
        if (!now) cards.delete(id);
      }
      let next = jobs.firstChild;
      for (const job of inOrder()) {
        if (!cards.has(job.id)) cards.set(job.id, jobCard());
        const { box, draw } = cards.get(job.id);
        draw(job);
        if (box === next) next = next.nextSibling;
        else jobs.insertBefore(box, next);
      }
      if (on !== document.activeElement && jobs.contains(on)) on.focus({ preventScroll: true });
      const [first] = inOrder();
      if (first && (broke(first.state) || unstarted(first)) && !cards.has(led)) {
        led = first.id;
        cards.get(led).box.open = true;
      }
    };
    drawJobs();
    page.parts.push(drawJobs);

    document.title = `${found.run.workflow} #${found.run.number} - ${at}`;
    show(
      el("header", { class: "pad" },
        live(page, () => el("h1", {}, titled(found.run.title || found.run.workflow, true))),
        live(page, () => el("div", { class: "facts small" }, standing(),
          el("span", {}, runNumber(found.run), found.run.attempt > 1 && `, attempt ${found.run.attempt}`),
          by(found.run.actor, found.run.startedAt, Date.now(), true),
          el("span", { class: "muted" }, startedBy(found.run.event)),
          found.run.state === "IN_PROGRESS" ? el("span", { class: "muted" }, `for ${took(found.run.startedAt)}`)
            : !goes() && found.jobs.length > 0 && el("span", { class: "muted" }, `took ${took(found.run.startedAt, found.run.updatedAt)}`),
          found.run.branch && el("a", { href: `/runs/${at}?${new URLSearchParams({ branch: found.run.branch })}`, title: "The runs of this branch" }, parted(found.run.branch)),
          el("a", { href: `/commit/${at}/${found.run.head}` }, el("code", {}, String(found.run.head).slice(0, 7))),
          found.run.pulls.map((number) => el("a", { href: `/pr/${at}/${number}` }, `#${number}`))))),
      live(page, waits, () => JSON.stringify([found.gates, found.run.state, found.canWrite])),
      live(page, buttons, offers), el("div", { class: "pad" }, status),
      jobs,
      live(page, () => !found.jobs.length && found.run.state !== "ACTION_REQUIRED" && el("p", { class: "pad muted" }, goes() ? "No job has started yet." : "No job ran.",
        broke(found.run.state) && [atOnce() ? " The workflow file may have a mistake. " : " It may have waited for an approval that did not come. ", outside(found.run.url, "Open on GitHub")])),
      live(page, () => found.artifacts?.length > 0 && card(`Artifacts (${found.artifacts.length})`, false, found.artifacts.map((artifact) =>
        el("div", { class: "check" }, artifact.expired ? artifact.name : outside(artifact.url, artifact.name), " ",
          el("span", { class: "muted small" }, artifact.expired ? "expired" : sized(artifact.size))))), () => JSON.stringify(found.artifacts)));
    if (wasReadOnly()) readOnly();

    unwatch();
    let asking = false;
    let limitedUntil = 0;
    const check = async () => {
      if (document.visibilityState === "hidden" || asking || (!goes() && !follow) || Date.now() < limitedUntil) return;
      asking = true;
      follow = Math.max(0, follow - 1);
      try {
        await read();
      } catch (error) {
        if (error.kind === "rate_limited") limitedUntil = Date.now() + (error.retryAfter || 300) * 1000;
      } finally {
        asking = false;
      }
    };
    const every = window.setInterval(check, 10000);
    document.addEventListener("visibilitychange", check);
    unwatch = () => {
      window.clearInterval(every);
      document.removeEventListener("visibilitychange", check);
    };
  }

  /** The kind of a file by its name, which its icon is colored by. */
  const KINDS = [["image", IMAGE], ["doc", /\.(mdx?|rst|adoc|org|txt|pdf)$|^(readme|license|copying|changelog|authors)/i],
    ["data", /\.(json5?|ya?ml|toml|lock|ini|cfg|conf|csv|xml|plist|env)$|^\.|^(makefile|dockerfile|justfile)$/i],
    ["style", /\.(html?|css|s[ac]ss|less|vue|svelte)$/i], ["code", /\.\w+$/]];
  const fileKind = (name) => (KINDS.find(([, is]) => is.test(name)) || ["plain"])[0];
  const MARKUP = /\.(md|markdown|mdx|rst|adoc|asciidoc|org)$/i;
  const inOrder = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

  /**
   * What GitHub made of the markup of the file at `path`, its links and images to the repository's own files led
   * to where `to` and `raw` say.
   */
  function placed(html, path, to, raw) {
    const made = text(html);
    const dir = path.split("/").slice(0, -1).map((part) => `${encodeURIComponent(part)}/`).join("");
    const own = (link) => {
      if (!link || /^([a-z][a-z\d+.-]*:|\/\/|#)/i.test(link)) return null;
      const url = new URL(link.replace(/^\/+/, ""), `https://x.example/${link.startsWith("/") ? "" : dir}`);
      return { path: decoded(url.pathname.slice(1)).replace(/\/+$/, ""), hash: url.hash };
    };
    for (const link of made.querySelectorAll("a[href]")) {
      // Led to its page here already.
      if (!link.target) continue;
      const href = link.getAttribute("href");
      const mine = own(href);
      if (mine) link.href = to(mine.path) + mine.hash;
      if (mine || href.startsWith("#")) link.removeAttribute("target");
      if (href.startsWith("#")) link.addEventListener("click", (event) => {
        event.preventDefault();
        made.querySelector(`[id="${window.CSS.escape(`user-content-${decoded(href.slice(1))}`)}"]`)?.scrollIntoView({ block: "start" });
      });
    }
    for (const image of made.querySelectorAll("img[src]")) {
      const mine = own(image.getAttribute("src"));
      if (mine) image.src = raw(mine.path);
    }
    return made;
  }

  /** Each directory's entries, directories first, of the paths and sizes of all `files`. */
  function foldersOf(files) {
    const folders = new Map([["", []]]);
    const folder = (path) => {
      if (!folders.has(path)) {
        folders.set(path, []);
        folder(path.slice(0, Math.max(path.lastIndexOf("/"), 0))).push({ name: path.slice(path.lastIndexOf("/") + 1), path, dir: true });
      }
      return folders.get(path);
    };
    for (const [path, size] of files) {
      const cut = path.lastIndexOf("/");
      folder(path.slice(0, Math.max(cut, 0))).push({ name: path.slice(cut + 1), path, dir: false, size });
    }
    for (const list of folders.values()) list.sort((a, b) => b.dir - a.dir || inOrder.compare(a.name, b.name));
    return folders;
  }

  /** The files whose paths have every word of `wanted`, those with it in their names first. */
  function filesNamed(files, wanted, most = 60) {
    const words = wanted.toLowerCase().split(/\s+/).filter(Boolean);
    const last = words.at(-1);
    const rank = (path) => {
      const name = path.slice(path.lastIndexOf("/") + 1);
      return (name === last ? 0 : name.startsWith(last) ? 1 : name.includes(last) ? 2 : 3) * 1000 + path.length;
    };
    return files.map(([path]) => [path, path.toLowerCase()]).filter(([, low]) => words.every((w) => low.includes(w)))
      .map(([path, low]) => [rank(low), path]).sort((a, b) => a[0] - b[0]).slice(0, most).map(([, path]) => path);
  }

  /** Where `words` are looked for in the code of the repository `at`. */
  const finds = (at, words) => `/code/${at}?${new URLSearchParams({ find: words })}`;

  /** The files of the repository `at` that hold `words`, on its default branch (DWEB-85). */
  async function findPage(at, words) {
    document.title = `${words} - ${at}`;
    const input = el("input", { type: "search", value: words, "aria-label": "Find text in the code", autocapitalize: "off", autocorrect: "off", spellcheck: "false" });
    const count = el("span", { class: "muted small" });
    /** A piece of a file, which leads to its first line with one of the words. */
    const piece = (path, { text, words }) => {
      const lines = text.replace(/^\s*\n|\s+$/g, "").split("\n");
      const where = (line) => words.flatMap((word) => {
        const at = [];
        for (let i = line.indexOf(word); word && i >= 0; i = line.indexOf(word, i + word.length)) at.push([i, i + word.length]);
        return at;
      }).sort((a, b) => a[0] - b[0]);
      const hit = lines.find((line) => where(line).length) || lines[0];
      const [found, carry] = [grammar(path), {}];
      return el("a", { class: "piece diff", href: `/code/${at}?${new URLSearchParams({ path })}#find=${encodeURIComponent(hit)}` },
        lines.map((line) => el("div", { class: "ln" }, code(line, found, carry, where(line)))));
    };
    const read = (page) => ask(`/api/repo/${at}/find?${new URLSearchParams({ q: words, page })}`).then((found) => {
      count.textContent = plural(found.total, "file");
      return found;
    });
    const results = await paged(read, ({ path, pieces }) => el("section", { class: "hit" },
      el("a", { class: "path", href: `/code/${at}?${new URLSearchParams({ path })}` }, filePath(path)), pieces.map((p) => piece(path, p))),
    "Nothing found. GitHub looks for whole words, on the default branch.");
    show(el("header", { class: "pad" }, el("h1", {}, "Find in the code"), count),
      el("form", { class: "open", role: "search", on: { submit: (event) => {
        event.preventDefault();
        if (input.value.trim()) location.assign(finds(at, input.value.trim()));
      } } }, input, el("button", {}, "Find")),
      results);
  }

  const isSha = (name) => /^[0-9a-f]{40}$/.test(name);
  const shortRef = (name) => (isSha(name) ? name.slice(0, 7) : name);

  /**
   * The branch or tag of `ref` (none is the default branch), and the others `refs` reads, each
   * leading to where `to` says; one not listed is typed.
   */
  function refPicker(ref, refs, to) {
    const shownAt = el("span", { class: "name" }, ref ? shortRef(ref) : "Default branch");
    const others = el("div", { class: "others" });
    const sought = el("input", { type: "search", placeholder: "Branch, tag, or commit", "aria-label": "Branch, tag, or commit", autocapitalize: "off", autocorrect: "off", spellcheck: "false" });
    const picker = el("details", { class: "picker" }, el("summary", { title: "Choose a branch or tag" }, icon("branch"), shownAt, icon("twist")),
      el("form", { class: "choices", on: { submit: (event) => {
        event.preventDefault();
        if (sought.value.trim()) location.assign(to(sought.value.trim()));
      } } }, sought, others));
    const choices = () => refs().then((known) => {
      const words = sought.value.trim().toLowerCase();
      const some = (title, names) => {
        const of = names.filter((name) => name.toLowerCase().includes(words)).slice(0, 100);
        return of.length > 0 && [el("h2", {}, title), ...of.map((name) => el("a", { href: to(name === known.default ? "" : name),
          "aria-current": name === (ref || known.default) ? "true" : undefined }, name, name === known.default && el("span", { class: "muted small" }, " default")))];
      };
      const all = [some("Branches", [known.default, ...known.branches.filter((name) => name !== known.default)].filter(Boolean)), some("Tags", known.tags)];
      others.replaceChildren(...present([...all, words && el("p", { class: "small muted" }, `Enter goes to ${sought.value.trim()}.`),
        !words && known.more && el("p", { class: "small muted" }, "Not all are listed: type the name of another.")]));
    }, (error) => others.replaceChildren(el("p", { class: "small bad" }, error.message)));
    sought.addEventListener("input", choices);
    picker.addEventListener("toggle", () => {
      if (!picker.open) return;
      choices();
      if (window.matchMedia?.("(min-width: 800px)").matches) sought.focus();
    });
    if (!ref) refs().then((known) => { if (known.default) shownAt.textContent = known.default; }, () => {});
    const away = (event) => { if (!picker.contains(event.target)) picker.open = false; };
    const keyed = (event) => { if (event.key === "Escape") picker.open = false; };
    document.addEventListener("click", away);
    document.addEventListener("keydown", keyed);
    const gone = unkey;
    unkey = () => {
      gone();
      document.removeEventListener("click", away);
      document.removeEventListener("keydown", keyed);
    };
    return picker;
  }

  /**
   * Reads what is of `ref` and `path` with `read`. GitHub's addresses do not say where a branch
   * with a slash in its name ends, so when there is none of `ref` it is looked for in both, and
   * the page goes to where `to` says that it is.
   */
  async function refRead(at, ref, path, read, to) {
    try {
      return await read();
    } catch (error) {
      if (error.status !== 404 || !ref || !path || isSha(ref)) throw error;
      const known = await ask(`/api/repo/${at}/refs`).catch(() => { throw error; });
      const whole = `${ref}/${path}`;
      const name = [...known.branches, ...known.tags].filter((is) => `${whole}/`.startsWith(`${is}/`)).sort((a, b) => b.length - a.length)[0];
      if (!name) throw error;
      window.history.replaceState(null, "", to(name, whole.slice(name.length + 1)) + location.hash);
      return start().then(() => null);
    }
  }

  /** The directories open in the tree of `of`, so reading the page again leaves them so. */
  let grown = { of: "", open: new Set() };

  /**
   * A repository's files at a ref: a tree that opens in place, beside the file or directory
   * chosen in it, which is read without leaving the page (DWEB-58). The address follows, so
   * going back does. In a narrow window the tree makes way for a file.
   */
  async function codePage(owner, repo, current, again = false) {
    const { history } = window;
    const at = `${owner}/${repo}`;
    const words = new URLSearchParams(location.search).get("find")?.trim();
    if (words) return findPage(at, words);
    const api = `/api/repo/${at}`;
    const ref = new URLSearchParams(location.search).get("ref") || "";
    const named = () => (new URLSearchParams(location.search).get("path") || "").replace(/^\/+|\/+$/g, "");
    const query = (path, of = ref) => new URLSearchParams({ ...(of && { ref: of }), ...(path && { path }) });
    const to = (path, of = ref) => `/code/${at}${String(query(path, of)) && `?${query(path, of)}`}`;
    // Whether who last changed each line is shown (DWEB-78).
    let blamed = new URLSearchParams(location.search).get("blame") === "1";
    // The files changed here are each read as of its commit, as the branch may be a moment behind.
    const committed = new Map();
    const asOf = (path) => committed.get(path)?.sha ?? ref;
    const raw = (path) => `${api}/raw?${query(path, asOf(path) || "HEAD")}`;
    const roomy = () => Boolean(window.matchMedia?.("(min-width: 800px)").matches);
    if (grown.of !== `${at} ${ref}`) grown = { of: `${at} ${ref}`, open: new Set() };

    /** What is asked for at an address, once: what fails is asked for again. */
    const answers = new Map();
    const once = (path) => {
      if (!answers.has(path)) answers.set(path, ask(path).catch((error) => { answers.delete(path); throw error; }));
      return answers.get(path);
    };
    const read = (path) => once(`${api}/tree?${query(path, asOf(path))}`);
    // Asked for along with the list, as it is most likely a file.
    const early = Boolean(named()) && read(named()).then((found) => Boolean(found.file), () => false);
    let list = null;
    // GitHub does not list all files of a very large repository: each directory is read then.
    let folders = null;
    let listing = null;
    const listAll = () => {
      listing = listing || ask(`${api}/files${ref && `?${new URLSearchParams({ ref })}`}`).then((found) => {
        list = found;
        folders = list.more ? null : foldersOf(list.files);
        return list;
      }).catch((error) => {
        listing = null;
        throw error;
      });
      return listing;
    };
    const known = refRead(at, ref, named(), listAll, (is, path) => `${to(path, is)}${blamed ? "&blame=1" : ""}`);
    known.catch(() => {});
    const entries = (dir) => (folders ? folders.get(dir) || [] : read(dir).then((found) => found.entries || []));
    const isDir = async (path) => (folders ? folders.has(path) : !path || Boolean((await read(path)).entries));

    // The tree.
    const nodes = new Map();
    /** A directory with nothing but one other in it is shown as one with it. */
    const joined = (entry) => {
      let [name, last] = [entry.name, entry];
      for (let kids = folders?.get(last.path); last.dir && kids?.length === 1 && kids[0].dir; kids = folders.get(last.path)) {
        [last] = kids;
        name += `/${last.name}`;
      }
      return { ...last, name };
    };
    const row = (entry, depth, name = entry.name) => {
      const link = el("a", { class: `node ${entry.dir ? "dir" : fileKind(entry.path)}`, href: to(entry.path), title: entry.path, role: "treeitem", tabindex: "-1",
        "aria-level": depth + 1, "aria-expanded": entry.dir && "false", "aria-selected": "false" },
      el("span", { class: "twist" }, entry.dir && icon("twist")), icon(entry.dir ? "folder" : "file"), el("span", { class: "name" }, typeof name === "string" ? bared(name) : name));
      link.style.setProperty("--depth", String(depth));
      return link;
    };
    /** Puts the entries of `dir` in `box`, now or once they are read, and gives their nodes. */
    function fill(box, dir, depth) {
      const put = (found) => {
        const made = found.map(joined).map((entry) => {
          const node = { entry, link: row(entry, depth), kids: entry.dir && el("div", { role: "group", hidden: true }) };
          node.turn = (open) => {
            node.link.setAttribute("aria-expanded", String(open));
            node.kids.hidden = !open;
            grown.open[open ? "add" : "delete"](entry.path);
            if (!open) return null;
            node.nodes = node.nodes || fill(node.kids, entry.path, depth + 1);
            return node.nodes;
          };
          nodes.set(entry.path, node);
          return node;
        });
        box.replaceChildren(...made.map((node) => el("div", { role: "none" }, node.link, node.kids)));
        for (const node of made) if (node.kids && grown.open.has(node.entry.path)) node.turn(true);
        return made;
      };
      const found = entries(dir);
      if (Array.isArray(found)) return put(found);
      box.replaceChildren(el("p", { class: "small muted wait-here" }, "Loading..."));
      return found.then(put, (error) => {
        box.replaceChildren(el("p", { class: "small bad" }, error.message));
        // Opened again, it is asked for again.
        const node = nodes.get(dir);
        if (node) node.nodes = null;
        return [];
      });
    }
    const tree = el("div", { class: "nodes", role: "tree", "aria-label": "Files" });
    /** Opens the directories down to `path`, and marks it as what is shown. */
    async function reveal(path) {
      let node = null;
      // One shown as one with those under it is where the way ends too.
      const leads = ({ entry }) => entry.dir && `${path}/`.startsWith(`${entry.path}/`);
      const holds = ({ entry }) => entry.path === path || (entry.dir && entry.path.startsWith(`${path}/`));
      let level = await roots;
      // The directories on the way are read at once, not each after the one before.
      if (list?.more) path.split("/").slice(0, -1).forEach((_, i, on) => read(on.slice(0, i + 1).join("/")).catch(() => {}));
      for (; path; level = await node.turn(true)) {
        const next = level.find(holds) || level.find(leads);
        if (!next) break;
        node = next;
        if (holds(node)) break;
      }
      // Something else was gone to meanwhile.
      if (path !== shown) return;
      if (node?.entry.dir) node.turn(true);
      for (const old of tree.querySelectorAll("[aria-selected=true]")) old.setAttribute("aria-selected", "false");
      for (const old of tree.querySelectorAll("[tabindex='0']")) old.tabIndex = -1;
      const link = node && holds(node) ? node.link : tree.querySelector(".node");
      if (!link) return;
      link.tabIndex = 0;
      link.setAttribute("aria-selected", String(Boolean(node && holds(node))));
      // The tree scrolls by itself where it is beside what it shows, and the page stays.
      const [is, all] = [link.getBoundingClientRect(), side.getBoundingClientRect()];
      if (node && roomy() && (is.top < all.top + 130 || is.bottom > Math.min(all.bottom, window.innerHeight))) {
        side.scrollTop += is.top - all.top - all.height / 2;
      }
    }
    /** The arrow keys go through what shows of the tree, open its directories, and close them. */
    function walk(event) {
      const link = event.target.closest?.(".node");
      if (!link || event.altKey || event.ctrlKey || event.metaKey) return;
      const rows = [...event.currentTarget.querySelectorAll(".node")].filter((n) => !n.closest("[hidden]"));
      const here = rows.indexOf(link);
      const open = link.getAttribute("aria-expanded");
      const level = (n) => Number(n.getAttribute("aria-level"));
      const goes = {
        ArrowDown: () => rows[here + 1], ArrowUp: () => rows[here - 1] || (found.hidden ? null : wanted), Home: () => rows[0], End: () => rows.at(-1),
        ArrowRight: () => (open === "false" ? link.click() : open && rows[here + 1]),
        ArrowLeft: () => (open === "true" ? link.click() : rows.slice(0, here).findLast((n) => level(n) < level(link))),
      }[event.key];
      if (!goes) return;
      event.preventDefault();
      const next = goes();
      if (!next) return;
      if (next !== wanted) {
        for (const old of rows) old.tabIndex = -1;
        next.tabIndex = 0;
      }
      next.focus();
    }

    // Going to a file by its name, or by what is in it.
    const found = el("div", { class: "nodes", hidden: true });
    const wanted = el("input", { type: "search", placeholder: "Go to file or text", "aria-label": "Go to file", autocapitalize: "off", autocorrect: "off", spellcheck: "false",
      on: {
        input: () => {
          const words = wanted.value.trim();
          found.hidden = !words;
          tree.hidden = Boolean(words);
          const paths = words && list ? filesNamed(list.files, words) : [];
          found.replaceChildren(...present([paths.length ? paths.map((path) => row({ path, dir: false }, 0, filePath(path)))
            : folders && el("p", { class: "small muted" }, "No file is named so."),
          words && el("a", { class: "inside", href: finds(at, words) }, icon("search"), el("span", {}, "Find ", el("b", {}, words), " in the code"))]));
        },
        keydown: (event) => {
          const first = !found.hidden && found.querySelector(".node");
          if (event.key === "Escape") leave();
          else if (event.key === "Enter" && first) first.click();
          else if (event.key === "Enter" && wanted.value.trim()) location.assign(finds(at, wanted.value.trim()));
          else if (event.key === "ArrowDown") (first || tree.querySelector("[tabindex='0']"))?.focus();
          else return;
          event.preventDefault();
        },
      } });
    const leave = () => {
      wanted.value = "";
      found.hidden = true;
      tree.hidden = false;
    };

    const picker = refPicker(ref, () => once(`${api}/refs`), (name) => to(shown, name));

    // What the repository is, asked for along with its files so that they are not moved by it.
    const about = el("div", {});
    const tell = () => once(`${api}/refs`).then((known) => { if (known.about) about.replaceChildren(...present(repositoryFacts(known.about))); }, () => {});
    if (!named()) tell();

    // What is chosen in the tree.
    const head = el("header", { class: "about" });
    const body = el("div", { class: "what" });
    const cut = el("p", { class: "small muted", hidden: true }, "GitHub does not list all the files of a repository this large, so there is no going to one by name.");
    const side = el("aside", { class: "tree" }, el("div", { class: "find" }, picker, wanted), cut, found, tree);
    const box = el("div", { class: "browse" }, head, side, body);
    const beside = el("button", { type: "button", class: "side", title: "Show or hide the files", "aria-label": "Files", on: { click: () => {
      box.classList.toggle("turned");
      if (!roomy()) tree.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "center" });
    } } }, icon("side"));

    const rendered = (path) => once(`${api}/rendered?${query(path, asOf(path))}`).then(({ html }) => placed(html, path, to, raw));

    // What can be done with the lines the address names, in reach of the thumb.
    const marked = el("div", { class: "marked", role: "group", "aria-label": "Chosen lines", hidden: true });
    const saying = el("span", { class: "small muted", role: "status" });
    const tool = (name, label, f) => el("button", { type: "button", title: label, "aria-label": label, on: { click: function () { act([this], saying, f); } } }, icon(name));
    let reach = false;
    /** The lines of the file shown, and what changes it from the one chosen on, where it may be. */
    let written = [];
    let toEdit = null;
    const pencil = tool("pencil", "Edit", () => toEdit());
    function mark(hash) {
      history.replaceState(history.state, "", `${location.pathname}${location.search}${hash}`);
      markLines();
    }
    function drawMarked(from, till) {
      marked.hidden = !from;
      if (!from) return;
      saying.className = "small muted";
      saying.textContent = "";
      pencil.hidden = !toEdit;
      const [a, b] = [Math.min(from, till), Math.max(from, till)];
      marked.replaceChildren(a === b ? el("b", {}, `Line ${a}`) : el("b", {}, el("span", { class: "word" }, "Lines "), `${a}-${b}`),
        el("button", { type: "button", "aria-pressed": String(reach), on: { click: function () {
          reach = !reach;
          this.setAttribute("aria-pressed", String(reach));
          saying.className = "small muted";
          saying.textContent = reach ? "Tap the last line's number." : "";
        } } }, "To line"),
        tool("copy", "Copy", async () => {
          await window.navigator.clipboard.writeText(written.slice(a - 1, b).join("\n").replace(/\r$/, ""));
          return "Copied.";
        }),
        tool("share", "Share", async () => {
          // The file is the same at the commit that last changed it, and stays so there.
          const last = !isSha(ref) && await once(`${api}/latest?${query(shown)}`).catch(() => null);
          return shareLink(`${location.origin}${to(shown, last?.sha || ref)}${location.hash}`);
        }),
        pencil, el("button", { type: "button", title: "Clear", "aria-label": "Clear", on: { click: () => mark("") } }, icon("close")), saying);
    }
    /** Marks the lines the address names, and gives the first. */
    function markLines() {
      const [, from, till = from] = /^#L(\d+)(?:-L(\d+))?$/.exec(location.hash) || [];
      reach = false;
      let first = null;
      for (const line of body.querySelectorAll(".ln")) {
        const n = Number(line.id.slice(1));
        const is = n >= Math.min(from, till) && n <= Math.max(from, till);
        line.classList.toggle("at", is);
        if (is) first = first || line;
      }
      drawMarked(first && Number(from), Number(till));
      return first;
    }
    function lines(path, content) {
      const all = content.split("\n");
      written = all;
      // A last line break leaves an empty last entry, which is no line.
      const last = all.length - (all.at(-1) === "" ? 1 : 0);
      const most = Math.min(last, WHOLE);
      const [grammarOf, carry] = [grammar(path), {}];
      const made = el("div", { class: "diff whole" }, all.slice(0, most).map((line, n) => el("div", { class: "ln", id: `L${n + 1}` },
        el("a", { class: "n", href: `#L${n + 1}` }, String(n + 1)), el("span", { class: "s" }), code(line, grammarOf, carry))),
      last > most && el("div", { class: "gap note" }, outside(onGitHub(), `${plural(last - most, "more line")} on GitHub`)));
      made.style.setProperty("--digits", String(String(most).length));
      byFours(made, all);
      // A line's number names it in the address, and with shift or "To line" all from the one before.
      made.addEventListener("click", (event) => {
        const link = event.target.closest("a.n");
        if (!link || event.metaKey || event.ctrlKey) return;
        event.preventDefault();
        const from = (event.shiftKey || reach) && /^#L\d+/.exec(location.hash)?.[0];
        mark(from && from !== link.hash ? `${from}-${link.hash.slice(1)}` : link.hash);
      });
      return made;
    }

    /** Puts over each run of the lines of `made` the commit that last changed it, which it leads to. */
    async function blame(path, made) {
      const rows = [...made.querySelectorAll(".ln")];
      for (const { from, sha, message, author, date, avatarUrl, before } of await once(`${api}/blame?${query(path, asOf(path))}`)) {
        rows[from - 1]?.before(el("div", { class: "by" }, el("a", { href: `/commit/${at}/${sha}`, title: message },
          el("b", {}, avatar({ avatarUrl }), author || "ghost"), el("span", {}, ago(date, Date.now())), el("span", { class: "why" }, titled(message))),
        before && el("a", { class: "then", href: `${to(path, before)}&blame=1`, title: "Blame before this change", "aria-label": `Blame before ${sha.slice(0, 7)}` }, icon("past"))));
      }
    }

    /** Lists in `box` what a file declares, each leading to its line, under a box that finds one by name. */
    function listSymbols(box, declared, close) {
      const list = el("div", {});
      const sought = el("input", { type: "search", placeholder: "Find a symbol", "aria-label": "Find a symbol", hidden: declared.length <= 10,
        autocapitalize: "off", autocorrect: "off", spellcheck: "false", on: { input: () => draw(), keydown: (event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          list.querySelector("a")?.click();
        } } });
      const draw = () => {
        const words = sought.value.toLowerCase().split(/\s+/).filter(Boolean);
        const some = declared.filter(({ name }) => words.every((word) => name.toLowerCase().includes(word)));
        list.replaceChildren(...some.map(({ line, kind, name, depth }) => {
          const link = el("a", { href: `#L${line}`, on: { click: (event) => {
            event.preventDefault();
            close();
            mark(`#L${line}`);
            body.querySelector(".ln.at")?.scrollIntoView({ block: "center" });
          } } }, el("span", {}, kind && el("span", { class: "muted" }, `${kind} `), name), el("span", { class: "muted small" }, String(line)));
          link.style.setProperty("--depth", String(words.length ? 0 : Math.min(depth, 6)));
          return link;
        }));
        if (!some.length) list.append(el("p", { class: "small muted" }, "No symbol is named so."));
      };
      box.replaceChildren(sought, list);
      box.onkeydown = (event) => { if (event.key === "Escape") close(); };
      draw();
      if (!sought.hidden && !narrow()) sought.focus();
    }

    const nameOf = (path) => path.slice(path.lastIndexOf("/") + 1);
    const dirOf = (path) => path.slice(0, Math.max(path.lastIndexOf("/"), 0));
    /** Says over what shows that something is not committed: `go` goes on with it, and asked first it is `forgot`. */
    const unsentRow = (what, go, forgot) => {
      const row = el("div", { class: "buttons" }, go, el("button", { type: "button", class: "plain", on: { click: () => sure(row, "Discard it?", "Discard", forgot) } }, "Discard"));
      return el("div", { class: "pad waits unsent" }, el("span", {}, what), row);
    };
    // Offers to change the file that shows, once it is on the page.
    let offer = null;
    // Beside its history: to rename and delete the file that shows, or to make one in the directory (DWEB-136).
    const ways = el("span", { class: "may" });
    const besideHistory = () => head.querySelector(".before nav")?.append(ways);
    // In a phone's width these, and what else is seldom done with a file, are behind a button over its text.
    const phone = window.matchMedia?.("(max-width: 599px)");
    const narrow = () => Boolean(phone?.matches) && !roomy();
    /** Puts what is over the file that shows where there is room for it. */
    let seat = () => {};
    const way = (look, label, f) => el("button", { type: "button", on: { click: f } }, icon(look), label);
    /** Nothing is found in what was shown any more. */
    const leaveFinding = () => {
      finding?.element.remove();
      finding = null;
    };
    // Whether markup and drawings are shown as their text.
    let plain = blamed;
    async function file(path, of, is) {
      const pictured = MARKUP.test(path) || IMAGE.test(path);
      if (typeof of.text !== "string" && !IMAGE.test(path)) {
        return el("p", { class: "pad muted" }, outside(onGitHub(), "This file is large or not text: view it on GitHub."));
      }
      const wrapped = el("div", {});
      const holder = el("div", {});
      const said = el("span", { class: "small muted", role: "status" });
      const tools = el("div", { class: "file-tools" });
      const unsent = el("div", {});
      const symbols = el("div", { class: "symbols", hidden: true });
      const change = el("button", { type: "button", hidden: true }, "Edit");
      const rare = el("div", { class: "rare", hidden: true });
      const others = el("button", { type: "button", class: "look", "aria-label": "More for this file", "aria-expanded": "false", on: { click: () => {
        rare.hidden = !rare.hidden;
        others.setAttribute("aria-expanded", String(!rare.hidden));
      } } }, icon("ellipsis"));
      const draw = async () => {
        const preview = pictured && !(plain && typeof of.text === "string");
        const made = !preview && lines(path, of.text);
        const rows = made ? [...made.querySelectorAll(".ln")] : [];
        leaveFinding();
        if (made) finding = finderIn(made, of.text.split("\n").slice(0, rows.length), (i) => rows[i], "the file", markLines);
        const pick = (name, is) => el("button", { type: "button", "aria-pressed": String(plain === is), on: { click: () => {
          plain = is;
          draw();
        } } }, name);
        const either = pictured && typeof of.text === "string" && el("div", { class: "either", role: "group", "aria-label": "Show as" }, pick("Preview", false), pick("Code", true));
        const wrap = !preview && wrapToggle(wrapped, "short");
        const search = made && findButton(finding);
        const declared = made ? outline(path, of.text.split("\n").slice(0, rows.length)) : [];
        symbols.hidden = true;
        const listed = declared.length > 0 && el("button", { type: "button", class: "look", "aria-label": "Symbols", title: "Symbols", "aria-expanded": "false", on: { click: () => {
          symbols.hidden = !symbols.hidden;
          listed.setAttribute("aria-expanded", String(!symbols.hidden));
          if (!symbols.hidden) listSymbols(symbols, declared, () => listed.click());
        } } }, icon("list"));
        const who = !preview && el("button", { type: "button", "aria-pressed": String(blamed), on: { click: () => {
          blamed = !blamed;
          draw();
        } } }, "Blame");
        const copy = typeof of.text === "string" && el("button", { type: "button", on: { click: () => act([copy], said, async () => {
          await window.navigator.clipboard.writeText(of.text);
          return "Copied.";
        }) } }, "Copy");
        const link = el("a", { class: "button", href: raw(path), target: "_blank", rel: "noopener" }, "Raw");
        const arrange = () => {
          if (!narrow()) {
            tools.replaceChildren(...present([either, wrap, el("span", { class: "acts" }, said, change, listed, search, who, copy, link)]));
            if (rare.contains(ways)) besideHistory();
            return;
          }
          // What it is shown as takes the place of these, and a picture has none of them.
          const alone = !either && !wrap;
          rare.replaceChildren(...present([either && [wrap, who], copy, !alone && link, is() && ways]));
          tools.replaceChildren(...present([either || wrap, el("span", { class: "acts" }, change, listed, search, !either && who, alone && link, others), rare, said]));
        };
        arrange();
        // While it is edited, its place has what that needs.
        if (is()) seat = () => { if (tools.contains(change)) arrange(); };
        if (made) {
          wrapped.replaceChildren(made);
          if (blamed) act([], said, () => blame(path, made)).then(() => { if (location.hash) markLines()?.scrollIntoView({ block: "center" }); });
        }
        holder.replaceChildren(wrapped);
        if (IMAGE.test(path) && preview) holder.replaceChildren(el("div", { class: "images" }, el("figure", {}, el("img", { src: raw(path), alt: path }))));
        else if (preview) {
          const read = await rendered(path).catch((error) => el("p", { class: "bad", role: "alert" }, error.message));
          // Its text was asked for meanwhile.
          if (!plain) holder.replaceChildren(el("div", { class: "pad readme" }, read));
        }
      };
      await draw();
      if (typeof of.text === "string" && of.sha && !isSha(ref)) offer = () => once(`${api}/refs`).then(async (known) => {
        const branch = branchOf(known);
        if (!branch) return;
        const user = await login();
        const store = writingStore(`edit/${at}/${branch}/${path}`, user);
        // The text, and what the commit of it says and the new branch it goes to.
        const [kept, saying, into] = [store.of("text", of.sha), store.of("message"), store.of("to")];
        const drop = () => [kept, saying, into].forEach((one) => one.set(""));
        // What a commit without an answer did to the file is not to be done again.
        if (!kept.has() || kept.get() === of.text.replaceAll("\r\n", "\n")) drop();
        const stale = () => kept.has() && kept.code !== of.sha;
        const back = () => {
          waiting();
          return draw().then(markLines);
        };
        const edit = (renames = false) => {
          if (rare.contains(ways)) besideHistory();
          (stale() ? outdated : editing)({ path, of, branch, user, known, kept, saying, into, drop, tools, holder, back, renames });
          unsent.replaceChildren();
        };
        /** Says over the file that there is an edit of it, to go on with or to drop. */
        const waiting = () => {
          const has = kept.has();
          change.hidden = has;
          const go = el("button", { type: "button", on: { click: () => act([go], said, () => edit()) } }, stale() ? "Show it" : "Go on");
          unsent.replaceChildren(...present([has && unsentRow(`You have an edit that is not committed.${stale() ? " The file was changed since." : ""}`, go, () => {
            drop();
            waiting();
          })]));
        };
        const rename = async () => {
          if (!stale()) return edit(true);
          // An edit of an older text can not go with it, and has nowhere to stay.
          if (unsent.firstChild) waiting();
          else await back();
          return sure(unsent.querySelector(".buttons"), "Discard it to rename the file?", "Discard", () => {
            drop();
            waiting();
            edit(true);
          });
        };
        waiting();
        change.addEventListener("click", () => act([change], said, () => edit()));
        if (shown === path) {
          toEdit = () => edit();
          ways.prepend(way("pencil", "Rename", () => act([], said, rename)));
        }
        pencil.hidden = !toEdit;
        // An address can ask to change it.
        const wanted = new URLSearchParams(location.search).get("edit") === "1";
        if (wanted) history.replaceState(history.state, "", to(path) + location.hash);
        if (shown !== path) return;
        if (wanted) await act([change], said, () => edit());
        else if (kept.has() && location.hash) markLines()?.scrollIntoView({ block: "center" });
      }).catch(() => {});
      const last = committed.get(path);
      return [last && told("Committed", last), unsent, tools, symbols, holder];
    }
    /** Says what was done by a commit. */
    const told = (what, { sha, branch }) => el("p", { class: "pad small", role: "status" }, `${what} as `,
      el("a", { href: `/commit/${at}/${sha}` }, el("code", {}, sha.slice(0, 7))), ` to ${branch}.`);

    /**
     * Offers to delete the file `of` at `path`, or to make one in the directory there, where the reader may, and
     * to go on with one begun there.
     */
    async function offerWays(path, of, is) {
      const known = await once(`${api}/refs`);
      const branch = branchOf(known);
      const user = branch && await login();
      if (!branch || !is()) return;
      const where = { path, branch, user, known };
      // Beside a repository's branches and releases a phone has no room for its name.
      ways.append(of ? way("bin", "Delete", () => deleting(where, of))
        : way("new-file", path ? "New file" : el("span", { class: "word" }, "New file"), () => making(where)));
      if (of) return;
      const { kept, called, drop } = newIn(where);
      const name = nameOf(called.get());
      if (!kept.get() && !name) return;
      const begun = unsentRow(`You have a new file${name && `, ${name},`} that is not committed.`,
        el("button", { type: "button", on: { click: () => making(where) } }, "Go on"), () => {
          drop();
          begun.remove();
        });
      // Over the tree, which a narrow window has before what is in the directory.
      head.append(begun);
    }
    /** What is kept of the edit of the file at `path`, or with a "/" after it of a new one there. */
    const editOf = ({ path, branch, user }) => {
      const store = writingStore(`edit/${at}/${branch}/${path}`, user);
      const [kept, called, saying, into] = ["text", "path", "message", "to"].map((name) => store.of(name));
      return { kept, called, saying, into, drop: () => [kept, called, saying, into].forEach((one) => one.set("")) };
    };
    const newIn = ({ path, ...where }) => editOf({ ...where, path: path && `${path}/` });
    /** Asks over the file for what commits that it is deleted. */
    function deleting({ path, ...where }, of) {
      const unkept = () => {
        let now = "";
        return { get: () => now, set: (text) => { now = text; } };
      };
      const from = pressed;
      const { kept, drop } = editOf({ path, ...where });
      const cancel = el("button", { type: "button", class: "plain", on: { click: () => {
        form.remove();
        from?.focus({ preventScroll: true });
      } } }, "Cancel");
      const form = committing({ ...where, saying: unkept(), into: unkept(), drop, usual: () => `Delete ${nameOf(path)}`, verb: "Delete",
        change: () => ({ path, was: of.sha }), done: (commit, still) => moveOn(commit, still, { gone: path }) }, cancel);
      form.classList.add("deletes");
      if (kept.has()) form.prepend(el("p", { class: "small wait" }, "Your edit of it is deleted too."));
      body.querySelector(".deletes")?.remove();
      body.prepend(form);
      form.focus({ preventScroll: true });
      form.scrollIntoView({ block: "nearest" });
    }
    /** Puts what a new file is written in, in the place of what the directory at `path` has. */
    function making({ path, ...where }) {
      const [tools, holder] = [el("div", { class: "file-tools" }), el("div", {})];
      head.querySelector(".unsent")?.remove();
      box.classList.add("reading");
      body.replaceChildren(tools, holder);
      editing({ ...where, ...newIn({ path, ...where }), path: path && `${path}/`, of: { text: "" }, tools, holder, back: () => open(path) });
    }
    /** Has the list of files as `commit` left it, without `gone` and with `made`, and goes there when what it was done to is `still` shown. */
    async function moveOn(commit, still, { gone, made, size }) {
      await listAll().catch(() => {});
      if (folders) {
        list.files = [...list.files.filter(([name]) => name !== gone && name !== made), ...(made ? [[made, size]] : [])];
        folders = foldersOf(list.files);
      } else answers.clear();
      roots = grow();
      if (made) committed.set(made, commit);
      if (!still) return;
      let path = made || dirOf(gone);
      // Its directory goes with the last file in it.
      const isThere = async (dir) => (folders ? folders.has(dir) : read(dir).then(() => true, (error) => error.status !== 404));
      while (path && !made && !(await isThere(path))) path = dirOf(path);
      history.replaceState(null, "", to(path));
      await open(path, { said: !made && told(`Deleted ${nameOf(gone)}, committed`, commit) });
    }
    /** The branch that shows, where the reader may commit to the repository. */
    const branchOf = (known) => (!known.canWrite ? null : !ref ? known.default
      : known.branches.includes(ref) || (known.more && !known.tags.includes(ref)) ? ref : null);

    const linesOf = (all) => (all ? (all.endsWith("\n") ? all.slice(0, -1) : all).split("\n") : []);
    /** What makes `now` of `was`, the text of the file at `path`, drawn as a diff. */
    function changes(path, was, now) {
      const rows = lineChanges(linesOf(was), linesOf(now));
      const [grammarOf, differ, within] = [grammar(path), wordsIn(rows), { was: {}, now: {} }];
      const drawn = el("div", { class: "diff whole" }, rows.map((row, i) => {
        if (row.kind === "@") {
          [within.was, within.now] = [{}, {}];
          return el("div", { class: "gap" }, plural(row.skipped, "unchanged line"));
        }
        const cell = code(row.text, grammarOf, row.kind === "-" ? within.was : within.now, differ.get(i));
        if (row.kind === " ") within.was = { open: within.now.open };
        return el("div", { class: { "+": "ln add", "-": "ln del", " ": "ln" }[row.kind] }, el("span", { class: "n" }, String(row.now || row.was)),
          el("span", { class: "s" }, row.kind.trim()), cell);
      }));
      drawn.style.setProperty("--digits", String(String(Math.max(linesOf(was).length, linesOf(now).length)).length));
      byFours(drawn, linesOf(now));
      return drawn;
    }

    /** Shows how the edit kept of a file differs from what the file is by now: it can be copied, not committed. */
    function outdated({ path, of, kept, tools, holder, back }) {
      marked.hidden = true;
      const said = el("span", { class: "small muted", role: "status" });
      const drawn = changes(path, of.text.replaceAll("\r\n", "\n"), kept.get());
      const copy = el("button", { type: "button", on: { click: () => act([copy], said, async () => {
        await window.navigator.clipboard.writeText(kept.get());
        return "Copied.";
      }) } }, "Copy");
      tools.replaceChildren(wrapToggle(drawn, "short"), el("span", { class: "acts" }, said, el("button", { type: "button", class: "plain", on: { click: back } }, "Back to the file"), copy));
      holder.replaceChildren(el("div", { class: "pad small" }, "The file was changed since you wrote this, so it can not be committed. This is what it would change now:"), drawn);
      tools.scrollIntoView({ block: "nearest" });
    }

    /**
     * The form that commits what `change` gives, by `verb`: `over`, the message, which is `usual()` until another
     * is written, where it goes, to `branch` or a new one, and `other` beside its button. `done` is given the
     * commit, and whether what it was done to is still shown.
     */
    function committing({ branch, user, known, saying, into, drop, usual, verb, change, done }, other, over) {
      const here = shown;
      const message = el("input", { type: "text", "aria-label": "Commit message", placeholder: "Commit message", maxlength: 256, on: { input: () => saying.set(message.value === usual() ? "" : message.value) } });
      const fill = () => { message.value = saying.get() || usual(); };
      fill();
      over?.addEventListener("input", fill);
      let n = 1;
      while (known.branches.includes(`${user}-patch-${n}`)) n += 1;
      const free = `${user}-patch-${n}`;
      const name = el("input", { type: "text", "aria-label": "New branch", placeholder: "New branch", hidden: !into.get(), autocapitalize: "off", autocorrect: "off", spellcheck: "false", on: { input: () => into.set(name.value || free) } });
      name.value = into.get() || free;
      const where = (is, ...label) => el("label", {}, el("input", { type: "radio", name: `where-${verb}`, checked: is === Boolean(into.get()), on: { change: () => {
        name.hidden = !is;
        into.set(is ? name.value || free : "");
      } } }), el("span", {}, label));
      const place = el("div", { class: "commit-to", role: "group", "aria-label": "Where to commit" },
        where(false, "To ", el("b", {}, branch)), where(true, "To a new branch, for a pull request"));
      const status = el("span", { class: "small muted", role: "status" });
      const commit = el("button", { type: "button", class: "primary", on: { click: () => act([commit, other], status, async () => {
        if (!message.value.trim()) throw new Error("Say what the change is first.");
        const fresh = !name.hidden && name.value.trim();
        if (!name.hidden && !fresh) throw new Error("Name the branch first.");
        const { commit: sha } = await send(`${api}/edit`, { branch, message: message.value, ...change(), ...(fresh && { to: fresh }) });
        drop();
        if (fresh) location.assign(`/pr/${at}/new?${new URLSearchParams({ head: fresh, base: branch })}`);
        else await done({ sha, branch }, shown === here);
      }) } }, verb);
      return el("div", { class: "pad edit", role: "group", tabindex: "-1", "aria-label": verb }, over, message, place, name, el("div", { class: "buttons" }, commit, other, status));
    }

    /**
     * Puts the file's text in a box to change, in place of `tools` and what is in `holder`, then shows
     * what that changes with the ways to commit it (DWEB-92). One without a blob is a new one, named over
     * its text, and one that `renames` is named with what commits it (DWEB-136).
     */
    function editing({ path, of, kept, called, drop, tools, holder, back, renames, ...where }) {
      // A text box has one kind of line ending: the file's is put back.
      const parts = (end) => of.text.split(end).length;
      const crlf = parts("\r\n") > 1;
      const text = of.text.replaceAll("\r\n", "\n");
      if (text.includes("\r") || (crlf && parts("\r\n") !== parts("\n"))) {
        throw Object.assign(new Error("Its line endings are of more than one kind, which can not be kept here."), { github: `https://github.com/${at}/edit/${where.branch}/${path}` });
      }
      marked.hidden = true;
      let name = called?.get() || path;
      const field = () => {
        const input = el("input", { type: "text", "aria-label": "Name of the file", placeholder: "Name, e.g. docs/guide.md", autocapitalize: "off", autocorrect: "off", spellcheck: "false", on: { input: () => {
          name = input.value.trim();
          called?.set(name);
        } } });
        input.value = name;
        return input;
      };
      const naming = !of.sha && field();
      const said = el("span", { class: "small muted", role: "status" });
      const box = el("textarea", { class: "source", "aria-label": `Text of ${of.sha ? path : "the file"}`, placeholder: !of.sha && "Text of the file", autocapitalize: "off", autocorrect: "off", autocomplete: "off", spellcheck: "false" });
      box.value = kept.has() ? kept.get() : text;
      box.addEventListener("input", () => (box.value === text ? kept.set("") : kept.set(box.value, true)));
      const wrapped = el("div", {}, box, indents(box));
      const leaves = () => {
        drop();
        back();
      };
      const bar = (...made) => tools.replaceChildren(...present(made));
      const usual = () => (naming ? `Create ${nameOf(name)}` : !renames ? `Update ${nameOf(path)}`
        : `Rename ${nameOf(path)} to ${dirOf(name) === dirOf(path) ? nameOf(name) : name}`);
      const write = () => {
        bar(wrapToggle(wrapped, "short"), el("span", { class: "acts" }, said,
          el("button", { type: "button", class: "plain", on: { click: function () {
            if (box.value === text) leaves();
            else sure(this.parentElement, "Discard what you changed?", "Discard", leaves);
          } } }, "Cancel"),
          el("button", { type: "button", class: "primary", on: { click: review } }, "Review")));
        holder.replaceChildren(...present([naming && el("div", { class: "pad edit" }, naming), wrapped]));
      };
      const review = () => {
        const now = box.value;
        const same = now === text;
        said.textContent = naming ? (!nameOf(name) ? "Name the file first." : "") : same && !renames ? "Nothing is changed." : "";
        if (said.textContent) return;
        const change = () => {
          const file = list?.files.find(([is]) => is !== path && name.startsWith(`${is}/`));
          if (file) throw new Error(`${file[0]} is a file, not a directory.`);
          if (renames && name === path) throw new Error("Give it another name first.");
          return { path: name, ...(renames && { from: path }), was: of.sha, text: crlf ? now.replaceAll("\n", "\r\n") : now };
        };
        const done = (commit, still) => {
          if (name !== path) return moveOn(commit, still, { gone: renames && path, made: name, size: new Blob([now]).size });
          committed.set(path, commit);
          return still && open(path);
        };
        const again = el("button", { type: "button", class: "plain", on: { click: () => {
          if (renames && same) {
            leaves();
            return;
          }
          // It is no longer to be renamed either.
          if (renames) [renames, name] = [false, path];
          write();
          if (roomy()) box.focus();
        } } }, renames && same ? "Cancel" : "Back to the text");
        const over = renames ? field() : null;
        const form = committing({ ...where, drop, usual, verb: "Commit", change, done }, again, over);
        const drawn = !same && changes(name, text, now);
        bar(drawn && wrapToggle(drawn, true));
        const ended = of.sha && text.endsWith("\n") !== now.endsWith("\n") && el("p", { class: "pad small muted" },
          now.endsWith("\n") ? "It ends with a line break now." : "It does not end with a line break any more.");
        holder.replaceChildren(...present([form, drawn, ended]));
        (over || form).focus({ preventScroll: true });
        tools.scrollIntoView({ block: "nearest" });
      };
      if (renames) {
        review();
        return;
      }
      const [, line] = /^#L(\d+)/.exec(location.hash) || [];
      write();
      tools.scrollIntoView({ block: "nearest" });
      if (naming) naming.focus({ preventScroll: true });
      else if (line) {
        const before = box.value.split("\n").slice(0, Number(line) - 1).join("\n").length + (Number(line) > 1 ? 1 : 0);
        box.focus({ preventScroll: true });
        box.setSelectionRange(before, before);
        // Near enough where lines wrap, and right where they do not.
        box.scrollTop = Math.max((box.scrollHeight * (Number(line) - 1)) / box.value.split("\n").length - box.clientHeight / 3, 0);
      } else if (roomy()) box.focus({ preventScroll: true });
    }
    /** Ends once the readme of the directory shown is, which comes after its entries. */
    let readmeHere = null;
    /** A directory's entries, which the tree has in a narrow window, and what its readme says. */
    async function directory(path, is) {
      const all = await entries(path);
      const readme = all.find((e) => !e.dir && /^readme(\.(md|markdown|rst|adoc|org|txt))?$/i.test(e.name));
      const about = el("div", {});
      readmeHere = readme && rendered(readme.path).then((made) => {
        if (is()) about.replaceChildren(el("section", { class: "readme box" }, el("h2", {}, el("a", { href: to(readme.path) }, readme.name)), made));
      }, () => {});
      return [all.length ? el("div", { class: "listing" }, all.map((e) => el("a", { class: `row entry ${e.dir ? "dir" : fileKind(e.name)}`, href: to(e.path) },
        icon(e.dir ? "folder" : "file"), el("b", {}, e.name), !e.dir && el("span", { class: "muted small" }, e.size === null ? "submodule" : sized(e.size)))))
        : el("p", { class: "pad muted" }, "Nothing here."), about];
    }

    let shown = null;
    let turns = 0;
    /** Shows what is at `path`: `push` when it is gone to, or `top` as far down as it was left. */
    async function open(path, { push = false, hash = "", top = null, said = null } = {}) {
      turns += 1;
      const mine = turns;
      const is = () => mine === turns && current();
      if (push) {
        history.replaceState({ top: window.scrollY }, "");
        history.pushState(null, "", to(path) + hash);
      }
      // Something else is gone to than where the page was left.
      if (push || top !== null) bound = null;
      shown = path;
      if (!path && !about.firstChild) tell();
      masthead();
      document.title = `${path || repo} - ${at}`;
      if (!roomy()) box.classList.remove("turned");
      body.classList.add("stale");
      leaveFinding();
      readmeHere = null;
      const parts = path ? path.split("/") : [];
      const last = el("div", { class: "latest small muted" });
      const facts = el("span", { class: "muted small" });
      const from = box.contains(document.activeElement);
      try {
        // Until all files are listed, what is read as one is known to be a file.
        if (!list && !(path && (await read(path).catch(() => ({}))).file)) {
          if (!listing) roots = grow();
          await listAll();
        }
        const dir = await isDir(path);
        const missing = folders && !dir && !list.files.some(([name]) => name === path);
        if (missing) throw new Error(`There is no ${path} here${ref ? ` at ${shortRef(ref)}` : ""}.`);
        const module = folders && list.files.some(([name, bytes]) => name === path && bytes === null);
        if (/^#(L\d|find=)/.test(location.hash)) plain = true;
        const of = dir || module ? null : (await read(path)).file;
        [offer, toEdit] = [null, null];
        ways.replaceChildren();
        const revealed = reveal(path);
        if (dir) await revealed;
        const made = module ? el("p", { class: "pad muted" }, outside(onGitHub(), "This is another repository, kept as a submodule: view it on GitHub."))
          : dir ? await directory(path, is) : await file(path, of, is);
        if (!is()) return;
        if (of) facts.textContent = [typeof of.text === "string" && plural(of.text.split("\n").length - (of.text.endsWith("\n") ? 1 : 0), "line"), sized(of.size)].filter(Boolean).join(", ");
        const hidden = hides((of?.text || "").split("\n"));
        if (hidden) facts.append(", ", hidden);
        box.classList.toggle("reading", !dir);
        body.replaceChildren(...present([made, marked]));
        offer?.();
        if ((dir || of?.sha) && !isSha(ref)) offerWays(path, of, is).catch(() => {});
      } catch (error) {
        if (!is()) return;
        if (error.signedOut) {
          fail(error);
          return;
        }
        box.classList.remove("reading");
        body.replaceChildren();
        // Over the tree, which in a narrow window is longer than the screen.
        said = [el("p", { role: "alert" }, error.message),
          el("p", { class: "buttons" }, el("button", { type: "button", on: { click: () => open(path) } }, "Try again"), outside(onGitHub(), "Open on GitHub"))];
      }
      body.classList.remove("stale");
      const heading = el("h1", { class: "crumbs", tabindex: "-1" }, parts.length ? el("a", { href: to("") }, repo) : repo,
        parts.flatMap((part, i) => [el("span", { class: "muted" }, " / "), i === parts.length - 1 ? el("span", {}, bared(part)) : el("a", { href: to(parts.slice(0, i + 1).join("/")) }, bared(part))]));
      head.replaceChildren(...present([el("div", { class: "line" }, beside, heading,
        ref && el("span", { class: "at-ref small muted" }, icon("branch"), " ", bared(shortRef(ref))), facts), said, !path && about, el("div", { class: "before" }, last, el("nav", { "aria-label": "Before this" },
        // Beside the last commit of a file its picture says it on a phone.
        el("a", { href: `/commits/${at}${String(query(path)) && `?${query(path)}`}` }, icon("past"), el("span", { class: box.classList.contains("reading") && "word" }, "History")),
        !path && el("a", { href: `/branches/${at}` }, icon("branch"), "Branches"),
        !path && el("a", { href: `/releases/${at}` }, icon("release"), "Releases"), !body.contains(ways) && ways))]));
      // What was pressed is gone, or hidden with the tree in a narrow window.
      const hidden = !roomy() && box.classList.contains("reading") && side.contains(document.activeElement);
      if (hidden || (from && document.activeElement === document.body)) heading.focus({ preventScroll: true });
      once(`${api}/latest?${query(path, asOf(path))}`).then((commit) => {
        if (!is() || !commit) return;
        last.replaceChildren(...present([avatar({ avatarUrl: commit.avatarUrl }), el("b", {}, commit.author || "ghost"),
          el("a", { href: `/commit/${at}/${commit.sha}` }, titled(commit.message)),
          el("span", { title: new Date(commit.date).toLocaleString() }, ago(commit.date, Date.now()))]));
      }, () => {});
      const [, sought] = /^#find=(.+)$/.exec(location.hash) || [];
      if (sought) {
        // GitHub's search gives a line without its number: the address names it by that from here.
        const n = [...body.querySelectorAll(".ln > .c")].findIndex((cell) => cell.textContent.trim() === decoded(sought).trim());
        history.replaceState(history.state, "", to(path) + (n < 0 ? "" : `#L${n + 1}`));
      }
      const line = markLines();
      if (bound || top !== null) {
        await readmeHere;
        if (!is()) return;
        // One who read on meanwhile is not taken back.
        if (bound && window.scrollY > 0) bound = null;
      }
      if (top !== null) window.scrollTo(0, top);
      else if (line) line.scrollIntoView({ block: "center" });
      else if (path && !roomy() && !box.classList.contains("reading")) tree.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
      else if (push && box.getBoundingClientRect().top < 0) box.scrollIntoView({ block: "start" });
    }

    // A link to something else in the repository at the same ref is gone to in the page.
    box.addEventListener("click", (event) => {
      const link = event.target.closest("a[href]");
      if (!link || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || link.target) return;
      const url = new URL(link.href);
      if (url.pathname !== location.pathname || url.searchParams.has("find") || (url.searchParams.get("ref") || "") !== ref) return;
      event.preventDefault();
      const path = url.searchParams.get("path") || "";
      const node = tree.contains(link) ? nodes.get(path) : null;
      if (node?.entry.dir) {
        node.turn(link.getAttribute("aria-expanded") !== "true");
        return;
      }
      leave();
      picker.open = false;
      open(path, { push: path !== shown || url.hash !== location.hash, hash: url.hash });
    });
    // It is asked for as the finger lands, which is a moment before the click.
    side.addEventListener("pointerdown", (event) => {
      const link = event.target.closest(".node:not(.dir)");
      if (link) read(new URL(link.href).searchParams.get("path")).catch(() => {});
    });
    tree.addEventListener("keydown", walk);
    found.addEventListener("keydown", walk);

    /** Fills the tree, once all files are listed, and gives what is at its top. */
    const grow = () => {
      const put = () => {
        cut.hidden = !list.more;
        if (list.more) {
          wanted.placeholder = "Find text";
          wanted.setAttribute("aria-label", "Find text in the code");
        }
        if (wanted.value) wanted.dispatchEvent(new window.Event("input"));
        return fill(tree, "", 0);
      };
      if (list) return put();
      tree.replaceChildren(el("p", { class: "small muted wait-here" }, "Loading..."));
      return listAll().then(put, (error) => {
        tree.replaceChildren(el("p", { class: "small bad" }, error.message), el("button", { type: "button", on: { click: () => {
          roots = grow();
          reveal(shown);
        } } }, "Try again"));
        return [];
      });
    };
    // A file is shown as soon as it is here, before the list of all when that takes longer.
    const first = !again && await Promise.race([early, known.then(() => false, () => early)]);
    if (!first && !(await known)) return;
    // Read again, what shows stays until all of it is here.
    if (again && named()) await read(named()).catch((error) => { if (error.status !== 404) throw error; });
    if (!current()) return;
    let roots = grow();
    show(box);
    history.scrollRestoration = "manual";
    const back = (event) => {
      if (named() === shown) markLines();
      else open(named(), { top: event.state?.top ?? 0 });
    };
    const keyed = (event) => {
      if (event.key !== "t" || event.metaKey || event.ctrlKey || event.altKey || event.target.closest?.("input, textarea, select")) return;
      event.preventDefault();
      box.classList.remove("turned");
      wanted.focus();
    };
    const turned = () => seat();
    window.addEventListener("popstate", back);
    document.addEventListener("keydown", keyed);
    phone?.addEventListener?.("change", turned);
    const gone = unkey;
    unkey = () => {
      gone();
      window.removeEventListener("popstate", back);
      document.removeEventListener("keydown", keyed);
      phone?.removeEventListener?.("change", turned);
      history.scrollRestoration = "auto";
    };
    await open(named());
  }

  /** What `row` makes of the first of the pages `read` gives, and of the others by "Load more". */
  async function paged(read, row, none) {
    const list = el("div", {});
    const status = el("span", { class: "small", role: "status" });
    let page = 0;
    const more = el("button", { type: "button", on: { click: () => act([more], status, async () => {
      await add();
      deep.set("", page);
    }) } }, "Load more");
    const foot = el("p", { class: "pad buttons" }, more, status);
    const add = async () => {
      const found = await read(page + 1);
      list.append(...found.rows.map(row));
      foot.hidden = !found.more;
      page += 1;
    };
    await add();
    while (!foot.hidden && page < deep.get("")) await add();
    return [list.childNodes.length ? list : el("p", { class: "pad muted" }, none), foot];
  }

  /** The commits of a ref, or those of it that changed a path, the latest first (DWEB-77). */
  async function commitsPage(owner, repo) {
    const at = `${owner}/${repo}`;
    const asked = new URLSearchParams(location.search);
    const ref = asked.get("ref") || "";
    const path = (asked.get("path") || "").replace(/^\/+|\/+$/g, "");
    const of = (is, name = path) => new URLSearchParams({ ...(is && { ref: is }), ...(name && { path: name }) });
    const to = (is, name = path) => `/commits/${at}${String(of(is, name)) && `?${of(is, name)}`}`;
    const made = await refRead(at, ref, path, () => paged((page) => ask(`/api/repo/${at}/history?${new URLSearchParams([...of(ref), ["page", page]])}`), (c) =>
      el("div", { class: "two" }, commitRow(c, `/commit/${at}/${c.sha}`),
      path && el("a", { class: "then", href: `/code/${at}?${of(c.sha)}`, title: "As it was then", "aria-label": `${path} at ${c.sha.slice(0, 7)}` }, icon("file"))), "No commits."), to);
    if (!made) return;
    document.title = `History${path && ` of ${path}`} - ${at}`;
    let known;
    const refs = () => {
      known = known || ask(`/api/repo/${at}/refs`).catch((error) => { known = null; throw error; });
      return known;
    };
    show(el("header", { class: "pad" }, el("h1", {}, "History"),
      el("div", { class: "facts small" }, refPicker(ref, refs, (name) => to(name)),
        el("a", { href: `/code/${at}${String(of(ref)) && `?${of(ref)}`}` }, path ? filePath(path) : "All files"))), made);
  }

  /** A repository's branches, the one committed to last first (DWEB-89). */
  async function branchesPage(owner, repo) {
    const at = `${owner}/${repo}`;
    const { base, branches, more } = await ask(`/api/repo/${at}/branches`);
    document.title = `Branches - ${at}`;
    const now = Date.now();
    const code = (name) => `/code/${at}${name === base ? "" : `?${new URLSearchParams({ ref: name })}`}`;
    const row = (b) => el("div", { class: "two" },
      el("a", { class: "row", href: code(b.name) }, el("b", {}, parted(b.name), b.name === base && el("span", { class: "muted small" }, " default")),
        el("span", { class: "facts small" }, b.merged && chip({ state: "MERGED" }), by(b.author && { login: b.author, avatarUrl: b.avatarUrl }, b.date, now), el("span", { class: "muted" }, titled(b.message || "")))),
      b.name !== base && (b.pull || b.merged ? el("a", { class: "then", href: `/pr/${at}/${b.pull || b.merged}` }, `#${b.pull || b.merged}`)
        : el("a", { class: "then", href: `/compare/${at}/${encodeURIComponent(base)}...${encodeURIComponent(b.name)}`, "aria-label": `Compare ${b.name}` }, "Compare")));
    // The default one is where the others are from.
    const ordered = [...branches.filter((b) => b.name === base), ...branches.filter((b) => b.name !== base)];
    const list = el("div", {});
    const input = el("input", { type: "search", placeholder: "Find a branch", "aria-label": "Find a branch", autocapitalize: "off", autocorrect: "off", spellcheck: "false" });
    const draw = () => {
      const words = input.value.trim().toLowerCase();
      const some = ordered.filter((b) => b.name.toLowerCase().includes(words));
      list.replaceChildren(...present([some.map(row),
        !some.length && el("p", { class: "pad muted" }, words ? "None of these is named so." : "No branches."),
        more && el("p", { class: "pad small muted" }, words ? `Not all are listed: Enter goes to ${input.value.trim()}.` : "Not all are listed: type the name of another.")]));
    };
    input.addEventListener("input", draw);
    draw();
    show(el("header", { class: "pad" }, el("h1", {}, "Branches")),
      (more || branches.length > 5) && el("form", { class: "open", role: "search", on: { submit: (event) => {
        event.preventDefault();
        const name = input.value.trim();
        if (name) location.assign(code(name));
      } } }, input), list);
  }

  /** A repository's releases, or the one of a tag (DWEB-79). */
  async function releasesPage(owner, repo) {
    const at = `${owner}/${repo}`;
    const asked = new URLSearchParams(location.search);
    let tag = asked.get("tag");
    // A notification names one by its id. All are listed when that one can not be read.
    const known = !tag && asked.get("id") && await ask(`/api/repo/${at}/releases?${new URLSearchParams({ id: asked.get("id") })}`).catch(() => null);
    if (known) {
      tag = known.rows[0].tag;
      window.history.replaceState(window.history.state, "", `${location.pathname}?${new URLSearchParams({ tag })}`);
      masthead();
    }
    const compare = (from, to, label) => el("a", { href: `/compare/${at}/${encodeURIComponent(from)}...${encodeURIComponent(to)}` }, label);
    // The one listed before is compared with the next one out, which is older.
    let newer = null;
    let latest = null;
    const row = (release) => {
      const { name, isDraft, isPrerelease, author, date, bodyHTML, assets } = release;
      const out = !isDraft;
      const is = !tag && out && !isPrerelease && !latest;
      if (is) latest = release;
      const facts = el("div", { class: "facts small muted" }, el("span", {}, icon("release"), " ", release.tag),
        by(author && { login: author, avatarUrl: release.avatarUrl }, date, Date.now()));
      const links = out && el("div", { class: "facts links small" },
        el("a", { href: `/code/${at}?${new URLSearchParams({ ref: release.tag })}` }, "Browse code"),
        is && compare(release.tag, "HEAD", "Unreleased"));
      if (out) {
        newer?.links.append(compare(release.tag, newer.tag, `Since ${release.tag}`));
        newer = { tag: release.tag, links };
      }
      const made = card(el("span", { class: "release-name" }, el("b", {}, titled(name || release.tag)),
        is && el("span", { class: "chip small open" }, "latest"), isDraft && el("span", { class: "chip small draft" }, "draft"),
        isPrerelease && el("span", { class: "chip small draft" }, "pre-release")), Boolean(tag) || is,
      facts, links, bodyHTML && clamped(text(bodyHTML)),
      assets.length > 0 && card(`Assets (${assets.length})`, assets.length <= 3, assets.map((a) => el("a", { class: "row", href: a.url, rel: "noopener" },
        el("b", {}, a.name), el("span", { class: "facts small muted" }, el("span", {}, sized(a.size)), el("span", {}, plural(a.downloads, "download")))))));
      return made;
    };
    const made = await paged(async (page) => known || ask(`/api/repo/${at}/releases?${new URLSearchParams(tag ? { tag } : { page })}`), row, "No releases yet.");
    // One that only tags its versions has those to look at.
    const tags = el("div", {});
    if (!tag && !newer) ask(`/api/repo/${at}/refs`).then((refs) => {
      if (refs.tags.length) tags.replaceChildren(card(`Tags (${refs.tags.length})`, true, refs.tags.map((name) => el("a", { class: "row", href: `/code/${at}?${new URLSearchParams({ ref: name })}` }, el("b", {}, name)))));
    }, () => {});
    document.title = `${tag || "Releases"} - ${at}`;
    show(el("header", { class: "pad" }, el("h1", {}, tag ? "Release" : "Releases"), tag && el("div", { class: "facts small" }, el("a", { href: `/releases/${at}` }, "All releases"))), made, tags);
  }

  /**
   * Which changes the files show, as the address says: all, those since the user's last review, or
   * a commit's (DWEB-24). With that the list of the commits, what the one shown says, and the steps
   * to those beside it (DWEB-93). `load` shows the files of a range, or all.
   */
  function rangePicker(page, load) {
    const { api, pull } = page;
    const { history } = window;
    const reviewed = pull.viewerLatestReview?.commit?.oid;
    const head = pull.headRefOid;
    const since = reviewed && reviewed !== head && el("option", { value: "since" }, "Since your last review");
    const group = el("optgroup", {});
    // The one shown while it is not listed, or not at all: a push may have taken it away.
    const other = el("option", { value: "other" });
    const select = el("select", { "aria-label": "Changes shown" },
      el("option", { value: "" }, "All changes"), since);
    const title = el("span", {});
    const list = el("div", { class: "commits" });
    const commits = card(title, false, list);
    const one = el("section", { class: "one", "aria-label": "The commit shown", hidden: true });
    const element = el("div", { class: "range" }, select, one);
    const steps = el("div", {});

    /**
     * What the address with `search` shows: "" for all, "since" the review, or a commit's SHA or the start of it,
     * with ".." what came after that one.
     */
    const valueOf = (search) => {
      const asked = new URLSearchParams(search);
      const [from, one] = ["since", "commit"].map((name) => /^[0-9a-f]{7,40}$/.exec(asked.get(name) || "")?.[0]);
      if (asked.get("since") && since && (!from || reviewed.startsWith(from))) return "since";
      return from ? `${from}..` : one || "";
    };
    /** The commit whose later changes are what `value` shows, if they are. */
    const afterOf = (value) => (value.endsWith("..") ? value.slice(0, -2) : null);
    const to = (value) => location.pathname + (value === "since" ? "?since=review" : afterOf(value) ? `?since=${afterOf(value)}` : value && `?commit=${value}`);
    let shown = "";
    /** The commits, newest first, once they are here, and how the checks of each went. */
    let listed = null;
    let went = {};
    const total = () => pull.commits?.totalCount ?? listed?.length;
    const checksOf = (sha) => state(sha === (page.tip || head) ? outcome(rollup(pull)) : went[sha], "checks ");

    const marks = new Map();
    const mark = () => { for (const [sha, holder] of marks) holder.replaceChildren(...present([checksOf(sha)])); };
    const drawTitle = () => { title.textContent = total() === undefined ? "Commits" : `Commits (${total()})`; };
    function drawList() {
      marks.clear();
      list.classList.toggle("many", listed.length > 10);
      const after = since ? listed.findIndex((c) => c.sha === reviewed) : -1;
      list.replaceChildren(...present([listed.map((c, i) => {
        marks.set(c.sha, el("span", {}));
        return el("div", { class: "two" }, commitRow(c, to(c.sha), i < after && el("span", { class: "wait" }, "since your review"), marks.get(c.sha)),
          i > 0 && el("a", { class: "then", href: to(c.sha === reviewed ? "since" : `${c.sha}..`), "aria-label": `Changes since ${c.sha.slice(0, 7)}` }, "Since"));
      }),
      !listed.length && el("p", { class: "muted" }, "No commits."),
      total() > listed.length && el("p", { class: "small muted" }, `GitHub gives ${listed.length} of them here. `, outside(`${pull.url}/commits`, `All ${total()} are on GitHub`))]));
      mark();
    }

    /** What was read of a range, by what it was asked with: it stays so. */
    const reads = new Map();
    const whole = new Map();
    function read({ from, to }) {
      const asks = `${from ? `from=${from}&` : ""}to=${to}`;
      if (!reads.has(asks)) {
        reads.set(asks, ask(`${api}/range?${asks}`).then((found) => {
          if (!from) whole.set(to, found);
          if (shown === to) draw();
          return found;
        }, (error) => {
          reads.delete(asks);
          throw error;
        }));
      }
      return reads.get(asks);
    }

    /** Shows what is picked, and of a commit what it says. */
    function draw() {
      const after = afterOf(shown);
      const is = shown !== "" && shown !== "since" && !after;
      const n = (is || after) && listed ? listed.findIndex((c) => c.sha.startsWith(after || shown)) : -1;
      const { files, commit } = whole.get(shown) || {};
      const c = { sha: after || shown, message: "", ...listed?.[n], ...commit };
      const short = c.sha.slice(0, 7);
      if (after || (is && n < 0)) {
        other.textContent = `${after ? "Since " : ""}${short} ${c.message}`;
        select.append(other);
        select.value = "other";
      } else {
        other.remove();
        select.value = is ? listed[n].sha : shown;
      }
      // One commit is all the changes.
      select.hidden = !shown && !since && total() === 1;
      [...list.querySelectorAll("a.row")].forEach((row, i) => (is && i === n ? row.setAttribute("aria-current", "true") : row.removeAttribute("aria-current")));
      one.hidden = !is;
      element.classList.toggle("pad", is || !select.hidden);
      if (!is) {
        steps.replaceChildren();
        return;
      }
      const [older, newer] = n < 0 ? [] : [listed[n + 1], listed[n - 1]];
      const step = (beside, label) => (beside ? el("a", { class: "button", href: to(beside.sha), "aria-label": `${label} commit` }, label)
        : el("button", { type: "button", disabled: true, "aria-label": `${label} commit` }, label));
      const sum = (of) => files.reduce((sum, file) => sum + (file[of] || 0), 0);
      // The keyboard stays on the step it took.
      const held = one.contains(document.activeElement) && document.activeElement.textContent;
      one.replaceChildren(...present([
        el("div", { class: "buttons" }, step(older, "Previous"), step(newer, "Next"), el("a", { class: "button", href: to("") }, "All changes")),
        el("h2", {}, c.message ? titled(c.message, true) : short),
        el("div", { class: "facts small" }, (c.author || c.date) && madeBy(c),
          outside(`${pull.url}/commits/${c.sha}`, el("code", {}, short), " on GitHub"),
          n >= 0 && listed.length === total() && el("span", { class: "muted" }, `${listed.length - n} of ${listed.length}`),
          files && [el("span", {}, plural(files.length, "file")), counts({ additions: sum("additions"), deletions: sum("deletions") })],
          checksOf(c.sha)),
        listed && n < 0 && listed.length === total() && el("p", { class: "small wait" }, "This commit is not one of the pull request's any more."),
        c.body && clamped(el("pre", { class: "message" }, leading(c.body))),
      ]));
      if (held) [...one.querySelectorAll("a, button")].find((b) => b.textContent === held)?.focus({ preventScroll: true });
      const last = (value, label, name) => el("a", { class: "button", href: to(value) }, el("span", { class: "small muted" }, label), el("span", { class: "name" }, name));
      steps.replaceChildren(el("nav", { class: "steps", "aria-label": "Commits" },
        older && last(older.sha, "Previous commit", titled(older.message)),
        newer ? last(newer.sha, "Next commit", titled(newer.message)) : last("", "Back to", "All changes")));
    }

    /** How the checks of the commits before the head went, asked for once a commit is looked for. */
    let asked = null;
    const readChecks = () => {
      if (total() === 1) return;
      asked = asked || ask(`${api}/commits/checks`).then((found) => {
        went = found;
        mark();
        draw();
      }, () => {});
    };
    commits.addEventListener("toggle", () => {
      if (!commits.open) return;
      readChecks();
      // The one shown is in sight among many.
      const row = list.querySelector("[aria-current]");
      if (row) list.scrollTop = row.offsetTop - 60;
    });

    const readCommits = () => {
      if (!listed) list.replaceChildren(el("p", { class: "muted" }, "Loading the commits..."));
      ask(`${api}/commits`).then((found) => {
        listed = found;
        group.label = `Commits (${found.length})`;
        group.replaceChildren(...found.map((c) => el("option", { value: c.sha }, `${c.sha.slice(0, 7)} ${c.message}`)));
        select.append(group);
        // Newest first, so the reviewed one's place is how many came after.
        const after = found.findIndex((c) => c.sha === reviewed);
        if (since && after > 0) {
          since.textContent = `Since your last review (${plural(after, "new commit")})`;
          page.since.commits = after;
          page.glance?.();
        }
        drawTitle();
        drawList();
        draw();
      }).catch((error) => {
        if (listed) return;
        list.replaceChildren(el("p", { class: "bad" }, error.message), el("p", { class: "buttons" },
          el("button", { type: "button", on: { click: readCommits } }, "Try again"), outside(`${pull.url}/commits`, "Open on GitHub")));
      });
    };

    const pick = (value) => {
      shown = value;
      draw();
      if (value && value !== "since") readChecks();
      const from = value === "since" ? reviewed : afterOf(value);
      return load(value === "" ? null : from ? { from, to: head } : { to: value });
    };
    /** Goes to the start of what is picked. */
    const start = () => element.scrollIntoView({ block: "start" });
    /**
     * Goes where `goes` does, and again once `loading` is done: the page may have been too short
     * for it, or what is above it had another height. A reader who moved meanwhile stays there.
     */
    async function place(goes, loading) {
      const above = () => element.getBoundingClientRect().top + window.scrollY;
      const picked = shown;
      goes();
      const [from, was] = [window.scrollY, above()];
      await loading;
      if (shown !== picked || !element.isConnected) return;
      const moved = window.scrollY - from;
      // Some browsers keep what is in sight in its place, which is no one's doing.
      if (Math.abs(moved) < 2 || Math.abs(moved - (above() - was)) < 2) goes();
    }
    /** Shows the changes `value` names, where `goes` goes to. */
    async function turn(value, goes = start) {
      const loading = value !== shown && pick(value);
      await place(goes, loading);
      if (location.hash && element.isConnected) aim();
    }
    /** Follows `href`, to other changes of this pull request, so going back comes back to here. */
    const follow = (href, goes) => {
      if (new URL(href, location.href).href !== location.href) {
        history.replaceState({ top: window.scrollY }, "");
        history.pushState(null, "", href);
      }
      return turn(valueOf(location.search), goes);
    };
    select.addEventListener("change", () => follow(to(select.value), () => {}));
    const back = (event) => {
      const top = event.state?.top;
      const goes = () => window.scrollTo(0, top);
      const value = valueOf(location.search);
      if (value !== shown) turn(value, top === undefined ? start : goes);
    };
    // Those in the conversation and the list, too.
    const lead = (event) => {
      const link = event.target.closest?.("a[href]");
      if (!link || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || link.target) return;
      if (link.origin !== location.origin || link.pathname !== location.pathname) return;
      // To a place among the changes shown, or to the page itself, the browser goes.
      if (link.search === location.search && (link.hash || !link.search)) return;
      event.preventDefault();
      follow(link.href);
    };
    window.addEventListener("popstate", back);
    document.addEventListener("click", lead);
    const gone = unwatch;
    unwatch = () => {
      gone();
      window.removeEventListener("popstate", back);
      document.removeEventListener("click", lead);
    };

    // What came after the review is what is left to read: a tap away under the title.
    page.since = since && { of: reviewed, commits: 0, show: () => follow(to("since")) };
    /** Shows all changes. */
    page.all = () => follow(to(""));
    // One made from here, of suggestions, is among them once it is known.
    let known = pull.commits?.totalCount;
    page.parts.push(() => {
      const now = pull.commits?.totalCount ?? known;
      if (now !== known) {
        known = now;
        readCommits();
      }
      drawTitle();
      mark();
      draw();
    });
    drawTitle();
    draw();
    readCommits();
    return { commits, element, steps, read,
      /** Shows what the address names, and goes to it when `there`. */
      open(there) {
        const value = valueOf(location.search);
        if (!value) return;
        const loading = pick(value);
        if (there) place(start, loading);
      } };
  }

  /** Whether the page shown is a list, which is read again when come back to. */
  let listed = false;
  /** Whether it is a pull request, which knows itself where its reader is. */
  let ofPull = false;
  let hiddenAt = null;
  /**
   * Reads a list again when the page shows after `away` ms: it has likely changed. What is shown
   * stays until then, and so does the place in it.
   */
  function resumed(away) {
    if (listed && away > 5 * 60000) start({ again: true, back: true, kept: () => {} });
  }
  // A page the browser kept and shows again on going back is as old as when it was left.
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    resumed(Infinity);
    // Signed out meanwhile, what it shows is not to be read any more.
    if (!listed) ask("/api/who").catch((error) => { if (error.signedOut) visit(() => Promise.reject(error)); });
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      hiddenAt = Date.now();
      leaving();
    } else if (hiddenAt !== null) {
      resumed(Date.now() - hiddenAt);
      hiddenAt = null;
    }
  });

  /**
   * An issue: what it says, what was said and happened, and what may be done to it (DWEB-42).
   * What is done to an issue is sent as for a pull request, which GitHub takes it to be one of.
   */
  async function issuePage(path, current) {
    const [issue, user] = await Promise.all([ask(`/api/issue/${path}`), login()]);
    if (!current()) return;
    document.title = `${issue.title} #${issue.number}`;
    masthead(issue.url);
    const known = proper(path, issue.url);
    remember(user, { path: `/issue/${known}`, repo: known.replace(/\/\d+$/, ""), number: issue.number, title: issue.title, updated: issue.updatedAt });
    const page = { api: `/api/pull/${path}`, pull: issue, user, issue: true, writing: writingStore(`issue/${known}`, user), parts: [] };
    arrived(page);
    const redraw = () => { for (const draw of page.parts) draw(); };
    const comment = async (body) => {
      issue.comments.nodes.push(await write.post(`${page.api}/comment`, { body }));
      issue.comments.totalCount += 1;
    };
    // Once it is locked only those who may write to the repository may say something.
    const mute = issue.locked && !may(issue, "WRITE");
    const write = composer("Comment", [["Comment", async (body) => {
      await comment(body);
      redraw();
    }]], [], page.writing.of("comment"));
    write.element.classList.add("quiet");
    page.quote = write.quote;
    page.toWrite = !mute && (() => {
      // It is as high as it will be once it is used.
      write.text.focus({ preventScroll: true });
      write.element.scrollIntoView({ block: "center" });
    });
    const status = el("p", { class: "small", role: "status" });
    /** Closes the issue for the reason picked, or opens it again, saying first what is written. */
    const turn = () => {
      const open = issue.state !== "OPEN";
      write.text.readOnly = true;
      return act([turns, why, first, ...write.buttons], status, async () => {
        const of = !open && why.value === "duplicate" && first.value.trim() && issueNamed(first.value);
        const body = write.text.value.trim();
        if (body) {
          await comment(body);
          write.clear();
          redraw();
        }
        const done = await send(`${page.api}/act`, of ? { action: "duplicate", id: issue.id, of }
          : { action: "state", open, issue: true, reason: open ? undefined : why.value });
        issue.state = done.state.toUpperCase();
        issue.stateReason = done.stateReason?.toUpperCase();
        issue.duplicateOf = done.duplicateOf;
        redraw();
        page.check();
      }).finally(() => { write.text.readOnly = false; });
    };
    const why = el("select", { "aria-label": "Why it is closed", on: { change: () => {
      offer();
      if (first.hidden) return;
      // With the button that it pushes down.
      first.focus({ preventScroll: true });
      first.scrollIntoView({ block: "center" });
    } } },
      [["completed", "As completed"], ["not_planned", "As not planned"], ["duplicate", "As a duplicate"]].map(([value, label]) => el("option", { value }, label)));
    const picks = el("span", { class: "way" }, why, icon("below"));
    const turns = el("button", { type: "button", on: { click: turn } });
    const first = el("input", { type: "text", placeholder: "Of which one? #12 or a link", "aria-label": "The issue it is a duplicate of", autocapitalize: "off", autocorrect: "off", spellcheck: "false",
      on: { keydown: (event) => { if (event.key === "Enter") turns.click(); } } });
    const offer = () => {
      const [open, says] = [issue.state === "OPEN", write.text.value.trim()];
      picks.hidden = !open;
      first.hidden = !open || why.value !== "duplicate";
      const as = { not_planned: " as not planned", duplicate: " as duplicate" }[why.value];
      turns.textContent = open ? `${says ? "Comment and close" : "Close"}${as || (says ? "" : " issue")}` : says ? "Comment and reopen" : "Reopen issue";
    };
    write.text.addEventListener("input", offer);
    page.parts.push(offer);
    const banner = el("div", { class: "banner", role: "status", hidden: true }, el("span", {}),
      el("button", { type: "button", on: { click: refreshed } }, "Reload"));
    page.check = watch(page, banner);
    const strays = adrift(page);
    show(
      el("header", { class: "pad" },
        live(page, () => el("h1", {}, titled(issue.title, true), " ", el("span", { class: "muted" }, `#${issue.number}`))),
        live(page, () => el("div", { class: "facts small" }, chip(issue), issue.stateReason === "DUPLICATE" && issue.duplicateOf && el("span", {}, "of ", numberOf(issue.duplicateOf)), issue.issueType && el("span", {}, issue.issueType.name), by(issue.author, issue.createdAt, Date.now(), true))),
        unfinished(page),
        issue.viewerCanUpdate && editPull(page)),
      live(page, () => issue.bodyHTML && description(page), () => issue.bodyHTML),
      details(page, assignees(issue, page), labels(issue, page), milestone(issue, page), development(issue, page), notified(issue, page), locking(issue, page)),
      linked("Part of", issue.parent && { nodes: [issue.parent] }, "issue"),
      linked("Blocked by", issue.blockedBy, "issue", issue.blockedBy?.totalCount),
      linked("Sub-issues", issue.subIssues, "issue", issue.subIssues?.totalCount),
      linked("Linked pull requests", issue.linked, "pr"),
      live(page, () => conversation(issue, Date.now(), page, true)),
      strays,
      el("div", { class: "pad ending" }, mute ? el("p", { class: "muted" }, "The conversation is locked: only those with write access can comment.")
        : [write.element, issue.viewerCanUpdate && [first, el("div", { class: "lead" }, picks, turns)]], status), banner);
    redraw();
    // Its end and the box to write in are far down a long one.
    const last = () => [...$("view").querySelectorAll(".said:not(.folded)")].at(-1);
    const latest = el("button", { type: "button", on: { click: () => {
      unfolds(last());
      last().scrollIntoView({ block: "start" });
    } } });
    page.parts.push(() => {
      latest.textContent = `Latest (${issue.comments.totalCount - issue.comments.nodes.filter((c) => c.deleted).length})`;
      latest.setAttribute("aria-label", "Latest comment");
      latest.disabled = !last();
    });
    page.parts.at(-1)();
    const share = el("button", { type: "button", on: { click: () => act([share], status, () => shareLink(location.href)) } }, "Share");
    $("bar").replaceChildren(el("button", { type: "button", on: { click: () => $("view").scrollIntoView() } }, "Top"), latest,
      ...present([!mute && el("button", { type: "button", on: { click: page.toWrite } }, "Comment"), share]));
    $("bar").hidden = false;
    if (wasReadOnly()) readOnly();
    aim = () => {
      if (commentIn(location.hash) && !reveal((to) => to.scrollIntoView({ block: "start" }))) missed(issue.url);
    };
    aim();
  }

  /** Writing a new issue (DWEB-65). */
  async function newIssuePage(owner, repo) {
    const at = `${owner}/${repo}`;
    const user = await login();
    const kept = writingStore(`issue/${at}/new`, user);
    const asked = new URLSearchParams(location.search);
    document.title = `New issue - ${at}`;
    const title = el("input", { type: "text", "aria-label": "Title", placeholder: "Title", maxlength: 256 });
    const heading = kept.of("title");
    title.value = heading.get();
    title.addEventListener("input", () => heading.set(title.value));
    heading.follow((was) => { if (title.value === was) title.value = ""; });
    const write = composer("Description", [["Open issue", async (body, post) => {
      if (!title.value.trim()) throw new Error("Give it a title first.");
      // GitHub takes labels from those who may set them, and adds the template's for the others.
      const more = labels ? { ...(from.get() && { labels: from.get().split("\n") }), ...(self.checked && { assignees: [user] }) } : given() && { template: given().name };
      const { number } = await post(`/api/repo/${at}/issue`, { title: title.value, body, ...more });
      for (const one of [heading, from, used, taken]) one.set("");
      location.assign(`/issue/${at}/${number}`);
    }, true]], [], kept.of("body"));
    write.text.rows = 10;
    // The labels of the template it was started from, which go with it.
    const from = kept.of("labels");
    from.follow(() => says());
    const used = kept.of("template");
    let all = [];
    let starts = [];
    // Whether the reader may label it, supposed until it is known.
    let labels = true;
    const given = () => starts.find((t) => t.name === used.get());
    const labeled = el("div", { class: "labels" });
    const named = () => from.get().split("\n").filter(Boolean);
    /** What those who may label it choose from, and take on themselves. */
    const pick = el("select", { "aria-label": "Label to add", on: { change: () => {
      if (pick.value) from.set([...named(), pick.value].join("\n"));
      says();
    } } });
    const self = el("input", { type: "checkbox" });
    const extra = el("div", { class: "buttons", hidden: true }, pick, el("label", {}, self, " Assign yourself"));
    const says = () => {
      if (!labels) {
        const adds = given()?.labels || [];
        labeled.replaceChildren(el("span", { class: "small muted" }, "GitHub adds "), ...adds.map((name) => el("span", { class: "label" }, tagged({ name }))));
        labeled.hidden = !adds.length;
        return;
      }
      const names = named();
      labeled.replaceChildren(...names.map((name) => el("span", { class: "label" }, tagged(all.find((l) => l.name === name) || { name }),
        el("button", { type: "button", "aria-label": `Remove ${name}`, on: { click: () => {
          from.set(named().filter((n) => n !== name).join("\n"));
          says();
        } } }, "x"))));
      labeled.hidden = !names.length;
      pick.replaceChildren(el("option", { value: "" }, "Add a label"), ...all.filter((l) => !names.includes(l.name)).map(({ name }) => el("option", { value: name }, name)));
    };
    // One sent before without an answer may be there: it is looked for by its title.
    const { sent } = kept.of("body");
    if (sent) {
      const mine = `author:${user} sort:created-desc`;
      write.status.append(" ", el("a", { href: `/issues/${at}?${new URLSearchParams({ q: mine })}` }, "Your issues"));
      ask(`/api/search?${new URLSearchParams({ q: `repo:${at} is:issue ${mine}`, issues: "true" })}`).then(({ found }) => {
        const made = found.nodes.find((one) => one.title === heading.get().trim() && Date.parse(one.createdAt) > sent.at - 60_000);
        if (!made) return;
        for (const name of kept.names()) kept.drop(name);
        write.status.textContent = "";
        // Over the boxes, which are empty now.
        elsewhere.before(el("div", { class: "pad unsent", role: "status" }, el("span", {}, `What you wrote here went through as #${made.number}.`),
          el("a", { class: "button", href: `/issue/${at}/${made.number}` }, "Open it")));
      }).catch(() => {});
    }
    // A link can say what it starts as; what was written before stays, over it. It is added once.
    if (!title.value) title.value = asked.get("title") || "";
    const [begun, taken] = [asked.get("body"), kept.of("start")];
    if (begun && (!write.text.value || taken.get() !== begun)) {
      write.text.value = [write.text.value.trim(), begun].filter(Boolean).join("\n\n");
      taken.set(begun);
    }
    if (!from.get() && asked.get("labels")) from.set(asked.get("labels").split(",").map((name) => name.trim()).filter(Boolean).join("\n"));
    says();
    const into = filler(write);
    /** The labels of the last template, but for those chosen before it. */
    let added = null;
    const fill = (t) => {
      const last = given();
      into(t.body);
      // What the last one gave makes way, what was written or chosen stays.
      if (!title.value.trim() || title.value === last?.title) title.value = t.title || "";
      heading.set(title.value);
      const chosen = named().filter((name) => !(added || last?.labels || []).includes(name));
      added = t.labels.filter((name) => !chosen.includes(name));
      from.set([...chosen, ...added].join("\n"));
      used.set(t.name);
      says();
      title.focus();
    };
    const elsewhere = el("div", {});
    ask(`/api/repo/${at}/templates`).then((found) => {
      starts = found.templates;
      labels = may({ repository: found }, "TRIAGE");
      elsewhere.before(startFrom(starts, fill));
      says();
      const meant = found.templates.find((t) => t.filename && t.filename === asked.get("template"));
      if (meant && !write.text.value.trim()) fill(meant);
      // GitHub gives its forms to its own page only.
      elsewhere.append(...present([!found.blank && !found.templates.length && el("p", { class: "pad small wait" }, "This repository asks for one of its forms, which are ",
        outside(`https://github.com/${at}/issues/new/choose`, "on GitHub"), "."),
      found.links.length > 0 && card(`Not an issue? (${found.links.length})`, false, found.links.map((link) => el("a", { class: "row", href: link.url, target: "_blank", rel: "noopener noreferrer" },
        el("b", {}, link.name), el("span", { class: "small muted" }, link.about))))]));
      if (!labels) return;
      extra.hidden = false;
      ask(`/api/repo/${at}/labels`).then((listed) => {
        all = listed;
        says();
      }, () => {});
    }, () => {});
    show(
      el("header", { class: "pad" },
        el("h1", {}, "New issue")),
      elsewhere,
      el("div", { class: "pad edit" }, title, labeled, extra, write.element));
    if (wasReadOnly()) readOnly();
  }

  /** Fills the box `write` from templates, each after `lead`, in place of the last (`first` was there at first), or under what was written already. */
  function filler(write, lead = "", first = "") {
    const after = (over, text) => [over, text].filter(Boolean).join("\n\n").replace(/\r\n/g, "\n").trim();
    let filled = after(lead, first);
    return (text) => {
      const own = write.text.value.trim();
      const beside = own && own !== filled;
      write.text.value = after(beside ? own : lead, text);
      filled = beside ? null : write.text.value;
      write.text.dispatchEvent(new window.Event("input"));
    };
  }

  /** The buttons that start what is written from one of `starts`. */
  function startFrom(starts, fill) {
    return el("nav", { class: "tabs from", "aria-label": "Start from", hidden: !starts.length },
      starts.map((t) => el("button", { type: "button", class: "quick", title: t.about || undefined, on: { click: () => fill(t) } }, t.name)));
  }

  /** Opening a pull request (DWEB-80): from which branch, then what it says. */
  async function newPullPage(owner, repo) {
    const at = `${owner}/${repo}`;
    const api = `/api/repo/${at}`;
    const asked = new URLSearchParams(location.search);
    const head = (asked.get("head") || "").trim();
    const template = asked.get("template");
    const to = (from, into) => `/pr/${at}/new?${new URLSearchParams({ head: from, ...(into && { base: into }), ...(template && { template }) })}`;
    const compared = (into) => ask(`${api}/changes?${new URLSearchParams({ from: into, to: head })}`);
    document.title = `New pull request - ${at}`;
    // Both at once where the address says into what.
    const early = head && asked.get("base") ? compared(asked.get("base")) : null;
    early?.catch(() => {});
    const [found, user] = await Promise.all([ask(`${api}/branches`), login()]);
    const base = asked.get("base") || found.base;
    const pick = (said) => pickBranch(at, found, (name) => to(name, base), said);
    if (!head) return pick();

    const changed = await (early || compared(base)).catch((error) => {
      if (error.status !== 404) throw error;
    });
    if (!changed) return pick(`There is no ${head} to put into ${base}.`);
    masthead(`https://github.com/${at}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}?expand=1`);
    const pullOf = (name, how = "pull") => found.branches.find((b) => b.name === name)?.[how];
    const pullLink = (number) => el("a", { href: `/pr/${at}/${number}` }, `#${number}`);
    const names = [...new Set([base, found.base, ...found.branches.map((b) => b.name)])].filter((name) => name && name !== head);
    const into = el("select", { "aria-label": "Into", on: { change: () => {
      location.assign(to(head, into.value));
      // Come back to, the page is of what it was: the changes shown are of that.
      window.addEventListener("pagehide", () => { into.value = base; }, { once: true });
    } } },
      names.map((name) => el("option", { value: name, selected: name === base }, name)));
    const total = changed.total ?? changed.commits.length;
    const sum = (of) => changed.files.reduce((n, file) => n + (file[of] || 0), 0);
    const top = [
      el("header", { class: "pad" }, el("h1", {}, "New pull request")),
      el("div", { class: "pad ends" }, el("a", { class: "button", href: `/pr/${at}/new?${new URLSearchParams({ base })}`, "aria-label": `From ${head}: choose another` }, head),
        el("label", {}, el("span", { class: "muted small" }, "into"), " ", into)),
    ];
    if (!total) return show(top, el("p", { class: "pad muted" }, `${base} has all of ${head} already: there is nothing to merge.`));

    const kept = writingStore(`pr/${at}/new/${head}`, user);
    // Sent before without an answer, it is the one that is open from the branch.
    if (kept.of("body").sent && pullOf(head)) for (const name of kept.names()) kept.drop(name);
    const title = el("input", { type: "text", "aria-label": "Title", placeholder: "Title", maxlength: 256 });
    const heading = kept.of("title");
    // The first commit says what the branch is for, when GitHub gave that one.
    title.value = heading.get() || (total > changed.commits.length ? "" : changed.commits.at(-1).message.slice(0, 256));
    title.addEventListener("input", () => heading.set(title.value));
    const opens = (draft) => async (body, post) => {
      if (!title.value.trim()) throw new Error("Give it a title first.");
      const { number } = await post(`${api}/pull`, { title: title.value, body, head, base: into.value, draft });
      heading.set("");
      location.assign(`/pr/${at}/${number}`);
    };
    const write = composer("Description", [["Open pull request", opens(false), true], ["Open as draft", opens(true), true]], [], kept.of("body"));
    // A lone commit's message goes over the template, which a link can name as GitHub's does.
    const named = (found.templates || []).find((t) => t.filename === template);
    const first = named ? named.body : found.template;
    write.text.value = write.text.value || [changed.body, first].filter(Boolean).join("\n\n");
    write.text.rows = 10;
    const fill = filler(write, changed.body, first);
    // Nothing to choose where GitHub's own choice is the only one.
    const others = (found.templates || []).some((t) => t.body !== found.template);
    const starts = others ? [...found.templates, { name: "No template", body: "" }] : [];
    show(top,
      pullOf(head) && el("p", { class: "pad small wait" }, pullLink(pullOf(head)), " is open from this branch already."),
      pullOf(head, "merged") && el("p", { class: "pad small wait" }, "All of this branch was merged in ", pullLink(pullOf(head, "merged")), "."),
      pullOf(base) && el("p", { class: "pad small" }, "This goes on top of ", pullLink(pullOf(base)), "."),
      el("a", { class: "row", href: `/compare/${at}/${encodeURIComponent(base)}...${encodeURIComponent(head)}` },
        el("b", {}, `${plural(total, "commit")}, ${plural(changed.files.length, "file")}`),
        el("span", { class: "facts small" }, counts({ additions: sum("additions"), deletions: sum("deletions") }), el("span", { class: "muted" }, "See the changes"))),
      startFrom(starts, (t) => fill(t.body)),
      el("div", { class: "pad edit" }, title, write.element));
    if (wasReadOnly()) readOnly();
  }

  /** How many branches are shown to open a pull request from. */
  const LATEST = 10;
  /** The branches of `at` to open a pull request from, each leading to where `to` says. */
  function pickBranch(at, { base, branches, more }, to, said) {
    const now = Date.now();
    const row = (b, href) => el("a", { class: "row", href }, el("b", {}, parted(b.name)),
      el("span", { class: "facts small" }, by(b.author && { login: b.author, avatarUrl: b.avatarUrl }, b.date, now), (b.pull || b.merged) && el("span", {}, `#${b.pull || b.merged}`), el("span", { class: "muted" }, titled(b.message || ""))));
    const others = branches.filter((b) => b.name !== base);
    // Most is opened from what was committed to last: the rest, and those merged already, are folds.
    const fresh = others.filter((b) => !b.pull && !b.merged);
    const older = fresh.splice(LATEST);
    const fold = (title, some, href) => some.length > 0 && card(`${title} (${some.length})`, false, some.map((b) => row(b, href(b))));
    const input = el("input", { type: "text", placeholder: "Another, e.g. owner:branch", "aria-label": "Another branch", autocapitalize: "off", autocorrect: "off", spellcheck: "false" });
    const go = (event) => {
      event.preventDefault();
      if (input.value.trim()) location.assign(to(input.value.trim()));
    };
    show(
      el("header", { class: "pad" }, el("h1", {}, "New pull request"),
        said ? el("p", { class: "small bad", role: "alert" }, said) : el("p", { class: "small muted" }, "From which branch?")),
      el("form", { class: "open", on: { submit: go } }, input, el("button", {}, "Next")),
      fresh.length ? fresh.map((b) => row(b, to(b.name))) : el("p", { class: "pad muted" }, "No branch is without a pull request."),
      more && el("p", { class: "pad small muted" }, "Not all branches are listed: type the name of another."),
      fold("Older", older, (b) => to(b.name)),
      fold("With a pull request", others.filter((b) => b.pull), (b) => `/pr/${at}/${b.pull}`),
      fold("Merged", others.filter((b) => b.merged), (b) => to(b.name)));
  }

  /** Reads the page of the address, or it `again`: then what is shown of it stays until the new one is there, and `kept` is given why it can not be. A pull request also shows what was `said` of a review, and the inbox whether it is come `back` to. */
  function start({ again = false, back = false, said, kept = unread } = {}) {
    // The site leads there too, but is not asked when the worker has the page (DWEB-98).
    const short = /^\/(issue|commit|run)(\/[^/]+\/[^/]+)$/.exec(location.pathname);
    if (short) window.history.replaceState(null, "", `/${short[1]}s${short[2]}`);
    // Those of one that was being read go, those of the one shown are held.
    if (held) {
      unkey();
      unwatch();
    } else held = { unkey, unwatch };
    unkey = () => {};
    unwatch = () => {};
    stays = again;
    const pull = /^\/pr\/([^/]+\/[^/]+\/\d+)$/.exec(location.pathname);
    const repo = /^\/pr\/([^/]+)\/([^/]+)$/.exec(location.pathname);
    const issues = /^\/issues\/([^/]+)\/([^/]+)$/.exec(location.pathname);
    const issue = /^\/issue\/([^/]+\/[^/]+\/\d+)$/.exec(location.pathname);
    const fresh = /^\/issue\/([^/]+)\/([^/]+)\/new$/.exec(location.pathname);
    const opening = /^\/pr\/([^/]+)\/([^/]+)\/new$/.exec(location.pathname);
    const commit = /^\/commit\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(location.pathname);
    // One ref alone is compared with the default branch.
    const compare = /^\/compare\/([^/]+)\/([^/]+)\/(?:(.+?)\.\.\.?)?(.+)$/.exec(location.pathname);
    const browse = /^\/code\/([^/]+)\/([^/]+)$/.exec(location.pathname);
    const past = /^\/(commits|releases|branches)\/([^/]+)\/([^/]+)$/.exec(location.pathname);
    const account = /^\/user\/([\w-]+)$/.exec(location.pathname);
    const run = /^\/run\/([^/]+)\/([^/]+)\/(\d+)$/.exec(location.pathname);
    const runs = /^\/runs\/([^/]+)\/([^/]+)$/.exec(location.pathname);
    listed = !pull && !issue && !commit && !compare && !browse && !run && !fresh && !opening && !account;
    ofPull = Boolean(pull);
    if (!again) {
      deep.clear();
      // One that is opened, not come back to, starts at its top, but for a pull request.
      bound = !location.hash && (pull || ["back_forward", "reload"].includes(CAME)) ? lastAt.of(address()) : null;
      for (const [name, pages] of bound?.pages || []) deep.set(name, pages);
      met.clear();
      masthead();
      // Where the page will be, until it is read.
      show(el("div", { class: "skeleton pad", role: "status", "aria-label": "Loading" },
        el("div", { class: "bone wide" }), el("div", { class: "bone" }), el("div", { class: "bone short" }),
        el("div", { class: "bone" }), el("div", { class: "bone short" })));
    }
    // A pull request's cards are open by how it stands, and it keeps what is written in it.
    if (pull) stays = false;
    /** A number that is of the other kind is shown as that, as at GitHub. */
    const either = (is, other, path, read) => read.catch(async (error) => {
      if (error.status !== 404) throw error;
      await ask(`/api/${other === "pr" ? "pull" : other}/${path}`).catch(() => { throw error; });
      window.history.replaceState(null, "", location.href.replace(`/${is}/`, `/${other}/`));
      return start();
    });
    const reading = visit((current) => (pull ? either("pr", "issue", pull[1], pullPage(pull[1], current, again && { said })) : repo ? listPage(repo[1], repo[2], false) : issues ? listPage(issues[1], issues[2], true) : issue ? either("issue", "pr", issue[1], issuePage(issue[1], current))
      : fresh ? newIssuePage(fresh[1], fresh[2])
      : opening ? newPullPage(opening[1], opening[2])
      : commit ? changesPage(commit[1], commit[2], { to: decoded(commit[3]) })
      : compare ? changesPage(compare[1], compare[2], { from: decoded(compare[3] || "HEAD"), to: decoded(compare[4]) })
      : account ? accountPage(account[1])
      : browse ? codePage(browse[1], browse[2], current, again)
      : past ? { commits: commitsPage, releases: releasesPage, branches: branchesPage }[past[1]](past[2], past[3])
      : run ? runPage(run[1], run[2], run[3], current) : runs ? runsPage(runs[1], runs[2])
      : location.pathname === "/search" ? searchPage() : location.pathname === "/notifications" ? inboxPage(current, back) : location.pathname === "/" ? home() : nowhere()), again && kept);
    const to = !pull && bound;
    return reading.then(() => {
      if (!to || bound !== to || $("view").querySelector(":scope > .skeleton, :scope > .center")) return;
      backToRow(to);
      bound = null;
    });
  }

  // The menu over the bar, or at a file's head, goes when something else is touched.
  const leaveMenus = (touched = null) => {
    for (const open of document.querySelectorAll("#bar > [aria-expanded=true], .head > .dots[aria-expanded=true]")) if (!open.parentElement.contains(touched)) open.click();
  };
  document.addEventListener("click", ({ target }) => leaveMenus(target));
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") leaveMenus(); });

  offerToFind();

  // An error nothing caught is told to the server, a few at most and without what was being
  // read, so breakage on a phone shows somewhere (DWEB-51).
  let reported = 0;
  const report = (error) => {
    if (reported >= 3) return;
    reported += 1;
    const message = String(error?.message || error).replace(/\/(pr|issues?|api|search|commits?|compare|code|branches|releases|runs?|user)\S*/g, "/$1...").slice(0, 200);
    const at = /app\.js:\d+:\d+/.exec(String(error?.stack || ""))?.[0] || "";
    window.fetch("/api/report", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message, page: location.pathname.split("/")[1] || "home", at }),
    }).catch(() => {});
  };
  window.addEventListener("error", (event) => report(event.error || event.message));
  window.addEventListener("unhandledrejection", (event) => report(event.reason));

  const started = start({ back: CAME === "back_forward" });
  // A worker keeps the shell, so the app opens when the network is slow or away.
  window.navigator.serviceWorker?.register("/sw.js").catch(() => {});
  return { started, ownersIn, outline, parsePatch, lineChanges, rowOf, named, ago, grammar, highlight, code, resumed, wordChanges, suggestionOf, fenced, ticked };
});
