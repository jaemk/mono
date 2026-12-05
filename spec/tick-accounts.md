# Tick Accounts

Optional username and password accounts for tick (TICK-1) that keep watches, their timings,
settings, and, for allowed accounts, recordings on the server. Without an account tick stays
browser-only as in TICK-2.

## Serving

### TACCT-1
`TICK_ACCOUNTS_ENABLED=true` turns accounts on: tick opens its database (`TICK_DATABASE_URL`,
migrations in `migrations/tick`) and mounts `/tick/account` and `/tick/api/*`. Off, neither
exists (404), tick needs no database, and the page shows no account controls.

### TACCT-2
A request without a live session (TACCT-6) gets no cookie and leaves nothing on the server, so
the page without an account still keeps everything in the browser (TICK-2, TICK-18, TICK-29).
`GET /tick/api/me` answers `{"username": null}` for it.

## Accounts

### TACCT-3
An account is a username and a password hash. Usernames follow ACCT-3: 3-24 characters of
`a-z`, `0-9`, `_`, `-`, and `.`, case-insensitive and stored lower case; a taken one gets `409
taken`. Tick accounts are separate from komino's: the same username can belong to different
people in each.

### TACCT-4
Passwords follow ACCT-4 (8 or more characters, at most 256 bytes, PBKDF2-HMAC-SHA512) and are
rehashed with today's settings on a successful check as in ACCT-23. Password hashes share one
pool of hashing slots per machine with komino's (ACCT-22), half its cores.

### TACCT-5
`POST /tick/api/signup` takes a username and password, creates the account, starts a session,
and returns the account (TACCT-17) with a recovery code (TACCT-13). `POST /tick/api/login`
signs in as in ACCT-5: a wrong password and an unknown username give the same `401` "wrong
username or password" at the same cost. Either replaces a session this browser already held.

## Sessions

### TACCT-6
A session is a random 256-bit token in the `tick_session` cookie: http-only, secure,
`SameSite=Lax`, path `/tick`, max age 30 days. Only its SHA-256 is stored. It lasts 30 days from
when it was last extended, is extended (and the cookie sent again) by a request with under 29
days left, and records its user agent and last use as in ACCT-19. Expired sessions are refused
and swept hourly.

### TACCT-7
`POST /tick/api/logout` deletes the session and clears its cookie.

### TACCT-8
Wrong passwords lock the account for the address they came from as in ACCT-9: 5 in a row lock
its password checks from that address for 5 minutes, a right one resets the count, a recovery
lifts every lock, and counts quiet for a day are swept hourly.

### TACCT-9
Every request that checks or sets a password draws from a bucket per client address as in
ACCT-22 (30 at once, one more every 2 seconds, per machine, an IPv6 address counted by its /64),
`429 slow_down` when empty. Tick's buckets are its own; the hashing slots are shared (TACCT-4).

### TACCT-10
Endpoints that take a body take json, or `audio/wav` for an upload, which a cross-site form
can't send, and the `SameSite=Lax` session cookie is not sent on cross-site requests. An upload's
body is read only after its session and allowance are checked.

## Managing an account

### TACCT-11
`POST /tick/api/account/password` changes the password given the current one, as in ACCT-15: a
wrong one gets `401` "wrong password" and counts toward the lock, and a change ends every other
session while this browser gets a new one.

### TACCT-12
`POST /tick/api/account/delete`, given the password, deletes the account with its sessions,
settings, watches, timings, and recordings, and then the recordings' stored audio. The
username is free again.

### TACCT-13
Recovery codes follow ACCT-18: one per account, 25 characters in five groups, stored as a
SHA-256, returned by sign up and by `POST /tick/api/account/recovery` given the password.
`POST /tick/api/account/recover` takes the username, code, and a new password, sets it, replaces
the code, lifts every lock, ends every session, and signs this browser in. A wrong username or
code gets `401` "wrong username or recovery code". Responses holding a code are `Cache-Control:
no-store`.

### TACCT-14
`POST /tick/api/account/sign-out-device` with a session's `id` ends that other session (`404`
for this one, another account's, or an unknown one), and `POST
/tick/api/account/sign-out-others` ends every other session and returns how many, as in ACCT-19.

### TACCT-15
`POST /tick/api/account/username` changes the username given the password, as in ACCT-20.

### TACCT-16
`GET /tick/api/account` returns the account (TACCT-17) with `sessions`, `devices` (`id`,
`agent`, `created`, `last_used`, `current`; this one first, then by last use), `recovery`
(whether a code is set), and how many `watches`, `timings`, and uploaded recordings (`uploads`)
it holds.

## Data

### TACCT-17
The account, as `GET /tick/api/me` and sign in return it, is `id`, `username`, `recordings`
(whether it may upload them, TACCT-21), and `settings` (TACCT-18, null until first saved).

### TACCT-18
`POST /tick/api/settings` with `{"settings": {...}}` stores the page settings (TICK-18) for the
account and returns them. They are cleaned as the page cleans `tick.settings`: unknown keys are
dropped and a missing or invalid value takes its default. Signed in, the page applies the
account's settings when it loads (and keeps them in `tick.settings` too); an account with none
yet takes the browser's. Each change on the page is saved to the account.

### TACCT-19
A watch is a name (1-40 characters, no control characters, trimmed, unique per account
ignoring case) under an account, at most 100. `GET /tick/api/watches` lists them by name, each
with `id`, `name`, `created`, `timings` (how many), and `last` (the newest timing or null).
`POST /tick/api/watches` with `name` adds one, `POST /tick/api/watches/{id}` with `name`
renames it, and `POST /tick/api/watches/{id}/delete` deletes it with its timings (its
recordings stay, no longer tied to it). A taken name gets `409 taken`; another account's or an
unknown watch gets `404`.

### TACCT-20
A timing is one positions table (TICK-29) saved under a watch, with when it was taken and an
optional note of at most 200 characters, at most 500 per watch. `POST
/tick/api/watches/{id}/timings` with `positions` (1-6 rows of `pos`, `rate`, `beatError`, `bph`,
each position once, rate within 1500 s/d, beat error 0-100 ms, a TICK-10 beat rate) and `note`
saves one; `GET /tick/api/watches/{id}/timings` lists them newest first; `POST
/tick/api/timings/{id}/delete` deletes one.

### TACCT-21
Recording uploads are off for an account until an operator allows them (TACCT-23). `POST
/tick/api/recordings?name=<file name>&watch=<id>` with a WAV body (`audio/wav`, at most 16 MB
and 60 s, mono or stereo 16-bit PCM or 32-bit float) stores it, at most 200 per account; the
name is optional (`recording.wav`), cut to 100 characters, and the watch optional. Without the
allowance it gets `403 not_allowed`; a body not sent as `audio/wav` gets `415 unsupported`, one
over 16 MB `413 too_large`, and one that is not such a WAV `400 invalid`; a full account gets
`409 full`. The audio goes to S3 (`TICK_S3_BUCKET`, default `kom-tick`) under a
random key; the database keeps its name, size, sample rate, length, and watch.

### TACCT-22
`GET /tick/api/recordings` lists the account's recordings newest first (`id`, `name`, `bytes`,
`secs`, `sample_rate`, `watch`, `created`) with `allowed`. `GET /tick/api/recordings/{id}`
returns one's WAV as an attachment named after it, and `POST /tick/api/recordings/{id}/delete`
deletes it and its audio. Listing, downloading, and deleting work without the allowance, so
taking it away keeps what was uploaded reachable. Another account's or an unknown recording
gets `404`.

### TACCT-23
`bin/tick-recordings.sh allow <username>`, `revoke <username>`, and `list` set, clear, and show
the recording allowance straight in the database. It is run by hand: it connects with psql to
`TICK_DB_HOST`, `TICK_DB_PORT`, `TICK_DB_NAME`, and `TICK_DB_USER` (default
`127.0.0.1:15432/tick` as `tick`, the end of `fly proxy 15432:5432 -a kom-db`) and asks for the
password unless `TICK_DB_PASS` holds it. An unknown username exits non-zero.

## Interface

### TACCT-24
With accounts on, the header shows `sign in`, or `signed in as <username>` (linking to the
account page) and `sign out`. Sign in opens a dialog with username and password that switches
to `create an account` or `forgot your password?` (username, recovery code, new password), and
says signing in sets one cookie that keeps the browser signed in and nothing else. Errors show
in the dialog, and the password fields are cleared when it closes. A new recovery code is shown
in a dialog with a copy button until the player says it is saved. A successful sign in, sign up,
recovery, or sign out loads the page again.

### TACCT-25
Signed in, the watches panel picks a watch (or `new watch...` with a name) and saves the
positions table to it with an optional note (`save positions`, disabled while the table is
empty). It lists the picked watch's timings newest first, each with its date, positions, average
rate and beat error, delta, note, and a `delete` button, and offers rename and delete for the
watch (delete asks first). A timing's `load` puts its positions back in the table.

### TACCT-26
For an account allowed recordings, a finished recording (TICK-24) also offers `upload
recording`, filed under the watch picked in the watches panel, and the recordings panel lists the
uploads with their watch, length, and size, each with `analyze` (fetches it and analyzes it as
`analyze file` does, TICK-25), `download`, and `delete`. Without the allowance the panel is
hidden and the upload button with it.

### TACCT-27
`/tick/account` is the account page: the username, the devices with a sign out button on each
other one and `sign out other devices`, and forms to change the username, change the password,
make a new recovery code, and delete the account (which asks to confirm). Errors show under each
form. Signed out, it says so and offers sign in. After a deletion it returns to `/tick`.
