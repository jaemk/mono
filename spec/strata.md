# Strata

A git repo's history drawn as layers of rock: each layer is the code that was written in one
stretch of time, as thick as what is left of it. The page, and the Rust that reads a repo (as
wasm), are built and tested in the strata project, which publishes them to npm as `@jaemk/strata`.
The server serves the version in `crates/strata/web/package.json`, and gives a signed in
visitor's browser what it needs to draw their own repos.

## Serving

### STRATA-1
`/strata/` serves the page with its examples in `crates/strata/assets/data`, which are drawn ahead
of time from public repos (`bin/side-projects.sh` lists them). It needs no setting and offers no
sign in (`/strata/api/me` is `null`). `/strata` redirects (308) to `/strata/`.

### STRATA-2
Signing in is on when `STRATA_ENABLED` is `true`. The site then answers every request to the host
of `STRATA_ORIGIN`, and none to another host, and `/strata` and `/strata/` redirect (307) to it.
With a required setting missing (`STRATA_GITHUB_CLIENT_ID`, `STRATA_GITHUB_CLIENT_SECRET`,
`STRATA_SESSION_KEY` of 32 or more characters), the error is logged and the examples stay at
`/strata/`.

### STRATA-3
On its own host every response has a content security policy that runs only the site's own scripts
and wasm, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, and
`Strict-Transport-Security`. The page's files are `Cache-Control: no-cache`, and everything about
a visitor is `private, no-store`.

## Signing in

### STRATA-4
`/login?next=<path>` goes to GitHub with a random state and a PKCE challenge, kept in a cookie for
ten minutes and used once. `/callback` refuses an answer whose state is not the cookie's. After
signing in the visitor is at `next`, when it is a path of the site.

### STRATA-5
There is no database. The session (login, tokens, and when it began) is in an encrypted
`HttpOnly`, `SameSite=Lax` cookie, `__Host-` prefixed and `Secure` with https. It lasts 30 days
unused, and at most 180 days from the sign in. Anyone with a GitHub account may sign in. When
`STRATA_ALLOWED_USERS` (comma separated) lists logins, only they may, and the token of anyone else
is revoked.

### STRATA-6
An expired token is refreshed when next needed. Requests sent together share one refresh, as a
refresh token works once. When GitHub no longer takes the token, the api answers 401 and the
cookie is cleared.

### STRATA-7
The usual sign in is through a GitHub App with read-only access to `Contents`, so it reaches the
repos the visitor installs it on. Who signs in from the first page without an installation goes to
GitHub to choose them. The page links there as `Choose repos`.

### STRATA-8
With `STRATA_OAUTH_CLIENT_ID` and `STRATA_OAUTH_CLIENT_SECRET` set, the page also offers signing in
through an OAuth app, which reaches every repo the visitor can without installing anything. GitHub
has no read-only scope for private repos, so it asks for `repo`, and the page says that this
includes write access. Nothing here writes.

### STRATA-11
`POST /logout` revokes the token and clears the cookie. It needs the site's own `Origin`. The page
first deletes the drawings it keeps (STRATA-13).

## Reading a repo

### STRATA-9
`/api/repos` lists the repos the sign in reaches, the last pushed first: those of up to 5
installations of the GitHub App, or with OAuth the visitor's own, up to 300 of each. An
installation GitHub refuses leaves the others.

### STRATA-10
`/api/repo/<owner>/<name>` answers a repo's name now (it may have been renamed), its address, the
last commit of its default branch, and its tags. `/api/pack/<owner>/<name>/<commit>` passes on the
history up to that commit, as GitHub sends it over git's own protocol, without files over 512 KB.
The server writes those requests itself, from a name and a commit id it checked, and asks only
`git-upload-pack`, which cannot write. The token goes only to GitHub.

### STRATA-12
A pack is passed on up to 100 MB. A login may ask for 12 packs at once and then one a minute, and
make 60 requests at once and then one every 2 seconds. 4 packs pass through at a time, from
everyone, and one more waits up to 20 seconds. The server keeps nothing of a repo.

### STRATA-13
The browser reads the pack in a worker and draws it, showing how far it is. It keeps the drawing of
each repo's last commit it drew until signing out, so a repo without new commits opens without
another pack. A repo that is too large, empty, or not reached says so, with the choice of another.
Until GitHub has answered which repos there are, the page says that it waits. When they don't load it
says that, and shows an example. Choosing a repo opens it. With the keyboard a button does, as each
arrow key changes the choice.
