# Tidepool

Simulated tide pools in Quonochontaug Pond, Rhode Island, in Monterey, California, on Oahu, Hawaii, and
near Bar Harbor, Maine, the same for everyone who looks. Their tides are worked out from NOAA's for the
sea there, and they have the weather and the water that were measured nearby. The page
(`static/tidepool`) works all of it out by itself, with the simulation in `crates/tidepool-sim` as wasm.
`crates/tidepool` serves it and what it goes by, which is in its own database (`TIDEPOOL_DATABASE_URL`,
migrations in `migrations/tidepool`), used only when `TIDEPOOL_ENABLED=true`. Without it the page shows
other pools in average weather. How the pools go on over the new moon, and how to change the simulation,
is in [tidepool-checkpoints.md](tidepool-checkpoints.md).

### SIDE-1
`/tidepool/` serves the page, compressed. The same path without the last slash redirects (308) there,
as the page names its files relative to it.

### SIDE-2
Removed: the server kept nothing of it until SIDE-3. (Threeway was here too, see
[threeway.md](threeway.md).)

### SIDE-3
There is a reading of each place (SIDE-9) for each hour, kept for good. For Quonnie Pond: the weather
at Westerly airport (KWST, from api.weather.gov), and the temperature and height of the water at
Montauk with the predicted tide (NOAA station 8510560). For Monterey: the same from Monterey airport
(KMRY) and the gauge in its harbor (9413450), and the height and direction of the waves at a buoy (NDBC
station 46236). For Oahu: all of that from Kaneohe Bay airfield (PHNG), the gauge at Mokuoloe
(1612480), and the buoy off Mokapu (51202). For Bar Harbor: the airport there (KBHB), the gauge in the
harbor (8413320), and buoy I01 of the University of Maine, whose waves come from data.neracoos.org. When
that buoy has measured none for three hours, those of buoy E01 are taken. Wind that the weather service
leaves out of an observation is read from the airport's own report in it.

A reading is taken in the 8 minutes before its hour, and written once, at least 90 seconds before the
hour. It never changes after that, so everyone who asks gets the same. A source that does not answer is
tried again until 3 minutes before the hour, and then left out. An hour that nothing was measured for has
no row and is not filled in later.

### SIDE-4
`GET /tidepool/api/inputs?place=&from=&to=` (unix seconds, at most 45 days apart, else 400) gives the
`readings` whose hours start in that time, with when each value was measured, and the `rules` (SIDE-5)
that count in it. Any time can be asked for, such as the same month of another year. The answer is not
cached. Without a `place` it is Quonnie's, and one that has no pool is a 400. Without the database it
is a 404. The page asks for `api/pool` instead (CHK-15), which has the checkpoints too.

### SIDE-5
The numbers that the animals go by are rows too. A set of them starts on the hour, more than an hour
after it is added, and counts until the next one, so a change leaves what has happened as it was. Each
set, and each reading, says the lowest version of the page's simulation that it `needs`. A page that
is older reloads itself, and if there is no newer one, stops when that row starts and says so. `needs`
of each site in `crates/tidepool/src/sources.rs` is what new readings need: raise it when the pool starts to live
by something new in them.

A migration adds a set, with only what differs from the last one:

```sql
INSERT INTO rules (place, starts, needs, note, rules)
SELECT place, date_trunc('hour', now(), 'UTC') + interval '2 hours', needs, 'room for more green crabs',
    jsonb_set(rules, '{kinds,crab,room}', '5')
FROM rules WHERE place = 'quonnie' ORDER BY starts DESC LIMIT 1;
```

A place without a set, as all but Quonnie are, goes by the numbers that are built into the page (CHK-8).
`cargo run -p tidepool-sim -- rules --place monterey` prints those of the latest simulation.

When the rules need a newer page, deploy that one first.

### SIDE-6
The page shows the current conditions, each with its place and the time it was measured.

### SIDE-7
Every button of the page can be reached at any size of screen, a phone on its side too, also while an
animal is chosen. The view goes after the chosen animal until it is moved by hand.

### SIDE-8
Any time since the last new moon can be shown, at three speeds or paused. The slider goes by the hour and
the day with the keyboard. Each dot on it, each line of the log, and the news under the title lead to
five minutes before what they are about.

### SIDE-9
Each place has a pool of its own, with its own tide, sky, rock, animals, readings, and rules. Quonnie's
is at `/tidepool/`, Monterey's at `/tidepool/monterey/`, Oahu's at `/tidepool/oahu/`, and Bar Harbor's
at `/tidepool/bar-harbor/`, and each page leads to the others. The times on a page are by the clock of
its place, with the name of its time zone when the visitor's clock shows another time. A change for one
place leaves the pools of the others as they were. The table `places` has the key of each, and
`readings`, `rules`, and `checkpoints` refer to it.

### SIDE-10
The page explains itself: a panel says what the pool follows and how to read the timeline, and the card of
an animal says what its kind is known for, in words from `static/tidepool/kinds.js`, also of one that is
not in the pool at the time shown. A button shows the pool in daylight at any hour, and the browser
remembers it. One panel is open at a time, and on a phone either a panel or the card.
