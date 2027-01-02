# Tidepool

Simulated tide pools in Quonochontaug Pond, Rhode Island, in Monterey, California, on Oahu, Hawaii,
near Bar Harbor, Maine, and in Porthleven, Cornwall (SIDE-13), the same for everyone who looks. Their
tides are worked out from NOAA's for the sea there, or from what the gauge in Newlyn measured, and they
have the weather and the water that were measured nearby. The page
(`static/tidepool`) works all of it out by itself, with the simulation in `crates/tidepool-sim` as wasm.
`crates/tidepool` serves it and what it goes by, which is in its own database (`TIDEPOOL_DATABASE_URL`,
migrations in `migrations/tidepool`), used only when `TIDEPOOL_ENABLED=true`. Without it the page shows
other pools in average weather. How the pools go on over the new moon, and how to change the simulation,
is in [tidepool-checkpoints.md](tidepool-checkpoints.md).

### SIDE-1
`/tidepool/` serves the page, compressed. The same path without the last slash redirects (308) there,
as the page names its files relative to it. Where the pools have a host of their own, they are there
instead (SIDE-16).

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
is at `/tidepool/`, Monterey's at `/tidepool/monterey/`, Oahu's at `/tidepool/oahu/`, Bar Harbor's
at `/tidepool/bar-harbor/`, and Porthleven's at `/tidepool/porthleven/` (without `/tidepool` on their own
host, SIDE-16), and each page leads to the others. The times on a page are by the clock of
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
The page of every pool links one web app manifest (`manifest.webmanifest`: name `Tide pool`, standalone
display) with 192px, 512px, and maskable 512px icons, so the pools can be installed to a home screen or
desktop as one app. Its start url, scope, and icons are relative to it, so it is right at `/tidepool/` and
on a host of their own (SIDE-16). It opens at Quonnie's, which leads to the others. There is no service
worker.

### SIDE-13
The pool in Porthleven is in the wide shelf of slate northwest of the harbor, on the middle of a shore
that is open to the swell of the Atlantic. What is measured there comes from others than in America:

| | Where | From |
|---|---|---|
| weather | Culdrose airfield (EGDR), 3 miles east of it | the airfield's reports, from aviationweather.gov |
| sea | the gauge in Newlyn (E72224), 10 miles west | the Environment Agency, environment.data.gov.uk |
| waves, water | the buoy off Porthleven (107), a mile and a half out | the regional coastal monitoring programmes, coastalmonitoring.org |

- When the buoy has measured none for three hours, both are from the one off Penzance (75), and the row
  says so.
- The airfield's reports have codes in place of words. The sky of a reading is in the same words as at the
  other places (`Light Rain`, `Mostly Cloudy`), as the page goes by those. The humidity is worked out from
  the dew point.
- Nobody gives away a prediction of the tide there. `predicted` is the tide of the simulation, which was
  worked out from the levels that were measured in Newlyn in 2015 and 2016. Its zero is chart datum, the
  lowest that the tide gets, and not mean lower low water. Mean sea level is 3.28 m above it, with 4 mm a
  year added for how much the sea has risen since.
- The gauge measures every 15 minutes. The last three are taken together.

### SIDE-14
The coastal monitoring programmes ask for these, and the site keeps to them:

- A key is for one domain, which the `Referer` of each request names. `TIDEPOOL_EARTH_CCO_KEY` is the one for
  `https://tidepools.earth/`, where the pools are (SIDE-16), and `TIDEPOOL_CCO_KEY` the one from before for
  `https://kominick.com/`. The first that is set is used. When they refuse it (401 or 403) the server logs an
  error and asks with the other one, so that no hour is without waves while the keys change.
- A key goes out in the header `X-API-Key`, never in a url, a log line, or an error. Without one nothing is
  asked, and the pool has no waves and no water temperature.
- They measure every 30 minutes. A buoy is asked at most once in 30 minutes, however many visitors and
  servers there are and however often a reading is tried. The table `asked` has the time and the answer of
  the last request for each buoy, and a server asks only when it was the one to write the time there. The
  others take the answer from the table. The buoy off Penzance is asked only when the other one is silent.
- After a 503 nothing is asked for an hour, and after a 429 for as long as `Retry-After` says, at least a
  minute. After a 401 or 403 to the last key nothing is asked for a day. That is in the table too, in the row
  `cco` for all buoys together. Once there is another key, deleting that row ends the pause.
- No redirect is followed with the key.
- Every page that shows their data has their own words, with a link to the licence at
  `https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/`: "Real time data displayed on
  this page are from the National Network of Regional Coastal Monitoring Programmes, made freely available
  under the terms of the Open Government Licence. Please note that data are not quality-controlled in
  real-time." On the pool's page it is under the timeline, in sight at all times, also on a phone and with a
  panel open. The Environment Agency, which has the same licence, is credited under the readings, in the
  panel "Conditions": "This uses Environment Agency flood and river level data from the real-time data API
  (Beta)".
- No logos, and nothing that looks as if they had a part in the page.

What they send is not checked in advance, so the server checks it: the time of a record (`date`, in GMT),
which can be days old when a buoy has stopped, and whether a value could be right. The height of the waves
is dropped at more than 25 m, and the temperature below -2 or above 30 degrees. `9999` and an empty value
stand for nothing. `QCflag` is empty until their check once a month. When it is there, 1, 6, and 7 drop the
waves, 3 their direction, 8 the temperature, and 9 all of it.

### SIDE-15
The animals of the Porthleven pool. From other pools: barnacles, mussels, limpets, dogwhelks, shore crabs,
hermit crabs, prawns, breadcrumb sponges, kelp, and turnstones, some of which have another name or another
text there (green crabs are shore crabs, and have always lived there). New ones:

| Kind | Size | What it does |
|------|------|--------------|
| coral weed | tufts of 50 to 110 mm | pink, stiff, and jointed. It covers much of the pool below the waterline |
| tuning fork weed | 100 to 200 mm | yellow brown, and forks again and again |
| beadlet anemone | 14 to 45 mm | red, with a ring of blue beads. Out of the water it is a blob of jelly. It lives on what the waves bring. It moves to another spot every few days, and may fight one that it meets there. The smaller one crawls away |
| snakelocks anemone | 70 to 160 mm across | green with purple tips. It can hardly pull its tentacles in, so it lives where the pool stays full, and where the sun gets to. In spring a large one may split in two |
| purple topshell | 12 to 22 mm | a snail with purple stripes, which grazes on the film on the rock |
| cushion star | 18 to 45 mm | five short arms. It hides by day, and comes out at night to eat crumbs and film |
| shanny | 40 to 90 mm | a fish without scales that comes out with the tide to eat barnacles, and is back in its crevice soon after high water. It can wait out of the water under wet weed |
| rock goby | 40 to 90 mm | a dark fish that sits on the bottom and keeps to its pool for months |
| Cornish sucker | 35 to 65 mm | a flat fish with two blue spots, which clings to the underside of stones and dashes out for food. One comes in about three months |

What this is from (the pages of the Marine Life Information Network, marlin.ac.uk, where nothing else is
named):

- Which kinds live there: the biotope "Bifurcaria bifurcata in shallow eulittoral rockpools" of the JNCC,
  for exposed shores in the southwest. It has coral weed, tuning fork weed, beadlet and snakelocks
  anemones, purple topshells, limpets, and kelp. The others are in rock pools there by their own pages.
- Shannies feed while the tide comes in and at high water, hardly while it goes out, and go to their
  shelter while there is still water. They eat barnacles, limpets, and algae (Faria and Almada 2008). Most
  of it is by day (FishBase). At about 8 cm they change their food and leave the pools for crevices farther
  down (Monteiro et al. 2005), so there are only young ones here. They eat no prawns or crabs.
- Rock gobies stay in one pool for two to three months, and none were found in another one, in a study that
  marked 530 fish near Lisbon. They eat mostly amphipods and copepods, which are too small to be drawn. Only
  a prawn of less than 0.4 of its own length is taken.
- Cornish suckers spend three quarters of the time in their shelter, and dash out and back to feed
  (Goncalves et al. 1998). They live near the low tide mark, at most 1.3 m over chart datum, and the pool is
  2 m farther up, so they are rare here.
- Beadlet anemones have a base of 1 to 51 mm on Anglesey, 15 on average, and there are about 8 in a square
  meter (Peck 2024). They wait for dead or broken animals, and small ones (Davenport et al. 2011). The one
  that loses a fight draws back by 2 to 3 cm in a few minutes.
- Beadlets in pools wander. Of 72 in three pools in Brittany, 21 to 64 of 100 were in another square of
  20 cm a day later, and in crevices only 2 (Bergmann and Haenel 2021). A number had just been sewn onto
  them and fewer moved each day, so it is the lower end here: a move of 8 to 20 cm about once in three
  days. They fight unrelated ones, and never those of their own clone (Turner et al. 2003, of which only
  parts could be read). 57 of 100 fight here when they end up by another one, which is a share of attacks
  that is named there. That comes to a fight in about 8 days.
- Snakelocks anemones split lengthwise, and pairs are often seen in spring (glaucus.org.uk). So they
  split from February to May, most large ones once a year, which is a guess. Their main food is
  amphipods (Chintiroglou and Koukouras 1992), so each catches a prawn only about once in five days.
- Of the purple topshells only a few move at any time, mostly under water.
- Cushion stars come out at night and graze on the film on the rock. Young ones are male.
- Dogwhelks take 2 to 4 days over a mussel, rest for 7 to 9 tides after one, and for 2 to 4 after
  barnacles, which they like better.
- Shore crabs on the shore are up to 59 mm wide, 12 on average (Peck 2024). A small one opens only small
  shells.
- Barnacles are 5 to 11 mm, as *Chthamalus* is the common one there. Each one stands for many, so a
  dogwhelk eats fewer than the 10 a week that were counted at 15 degrees.
- Limpets are up to 60 mm, and most of those here are 18 to 42.
- Turnstones eat amphipods, periwinkles, and barnacles (Whitfield 1985), and winter there.
- Rockpool prawns stay in the pools all winter in South Wales (Rodriguez and Naylor 1972), and hardly any
  leave at Plymouth (Forster 1951), where the sea gets as cold as here or colder. Farther north they do
  leave.

The sea is at 9 to 10 degrees in late winter and at 16 to 18 in late summer, so none of the animals there
have numbers for the winter (SIDE-11).

How many there are of each. The pool is about a square meter. The JNCC has a typical abundance for the
kinds in this biotope and in the wider one of coralline pools, in letters that stand for a density
(SACFOR, by the size of the animal). No count of a pool near Porthleven was found.

| Kind | Here, from start to most | What is known, in a square meter |
|------|--------------------------|----------------------------------|
| coral weed | 20 tufts | abundant: 20 to 39% of the rock. It is about 10% here, as more would hide the pool |
| tuning fork weed | 6 | common: 10 to 19%, as here |
| purple topshell | 7 to 9 | frequent: 1 to 9 |
| limpet | 7 to 9 | frequent: 1 to 9 of those under 3 cm, fewer larger ones |
| beadlet anemone | 5 to 8 | 8.2 on Anglesey (Peck 2024). Occasional in the JNCC's pools, fewer than 1 |
| snakelocks anemone | 3 to 5 | 1.8 and 3.2 on a shore in Pembrokeshire, about 50 on one in Devon (glaucus.org.uk). Occasional in the JNCC's pools, fewer than 1 |
| dogwhelk | 2 to 3 | occasional: fewer than 1. More where there are barnacles |
| mussel | 6 to 9 | occasional: fewer than 1. In clumps where there are any |
| shore crab | 1 to 2 | 0.23 on Anglesey (Peck 2024), up to 12 |
| hermit crab | 4 to 7 | up to 80 on average in one pool in South Wales (a thesis at Swansea, 1988) |
| cushion star | 2 to 4 | 0.2 to 40 in Lough Hyne in Ireland |
| prawn, shanny, rock goby | 7 to 12, 2 to 5, 1 to 2 | nothing found for pools in Britain |

How often each kind comes is a guess, but matters little: most kinds are at the most that there is room
for. What is known to eat shannies are cod, otters, and birds. Here it is the gull. Not found: whether
gobies are out by day or by night, and how many prawns a snakelocks catches. Tuning fork weed and kelp get
longer than they are drawn, and would hide the pool.

### SIDE-16
With `TIDEPOOL_ORIGIN` the pools have a host of their own, where none of the other sites are. In production
it is `https://tidepools.earth`: Quonnie Pond is at `/`, the others at `/monterey/`, `/oahu/`,
`/bar-harbor/`, and `/porthleven/`, and the api at `/api/`. The host with `www.` in front redirects (308) to
the same page without it. Without the setting the pools are only at `/tidepool/`.

On the other hosts, `/tidepool` and all below it then redirect (308) to the same page there, with the query.
Only `/tidepool/api/` still answers as before, for pages that were open during the move and for
fireflies (`spec/fireflies.md`), which asks for the weather at Westerly.

### SIDE-17
On the page of every pool a button under the title box collapses it, and one over the timeline collapses
that, each on its own, to leave more of the pool to see. The title box then has only the name of the pool,
and a line that the pool is out of date when it is. The timeline has only the time that is shown, the way
back to now during a replay, and in Porthleven the credit (SIDE-14). The same buttons bring them back, and
the browser remembers both.
