// Boots the paste page against jsdom from the server's own template, with an
// editor and a server that note what they are asked, so tests drive the real
// page script.
import { JSDOM, VirtualConsole } from "jsdom";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

process.env.TZ = "America/New_York";

const { createPaste } = createRequire(import.meta.url)("../assets/static/app.js");
const template = readFileSync(new URL("../templates/core/edit.html", import.meta.url), "utf8");

const escape = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** The template's body as tera renders it: its loop, conditions, and values. */
function render(context) {
  const IF = /\{% if (not )?(\w+) %\}((?:(?!\{% if )[\s\S])*?)\{% endif %\}/;
  let html = template.replace(/\{#[\s\S]*?#\}/g, "");
  html = html.slice(html.indexOf("{% block body %}") + 16, html.indexOf("{% endblock body %}"));
  html = html.replace(/\{%- for t in content_types %\}([\s\S]*?)\{%- endfor %\}/, (_, row) =>
    ["text", "markdown", "rust"].map((t) => row.replace("{{ t }}", t)).join(""));
  while (IF.test(html)) html = html.replace(IF, (_, not, name, body) => (Boolean(context[name]) !== Boolean(not) ? body : ""));
  html = html.replace(/\{\{ (\w+)(?: \| default\(value='(.*?)'\))? \}\}/g, (_, name, or) => escape(context[name] ?? or));
  if (/\{[{%]/.test(html)) throw new Error("the template uses something this renderer doesn't know");
  return `<!doctype html><html>${html}</html>`;
}

const settle = async () => {
  for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
};

export const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

/**
 * Boot the page. `context` is what the server renders it with (nothing for a
 * new paste), and `answers` functions that give its replies by path. With
 * `leaves`, the page navigates for real, which jsdom only complains about.
 */
export async function boot(context = {}, answers = {}, { leaves = false } = {}) {
  const complaints = [];
  const virtualConsole = new VirtualConsole().on("jsdomError", (e) => complaints.push(e.message));
  const dom = new JSDOM(render(context), { url: "https://example.test:8443/paste/ptzyx", virtualConsole });
  const win = dom.window;
  const doc = win.document;
  const $ = (id) => doc.getElementById(id);

  // ---- what jsdom leaves out
  win.HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  win.HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
    this.dispatchEvent(new win.Event("close"));
  };
  win.matchMedia = () => ({ matches: false });
  const timers = [];
  win.setTimeout = (fn) => timers.push(fn);
  win.clearTimeout = (n) => {
    if (n) timers[n - 1] = null;
  };
  const copied = [];
  const clipboard = {
    writeText: async (text) => {
      copied.push(text);
    },
  };
  Object.defineProperty(win.navigator, "clipboard", { value: clipboard });

  const editor = {
    value: "",
    readOnly: null,
    mode: null,
    focused: 0,
    commands: { addCommand: (c) => (editor.saveKey = c.exec) },
    session: { setMode: (m) => (editor.mode = m) },
    getValue: () => editor.value,
    setValue: (v, cursor) => Object.assign(editor, { value: v, cursor }),
    setReadOnly: (on) => (editor.readOnly = on),
    setTheme: () => {},
    setOptions: () => {},
    setHighlightActiveLine: () => {},
    setHighlightGutterLine: () => {},
    focus: () => (editor.focused += 1),
  };
  win.ace = {
    edit: (id) => {
      editor.value = $(id).textContent;
      return editor;
    },
  };

  // ---- the server
  const calls = [];
  const replies = { token: () => new Response(null, { status: 204 }), new: () => json({ key: "qwert" }), ...answers };
  win.fetch = async (to, { method = "GET", headers = {}, body } = {}) => {
    const url = new URL(to, win.location.href);
    const path = url.pathname.replace("/paste/", "");
    calls.push({ method, path, query: Object.fromEntries(url.searchParams), headers, body });
    const reply = replies[path.split("/")[0]]();
    if (reply instanceof Error) throw reply;
    return reply;
  };

  const went = [];
  createPaste(win, leaves ? undefined : (url) => went.push(url)).start();

  return {
    win,
    $,
    editor,
    replies,
    calls,
    copied,
    clipboard,
    went,
    complaints,
    settle,
    shown: (id) => Boolean($(id)) && !$(id).closest("[hidden]"),
    message: () => $("message").textContent,
    /** Run what waits for a while to pass. */
    later: () => timers.splice(0).forEach((fn) => fn && fn()),
    async click(id) {
      $(id).click();
      await settle();
    },
    async token(value = "the phrase") {
      $("token-input").value = value;
      $("token-submit").click();
      await settle();
    },
  };
}
