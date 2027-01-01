# Fireflies

A meadow in southern Rhode Island on a summer evening, at `/fireflies/`. Each kind of firefly flies and
flashes in its own way, starts at its own time after sunset, and gets slower when it is colder, all as
measured in the field. The visitor watches a flash, finds out which kind it is, and answers it with a
small light held in the grass. Answered at the right moment, the firefly comes closer and lands next
to the light, as males do when a female answers.

## Serving

### FIREFLY-1
`/fireflies/` serves the files of `static/fireflies/`, as the other sites of files are served
(compressed, `no-cache`, `/fireflies` redirected with a 308). No database, no cookies, no settings on
the server, and the page asks no other server for anything. The homepage has a card for it, and the
integration and live acceptance tests cover it. The page is ES modules without a build step.

## The fireflies

### FIREFLY-2
What the page goes by, at the temperatures it was measured at. `static/fireflies/species.js` holds these
numbers with their sources, and nothing else in the page has numbers of its own about a kind.

| Kind | Male's flash | Repeated | Flight | Evening | Season | Female's answer |
|------|--------------|----------|--------|---------|--------|-----------------|
| Big dipper, *Photinus pyralis* | one, yellow, 0.5 s at 70 F | 5.9 s at 73 F | dips and rises while it flashes, which draws a J, 0.3 to 1 m up, higher later | from 20 min before to 11 min after sunset, for 30 to 45 min, a few up to 90 | June to August, most in July | one of 0.50 s, 2.80 s after his at 67 F |
| Little gray, *Photinus marginellus* | one, yellow, 0.30 s at 72 F | 2.9 s at 74 F | short hops, 15 to 50 cm up, in the grass and at the edges, higher after 15 min | from 1 to 23 min after sunset, most 30 min later, few an hour after sunset | June to August | one of 0.21 s, 0.38 s after his at 70 F |
| Double cousin, *Photinus consanguineus* | two quick ones, yellow, 0.20 s each, 0.5 s apart at 74 F | 5.5 s at 78 F | straight, level, and slow, 0.5 to 1.5 m up, rising a little on the second | from 10 min before to 8 min after sunset, most for 20 to 30 min | June and July | one of 0.38 s, 1.31 s after his second at 70 F |
| Ignited, *Photinus ignitus* | one, yellow, very short, 0.16 s at 52 F | 5.1 s at 54 F | straight, level, and slow, 1 to 2 m up | from 35 to 45 min after sunset, for an hour or more | June, into July | one of 0.24 s, 3.06 s after his at 57 F |
| Candle firefly, *Pyractomena angulata* | a flicker, orange, of 0.5 to 1 s | 2 to 4 s | slow, at the edge of the woods, 2 to 5 m up | one to three hours after dark | June | not known to the page |
| Predator, *Photuris* | three to six, green, each brighter than the last | after a short pause | fast, 1 to 4 m up | after dark | June and July | see FIREFLY-6 |

Sources: J. E. Lloyd, *Studies on the Flash Communication System in Photinus Fireflies*, 1966, for all
measurements of the four *Photinus*; R. Joyce, *Firefly Species of Connecticut*, 2026, for the seasons
and the pattern of the predator (*Photuris fairchildi*); the Xerces Society's *State of the Fireflies*
list, 2021, for what has been recorded in Rhode Island (the big dipper, double cousin, ignited, and
candle firefly have, the little gray is likely); NatureServe, after Faust 2017, for the candle firefly.
How many there are of each kind, the height of the candle firefly, and all of the predator's times and
heights are estimates, and the page says so. The big dipper is at the eastern edge of where it is common.

### FIREFLY-3
All times get shorter when it is warmer: a time measured at one temperature is multiplied by
`1.8 ^ (degrees colder / 10)`, in Celsius. 1.8 comes from the kinds that Lloyd measured at two
temperatures (*P. macdermotti* 2.8 s at 62 F and 2.0 s at 73 F, *P. australis* 1.37 s at 62 F and 0.84 s at
77 F). Below 50 F (10 C) none fly. Each male has his own rate, within 8% of the mean, and each interval
varies by about as much as Lloyd's standard deviations.

### FIREFLY-4
A male flies along his path, flashes, and slows or hovers after it for as long as a female of his kind
would take to answer and a little more, then goes on. How many of each kind fly depends on the date
within its season and the minutes after sunset. Sunset is worked out for 41.4 N, 71.6 W on that date.

## Answering

### FIREFLY-5
The visitor's light is in the grass at the front of the meadow. A press lights it for as long as it is
held, at most 1 s. A male that can see it (any that is on the screen) takes it for an answer when it
starts at the right time after his last flash: within 20% or 0.25 s of the time in FIREFLY-2 at the
temperature, whichever is more. He turns to it, comes a third of the way, and flashes again, dimmer the
closer he is. After four answers in a row he lands next to the light and glows. An answer at another
time, or none, and he hovers once more, then loses interest and flies on, and can be called again. Light
that is on while he flashes, or on and off all the time, answers no one.

### FIREFLY-6
Females of the predator imitate the answers of other kinds and eat the males that come. Later in the
evening one of them in the grass sometimes answers a big dipper, a double cousin, or an ignited one
at the right time. He goes to her, and his light goes out. The page tells what happened the first time
the visitor sees it, and that Lloyd found that such a female seldom needs more than ten answers for a
catch (*Science* 187, 1975).

## The page

### FIREFLY-7
The meadow fills the window: the sky from dusk to night by the minutes after sunset, stars, a line of
trees in two layers (leafy crowns and white pines, bare branches in winter), mist where the meadow
begins, eleven rows of grass in front that move a little, with timothy, redtop, and Queen Anne's lace in
the nearest, and the lights, drawn on a canvas. A
flash lights the air and the grass around it, a third of the halo in front of the next row. Each light
leaves a faint line behind it for two seconds. Everything but the lights is dark and quiet, and yellow
on the page is only ever light. The view can be moved to the sides, with a finger, the mouse, or the
arrow keys. The followed firefly and the visitor's light stay between the header and the tray, 30 px
from both.

### FIREFLY-8
The page has to be clear at once to someone who has never thought about fireflies. It opens on a night
at the end of June, 15 minutes after sunset, with a line at the top that says where and when this is, and
one at the bottom that says what to do next, one step at a time:

1. `Press a flash to follow that firefly.` Pressing near a light (within 40 px, also up to 2 s after it
   went out) chooses the male. He gets a thin ring, and his flashes leave a trail in the air for ten
   seconds, as in a photograph with a long exposure. Until the visitor has followed one, a ring on a
   male well inside the screen shows for two seconds as a hint.
2. The panel for the one that is followed shows his flashes on a strip of the last 12 seconds, as they
   happen, and asks `Which kind is he?`, with the kinds that fly on this date, each with its own strip in
   motion and a short description, in up to four columns (three when there are more), and `I don't know`
   as quiet text beside the question. A right choice names him, says what gives him away, and tells what
   to do next. A wrong one says what is different, such as `The little gray flashes every 3 seconds. This
   one waits 6.`, and asks again. Until he is named there is no light of the visitor's on the screen and
   no You lane in the strip.
3. `Now answer him.` The strip, with the visitor's own lane, shows where a female's answer would come, as
   a gap to fill with `answer here`, for the first three answers, then without the mark. The button
   `Answer`, the space bar, and a touch on the grass all light the light at once. While he has an answer,
   a press on the grass only lights the light and does not pick another male. After each press the page
   says `Too early`, `Too late`, by how much, or that he turned.
4. When he lands, the flashes since the first answer are drawn once more in the meadow, fading in over
   0.6 s, with a small light for each answer, and the view moves to show all of it. `Keep this picture`
   saves it as a PNG with the grass, and `Follow another one` goes on. Focus moves to these buttons.

The visitor's light is labeled `your light` until the first landing. All of it is optional: the page can
also just be watched, with the panels closed. On a phone the header is one row of icon buttons (44 px)
and the evening, and the panel is at most half of the screen and scrolls.

### FIREFLY-9
`Field notes` lists the six kinds with what the visitor has done with each (`Not seen yet`, `Seen`,
`Seen and named`, `Seen, named, and called over`, the last once one has landed), a drawing of its path
and flashes with the ground at the same height in each, what is known about it, and the sources. It is kept in
`localStorage`, and storage that throws loses only this.

### FIREFLY-10
The evening can be changed: the date (a year in a strip that shows the season of each kind), the minutes
after sunset (from 20 before to 180 after), and the temperature (45 to 90 F). The effect is seen at
once. Moving the date sets the temperature to what is usual for the month (72 F when it moves into the
season from outside). Settings list the kinds that fly on the date, and say so when none do. `Later` and
`Tonight` are equal buttons, each with a second line. Time goes on at its real speed, and `Later` moves on
to the time when the next kind starts.

### FIREFLY-11
`Tonight` sets the date to today in Rhode Island (`America/New_York`), the day when it is pressed. In the season it takes the air temperature and sky that tidepool has
for Westerly airport (`/tidepool/api/inputs`, on this same server), and says so. Out of the season
the meadow is empty, with snow when it is below freezing there, and the page says where the
fireflies are: as larvae in the soil and under bark. Without an answer from tidepool it uses what is
usual for the month.

### FIREFLY-12
`Sound` is off at first and turns on crickets, quiet and slower when it is colder, made by the page.

### FIREFLY-13
A note at the end of the field notes says what helps real fireflies (lights out, long grass, leaves left
where they are), and that a flashlight disturbs them, so that this is best tried here.

### FIREFLY-14
It works from 320 px wide, on a phone held either way, and by keyboard, where Tab goes through those that
fly now by kind. A screen reader hears what is followed, the time between his flashes, and what an
answer did. With reduced motion the grass and the view are still. Nothing on the page flashes over
more than a small part of the screen. It draws 60 frames a second on a phone of the last five years,
draws with fewer pixels when half of the last 50 frames took longer than 26 ms and that helps, and rests
when it is not in view.

## Tests

### FIREFLY-15
Tests with `node --test`: the light of each kind over time at the measured temperature gives the numbers
of FIREFLY-2, and at others those of FIREFLY-3; who flies when; sunset against published times; the
answers of FIREFLY-5 at both edges of the window; the predator; and that a male who is answered lands in
a bounded time. Browser tests, with a fixed date, time, and random numbers, follow a firefly, name it
wrongly and rightly, call it over with the space bar and by touch, change the date and the temperature,
and look at tonight in December and in July, at a phone's width as well. A frame is held to a number of
pictures and of pixels to copy, and not to a time, which depends on the machine.
