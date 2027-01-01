# Herring

The herring run at Gilbert Stuart Stream in North Kingstown, Rhode Island, at `/herring/`. Every
spring alewives and blueback herring come from the sea through the Narrow River, climb the fish
ladder at the old snuff mill, and spawn in Carr Pond. The page shows the stream, the ladder and
the pond as they are now, with the measured temperature and flow of nearby streams, and any day of
the springs since 2018. It is quiet in winter and fills up when the water warms.

## Serving

### HERRING-1
`/herring/` serves the files of `static/herring/`, as the other sites of files are served
(compressed, `no-cache`, `/herring` redirected with a 308), and `GET /herring/api/hours/{year}` the
measurements (HERRING-18). The page asks no other server for anything, and there are no cookies. The
homepage has a card for it, and the integration and live acceptance tests cover it. It needs
`HERRING_ENABLED=true` and `HERRING_DATABASE_URL` for the measurements (`bin/herring-setup.sh`).
Without them, and while the database is away, the files are served and the page shows the days that
it has.

## Measurements

### HERRING-2
Nobody publishes the flow or temperature of the stream itself, so two gauges of the USGS stand
for it, and the page says so:

| What | Gauge | Used as |
|------|-------|---------|
| temperature | 01115170, Moswansicut Stream near North Scituate, which runs out of a pond as this stream does, 23 miles north | as it is |
| flow | 01117350, Chipuxet River at West Kingston, 6 miles southwest, from 9.99 square miles | times 4.81 / 9.99, for the 4.81 square miles above the stream (USGS 01117200, Mattatuxet River near Saunderstown) |

### HERRING-3
They come from `https://api.waterdata.usgs.gov/ogcapi/v1`, the service that replaces
`waterservices.usgs.gov` in February 2027: the collection `daily` with statistic 00003 (the mean,
the only one that is published for the temperature) for the file of HERRING-4, and `continuous` for
the hours of HERRING-18. A value with another unit than degC or ft^3/s, outside -1 to 40 C or 0 to
5000 ft^3/s, or in the future is dropped. The request carries a generic client name and nothing
else about who asks.

### HERRING-4
`static/herring/days.json` has the daily means from 2018-01-01 to a day in December 2026, written by
`bin/herring-days.mjs` and committed. It ends where the hours of HERRING-18 begin and is not written
again after that: the USGS corrects its values for months, and a later copy would change springs
that are over. A day without a value is filled in between its neighbors, and the page does not draw
it as measured.

### HERRING-18
From then on the database `herring` has what was measured, in the table `hours`: a row for each hour
with the latest temperature and flow of the two gauges and the weather of HERRING-5, each with the
time when it was measured. A row is written between 8 minutes and 90 seconds before its hour begins
and is never changed. So all there will ever be for an hour is known when it begins, everybody gets
the same, and an hour of the past comes to the same whenever it is looked at. When a source does not
answer, the server tries again every 45 seconds, and 3 minutes before the hour it writes the row
without what is missing. A reading of a gauge that is over 6 hours old counts as missing. Both
machines do this, and the first row of an hour stays. Hours that were missed are not added later.

`GET /herring/api/hours/{year}` returns the rows of a year (UTC), and the times of the latest
measurements among them. A year that is over can be cached for good. With `?after={hour}`, an hour's
number since 1970, it returns only the rows of later hours. The page fetches the years since 2026. An
hour with nothing measured has what the hour before had. A page that stays open asks for the next
row in the last minute of an hour, with `after` for those that it has. When it can't get one it goes
on with what it has, asks again every 5 minutes, and says how old the latest measurement is.

### HERRING-5
The weather comes from the National Weather Service's station at Quonset (`KOQU`), 6 miles
northeast: cloud cover, rain or snow, and wind. A report that is over 3 hours old when the row is
written counts as missing. The scene shows it for every hour that has it, and a plain sky before
that.

## The run

### HERRING-6
The number of herring that went up each year is the state's count at the ladder (Rhode Island DEM,
Division of Fish and Wildlife):

| Year | Herring | Year | Herring | Year | Herring |
|------|---------|------|---------|------|---------|
| 1998 | 262,315 | 2007 | 36,864 | 2016 | 74,304 |
| 1999 | 259,336 | 2008 | 58,640 | 2017 | 72,664 |
| 2000 | 290,814 | 2009 | 34,835 | 2018 | 86,520 |
| 2001 | 254,948 | 2010 | 110,287 | 2019 | 35,832 |
| 2002 | 152,056 | 2011 | 64,500 | 2020 | 125,196 |
| 2003 | 67,172 | 2012 | 107,901 | 2022 | under 5,000 |
| 2004 | 15,376 | 2013 | 91,240 | 2023 | 4,104 |
| 2005 | 7,776 | 2014 | 102,408 | | |
| 2006 | 21,744 | 2015 | 11,135 | | |

Sources: the Narrow River watershed plan of RIDEM, table 8 (1998 to 2018); the Narrow River
Preservation Association (2019, 2020, 2022); the Atlantic States Marine Fisheries Commission's
review for 2023. No published count was found for 2021 and 2024 to 2026. Those years, and the
coming spring, are shown with 36,000 fish, about the count of 2019, and the page says so. 2022 is
shown with 4,500.

### HERRING-7
When in the year they come is a model, calculated hour by hour from February 1 to June 30 from the
measurements, so that the present spring needs no knowledge of the days to come:

- Warmth is the sum of the daily mean temperatures over 4 C since February 1. The share of the
  year's fish that has reached the foot of the ladder is the normal distribution of the warmth
  with mean 180 and standard deviation 75, and none before March 1.
- Of the fish that wait there, a share of `1 - e^(-0.16 l w q)` goes up each hour. `l`, for
  light: 0.04 at night, rising to 1 in the late afternoon. `w`, for warmth: 0 at 6 C, 1 from
  11 C to 19 C, 0.2 at 24 C. `q`, for the flow of the stream: 0 at 0.8 ft^3/s, 1 from 3 to 30,
  0.15 at 70.
- The temperature of an hour is the day's mean and up to 1.2 C less (at 7 am) or more (at 5 pm).

This is the formula of the springs from 2018 to 2026, which have daily means only. HERRING-19 has the
one for the springs since.

With the measurements of 2018 to 2026 half of the fish are up between April 19 and May 3, the
first hundredth between March 14 and 31, and the last leave the foot of the ladder by the middle
of May. That fits what the state and the association describe: from the middle of March to the
middle of May, most from the middle of April on.

### HERRING-19
A formula belongs to the springs from a year on, until the next one (`FORMULAS` in `run.js`). What a
spring that has begun comes to is not changed by a new formula: one is added for a later year. The
tests have the herring of each day of the springs that are over, and fail when one changes. Only the
state's count of a year can change what is shown of a spring, as it replaces the number that was
assumed.

The formula since 2027 goes by the hours of HERRING-18, and an hour depends only on the hours before
it and its own row:

- Warmth is the sum over the hours since February 1 of what their temperature is over 4 C, divided
  by 24.
- Each hour a twelfth of the fish that the warmth has brought, and that are not there yet, reach the
  foot of the ladder, and none before March 1.
- Light, warmth, and flow do the same as in HERRING-7, with the hour's own temperature and flow.

For the springs of 2018 to 2026 it gives the same days as the first formula to within two, for the
first hundredth, the half, and the last hundredth.

### HERRING-8
Each fish that is drawn on the ladder stands for one fish of the run, at the speed that it would
have. The fish of an hour are the whole number that the model gives (what is left over goes to
the next hour), each with its own moment, size and path, which follow from the year, the hour,
and its number. So the scene is a function of the time, any moment can be shown at once, and it is
the same for everybody. Of the fish that wait at the foot at most 250 are drawn, and the page
gives their number.

### HERRING-9
Most of the grown fish go back down 10 to 35 days after they went up. The young ones leave the
pond from July to November, after rain, in schools of about a hundred; no number is given for
them, as nobody counts them.

## The page

### HERRING-10
The scene is a cut through the stream from the side: the pool at the foot, the dam with the fish
ladder (a sloping metal chute with baffles) and the ramp for eels beside it, and the pond above,
with the mill house behind. The height and speed of the water follow the flow, the light follows
the sun at that place and time, and the trees follow the season: bare, shadbush in bloom in the
second half of April, green, colored, bare. Ice lies on the pond after three days with means
under 1 C.

The ground is cut earth in three strata with stones, the bed of the pond slopes (deepest near
x 1150 of 1600) and the same strata lie under the pool. The foot of the ladder is at x 390, and it
ends at an opening in the dam, through which the fish get into the pond. The sun stays in the
picture all year. The trees are the same ones at every width. At high water the pool rises by 46
units and the pond by 12, the fall over the sill widens to 60 units with spray, foam covers a third
of the pool and the water turns browner; `q` saturates at 160 cubic feet a second. The fish that
wait at the foot are a shoal of at most 250 in three depths (0.55, 0.78 and 1 times the size),
densest near the ladder and thinner to the left, 25% varying in length, holding against the
current, never closer than 0.45 of a length; fewer fish drop the left end first. The house and
trees are reflected in the pond as flat strokes.

### HERRING-11
Others are there in their time, one function of the time each: hooded mergansers on the pond from
November to March, a great blue heron at the pool while herring go up by day, an osprey from
April to September, painted turtles on a log from April to October when the sun is up and the water
over 12 C, and young eels on the ramp on nights from March to June with the water over 7 C.
Tapping one, a herring, the ladder, the ramp, the board, or the house says in a sentence or two
what it is, and each animal that is there has a button for the same. The page says that nobody
reports them and that they are drawn when they are usually there.

### HERRING-12
It opens on the present. A line says how warm the water is, how fast the stream runs, and what
the herring do. Out of season: `The water is 44 F and the stream runs very high. There are no
herring now. The first ones are expected between March 14 and March 31.`, which are the earliest
and latest days on which the first hundredth is up in the springs since 2018 that are over. In
season: how many wait and how many went up today, or that they have gone. These are calculated, so
from 100 on they are rounded to two digits: `about 3,000`. Another time is told in the past tense.
The time is above the scene. Flow is written as cubic feet a second.

Below the line are the controls: `Play the spring` (ochre), `Count them yourself`, the year and
hour, and `Now` only while another time is shown. Out of season, and on a day of this year before
March, the main button reads `Watch last spring` and plays the last spring that is over. Below the
controls are the facts: the weather at Quonset, and the animals. From 1000 px the line and the
facts are on the left and the controls on the right. The line and the facts keep the room for their
longest texts, so that nothing moves while a spring is played. The first screen at 1440x900 and
390x844 holds the scene, the line, and the main button.

Under the scene a strip holds `What is this?` with the buttons and their answer, in a fixed height
so nothing moves. The scene, line and chart are teal; the notes, count chart and sources are dark
teal text on foam (#eef2ea). Year options read `2026 (no count)`, `2022 (under 5,000)`, `2020`. The
page's head has og:title and og:description.

### HERRING-13
Below the scene is the year that is shown: the water's temperature, the stream's flow, and the
herring that went up each day, one above the other on one axis of days. Dragging on it, or the
arrow keys, moves the scene to a day; the hour has its own control. `Play the spring` shows 4 pm
of each day from March 1 to May 31, two days a second. `Now` goes back to the present. The years
from 2018 on can be chosen, and each says whether its number was counted.

### HERRING-14
The counts of HERRING-6 are a chart of their own, with the year that is shown marked.

### HERRING-15
`Count them yourself`: at the top of the ladder the fish cross a white board, as they do where
people count them. The scene shows the board from above, full width between the ladder walls,
with fish about a fifth of its width (dark back, moving tail, soft shadow) several side by side
over moving water lines, and the count as a large number, for one minute at the busiest hour of the
day shown. The visitor presses for each fish, and then sees their count, how many there were, and
what the count comes to for the hour next to the hour's calculated number. Days with less than 30
fish in the busiest hour offer the year's busiest day instead, or that of the last spring when this
year's has not begun. The board is as high as the scene that it covers, or higher where its text
needs the room, and covers nothing below it.

### HERRING-16
Everything the scene shows is also text: the line and facts of HERRING-12 for the time shown, and
the description of the canvas (sun, trees, the rest). The page works from 320 px wide, by keyboard,
and with a screen reader. Reduced motion stills the water and shows the fish in steps. The time
shown is in the address (`#`).

## Tests

### HERRING-17
The model, the counts per hour, the fish's paths, the sun, and the seasons are plain modules
without the page, tested with `node --test` (`make test-herring`, in CI): the number that goes up
in each spring adds up to the year's, the days of HERRING-7, that a moment looks the same however
it is reached, and that a spring under way gives the same as the finished one up to that hour.
The server's tests parse recorded answers of the USGS and the weather service, including broken
ones, and never use the network. Those against the test database check that a row stays as it was
written, that none is written late, and what is written when a source is down. Browser tests open the
present and a spring with the clock and the measurements given, move through the year, count for a
minute, and use a phone's width.
`scene.test.mjs` covers the shoal and the geometry. `tests/live.rs` is `#[ignore]`d: it fetches
the USGS daily and continuous services and NWS KOQU, checks their shape and that the newest
value is under two days old (`cargo test -p herring --test live -- --ignored`).
