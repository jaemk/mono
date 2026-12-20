# Detente for phones

GitHub pull request review on a phone, at `https://detente.kominick.com`: the pull requests
waiting for the user, and each one's description, checks, conversation, and files in one scroll.
It reads only; nothing on GitHub is changed.

## Serving

### DWEB-1
The site is served only when `DETENTE_ENABLED` is `true`. With a required setting missing
(`DETENTE_GITHUB_CLIENT_ID`, `DETENTE_GITHUB_CLIENT_SECRET`, `DETENTE_SESSION_KEY` of 32 or more
characters, `DETENTE_ALLOWED_USERS`), the error is logged and the other sites start without it.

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
After signing in the user is at `next`, when it is a path of the site.

### DWEB-5
There is no database. The session (login, tokens, and when it began) is in an encrypted
`HttpOnly`, `SameSite=Lax` cookie, `__Host-` prefixed and `Secure` with https, and lasts 30 days.

### DWEB-6
Only the GitHub logins in `DETENTE_ALLOWED_USERS` (comma separated) may sign in. The token of
anyone else is revoked. A login taken off the list is signed out.

### DWEB-7
An expired token is refreshed when next needed. Requests sent together share one refresh, as a
refresh token works once. When GitHub no longer takes the token, the api answers 401 and the
cookie is cleared.

### DWEB-9
`POST /logout` revokes the token and clears the cookie. It needs the site's own `Origin`.

## Reading

### DWEB-8
GitHub is asked as the signed in user, so what is shown is what both they and the GitHub App can
read. The api answers 404 for what GitHub does not find and 502 with GitHub's message for its
other errors.

### DWEB-10
The first page lists the open pull requests waiting for the user's review, their own, and the
ones they reviewed, and opens any other by its URL or `owner/repo#number`.

### DWEB-11
A pull request's page shows its title, state, branches, checks (failed first), reviewers,
description, and conversation, then its files in one scroll. Long lines wrap. A file's name stays
at the top of the screen while its lines are scrolled.

### DWEB-12
Review threads are under the line they are on. Outdated threads and those on a whole file are at
the top of the file. Resolved ones are closed.

### DWEB-13
Files marked viewed on GitHub, with more than 600 changed lines, or without a diff start closed.
A file's lines are made when it is first near the screen.

### DWEB-14
Two buttons at the bottom go to the next open comment and the next file not viewed. The files before it get their lines first, so it
stays where it was scrolled to.

### DWEB-15
Where GitHub has more than is shown (files past 3000, older comments), the page says so.
