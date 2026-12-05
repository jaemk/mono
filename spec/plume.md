# Plume

A pen pal service for groups writing letters in French, aimed at English speakers in the US.
Joining is by invitation only. A group's managers invite people, and members are assigned pen
pals within the group in rounds that rotate on a cadence the owner sets. Letters are written on
the site and delivered after a delay. Built to add other languages later. "Plume" is a working
name.

## Scope

### PLUME-1
Plume is a crate in this workspace (`crates/plume`), mounted at `/plume`. Its database is its own
(`PLUME_DATABASE_URL`, migrations in `migrations/plume`), and its accounts use the shared rules
in `common::accounts` (ACCT-3, ACCT-4, ACCT-5, ACCT-9, ACCT-18 through ACCT-23) the way tick's do
(TACCT-3 through TACCT-16), under its own tables, cookie (`plume_session`, path `/plume`), and
rate limit buckets.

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
A language is an ISO 639-1 code from a table of enabled languages. The first release enables
`fr`. Groups, profiles, and letters take the language as data, so enabling another (e.g. `es`)
is a table row plus interface strings, not new code.

### PLUME-5
Each language on a profile has a level: CEFR `A1` through `C2`, or `native`. Levels are
self-reported.

### PLUME-6
The interface is in English and French, chosen by the member (default from `Accept-Language`).
All interface strings live in one catalog per language.

## Accounts and profiles

### PLUME-7
An account can only be created from an invitation (PLUME-14). Sign up takes the invitation link,
a username, a password, and the 18+ confirmation (PLUME-3), returns a recovery code as in
TACCT-13, and joins the inviting group. An email address is optional and used only for
notifications (PLUME-28). It is confirmed by a link before any mail is sent to it, and never
shown to other members.

### PLUME-8
A profile has: a display name (1-40 characters), languages with levels (PLUME-5), a short bio
(at most 1,000 characters), interests (up to 10 tags from a fixed list, e.g. books, cooking,
travel, music, history, sport), and a coarse location (US state, or country and region
elsewhere). Only the display name is required.

### PLUME-9
A profile is visible only to members who share a group with its owner. There is no public
directory or search.

## Groups

### PLUME-10
A group has a name (1-80 characters), an optional description (at most 1,000 characters), a
language practiced (PLUME-4), its members, and its round settings (PLUME-18). Any member can
create a group and becomes its owner. A group has 2-50 members, and a member belongs to at most
5 groups.

### PLUME-11
Each member of a group has a role: `owner` (exactly one), `manager`, or `member`.
- The owner edits the group and its round settings, makes members managers or demotes them,
  transfers ownership to another member, and deletes the group.
- Owners and managers invite people (PLUME-14), revoke unused invitations, and remove members
  other than the owner and, for a manager, other managers.
- Every member can leave. The owner must transfer ownership or delete the group first.

### PLUME-12
Members of a group see its member list with display names, roles, and levels in the group's
language. Managers also see pending invitations.

### PLUME-13
Deleting a group ends its current round (PLUME-21), cancels its invitations, and removes it from
every member's list. Each member keeps read access to the threads they took part in, listed
under "past groups".

## Invitations

### PLUME-14
An owner or manager invites by one of:
- a username, for someone who already has an account. They see it on `/plume/groups` and accept
  or decline.
- a link, for anyone. The link holds a random token, works once, and opens sign up (PLUME-7)
  for a new visitor or the accept page for a signed-in member.

Either kind carries an optional note (at most 500 characters), is shown with the inviter's
display name, and expires after 14 days. Plume sends no invitation mail; the manager shares the
link themselves.

### PLUME-15
A group has at most 20 unused invitations at once, and its invitations plus members never exceed
the group size limit (PLUME-10). A declined, expired, or revoked invitation frees its slot.

### PLUME-16
A member who leaves or is removed can rejoin only through a new invitation. A member who blocked
an inviter, or was blocked by them (PLUME-31), can't be invited by them by username.

### PLUME-17
`bin/plume-admin.sh invite` creates an invitation link with no group. Accepting it creates an
account only, from which the new member can create a group (PLUME-10). This is how the first
group owners join.

## Rounds

### PLUME-18
The owner sets a group's round settings:
- cadence: `weekly`, `biweekly`, `monthly`, or `manual`.
- the weekday and hour (in the group's time zone) a scheduled round starts.
- the delivery delay for letters in the group: 0, 12, 24, or 48 hours (default 24).

Changes to cadence or start time apply from the next round. The owner can pause a group, which
ends the current round and starts no new ones until resumed.

### PLUME-19
A round assigns pen pals among the group's participating members. Each participating member
gets one partner; with an odd count, one member gets two partners in separate threads. A member
who has marked themselves sitting out (PLUME-20) is not assigned. A round needs at least 2
participants; a scheduled round with fewer is skipped.

### PLUME-20
A member can mark themselves sitting out of a group's next round, or of every round until they
undo it. It does not affect a round already started.

### PLUME-21
Assignments rotate. Each round pairs the members who have gone longest without being assigned to
each other, so every member is assigned to every other before any pair repeats, as membership
allows. The member given two partners rotates the same way. Two members where either blocked the
other (PLUME-31) are never assigned together. The assignment is computed at round start and
stored; it is never recomputed mid-round.

### PLUME-22
With a scheduled cadence, a round runs until the next round starts. With `manual`, it runs until
the owner starts the next one. The owner can start the next round early under any cadence.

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
together again, the new round reopens the same thread, so their history stays in one place.

### PLUME-26
Each letter records its language (PLUME-4), defaulting to the group's, and whether the writer
welcomes corrections, default on. A recipient can attach corrections to such a letter: each marks
a span, gives a replacement, and an optional comment (at most 300 characters). Corrections are
sent together, delivered without delay, and shown to the writer inline over the original. The
original text never changes. Corrections can be sent after the thread closes.

### PLUME-27
Drafts save automatically, one per open thread, visible only to the writer. A sent letter is
delivered after the group's delay (PLUME-18). Until delivery the writer can recall it, which
turns it back into a draft; a letter recalled after its thread closes is discarded. A member has
at most one undelivered letter per thread, and letters need not alternate.

## Notifications

### PLUME-28
With a confirmed email (PLUME-7), a member can opt into mail for: a new round and their
partners, a delivered letter, received corrections, and an invitation by username. At most one
mail per kind per thread per day. Every mail has a one-click unsubscribe.

### PLUME-29
Without email, the same events show as unread counts on the site.

### PLUME-30
A day before a scheduled round ends, a member who has not sent a letter in one of its threads
gets a reminder (by mail if opted in).

## Safety

### PLUME-31
A member can block another member they share a group with. Blocking closes any open thread
between them, keeps them from being assigned together in any group, and hides each from the
other's member lists. The blocked member is not told. Neither owners nor managers see blocks.

### PLUME-32
Letters are private to the two partners. Owners and managers can't read them.

### PLUME-33
A member can report a letter, a profile, or a member, with a reason (harassment, sexual content,
spam or scam, under 18, other) and an optional note. A report goes to operators and shares only
the reported letter or profile with them. Letters are not end-to-end encrypted. The group's owner
is told that a report was filed in the group, not by whom or about what.

### PLUME-34
`bin/plume-admin.sh` creates bootstrap invitations (PLUME-17), lists open reports, shows a
reported item, and suspends, unsuspends, or deletes an account or a group, over a `fly proxy`
connection as `bin/tick-recordings.sh` does (TACCT-23). A suspended member can't sign in and
sits out every round until unsuspended.

## Account deletion

### PLUME-35
Deleting an account removes it from its groups (PLUME-23), deletes its profile, invitations it
created, drafts, and email, and the letters it wrote. A member that owns a group must transfer or
delete it first. Each former partner keeps the letters they wrote, and the thread shows the other
side as "a former member" with their letters removed.

## Interface

### PLUME-36
Pages: `/plume` (what it is, sign in), `/plume/join/{token}` (an invitation link: sign up or
accept), `/plume/groups` (the member's groups, invitations by username, create a group),
`/plume/group/{id}` (current round and partners, members, sitting out, and for owners and
managers invitations and settings), `/plume/letters` (open and closed threads across groups,
with unread counts and the next expected delivery), `/plume/thread/{id}` (a thread's letters,
compose, corrections), `/plume/profile`, and `/plume/account` (as TACCT-27, plus email and
notification settings, and data export).

### PLUME-37
Composing shows the character count, the delivery time if sent now, when the round ends, and the
corrections toggle. Reading a letter that welcomes corrections offers `suggest a correction` on a
text selection.

## Open questions

- Name and domain.
- Email provider (Postmark, SES, Resend). The workspace sends no mail today.
- Odd member counts (PLUME-19): one member with two partners, or a three-way thread, or a
  rotating bye?
- Should partners be able to keep a thread open past its round by mutual agreement?
- Whether anyone can create a group (PLUME-10), or only accounts an operator marks as
  organizers.
- Postal address swaps between partners: dropped from the first release, since rounds are short.
  Add back as a per-thread opt-in?
- Should PLUME-35 keep a deleted member's letters for the recipient instead of removing them?
- Moderation: should owners get any tools beyond removing members, given they can't see
  letters?
