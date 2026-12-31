# tidepool-sim

Simulated tide pools in Quonochontaug ("Quonnie") Pond in Charlestown, Rhode Island, in Pacific Grove
on Monterey Bay, California, at Makapuu on Oahu, Hawaii, at Otter Point near Bar Harbor, Maine, and at
Porthleven in Cornwall, England, for the browser and the terminal.

Everyone who looks sees the same animals doing the same things, without a server that moves
them: the pool is computed, minute by minute, from the last checkpoint, the clock, and what was
measured around it each hour.

```
cargo run -rp tidepool-sim                      # who is in the pool now
cargo run -rp tidepool-sim -- log               # what happened in it
cargo run -rp tidepool-sim -- --at 2027-07-04T21:15 log
cargo run -rp tidepool-sim -- --readings FILE   # by the readings in a file, see src/main.rs
cargo run -rp tidepool-sim -- rules             # the numbers the animals go by
cargo run -rp tidepool-sim -- state FILE        # what is in the state of a checkpoint
cargo run -rp tidepool-sim -- --place monterey  # another pool, with any of these
```

## What is real in Quonnie Pond

- The tide in the sea outside, from NOAA's harmonic constituents for Weekapaug Point (station
  8458022). It is within 3 cm of NOAA's hourly predictions for December 2026.
- The sun and the moon over the pond. The light, the lamp at night, and who is out follow them.
- The weather, hour by hour, from Westerly airport. Wind drives waves over the pool the way it blows,
  which sweep the rockweed along. It rains as hard as the airport says. Clouds dim the sun and the moon.
- The temperature of the water, from a gauge in Wickford Harbor, 21 miles northeast, which is about as
  shallow. When that one is silent, it is from Montauk. Cold makes the animals slow, and decides which
  of them come and when horseshoe crabs lay their eggs. Below 10 degrees oyster drills start to dig
  into the sand, and most hermit crabs and crabs go out to deeper water until spring. Sea stars and
  most of the shrimp stay.
- How far the sea stands above or below the tide's prediction, from the gauge at Montauk.
- The rock is granite, as boulders and cobbles on sand, and the animals are ones of southern New
  England: barnacles, blue mussels, anemones, periwinkles, limpets, purple sea urchins, oyster
  drills, sea stars, green crabs, Asian shore crabs, hermit crabs, shrimp, mummichogs, and herring
  gulls. Sea slugs that eat anemones and purple sandpipers come from November to April, and young
  lumpfish in spring and fall, when the water is neither too cold nor too warm for them. Horseshoe
  crabs come in pairs to lay eggs in the sand, at high water around the new and full moons from May to
  early July.

## What is real in Monterey

- The tide, from NOAA's constituents for the gauge in the harbor (station 9413450), within 3.5 cm of its
  hourly predictions for December 2026. Two low waters a day differ by most of a meter, so the sea can
  stay over the pool through the higher one.
- The weather from Monterey airport, and the water and the height of the sea from the gauge.
- The waves, from a buoy over Monterey Canyon, 9 miles north. On this coast it is they that sweep the
  pool, not the wind.
- The rock is a ledge of the granodiorite that Pacific Grove stands on, with its large crystals of
  feldspar, and more pink coralline algae than the pond has.
- The animals are ones of the middle shore there: acorn barnacles, California mussels, aggregating and
  giant green anemones, black turban snails, limpets, lined chitons, purple sea urchins, ochre sea
  stars, striped shore crabs, hermit crabs, shrimp, tidepool sculpins, opalescent sea slugs, and black
  oystercatchers. Red octopuses come in at night and stay for a few days. Hopkins' roses, bright pink
  sea slugs from farther south, come when the water is warm.

## What is real on Oahu

- The tide, from NOAA's constituents for the gauge at Mokuoloe in Kaneohe Bay (station 1612480), within
  2 cm of its hourly predictions for December 2026. It is a small one, about two feet.
- The sun goes by almost overhead, and from late May to mid July in the north.
- The weather from the airfield in Kaneohe Bay, and the water and the height of the sea from the gauge.
- The waves, from a buoy off Mokapu, 7 miles north, where the trade winds raise them most of the year.
- The rock is the basalt of Makapuu, with the pits that urchins and gas bubbles leave in it, and white
  sand of coral and shells.
- The animals and the algae are ones of the shores there: limu kala, cauliflower corals, black nerites,
  opihi, rock-boring and helmet urchins, snakehead cowries, granulated drupes, a'ama crabs, hermit
  crabs, shrimp, zebra blennies, convict tangs, brittle stars, and black sea cucumbers. Snowflake
  morays come by, and ruddy turnstones from November to April. The corals spawn soon after sunrise, two
  and three days after a full moon in spring.

## What is real in Bar Harbor

- The tide, from NOAA's constituents for the gauge there (station 8413320), within 5.5 cm of its hourly
  predictions for December 2026. Its range is up to 4.5 m, so at high water the sea can stand
  deeper over the pool than a person is tall.
- The weather from the airport, and the water and the height of the sea from the gauge. It snows as hard
  as the airport says.
- The waves, from a buoy of the University of Maine 14 miles south, or from one off Monhegan Island
  while that one is silent.
- The rock is the pink granite of Mount Desert Island, which breaks into blocks along straight joints,
  with cobbles at the bottom.
- The animals and the algae are ones of the lower shore there: rockweed, Irish moss, sugar kelp,
  breadcrumb sponges, northern red and brown anemones, barnacles, blue mussels, common and smooth
  periwinkles, dogwhelks, limpets, green sea urchins, sea stars, blood stars, green crabs, hermit crabs,
  shrimp, and rock gunnels. A young lobster comes in on some nights, most often when the water is warm,
  and hides in a hole by day. Lumpfish come from late May to early November, and sea slugs and purple
  sandpipers in the months between. In winter dogwhelks gather in crevices, and all rock gunnels and
  lobsters and most hermit crabs, crabs, and shrimp are in deeper water.

## What is real in Porthleven

- The tide, from constituents fitted to two years of levels from the gauge at Newlyn, 10 miles to the
  west, in meters above chart datum. `tests/newlyn-2026-12.txt` has the hourly levels of December 2026,
  and a test in `src/tide.rs` compares the two. The range is up to about 5 m.
- The weather from Culdrose airfield, 3 miles east, and the height of the sea from the gauge in Newlyn.
- The waves and the temperature of the water, from a buoy a mile and a half off Porthleven, or from one
  off Penzance while that one is silent.
- The rock is slate, whose layers stand on edge and run across the pool in ridges and gullies
  (`Ground::Slate`), with veins of white quartz.
- The animals are those of rock pools in Cornwall: beadlet and snakelocks anemones, purple topshells,
  limpets, dogwhelks, barnacles, mussels, cushion stars, shore crabs, hermit crabs, prawns, shannies,
  rock gobies, and now and then a Cornish sucker, with coral weed, tuning fork weed, and turnstones.
- Beadlet anemones that are close to each other fight now and then, and the smaller one crawls away.
  Snakelocks anemones settle where the water stays, as they can't pull in their tentacles, and a large
  one splits in two now and then. A shanny waits for the tide in a crevice, and feeds on barnacles as it
  comes in. Dogwhelks rest for days after a meal.
- The sea is at 9 to 18 degrees through the year, so all but some of the prawns stay for the winter.
- `spec/side-projects.md` says what each of this is from, and what is a guess.
- It is the same species of crab and nearly the same shrimp as in Quonnie, by the names they have
  there: `Kind::word_in` and `Event::text_in` say "shore crab" and "prawn".

## What is not

- The tide in the pond is worked out from the one outside, as no gauge there has published data.
  The pond fills through the breachway, which makes its tide smaller and later. How slowly it fills
  is set so that the mean range is the 1.8 feet that Rhode Island's South Coast feasibility study
  gives for it, and high water is then about an hour and a half after the sea's.
- The pool itself is made up. Its rim is at about mean sea level, so the sea covers it half of the
  time.
- The buoy is out at sea. Waves are lower and come more from the front by the time they reach rocks.
- Wickford Harbor is not the pond. Until the end of 2026 the water was that of Montauk, which is in
  deeper water: warmer than the pond in winter, and colder in summer.
- At how many degrees each kind gets ready for the winter is from studies, but few of them were done in
  tide pools, and some give months and not degrees. `spec/side-projects.md` says what each is from.
- How often the animals eat, grow, and come and go is made up, within reason. The list of them is
  not a survey of any place.

## A pool

Each pool began on 9 December 2026 (UTC) and goes on for good, with the same rock. A chapter is the time
from the first high water after a new moon to the next one. The page shows one chapter, and works it out
from the state at its start.

Hermit crabs move into the shells that dead snails leave. Crabs shed theirs, fight, and lose
claws. Limpets graze around a spot of their own and clamp down when a crab comes by. Sea stars and
oyster drills take hours over a mussel. Click an animal to read its story, or a line of the log to
see it happen.

The page opens with the chapter so far, sped up. Zoom with the wheel, two fingers, the buttons,
or + and -, out to the whole pool. The picture of the sky looks south, and so does the top of the
screen: the light in the pool comes from where the sun is. The sun button shows the pool in daylight at
night, and the question mark explains the page.

## Checkpoints, readings, and rules

`crates/tidepool` gives the page what it needs to work out some time in a pool
(`GET api/pool?place=&from=&to=`, in unix seconds):

```
{
  "base": { "from": 1799375580, "simulation": 3, "needs": 6, "how": "carried" },
  "checkpoints": [],
  "readings": [{ "from": 1798318800, "needs": 1, "water": 96, "wind": 112, "cloud": 100, "surge": -90, ... }],
  "rules": [{ "from": 1798318800, "needs": 1, "general": { ... }, "kinds": { "weed": { ... }, ... } }]
}
```

A checkpoint says which simulation works out the pool from its minute on, and what the pool goes on
from: `carried` is what it was, `given` is another state, and `fresh` is a new pool. `base` is the one
to start at. Its state is at `api/checkpoints/PLACE/FROM`, and that of a `given` one too. See
`spec/tidepool-checkpoints.md`.

A reading counts from its time on. It is there before then and never changes, so that everyone
works out the same pool. When something is missing in one, the last value holds, except for the
height of the sea, which goes back to the prediction within a day. After 3 days without one, the
average of the season counts. Without any readings, as on a plain
file server, a pool has the weather and the water of an average year.

Rules are the numbers the animals go by: how large they get, how many there is room for, how often
they come and eat, and what the cold does to them. They also count from their time on, so a change
leaves the past alone, and a pool can be worked out again years later. Before the first ones, the
numbers in `src/rules.rs` count: leave those as they are, and add rules on the server.

`needs` is the lowest `VERSION` (`src/simulation.rs`) that can follow the checkpoint, the rules, or the
reading.

## A change to the simulation

What a pool was has to come out the same for good, so what changes gets a number of its own:

1. Add a field for it to `Logic` in `src/simulation.rs`, and have the code of the animals ask for it.
2. Add a row for the next simulation there, and raise `VERSION`, also in `static/tidepool/sim.js`.
3. Add what it comes to in each place to `PINS` in `tests/simulations.rs`. Those of the others stay as
   they are.
4. Deploy it, with a migration that adds a checkpoint for the new simulation 3 hours later.

Other numbers for the animals need no new simulation, only rules. When a simulation gives a number
another meaning, add its first numbers to `Rules::built_in`, and in the same migration a set of rules for
each place that has some, from the hour of the checkpoint or the next one on.
`20261230200000_simulation_4` is an example.

When the pool lives by something new that is measured, raise the site's `needs` in
`crates/tidepool/src/sources.rs`, and readings need the new version from then on. What is only shown needs nothing.

A page that is too old for a row it gets, or finds a simulation or a name that it does not know, reloads
itself once an hour until there is a newer one. It goes on until the time that row starts, and then
stops.

## Another place

1. Add its constituents to `src/tide.rs`, from `https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations/ID/harcon.json?units=metric`,
   with a test against NOAA's predictions.
2. Add it at the end of `PLACES` in `src/place.rs`, its new animals at the end of `KINDS`, and its numbers
   to `Rules::first`. Raise `VERSION`.
3. Draw the new animals, say something about each in `static/tidepool/kinds.js`, and add the place to
   `places.js` and `sim.js`, with an `index.html` of its own. What `ABOUT` in `kinds.js` says of an animal
   has to be true of every place it lives in, but for those that `ELSEWHERE` has another text for.
4. Say who measures there in `SITES` of `crates/tidepool/src/sources.rs`, and add its key to the table
   `places` in a migration.

The other pools have to come out as they did. `tests/simulations.rs` notices when they do not, and needs
pins for the new place.

## How it works

- `src/world/` moves the world a minute at a time, with a file for each group of animals. A whole
  chapter takes about half a second.
- `src/world/state.rs` writes and reads a state, by the number of its format.
- `src/simulation.rs` lists the simulations, and `src/checkpoint.rs` how a pool goes on.
- `src/pose.rs` says where everything is between two minutes.
- `src/pool.rs` goes from checkpoint to checkpoint, and keeps a copy of the world every 6 hours, to go back to.
- `static/tidepool/water.js` draws the rock, the water, and the light in WebGL 2, and `static/tidepool/draw.js` the
  animals on a canvas that it takes as a texture. Those of Monterey are in `coast.js`, those of Oahu
  in `reef.js`, those of Bar Harbor in `maine.js`, and those of Porthleven in `cornwall.js`.

The same moment has to come out the same everywhere, so nothing in there may depend on the
platform: `sin` and the like come from the `libm` crate, and no order comes from a hash map.
`tests/wasm.test.mjs` compares the page's build with the native one, bit by bit.

## Development

```
make test-tidepool            # the page, and that its wasm does the same as the native build
cargo test -p tidepool-sim
make tidepool-wasm            # after a change to the simulation: updates static/tidepool/tidepool.wasm
```

`static/tidepool` is the page, as static files. CI builds the wasm again and fails when it is not the
one in there, so `make tidepool-wasm` uses a fixed compiler (`TIDEPOOL_RUST` in the `Makefile`).
`python3 -m http.server -d static/tidepool` serves the page without checkpoints and readings, and
`crates/tidepool` with them.

The font is [Alegreya Sans](https://github.com/huertatipografica/Alegreya-Sans), under the SIL
Open Font License (`static/tidepool/OFL.txt`).
