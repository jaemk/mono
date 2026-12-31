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
at Westerly airport (KWST, from api.weather.gov), the height of the water at Montauk with the predicted
tide (NOAA station 8510560), and the temperature of the water in Wickford Harbor (USGS station
413413071270400, from api.waterdata.usgs.gov). The harbor is shallow and sheltered like the pond, which
has no gauge, and both are warmer than the open sea in summer and colder in winter. When it has measured
none for three hours, the temperature is that at Montauk, and a row says which station it is from when
that is not the place's gauge. For Monterey: weather, water, and tide from Monterey airport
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

### SIDE-11
Since simulation 4 (CHK-9), animals get ready for the winter when the measured water gets cold. The
numbers `numb`, `lively`, and `hardy` of a kind say how many are about: all from `lively` degrees on,
the share `hardy` at `numb` degrees and below, and a smooth curve between the two. Without a measured
temperature all are. What the others do depends on the kind:

| | in the pond | near Bar Harbor |
|---|---|---|
| go out to deeper water | shore crabs, most green and hermit crabs, some shrimp and mummichogs | rock gunnels, lobsters, most green crabs, hermit crabs, and shrimp |
| dig into the sand | oyster drills | |
| gather in crevices | | dogwhelks |
| stay | sea stars | sea stars |

- Those that go do so within a few days, with the tide, the last to come first. No others come until the
  water is warm enough for one more.
- Each oyster drill and dogwhelk has a temperature of its own at which it goes to its spot, and comes out
  when the water is 1.5 degrees warmer than that. In between it doesn't move, eat, or get hungry. An
  oyster drill that is dug in shows no more than the top of its shell or the tip of its siphon.
- For sea stars the numbers say only how many come. One that is in the pool doesn't leave while the water
  is below about 6 degrees.
- The log and the cards say so.

Warm water counts since then too: lumpfish leave the pool at 18 degrees, and come below 16.

What the numbers are from:

- Oyster drills dig in from about 10 degrees down, hardly move below 5, and most are in the sand by then
  (Carriker 1955, Special Scientific Report Fisheries 148).
- Hermit crabs leave the shallows between 10 and 4 degrees (Rebach 1974).
- Green crabs go to deeper water below 10 degrees in an estuary in Maine, and below 8 in most other places
  (Marine Ecology Progress Series 681, 2022; Fishes 5(1):4, 2020).
- Asian shore crabs are fewest in January and February, and those that are left on the shore are small
  (Kraemer et al. 2007). The ones here are full grown.
- Grass shrimp stay. A marsh on Bissel Cove, near Wickford, had about 1,000,000 in March, 13,500 in July,
  and 1,690,000 in October 1970 (NOAA repository 42252, page C-22), so six in ten stay here.
- Mummichogs stay in the pools of a marsh over the winter, resting near the bottom, so most stay here too.
- Sea stars don't go out to deeper water in winter. Surveys of Long Island Sound, twice a year for 22
  years, found them spread over the depths in about the same way each time. Near freezing they hardly
  move, and they eat little until spring (Loosanoff 1961, Fishery Leaflet 520). At 5 degrees they eat
  about half as much as at 20 (MacKenzie 1969).
- Dogwhelks begin to move at 3 degrees and are much faster above 5 (Largen 1967). They stay in groups in
  clefts and pools for four to five months without a meal (Crothers 1985).
- Horseshoe crabs begin to move at 10 to 11 degrees in New Hampshire, about a month before they lay eggs.
  They lay eggs from 13 degrees in Maine and from about 15 in Delaware (all in Schaller et al. 2010). For
  Cape Cod one paper has 12 to 15 and another 15 to 16. Here it is 13, which the harbor reaches in the
  second half of April, and not before May. Most in Rhode Island come in May and June (Gibson and
  Olszewski 2013).
- Of lumpfish kept at 18 degrees for three weeks, 15 in 100 died, and none at 15 (Biology Open 2018).
  Those were larger than the young ones that come here.

- Rock gunnels are rare between the tides in Maine in November, and none are there from December to early
  March (Shorty and Gannon 2013, from Moring 1990 and 1993 and Sawyer 1967). The gauge in Bar Harbor
  measured 10.5 degrees in the first half of November 2025, 8.4 in the second, and 6 in the first half
  of December, so all are gone at 6. Fish are missing from tide pools there from about November through
  April, but for a sculpin now and then (Moring 1990, as a later paper sums it up). The water was at 5.3
  degrees in late April 2026 and at 9 in late May. Some are back on the shore in March, when it is
  still below 3, so the cold of the water is not all there is to it.
- Most young lobsters are low on the shore in Maine from May to November. There are fewer from December
  to April, most likely as the larger of them leave, which are about as large as those that come here
  (Cowan 1999). They avoid water below 5 degrees (Nielsen 2015). Divers at Pemaquid Point found none in
  February, and lobsters came back at 8 to 12 degrees (Ojeda and Dearborn 1990). So all are gone at 5.
- Sand shrimp go out to deeper water in fall and come back in spring as the shallows cool down and warm
  up (Haefner 1979, in Taylor and Collie 2003). At how many degrees isn't said for Maine. For the
  European brown shrimp, which is much like them, it is about 5 near Texel, where far fewer are caught
  in winter (Spaargaren 2000). Here a quarter stay, and half of the others are gone at 5.5.

None of the studies on rock gunnels, lobsters, and sand shrimp counted them in a tide pool by the
temperature of its water. The kinds of Monterey and Oahu have no such numbers, as the water there never
gets cold enough.

### SIDE-12
The page of every pool links one web app manifest (`/tidepool/manifest.webmanifest`: name `Tide pool`,
start url and scope `/tidepool/`, standalone display) with 192px, 512px, and maskable 512px icons, so the
pools can be installed to a home screen or desktop as one app. It opens at Quonnie's, which leads to the
others. There is no service worker.
