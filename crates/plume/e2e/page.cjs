// A group of pen pals in browsers of their own, from the operator's link to the last deleted account. The
// tests go on from each other, in this order. Run by bin/plume-e2e.sh.

const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const { browser, email, en, flaws, fr, linkIn, look, open, operator, settled, start, state, stop } = require("./harness.cjs");

const PASSWORD = "correct horse";
/** 40 characters, the most a name may have, and nowhere to break it. */
const LONG_NAME = "Maximilienne-Alexandrine-de-La-Rochefort";

const FIRST = `Cher Ben,

Je m'appelle Ana et j'habite à Providence. J'apprends le français pour deux ans, et je voudrais parler mieux avant un voyage à Lyon.

Le dimanche, je fais du pain avec ma voisine. Est-ce que tu aimes cuisiner ?

À bientôt,
Ana`;
const ANSWER = `Chère Ana,

Merci pour ta lettre ! Oui, je cuisine beaucoup, surtout des soupes en hiver. Lyon est une ville magnifique, et on y mange très bien. Combien de temps est-ce que tu vas y rester ?

Amitiés,
Ben`;

/** The pages of the three, and their recovery codes. */
let ana;
let ben;
let cleo;
const codes = {};

before(start);
after(stop);

/** A button of a dialog, or of the page without one. */
const press = (page, name, within = page) => within.getByRole("button", { name, exact: true }).click();
const dialog = (page) => page.getByRole("dialog");
const follow = async (page, name) => {
  await page.getByRole("navigation").getByRole("link", { name }).first().click();
  await settled(page);
};

/** Make an account with the link, and give the recovery code. */
async function join(page, link, say, { name, username }) {
  await open(page, link);
  await page.getByLabel(say("name"), { exact: true }).fill(name);
  await page.getByLabel(say("username"), { exact: true }).fill(username);
  await page.getByLabel(say("password"), { exact: true }).fill(PASSWORD);
  await page.getByLabel(say("join.adult")).check();
  await press(page, say("join.sign_up"));
  await page.getByRole("heading", { name: say("recovery.title") }).waitFor();
  const code = await page.getByLabel(say("recovery.code")).inputValue();
  return code;
}

test("the front page says what plume is, in both languages", async () => {
  const visitor = await browser();
  await open(visitor, "/plume");
  await visitor.getByRole("heading", { name: en("home.title") }).waitFor();
  await look(visitor, "home");
  // the first thing that Tab reaches leads past the bar
  await visitor.keyboard.press("Tab");
  await visitor.keyboard.press("Enter");
  assert.equal(await visitor.evaluate(() => document.activeElement.id), "main");

  await press(visitor, "Français");
  await visitor.getByRole("heading", { name: fr("home.title") }).waitFor();
  assert.equal(await visitor.evaluate(() => document.documentElement.lang), "fr");
  await look(visitor, "home-fr");
  // and it stays
  await visitor.reload();
  await visitor.getByRole("heading", { name: fr("home.title") }).waitFor();
});

test("the letters stand on the lines of the paper", async () => {
  const visitor = await browser();
  await open(visitor, "/plume");
  // how far the feet of the first line are above the ruled line under them
  const off = await visitor.evaluate(() => {
    const sheet = document.querySelector(".sheet");
    const text = sheet.querySelector(".text");
    const range = document.createRange();
    range.setStart(text.firstChild.firstChild, 0);
    range.setEnd(text.firstChild.firstChild, 1);
    const pen = document.createElement("canvas").getContext("2d");
    pen.font = getComputedStyle(text).font;
    const { fontBoundingBoxAscent: up } = pen.measureText("x");
    const foot = range.getBoundingClientRect().top + up;
    const line = Number.parseFloat(getComputedStyle(text).lineHeight);
    const [, second] = getComputedStyle(sheet).backgroundPositionY.split(", ");
    const base = Number.parseFloat(second.replace("calc(", ""));
    const lines = sheet.getBoundingClientRect().top + sheet.clientTop + base;
    const past = (foot - lines) % line;
    return past > line / 2 ? past - line : past;
  });
  assert.ok(Math.abs(off) <= 1.5, `the letters are ${off.toFixed(1)}px below their line`);
});

test("the operator's link makes an account, and its owner starts a group", async () => {
  const link = (await operator("invite")).trim();
  ana = await browser();
  await open(ana, link);
  await look(ana, "join");
  // what's missing is said
  await press(ana, en("join.sign_up"));
  await ana.getByRole("alert").filter({ hasText: /./ }).first().waitFor();

  codes.ana = await join(ana, link, en, { name: "Ana", username: "ana" });
  await look(ana, "recovery");
  await press(ana, en("recovery.kept"));
  await ana.getByRole("heading", { name: en("profile.title") }).waitFor();
  await ana.getByLabel(en("profile.level_fr")).selectOption("B1");
  await ana.getByLabel(en("profile.level_en")).selectOption("native");
  await ana.getByLabel(en("profile.country")).selectOption("US");
  await ana.getByLabel(en("profile.state")).selectOption({ index: 5 });
  await ana.getByLabel(en("interest.cooking")).check();
  await ana.getByLabel(en("profile.bio")).fill("I teach math.\nI'd like to read Simenon.");
  await look(ana, "profile");
  await press(ana, en("save"));

  // without a group the form to start one is open
  await ana.getByRole("heading", { name: en("groups"), exact: true }).waitFor();
  await look(ana, "groups-none");
  await ana.getByLabel(en("group.name"), { exact: true }).fill("Le mardi soir");
  await ana.getByLabel(en("group.description")).fill("We met in the Tuesday class.\nAll levels.");
  await ana.getByLabel(en("group.cadence")).selectOption("manual");
  assert.ok(await ana.getByLabel(en("group.tz")).isHidden(), "a round by hand needs no time");
  await ana.getByLabel(en("group.delay")).selectOption("0");
  await press(ana, en("groups.start_button"));
  await ana.getByRole("heading", { name: "Le mardi soir" }).waitFor();
  assert.deepEqual(ana.errors, []);
});

test("a link brings someone in, whose browser is in French", async () => {
  await ana.getByText(en("invite.by_link")).click();
  const byLink = ana.locator("details", { hasText: en("invite.by_link") });
  await byLink.getByLabel(en("invite.note")).fill("It's me, Ana from class!");
  await press(ana, en("invite.make_link"));
  const link = await ana.getByLabel(en("invite.link"), { exact: true }).inputValue();
  await ana.getByText(en("invite.a_link")).waitFor();
  await look(ana, "group-new");

  ben = await browser({ locale: "fr-FR" });
  await open(ben, link);
  await ben.getByRole("heading", { name: fr("join.title", { group: "Le mardi soir" }) }).waitFor();
  await ben.getByText("It's me, Ana from class!").waitFor();
  await look(ben, "join-group-fr");
  codes.ben = await join(ben, link, fr, { name: "Ben", username: "ben" });
  await press(ben, fr("recovery.kept"));
  await ben.getByLabel(fr("profile.level_fr")).selectOption("native");
  await press(ben, fr("save"));
  await ben.getByText("Le mardi soir").waitFor();
  // it worked once
  const late = await browser();
  await open(late, link);
  await late.getByRole("heading", { name: en("join.dead") }).waitFor();
});

test("a letter is written, kept as a draft, and sent", async () => {
  await open(ana, "/plume/letters");
  await ana.getByText(en("letters.none")).waitFor();
  await look(ana, "letters-none");
  await follow(ana, en("groups"));
  await ana.getByRole("link", { name: "Le mardi soir" }).click();
  await settled(ana);
  await press(ana, en("round.start"));
  await ana.getByRole("heading", { name: en("round.title", { round: 1 }) }).waitFor();
  await look(ana, "group");
  await ana.locator(".card", { hasText: "Ben" }).click();
  await settled(ana);
  await ana.getByRole("heading", { name: en("thread.title", { name: "Ben" }) }).waitFor();
  const paper = ana.getByLabel(en("compose.letter", { name: "Ben" }));
  await look(ana, "thread-empty");

  // one that is too short isn't sent, and says so
  await paper.fill("Cher Ben,");
  await press(ana, en("compose.send"));
  await ana.getByRole("alert").filter({ hasText: en("error.letter_short") }).waitFor();

  await paper.fill(FIRST);
  await ana.getByText(en("compose.saved")).waitFor();
  await ana.reload();
  await settled(ana);
  assert.equal(await paper.inputValue(), FIRST);
  // a letter that the keyboard doesn't have goes where the cursor is
  await paper.evaluate((e) => e.setSelectionRange(0, 0));
  await press(ana, "É");
  assert.ok((await paper.inputValue()).startsWith("ÉCher"));
  await ana.keyboard.press("Backspace");
  // another page right after the last key keeps it too
  await paper.press("End");
  await ana.keyboard.type(" mon ami,");
  await follow(ana, en("letters"));
  await ana.getByText(en("letters.draft")).waitFor();
  await ana.locator(".card", { hasText: "Ben" }).click();
  await settled(ana);
  assert.ok((await paper.inputValue()).startsWith("Cher Ben, mon ami,"));
  await paper.fill(FIRST);
  await look(ana, "compose");
  await press(ana, en("compose.send"));
  await ana.locator(".letter.mine").waitFor();
  // as it was written, but that no line ends before the question mark
  assert.equal(await ana.locator(".letter.mine .text").innerText(), FIRST.replace(" ?", "\u00a0?"));
  assert.equal(await paper.inputValue(), "");
  assert.deepEqual(ana.errors, []);
});

/** Select the words in the letter as a mouse does, from their first character to their last. */
async function select(page, words) {
  const ends = await page.evaluate((text) => {
    for (const piece of document.querySelectorAll(".letter.theirs .text [data-from]")) {
      const at = piece.textContent.indexOf(text);
      if (at < 0) continue;
      piece.scrollIntoView({ block: "center" });
      const side = (i) => {
        const range = document.createRange();
        range.setStart(piece.firstChild, i);
        range.setEnd(piece.firstChild, i + 1);
        return range.getBoundingClientRect();
      };
      const [first, last] = [side(at), side(at + text.length - 1)];
      return [[first.left + 1, first.top + first.height / 2], [last.right - 1, last.top + last.height / 2]];
    }
    return null;
  }, words);
  assert.ok(ends, `"${words}" is in the letter`);
  await page.mouse.move(...ends[0]);
  await page.mouse.down();
  await page.mouse.move(...ends[1], { steps: 5 });
  await page.mouse.up();
}

test("the letter arrives and is corrected", async () => {
  await open(ben, "/plume/letters");
  const row = ben.locator(".card", { hasText: "Ana" });
  await row.getByText(fr("letters.unread.one", { n: 1 })).waitFor();
  assert.match(await ben.title(), /^\(2\) /, "a letter and a round are new");
  await look(ben, "letters-fr");
  await row.click();
  await settled(ben);
  await ben.getByText(fr("letter.new"), { exact: true }).waitFor();

  await select(ben, "pour deux ans");
  await look(ben, "selected");
  await select(ben, "pour deux ans");
  await press(ben, fr("correct.suggest"));
  assert.equal(await dialog(ben).locator(".chosen").innerText(), "pour deux ans");
  // nothing changed yet
  await press(ben, fr("correct.add"), dialog(ben));
  await dialog(ben).getByText(fr("error.correction_same")).waitFor();
  await dialog(ben).getByLabel(fr("correct.better")).fill("depuis deux ans");
  assert.equal(await dialog(ben).getByText(fr("error.correction_same")).count(), 0);
  await dialog(ben).getByLabel(fr("correct.comment")).fill("Tu apprends encore, donc « depuis ».");
  await look(ben, "correct-dialog");
  await press(ben, fr("correct.add"), dialog(ben));
  await dialog(ben).waitFor({ state: "detached" });
  // one whose words are typed in, as without a mouse
  await press(ben, fr("correct.type"));
  await dialog(ben).getByLabel(fr("correct.words")).fill("parler mieux");
  await dialog(ben).getByLabel(fr("correct.better")).fill("mieux parler");
  await press(ben, fr("correct.add"), dialog(ben));
  await dialog(ben).waitFor({ state: "detached" });
  await look(ben, "corrections-unsent");
  // they are still there after a reload, and aren't Ana's to see
  await ben.reload();
  await settled(ben);
  assert.equal(await ben.locator(".corrected.unsent").count(), 2);
  await open(ana, "/plume/letters");
  assert.equal(await ana.getByText(en("letters.corrected")).count(), 0);

  await press(ben, fr("correct.send"));
  await ben.locator(".corrected:not(.unsent)").first().waitFor();
  assert.equal(await ben.locator(".corrected.unsent").count(), 0);

  await ana.reload();
  await settled(ana);
  await ana.getByText(en("letters.corrected")).waitFor();
  await ana.locator(".card", { hasText: "Ben" }).click();
  await settled(ana);
  const sheet = ana.locator(".letter.mine .sheet");
  assert.deepEqual(await sheet.locator("del").allInnerTexts(), ["pour deux ans", "parler mieux"]);
  assert.deepEqual(await sheet.locator("ins").allInnerTexts(), ["depuis deux ans", "mieux parler"]);
  await sheet.getByText("Tu apprends encore, donc « depuis ».").waitFor();
  await look(ana, "corrected");
  await follow(ana, en("letters"));
  assert.equal(await ana.getByText(en("letters.corrected")).count(), 0, "it's new only once");
});

test("a letter takes a day, and can be taken back until it arrives", async () => {
  await follow(ana, en("groups"));
  await ana.getByRole("link", { name: "Le mardi soir" }).click();
  await settled(ana);
  await ana.getByText(en("group.settings")).click();
  await ana.getByLabel(en("group.delay")).selectOption("24");
  const settings = ana.locator("details", { hasText: en("group.settings") });
  await look(ana, "group-settings");
  await press(ana, en("save"), settings);
  await ana.locator("details[open]").waitFor({ state: "detached" });

  await ben.reload();
  await settled(ben);
  const paper = ben.getByLabel(fr("compose.letter", { name: "Ana" }));
  await paper.fill(ANSWER);
  await press(ben, fr("compose.send"));
  await press(ben, fr("letter.recall"));
  await paper.waitFor();
  assert.equal(await paper.inputValue(), ANSWER);
  await press(ben, fr("compose.send"));
  await ben.getByRole("button", { name: fr("letter.recall") }).waitFor();
  await look(ben, "on-its-way");

  await open(ana, "/plume/letters");
  await ana.locator(".card", { hasText: "Ben" }).getByText(/^Their letter arrives /).waitFor();
  await ana.locator(".card", { hasText: "Ben" }).click();
  await settled(ana);
  await ana.getByText(/^Ben has written to you\. The letter arrives /).waitFor();
  assert.equal(await ana.getByText("Merci pour ta lettre").count(), 0, "nothing of it shows before");
});

test("email says that something happened, and not what", async () => {
  await follow(ana, en("account"));
  await ana.getByText(en("email.add"), { exact: true }).click();
  const adding = ana.locator("details", { hasText: en("email.add_text") });
  await adding.getByLabel(en("email.to")).fill("ana@mail.test");
  await adding.getByLabel(en("password"), { exact: true }).fill(PASSWORD);
  await press(ana, en("email.send_code"), adding);
  const sent = await email("ana@mail.test");
  assert.equal(sent.subject, en("mail.confirm.subject"));
  await ana.getByLabel(en("email.code"), { exact: true }).fill(/Your code is (\S+)\./.exec(sent.text)[1]);
  await look(ana, "account");
  await press(ana, en("email.confirm"));
  const wants = ana.getByRole("group", { name: en("email.wants") });
  for (const kind of ["letters", "corrections", "rounds", "invitations"]) await wants.getByLabel(en(`email.${kind}`)).check();
  await press(ana, en("save"));
  await ana.getByText(en("saved")).waitFor();
  await look(ana, "account-email");

  // without a delay the letter that was on its way is written again, and arrives
  await open(ana, "/plume/groups");
  await ana.getByRole("link", { name: "Le mardi soir" }).click();
  await settled(ana);
  await ana.getByText(en("group.settings")).click();
  await ana.getByLabel(en("group.delay")).selectOption("0");
  await press(ana, en("save"), ana.locator("details", { hasText: en("group.settings") }));
  await ana.locator("details[open]").waitFor({ state: "detached" });
  await press(ben, fr("letter.recall"));
  await press(ben, fr("compose.send"));
  await ben.locator(".letter.mine").waitFor();

  const told = await email("ana@mail.test", (m) => m.subject === en("mail.letter.subject", { name: "Ben" }));
  assert.ok(!JSON.stringify(told).includes("soupes"), "the letter isn't in the email");
  assert.equal(told.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  await open(ana, linkIn(told.text, "/plume/thread/"));
  await ana.locator(".letter.theirs", { hasText: "surtout des soupes" }).waitFor();
  await look(ana, "thread");

  // the link at its end works in any browser
  const elsewhere = await browser({ size: "phone" });
  await open(elsewhere, linkIn(told.text, "/plume/unsubscribe/"));
  await look(elsewhere, "unsubscribe");
  await press(elsewhere, en("unsubscribe.button"));
  await elsewhere.getByText(en("unsubscribe.done")).waitFor();
  await open(ana, "/plume/account");
  for (const kind of ["letters", "corrections", "rounds", "invitations"]) {
    assert.ok(!(await wants.getByLabel(en(`email.${kind}`)).isChecked()), `${kind} is off`);
  }
});

test("a third member comes by phone, and the next round pairs everyone again", async () => {
  await open(ana, "/plume/groups");
  await ana.getByRole("link", { name: "Le mardi soir" }).click();
  await settled(ana);
  await ana.getByText(en("invite.by_link")).click();
  await press(ana, en("invite.make_link"));
  const link = await ana.getByLabel(en("invite.link"), { exact: true }).inputValue();
  cleo = await browser({ size: "phone", dark: true });
  await join(cleo, link, en, { name: LONG_NAME, username: "cleo" });
  await press(cleo, en("recovery.kept"));
  await press(cleo, en("save"));
  await cleo.getByText("Le mardi soir").waitFor();

  await ana.reload();
  await settled(ana);
  await press(ana, en("round.start_next"));
  // Escape closes a question without doing anything
  await ana.keyboard.press("Escape");
  await dialog(ana).waitFor({ state: "detached" });
  await press(ana, en("round.start_next"));
  await press(ana, en("round.start_next"), dialog(ana));
  await ana.getByRole("heading", { name: en("round.title", { round: 2 }) }).waitFor();
  await look(ana, "group-three");
  await open(cleo, "/plume/letters");
  await cleo.locator(".list .card").first().waitFor();
  assert.deepEqual(await flaws(cleo), []);
  // with three, whoever had one partner for the longest has two now, and that is the first who came
  await open(ana, "/plume/letters");
  await ana.locator(".card", { hasText: "Ben" }).waitFor();
  await look(ana, "letters");
  await ana.locator(".card", { hasText: LONG_NAME }).click();
  await settled(ana);
  await look(ana, "long-name");
});

test("a letter is corrected with a finger", async () => {
  await open(ana, "/plume/letters");
  await ana.locator(".card", { hasText: LONG_NAME }).click();
  await settled(ana);
  await ana.getByLabel(en("compose.letter", { name: LONG_NAME })).fill(FIRST.replace("Ben", "Max"));
  await press(ana, en("compose.send"));
  await ana.locator(".letter.mine").waitFor();
  await open(cleo, "/plume/letters");
  await cleo.locator(".card", { hasText: "Ana" }).tap();
  await settled(cleo);
  // the count in the bar goes once the letter shows
  await cleo.locator("#bar .count").waitFor({ state: "detached" });
  const choose = () =>
    cleo.evaluate(() => {
      const piece = document.querySelector(".letter.theirs .text [data-from]").firstChild;
      const at = piece.data.indexOf("ma voisine");
      getSelection().setBaseAndExtent(piece, at, piece, at + "ma voisine".length);
    });
  await choose();
  const offer = cleo.getByRole("button", { name: en("correct.suggest") });
  await offer.waitFor();
  // a phone may end the selection as soon as the finger is down
  await offer.evaluate((e) => e.addEventListener("pointerdown", () => getSelection().removeAllRanges(), { once: true }));
  await offer.tap();
  assert.equal(await dialog(cleo).locator(".chosen").innerText(), "ma voisine");
  // one that says something and changes nothing
  await dialog(cleo).getByLabel(en("correct.comment")).fill("Mine bakes too!");
  await press(cleo, en("correct.add"), dialog(cleo));
  await dialog(cleo).waitFor({ state: "detached" });
  await press(cleo, en("correct.send"));
  await cleo.locator(".corrected:not(.unsent) .noted").waitFor();
  await cleo.screenshot({ path: `${process.env.OUT}/corrected-by-touch.png`, fullPage: true });
  assert.deepEqual(await flaws(cleo), []);
});

test("a letter is reported and someone is blocked", async () => {
  await open(ben, "/plume/letters");
  await ben.locator(".card", { hasText: "Ana" }).click();
  await settled(ben);
  await press(ben, fr("report.letter"));
  await press(ben, fr("report.send"), dialog(ben));
  await dialog(ben).getByText(fr("error.report_reason")).waitFor();
  await dialog(ben).getByLabel(fr("reason.other")).check();
  await look(ben, "report");
  await press(ben, fr("report.send"), dialog(ben));
  await ben.getByText(fr("report.done")).waitFor();
  assert.match(await operator("reports"), /letter \(other\) {2}about ana/);
  await open(ana, "/plume/groups");
  await ana.getByRole("link", { name: "Le mardi soir" }).click();
  await settled(ana);
  await ana.locator(".notice").waitFor();

  await open(cleo, "/plume/groups");
  await cleo.getByRole("link", { name: "Le mardi soir" }).click();
  await settled(cleo);
  await cleo.locator(".people").getByRole("link", { name: "Ana" }).click();
  await settled(cleo);
  await cleo.getByText("I'd like to read Simenon.").waitFor();
  await look(cleo, "member");
  await press(cleo, en("member.block"));
  await press(cleo, en("member.block"), dialog(cleo));
  await cleo.getByRole("heading", { name: en("letters"), exact: true }).waitFor();
  await open(cleo, "/plume/account");
  await cleo.getByRole("heading", { name: en("account.blocks") }).waitFor();
  await press(cleo, en("account.unblock"));
  await cleo.getByRole("heading", { name: en("account.blocks") }).waitFor({ state: "detached" });
});

test("an invitation by username can be reported, and who sent it blocked", async () => {
  await open(cleo, "/plume/groups");
  await cleo.getByText(en("groups.start"), { exact: true }).click();
  await cleo.getByLabel(en("group.name"), { exact: true }).fill("Another group");
  await press(cleo, en("groups.start_button"));
  await cleo.getByRole("heading", { name: "Another group" }).waitFor();
  await cleo.getByText(en("invite.by_username")).click();
  const byName = cleo.locator("details", { hasText: en("invite.by_username") });
  await byName.getByLabel(en("username"), { exact: true }).fill("ben");
  await byName.getByLabel(en("invite.note")).fill("Join this one too.");
  await press(cleo, en("invite.button"), byName);
  await cleo.locator(".pending").getByText("ben").waitFor();

  await open(ben, "/plume/groups");
  const invitation = ben.locator(".invitation");
  await invitation.getByText("Join this one too.").waitFor();
  await look(ben, "invitation-fr");
  await press(ben, fr("report.invitation"), invitation);
  await dialog(ben).getByLabel(fr("reason.spam")).check();
  await press(ben, fr("report.send"), dialog(ben));
  await invitation.getByText(fr("report.done")).waitFor();
  assert.match(await operator("reports"), /invitation \(spam\) {2}about cleo/);
  await press(ben, fr("member.block_title", { name: LONG_NAME }), invitation);
  await look(ben, "block-fr");
  await press(ben, fr("member.block"), dialog(ben));
  await invitation.waitFor({ state: "detached" });
  assert.deepEqual(ben.errors, []);
});

test("a page that isn't theirs is no page, and one that needs signing in comes back after it", async () => {
  const thread = ana.url();
  await open(ben, "/plume/thread/999999");
  await ben.getByRole("heading", { name: fr("missing.title") }).waitFor();
  await look(ben, "missing-fr");

  await open(ben, "/plume/account");
  await ben.getByRole("button", { name: fr("account.sign_out"), exact: true }).first().click();
  await ben.getByRole("heading", { name: fr("home.title") }).waitFor();
  await open(ben, thread);
  await ben.getByRole("heading", { name: fr("sign_in") }).waitFor();
  await look(ben, "sign-in-fr");
  await ben.getByLabel(fr("username")).fill("Ben");
  await ben.getByLabel(fr("password")).fill("wrong horse");
  await press(ben, fr("sign_in"));
  await ben.getByText(fr("error.wrong_login")).waitFor();
  await ben.getByLabel(fr("password")).fill(PASSWORD);
  await press(ben, fr("sign_in"));
  await ben.getByRole("heading", { name: "Le mardi soir" }).waitFor();
  assert.equal(ben.url(), thread);
});

test("a recovery code sets a new password", async () => {
  await open(ben, "/plume/recover");
  await look(ben, "recover-fr");
  await ben.getByLabel(fr("username")).fill("ben");
  await ben.getByLabel(fr("recover.code"), { exact: true }).fill(codes.ben);
  await ben.getByLabel(fr("new_password")).fill("another horse");
  await press(ben, fr("recover.button"));
  await ben.getByRole("heading", { name: fr("recovery.title") }).waitFor();
  assert.notEqual(await ben.getByLabel(fr("recovery.code")).inputValue(), codes.ben);
  await press(ben, fr("recovery.kept"));
  await ben.getByRole("heading", { name: fr("letters"), exact: true }).waitFor();
});

test("back and forward go through the pages, where they were", async () => {
  await ana.setViewportSize({ width: 1280, height: 500 });
  await open(ana, "/plume/letters");
  await follow(ana, en("account"));
  // pressed from where the page is, as the link is in the bar at its top
  await ana.evaluate(() => {
    window.scrollTo(0, 300);
    document.querySelector('#bar a[href$="/profile"]').click();
  });
  await ana.getByRole("heading", { name: en("profile.title") }).waitFor();
  assert.equal(await ana.evaluate(() => window.scrollY), 0);
  await ana.goBack();
  await ana.getByRole("heading", { name: en("account"), exact: true }).waitFor();
  await ana.waitForFunction(() => window.scrollY === 300);
  await ana.goBack();
  await ana.getByRole("heading", { name: en("letters"), exact: true }).waitFor();
  await ana.goForward();
  await ana.getByRole("heading", { name: en("account"), exact: true }).waitFor();
});

test("everyone has a copy of their data", async () => {
  await open(ana, "/plume/account");
  const [file] = await Promise.all([
    ana.waitForEvent("download"),
    ana.getByRole("link", { name: en("account.copy_button") }).click(),
  ]);
  assert.equal(file.suggestedFilename(), "plume.json");
  const answer = await ana.context().request.get("/plume/api/export.json");
  const copy = await answer.text();
  assert.ok(copy.includes("J'apprends le français") && copy.includes("surtout des soupes"));
});

test("an account is deleted with the letters it wrote", async () => {
  await open(ben, "/plume/account");
  await press(ben, fr("account.delete"));
  await dialog(ben).getByLabel(fr("password")).fill("wrong horse");
  await press(ben, fr("account.delete"), dialog(ben));
  await dialog(ben).getByText(fr("error.wrong_password")).waitFor();
  await dialog(ben).getByLabel(fr("password")).fill("another horse");
  await press(ben, fr("account.delete"), dialog(ben));
  await ben.getByRole("heading", { name: fr("home.title") }).waitFor();

  await open(ana, "/plume/letters");
  await ana.locator(".card", { hasText: en("former_member") }).click();
  await settled(ana);
  await ana.getByText(en("thread.gone")).waitFor();
  assert.equal(await ana.locator(".letter.theirs").count(), 0);
  assert.equal(await ana.locator(".letter.mine").count(), 1);
  await look(ana, "former-member");
});

test("no page had an error or asked another site", () => {
  for (const page of [ana, ben, cleo]) assert.deepEqual(page.errors, []);
  assert.ok(state.sent.every((m) => m.from === "Plume <plume@mail.test>"));
});
