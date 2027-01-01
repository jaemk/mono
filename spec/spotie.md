# Spotie

A page at `/spot` (spotie.app) that plays a passage of a song over and over on whatever device
Spotify is playing on, and keeps a listening history. The page controls Spotify itself, with a
token the server hands it; the server keeps the tokens and the history.

## Serving

### SPOT-1
`GET /spot` serves the player to someone signed in, and otherwise a page that says what spotie is,
with a `Sign in with Spotify` link. Both are sent with `cache-control: no-cache`, as the address is
the same. Looking at the page saves nothing. The scripts and styles are under `/spot/static/`.
`GET /` on spotie.app redirects to `/spot`.

### SPOT-2
Each route under `/spot/api` but `token`, `settings`, and `songs` also exists without the `api` part, as it did before the
page used them. A request for a user's data without a session is redirected (307) to `/spot/login`, which the
page takes for being signed out. A failure answers 500 with `{"error": ...}` and no details, which
are logged. So does a session that can't be looked up: that isn't taken for being signed out, and
`GET /spot` then shows the page of someone who isn't signed in, with `Something went wrong here. Try
again in a minute.`

## Signing in

### SPOT-3
`GET /spot/login?redirect=<path>` saves a one-time token, good for 10 minutes, and redirects to
Spotify with it as the `state`. Tokens past that are deleted when the next one is made. `redirect`
is where the sign in ends up, `/spot` by default. Only a path on this site counts: it starts with
one `/`, and is not a sign in itself.

### SPOT-4
Spotify sends the browser back to `/spot/auth`. The token is used up, the code is exchanged, the
user is saved under their email (their name when Spotify has one, or else the email), and the
browser gets a session cookie: http only, secure, `SameSite=Lax`, for 30 days
(`SPOT_AUTH_EXPIRATION_SECONDS`), as long as the session. Sessions past that are deleted at the next
sign in, anyone's. A sign in that doesn't work shows the page of SPOT-1 with the reason:

| What happened | Status | Reason |
|---|---|---|
| Canceled at Spotify | 200 | `Sign in was canceled.` |
| The token is unknown, used, or too old | 400 | `That sign in ran out of time or was already used. Try again.` |
| Spotify answers 403, as for an account not added to an app it hasn't reviewed | 403 | `This Spotify account can't use spotie yet. ...` |
| Anything else fails | 502 | `Signing in with Spotify didn't work. Try again in a minute.` |

### SPOT-5
`POST /spot/logout` ends this browser's session, and leaves the others and the history alone.

### SPOT-6
Spotify's tokens are encrypted at rest. An access token is refreshed when it has less than a minute
left, and a new refresh token that comes with it replaces the old one. When Spotify says the
permission was taken back (`invalid_grant`), `/spot/api/token` redirects to sign in, and the user is
left out of the poll until they do.

## History

### SPOT-7
A poll asks Spotify what a user is playing, whether the page is open or not, if their `poll_enabled`
is set. It is off for a new user, who turns it on and off on the page (SPOT-23). It runs every 10 seconds
(`SPOT_POLL_INTERVAL_SECONDS`) for whoever listened in the last 2 minutes, every 30 seconds for the
others. A song that is playing is saved once, with when it started, and when it was last heard.
It counts as another play of the same song when nobody heard it for 30 minutes, or when it is back
in its first 30 seconds after 9/10 of its length went by. What is paused, ads, local files, and
podcasts are not saved. One server polls a user at a time (a Postgres advisory lock).

### SPOT-8
Calls to Spotify give up after 15 seconds. When it answers 429, the poll stops there and waits for as
long as it says, an hour at most.

### SPOT-9
A new user starts with the last 50 songs Spotify remembers, which are there when the page opens and
are saved even when the browser leaves meanwhile. Repeats are kept, and an entry that can't be read is
skipped.

### SPOT-10
- `GET /spot/api/current`: the last play and whether it is still going, or 404 with none
- `GET /spot/api/top`: the 10 most played artists of all time, with a count
- `GET /spot/api/songs`: the 10 most played songs of all time, with a count, the one heard last first
  among equals
- `GET /spot/api/recent?days=<n>&limit=<n>`: plays, latest first, of 7 days by default
- `GET /spot/api/summary?days=<n>&tz=<zone>`: plays per day, latest first, without the days that had
  none. A play counts for the day it started on in `tz`, an IANA zone, or UTC
- `GET /spot/api/settings`: `{"save_plays": <bool>}`, whether the poll saves what they play
  (`poll_enabled`). `POST` with the same json changes it, and answers with it

## The player

### SPOT-11
The page shows the song, its cover, who it is by, and which device it plays on. It asks Spotify every
5 seconds, and a second after the song should have ended. In between, the playhead runs by itself.
Podcast episodes work the same. An ad, or nothing playing, turns the controls off. A hidden tab
doesn't ask, unless it is looping.

### SPOT-12
The band is the song: a press or drag along it moves the playhead, and the song follows when it is
let go. A swipe up or down on it scrolls the page. The arrow keys move by 5 seconds, page up and down
by 30.

### SPOT-13
A command shows on the page right away. An answer Spotify gave before a command, or within a second
of it, is ignored. When a command is refused, the reason shows until another works, and the page asks
again what is playing. A poll that fails says so until one works. After a 429 the page waits for as
long as Spotify says, or 30 seconds.

### SPOT-14
The color of the loop is the most colorful one of the cover, made light or dark enough for the text
on it (4.5:1) in the theme in use. A cover without much color leaves the page's own.

## Looping

### SPOT-15
A new song gets a passage of 10 seconds from where it is. Its ends are whole seconds, at least 2 apart
and inside the song. They move by dragging their handles, with the arrow keys (1 second) and page up
and down (5) on a handle, with the - and + buttons, by typing a time (`1:11` or `71`), and with
`Start here` and `End here`, which take the other end along when they pass it.

### SPOT-16
`Start looping` plays the passage 10 times, and lets the song go on after that. It starts the song if
it was paused. A pass is as long as the passage: it is timed from when the jump back was sent, so the
way to Spotify isn't added. A passage that ends with the song jumps back a second early, before the
next one starts.

### SPOT-17
Moving an end while it loops counts for the pass that is playing. If something else moves the song,
the loop goes by where it is now.

### SPOT-18
The loop stops, and says why, when the song changes, when it is paused in Spotify, or when no device is
playing. It also stops when a jump back fails, and when the song is paused on the page.

### SPOT-19
The screen stays on while looping, where the browser allows it.

## The history on the page

### SPOT-20
A bar per day for 14 days, by the days of the browser's time zone. Pointing at a day or tapping it
names it with its count; otherwise the total shows.

### SPOT-21
The last 5 songs with when they were played, the most played songs, and the most played artists.

### SPOT-22
Every minute while the page is visible, the last songs and the setting of SPOT-23 are loaded again.
The chart and the other lists are only loaded again when the last songs changed, a day began, or a
part is missing. A part that fails to load keeps what it had.

### SPOT-23
A `Save the songs I play` box under the history turns saving on and off for the account, from the
next poll on. Turning it off keeps what was saved, and turning it on doesn't add what was played
before. The box is disabled until its state is known. A change that fails is taken back, and the page
says so.

### SPOT-25
Pressing a song in the last songs or the most played ones plays that one song from its beginning, on
the device Spotify is on. With none, it plays on one that has Spotify open and can be controlled, and
the page says so when there is no such device. A loop ends. The song that plays, or was just pressed,
is marked in both lists. The player shows it once Spotify does. When it can't be started, the reason
is scrolled into view.

### SPOT-26
`Open Spotify`, under the last songs, opens Spotify (`https://open.spotify.com/`) for everything else.

## Installing

### SPOT-24
Both pages of SPOT-1 link a web app manifest (`/spot/static/manifest.webmanifest`: name `spotie`, start
url and scope `/spot`, standalone display) with 192px, 512px, and maskable 512px icons, so spotie can
be installed to a home screen or desktop. The icons are the 16px favicon enlarged by whole pixels.
There is no service worker: without a connection there is nothing it could play.
