# Drift

Bottles at sea, at `/drift/`. Anyone can drop one into the ocean on a chart of the world, and the real
currents carry it from then on, hour by hour, for as long as it floats. Each has its own page with where
it has been, a log of the trip, and where it is expected to go in the next week. They join a fleet of
a hundred that was dropped on January 1, 2022. Most of those have washed ashore since, and the chart shows
where.

The bottles are imaginary, the water is not: every step is taken with the current that the ocean model of
Météo-France has for that place and hour, with tides and waves.

## Serving

### DRIFT-1
`/drift/` serves the files of `static/drift/` as the other sites of files are served, and
`/drift/api/` is the crate `crates/drift`. It is on only with `DRIFT_ENABLED`, as herring is, and has a
database of its own, `DRIFT_DATABASE_URL`, set up with `bin/drift-setup.sh`. Without the database the page
says that the sea can't be reached, and shows the chart. No accounts and no cookies. The page asks no
other server for anything. The homepage has a card for it, the watcher watches it, and the integration
and live acceptance tests cover it.

## The water

### DRIFT-2
Currents come from Open-Meteo's marine API (`marine-api.open-meteo.com`, `ocean_current_velocity` and
`ocean_current_direction`, and `wave_height` for the log): Météo-France's SMOC model, a grid of 1/12
degree (about 9 km), hourly, with tides, waves, and the wind's pull on the water, new once a day with 9
days ahead. The direction is the one the water goes to. The data is CC BY 4.0
([license page](https://open-meteo.com/en/licence)), which asks for a link next to wherever it is shown,
a link to the license, and a note of what was changed. So the chart's corner and each bottle's card have
`Currents by Open-Meteo.com` as a link, and the page's notes name Open-Meteo, E.U. Copernicus Marine
Service, and Météo-France, link the license, and say that the paths are worked out here from their
currents.

### DRIFT-3
The free API has [terms](https://open-meteo.com/en/terms) (read on December 30, 2026), and the server keeps
to them with room to spare:

| in a | the terms allow | the server stops at | and its forecasts and previews at |
| --- | --- | --- | --- |
| minute | 600 | 200 | 100 |
| hour | 5,000 | 2,000 | 1,000 |
| day | 10,000 | 5,500 | 3,000 |
| month | 300,000 | 180,000 | 90,000 |

- The limits are for all that comes from the same servers. Drift is the only page that asks Open-Meteo; another
  one would have to fit in what is left.
- It is for sites that are not commercial: no ads and no subscriptions. The page stays free of both. If
  that ever changes, or this page becomes part of something that is sold, it moves to a paid plan first.
- A request is one call as long as it has one place, at most 10 variables, and at most 14 days; more of
  any of them counts as several, in fractions. The server asks for one cell of the grid at a time, 3
  variables, 1 day back and 8 days ahead, so each request is one call.
- A cell is used for a day for every bottle in it, and then asked for again, as the model is new by then.
  A machine never asks for the same cell twice at the same time.
- Calls are counted in the database before they are sent, both machines together, those that fail too.
  The limits above are settings that can only be lowered.
- After an answer of 429 nothing is asked for 10 minutes, and twice as long each time it comes again, up
  to a day. The limits are applied by IP address, and Fly's may be shared with others, so this can happen
  below them. After any other error a cell is tried again an hour later.
- The hourly steps come first. A bottle whose cell can't be asked for waits, and catches up with the hours
  it missed.
- Only the running server asks the API. Tests, CI, and a server on a developer's machine use a stand-in,
  and the live acceptance tests only read what is stored.

### DRIFT-4
A step is ten minutes. In it the bottle moves with the current of the nearest cell that has one, between
the two hours around it. The formula has a number, and what an earlier hour came to is stored and is
never worked out again. The wind's push on the part of the bottle that is out of the water is left out,
and the page says so.

### DRIFT-5
Once an hour the server moves every bottle that is at sea to the full hour, in one transaction for each
bottle, on one machine only. It stores the position, the current, and the height of the waves for each
hour. After three months the hours of a bottle are thinned to one in six.

### DRIFT-6
A bottle that comes onto land has washed ashore: its trip ends there, with the time and the name of the
nearest town (GeoNames, places with more than 500 people, CC BY 4.0), and of the island if it is one of the
large ones that Natural Earth has a name for: `on Crete, 3 km from Rethymno, Greece`, `4 km from New
Shoreham, Rhode Island`. The names are in English where there is one, an island is left out when the country
says it (`27 km from Nuevitas, Cuba`), and parts of a town and housing estates are no towns. Land is Natural Earth's 1:10m land with the minor islands (public domain). A
bottle that has no current within 15 km for a week has got stuck in ice or in a harbor and ends there too.

### DRIFT-7
For each bottle the server works out where it is expected to go in the next 7 days, with the same steps:
when it is dropped, and again when someone opens its card and the last one is more than a day old. The
card doesn't wait for it. A week
goes through about 20 cells, so doing it for every bottle every day would be too many calls. It is replaced
each time and drawn as an expectation, with the time it was worked out. When there are no calls left for
it, the card shows the last one.

## Bottles

### DRIFT-8
Dropping one needs a place at sea at least 3 km from land with a current within 15 km, a color of glass
(green, amber, blue, or clear), and a name that the page makes from two words of its own lists, with a
button for another one. No text can be typed, so nothing needs to be moderated. The server checks all of
this again. A visitor can drop 3 a day and the sea holds 400 at once, both with a clear message when it
is reached. When the database can't be asked about them, the answer is an error and not one of these.

### DRIFT-9
A bottle has a number and an address, `/drift/#b/1042`. The browser remembers those it dropped
(`localStorage`), and the page has `Yours`. It says that the address is the way back, with a button to
copy it.

### DRIFT-10
The fleet: 100 bottles dropped on January 1, 2022 at 00:00 UTC at places all around the oceans, the
first of them 8 km off Charlestown, Rhode Island. `bin/drift-fleet.mjs` works out their trips up to a given
hour from Open-Meteo's archive of the same model (the open bucket `openmeteo`, CC BY 4.0), with the same
steps and the same land as the server, and writes them to `crates/drift/fleet/`. It doesn't use the API.
It has up to 8 requests at a time and 40 a second, waits 5 minutes when the bucket asks for fewer, keeps
what it has read, and goes on from there when it is run again, so no part is loaded twice. The reader for
that archive is under the GPL, so it is no part of this repository: the script says how to install it for
the run. The server's first start puts the fleet in the database, and from there on its bottles are like
all others.

An hour in the archive is half an hour later than the same hour of the API, which gives the mean of two of
them (compared on December 31, 2026 for a cell over 10 days: 22 mm/s apart then, and 56 mm/s without the
half hour). For the fleet this only means that its trips up to the import are those of half an hour later.
Both have the currents in steps of 0.05 m/s.

## The chart

### DRIFT-11
The page is a chart of the world in the colors of nautical charts: buff land, white and pale blue water,
magenta for what is added to it, names of seas in italics, and a scale of degrees around the edge. It can be
moved, zoomed with the wheel, two fingers, two presses, buttons, and keys, and goes around the world without
an edge. Coasts get finer as it is zoomed, from Natural Earth at 1:110m, 1:50m, and 1:10m, the last in tiles
that are loaded when they are needed. The name of a sea is written whole, inside that sea, and never under a
panel or across the edge of the window.

### DRIFT-12
Fine moving streaks show how the water flows today: NOAA CoastWatch's daily surface currents from
satellite altimetry (0.25 degree, free to use with credit), which the server looks for every 6 hours when
somebody visits, takes at every fourth cell, and serves. The key says that they are the large currents
only, without tides. They can be turned off, and are still with reduced motion.

### DRIFT-13
Every bottle is a small bottle of its glass on the chart, those ashore pale and lying down. Pressing one
opens its card: name, days at sea, how far it has come and how far it is from where it was dropped, how fast
it is now and which way, the height of the waves, the nearest land, and its log. Its trip is a magenta line
on the chart, paler where it is older, with a tick at each first of the month, dates beside those that have
room for one, and the week ahead as dots. The other bottles are faint until the card is closed. Where
several bottles are under one press, a short list asks which one.

### DRIFT-14
The log is written by the page from the positions: when and where it was dropped, each sea it came into
(Natural Earth's marine areas; a sea that it left for less than 60 days is told only when it has been back for 30
days, as `Came back into the Indian Ocean.`), fast currents (a day's way at 1 m/s or more for 3 days or longer, with
days that are less than 5 apart told as one), waves of 6 m or more, towns it came near to (the closest for each
within 60 days), crossing the equator or the date line (told when it stays on the other side for 30
days or is there now), distances traveled (1,000, 5,000, 10,000 km, and each 10,000
after that, or the same numbers of miles), and how it ended. There is one entry a day at most, the most notable one,
no three seas, waves, towns, or fast currents come in a row, and the newest is on top. Pressing an entry shows its place on the chart.

### DRIFT-15
`Play its trip` draws a trip from its start again, with the date and the log as it goes, a month in a second and
never less than 8 seconds in all. `Play all trips` does it for the whole fleet from January 1, 2022, on the whole
chart, with the number that are still at sea. Both can be paused, moved, and closed. With reduced motion they
start paused and are moved by hand.

While a trip plays, a bar at the bottom (a sheet over the whole width on a phone) has the date, which is `Today` at
the end of whatever is still at sea, the count of bottles still at sea (or the name of the bottle and the distance it
has gone), a slider of whole days, and a sentence that stays at least 1.5 seconds: how a bottle ended (`washed ashore
...`, `got stuck ...`), or the entries of the log of one trip with their dates, without the distances. The town is said
without its island there, so that the sentence fits. A
trip that goes on ends with the week ahead. The bar keeps its size; the button is `Pause`, `Play`, `Play again`, or
`Try again` when the trips can't be loaded. Only what moves is drawn again in a frame. The bottles of the sea and the moving water are off, the first panel
and the cards give way to the bar, and a press on a bottle opens its card when playing is paused or ended and
does nothing while it plays. The addresses are `#play` and `#b/ID/play`; Back, `Escape`, and the x close.
All trips are read from `api/tracks` (a place a day, 100 bottles), and one trip from `api/bottles/ID`.

## Using it

### DRIFT-16
The page has to be clear at once. It opens on the North Atlantic, where a bottle that went far has a ring, its
name, and its trip. A panel at the left says what this is: `On January 1, 2022, 100 imaginary bottles were
dropped into the oceans. The real currents have carried them since, hour by hour, and 26 are still at sea.`
Under it are `Drop a bottle`, which is the main button, `Play all trips`, `All bottles`, and `About this`.
Everything that is opened comes up in one place, at the right, or from the bottom on a phone, one at a time.

`Drop a bottle` asks for one thing first: `Press the sea where you want to drop it.` Then the card shows the
current there in words (`The water here goes northeast at 1.2 km/h now.`) and as an arrow on the chart, a
glass and a name that can be changed, and `Drop it here`. Pressing another place tries that one. This preview
is one call, or a few next to a coast, and a visitor gets 30 an hour; past that, or when there are no calls
left, the place can still be used without it. A place on land or too near to it says so and offers the
nearest one that works. After dropping, the page draws where the week ahead is expected to take the bottle
and says what happens next: `It moves once an hour. Come back tomorrow and see how far it got.`

Somebody who comes back finds their own bottles in the first panel, with how far each one went since their last
visit, and the ring is around the last one that they dropped.

A page that stays open reads the sea again every 5 minutes and at five past the hour. In a hidden tab it
waits until it is looked at.

### DRIFT-17
A list has all bottles, `Yours` first, then those at sea, then those ashore, by distance traveled, days at sea, or
nearness to the middle of the chart. It is the way for keyboards and screen readers, and everything on the
chart can be done from it. A bottle can be dropped by coordinates or from a list of coasts too.

### DRIFT-18
It works from 320 px wide, and on a phone the card is a sheet at the bottom that leaves the chart in
view and can be pulled up. The bottle that is shown and the place where it was dropped are never under a panel,
the buttons, or the scale. Text is at 4.5:1 or better. Distances, speeds, and waves are in miles and feet where the browser's
language is American English and in kilometers and meters elsewhere. A switch in the notes changes it, and
the browser remembers that.

## Tests

### DRIFT-19
Rust tests: steps in a made up current (uniform, a circle, across the date line, near a pole), land and
towns, catching up after missed hours, each of the four limits of DRIFT-3 with two machines at once,
waiting after 429, that a request never asks for more than one call's worth, the limits of dropping and
previews, thinning, and that no hour is ever changed, all against a local stand-in for the API. The
stand-in fails a test that sends more than the limits allow. Tests with `node --test` for
the log, the names, the projection, and the chart's tiles, and that the script's steps and the server's
are the same for the same water. Browser tests drop a bottle, try land, open one from the list and the
chart, play a trip, and come back to one of their own, at a phone's width as well, with the server's
answers made up.
