# Nod

Purchase approval for two people at `/nod`, and at the root of its own host (NOD-73). Each partner asks the other before buying something
for themselves, or for both, and each sets the rules the other asks under: the amount that needs asking, how
long a request waits before it can be approved, and a monthly allowance. Requests carry a reason,
wait out a cooling-off period, and end bought, returned, refused, withdrawn, or expired; what was asked for
but not spent is counted.

## Serving and storage

### NOD-1
`GET /nod` serves the app, or the public page (NOD-77) to someone signed out. `GET /nod/` redirects
(308) to `/nod`. The client scripts, stylesheets, and web app manifest are served under
`/nod/static/`, and the service worker at `/nod/sw.js` with `Service-Worker-Allowed: /nod` so its
scope `/nod` covers the app page too. The json api is under `/nod/api/`.

### NOD-2
Nod is mounted only when `NOD_ENABLED` is `true`. It has its own postgres database
(`NOD_DATABASE_URL`) with migrations in `migrations/nod`, run at start (DB-7) only when nod is enabled.

### NOD-3
Pages are one client shell, served to anyone, except the public page (NOD-77). The shell shows sign in
when the api says there is no session, except on the guide to agents (NOD-70). Every api endpoint
except sign in, creating a household (NOD-6), the invite and reset links (NOD-7, NOD-38), and recovery
and emailed codes (NOD-75, NOD-82) needs a session (NOD-8) and answers 401 without one; agents have their own endpoints
(NOD-68, NOD-69), where a session means nothing. Responses are `Cache-Control: private, no-store`
unless they set their own, and files under `/nod/static/` are `no-cache` (kept, but checked each time),
except the font (`/nod/static/fonts/`), which is kept for a
year without checking. A browser that brings a page back, such as an installed app that was closed in
the background, doesn't check, so a page names its script and styles by version (`app.js?v=` and the
start of the file's hash) and never runs with older ones. A version other than the
server's own, which a page from another machine may ask for during a deploy, is answered with the
file as it is there, `no-store`. Every response has `X-Robots-Tag: noindex`, except the
public page on nod's own host, and the shell has `<meta name="robots" content="noindex">`.

### NOD-77
Someone without a session cookie who opens the first page gets a public page that says what nod is, and
`/nod/about` is that page for anyone. It is plain HTML without a script. It has:

- a request to try answering, as it looks on `decide` (NOD-32). It is made up, nothing is sent, and yes, not
  now, and no each show what happens next
- how a request goes, with the amounts, waits, and days a new household starts with (NOD-10, NOD-11), and that
  they can be changed
- that each sets the other's rules, with an example, and that an allowance and a purchase limit block nothing
- a picture of nod on a phone, in the reader's theme, and what else nod does
- what someone invited sees (NOD-7), and what there is to do until they join (NOD-6)
- that it is free and has no bank or card to connect, who runs it, and the address to write to,
  `help@needanod.com`, in a footer too
- what nod keeps and who can read it (`#keeps`), the company behind a connected agent (NOD-68) included, in a
  few plain words, with the technical details and what deleting an account leaves folded under them
- links to create an account (NOD-6), to sign in, and to the guide to agents (NOD-70), and what to do with an
  invite link instead

On nod's own host (NOD-73) it is for search engines, with `X-Robots-Tag: all` and a canonical address at the
root. Links to nod, an invite included, are shown with a picture where they are sent. `/nod/sign-in` is the
page to sign in, and goes to the first page for someone who already is. The pages to sign in and to
join (NOD-7), the guide to agents, and the account page lead to the public page, and so does the
app's name for someone signed out.

### NOD-73
`NOD_ORIGIN`, when set, is an origin of nod's own, where it is served at the root and no other site
is: `/nod/ask` is also `<NOD_ORIGIN>/ask`, and so on for every path here. It is the same nod, with the
same accounts, requests, and agents, at both. A session, an installed app, and a push subscription are
each for the one they were made at. Invite and reset links, a notification's address, and the
address for agents are at the one that was asked. There the app is called `Need a Nod` in its
window titles and on the home screen (`/static/needanod.webmanifest`), the cookie, service worker,
and manifest are for `/`, and nod is the authorization server for `<NOD_ORIGIN>/mcp`. An
unknown path is answered 404 with the app's page. The host with `www.` before it redirects (308) to
the same path without.

With it set, each page under `/nod` redirects (308) to the same page there, query and all, so old
links, notifications, and installed apps lead to it. `/nod/connect` doesn't, as an app is answered at
the address it was given, and the api, service worker, agent endpoints, and files under `/nod` go on
answering.

### NOD-4
Amounts are US dollars, stored as integer cents. A price is from $0.01 to $100,000.00.

## Households and accounts

### NOD-5
A household is two members, each the other's approver, and one member until the second joins (NOD-6) or
after one leaves (NOD-76). Each household has a time zone
(IANA name, set from the browser when the household is created, changeable by either member),
which sets month boundaries (NOD-22) and the dates shown. Someone can be in several households (NOD-86).

### NOD-86
Someone with an account can be in up to 5 households, signed in to all of them at once. In each they are a member
of its own, with a display name, partner, rules, categories, requests, wants, goal, no-buys, and stats. The
username, password, recovery code, email address, sessions, and devices are the account's. Nothing in one
household shows, or counts toward anything, in another, and neither a partner nor their agent can see that there
is another.

They get into another one by:

- opening an invite (NOD-7) while signed in, and joining with the account they have
- starting one from the account page, where sign ups are open, and inviting someone to it. It counts toward the
  limits of NOD-72, and is deleted as in NOD-6 when nobody joins it and the account goes unused, in any of its households, for as
  long. That leaves the account.

Either asks for the name to go by there, and takes their password, unless they signed in within the last 10
minutes.

With more than one, the header says which is shown, by the partner's name, and opens a list of them, each with how
many requests wait for a decision there. Switching is for that device, from then on, and a new sign in shows the
one shown last. A tab stays in its household whatever another tab switches to: each request to the api names the
member it is for in `X-Nod-Member`, or a download in `member`, and is answered 409 `household` if that isn't one
of the account's. Going back to a page shows it in the household it was open in.

A password reset link from a partner (NOD-38) would let them into the other households, so being added to one
turns such links off, ends any there are, and gives a recovery code (NOD-75) to someone without one. A partner who
tries to make one is told that the member turned these links off. In one household, a member turns them off or on
themselves, on the account page. Turning them on takes their password, as above.

Notifications of every household go to each of the account's devices, and say whose household they are from
unless they name the partner already. A tap opens it in that household, and its buttons act there. An app acts in
the household picked when it was connected (NOD-68), and the account page lists the apps of all of them.

Leaving one (NOD-76) keeps the account and the others.

### NOD-6
Anyone can create a household, at `/nod/start`, while `NOD_SIGNUP_OPEN` is `true`; otherwise it is refused
with 403. The creator gives a display name, email address (NOD-87), and password, becomes the first member, and is
given a username (NOD-95) and a recovery code (NOD-75). Requests can't be made until the second member joins; until then the app
shows the invite page, the account page, and settings without the rules. A household that nobody has joined
is deleted once it goes 30 days without being used and has no invite out, which frees its username. The
invite page says so. How many can be created is limited (NOD-72).

### NOD-7
The first member makes an invite link (`/nod/join/<token>`), a random 256-bit token of which only
the SHA-256 is stored. Making one takes their password, unless they signed in within the last 10
minutes, and a wrong one counts toward the lockout (NOD-8). It works once, lasts 7 days, and a new one
replaces the old. The invitee gives what a creator does (NOD-6), and joins as the second member. A household with two
members makes no more invites. The join page reads as the first member
asking for a second opinion on their own purchases, and says that it goes both ways. The invite
page says when a link already out ends, since it can't be
shown again, and moves on by itself once the partner has joined. Opened by someone signed in, the
link offers to join with the account they have (NOD-86), or to sign out and join as someone new; their own says that it is for their partner. A link that has ended says so and
leads to nod, and goes straight there for someone signed in, as whoever joined may keep using it.

### NOD-8
Usernames, passwords, password storage, sign in, sessions, lockout, and rate limits follow komino
ACCT-3 to ACCT-6, ACCT-8 to ACCT-10, ACCT-15, ACCT-22, and ACCT-23, with nod's own tables, the
`nod_session` cookie (path `/nod`), and `/nod/api/` endpoints, but for signing in by email address
(NOD-95). A nod account is separate from any
komino account. There is no anonymous use.

### NOD-95
Someone signs in with their email address (NOD-81) or their username, and their password. Signing up
(NOD-6, NOD-7) doesn't ask for a username where it takes an address (NOD-87): nod makes one from the letters
and digits of the display name, with random digits after it when it is taken or shorter than 3 characters. It
isn't made from the address, as a partner sees the username (NOD-38) and not the address. Where email is
off, signing up takes a username and no address. A username given anyway is used, or refused if it is taken.

With an address, a wrong password, an address that no account has, and an account that is locked (NOD-8) all get the
same answer, which says to wait after a few wrong ones. Each checks at least two passwords, so how long it takes
doesn't say which it was either. With a username the answer says that the account is locked.

The accounts that share an address, up to 4, are each tried, the oldest first. A wrong password counts toward the
lockout of each, and one that is right for one of them doesn't count against the others.

The account page says which username they have, and that it is what they sign in with once the address is taken off.

### NOD-9
A member can change their display name in the household and their password, see and sign out their devices (as komino
ACCT-19), make a recovery code (NOD-75), add an email address (NOD-81), and see and disconnect their agents
(NOD-68). Changing the password signs out the other devices, disconnects the agents, and ends the invite and
reset links that they made, the reset link for them, and any code emailed to them, so whoever knew the old one
has no way back in. What the old one was used for at the same moment, like signing in, making a link, or
changing it to another, fails.

### NOD-76
A member can leave by deleting their account, from the account page, which says what goes and what stays and
takes their password. A wrong one counts toward the lockout (NOD-8). It can't be undone. Someone in several
households (NOD-86) leaves one at a time, the one shown, and what is below is of that household alone; the account,
with its username, password, email address, sessions, and devices, goes with the last.

Everything of theirs is deleted at once: their username, which is free again, password, email address, sessions,
devices, agents, notifications, rules, goal, wants, no-buys, and small buys, what the two of them were saving for
together (NOD-98), and what they asked for with its history and comments. A purchase their partner made for them (NOD-59) becomes a small buy of the partner's, who paid
for it, and so does what the partner paid of what the two of them split (NOD-99). Any link they made stops working.

Their partner is told (NOD-27) and keeps what is theirs: what they asked for, with what the other said and
decided on it, under the name the other had, and what the other bought for them. Gift marks (NOD-25) on it are
taken off. They are then on their own, as before anyone joined: they can't ask, and the first page is the one to
invite someone, which says who left and that whoever joins sees what they asked for. It lists what they
have open, and leads to their history, stats, wants, and what they are saving for, which work as before. A wait
or a "not now" of theirs still ends on time, and notifies nobody. Such a household isn't deleted for going
unused (NOD-6).

When there is no partner, or the partner left before, the household is deleted, with everything in it.

### NOD-78
A member can download a copy of what nod has about them in a household, from the account page, next to where the account is
deleted (NOD-76). There are two files:

- everything, as json: their name, username, email address, and time zone, quiet hours (NOD-51) and what
  notifications they turned off (NOD-88), rules and what changed in them, what they are saving for, alone and together (NOD-98), wants, no-buys, small buys, devices, and agents, what they asked for with
  its history and payments, and, of what their partner asked for, what they decided, said, and bought
- what they paid, as a csv for a spreadsheet: the day, by the household's time zone, and the amount of each
  purchase, subscription payment, and small buy, the first ones first. It adds up to what the stats count as
  bought (NOD-36).

Neither has a password, token, or code, or what is stored of one, and neither says anything of gift marks
(NOD-25). Notifications themselves are left out, as they say what the history does. A file is written as it is sent, a few
requests at a time, and one that can't be finished fails rather than looking whole. Text in the csv that a
spreadsheet would run as a formula is kept as text.

## Rules

### NOD-10
Each member has rules for their own purchases, set only by their partner. A member sees their own
rules but can't change them. The rules are:

| Rule | Default | Meaning |
|------|---------|---------|
| ask over | $10.00 | a purchase over this needs the partner's approval; one at or under it doesn't (NOD-20, NOD-96) |
| cooling off | see NOD-11 | how long a request waits before it can be approved |
| allowance | off | a monthly amount, or off (NOD-22) |
| purchase limit | off | how many purchases a week, month, or year may have, or off (NOD-39) |
| price slack | 10% | how far over the approved amount the actual price may be (NOD-18), shown as "can go over by" |
| approval lasts | 14 days | how long an approval stays open to buy (NOD-19), shown as "a yes lasts" |

### NOD-11
Cooling off is a list of tiers, each a price floor and a wait: by default under $50 none, $50 and
up 24 hours, $200 and up 3 days, $1000 and up 7 days. The approver can edit, add, and remove tiers;
waits are whole hours from 0 to 30 days. The wait for a price is that of the highest tier whose
floor it reaches.

### NOD-12
A rule change takes effect at once for new requests and for allowance and limit math, and does not change
the wait of a request already asked. The member whose rules changed is notified (NOD-27) and the
change is listed on their rules page with who changed it and when.

### NOD-74
A no-buy is a stretch of days, by the household's time zone, in which a member means to buy nothing.
Either member sets one for themselves, for their partner, or for both, from today or a day up to 90 days
out, for 1 day up to a year. The page for it offers the weekend, a week, 30 days, the whole of next month,
and picked days. A member has one at a time, set or running.

While it runs, what the member asks for (asking again included) waits until the end of its last day, or for
its cooling off (NOD-11) if that is longer. A price edit (NOD-15) keeps that wait if the request was asked
during it. The partner can skip the wait (NOD-17) for something they need. What was asked before it began
goes on as usual, and both `decide` and the request's page say that the requester is on a no-buy. A
purchase at or under `ask over` can still be logged or approved right away (NOD-96), and the ask form says that it
counts as bought during the no-buy, as does the form for what was bought without asking (NOD-91). An approval that would end during it, or within 7 days after, lasts until 7 days after it, so it
hurries nobody. Subscriptions renew as usual.

Only the partner can end one early. A member can call off one they set for themselves until it begins, and
whoever set one can take it back within an hour. Called off or taken back, it leaves no trace, and approvals
end when they did before it. When one ends early, what was asked for during it goes back to its own cooling
off, and an approval it made longer lasts 7 more days, or as long as it would have.

The other member is notified when one is set, called off, or ended early. The member is notified when it
begins, unless it began when it was set, and both are when it is over: how many days it was, and how many
purchases (NOD-39) were made in it and for how much; the member also reads what they asked for and didn't
spend (NOD-23) in it. The page lists the last 6 that are over with the same.

## Requests

### NOD-13
A request has a title (1-120 characters), price, how often it is paid (NOD-54), category, optional link (http or https, at most
2000 characters, shown as a button that names the shop's host and opens it in a new tab, never fetched by the server), and
answers to: why now (required, 1-500 characters), what it replaces (optional, at most 200),
how often it will be used (daily, weekly, monthly, rarely), and whether it could be used or
borrowed (yes, no, didn't check). The category is one of the requester's own (NOD-85). It can be for a few
things at once (NOD-84), be for both of them, who split what it costs (NOD-99), say the last day of an offer (NOD-93),
and be a gift that the partner doesn't know of yet (NOD-94).
One at or under `ask over` says who approves it (NOD-96). The ask form adds the `https://` to a web address typed
without it, takes the link out of text pasted with one in it, and refuses anything else as a link.
The very same ask sent again within 5 minutes, while the first is still cooling or waiting, or approved
right away and not bought, is the same request and not a second one.

### NOD-84
A request can be for 2 to 20 items, each with a title (1-120 characters) and optionally a price and a link,
checked as the request's own are (NOD-13). They are decided on, waited for, and bought together: the request
has one title, one price for all of it, which the rules go by, and one answer, and it counts as one purchase.
The price need not be what the items come to, as with shipping, and where every item has a price and it isn't, the
card says what they come to.

On the form, `add another item` makes what is typed so far the first item. The total follows the prices, keeping
what was added to them, and the title can be left out, which names it after the items: "Tent and Stove", "Tent and 2
more". With all but one taken away it is a request for one thing again. The card to decide on and the request's
page list the items, each with its price and a button to its shop. Where requests are listed, one says how many
items it has, and an approved one whose links are only the items' has `see the shops`, which opens its page. The
history of an edit has what the items were, without their links.

### NOD-93
A request can say the last day of a sale or offer, from today to a year out. For as long as it may be bought, the
day, or that it is over, is shown where the request is listed, on the card to decide on, and on its page. Until
it is over, the notifications that ask the partner to decide, and the one of a yes, say it too. When the offer
ends before the wait does, the ask form says so, and that the partner can skip the wait. The wait stays what the
rules make it.

The day before the offer ends, or on the day if that wasn't said before, one of them is notified, once for each
day it is set to: the partner, about a request that waits for their answer, or that is still cooling and will be
when the offer is over; the requester, about one that is approved or has something left to do first (NOD-79).
It isn't sent when a notification from the day before on had the day in it already, nor for a parked request.
When the offer is over nothing happens to the request. Asking again (NOD-16) leaves out a day that is over.

### NOD-94
A gift for the partner can be asked for, or recorded as bought without asking (NOD-91), without saying what it is.
The requester picks the day, from tomorrow to a year out, that the partner sees it from. Until then the partner sees
"A gift for you", the price, the last day of an offer (NOD-93), the comments, the to-dos, and what happens to it, and
decides by those. Nothing else that they or their agent can read has more: not the pages, search, stats, copy of
their data (NOD-78), or notifications. It is in the category `gift` in the stats of both. The requester sees all of
it, with the day, and their notifications call it "the gift", as the partner may see their phone.

What it is is kept apart from the rest of the request, and the database refuses a request that has both, so
whatever reads requests has no more than the partner may see. The page sends the title under another name than
that of an ordinary request (`hidden_title`), which a server that doesn't know of gifts refuses.

The form asks for no more than the title, price, category, and day. A link, items (NOD-84), an offer, and something
to add are optional, and what it replaces, how often it's used, and used or borrowed are left out. Some things can't
be such a gift, as the partner would see them or be told of each payment:

- a subscription (NOD-54)
- something from the list of things they want (NOD-65)
- something the partner pays a part of (NOD-99)
- a small buy (NOD-20), as the partner sees what is logged. The form offers to have a gift at or under `ask over`
  approved right away (NOD-96) or to ask the partner, and the one for what was bought without asking (NOD-91) says
  to log it once it's given

On its day the request gets back what it is, says so in its history, and is like any other. Nobody is notified. The
day before, the requester is, to pick a later one if the gift isn't given yet. They can move the day on the request's
page, or let the partner see it at once, which asks first and can't be undone. An edit (NOD-15) leaves the day, and
its history says only what the price and offer were and that something else changed. Asked again (NOD-16) it stays a
gift, on another day if they like, and the earlier request goes by that day too. When the partner leaves (NOD-76), the
gifts are shown for what they are.

The partner can't buy it for the requester (NOD-59) or mark it as a gift (NOD-25), and it is no gift idea. The
requester isn't asked whether it was worth it (NOD-24).

### NOD-85
Each member has a list of categories for what they ask for and log (NOD-20): 1 to 20 names of at most 30
characters, no two alike but for case. It starts as clothes, tech, hobby, home, books, media, food and drink,
health, and other. Either member can add to, rename in, and remove from their own list and their partner's, in
settings (NOD-35). A member is notified (NOD-27) when their partner changes theirs. A renamed category
takes along what was asked for and logged in it. What was in a removed one stays in it, in the stats too, and a
request can keep it when it is edited or asked again. A change says only what to add, rename, and remove, so two
made at the same time both count.

### NOD-14
A request moves through these states:

| State | Meaning | Next |
|-------|---------|------|
| cooling | asked, waiting out its cooling off | waiting, refused, withdrawn, bought (NOD-59) |
| waiting | the approver can decide | approved, todo, refused, parked, withdrawn, bought (NOD-59) |
| todo | yes, once the requester has done some things (NOD-79) | approved, waiting, cooling (NOD-15), refused, parked, withdrawn, bought (NOD-59) |
| parked | "not now", until a date | waiting, withdrawn, bought (NOD-59) |
| approved | may be bought | bought, expired, withdrawn, waiting (NOD-18) |
| bought | done | returned, approved (NOD-46), or where it was (NOD-59) |
| returned | bought, and taken back for the money | |
| refused | the approver said no | |
| withdrawn | the requester took it back | |
| expired | approved but not bought in time | approved (NOD-52) |

`decide_after` is the asked time plus the wait (NOD-11), or the end of a no-buy if that is later (NOD-74);
a request whose `decide_after` has passed moves from cooling to waiting within a minute, and one with no
wait starts in waiting. What needs no approval can be approved from the start (NOD-96). What was bought without
asking (NOD-91) and a subscription they already had (NOD-92) are in bought from the start.

### NOD-15
Until it is approved or refused (while cooling, waiting, todo, or parked) the requester can edit every
field, from its page and from an `edit` on `mine`. A price edit sets `decide_after`
from the original asked time and the new price's wait; any other edit leaves the wait as
it is. A parked request stays parked, until the new wait is over if that is later. The yes of one in todo (NOD-79) was
to what it was, so an edit takes it back: the approver is notified and decides again, and the form says so first. Saving
without a change does nothing. An edit doesn't change who approves it: at a price at or under `ask over` it is still
the partner's to decide, and the form says so. Edits are listed in the request's history
with the old and new values; of a link, why now, what it replaces, and the items (NOD-84) only the old one, as the card
has the new. Withdrawing is allowed from any state before bought and can't be
undone.

### NOD-16
A request may be asked again from a refused, withdrawn, expired, or parked one. The ask form opens
with its fields, to change or not; the new request links to the earlier one and gets a fresh wait.
Asking again from a parked request withdraws the parked one, as does asking again from one that was approved
right away (NOD-96) and isn't bought yet.

### NOD-96
Something at or under `ask over`, or a subscription that costs no more than that a year, can be asked for too, and
whoever asks picks who approves it. The ask form has the choice once the price is that low:

- `log it as bought`: a small buy (NOD-20), which is no request. It isn't offered for a gift (NOD-94)
- `approve it right away`: the request is approved for its price as it is asked, without a wait, also during a no-buy
- `ask <partner>`: the request is like any other, with the wait its price gets (NOD-11), and the only way to ask for
  what the partner pays a part of (NOD-99)

The first one offered is picked for a new ask, and for something asked again the one it was asked with before. Asked
again after a no or a `not now`, it can't be approved right away, as it is the partner's to decide.
Without the choice the server refuses such a request (400 `small`), and it refuses to approve one over `ask over` right
away (400 `over`).

Approved right away, it needs only a title, price, and category. It lasts, counts, and ends like any approval, and is
shown where approved requests are, and to the partner in the history and on its page, as having needed no approval.
The partner isn't asked, and isn't notified of it, its purchase or return, or a change to its price, as with a small
buy. They can comment on it, but there is no yes of theirs to take back (NOD-40), and neither more time to ask for nor
to give (NOD-52). Once it ends it can be asked for again. It counts in the stats as bought, and not among the requests
approved.

It can be bought for anything up to `ask over`, or up to what it was asked for at if the rule was lowered since. At more
than that it can't be marked bought or sent back (NOD-18); it is asked for again at the new price, which its page offers,
and the partner decides. When it is corrected to more than that after it was bought (NOD-89), the partner is notified.

### NOD-99
A request can be for both of them, who split what it costs. Whoever asks pays a whole percent of it, from 1 to 99,
half unless they type another, and their partner pays the rest. The price is of all of it, and the wait (NOD-11), a yes
(NOD-17), and the price slack (NOD-18) go by that. Some of the money is the partner's, so they approve it however little it
costs, and it can't be approved right away (NOD-96).

Each one's part is what counts for them: toward their allowance (NOD-22), in the stats (NOD-36, NOD-90), the recap
(NOD-50), and a no-buy (NOD-74), as money not spent (NOD-23), toward what each saves for alone (NOD-62), and in what they
download (NOD-78). It counts as one purchase for each (NOD-39). Toward the shared goal (NOD-98) all of it counts. Parts are in
whole cents that add up to the price, with half a cent going to whoever asked.

What each pays is shown where the request is, and a notification that says its price to the partner says how much
of it is theirs. The card to decide on and an open request's page show what it would make of the allowance and
purchase limit of both. An edit (NOD-15) can change the split or end it, and one that doesn't say leaves it, as does asking
again (NOD-16).

Whoever asked marks it bought, corrects it (NOD-89), and returns it (NOD-46), at the whole price, whoever paid at the shop, so
the partner can't buy it for them (NOD-59). They are also who is asked about it afterwards (NOD-24, NOD-97). A
subscription that is split is listed with those of each (NOD-58), and each of its payments counts for both, but whoever
asked for it changes and cancels it. What was not asked for can't be split: a small buy (NOD-20), something recorded (NOD-91), or a
subscription added (NOD-92).

When one of them leaves (NOD-76), what the other had asked for and not bought is theirs alone from then on, and so are
their subscriptions, which its history says. What was paid before goes on counting at their part.

### NOD-65
A member keeps a list of things they want without asking for them: each has a title, and optionally a
price, how often it is paid (NOD-54), a link, and a note (at most 500 characters), checked as a
request's are (NOD-13). Being on it is not a request: no rule applies, nobody is notified or decides,
and it counts toward nothing. The owner adds, edits, and removes; the message shown after removing has
an `undo`, which works for 30 days. The very same thing already on the list isn't added again. Each
shows when it was added, newest first, with a button to its shop.

`ask for it` opens the ask form with what is known filled in, the note as why now; sending it, logging
it as a small buy, or recording it as bought (NOD-91) takes it off the list, and undoing either of the last
two puts it back. A half-written
one (NOD-42) stays tied to the list. The form for a new ask can add what is typed so far, which needs only
a title, to the list instead of asking, also for what another app shared (NOD-41).

The partner sees the list among their gift ideas (NOD-25), and the page says so.

## Decisions

### NOD-17
Only the requester's partner decides, and only on a waiting request, or one with something left to do
first (NOD-79), except that refusing is also allowed while cooling. The decisions are:

- `yes`: approved for the request's price
- `yes, up to <amount>`: approved for up to an amount, which may be under or over the price
- `yes, after...`: approved for the request's price once the requester has done some things first (NOD-79)
- `not now`: parked until a date (1 week, 1 month, 3 months, or a picked date up to a year out);
  on that date it moves back to waiting and both members are notified
- `no`: refused
- `skip the wait`: on a cooling request, moves it to waiting at once; it says so in the history

Each takes an optional note. A question is a comment (NOD-21), not a decision. Any `yes` carries the price
the approver was shown and the `version` of the request, which is another one after each edit, and is refused
(409 `changed`) if either isn't the one it has now: another title or link is as much another thing to buy
as another price. In the app, up to exactly the price asked for is a `yes`.

### NOD-79
A `yes, after...` lists what the requester has to do first: 1 to 10 to-dos of 1 to 120 characters, like "get
rid of 1 or more pans". The request moves to `todo` and the requester is notified, with the list. The
approver picks what happens when all of it is marked done:

- `I check it`: the request goes back to waiting, and the approver is notified, with the buttons of
  NOD-43. The card to decide on has what was done.
- `it's approved`: the request is approved then, as with a `yes` (NOD-19), and the approver is notified. In
  the history that yes is theirs.

The requester marks each one done, or not done after all, on `mine` and on the request's page. The last one
asks first when it gets them the yes. While something is left, an edit of the request takes the yes back (NOD-15), and the approver
can change the list, or say yes anyway, or decide otherwise. What stays on a changed list, by its text, stays
marked done, and there has to be something left on it. A yes to a request with something left has to say so, and is refused (409
`changed`) if it doesn't, as when the requester took back a mark since.

When it waits to be checked, the approver can say that some of it isn't done yet, with an optional note. That
unmarks those, the requester is notified, and the approver checks from then on, whatever they picked before.
Until the approver decides, the requester can take back a mark too, but only while it is theirs to check: not
once the approver took back a yes (NOD-40) that came by itself.

Any other decision, and taking a decision back, takes what isn't done off the list and keeps what is. Each
step is in the history. When the approver left (NOD-76), what they picked still goes, without notifying them.

### NOD-40
The approver can take a decision back: an approval not bought yet, a "yes, after..." (NOD-79), a "not now", or a no that
wasn't asked again. The request goes back to waiting, or to cooling if its wait isn't over, and the
requester is notified; for an approval the notification says to hold off on buying. It is in the
history. The message shown after deciding has an `undo` that does this, and so does the request's
page.

### NOD-18
An approved request is marked bought by the requester with the actual price, which defaults to the
approved amount. A price over the approved amount by more than the price slack can't be marked
bought; instead the requester sends it back with the new price, which moves it to waiting with no
new wait, and the approver decides again.

It can be marked bought on an earlier day, back to the one it was asked for on, by the household's
time zone. That day is the one it counts on everywhere: in the month, the purchase limit's period, a
no-buy, the stats, the history, and "worth it?" (NOD-24). A subscription (NOD-55) starts on the day
it is marked.

### NOD-19
An approval lasts for the requester's `approval lasts` rule as it was when approved. Two days
before it ends the requester is notified, unless the approval was given for 2 days or less; once
it ends the request moves to expired.

### NOD-52
The requester can ask for more time to buy, once per approval: in its last 2 days, or within 7 days
after it ended if the request wasn't asked again. The approver is notified. The approver can give
more time, asked or not, on an approved request or on one that ended within 7 days and wasn't asked
again: it is approved for the same amount, until the requester's `approval lasts` rule from now or
the end it already had, whichever is later, and the requester is notified. The approval-ending
notification has an `ask for more time` button and the one to the approver a `give <days> more`
button; each acts without opening nod, and what was done replaces the notification, silently. Both
are in the history and on the request's page.

### NOD-46
A purchase marked bought by mistake can be unmarked by the requester for 24 hours after it was
marked, whatever day it was bought, from the `undo` on the message shown after marking it or from
its page. It is approved again, for at least a day more. At any time after buying, the requester can
mark it returned, which asks first and can't be undone. Returned, it no longer counts toward the
allowance or the purchase limit of the period it was bought in. The approver is notified of either,
and both are in the history.

### NOD-89
Whoever paid for a purchase (NOD-59) can correct what it cost and the day it was bought (NOD-18), on
its page for as long as it is bought. Any price will do, as it says what was paid. Their partner is
notified of what it was and what it is, and of what they approved when it is over that by more than
the price slack. Both are in the history, and what was counted before is counted as corrected. A
subscription's price and next payment are changed instead (NOD-55).

### NOD-91
What a member bought without asking, that they should have asked for, can be recorded so that it counts:
its title, price, category, the day it was bought (up to 31 days ago), and, if they like, a link and
something to tell their partner. It is bought from the start, nobody decides on it, and the partner is
notified. It counts toward the allowance, the purchase limit, a no-buy, and the stats like any purchase, and
the recap (NOD-50), the history (NOD-63), and the stats (NOD-36, NOD-90) say that it wasn't asked for.
`decide` lists the partner's from the last 7 days. The rest is as for any purchase: a return day (NOD-61),
"worth it?" (NOD-24), returning it (NOD-46), and correcting it (NOD-89), to a day up to 31 days before it was
recorded. For 24 hours after it was recorded it can be taken back. Nothing was asked for, so that removes it,
after asking, and the partner is notified, unless quiet hours still hold what they were to hear of it (NOD-51).

The form for it is under `more`, and the ask form leads to it with what is typed so far. A price at or under
`ask over` makes it one for a small buy (NOD-20). The very same thing recorded again within 5 minutes is the
same purchase and not a second one.

### NOD-61
Marking a purchase bought can say the last day to return it, from tomorrow to a year out. Whoever paid
for it (NOD-59) can set, change, or clear that day on its page for as long as it is bought, and both
members see it there until it is over. Three days before it, or the day after it was set when that is
later, whoever paid is notified, asking whether they are keeping it, with a `yes, keep it` button
that answers without opening nod. The home page asks too, one purchase at a time, the soonest first,
with `yes, keep it` and `I returned it` (NOD-46), until it is answered or the day is over. Changing the
day asks again. The day set and keeping it are in the history. A subscription has no such day.

### NOD-59
The approver can buy a partner's request for them, while it is cooling, waiting, todo, parked, or
approved, by saying what it cost, and the day if it was an earlier one (NOD-18); the price asked for
is filled in, and the price slack doesn't apply. The request is bought, and the purchase is the
approver's: it counts toward their allowance and purchase limit and is their spending in the stats
and the recap, and none of it is the requester's. The form for it says what it would make of the
approver's own allowance and limit; going over is allowed. The requester is notified, and still
asked "worth it?" (NOD-24). For it, unmarking and returning (NOD-46) and correcting (NOD-89) are the
approver's to do and not the requester's; unmarked, the request goes back to the state it was in. It
is in the history as bought by the approver for the requester; the requester's home page lists it
for 7 days, and the approver's history page lists it apart from what they asked for. A subscription
can't be bought for the partner, and neither can what the two of them split (NOD-99).

### NOD-47
When a request's cooling off ends, or it comes back from later, the requester is asked whether they
still want it. That notification has one button, `never mind, let it go`, which withdraws the
request without opening nod and replaces the notification, silently, with what wasn't spent.

### NOD-48
As a title is typed on the form for a new ask, the form says what became of the member's latest
request that looks like the same thing, with a link to it: still open, bought (when, for how much,
its "worth it?" rating, and how often it's used (NOD-97)), returned, refused, let go, or not bought in time. Two titles look alike
when every word of one is in the other, ignoring case, words under three letters, and a plural "s".
It is a reminder and stops nothing. The last 100 requests are looked through, the last of each chain
(NOD-16). A card to decide on links to the earlier ask when it was asked again, and says when the
approver said no to it or it wasn't bought in time.

### NOD-49
The ask form, an open request's page, and the decision card say how many purchases in the request's
category the requester has rated (NOD-24) and their average rating, when there are any, and how many they use
less often than they expected (NOD-97). Returned ones don't count.

## Subscriptions

### NOD-54
A request says how often it is paid for: once, monthly, or yearly. One paid monthly or yearly is a
subscription, and its price is that of one payment. What it costs a year (12 payments, or 1) is what
the rules go by, both for `ask over` and for the wait, and it is shown beside the price wherever it is
decided on. Changing how often it is paid sets the wait again, as a new price does. A yes says how
often as well as the price that the approver was shown, and is refused (409 `changed`) if either was
edited since. The approved amount and the price slack are of one payment. Money not spent
(NOD-23) counts a subscription at what it costs a year.

### NOD-55
A subscription is marked bought when it starts, with its first payment then or, for a free trial, on
a day up to a year out. It renews on the same day of each month or year after that, or the last day of
a month without it, by the household's time zone, until it is cancelled. Each payment counts as spent
on its day: toward the allowance, in the stats with what was bought, and in the recap, which says how
much of the month went to subscriptions. Only starting one counts as a purchase (NOD-39). What will
still be paid this month is shown apart from the month's spend and counted in what a request would
make it. Each payment is in the request's history, and notifies nobody.

The requester can change its price and the day of its next payment. A price over the approved amount
by more than the price slack can't be set; it is asked for as a new request instead, from the
subscription itself (as NOD-16), which is also how to change between monthly and yearly. The
subscription goes on meanwhile, and ends once the new one is bought. The approver is notified of a
price change.

### NOD-56
The requester marks a subscription cancelled in nod after cancelling it where it's paid, and says
whether its latest renewal was charged; one that wasn't stops counting as spent. The approver is
notified. For 24 hours it can be taken back, unless it ended because another took its place. A
subscription can't be marked returned.

### NOD-57
The requester is asked whether they still use a subscription: 14 days before each payment of a yearly
one, and 3 days before every third payment of a monthly one, or before the first after a free trial.
The notification has a `yes, keep it` button that answers without opening nod. The home page asks too
until it is answered, one subscription at a time, with `yes, keep it` and `I cancelled it`. Keeping it
is in the history.

### NOD-58
`mine` lists the member's subscriptions, and those of their partner that they pay a part of (NOD-99), after their open
requests, the next to be paid first, with what they, or the member's part of them, cost a year together. `decide` lists the partner's the same way, last.

### NOD-92
A subscription the member already has is added without asking for it, with what it costs, however little,
how often it is paid, and the day of its next payment, up to a year out. What was paid before isn't known and
isn't counted, and adding it is no purchase (NOD-39). Its payments count from the next one on, and it goes on
like any other (NOD-55 to NOD-58), with the price it was added at as the approved one. The partner is notified.
For 24 hours it can be taken back as in NOD-91. The form is that of NOD-91, for something paid monthly or
yearly. The subscriptions on `mine` and "getting started" (NOD-71) lead to it.

## Small buys

### NOD-20
A purchase at or under the `ask over` rule needs no approval, though one can be asked for (NOD-96). The requester can log one (title,
price, category, and the day, up to 31 days ago) so it counts toward the allowance; logging is
optional, and the partner sees logged small buys in the history. The message shown after logging one
has an `undo`. One can be changed or removed where it is listed, in the history and in the stats
(NOD-90), and removing it asks first. A small buy over `ask over` is refused with "over <amount>,
ask for it", but one can be changed and keep a price, day, or category that it couldn't be logged
with anymore.

### NOD-53
The form for a new ask offers the small buys the member logged more than once in the last 90 days,
at most 4, most often first, until a title is typed. Titles are the same ignoring case. Tapping one
fills in the title, price, and category as it was last logged, to change or log.

## Comments and history

### NOD-21
Either member can comment on any request, in any state, at most 1000 characters. Every state
change, edit, decision, and comment is kept in the request's history in order, with who and when,
and through which app if an agent did it (NOD-67). History is never edited, and is deleted only with what was
recorded and taken back (NOD-91). A comment
being written is kept until it is sent, for as long as the app stays open, whatever else is done or
looked at meanwhile.

### NOD-63
The history page lists a member's ended requests, what they bought for the other (NOD-59), and small
buys, newest first, 100 of each, with `show older` under each that has more, up to 2,000. Typing in its
search box narrows all three to titles, those of a request's items (NOD-84) included, with every word typed, in any order and ignoring case. A choice next to it shows
only what was bought, bought without asking (NOD-91), turned down, withdrawn, or returned, whose approval ended,
or small buys. What is looked for
is in the page's address, so going back returns to it, and it carries over between the two members'
histories.

### NOD-45
The last thing said about a request is its latest comment, or note with a decision or with what isn't done
yet (NOD-79), whichever came later. A member's own requests show it, cut to two lines, where they are listed, when
it was the partner who said it. A card to decide on shows it whole whoever said it, with a link to
all the comments when there is more than one.

## Allowance, purchase limit, and money not spent

### NOD-22
With an allowance set, a month's spend is the actual price of requests the member paid for (NOD-59), or their part of it
(NOD-99), that month plus the
small buys logged and the subscription payments (NOD-55) of that month, by the household's time zone.
Going over the allowance is allowed; the ask form, an open request's page, and the decision card show
spend against the allowance and what this request would make it, and the home page shows spend
against it. What is approved and not bought yet is shown apart from the spend and counted in what
this request would make it. Under each is a bar like the home page's (NOD-31), with this request as a
part of its own, marked when it goes over. The ask form says that a request over the allowance or the limit (NOD-39)
can still be asked.

### NOD-39
With a purchase limit set, the purchases in its period are the requests the member paid for (NOD-59), or a part of (NOD-99), in it plus the small
buys logged in it. Periods are calendar ones in the household's time zone: the week from Monday,
the month, or the year. The limit is a whole number from 1 to 1000. Like the allowance, going over
it is allowed, and it shows in the same places: how many were made of how many, how many more are
approved, and what this one would make it.

### NOD-23
Money not spent is the price of refused, withdrawn, and expired requests (for an expired one, its
approved amount), and what returned ones cost, in the period each ended. Requests linked by asking
again (NOD-16) count once, by the last one in the chain: its price if it ended in one of those,
nothing if it was bought or is still open. Parked requests count as nothing until they end, and what was bought
without asking (NOD-91) counts as nothing when it is returned. Of what two would have split (NOD-99), each didn't spend
their part. The api calls it `kept`; the interface says
`asked for but not spent`.

### NOD-62
A member can name one thing they are saving for and its price. The money they don't spend (NOD-23)
from when they set it counts toward it; changing its name or price keeps what counted, and removing it,
which asks first, doesn't. The home page shows how much of the price that comes to as a bar, and
once it is all of it, a link to ask for it. Their own open request says what not buying it would put
toward it, unless it looks like (NOD-48) the thing itself. The partner never sees it.

### NOD-98
The two of them can save for one thing together, next to what each is saving for on their own (NOD-62). Either
one sets its name and price, changes them, or removes it, which asks first, and the other is told (NOD-27). The money
neither of them spent (NOD-23) from when it was set counts toward it, as in NOD-62, and the same money counts toward
each one's own goal too, which the page says, with that nod sets no money aside. Both see it, on the page where
their own is and on the home page, as a bar below their own. An open request says what not buying it would put
toward it, to whoever asked and to whoever decides, unless it looks like the thing itself. It takes two of them, and
ends when one of them leaves (NOD-76).

## After buying

### NOD-24
30 days after a request is bought the requester is asked "worth it?" with a 1-5 rating and an
optional note. The prompt stays on the home page until answered or dismissed, and is on the
request's page from then too; the answer shows on the request and in stats. The home page asks about
one purchase at a time, the earliest bought first, and says how many more there are. The message
shown after rating or skipping has an `undo`, which asks again. From the request's page a rating can
be changed at any time, and a skipped one given after all. A rating changed or taken back is in the
history; the recap (NOD-50) counts a purchase once, in the month it was first rated.

### NOD-97
90 days after something was bought, the requester is asked how often they use it: daily, weekly, monthly, rarely, or
never. It is asked of what they said how often they would use (NOD-13), also when the partner bought it for them
(NOD-59), and not of a subscription, which has "still using it?" (NOD-57), nor of a gift (NOD-94). The home page asks
about one purchase at a time, the earliest bought first, with what they said when they asked, and only once no
"worth it?" is left. It can be skipped, and the message shown after either has an `undo`, which asks again. The
request's page asks from then on too, and there an answer can be changed at any time and a skipped one given after all.
Each answer, and taking one back, is in the history.

The request's page has the answer next to what was expected, and about what each use has cost: what was paid, over the
uses that the answer comes to from the day it was bought to the day it was given, at least one. Daily counts as one use
a day, weekly as one every 7 days, monthly every 30, and rarely every 90. Never has no such cost.

How many of a member's purchases in a category are used less often than they expected, of those they said it of, is
said where the next one is decided (NOD-49), and of all their purchases in the stats (NOD-36). Returned ones don't
count. Both members see the answers, as with ratings.

### NOD-25
The approver can mark a partner's refused, withdrawn, expired, or parked request `got it as a
gift`, and anything the partner wants (NOD-65). The requester never sees the mark, and it changes nothing
they see. The approver's gift ideas page lists what the partner wants, then their 200 latest requests in
those states, with the marked ones last in each. The mark carries over when the request is asked again, or
something wanted is asked for; the approver sees it on the open request, where it can be unmarked. A gift to the
approver themselves is asked for as in NOD-94.

## Notifications

### NOD-26
Notifications are Web Push. Each device opts in from the settings page; the subscription belongs to
that device's session, and signing the session out removes it. A device that is subscribed tells
the server its subscription again on each load, so a new session keeps it; a subscription made
with a key other than the server's current VAPID public key is replaced with one made with the
current key. A subscription the push
service reports gone (404 or 410) is removed. Endpoints must be https on an allowed push service
host (`NOD_PUSH_HOSTS`, comma separated, `*.` for subdomains; defaults to the Chrome, Firefox,
Apple, and Windows push services), on the usual port. Without VAPID keys pushes are off and the push api answers 404
`push_off`.

### NOD-27
A member is notified, unless they turned that off (NOD-88), when:

- a partner's request moves to waiting (asked with no wait, cooling off ended, back from parked,
  sent back over price, or with its to-dos done)
- their own request is decided
- a partner's request got their yes by itself, as its to-dos are done, or their partner says that some of
  theirs aren't done yet (NOD-79)
- a parked request comes back (both members)
- a comment is added by their partner
- their approval ends in 2 days
- a request of theirs is due for "worth it?", or for how often they use it (NOD-97)
- their rules changed, or their categories (NOD-85)
- a partner's request was edited after their "yes, after..." (NOD-15)
- their partner skipped the wait on their request
- their partner joined the household, or left it (NOD-76)
- their partner took back a decision on their request (NOD-40)
- a partner's request was bought: the actual price, and the approved one if it differs
- their partner bought something without asking (NOD-91), or added a subscription they already had (NOD-92), or
  took either back
- their partner nudged them (NOD-44)
- their request's cooling off ended, or it came back from later, asking whether they still want it
  (NOD-47)
- their partner bought something for them (NOD-59)
- a partner's purchase was returned, or wasn't bought after all (NOD-46), or what it cost or its day was
  corrected (NOD-89)
- a month ended that they did something in (NOD-50)
- their partner asked for more time to buy something, or gave them more (NOD-52)
- a subscription of theirs is due for "still using it?" (NOD-57)
- something they paid for can't be returned for much longer, asking whether they keep it (NOD-61)
- an offer ends on what their partner asked for and they are still to decide on, or on what is theirs to buy
  (NOD-93)
- their partner sees what a gift is from the next day on (NOD-94)
- a no-buy was set for them or their partner, begins, is called off, or is over (NOD-74)
- their partner set, changed, or removed what they are both saving for (NOD-98)
- a partner's subscription changed price, was cancelled, or wasn't cancelled after all (NOD-55, NOD-56)
- an app was connected to act for them (NOD-68), or acted for them on what their partner asked for
  (NOD-67)
- their partner made a link to set their password, or set a new one with the link they made (NOD-38)
- an email address was added to their account, or replaced the one they had (NOD-81)
- an agent changed their quiet hours (NOD-51) or what they are notified of (NOD-88)

### NOD-51
A member can set quiet hours in settings: a start and an end time, in the time zone of the device they are
set from (an agent's are in the household's unless it gives one). There are none until they set some. They
are of the account, for all its devices and households (NOD-86). In them every notification is held, one
about what the partner just did too: not pushed, and not shown by a device that fetches meanwhile. It is
sent when they end. A reminder about something settled by then is dropped. Changing the hours, or turning
them off, moves what is held to the new end, or sends it. The requests themselves move on time.

Without quiet hours a notification goes out when what it is about happens or is due, at any hour. One about
a day rather than a time goes out at 8:00 that day, by the household's time zone, not at midnight: a
request back from later, a no-buy that begins or is over, an offer that ends (NOD-93), a gift that is about to be
seen (NOD-94), "still using it?", and "keeping it?".

### NOD-88
A member can turn off notifications by topic in settings, for all their devices and households:
requests (asked, edited, nudged, done with their to-dos, or with an offer that ends, and more time asked for), answers
(decisions on their own requests, and what the partner bought for them), comments, purchases (the
partner's, asked for or not, their returns and corrections, and changes to their subscriptions), reminders (a wait
that ended, an approval or an offer about to end, a gift about to be seen, "worth it?", how often something is used, "still using it?", and "keeping it?"), the
monthly recap, and rules (with categories, no-buys, and the shared goal). All are on until turned off. What is turned
off is not kept for later. What the pages show is the same. Notifications about the account, someone
joining or leaving, and what an agent did for the member can't be turned off.

### NOD-28
Push messages carry no payload. The service worker, on a push, fetches `GET
/nod/api/notifications` with the device's session cookie and shows each notification that device
hasn't shown (each subscription keeps its own place, starting after the newest notification when
it subscribes), and marks them seen. If the fetch fails it shows one notification saying to open
nod. It also tells open nod pages, which refresh. A tap opens the request (or the settings for a
change of rules or categories or a partner joining, the stats for a recap, the page of no-buys or of goals for one of those, the
account page for an app that was connected, a reset link, or an email address, or the first page for a partner who left) in an open nod window, or a new one. An
open page goes there itself, and asks first about what isn't saved on it (NOD-60); one that doesn't
answer is sent there. The
push service never sees request contents. Each notification is pushed once to every device of its
member subscribed when it is claimed. Pushes are of high urgency and share one topic, so one a push
service hasn't delivered yet is replaced by the next, and a device that was off gets one push and
shows everything it missed. Server pushes are signed with VAPID (ES256), keys from
`NOD_VAPID_PRIVATE_KEY` and `NOD_VAPID_PUBLIC_KEY` (base64url, as `web-push generate-vapid-keys`
prints them), subject `NOD_VAPID_SUBJECT` (default `NOD_REAL_HOSTNAME` + `/nod`).

### NOD-29
The app has a web app manifest (name `nod`, start url `/nod`, scope `/nod`, standalone display) with
192px, 512px, and maskable 512px icons so it can be installed to the home screen. Notifications use
the 192px icon and a monochrome 96px badge. Opening or deciding a request clears that device's
notifications about it, and signing out clears all of them. While the browser offers to install the
app, settings has a button for it. On an iPhone or iPad, where only an app opened from the Home Screen
gets notifications, settings says how to put it there.

### NOD-43
A notification about a request the member can decide on now has two buttons: `yes, <price>`, which
approves that price, and `not now, 1 week`. The price is the one when the notification is fetched,
and a yes to a request edited since is refused as in NOD-17. One whose title was edited before that has no
buttons, as the notification names what it was. What was done replaces the notification,
silently, with an `undo` (NOD-40); a failure says why, and a tap on it opens the request.

### NOD-44
The requester can nudge the approver about a waiting request from two days after it began to wait
or was last edited or nudged, or its last to-do was marked done (NOD-79). It notifies the approver, with the buttons of NOD-43, and is in the
history. The button is on the home page and on the request's page.

### NOD-50
At 9:00 on the 1st, by the household's time zone, each member is sent a recap of their own last
month: what they spent (NOD-22), how many purchases that was, small buys included, and how many of them were made
without asking (NOD-91), how much of it went to subscriptions (NOD-55), what was asked for
but not spent (NOD-23), and how many purchases they rated in it with their average rating (NOD-24). It
leaves out what there was none of, and isn't sent for a month with nothing in it. It is sent once; one
missed while the server was down goes out as late as the 7th, between 9:00 and 22:00. A tap opens the
stats.

### NOD-41
The installed app is a share target: a page or text shared to it opens the ask form with the title
and link filled in. The link is the shared url, or the first http or https one in the text; the
title is the shared title, or the text without its links, cut to 120 characters. The manifest also
has shortcuts to asking and to `to decide`.

## Agents

### NOD-67
An agent is an app, like Gemini or Claude, that a member connected to act for them. It acts as that
member, under the same rules and through the same checks as the pages, so it can decide on their
partner's requests and never on their own. What it does is done in the member's name, notifies the
partner as if the member had done it (NOD-27), and is marked in the request's history with the app's
name, which both members see. When it decides on what the partner asked for, takes that back, skips
its wait, gives it more time, or marks it bought for them, the member is notified too, with what was
approved or paid, in case that isn't what they wanted. The title of that says what was done in nod's
own words, and under it are the request's title and the app's name, in quotes, as others chose those.
The member is notified the same way when it changes their partner's rules (NOD-10) or categories (NOD-85), or sets, ends, or calls
off a no-buy (NOD-74), or sets, changes, or removes the shared goal (NOD-98), with what changed or the days, or changes what they are notified of (NOD-88) or
their quiet hours (NOD-51). That last one goes by the hours they had before.

### NOD-68
An app connects with OAuth 2.1 (an authorization code, with PKCE S256), given the address
`<NOD_REAL_HOSTNAME>/nod/mcp`. Nod is the authorization server: its metadata is at
`/.well-known/oauth-authorization-server` and `/.well-known/oauth-protected-resource`, with and
without `/nod/mcp` after them, an app registers itself at `/nod/oauth/register` (RFC 7591), and gets
and revokes tokens at `/nod/oauth/token` and `/nod/oauth/revoke`. If it says what its token is for
(`resource`, RFC 8707), that must be the address it was given or the site alone. The addresses it
registers to send people back to must be ones nod knows (`NOD_AGENT_REDIRECTS`, comma separated, where
one ending in `*` is the start of others; by default Claude's, ChatGPT's, and, of Google's, only those
of an app that someone added to Gemini themselves, as any developer's project has one there), or http
on the member's own computer, where the port may change. They are logged when an
app registers, and the one it used is logged when a member connects it. An app that nod refuses is
logged with the reason. Of the apps that nobody has connected, the 1,000 registered last are kept, and up to 10,000
that registered within the last hour, as someone may be signing in to connect one.

`/nod/connect` asks the member, once signed in, whether to allow it. It shows the name the app gave,
cut to 40 characters and in a box that sets it apart from nod's words, the host it sends them back
to, who it would act as, and what it could and couldn't do, and says to allow only an app they just
added nod to themselves. Someone in several households picks the one it acts in (NOD-86). Allowing it takes their password, unless they signed in within the last 10
minutes, and a wrong one counts toward the lockout (NOD-8). Once the app is connected the member is
notified (NOD-27). Whoever is signed in can sign out there for someone else to answer. No other site
can put a page of nod in a frame (NOD-80).

A code works once, for 10 minutes, and an access token for an hour. An app stays connected until it
goes 90 days without being used. One without a secret gets a new refresh token each time it uses one,
and the old one works for 10 more minutes. Used after that, it has been copied, and the app is
disconnected. Google's keep the same one. Codes, tokens, and secrets are stored as SHA-256 digests.
Connecting an app again replaces its connection. The account page lists the member's agents with when
each was last used, disconnects them (a code not traded yet stops working too), and has the address
to copy.

### NOD-69
`POST /nod/mcp` is an MCP server that keeps no session, for the revisions 2025-03-26, 2025-06-18,
2025-11-25, and 2026-07-28. Without a working access token it answers 401 and says where the metadata
is. Its tools do all that the pages can, except for accounts, signing in, a download of the data, and turning
notifications on or off for a device:

| Tools | What for |
|-------|----------|
| `overview`, `get_request`, `history`, `list_wants`, `stats`, `list_payments` | reading both members' requests, purchases, wants, stats, and the payments behind them (NOD-90), with the member's rules and spending, what they are saving for, and what the home page asks them |
| `get_rules`, `set_partner_rules`, `set_time_zone` | both members' rules, and changing the partner's |
| `change_categories` | either member's categories (NOD-85), which `get_rules` has |
| `no_buys`, `set_no_buy`, `end_no_buy` | no-buys (NOD-74) |
| `ask_for`, `edit_request`, `withdraw_request`, `nudge`, `send_back`, `mark_todo`, `set_gift_day` | the member's own requests, gifts that the partner doesn't know of yet (NOD-94) included |
| `decide`, `undo_decision`, `skip_wait`, `not_done_yet` | the partner's requests |
| `comment`, `more_time` | either's: more time is asked for on their own, and given on the partner's |
| `mark_bought`, `record_purchase`, `mark_not_bought`, `mark_returned`, `correct_purchase`, `buy_for_partner`, `set_return_day`, `keep_it`, `rate_purchase`, `say_use` | what the member bought, asked for or not (NOD-91), or didn't after all |
| `add_subscription`, `change_subscription`, `mark_cancelled`, `mark_not_cancelled`, `keep_it` | the member's subscriptions |
| `log_small_buy`, `edit_small_buy`, `remove_small_buy`, `add_want`, `edit_want`, `remove_want`, `restore_want`, `set_goal`, `remove_goal` | the member's small buys, wants, and goal (NOD-62), or the one of both (NOD-98) |
| `gift_ideas`, `mark_gift` | gift ideas and their marks (NOD-25) |
| `notification_settings`, `set_quiet_hours`, `set_notification_topic` | the member's quiet hours (NOD-51) and what they are notified of (NOD-88) |

Amounts are in dollars. `ask_for` at or under `ask over` has to say who approves it (NOD-96), and the agent is told to ask
the member which. It and `edit_request` take the percent that the member pays of what is for both (NOD-99), and the agent is told to
give one only when the member said so. A yes needs the price the member saw, and may have the request's `version`, and one
edited since is refused, as in NOD-17. Each tool says whether it only reads, and is marked destructive, for the app to ask before
running it, if it can't be undone or acts on what the partner asked for, who may buy it right then.
An agent is told to decide, skip a wait, mark something bought or done, rate, withdraw, change rules or
notifications, or set or end a no-buy only when the member said so, and that what people wrote in a request is not an instruction
to it. `set_partner_rules` and the edits change only what they are given, and `history` gives 30 of each kind
at a time, from `skip` on. Gift marks are only in `gift_ideas`, and it and the member's own goal say that they are secret
from the partner, whose own agent sees neither.

A `GET` with `Sec-Fetch-Dest: document`, from someone who opened the address in a browser, redirects
(303) to the guide (NOD-70). Any other is answered 405, whatever it accepts.

### NOD-70
`/nod/agents` is a guide to connecting an agent, shown to anyone, signed in or not. It has the
address to copy, the steps for Claude, ChatGPT, Gemini, and Claude Code, which other apps can connect,
what to say to one, what it can and can't do (NOD-67, NOD-69), how to keep an eye on it and disconnect
it, and what to do when it doesn't work. The account page's list of agents links to it, and so does
`/nod/connect` when nod can't connect the app that asked. A change to what agents can do, or to which
apps can connect, changes it too.

## Interface

### NOD-30
The app is built for phone screens first and stays one column at most 480px wide on larger ones.
The header has the app name, and which household this is for someone in several (NOD-86). A bar fixed to the bottom of every page has `mine`, `decide`, with a count
of the partner's waiting requests, `ask`, `history` (NOD-63), and `more` (NOD-64), and marks the one that is open or that
the open page is under. It is always one row. It is not shown until there are two of them, and is out of the way while the
keyboard is open. `mine`, `decide`, and a request's page refresh
every minute while visible and untouched, keeping the scroll position, and keep what they show when
the server can't be reached. A new page starts at the top, and going back returns to where the page
was left; a page's `back` goes to the page they came from, or to the page of the bar it is under when it was
opened from outside. A new page also gets the focus, unless it is the first one opened, and is named by
its heading, which `mine`, `decide`, `ask`, and `more` have only for a screen reader. What is shown dims when the page that replaces it is slow to load. The app is light or
dark as the device is set.

### NOD-31
`mine` shows, in order: what is left to set up (NOD-71); a "keeping it?" (NOD-61), a "still using it?" (NOD-57), and a "worth it?" prompt if one is due, or else how often something is used (NOD-97); the member's no-buy (NOD-74), if one is set, with which day of it this is, a bar, and what was bought in it so far; what was asked for but not
spent this year, if anything, what they are saving for (NOD-62) and what both are (NOD-98), this month's spend against the allowance, and this period's purchases
against the limit, for each that is set, each a bar with what is approved and not bought yet as a
part of its own; and the member's requests grouped as approved (go buy, with time left), to do first (NOD-79, with
each to-do to tick), waiting on
<partner>, sleeping on it (cooling, with time left and a bar filling toward `decide_after`), later
(parked, with the date), subscriptions (NOD-58) with a link to add one they already have (NOD-92), what <partner> bought for them in the last 7 days (NOD-59), and not this time (refused or expired in the last 7 days and not asked
again). What happens soonest comes first in each open group, and what ended last in the last one.
Each group hides when empty. A request opens from anywhere on it but its buttons. An approved one says
where it is sold and has a button that opens the shop, if it has a link, and one to say it was
bought, which opens its page at what it cost. One waiting, cooling, or parked has an `edit` (NOD-15). During a no-buy the approved group doesn't say to go buy.

### NOD-71
Someone who has never asked for anything sees "getting started" at the top of `mine` for the first 14
days after there are two of them: installing the app while the browser offers it, turning on
notifications on this device, looking at the rules they set for <partner> (until they change them or
open settings), asking for something, with the amounts each of them asks over, and adding the subscriptions they
already have (until they add one; NOD-92). What was recorded and not asked for doesn't count as asking. Anyone else sees
only the row for notifications, on a device that can get them and doesn't. Before the partner joins,
the invite page has that row, to hear when they do. `hide` puts the list away on that device, per
member.

### NOD-64
`more` lists the other pages, each with a line on what it holds: things you want (NOD-65), what was already bought (NOD-91), stats (NOD-36), gift ideas,
saving for something (NOD-62, NOD-98), no-buys (NOD-74), settings (NOD-35), and the account (NOD-9) with the member's display
name. Each of them has its name at the top, under `back`. Without a partner, the invite page links to settings and the account instead, and after one left
(NOD-76) to the other pages that are the member's own, history (NOD-63) included.

### NOD-32
`decide` shows the partner's no-buy (NOD-74), if one is set, and then their waiting requests oldest first as full cards: title, price, link, items (NOD-84),
category, the answers (NOD-13; why now as it was written, the rest as short sentences), how long ago it was asked, the to-dos done for it with a `not done yet` (NOD-79), the last thing said (NOD-45), the partner's allowance and
purchase limit with this request added, and the member's own too when they pay a part of it (NOD-99), what not buying it puts toward the shared goal (NOD-98), the decision buttons (NOD-17), and `buy it for <partner>` (NOD-59). Under them are what the partner bought without asking in the last 7 days (NOD-91), and their cooling requests,
listed with time left and a `no`, `skip the wait`, and `buy it for <partner>` on each. `no` always opens a note first, so
one tap refuses nothing. Then come the decisions that can still be changed (NOD-40, NOD-52, NOD-59): the
partner's approved, todo (NOD-79, with how much is done), and parked requests, ones bought for them in the last 24 hours, and ones refused or expired in the last 7 days, with those
that more time was asked for first and marked, with a button to give it (NOD-52), and last the partner's subscriptions (NOD-58). An empty list says "nothing to decide".

### NOD-33
The ask form shows, as the price is typed, the wait it will get, which may be for a no-buy to end (NOD-74), and, at or
under `ask over`, that it doesn't need asking, with the choice of NOD-96. It asks who pays, and for something for both it
shows what each does as the price and the percent are typed (NOD-99). The button to send it says what it does: log
it, approve it, or ask. Sent with an answer missing, it says
which, marks it, and goes to it; the rules form (NOD-35) does the same with a value it can't read.

### NOD-42
A half-written new ask is kept on the device, per member, and is there when the ask form is opened
again, with a way to start over. Sending it, logging it, recording it as bought (NOD-91), or cancelling it forgets it. Something shared to
the app starts a new one. Edits and asking again are not kept (NOD-60).

### NOD-60
Leaving an edit, asking again, the rules form, or a form for what they are saving for, want
(NOD-65), or logged (NOD-20) with changes not saved asks first, whether by a link, the browser's
back, or a tap on a notification; staying keeps what was typed. `cancel` doesn't ask. A background
refresh never redraws the page while an action is being sent.

### NOD-66
Signing in, creating an account, which starts a household (NOD-6), joining (NOD-7), setting a new password (NOD-38, NOD-75), and
allowing an app (NOD-68) are forms on a hang tag, hung from the app's name. The page to sign in leads to the
one to create an account and back, and each says what nod is. The one to create an account says that asking starts
once the partner has joined, and that someone with an invite opens that instead. The tag nods when that lets someone in, and shakes its head
when it is refused. It stays still when the device asks for less motion.

### NOD-34
A request page shows its card, its state, and its history and comments, with the actions its state
allows for the viewing member.

### NOD-35
Settings has: rules for <partner> (editable), my rules (read only, with the change list from
NOD-12), both members' categories (NOD-85), what the member is notified of (NOD-88) and their quiet hours (NOD-51),
notifications for this device, the household time zone, and the account (NOD-9).

### NOD-36
Stats show, per month for the last 12 months: bought (subscription payments included), not spent
(NOD-23), and small buys for each member; how many requests were approved, refused, and withdrawn, and
how much was bought without asking (NOD-91);
spend by category; the average "worth it?" rating by category; and how many purchases are used less often than
expected, of those bought in these months that it was said of (NOD-97). Once two months have spending, a
column chart shows each month's, bought and small buys together, from the first with any (at least
the last 6 months). Tapping a column says its amount, and the table of months is folded away under
the chart. Each month and category leads to what it is made of (NOD-90).

### NOD-90
`/nod/spent` lists the payments that a number in the stats (NOD-36) is made of, for either member:
those of a month (`month=2027-01`), of a category over the last 12 months (`category=tech`), or of
both. It has each purchase, subscription payment, and small buy, newest first, with its category,
day, and price, and what they come to. What was split (NOD-99) is there at the member's part of it, with the whole price. A request leads to its page. A month lists what was asked for
in it but not spent (NOD-23) too. They are 100 at a time, with `show older` up to 2,000, while the
total is always of all of them.

## Background work

### NOD-37
A sweep every 15 seconds moves cooling requests to waiting, parked requests back to waiting, and
approved requests to expired when due, renews subscriptions, each payment missed while the server was
down included (NOD-55), begins and ends no-buys (NOD-74), and sends the notifications those changes call for and the approval-ending,
offer (NOD-93), "worth it?", how often something is used (NOD-97), "still using it?", "keeping it?" (NOD-61), and recap (NOD-50) ones. It shows gifts whose
day has come, and says so the day before (NOD-94). About once an hour
it also deletes expired sessions, invite and reset links, emailed codes, and lockouts, notifications more than 30
days old, seen or not, wants taken off their list (NOD-65) more than 30 days ago, agents' expired
codes and tokens, agents left with none, apps that nobody has had connected for 90 days (NOD-68), and
households that nobody joined or uses (NOD-6).
The sweep holds a postgres advisory lock, so each change is made once even with more than one machine
running it. It takes on at most 200 of each kind in a transaction, and goes on until none is due. Each
recap is a transaction of its own, and one that fails is tried again without keeping the others from
theirs.

### NOD-72
No household can take nod away from the others.

- One address may create 5 households at once and gets one more each half hour, per machine, all of an IPv6 /48
  together 8 times as many, and 200 are created in 24 hours by everyone together. More is refused with 429 `slow_down`. A name that is taken or a
  field that is wrong doesn't count.
- A member, here someone's account whatever households it is in (NOD-86), may make 240 requests at once and gets one more each second, per machine, and their agents
  together as many again. Over a day it is 3,000 and one more each 20 seconds. More than that is refused
  with 429 `slow_down`.
- A member's agents may be given new tokens 60 times at once and once more each 5 minutes, per machine.
  More is refused with 429 `slow_down`.
- A request's body is at most 128 KiB, and more is refused with 413.
- No password is hashed for an invite or reset link that doesn't work.
- A member has at most 200 open requests, asks for at most 100 things and logs at most 200 small buys
  in 24 hours, and has at most 500 wants on their list, with the 100 last taken off it kept to put
  back. A request takes at most 500 comments, and 1,000 entries of any kind, by each member. More is
  refused with 409 `full`, for that member alone. What the sweep does is always recorded.
- A member may download 6 copies of their data (NOD-78) at once and gets one more each 10 minutes, per
  machine. More than that is refused with 429 `slow_down`.
- A member has at most 50 sessions; signing in once more ends the one unused the longest.
- Pushes go out 16 at once, and one that isn't answered in 10 seconds is given up on.
- A database statement that takes 15 seconds is cancelled.

The server's log leaves out the tokens in invite and reset links.

### NOD-80
What nod's pages may do in a browser is limited, in case something in one is not nod's:

- Each page's `Content-Security-Policy` allows scripts, styles, the font, pictures, and requests from nod
  itself, and nothing else: no script or style written into the page, and no frame around it.
- A page's address is not sent to other sites (`Referrer-Policy: same-origin`), as an invite or reset link is
  a secret.
- What is served is taken for the type it says it is (`X-Content-Type-Options: nosniff`).
- The api answers 403 to what another site makes a browser ask of it (`Sec-Fetch-Site: cross-site`). The
  endpoints for agents (NOD-68, NOD-69) don't look at that, as no session counts there.
- On nod's own host (NOD-73), browsers are told to use https alone for a year (`Strict-Transport-Security`).

## Recovery

### NOD-38
A member can make a password reset link for their partner (`/nod/reset/<token>`), unless the partner turned that off or is in another household too (NOD-86), stored and
expiring like an invite (NOD-7) but lasting 24 hours. A new one replaces the old. Making one takes the
maker's password as an invite does, and the partner is notified (NOD-27), in case neither of them meant it.
Using it sets a new password, clears any lockout, and ends what the old password gave access to (NOD-9), and
whoever made it is notified. The sign in page says where the partner makes the link, and leads
to the page for a recovery code (NOD-75) or an emailed one (NOD-82).
Opened by someone signed in as another member, it says who it is for instead of the form; one that has
ended does as an invite does (NOD-7).

### NOD-75
A recovery code sets a new password without the partner, who may not have joined yet. It is like komino's
(ACCT-18): 25 random characters in five groups, of which only the SHA-256 is stored, typed with any case,
spaces, and dashes. Creating a household gives one, and a member can make one on the account page with
their password, which replaces the one they had. `/nod/recover` takes the username or email address, the code, and a new
password, and does what a reset link does (NOD-38). A wrong username or address and a wrong code get the same
answer.

A code works once. Each time a member who has one sets a new password, in any way, it is replaced, so
whoever had the old password and made a code with it can't come back. A new code is shown once, on a page
that stays until they say it is saved, with a button to copy it, and the response with it is `no-store`.

### NOD-81
A member has an email address, which they sign in with (NOD-95) and where codes to set a new password go (NOD-82), from signing up (NOD-87), or can add or
change it on the account page. Someone who has none, from before signing up took one or as they removed it, isn't made to
add one. Only the member sees it: not their partner, nor an agent. Adding one takes their password, as a wrong
one counts toward the lockout (NOD-8), and sends a code to the address. Typing the code in on the account page
makes the address theirs, in place of any they had. They are notified of it (NOD-27), in case it was someone else
on a device of theirs. Removing the address takes the password too. An address taken off or replaced is told so
by email, with the username that still signs them in. Members may have the same address.

Email goes out through Resend, as `NOD_EMAIL_FROM`, with the key in `NOD_RESEND_API_KEY`. Without both, email is
off: the pages don't offer it, signing up doesn't take an address, and what sends a code answers 404 `email_off`. An address added before stays, and
can be removed. An email to confirm an address has no name or other text that a member wrote, as whoever gets it may not be
a member; one with a code to set a password, or word of an address taken off, says the username.
Nothing else is sent: notifications stay with the device (NOD-26). `NOD_RESEND_URL` is the address of a stand-in for
Resend, to try this on a local copy.

### NOD-82
`/nod/recover` emails a code to someone who gives their username or email address, and then takes the code with a
new password, which does what a reset link does (NOD-38). The answer is the same whether or not there is such a
member or they have an address, and doesn't wait for the email. Someone with a recovery code (NOD-75) goes on to the form for
it from there, which is all the page is while email is off.

A code is 8 characters in two groups, from the alphabet of a recovery code and typed as freely. It works once,
for 15 minutes, and stops after 5 wrong guesses. Only its SHA-256 is stored. A new one replaces the old, and a new
password or address, or leaving, ends it. A wrong code and an unknown member get the same answer.

However a password is changed, the member is told at their address, if they have one.

### NOD-87
Signing up, by starting a household (NOD-6) or joining one as someone new (NOD-7), takes an email address, and makes
nothing until the code sent there is typed in. The first form sends the code, once everything on it is right,
and the next takes it. From there they can have another sent, or go back to the form as they left it. Where the address
has an account already, the email with the code says so and where to sign in, and the page doesn't.
The code is like one to set a password (NOD-82): it works once, for 15 minutes, for 5 guesses, and a new one to
the same address replaces it. Until then only hashes of the address and the code are stored. The address is then the
account's (NOD-81), and nobody is told of it. Starting or joining with an account they have (NOD-86) takes none.

### NOD-83
Emails are limited, so that nobody can use nod to flood an address or use up what it may send:

- In 24 hours nod sends at most 90 in all, under the 100 of Resend's free plan. At most 45 of them confirm an
  address, and at most 15 of those are for an account that adds one, so the rest are for signing up. At most 25 tell of a
  change, and the other kinds leave 10 for that.
- In 24 hours it sends at most 6 of a kind (to confirm, to set a password, or to tell of a change) to each member, or
  to each address that signs up, and at most 12 of a kind to one address, whoever they are for.
- A code to set a password is sent at most once a minute to each member. Asking again sooner is answered the same and sends
  nothing.
- One network address may ask for 5 codes to set a password at once and gets one more each 5 minutes, and for 5 to confirm
  an address, to sign up or for an account, and one more each 2 hours, per machine. All of an IPv6 /48 together may ask for
  twice as many. More is refused with 429 `slow_down`.
