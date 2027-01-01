# Threeway

A daily puzzle at `/threeway/`: two commits changed the same lines of a small program, and the player
edits the file until it does what both were meant to do. The page and the puzzles are made in
threeway's own repository, which checks each puzzle; `bin/side-projects.sh` copies the page to
`static/threeway`. `crates/threeway` serves the page, one puzzle for each day from the database, and
what a signed in player has done. It is in its own database (`THREEWAY_DATABASE_URL`, migrations in
`migrations/threeway`), used only when `THREEWAY_ENABLED=true`. Without it the page says that the
puzzles did not load.

## Puzzles

### WAY-1
A puzzle belongs to one day by its number. Number 1 is 2026-12-14. A puzzle whose day has started
somewhere is never changed or removed.

### WAY-2
`GET /threeway/api/days` lists the number, title, and level of the puzzles whose day has started in the
earliest time zone (UTC+14), and `GET /threeway/api/puzzles/{number}` gives one of them. A later one is
answered 404, like one that does not exist, so its answer can't be read ahead. The page shows no more
than the days that have started where the player is.

### WAY-3
When there is no puzzle for today, the page opens the last one and says that there is no new one.
A page that is still open when a day begins gets its puzzle without being loaded again. Whoever comes
back to the page sees the new one, unless they had begun the last one and not finished it. That one
stays, as it does when the day begins while the page is looked at. The page then says that there is a
new puzzle, which is after this one.

### WAY-4
`PUT /threeway/api/puzzles` adds puzzles, with `THREEWAY_WRITE_TOKEN` in `x-threeway-token`. Without the
token set, nobody can. All of a request is saved or none of it: it is refused (409) when it would change
a puzzle whose day has started, or leave a day without a puzzle before the last one. Sending the same
puzzles again changes nothing.

### WAY-5
`GET /threeway/api/stock` says the number of the last puzzle and how many days are left after today in
UTC, to anyone. A workflow asks once a day and fails under 14 days, which GitHub mails about.

## Playing

### WAY-6
What the player types runs with the puzzle's tests in a worker, in their browser only. The worker's
script has its own content security policy, which lets it evaluate code and reach nothing: a puzzle's or
a player's code can't make a request as the player. The page itself can't evaluate code.

### WAY-7
Without signing in, plays are only in the browser's `localStorage`.

## Accounts

### WAY-8
Signing in is offered when `THREEWAY_GITHUB_CLIENT_ID` and `THREEWAY_GITHUB_CLIENT_SECRET` are set. It is
GitHub's web flow with `state` and PKCE, and asks for no scope. The token is used once, to read the
player's id and login, and then revoked. It is not stored.

### WAY-9
A session lasts a year. Its cookie holds a random token, of which the database has the hash. With https
the cookie is `__Host-` prefixed. Signing out deletes the session.

### WAY-10
A player's plays are kept by GitHub id. Signing in adds what was played in that browser before. For a
day played in two places, a finished play is kept over an unfinished one, the one that got here first
when both are finished, and otherwise the one with more tries.

### WAY-11
Requests that change something are refused (403) unless they come from the site's own origin. The
request with the write token has no cookie to protect.

### WAY-12
"Days" shows a calendar of every day so far: merged on the day, merged later, answer shown, in
conflict, or not played, with a count of each, the days in a row, and the most in a row. A day counts
to a streak when it was merged on the day itself.

### WAY-13
A player can delete their account, which deletes their plays and sessions.
