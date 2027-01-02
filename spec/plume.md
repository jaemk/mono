# Plume

A pen pal service for groups writing letters in French, aimed at English speakers in the US.
Joining is by invitation only. A group's managers invite people, and members are assigned pen
pals within the group in rounds that rotate on a cadence the owner sets. Letters are written on
the site and delivered after a delay. Built to add other languages later. "Plume" is a working
name.

## Scope

### PLUME-1
Plume is a crate in this workspace (`crates/plume`), mounted at `/plume` when `PLUME_ENABLED` is
`true`. Its database is its own (`PLUME_DATABASE_URL`, migrations in `migrations/plume`).
Usernames, password storage, sign in, sessions, lockout, and rate limits follow komino ACCT-3 to
ACCT-6, ACCT-8 to ACCT-10, ACCT-15, ACCT-18 to ACCT-20, ACCT-22, and ACCT-23, with plume's own
tables, the `plume_session` cookie (path `/plume`), and `/plume/api/` endpoints. A plume account is
separate from any other site's.

### PLUME-2
Plume is for correspondence inside groups whose members were invited by someone who knows them.
It does not match strangers. Out of scope: open sign up, a member directory or search across
groups, real-time messaging, typing indicators, read receipts, voice or video, group-wide
threads, tutoring, and paid features.

### PLUME-3
Members must be 18 or older. Sign up requires confirming it; there is no further age check. A
report that a member is under 18 (PLUME-33) suspends the account until an operator reviews it.

## Languages

### PLUME-4
A language is an ISO 639-1 code from a table of languages, which says whether groups can practice
it. The first release has `fr`, which they can, and `en`, for profiles and the odd letter. Groups,
profiles, and letters take the language as data, so enabling another (e.g. `es`) is a table row
plus interface strings, not new code.

### PLUME-5
Each language on a profile has a level: CEFR `A1` through `C2`, or `native`. Levels are
self-reported.

### PLUME-6
The interface is in English and French, chosen by the member (default from the browser's
languages). All strings, those of emails and errors included, live in one catalog per language
(`crates/plume/assets/static/words/en.json` and `fr.json`), which the page and the server both read.
An error has a code, and the page shows the catalog's words for it. A test fails when the two
catalogs don't have the same keys or placeholders, or the server answers with a code they lack.

## Accounts and profiles

### PLUME-7
An account can only be created from an invitation (PLUME-14). Sign up takes the invitation link,
a display name, a username, a password, and the 18+ confirmation (PLUME-3), returns a recovery code
(ACCT-18) shown once, and joins the inviting group. An email address is optional and used only for
notifications (PLUME-28) and codes to set a new password. It is added on the account page with the
password, confirmed by typing in a code that is sent to it, and never shown to other members.

### PLUME-8
A profile has: a display name (1-40 characters), languages with levels (PLUME-5), a short bio
(at most 1,000 characters), interests (up to 10 tags from a fixed list, e.g. books, cooking,
travel, music, history, sport), and a coarse location (US state, or country and region
elsewhere). Only the display name is required.

### PLUME-9
A profile is visible only to members who share a group or a thread with its owner. There is no
public directory or search.

## Groups

### PLUME-10
A group has a name (1-80 characters), an optional description (at most 1,000 characters), a
language practiced (PLUME-4), its members, and its round settings (PLUME-18). Any member can
create a group and becomes its owner. A group has 2-50 members, and a member belongs to at most
5 groups.

### PLUME-11
Each member of a group has a role: `owner` (exactly one), `manager`, or `member`.
- The owner edits the group and its round settings, makes members managers or demotes them,
  transfers ownership to another member (and becomes a manager), and deletes the group.
- Owners and managers invite people (PLUME-14), revoke unused invitations, and remove members
  other than the owner and, for a manager, other managers.
- Every member can leave. The owner must transfer ownership or delete the group first.

### PLUME-12
Members of a group see its member list with display names, roles, and levels in the group's
language. Owners and managers also see pending invitations and who is sitting out.

### PLUME-13
Deleting a group ends its current round (PLUME-21), cancels its invitations, and removes it from
every member's list. Each member keeps read access to the threads they took part in, listed
under "past groups". A deleted group in which nobody wrote a letter is removed altogether.

## Invitations

### PLUME-14
An owner or manager invites by one of:
- a username, for someone who already has an account. They see it on `/plume/groups` and accept
  or decline.
- a link, for anyone. The link holds a random token of which only the SHA-256 is stored, works
  once, and opens sign up (PLUME-7) for a new visitor or the accept page for a signed-in member.

Either kind carries an optional note (at most 500 characters), is shown with the inviter's
display name, and expires after 14 days. Plume sends no invitation mail; the manager shares the
link themselves.

### PLUME-15
A group has at most 20 unused invitations at once, and its invitations plus members never exceed
the group size limit (PLUME-10). A declined, expired, or revoked invitation frees its slot.

### PLUME-16
A member who leaves or is removed can rejoin only through a new invitation. A member who blocked
an inviter, or was blocked by them (PLUME-31), can't be invited by them by username. The inviter
gets the same answer as for a username nobody has. The unused invitations of someone who leaves, is
removed, or is no longer a manager are deleted, and those of someone who is suspended don't work
until they no longer are.

### PLUME-17
`bin/plume-admin.sh invite` creates an invitation link with no group. Accepting it creates an
account only, from which the new member can create a group (PLUME-10). This is how the first
group owners join.

## Rounds

### PLUME-18
The owner sets a group's round settings:
- cadence: `weekly`, `biweekly`, `monthly`, or `manual`.
- the weekday and hour (in the group's time zone) a scheduled round starts. A monthly one starts on
  the first such weekday of the month.
- the delivery delay for letters in the group: 0, 12, 24, or 48 hours (default 24). It applies to
  letters sent after the change.

Changes to cadence or start time apply from the next round. The owner can pause a group, which
ends the current round and starts no new ones until resumed.

### PLUME-19
A round assigns pen pals among the group's participating members. Each participating member
gets one partner; with an odd count, one member gets two partners in separate threads. A member
who has marked themselves sitting out (PLUME-20) is not assigned. A round needs at least 2
participants; a scheduled round with fewer is skipped, and the current one goes on.

### PLUME-20
A member can mark themselves sitting out of a group's next round, or of every round until they
undo it. It does not affect a round already started.

### PLUME-21
Assignments rotate. Each round pairs the members who have gone longest without being assigned to
each other. In a group where the same members take part in every round and their count is even, every
member is assigned to every other before any pair repeats. With an odd count the second partner can be someone that a
member had lately, as the pairs don't divide evenly into rounds. The member given two partners
rotates the same way. Two members where either blocked the other (PLUME-31) are never assigned
together; a member whom blocks leave without a partner becomes somebody's second one, and has none if
nobody can be. The assignment is computed at round start and stored; it is never recomputed mid-round.

### PLUME-22
With a scheduled cadence, a round runs until the next round starts. With `manual`, it runs until
the owner starts the next one. The owner can start the next round early under any cadence. The
scheduled one after it starts at the first time of the cadence that is at least 4 days later for a
weekly one, 11 for a biweekly one, and 14 for a monthly one.

### PLUME-23
A member who joins mid-round waits for the next round. A member who leaves or is removed
mid-round leaves their partners without a partner for the rest of it; those threads close
(PLUME-25).

## Letters

### PLUME-24
A round's assignment opens a thread between the two partners. A letter is plain text with
paragraphs, 200-10,000 characters, written to the partner in the thread. Links are shown as
text, not anchors. No attachments in the first release.

### PLUME-25
When a round ends, its threads close: no new letters can be sent, drafts in them are deleted,
and letters already sent still deliver. Both partners keep read access. If the two are assigned
together again, the new round reopens the same thread, so their history stays in one place. A
thread that the next round assigns again stays open, and its drafts stay.

### PLUME-26
Each letter records its language (PLUME-4), defaulting to the group's, and whether the writer
welcomes corrections, default on. A recipient can attach corrections to such a letter: each marks
a span, gives a replacement (at most 500 characters, none to strike the span out), and an optional
comment (at most 300 characters). Spans don't overlap, and a letter has at most 200. Corrections are
sent together, delivered without delay, and shown to the writer inline over the original. The
original text never changes. Corrections can be sent after the thread closes, but not once either
blocked the other.

### PLUME-27
Drafts save automatically, one per open thread, visible only to the writer. A sent letter is
delivered after the group's delay (PLUME-18). Until delivery the writer can recall it, which
turns it back into a draft; a letter recalled after its thread closes is discarded. A member has
at most one undelivered letter per thread, and writes the next one once it is delivered or recalled.
Letters need not alternate. The recipient sees that a letter is on its way and when it arrives, and
nothing else of it.

## Notifications

### PLUME-28
With a confirmed email (PLUME-7), a member can opt into mail for: a new round and their
partners, a delivered letter, received corrections, and an invitation by username. At most one
mail per kind per thread (or, for a round and an invitation, per group) per day, and 10 to one member
in 24 hours. A mail says who it is from and has a link, and nothing that a letter says. Every mail has
a one-click unsubscribe (RFC 8058) and a link to a page with the same button, which turn all of these
off. What is queued by then isn't sent.

### PLUME-29
Without email, the same events show as unread counts on the site.

### PLUME-30
A day before a scheduled round ends, a member who has not sent a letter in one of its threads
gets a reminder (by mail if opted in to those about rounds). The pages say when a round ends.

### PLUME-40
Email goes out through Resend, as `PLUME_EMAIL_FROM`, with the key in `PLUME_RESEND_API_KEY`. Without
both, email is off: the pages don't offer it, and what sends a code answers 404 `email_off`. In 24
hours plume sends at most `PLUME_EMAILS_A_DAY` (default 40) in all, at most half of them codes and at
most three quarters notifications, and at most 6 codes to each member. A code works for 15 minutes and 5 guesses. A notification that the
service doesn't take is tried again half an hour and two hours after it was queued. One that can't
be sent within a day is dropped.

## Safety

### PLUME-31
A member can block another member they share a group or a thread with, or who invited them by
username. Blocking closes any open thread between them, ends invitations between them, keeps them from
being assigned together in any group, and hides each from the other's member lists and counts, but for
an owner or manager, who sees everyone in order to manage the group. A letter of theirs that is still
on its way doesn't arrive. The blocked member is not told. Neither owners nor managers see blocks. The
account page lists whom a member blocked, with a button to undo it.

### PLUME-32
Letters are private to the two partners. Owners and managers can't read them.

### PLUME-33
A member can report a letter, an invitation by username, a profile, or a member, with a reason
(harassment, sexual content, spam or scam, under 18, other) and an optional note (at most 1,000
characters). A report goes to operators and shares only what was reported with them, as it was then.
Letters are not end-to-end encrypted. The group's owner is told that a report was filed in the
group, not by whom or about what. With email on, `PLUME_OPERATOR_EMAIL` is told that there is a
report, and nothing of it, at most once in 3 hours. A report is deleted 90 days after an operator
closed it.

### PLUME-34
`bin/plume-admin.sh` creates bootstrap invitations (PLUME-17), lists open reports, shows a
reported item, closes a report, and suspends, unsuspends, or deletes an account or a group. It runs
`mono plume ...` on a machine of the app with `fly ssh console`, so it needs no password of the
database. A suspended member can't sign in and sits out every round until unsuspended.

### PLUME-39
- One member may make 240 requests at once and gets one more each second, per machine.
- In 24 hours a member sends at most 50 letters, files at most 20 reports, makes at most 10 groups,
  starts at most 20 rounds by hand, and invites at most 20 people by username.
- No password is hashed for an invitation that doesn't work.
- A request's body is at most 128 KiB.

More is refused with 429 (413 for the body).

## Account deletion

### PLUME-35
Deleting an account takes the password. It removes the account from its groups (PLUME-23), deletes its
profile, invitations it created, drafts, and email, and the letters it wrote. A member that owns a
group must transfer or delete it first. Each former partner keeps the letters they wrote, and the
thread shows the other side as "a former member" with their letters removed. A thread that is left
without letters, or that both left, is deleted.

### PLUME-38
`/plume/api/export.json` gives a member a copy of their data: account, profile, groups, the letters
they wrote and were sent, the corrections of both, drafts, and blocks. Five at once and one more each
hour.

## Interface

### PLUME-36
Pages: `/plume` (what it is, sign in; signed in, it leads to the letters), `/plume/sign-in`,
`/plume/recover`, `/plume/join/{token}` (an invitation link: sign up or accept), `/plume/groups` (the
member's groups, invitations by username, create a group), `/plume/group/{id}` (current round and
partners, members, sitting out, and for owners and managers invitations and settings),
`/plume/letters` (open and closed threads across groups, with unread counts and the next expected
delivery), `/plume/thread/{id}` (a thread's letters, compose, corrections), `/plume/member/{id}` (a
group mate's profile), `/plume/profile`, and `/plume/account` (devices, username, password, recovery
code, email and notification settings, blocks, data export, and deleting the account).

### PLUME-37
Composing shows the character count, the delivery time if sent now, when the round ends, the
corrections toggle, and for a letter in French buttons for the letters that other keyboards lack.
Reading a letter that welcomes corrections offers `suggest a correction` on a
text selection.

### PLUME-41
No page or answer of plume is for caches or search engines. Pages load nothing from other sites and
can't be framed (`Content-Security-Policy`), and the api refuses what another site makes a browser
ask. An invitation link's token is not in the logs.

### PLUME-42
The pages look like a French school exercise book. Letters are on ruled paper (the Seyes ruling), with
the lines of text on its lines, written in violet ink, and corrections in red. A line doesn't end at
the space that French has before `?`, `!`, `:`, and `;` and inside its quotation marks. The dark theme
is a slate. Headings and signatures are in Playwrite France Moderne, a hand that is taught in French
schools, and all else in Andika, which was made for people learning to read. Both are under the SIL
OFL and served by plume.

## Decisions to confirm

Built as described above, and each can be changed on its own:

- Name and domain: "Plume", at `/plume`. Its own host would work as nod's does (NOD-73).
- Odd member counts (PLUME-19): one member has two partners, rather than a three-way thread or a
  rotating bye.
- Any member can create a group (PLUME-10), rather than only accounts an operator marks as
  organizers. Nobody has an account without an invitation.
- A thread can't be kept open past its round by mutual agreement.
- Postal address swaps between partners are left out, since rounds are short.
- A deleted member's letters are removed for the recipient too (PLUME-35).
- Owners get no moderation tools beyond removing members, given they can't see letters.
- A report that someone is under 18 suspends them at once (PLUME-33), so any group mate can do that
  to another until an operator looks at it.
- Email shares Resend's free 100 a day if it uses the same account as nod, which may send 90.
