# Detente for phones

GitHub pull request review on a phone, at `https://detente.sh`: the pull requests
waiting for the user, and each one's description, checks, conversation, and files in one scroll,
with comments, replies, resolving threads, marking files viewed, and approving or requesting
changes.

## Serving

### DWEB-1
The site is served only when `DETENTE_ENABLED` is `true`. With a required setting missing
(`DETENTE_GITHUB_CLIENT_ID`, `DETENTE_GITHUB_CLIENT_SECRET`, `DETENTE_SESSION_KEY` of 32 or more
characters), the error is logged and the other sites start without it.

### DWEB-2
The site answers every request to the host of `DETENTE_ORIGIN`, and no request to another host.
None of the other sites are served on that host.

### DWEB-3
Every response has `X-Robots-Tag: noindex`, `Referrer-Policy: no-referrer`, and a content
security policy that runs only the site's own script, so HTML from GitHub cannot run any. Pages
and api responses are `Cache-Control: private, no-store`.

## Signing in

### DWEB-4
`/login?next=<path>` goes to GitHub with a random state and a PKCE challenge, kept in a cookie
for ten minutes and used once. `/callback` refuses an answer whose state is not the cookie's.
After signing in the user is at `next`, when it is a path of the site; of one too long for the
cookie (2500 bytes) that is its page without the query. One that failed says why, and
trying again is the same sign in to the same page. While still signed in, one that was cancelled or
is over (the browser's back button leads to it) goes on to the page instead of failing. An address (as the proxy says
it in `fly-client-ip`, an IPv6 one by its /64) may take 30 of these steps at once and one more every 2 seconds; more
are answered 429 with a page that says so, and the sign in goes on when it is loaded again.

### DWEB-5
There is no database. The session (login, tokens, and when it began) is in an encrypted
`HttpOnly`, `SameSite=Lax` cookie, `__Host-` prefixed and `Secure` with https. It lasts 30 days from its last new token (a
token lasts 8 hours, so from about its last use), and at most 180 days from the sign in. An OAuth
app's token is never renewed, so its session is, once a day when used.

### DWEB-6
Anyone with a GitHub account may sign in. When `DETENTE_ALLOWED_USERS` (comma separated) lists
logins, only they may: the token of anyone else is revoked, and a login taken off the list is
signed out.

### DWEB-7
An expired token is refreshed when next needed. Requests sent together share one refresh, as a
refresh token works once, and what it gave is held for 10 minutes for a browser that went away
before it had the new cookie. One login's refresh does not hold up another's. When GitHub no longer takes the token, the api answers 401 and the
cookie is cleared.

### DWEB-9
`POST /logout` revokes the token and clears the cookie. A token that has expired is refreshed first and the new one
revoked, as its refresh token would go on working. It needs the site's own `Origin`. The page
asks first when comments not sent yet are kept in the browser, as they go with the sign in. It waits for what is being
sent and drops what is being read, whose answer could sign in again. Without an
answer it says that they may still be signed in; to sign out again does no harm.

## Reading

### DWEB-8
GitHub is asked as the signed in user, so what is shown is what both they and the GitHub App can
read. The api answers 404 for what GitHub does not find and 502 with GitHub's message for its
other errors, an answer cut short and an organization's single sign on or list of allowed addresses
among them. A repository that was renamed or moved is read and
written where it now is. A name that would make the address asked for another one (`.` and `..`, of a file, a ref, a
workflow, or a label taken off) is refused.

### DWEB-10
The first page lists the open pull requests waiting for the user's review, their own, and the
ones they reviewed. Its one box opens what names a pull request or a repository (`owner/repo#number`,
`owner/repo`, a GitHub URL, also of an issue, a commit, a comparison, or code) and searches for anything else (DWEB-35). Who is signed in,
the repositories link, and signing out are at the foot. Every page has Refresh, as a home screen
app has no reload, and a list is read again when the page shows after 5 minutes hidden or is gone back to
(DWEB-102).
A row of a list says when what it is of was updated (`updated 3h ago`), or opened where the list is sorted by that.
Times are relative (`3h ago`, `2w ago`, `5mo ago`, `2y ago`) with the date as their title, a state is a
colored chip (open, draft, merged, closed), and what a title has between backticks is code.

### DWEB-11
A pull request's page shows its title, state, branches,
description, conversation, checks (failed first), and details (DWEB-105), then its files in one scroll. A description of more than about 12
lines is cut until "Show all". A file's name stays
at the top of the screen while its lines are scrolled. Each line has its number (the column as
wide as the file's largest), a `+` or `-` sign, and its code. Long lines wrap where a word ends
when they can, the rest set in from where the line's code starts; "Wrap long lines" turns that
off for sideways scrolling, with the numbers staying in view, and is kept for the next visit. A tab is as
wide wrapped or not, and copied code keeps its tabs and empty lines, without the numbers and signs. A
last line without a line break says so. Fields are 16px, so a phone does not
zoom the page when one takes focus.

### DWEB-12
Review threads are under the line they are on. Outdated threads and those on a whole file are at
the top of the file; an outdated one shows the last 4 lines of the code it was on. Resolved
ones are closed.

### DWEB-13
Files marked viewed on GitHub, with more than 600 changed lines, or without a diff start closed.
One that changed since it was marked viewed, which takes GitHub's mark away, says so until it is marked again.
A file's lines are made when it is first near the screen.

### DWEB-14
A Files card above the diff lists each file with its counts, open threads, and whether it is
viewed; tapping one goes to it. It marks all files viewed (DWEB-158) and collapses or expands them all, and
of more than 10 files finds those with some words in their path.
Buttons at the bottom go to the next open thread ("Threads n") and the next file not viewed
("Files n"; to the next of any when all are viewed), an arrow beside each goes back, and "Review n"
goes to the review box, n being the comments pending. Back goes to viewed files too, and from within
a file to its start. Threads are gone through in the order they have on the page: from the one gone
to last while it is in sight, also when it was resolved since, else from the top of the screen. The
files near it get their lines first, so it stays where it was scrolled to; those further off get
theirs when they are near the screen.

### DWEB-15
Where GitHub has more than is shown (files past 3000, older comments, more threads), the page
says so with a link to it there. Lists (the first page's, a repository's, a search's) read the
rest 50 at a time with "Load more" (20 of pull requests that are not of one repository, DWEB-35, and 25 of those that
are, which take GitHub long: the second 25 are read as the end of the first comes near), as far as
GitHub's search gives them (1000), with a link to it for
the others. Of more than 100 checks, the rest are linked.

## Writing

### DWEB-16
Changes are `POST` json requests with the site's own `Origin`, refused with 403 otherwise. Text
is refused with 400 before GitHub is asked when it is empty or over 65536 characters. Text that
could not be sent stays in its box, with what went wrong under it. When no answer came to a write, in two
minutes or as the network went, it may have gone through, and the page says to look before trying again; a
read is given up after one minute. The same is said when it is GitHub that did not answer the site's write, or
gave up on it (a 502 or a 504), and of a 5xx answer that is not the site's own.

A change names who is signed in as the page has it (`x-detente-login`). When another has signed in since, in
another tab, it is refused with 409.

That a text was sent is kept with it (DWEB-17) until an answer comes. A page opened before that, as when the last
one was left, has the text in its box again, and under it that it may have gone through. Where what is read has it,
by the reader, saying the same, and written since, the box is empty instead: a comment, a reply, a comment on a line
or a file, and a review of the same verdict, when all the pending comments sent with it are there, which then
go too. A new issue is looked for by its title, and the page says over its boxes what it went through as; a new pull request is the one open
from its branch.

### DWEB-17
The page comments on the whole pull request, replies to a review thread, and resolves a thread or
opens it again. A reply shows under the thread once GitHub has it. With a reply written, the button that
resolves the thread sends it first ("Reply and resolve"). What is being written in the
review box or a line's box is kept in the browser until it is sent or cancelled, so a reload
opens it again. A box with something in it stays open when another is opened, and text whose lines
or file the changes no longer have, or whose lines, any of them, say something else since, is shown, on the
file or by the review, to copy, move, or remove. So is a reply or an edit whose thread or comment is gone,
or was not read (on an issue over the box to write in), and a reply to a thread on a file that is no longer
changed. A write refused as signed out offers "Sign in again" in
a new tab, keeping the text. Two tabs on one pull request share what is kept: once one of them sent or dropped a text, the box of the other that
says just that empties (not one a comment is edited in). It is kept for each login:
when who is signed in can not be asked, for the one of last time, until they sign out. While its text is
sent a box can not be written in, and all its buttons wait. Once it is sent the box is
empty and can be written in, also when the preview (DWEB-54) was showing.

### DWEB-18
Tapping a line picks it and shows a Comment button at its end, and Edit where the file can be changed
(DWEB-92); tapping another line on the same
side of the same hunk picks the lines between them, and tapping the one picked line lets it go.
Comment opens a box to comment on what is picked, on the side it is on (a line's number opens
it at once), and a tap on a line of that hunk then adds it to the lines commented on: the box moves under the last of
them, and is still written in where it was. The new
thread shows under the line, and is asked for by its comment (`/threads`), so it can be replied
to and resolved at once; when it is not found, replying needs the page reloaded.

### DWEB-19
The review box approves the pull request, with or without text, or requests changes, with text.
Both are of the commit the page was loaded with, so a newer push is not approved unread. The box says
what was sent, also when the page is read again for the line comments sent with it.

### DWEB-20
The end of an open file marks it viewed on GitHub, which closes it, or not viewed. GitHub marks
the file of the newest commit: when that is not the one the page has, the mark is taken back and the page says
that there are new commits.

### DWEB-21
A pull request's GitHub path on the site's host (`/<owner>/<repo>/pull/<number>`, with anything
after it) redirects to its page, so changing only the host of a GitHub link opens it here. That of
one of its commits (`/commits/SHA`) opens that commit there (DWEB-93).

### DWEB-22
Signing in goes to the GitHub App's install page instead of the first page when the app has no
installation the user can use; on the way to another page it goes there, as a public one shows. Until it has one, the first page starts with a box saying so, with
a button to install it. When GitHub refuses as the app is not installed on a repository, the
error says that, and a pull request or repository not found offers "Install the app on this
repository" under Try again, and signing in with OAuth where that is offered. Signed in with OAuth
there is nothing to install, so neither is.

### DWEB-23
`/pr/<owner>/<repo>` lists the repository's pull requests and `/issues/<owner>/<repo>` its issues,
most recently updated first: the open ones, or the closed ones (`state=closed`), and of those what
GitHub's search qualifiers in a box find (`q`), where `#12` opens that one. They are of `/api/search`, which leaves out what is
archived but not of a repository named. GitHub's `/<owner>/<repo>/pulls` and `/issues` on the site's
host redirect there, and the first page's box also opens `owner/repo`.

### DWEB-24
A menu above the files, where there is more than one commit, shows all changes, the changes since the user's last review (when the
head has moved since), or one commit's (the commits listed newest first). A commit's
changes are only read: no threads, viewed marks, or line comments. Those since a review and those
of the newest commit take comments (DWEB-86), but have no viewed marks. Those since a review leave out what the base brought
in (DWEB-132). What was done to the files before another range was shown (comments, marks, a batch of
suggestions) is there when all changes are shown again. The address names what is shown
(`?since=review`, `?commit=SHA`, `?since=SHA`), so it survives a reload, and going back shows what was there before.

### DWEB-25
A review comment on the head's lines holding a ` ```suggestion ` block offers "Commit
suggestion", which commits the block's text in place of the comment's lines to the head branch,
only when the branch is still at the commit the page read or made. The lines as they will be are shown
and asked about first. A comment with more than one such block, or with one where it does not show (in an
HTML comment, or other HTML), offers none, nor does one on lines that start with a removed one (`startDiffSide`),
whose number is of the base. "Add to batch" keeps it to
be committed with others as one commit. A suggestion below lines already committed from the page
is moved by the lines those added or removed, and one for the same lines is refused. The checks and the merge
box are then of the commit made, read until GitHub has it. A comment edited on
the page offers what it suggests then, also in the batch. A box to write
in about the head's lines (a new comment, a reply, one being edited) has "Suggest a change", which
puts those lines in such a block, to be changed there. A block is read as Markdown is, so one holding
code blocks of its own is in a longer fence.

### DWEB-26
With a line comment box open, tapping another line on the same side of the same hunk makes the
comment cover the lines between them. "Add to review" keeps a line comment in the browser,
shown under its line, until the review is sent with it (as a plain comment when there is no
approval or request for changes); it can be edited or removed before then. An edit that was not saved
is kept, shown open whenever the file is drawn, and sent as it stands; the review is not sent while one is
empty. Each is kept with
the commit it was written on and the text of all its lines: after new commits, one whose lines still say
the same, in one hunk, goes with the review, and one where any of them changed is shown at the top of its file as
written on an older commit, and is not sent.

### DWEB-27
Comments show their reactions, which the user can add or take back. One that is pointed at, has the keys, or is held
for half a second on a touch screen shows who left it: the logins GitHub names (11 at most for each reaction, though 30 are asked for), the user as "you",
and how many more. They are
asked for then (`/api/comment/ID/reactors`), as with every comment they would cost much of GitHub's limit. Holding one
does not react. The user's own comments
can be edited or deleted (a review's text only edited). An edit is sent with the text it was begun from, and refused
when the comment says something else by then; what was written stays. Adding a reaction, Edit, Delete, and
"Open on GitHub" are behind one "..." button. In a box to write in, the usual action is filled
(Comment; "Add to review" on a line once a review is under way) and Cancel is plain text.
Comments' Markdown is styled as GitHub's: inline code, quotes, rules, task lists, tables,
headings, and the red and green of suggestions and diff blocks.

### DWEB-28
Under the review, an open pull request can be merged (with the methods the repository allows,
of the commit the page read, into the branch it shows: when that is another by then, it is refused, and the page
says so within a minute), have auto-merge enabled or disabled, and be made a draft or ready
for review. A merge or squash offers the commit's title (a squash's filled as `Title (#N)`)
and message to change, GitHub's own when left empty, and to delete the branch after. The button says
how many commits it is of and what is done with them ("Merge 3 commits", "Squash 3 commits and merge",
"Rebase 1 commit and merge"), the question also where they go ("Squash 3 commits into main?"), and the
review's heading how many are reviewed. Auto-merge names no number, as it takes the commits pushed
until then too. One the
user may change can be closed (asked first) and opened again, its title and description
edited under the header (in place of both, and Cancel asks first when something was changed), and users assigned or unassigned, with the repository's assignable
users offered. An edit is refused when the description was edited since the page read it, or the title when that
is changed too, and what was written stays; a title that was not changed here is not sent. An edit of the title, the description, or a comment that was not saved is kept like other
text (DWEB-17) while it differs from what is there, also when it was emptied, and offered when it is edited
again. It goes with a comment that is deleted. The way to merge
is at first the one the user merged with last in the repository, and whether the branch goes too as it was
left the last time; it is not asked where the repository deletes it. Auto-merge is offered for what GitHub takes it for: not one that can be merged already. A merged or closed one's branch, when in the same repository, can be deleted.
One behind its base can be brought up to date (`update-branch`, of the commit the page read), also
when something else blocks it, or the repository always offers that: by merging the base in, or by
rebasing, which asks first as it replaces the branch's commits.
Merging, deleting a branch, and deleting a comment ask first in the page ("Squash into main?"
with Merge and Cancel in place of the buttons, brought into view over the bar), not in a dialog. After a review, a merge, a
draft change, auto-merge, or a reviewer request, the pull request is read again and its state,
conflicts, checks, reviewers, and merge box are shown as they now are; what is being written in
them stays. That the branch goes too is sent with the merge, and the site does both once it was asked,
also when the browser goes away meanwhile; the page says when the branch could not be deleted, and why.
A branch with commits pushed since the merge, or since its pull request was closed, stays, as deleting it would lose
them: the page says so, and that it can be deleted on GitHub if they can go.
GitHub closes what is opened into a branch that is deleted over its API, where its own page opens it into
another. So the site reads the pull requests opened into the branch first, those from forks too, and opens
each into what the merged one went into, the stack's base when it is in one; only then the branch goes. It
stays when one of them can not be moved, or there are more than a hundred, which is said with what was moved
until then, and when the pull request was closed without being merged and others are opened into its branch,
which are named. The page says what will move where the stack it read has it ("Delete the branch after
merging, and open #6 into main"), and what did after.

One into a branch that was merged already goes no further when it is merged. The merge box says so ("#5 merged
orders-1 into main. Merged here, this goes into orders-1, not into main.") in place of that it is ready, and
"Change base to main" is the main button then, before the merge: one press, which changes nothing but the
base. It is read with the stack (DWEB-69), and only said where a single merged pull request of the repository
is from that branch, no open one is, the branch is still at the commit that one had, and it is not the default
one: a `develop` that is merged again and again is not such a branch.

When a merge is not answered, as the connection dropped, the pull request is read to see
whether it was merged. While GitHub works out whether it can be merged the box says so, and it is asked
again a few times.

### DWEB-29
A GitHub Actions check (not another app's) that failed or was cancelled shows its job's log, from the end of
its line, and re-runs the failed jobs of its workflow run, once for each run and not while others of it go on. The last 1000 lines are read, and shown from 60 before the first error of the
step that failed (the first line that is one between its `Run` title and the first the runner marks as an
error), which is in view; the earlier ones are a tap away at its top, and Next error goes through the errors
shown. The lines wrap, or not with "Wrap", as the code's do. They are shown without timestamps, terminal color codes, and the runner's markers (`##[group]`, `[command]`);
an `##[error]` line starts with `error:`. Titles are bold, and the errors and warnings of compilers and tests
have their color.

### DWEB-30
Reviewers can be requested by login, with the users the repository's issues can be assigned to
offered as it is typed, and so can a team of the repository's owner, as `owner/team`; one who reviewed can be asked again (of apps, only Copilot, which has that name here as on GitHub), and a request to a user or a team taken
back. One who approved or requested changes is shown so though they commented since. Labels are added from the repository's or removed, one
label at a time, so labels the page did not read stay. The picker lists only labels not on the
pull request, of the repository's first 2000. As many of its users, milestones, and workflows are there to
choose from.

### DWEB-31
While a pull request or an issue is shown, it is checked every minute, and when the page is shown again,
for new commits or a change of state; a banner then offers to reload it. With new commits, which a refused merge or
the reader's review may show first, the merge box offers only to reload, as GitHub merges the newest commit alone.
What the reader does here is no news
to them, and the banner goes once the page shows the state it told of. It also says when someone else
commented or reviewed, which can be put off. How many of a pull request's checks are in each state,
its review, and whether it can be merged are asked with that, every 30 seconds while any check runs, and
the checks, reviewers, and merge box are shown again when one changes, the card staying open. So do a log
opened and what was said under a check, while it is shown, the field being written in, and a question of
the merge box or of dismissing a review: what is around that is drawn once it is answered.
Of a workflow run more than once for the same commit by the same event only the last run's checks are
shown and counted, though GitHub counts the cancelled ones of the run before as failed. Two workflows of one name are
two.

### DWEB-32
The "N unchanged lines" row before a hunk, one line high with the hunk's heading, shows those
lines of the head's file: all of them, or with more than 20, 20 at a time after the code above
or before the code below, by an arrow for each, which the heading gives way to. A row after the last hunk shows the rest of the file the same way, unless the
diff shows where the file ends. Those lines are on another background, as GitHub takes no comment on them,
which a tap on one says. The files of a range, a commit, or a comparison have these too.

### DWEB-33
Code is highlighted (comments, strings, numbers, keywords) by the file's extension, by the page's
own tokenizer. Keywords are those of the file's language. In Markdown its headings, list marks, code,
and comments are told apart, in HTML and XML the tags' names and attributes. A block comment or a string of three
quotes goes on over the lines of a hunk, on each side. Where added lines take the place of
removed ones, the words that differ between each pair are marked, words that follow each other
as one, unless the two share less than a third of their words.

### DWEB-34
An image file shows its base and head versions side by side, or on a phone one over the other where they are wide,
served by the site from GitHub in a sandbox. A tap opens one by itself, at its own size, and an svg on GitHub: by itself
the site sends one as text, as it can look like a page of the site. One with a diff (an svg)
shows the diff, with "Show image" for the pictures. The base version is of the commit the changes start at (`/base`,
the merge base), not of what the base branch has since. A range's files and those of a commit or comparison (DWEB-57) show theirs too.
One that fails to load is a link to GitHub.

### DWEB-35
`/search?q=` searches pull requests with GitHub's search and its qualifiers (`repo:`, `label:`,
`author:`, ...). The first page and a repository's page lead to it. A tap cuts what is found down to the
open or the closed ones, one in place of the other, and sorts them. The address of one, or `owner/repo#12`, is opened. The last 8
searches are kept in the browser for each login, to be done again from the page before one is typed.
GitHub gives up on an answer after 10 seconds, which 50 pull requests of many repositories take: without `repo:` 20
are asked for, and when it gave up, once more for 10. When it gives up on those too the page says so, and to
search for less.

### DWEB-36
The search can be of issues instead (`&issues=true`), a tap away with what is typed.

### DWEB-37
The site has a web app manifest and icons, so it can be added to a phone's home screen. The icon
there offers the notifications and searching when held.

### DWEB-38
The server reads no more than it shows: a file over 10 MiB is answered 413, as is an answer of
GitHub's over 16 MiB, and only the last 256 KiB of a job's log is asked for and kept. A file is
passed on as it arrives, not kept whole. What is held whole until its answer is made (a repository's tree, a file as
GitHub renders it, a pull request's diff, the files that suggestions change) is held for two readers at once, others
waiting. A tree over 24 MiB is as one GitHub cuts short, and suggestions whose files are more than 10 MiB together
are refused. Each login may make 120 of the larger reads (files, logs, searches, ranges, and commits of suggestions) a
minute; more are answered 429 with `Retry-After`.

### DWEB-39
The menu at a file's head (DWEB-107) has "Comment on file", which starts a thread on the file as a whole
(`subject_type: file`), and "View file", which shows the head's file (5000 lines at most, its
added lines marked) in place of the diff until "View changes" or until the file or a thread in it is
gone to. The files of a range, a commit, or a comparison have "View file" too. While it is read the page can be
gone on with: a file closed or gone to meanwhile stays so, and the page stays at another file scrolled to.

### DWEB-40
The conversation tells what happened between what was said: commits, force pushes, review
requests, labels, renames, and the pull request being made a draft, readied, closed, reopened,
or merged (the last 80; with older ones it links to GitHub). Comments of a review begun on GitHub and not submitted, which only their
author sees, say so (DWEB-100).

### DWEB-41
A service worker keeps the shell (the document, `app.js`, `app.css`, the icon) and nothing
GitHub says. A page opens from what is kept, without waiting for the site, which is asked for the
document meanwhile: a newer one is kept for the pages after, once its script and styles are here, so
a page is always of one version. The first page is kept only while it is the app, which it is not to
one signed out. With nothing kept the site's answer is given. The home screen app thus opens offline and says
"You are offline." where a page would have loaded.

The document names its script and styles by the version of the three (`/app.js?v=VERSION`), and the
browser holds those for good. Every answer carries `x-detente-version`. A page that is told of another
than its own has the worker fetch the new one, its Refresh and Try again load the page itself, and an
answer it does not understand is said to be of an update.

The document is the same for everyone and says nothing of the reader, so the browser may keep a page
that is left and show it on going back. What needs a sign in is taken away then when there is none any more.

### DWEB-42
`/issue/OWNER/NAME/N` shows an issue: its type, description, assignees, labels, comments, and what
happened to it (labels, assignees, milestones, renames, mentions, and by what and as what it was
closed). It can be commented on, and by one who may change it: edited, labeled, assigned, closed as
completed, as not planned, or as a duplicate, and reopened. The box to comment in is one line until it is
used, with its button then; under it one button closes the issue, for the reason picked at its side.
Closing it as a duplicate, the first issue can be named (`#12`, `owner/name#12`, or an address), and what
it is a duplicate of is by its state from then on. A locked one has no box to comment in for
those who may not write to the repository. GitHub's own path (`/OWNER/NAME/issues/N`) leads to it, as do
issues in a search. The number of a pull request is shown as that, and the other way around.

### DWEB-43
What the reader may not do is not offered: labels, assignees, and reviewer requests take
triage access, re-running jobs write access, making a draft the right to change the pull
request, and approving or requesting changes a pull request that is not one's own. Merge is not
offered, or disabled, while the branch has conflicts or is a draft, and while the branch's rules hold it
(blocked, or behind its base) for all but an admin, who is offered "Merge anyway"; what holds
it is said.

### DWEB-44
Responses carry `Strict-Transport-Security`. The page keeps clear of a phone's insets, and an
open thread on outdated code is counted apart from the open ones the bar goes through.

### DWEB-45
Signed out, `/` says what the site is, what it keeps, and what it may do, with screenshots and
a link to sign in; `/about` says why the site exists, what is stored, what the GitHub App's permissions are for, how
to take its access away, and where to report a problem. Both say that the server's log has the path of each request,
which names the repository and what is opened of it, and the IP address it came from. Any other page signed out names what it is of,
with the sign in that comes back to it and the same thing on GitHub. Both may be listed by search engines
and carry Open Graph tags; every other page stays `noindex`. Signed in, `/` is the app. At its foot, and at that of
`/` signed out, is a link to how to install the desktop app, in its docs.

### DWEB-46
What the browser keeps (comments being written, comments pending for a review) is kept under
the login signed in (`/api/who`), and removed when they sign out, as is what was kept before it was known who
they are, with the files it holds: one
read at a commit is `max-age` a day. Those go too when the session ends otherwise (a 401 to a request that had one).
The answer that ends it has `x-detente-forget`, upon which the page sends `POST /forget`, whose answer has the browser
clear them (`Clear-Site-Data`). Nothing waits for that one: a browser holds it until its cache is cleared, which takes
many seconds when that has much of other sites.
The other tabs drop what they show and what they learned in the visit. Settings of the display and what is kept for
other logins stay. Signing out asks first when comments not sent or changes to files not
committed would go, and names which.

### DWEB-47
An api error says what went wrong (`error`) and of what `kind`: `signed_out`, `not_found`,
`not_installed` (403), `too_large`, `rate_limited` (429 with `Retry-After` and `retry_after`
seconds, from GitHub's `Retry-After` or the reset time of a spent limit), or `failed`. A page
that fails to load links to the same thing on GitHub, as do a file's lines and a job's log
that could not be read, and the files of a pull request, whose header and conversation stay; where the app is not installed, installing it is offered. The head of
a pull request is not asked for while the limit is used up.

### DWEB-48
With `DETENTE_OAUTH_CLIENT_ID` and `DETENTE_OAUTH_CLIENT_SECRET` set, `/login?with=oauth`
signs in through a GitHub OAuth app with the `repo`, `read:user` (for DWEB-155), and `notifications` (to subscribe, DWEB-65)
scopes, which acts wherever the user can
without the GitHub App being installed. The session records which it holds: such a token is
not refreshed, skips the step of installing the app, and is revoked as the OAuth app's on
sign out. GitHub refuses it any query that asks for a team's name, which takes the `read:org` scope: a pull request is
read without, and the teams asked to review it, when it has any, are named from `/requested_reviewers`. Without them the site offers only the app. When GitHub refuses a write because the
app is not installed, the page says so at its top, for the rest of the visit to that
repository or until a write goes through, with the links to install the app and (where offered) to sign in with OAuth.
The foot of the first page names the sign in held, "with OAuth (all your repositories)" or "with the
GitHub App (where it is installed)", and where both are offered has a link to switch to the other.
Which was last signed in with is kept in a cookie for a year: `/login` without `with` is that one
again (`with=app` names the GitHub App). The signed out pages offer both. What the page learned of a
sign in during a visit is dropped when another starts.

### DWEB-49
The Checks card shows the checks that failed or are running, those the base branch requires marked and
first; more than five that were cancelled, passed, or
were skipped are one line counting them, which opens. A cancelled check is no failed one, though GitHub counts
it as that: it is muted, and the checks are "cancelled" only when none failed and none runs. A long comment is cut until it is asked
for, as a long description is. A thread that is resolved, or on code that is gone, is closed:
it says how it stands, who began it, and how it starts. Authors have their picture beside their
name where GitHub gives one.

### DWEB-50
The document, `app.js`, `app.css`, and `sw.js` carry an `ETag` of their content and are answered 304 while
the browser holds them; text is sent gzipped to browsers that take it. `DETENTE_SESSION_KEY`
may hold several keys separated by commas: the first seals cookies and each opens them, so
`new,old` changes the key without signing anyone out.

### DWEB-51
An error in the page that nothing caught is posted to `/api/report` (three a page at most):
its message with paths cut out, the kind of page, and the place in the script. The server
logs them, 30 a minute at most, of which one address sends 9 at once and one more every 6 seconds, cut short and on
one line.

### DWEB-52
The first page lists the pull requests and issues opened lately in this browser (the last 30,
kept for the login), and in a card read when it is opened, the repositories the sign in
reaches, the ones pushed to last first (`/api/repos`: those of the GitHub App's installations but
one that is refused, up to 500 of each of the first 5, or with wider access the user's own), each
leading to its pull requests. Once the page has
seen the app installed, `/api/me?installed=true` does not ask GitHub about it again during
the visit.

### DWEB-53
Settings are kept in the browser and offered on the first page: the theme (the system's,
light, or dark), the code's size, and the tab width. A pull request's bar has More: the top, and of
the conversation, checks, commits, files, stack, review, and merge box those there are and the bar does not lead to, sharing the page's link (the system's share sheet, else
the clipboard), reading it again, GitHub, and on a wide screen the desktop app
(`detente://pr/...`). With a keyboard, `j` and `k` go to the next and the previous file as the bar does
(DWEB-14), `n` and `p` through the open threads, `v` marks the file on the screen as viewed or not, and `/`
finds (DWEB-110). The file gone to last is the one on the screen until the page is scrolled. Resolved
threads can be hidden, and a file's open threads resolved together, asked about first; when that fails on
the way, the ones it resolved show it. A page is a skeleton
until it is read; the page is not announced whole on every change, a file's header names the
body it opens, and the keys stay on a comment once it is posted.

### DWEB-54
A comment box has Preview: what is written, as GitHub draws it in the repository (`POST
/api/preview`, through GitHub's `/markdown`), in place of the box until Write. The first page
also lists the open pull requests mentioning the user and those assigned to them.

### DWEB-55
In the Checks card a GitHub Actions check leads to its run (DWEB-64), and one with write access can cancel a workflow run that is under way, and
approve one waiting for approval, once for each run (all that wait at once: DWEB-121).

### DWEB-56
A review that approved or requested changes can be dismissed, with a reason asked for beside it, by one with
write access. `/status` counts sign ins since the server started: those that went through,
were refused by the allowlist, and failed at GitHub. A thin line shows at the top of the
page while anything is asked of the site, and rows made above the screen do not move what
is being read.

### DWEB-57
`/commit/OWNER/NAME/SHA` shows a commit's changes and `/compare/OWNER/NAME/A...B` those from
one ref to another, without a pull request: files as a range's are, read only, with the
commit's message or the comparison's commits (the last 250). An end of a comparison may be a
fork's, as `OWNER:REF`. As at GitHub, a branch or a tag in place of a commit is its last one, two dots are a
comparison too, and one ref alone is compared with the default branch. GitHub's own paths for both lead there. A
commit links to its parents and to
the repository's pull requests it is of, with the state of its checks (`/commit/SHA`), and its SHA can be
copied, all in the line of facts under its title.

### DWEB-58
`/code/OWNER/NAME?ref=REF&path=PATH` is a repository's files, at the default branch without a
ref. What it shows changes in place, without another page: the address follows, and going back
shows what was there, as far down as it was left.

- A tree of all files, listed in one request (`/api/repo/OWNER/NAME/files`). A directory opens
  and closes in it without a request; one with nothing but another in it is one with it. The
  arrow keys, Home, and End go through it. Where GitHub cuts the list short, each directory is
  read when it is opened, and those down to a file all at once. A file does not wait for the list: it
  shows as soon as it is read, and the tree says "Loading..." or what went wrong until it is there.
- "Go to file" (or `t`) finds files by the words in their paths, and offers to find the text in the
  code (DWEB-85).
- The branch or tag is chosen from a list; any other, or a commit, by its name. GitHub gives branches
  by name, 100 at once: the first and the last 100 are listed, with the default one.
- A directory shows its entries and its README, a file its text with highlighting. A line's
  number names it in the address (`#L12`), and with shift, or by touch with "To line", a range
  (`#L3-L12`). "Share" gives the link to those lines at the commit that last changed the file, so
  that they stay the same ones, "Copy" their text, and "Edit" changes the file from there (DWEB-92): a bar
  at the bottom of the screen has these. Markdown and other
  markup is shown as GitHub renders it, with links and images of the repository leading here, or
  as its text. Images are shown. A file can be copied, and opened as it is ("Raw").
- In a window narrower than 600px, one row over a file has Preview and Code, or whether its lines wrap, "Edit", the
  search in it, "Blame", and a button that shows the rest under it: "Copy", "Raw", "Rename", and "Delete", and for a file
  shown in two ways also the wrapping and "Blame". Its history is beside the last commit that changed it, up to 480px as an icon.
- Under the name of the repository its description, language, and stars, and whether it is private, a fork (and of what),
  or archived, as in a list of repositories (DWEB-96).
- The last commit that changed what is shown, linked.
- Files over 512 KB or not text, and submodules, get a link to GitHub. A path that is not there, or could not be read,
  is said under the heading, over the tree.
- From 800px wide the tree is beside what it shows, and can be put away. Narrower, a file takes
  its place, and a button shows it again.

GitHub's paths lead here: `/OWNER/NAME`, and `/OWNER/NAME/tree|blob/REF/PATH`. The ref is taken as
one without a slash; where there is none, a branch or tag that the ref and the path begin with is gone to,
as for a history. A pull request's head branch and every page of a repository link here.

### DWEB-59
The lists of the first page are tabs, one shown at a time: the one last chosen (kept for
each login), or else the first with anything in it. A single list has no tabs. The arrow keys go from
tab to tab.

### DWEB-60
From 1000px wide, a pull request's files are listed in a column beside the code that stays
while scrolling. Folded, it is a strip as wide as its button, and the code has the rest. Descriptions,
comments, and threads are 1000px wide at most, as a readme is. "Side by side" (kept in the browser) shows the old and new code next to
each other. Nothing is read again for it, and the place, the lines shown around the changes, and what is
being written stay. A line removed is level with the one in its place, also where one of
them wraps, and a file added or deleted is one column, as wide as there is room. Narrower, there is one
column whatever was chosen.

### DWEB-61
A pull request is read in two parts at once: its header, checks, and reviewers, which show as
soon as they are here, and what was said on it (`/api/pull/.../said`: comments, reviews,
events, and threads). The files are shown once the threads on them are read. When the second part can
not be read the first stays, with a way to try again. The threads are asked for beside the rest of it,
100 at a time and 1000 at most; of others it says how many are on GitHub.

### DWEB-62
The browser keeps, for each login, the last 30 pull requests and issues opened, with when each
was last updated then. The first page lists them under "Recently viewed", and a dot marks the
rows of every list updated since they were opened. What the reader does on a page counts as
seen, so their own comment leaves no dot.

### DWEB-63
`DETENTE_GITHUB_URL` and `DETENTE_GITHUB_API` say where GitHub's pages and API are, the real
ones when unset. `bin/detente-e2e.sh` sets them to a fake (`crates/detente/web/e2e`) to sign in,
comment, approve, and mark files viewed in a browser through the server.

### DWEB-64
`/run/OWNER/NAME/ID` shows a GitHub Actions run: how it stands, its jobs (those that failed first, then those
still to finish) with their steps and the end of each log (DWEB-120), and what it waits for. One who may approves or rejects each environment it waits
to deploy to, with a comment, once they said they are sure; for others it says who may. With write
access it can be cancelled (asked about first, which stays as the run goes from waiting to running), started again whole, by its failed jobs, or by one
job, and approved to start when it waits for that. While it goes on it is read again every 10
seconds, and a few times after something was done to it: only the jobs that changed are shown anew, and a
log being read stays where it was. What it says of that ("Cancelling.") is gone once the run stands otherwise. It says what started it and how long it, its
jobs, and their steps took, and once it ended lists its artifacts, which GitHub's page of each
downloads. `/runs/OWNER/NAME` lists a repository's runs, 50 at a time: all, those waiting for
approval, running (or yet to start), or failed (or timed out, or not started for an error), of any workflow and branch or of one chosen (`workflow`, an id or its file, and
`branch` in the address). GitHub's own paths for both lead there. An open pull request says which runs of its head wait for a person.

Approving a deployment needs the GitHub App's Deployments permission (read and write), accepted
where it is installed; the refusal without it says so, and leads to where it is given (DWEB-66).

### DWEB-65
What GitHub's own pages of a pull request and an issue offer besides, by what the user may do
there. The details (DWEB-105) put it in one of the open milestones or take it out, subscribe to it or
not, and lock the conversation (asked about first) or unlock it. They list the issues a pull
request closes; cards list for an issue its pull requests, the issue it is part of, its sub-issues, and the
issues it is blocked by. The description takes reactions as a comment does. A
comment can be hidden for everyone, with one of GitHub's reasons, and unhidden; a hidden one is the
line of who wrote it and why it is hidden, until it is asked for. A merged pull request can be reverted, which opens a pull
request and links to it, and a branch that was deleted is restored at the last commit, which the site
asks GitHub for: the page may have been read before it was pushed. Subscribing takes the OAuth sign in with the `notifications`
scope: where the one held may not, the page says to sign in so again. Where the base branch has a merge queue, a pull request is added to it or taken out, in place of merging.
`/issue/OWNER/NAME/new`, linked from the repository's page and where GitHub's own path leads, opens
an issue; what is written is kept until then.

### DWEB-66
A permission added to the GitHub App works only where someone accepted it since. `/api/me` lists the
installations the user can use that were not given every permission the site uses (`missing`, from
`github::PERMISSIONS`, which `bin/detente-setup.sh` lists too). While there are any the first page,
and any page of a repository of that account, start with a box naming them and what each is for,
with a button to the installation's page on GitHub, where they are accepted. Not now puts it off in
this browser until other ones are missing. An action GitHub refuses for want of one shows it again.
Once none are missing it is not asked about again during the visit.

### DWEB-67
The pages fit a phone. None is wider than the screen from 320px up, nothing goes past its edge, also not the
long name of a branch, the buttons of a question are not under the bar, what is
tapped is at least 40px high (but for links in what people wrote and line numbers) and not over the button
beside it, fields are of 16px so iOS does not zoom to them, and text has a contrast of 4.5 or more in both themes. Zoomed to 200%
the tools of a comment box take a second row, and the bar has its buttons without the arrows.
`web/shots/layout.cjs` measures it on each page drawn from the fixture, and `bin/detente-e2e.sh`, which CI
runs, fails on two phone sizes when one does not hold. A file's path breaks after a separator, and the
menu over the bar closes when something else is touched, or with Escape.

### DWEB-68
Every page has the same top (`masthead` in `app.js`): the icon, which leads to the first page, the
repository the page is of, and searching, reading the page again, and the same page on GitHub. Under
it are the repository's code, issues, pull requests, and Actions, with the one the page is under
marked. A search naming one repository (`repo:`) has them too. It is made of the address alone, so it
shows before anything is read, and stays when reading fails. Signed out it is hidden.

### DWEB-69
A pull request in one of GitHub's stacks shows the whole stack under its header: every layer from the
top down with the branch it is merged into last, each with its number, title, state, checks, and
review, this one marked, and each leading to its page. The ones below and above it are linked after
the files too. A row of the lists shows the position in the stack (`2/3`), and the conversation says
when it was added to one or removed. Pull requests that are not linked, but each into the branch of
another open one of the repository, show the same way, up to 10 below and 10 above; where several are
on the top one they are listed apart, when they are no more than 5. A merged or closed one whose branch is
still there shows with those opened into that. The stack is read by itself
(`/api/pull/.../stack`), and the page shows without it. Stacks are in preview at GitHub: what asks for
them in the other queries is marked `# preview`, and left out when GitHub no longer knows it.

### DWEB-70
One with write access can link chained pull requests as a stack, add those chained on the top of a
stack to it, and take a stack apart (asked about first).

### DWEB-71
A pull request in a stack is merged with the open ones below it, by GitHub in the background
(`merge-async`), and the page follows that to its end and says how it went. Read again meanwhile in the same
tab, it follows it on, and deletes the branch after if that was ticked. The button says how many
("Merge 3 pull requests"), which are said before, and the question of how many commits. What holds one below up is named: its review or
checks, which an admin may merge past, or being a draft or having conflicts, which no one may. When a
layer lacks commits of the one below, the stack must be rebased first: that is said, and leads to
GitHub, which has no API for it. The commits the base branch has gained are only mentioned. Several
have GitHub's own commit messages. A branch another open one is on is not offered to be deleted. Where
the base branch has a merge queue they are added to it.

### DWEB-72
Under the title an open pull request says how it stands: its checks (how many failed, or were cancelled when none failed), review, open
threads, and whether it can be merged or what is in the way (of a draft only conflicts or a
stack to rebase, as GitHub says of a draft what would hold were it none). Where no rule asks for a review, changes
that one who can push asked for are said all the same, there and in the merge box. Each is a button to where that is shown:
the card opened, the next open thread, or the merge box. They follow what changes on the page. To one who
reviewed it before its last commits the first says how many are new, and shows their changes (DWEB-24).

### DWEB-73
A file has a circle at its head, which stays in reach while the file is scrolled, to mark it viewed and
fold it, or take the mark back and open it again. What can be done to a comment opens from beside its author. In the
merge box a pull request with conflicts leads to where GitHub resolves them, and one who may assign
users can assign themself with one button.

### DWEB-74
A link to GitHub in what people wrote leads to its page here, where there is one: a pull request, an
issue, a commit, a comparison, a file or directory, a run, or a list of them. Any other link opens in a
new tab. An address ending in a comment's name as on GitHub (`#issuecomment-1`, `#discussion_r1`,
`#pullrequestreview-1`) goes to that comment and marks it, opening what it is in, and shows all of a long
one; one that is not on the page is linked to on GitHub. Beside its author a comment has that link to share, and Quote reply, which
puts it quoted in the box it is answered in. A reply being written to a thread is kept as other text is.

### DWEB-75
A repository's list of pull requests or issues is cut down with a tap to those waiting for the reader's
review, theirs, assigned to them, or with a label. Each adds its qualifier to the filter or takes it
out, so they go together and with what is typed. They can be sorted by when they were updated or opened,
or by their comments, which adds a `sort:` qualifier; one typed holds too. The rows of every list show the first 5 labels.
GitHub's search finds nothing in a repository that is not there, or that the sign in does not reach: the list says
that it is not found, not that it is empty.

### DWEB-76
Tapping the search box of the first page offers the repositories opened lately, then the others the
sign in reaches; typing leaves those it is part of. The search page has them before anything is
searched for. They are asked for once a visit (`/api/repos`). The first page's lists have one of the
open issues the reader is part of (`involves:`).

### DWEB-77
`/commits/OWNER/NAME?ref=&path=` lists the commits of a ref, the default branch without one, or those
of it that changed a path, 30 at a time, each leading to its page, and those of a path also to the file
or directory as it was then. The branch or tag is chosen as for the code. Code pages lead to theirs with
"History". As at GitHub, a file is not followed to the names it had before.

### DWEB-78
A file's "Blame" puts over each run of its lines the commit that last changed it: who, when, and its
title, leading to it, and beside that the blame of the file before that commit. It is asked for then
(`/blame`), or at once where the address has `blame=1`.

### DWEB-79
`/releases/OWNER/NAME` lists a repository's releases, 10 at a time, the latest open: what is new in it,
its files, its code, and the changes since the one before and not released yet. `?tag=` shows one, and so
does `?id=`, as a notification names it, which becomes the address of its tag; when that one can not be read
all are listed. A
repository without releases has its tags there. The top of a repository's code leads to them. GitHub's
paths of all these lead to the pages.

### DWEB-80
"New" over a repository's pull requests (`/pr/OWNER/NAME/new`) asks from which branch, the ten
committed to last first; the older ones, those with an open pull request, and those merged already (DWEB-122) are
closed cards; one not listed, or a fork's as
`OWNER:BRANCH`, is typed. With `?head=&base=` it is written: into the default branch unless another
is chosen, its title the first commit's, its description a lone commit's message and the
repository's template. Where there are other templates (a folder of them), it can start from any of them
or from none (`/branches` gives them, named by their files), or from the one the address names
(`template`, a file's name), under what was written already. It is kept in the browser until it is
opened, as a draft or not, into the branch that shows as chosen: gone back to from the page of another
one, that is the one its changes are of again. It says when the branch has one open already, or was merged, when it goes
on top of another's, and when there is nothing to merge. Comparing two branches has "Open a pull request", and
the path git prints for a pushed branch (`/OWNER/NAME/pull/new/BRANCH`) leads here. GitHub's refusal is
shown as it says it.

### DWEB-81
A task (`- [ ]`) in the description of a pull request or an issue is ticked, or not, with a tap by one
who may edit it. Only the description is sent, and it is refused when it was edited since the page read it.
Editing an open pull request can put it into another branch, which reads its changes again. A new
issue starts from one of the repository's templates (`/templates`), with its title, text, and labels; what
was written already stays above it, a title already written stays, and its labels go with those already
chosen. The address can say how it starts, as GitHub's does (`title`, `body`, `labels`, `template`). One with triage access chooses labels and can take it on. For the others GitHub drops
the labels they send, so the template's name is sent instead (`createIssue`'s `issueTemplate`), GitHub adds
its labels, and the page says which. The repository's other places to ask are linked, and GitHub where it
takes only its forms, which are not shown here. With something in an issue's comment box, closing or
reopening it sends that first ("Comment and close").

### DWEB-82
People have their picture beside their name wherever GitHub gives one: in lists, comments, reviewers,
assignees, commits, blame, branches, and releases. An `@` in a box to write in offers those whose names
go on from it, the ones on the page first, then who can be assigned in the repository; tapping one
finishes it. An issue has a bar at the bottom, as a pull request does: its top, its latest comment, the
box to comment in, and sharing it.

### DWEB-83
`/notifications` lists the user's notifications on GitHub: those not read, those of them they take part
in, or all but those done with, 50 at a time. Each says why GitHub sent it, what asks something of the reader standing out,
how its pull request or issue stands, and what it is of when that is something else than a pull request. A tap opens it, at the comment it is for, and marks it read;
the circle beside it marks it done, which takes it off the list. "Clean up" at the top marks all read (asked first), but
for those that came since the list was read; of those they take part in, the ones listed are, and the
question says how many. It is also done with all that are read, all of what is merged or closed, or all releases,
of the ones listed: the question says how many, and how many of them are unread, and when none is left the next come. The list is then read again in place. One of a release or a run leads to
that one when GitHub names it. What has no page here leads to GitHub. The first page has a
bell with how many are not read. When there are more repositories than one, those of one can be chosen
(`repo=OWNER/NAME`), and marked read. GitHub gives them to an OAuth app's token only (DWEB-48): signed in with
the GitHub App there is no bell, and the page says so and offers the other sign in.

### DWEB-84
A failed check says what it noted (its annotations, the failures first, 50 at most) above its log, in a pull
request and on the page of its run; another app's check, which has no log here, says that and its title
and summary. One noted on a line leads to the line among the changes, or to the file at that commit when
they do not show it. What Actions notes on every failed job ("Process completed with exit code 1.") is left out.
What it noted shows also when there is no log, as of a job that was cancelled as no machine took it, which on the
page of its run says "It did not start." and is opened as one that failed is.

### DWEB-85
`/code/OWNER/NAME?find=WORDS` lists the files of the default branch that hold the words, 30 at a time, each
with the pieces they are in, the words marked. A piece leads to its line in the file. It is GitHub's code search,
which takes 10 of these a minute from an account; its qualifiers (`path:`, `language:`) can be used.

### DWEB-86
In the changes since the reader's last review, and in the newest commit's, a line takes a comment, as in
all changes, when it is a line of the head that all changes show too, with the same text: both end at the
head, so its number is the same in both, and it is one GitHub takes. The lines of one comment are in one hunk of each. Threads, pending
comments, and what is being written on those lines are shown, and suggestions offered; a file of the pull
request has "Comment on file". The rest is under all changes. A removed line takes none, as its number is of
the commit reviewed and not of the base, nor does a line all changes do not show (the base's, after a merge
or a rebase, or one put back as it was away from any change); tapping it says so. When the pull request's
files could not be read the page says that, and these changes are only read. The newest commit's stop
taking comments once a newer one is pushed: the head is asked for as a comment is sent, which then stays
in its box, and a line tapped says to reload.

### DWEB-87
Above the files of the changes since the reader's last review are their outdated threads: those they
started or commented in, the open ones first, resolved ones left out with "Hide resolved threads". Closed,
each says its file, how it stands, and how it starts; opened, it shows the last lines of the code it was
on, and is replied to and resolved as elsewhere. Without any there is no such card. The "Threads" button
at the bottom goes through the open ones first, then those on the lines shown, and the button for open
threads under the title counts and goes to the same ones; when those shown have none it says how many are
in all changes, and shows those.

### DWEB-88
An address that names a changed file as GitHub does (`#diff-` and the SHA-256 of its path, with `R5` or
`R5-R8` for lines of the new file and `L` for those of the old one) opens the file and goes to it, the
lines marked where the changes show them. Lines that "Hide whitespace" leaves out (DWEB-129) are shown as they
changed. A file that is not on the page is linked to on GitHub.

### DWEB-89
`/branches/OWNER/NAME` lists a repository's branches (those of DWEB-58), the default one first and then the
one committed to last, found by a part of the name. Each leads to its code, and to its open pull request, the one it was merged in (DWEB-122), or else its
comparison with the default branch, from which one is opened. The top of a repository's code leads there.

### DWEB-90
A conversation is read from its last comments. Those before are read when asked for, 50 at a time
(`/older?before=`), and put above the others, which stay where they are on the screen. What happened
among them (labels, mentions) is left out until then.

### DWEB-91
A link at GitHub shared from another app (Android, with the site on the home screen) opens what it is
of, and other text is searched for. So does a link that is all of what is searched for (`/search?q=LINK`).

### DWEB-92
"Edit" over a file of a branch, for one who may write to the repository, puts its text in a box in place
of it, at the line chosen. "Review" shows what that changes, as a diff, with the commit's message
("Update FILE" at first) and where it goes: to the branch, or to a new one made from it, which leads to
opening a pull request (DWEB-80). The commit is GitHub's (`createCommitOnBranch`), so it is signed, keeps
the file's mode, and the branch's rules hold for it. It is refused (409) when the file is no longer what
was read (`was`, its blob); commits to other files do not matter. A branch made for a commit that is then
refused is deleted.

A line break keeps the line's indent, Tab indents as the file does (all lines chosen, when there are more), and
Shift with Tab takes that back. After Escape, Tab leaves the box, which a screen reader says.

What is written, also when that is nothing any more, is kept in the browser until it is committed or discarded,
with the commit's message and the new branch it is to go to. The file opened again shows as it
is, with a line over it that says so, to go on with it or discard it. When the file is another by then, that
line leads to what the edit would change of it now, to be copied, not committed; when the edit is what the
file says by then it is dropped. The file's
line endings are kept, and one with more than one kind of them is left to GitHub, as is one over 512 KB
or not text. An open pull request whose files the reader may change leads there from each file, on the
branch it is from, at the first line changed, and from the lines picked in it, at the first of them. So does GitHub's own path (`/OWNER/NAME/edit/REF/PATH`).

### DWEB-93
A pull request says under its title how many commits it has, which opens the list of them above the
files (as "Commits" under "More" at the bottom does), and how many files, which opens theirs. Newest
first, each commit has its title, author, age,
short SHA, and how its checks went (`/commits/checks`, for the last 100, asked for once the list is
opened), and says when it came since the user's review. A tap shows that commit alone: its whole
message as it was written, author, age, SHA with a link to it on GitHub, its place among them
("2 of 5"), checks, and the changes of its files. "Previous", "Next", and "All changes" are over it, and
the commits beside it by name after its files. Going back returns to where the list was left.

GitHub lists 250 commits at most. With more the list says how many it has of them all and links to
GitHub, and the number is that of all. A commit that is no longer one of the pull request's is still
shown by its address, which says so. The commits in the conversation lead to the same view.

### DWEB-94
A block of code in anything GitHub renders (descriptions, comments, READMEs, releases, previews) has a
button in its corner that copies it, and says so for two seconds. Where the browser does not allow it,
the block is selected to be copied by hand. Code of under 24 characters within a line stays on one, so
a flag is not cut at its dashes, and the line that folds a `<details>` is as tall as a finger needs.

### DWEB-95
A commit's message, and the title of the page of a commit, pull request, issue, or run, link what they
name, as GitHub does: addresses, `#12` and `owner/name#12`, and other commits by their whole SHA. Those
with a page here open it. Addresses are links in a job's log and in what a check notes, too. One of more than
2,000 characters stays text.

### DWEB-96
`/user/LOGIN` is the page of a person or an organization: their name, picture, and what they say of
themselves, their repositories (the one pushed to last first, 50 at a time), and buttons for the pull
requests and issues they have open, or that are open in the organization's repositories. With more than 10
repositories a box finds one by name. GitHub's own address of it (`/LOGIN`) leads there.

The owner in the header of a repository's pages leads to it, and so do the names over a pull request, an
issue, a comment, a commit, and a run, and mentions in what is written. An app's name leads nowhere. `@LOGIN`
or the address of an account, in the box of the first page or of the search, opens it.

The search finds repositories too, sorted by the best match, stars, what was updated last, or forks. Within
one account (`user:`, `org:`) it finds forks as well, which GitHub's leaves out.

### DWEB-97
In the lists sorted by what was updated last, pull requests each into the branch of another open one
listed, of the same repository, are together where the first of them was, the top first. A line at the
edge joins each to the one it is into when that is the next row; else the row says `on #N`. A fork's
branch and the default one are not what others are stacked on. In an order the reader chose they stay in
it.

### DWEB-98
An address there is no page for says so, with a button to the same path on GitHub, or to the first page
when it is one of the site's own paths; the page says it where the worker has it. A run's, an issue's, or a commit's address without its last part
leads to the list of them, from the page too, as the site is not asked when the worker has the page.

### DWEB-99
The end of a pull request, where it is reviewed and merged, has little to press. The review's box is one
line until it is written in, with Comment, Approve, and Request changes in one row under it; on one's own
pull request, or a merged one, which are only commented on, "Comment" shows once the box is used. The
merge box says how the pull request stands and shows at most two things to do, what can be done now
first, each as wide as the screen; the way to merge is picked at the side of the button that takes one.
The rest (updating or rebasing the branch, a draft, closing) is under "Other actions", which comes into sight
over the bar when it is opened. "Preview" shows once there is something to preview.

Once a merge is confirmed, only that it is being merged shows in the box, with what of and into where,
and the review can not be pressed, until it has ended: then where it was merged into, or why it was not,
with the buttons back and the title and message as written. Everywhere, the button that was pressed turns
until what it does is done, and the others it goes with wait.

### DWEB-100
GitHub takes no second review, and no comment on a line or a file, beside one that was begun there and not
submitted. The review's box says when there is one, and what is sent from it submits that one: its verdict
and text, with the comments pending here added. With nothing written, Comment sends it as it is. When
something in it is refused, the comments that were added are taken back, and stay pending here, also one whose adding
got no answer: it is looked for in the review. When that can not be read, or one can not be taken back, the error
says that some may be there. When GitHub
gives no answer to the submit it is asked whether it took the review, which then counts as sent. When it
does not say that either, nothing is taken back, and the error says to look there first. It is not
submitted when the branch has commits the page did not read. A comment sent by itself is refused with
what to do instead, "Add to review", which then is the first button of a line's box. "Discard it" in the
review's box drops the one begun and its comments, asked about first, with how many of them the page shows.

### DWEB-101
Requests to GitHub for one answer are made at once where none needs what another says: the lists of the first page,
the pages of a list after its first, the runs in each state, a run with its jobs, what is below a pull request and
on top of it, and the files that suggestions change, four at a time.

### DWEB-102
A list read again, as it is when it is gone back to, stays as it is on the screen until the new one is
there, and is then as it was left: as many pages of it are read as were shown ("Load more"), the cards
that were open and the tab of the first page are, what was typed in a box is in it, and the focus is
where it was. When it can not be read what is shown stays.

So does any page when Refresh can not read it: a line over it says why, with "Try again" and "Later", and
the page goes on as before. Refresh leaves what is shown until the new one is there; an error page has
nothing to keep. One that says that the site could not be reached is read again once the browser has a network.

### DWEB-103
A question asked in place of buttons has the focus, so that a screen reader says it, and the button
pressed has it again after Cancel. In a repository's files, the heading of what is opened has it when what
was pressed is gone, or hidden with the tree.

### DWEB-104
A pull request read again on the page, by the banner, Refresh, "Resolve all", or a review sent with line
comments, shows the same line of the same file as before at the same height, or the review when that was in
sight. Where the line is gone it is the file, and where the file is, the start of the files. A reader who
moves on while it is read stays there. While something is being sent, reading the page again or choosing
other changes waits for the answer, and says so after a second, so that what was sent is not in a box again.
A box emptied as its text was sent leaves what another tab wrote in its place since.

### DWEB-105
What is set on a pull request or an issue is in one fold, "Details", whose line says only what is set: the
review's state (else how many reviewers), who is assigned, labels, milestone, the issues it closes, and that
it is locked, by name when there is one and counted when there are more. In it each has a row, with what sets it
at the end of the row for who may, and what is set under it; what is neither set nor the reader's to set has
none. What can be picked is read when the fold first opens. The conversation comes right after the description;
where nobody said anything it is "Activity", and where nothing happened either it is not there. "Hide resolved
threads" is there once a thread is resolved.

### DWEB-106
What can not be used in a pull request's bar gives its place to what can. Without open threads to go to,
"Viewed" is there while a file is left to view: it marks the one being read (the first not viewed from the top
of the screen on), which brings the next one up, and above the files it goes to the first. On one's own open
pull request the button to the review is "Merge" and leads to the merge box, for who may merge it, until
comments wait to be sent; there, and once a pull request is merged, the review is only a comment and called so.

### DWEB-107
A file ends in one button as wide as the screen, "Mark viewed". What else can be done to it is in a menu at its
head, in reach wherever in it one reads: a comment on the file, the whole file or back to its changes, editing
it, and resolving its open threads when there are several, which says how many of them are outdated. The menu
goes when something else is touched, or with Escape.

### DWEB-108
Over each box a comment or a description is written in is a row of what marks up the text: code, a
quote, a list, and a link, each around what is chosen or at the place written at, then "Suggest a
change" where one can be made (DWEB-25), Preview (DWEB-54), and Cancel, which asks first when something was
written or changed. It is one row at 360px, and
only shows once a box that waits for an answer is written in. What sends the text is under the box, and
Ctrl or Cmd with Enter presses the button that leads there, but for Approve: in the review box it comments.
The box is as high as its text, up to a little less than half the screen.

### DWEB-109
Code set in by 4 spaces a level is drawn on a phone as if by 2, as a tab is, or by the chosen tab width
when that is less than 4. What is copied, and code set in by 2, stays as it is.

### DWEB-110
"Find in the changes", in a pull request's More, puts a box in the bar's place that says how many lines of the
changes shown have what is written, in whatever case. The arrows beside it, or Enter, go through those lines, from
the top of the screen on, with "3 of 12", and open a file that is closed or was not drawn yet. The line gone to is
marked, and what was found in it. The files are found by their names in the Files card (DWEB-14).

### DWEB-120
A run says beside how it stands how many of its jobs failed, or are done while it goes on ("failed: 2 of 14
jobs"). The first job that failed is open, on the step that failed, what was noted, and its log, which is read
without being asked for; the other jobs are a line each, and one that failed shows its log once it is opened.
The steps that passed, were skipped, or are still to come are one closed line that counts them ("12 steps
passed, 3 skipped"), unless they are all there is. A run without jobs says that none ran, not how long
it took, and when it failed that the workflow file may have a mistake, or, when that was not at once, that it may
have waited for an approval that did not come, with a link to GitHub, which says what it is.

### DWEB-121
The workflows of an open pull request's head that wait for approval to run, as GitHub asks for a new
contributor's, are one box that says how many, their names folded, with one button that approves them all.
When GitHub refuses one, the next press goes on from it. One without write access is told in a line that they
wait for a maintainer's approval.

### DWEB-122
A branch is one merged already when one of the repository's last 100 merged pull requests is from it and its
last commit is still the one merged: with a commit since, it is as any other. They are told by the pull
request's head, as a squash or a rebase leaves none of the branch's commits in its base.

### DWEB-123
In a conversation, the labels, assignees, and review requests one person changed at once, and their pushes, are
one line ("added the labels a, b and removed c"). Where nothing was said for more than three lines, or several
comments in a row are hidden, all of that is one closed line that counts it ("2 hidden comments, 3 commits,
12 events"). It stays as the reader left it while the page is shown, and opens for a link to a comment in it.
That it was merged, closed, or opened again is never folded.

### DWEB-124
Over a repository's open pull requests, when they are not cut down, is the branch the reader pushed to last,
with a button to open a pull request from it: one pushed to in the last day, with commits that the default
branch has not, and no pull request open from it or at its last commit. Of the branches pushed to the last
five are looked at. The list does not wait for it, and there is no word of it when there is none or GitHub
does not say.

### DWEB-125
Come back to in the same tab, the notifications (DWEB-83) read since are still where they were, drawn as read,
though GitHub lists them no more, so that no row moves under a finger. Those done with stay gone when an
answer from before comes later, until something new is on them. Refreshed or opened anew, the list is GitHub's.

### DWEB-126
A page here that a notification led to has a line under the repository's tabs: to be done with that
notification, and to go on to the next unread one that was listed after it and has a page here, with how many
there are. The next one is marked read as when it is opened from the list.

### DWEB-127
Once a review is sent or a pull request merged, its page leads to the next pull request that waits for the
reader's review, as the first page lists them, with how many are left. A draft comes after the others. Those
reviewed or merged in the tab within the last 10 minutes are left out, as GitHub's search still lists them. The
page does not wait for it, and says nothing when there is none.

### DWEB-128
Changed files that a tool wrote start closed, say so, and are skipped by the steps through the files, unless
nothing else changed: one tap opens them, and they are in the list of the files. The bar's "Viewed" marks one
only when it is open or was gone to. They are those GitHub takes for
generated at the head (its own rules and the repository's `.gitattributes`), and lock files, minified ones, and
what is under `vendor`, `node_modules`, `third_party`, or `dist`. What GitHub does not say within a second is
not waited for.

### DWEB-129
"Hide whitespace", offered over the files where a line changed only in whitespace and kept for the next visit,
shows such lines as unchanged ones and leaves out the parts of a file in which nothing else changed. A file with
nothing else says so. The lines keep their numbers, so comments go where they do otherwise, and one that was
commented on, or is being, is shown as it changed.

### DWEB-130
An open thread waits for the reader when they took part in it, or the pull request is theirs, and what was said
last in it is another's. The count of the open threads under the title says how many do. The bar's button goes
to those first, each once, and says how many are left ("For you 2"); then it goes through all. One gone to
counts again once another comment is in it, and not because the pull request was read again. Back goes through
all.

### DWEB-131
An open pull request in a list says "pushed since your review" when its head is not the commit that the reader's
last review was of. It does not on the reader's own.

### DWEB-132
The changes since a review leave out the files that only the base branch changed, and say how many: those whose
changes by the pull request are the same as they were at the commit reviewed, and at the same lines or where the base's
own changes moved them. A change that was moved to another place is shown, as is one of which that is not known, and
where the base did not come in since the review nothing is left out. When the branch was rebased
since (the two commits diverged) the page says so, and that each file shows all of its changes; those left out are
then told apart, the ones as they were reviewed and the ones that only the base changed. Where the changes
at the commit reviewed can not be read, all is shown, and the page says that the base's changes are among it.

### DWEB-133
"New issue" in a comment's menu begins one in its repository: the title is the comment's first line, and the
description quotes it, cut when it is very long, and links to it. What was being written of a new issue there
stays, over the quote.

### DWEB-134
"Preview" in the menu of a changed file of markup (Markdown and what else GitHub draws) shows it as it reads at
the head, in place of its diff as "View file" does (DWEB-39), with "View changes" over and under it. Its links and images to the repository's
own files are those of the head.

### DWEB-135
While one word is selected in a line of code, the bar's place says "Find" with that word, and offers to look for it
"In the changes" of a pull request (DWEB-110), or "In the file" that is shown (DWEB-148), from that line on to the next
that has it, and "In the code" of the repository (DWEB-85).

### DWEB-136
One who may write to the repository has "Rename" and "Delete" beside a file's history (in a narrow window with what else
is seldom done with it, DWEB-58, and beside the history while it is edited), and "New file" beside a
directory's (an icon alone at the top of the repository on a phone). They commit as a changed file does
(DWEB-92): with a message, "Rename a.rs to b.rs" at first, to the branch or to a new one. A new file is named
over its text, by its whole path, and is kept in the browser until it is committed or discarded: until then its
directory says so, to go on with it or discard it. A name can have
directories that are not there yet, and what was being changed of a file goes with its new name. "Back to the text"
ends the renaming. An edit of an older text can not go along: it is asked whether to discard it first. The edit
kept of a file that is deleted goes with it, which the page says before. After it the file
shows where it now is, or the directory it was deleted from, or the first above that is still there.

A name that is taken is refused (409), and a file that is another by now stays as it is. A program (mode 755) or a
link is renamed on GitHub only, as it would come out a plain file here; so is a file that is not text or over
512 KB, which can be deleted here.

### DWEB-137
Where the reader was on the last 20 pages is kept for the tab, by address, as the page is left or hidden: a phone
drops a hidden tab, and going back can read the page anew. A pull request opened again without a comment or a
line in its address shows the same line of the same file at the same height (as DWEB-104 does), also when it was
left before its files were there. A list that is reloaded or gone back to has as many pages as were shown, with
the first row that was on the screen, or the next one still in it, where it was. Any other page (an issue, a file, a
commit, a run) is then as far down as it was, by the comment, the line, or the file that was on the screen. Opened by
a link they start at their top.

What was being written on a pull request or an issue when it was opened is named under its title ("You were writing on
a.go, line 270"), each a tap that goes to its box, until it is sent or removed.

### DWEB-138
Under "Reviewers", how a review stands leads to what its author wrote with it in the conversation, or else to what
they wrote last. Beside it, and at the end of each review with a text, are the comments its author began on the lines
("5 comments, 2 open"), which lead to the first open one. A comment on a file that is no longer changed is on GitHub,
which the page then says.

### DWEB-139
GitHub lists a file with more than about 3000 changed lines without its patch. The page says so, with its threads in
the order of their lines, and "Load the diff" reads it: the server takes the patch of that one file from the diff of the
whole pull request (`/patch?path=`), which is one of the larger reads and 10 MiB at most (DWEB-38). GitHub gives that of
the last commit alone, so it comes with that commit: when it is not the page's, the page says so in place of the diff
and offers to reload. Where GitHub does
not write that diff out the page says that it is too large, beside the link to GitHub. The rows of a file opened by a
tap are made a few hundred at a time, so that the page can be used while those of a long one are made.

### DWEB-140
A tap that leads more than a screen away within a pull request (the bar, its menu, the list of files, the chips, a
line named in a comment, finding text) offers "Back to ci.go:14" above the bar: the line, the file, or the review that
was being read, at the same height. Led on from there without reading, it stays the place one came from first. It goes
once it is used, one is back there, or one has read on by two screens. The browser's history has nothing of it.

### DWEB-141
The review's box says how many comments go with it, and how many do not: those written on an older commit (DWEB-26),
and those not finished, replies included. Under that is a row for each, with its file, its lines, and how it starts or
why it stays, which leads to it. From the sixth on they are folded.

### DWEB-142
A changed file says beside its counts, in its head and in the list of the files, that it is new, deleted, or renamed.
One of which no lines changed has no counts, and says where its diff would be that it is empty or binary.

### DWEB-143
An address at GitHub that is typed, pasted, or shared (DWEB-91) opens its page here. A list with a filter (`?q=`), also
where only the host of its address was changed, or a search leads to the same search here, `/releases/latest` to the releases, and a workflow's runs to those of it. One
that has no page here (a wiki, discussions, milestones, a gist) is said to have none, with the link to it: it is not
searched for.

### DWEB-144
"Since" beside a commit in a pull request's list of them shows what came after it, up to the head, as the changes since
a review are shown (DWEB-24, DWEB-86, DWEB-132). "Compare" on a force push in the conversation shows the same from the
commit it replaced; one that is not the last push leads to the comparison of its two commits (DWEB-57).

### DWEB-145
A pull request shows without the marks of the files viewed, and without the runs that wait for a person, when those
could not be read, and says which of them could not, with "Try again". Files marked in the meantime stay marked.

### DWEB-146
To a screen reader each file is a heading, and a line's number says what was done to it ("Comment on removed line 9");
where a line takes no comment, its sign is read.

### DWEB-147
A check that failed because others did is listed after them, though the base branch asks for it, and so is a job in its
run: one that began when another of the same run had failed, as a job that waits for all the others does.

### DWEB-148
The magnifying glass over a file's lines, and over a log, finds text in it as in the changes (DWEB-110), also in the
earlier lines of a log that are not shown yet: an app on the home screen has no other way to.

### DWEB-149
A character of code, or of the name of a file or a branch, that does not show or that turns the text around it (U+061C,
U+200B to U+200F, U+202A to U+202E, U+2060 to U+2069, U+FEFF) is marked by its number and turns nothing, but for the
one that joins two emoji. It is copied with the code. A file that has any, other than a mark of its encoding, says
"hidden characters" in its head: a changed one when they are in the lines it has now. So does a suggestion where
committing it is asked about.

### DWEB-150
The files of a pull request are of the commit the page has (`at`, from `/files`). GitHub lists those of the newest:
when that is another, they are not shown, and the page says that the branch changed, with "Try again".

### DWEB-151
The hosts in `DETENTE_MOVED_FROM` (commas between), where the site was before, and its host with `www.`, lead each
address to the same one at `DETENTE_ORIGIN` (308). At those of before, a browser gets a page that goes on by itself,
with what is after the `#`. When the browser keeps comments or changes there that were not sent, the page shows them
instead, with a button that goes on and one that deletes them first, as a browser keeps them by host. `/sw.js` there is
a worker that drops the app kept by the one before (DWEB-41), loads the open pages again, and removes itself. `/api/`
there answers 410, saying where the site is now. The sign in does not move along.

### DWEB-152
"Run workflow" on the page of a repository's runs starts a workflow by hand. It is there for one with write access where
a workflow file of the branch has `workflow_dispatch`, and asks for the workflow, the branch or tag, and the workflow's
inputs as the file at that branch has them: a box to check, a list for a choice or an environment, or a text, with
their defaults. The workflow and the branch whose runs are listed are chosen at first. What was filled in stays when
another is looked at. Once started, the page of its run opens. An input that was left empty and has no default is not sent.

### DWEB-153
"Deployments" on a pull request lists the environments its last commit was deployed to, each as it stands last, and leads
to where it is to be seen (an `http` or `https` address only). "Preview" at the top leads there at once when there is one
such address, or says how many there are. One that is no longer active is left out.

### DWEB-154
Where the base commit of a pull request has a `CODEOWNERS` file (the first of `.github/`, the root, and `docs/`), the
Files card lists the files of one owner of choice: the reader first ("You"), then the others by name, and those without
an owner, each with how many. It is not offered when all files have the same owners. Patterns are matched without
regular expressions, as the file is of the repository shown. A team's files are not said to be the reader's.

### DWEB-155
While something is written, the arrow beside the other aids (DWEB-108) lists the replies the reader saved on GitHub, the last
changed first and 100 at most, and writes the one chosen where the cursor is, or in place of what is chosen. They are asked for
once, when a box is first written in, and again when that failed. It is not there without any, or where the sign in may not read them: that takes the
`read:user` scope, so one signed in before it was asked for signs in again.

### DWEB-156
The page of a commit (DWEB-57) shows after its files what was said of it, the last 50, and takes a comment. One on a
line of a file leads to that line. The header counts them, and an address that names one, at GitHub or here, leads to
it. They are edited, deleted, hidden, and reacted to as others are (DWEB-27). What is being written is kept (DWEB-16).
A comment on a line is written at GitHub. When they could not be read, the page says so, with "Try again".

### DWEB-157
The details of an issue (DWEB-42) list the branches made for it on GitHub, each leading to its code. Those who can
write make one: "New branch" asks for its name, offering the issue's number and the words of its title, and it begins
at the last commit of the default branch.

### DWEB-158
"Mark all viewed" in the Files card marks the files it lists: with some found by words or by owner it says how many
("Mark 5 listed viewed"). They are marked 25 to a request (`/api/viewed/all`), which answers with those that were and why
the others were not. Commits pushed since take the marks back, as of one file (DWEB-20). "Undo" beside it takes the marks
back that it made last. The steps through the files (the bar, `j`, and `k`) go through the files listed alone, and the bar
counts those. Where the list is beside the files it marks the one on the screen, and scrolls to it.

### DWEB-159
GitHub's own pages are not looked up as accounts. `/pulls`, `/issues`, and `/dashboard` lead to the first page, or with a
filter to the search (DWEB-143). `/settings` leads to the settings on the first page. The others say that they have no page
here (DWEB-98).

### DWEB-160
The lines a diff of Markdown leaves out are headed by the section that the lines after them are in, which takes reading the file:
of the first 20 such files of a page. What git writes there, any line that starts with a letter, is not shown.

### DWEB-161
"Symbols" over a file's lines lists what it declares, each leading to its line: the sections of Markdown, and of code in the
languages that are known what single lines declare, by their first words and their indentation. Of more than 10 it finds those
with some words in their name.
