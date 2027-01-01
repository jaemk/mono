# Outside

The weather page at outside.kominick.com (`crates/mono/src/outside.rs`, `templates/outside.html`,
`static/outside`). Its forecast, alerts, and radar are from before this spec, and are not described here.

### OUT-1
The page links a web app manifest (`/static/outside/manifest.webmanifest`: name `outside`, start url and
scope `/`, standalone display) with 192px, 512px, and maskable 512px icons, so it can be installed to a
home screen or desktop. It opens at the last place chosen (OUT-4). There is no service worker.

### OUT-2
Installed, the page loads again when it is come back to more than an hour after it was loaded, as an
installed page can have no button for that.

### OUT-3
`GET /?q=TEXT` lists up to 8 places in the United States and its territories that match a town, a ZIP
code, or a town and its state, also when it is misspelled (`spec/places.md`). A place is given with its state
or territory, and its county, and one found by its ZIP code with that too (`Charlestown, RI 02813`). Anything but
a browser gets the list as text, a `?at=` address with each. No other service is asked.

### OUT-4
A place chosen from a search, from the saved ones, or by `Use my location` is remembered, and `/` shows
it from then on. `/?at=LAT,LONG` shows a spot without choosing it, so opening a link changes nothing.
Charlestown is always offered, and choosing it makes `/` show Charlestown again. A spot that the National
Weather Service has no forecasts for is not remembered.

### OUT-5
Up to 8 places can be saved. They are listed with Charlestown under the page's title, the one shown
marked, and the one shown can be saved or removed. A place keeps the name it was found by, with its ZIP code, as
two of them can be in one town. When a name is too long to keep, it is cut before its state.

### OUT-6
The saved places and the last one chosen are in the cookie `outside`, and nowhere on the server: base64 of
JSON, http only, for a year from the last time `/` was opened. Spots are kept to two decimals, about half a
mile. What is not a place in it is left out. Only pages go by the cookie, not the plain text.
`POST /outside/places` changes it, with one of `go`, `save`, or `remove`, each a place as `LAT,LONG NAME`
(`go=home` for Charlestown), and `located=1` with the browser's own location, then leads to the place. A form on
another site can't change it.

### OUT-7
While the last place chosen is the browser's location and it is the one shown, the page looks again where
it is, if the browser allows that without asking. When that is more than 0.02 degrees away (about 1.4 miles;
a forecast is for a square of 1.5) it goes there, but not while a search is being typed.

### OUT-8
While a search is typed, the page lists what it would find under the field, up to 8 places from
`GET /places?q=TEXT`, the search for any service (PLACE-9). The browser doesn't keep the answers. It starts at two
characters, or at three when they are digits, as fewer say too little of a ZIP code. That includes a word that a
keyboard is still composing. A place in the list is chosen (OUT-4) by a click or a tap, or with the arrow keys and Enter; Enter without one opens the search
as before. Only the first click counts, and the list stays until the next page is
there, so a double click can't press what is under it.

Escape, Tab, and leaving the field close the list, also when an answer is on its way. A click in the field or the
down arrow brings it back for the text that is there. When no place matches, that is said where the list would be.
It is a combobox to a screen reader, which is told how many places there are, and only when that changes.

While typing goes on, the answer to an earlier text can be shown, but never after that of a later one. The place that
is marked with the arrow keys stays marked when it is in the next answer too. Without scripts, or when the list can't
be fetched, the search works as in OUT-3.

### OUT-9
weather.gov can take seconds to answer, above all in the first minutes after the hour (measured: most requests, up to
12 seconds) and the half hour (some, up to 3). What it said is kept in memory (`crates/mono/src/outside/kept.rs`), for
up to 200 spots, and is new for a while: where a spot's forecast is for a day, the forecast and its hours for an hour,
the alerts for five minutes. After that it is asked again, but a visitor waits no more than a second when there is an
old answer to show: any that says where a forecast is, a forecast and hours of up to six hours ago, and alerts of up
to 15 minutes ago. The new answer is kept for whoever comes next. An older one is shown when weather.gov fails, and
that is asked again after a minute. The page says when its forecast was issued, and since when alerts couldn't be
checked if that is more than 15 minutes.

- Visitors who need the same answer wait for the same request, which goes on when they leave.
- When there is no answer after 1.5 seconds, the same is asked once more, and the first good answer counts. Each request
  is given up after 15 seconds.
- Once the forecast is there, the hours and the alerts have two more seconds. After that the page has the old ones,
  however old, or goes without them and says so.
- The answers for Quonnie, the spot in Charlestown that `/` opens at, are renewed in the background from the start of
  the server on, before they are old, so its page waits for nothing. That is the only spot that is polled. Any other,
  saved ones included, is asked for only when someone opens it.

### OUT-10
A spot with no name of the visitor's own (OUT-5), as from `?at=` or the browser's location, is called after its town by
`places::near` (PLACE-10), and by its latitude and longitude where there is none. weather.gov is only asked where the
forecast for a spot is, and its time zone.

### OUT-11
How much visitors can have asked of other services is limited (`crates/mono/src/outside/pace.rs`), so that nobody can make
this site send weather.gov request after request by opening one spot after another. Opening a page counts once, and only
when something has to be asked for it: there is no new answer (OUT-9), and none is on its way. That is up to four
requests, of which each can be sent a second time. Choosing a place (OUT-6) counts too, as weather.gov is asked whether it
has forecasts there. Quonnie never counts.

- An address (an IPv6 /64) has 16 at once and gets another every 10 seconds. That is enough to choose all eight saved
  places one after the other.
- All visitors together have 40 at once on each machine and get another every 2 seconds, which is about two requests a
  second when it goes on.
- One too many shows what is kept, however old. When no forecast is, the page says that too many were opened, as a 429 with
  `Retry-After`. A place that is chosen then is remembered without knowing whether it has forecasts.
- An address can have 2000 radar tiles fetched at once, all that four places can play, and gets another every second. Tiles
  that are kept don't count. One too many is a 429. Over all visitors, 8 are fetched at a time.

### OUT-12
The radar's source fails to make a few of every hundred tiles, and then gives the same error for that address for
minutes. A tile that comes back as an error is asked for once more, at an address with a query that the source hasn't
answered yet, unless the error is that there were too many requests.

A frame shows also when some of its tiles are still missing. Their places are faded, as where the radar doesn't reach, or
they would look dry. Below the map it says that a part is missing, but not while the radar plays, which goes on. It only
stops at a frame of which nothing came. What was missing is asked for again when its frame is shown 10 seconds or more
after that.

### OUT-13
What is on the page stays where it is while the page loads. What only works with scripts (`Use my location`, the radar) has
its place from the start when they run, and the fonts are the site's own (`static/outside`, SIL OFL), so no other
service is asked for anything by the browser.

### OUT-14
The radar's source is behind a cache that can answer an address for two hours with what it was told first. A tile's
address has its time, so that does no harm. The two files that say what is newest (the last picture and the last run of
the model) keep their address, so each time they are asked for with a query that the cache hasn't answered yet.
