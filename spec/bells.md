# Bells

Change ringing at `/bells/`: church bells rung full circle in changing orders, heard, seen, and
rung by the visitor. On New Year's Eve the page rings the old year out and the new year in by
the visitor's own clock. Everything runs in the browser; the server only serves the files.

## Words used here

| Word | Meaning |
|------|---------|
| row | every bell striking once, in some order |
| place | a position in a row, 1st to last |
| change | the step from one row to the next |
| rounds | the row from the highest bell to the lowest: `123456` |
| treble, tenor | the highest bell (1), the lowest bell (the last) |
| cover | the tenor ringing last in every row while the others change |
| handstroke, backstroke | the two strokes of a bell, taken in turn by row: odd rows are handstrokes |
| whole pull | a handstroke row and the backstroke row after it |
| lead | the part of a method that repeats, from one lead of the treble to the next |
| plain course | leads without calls until the bells are back in rounds |
| bob, single | calls that alter the last change of a lead |
| extent | every possible row once |
| true | no row comes twice |

## Serving

### BELLS-1
`/bells/` serves the files of `static/bells/`, as the other sites of files are served
(compressed, `no-cache`, `/bells` redirected with a 308). No database, no cookies, no settings
on the server, and the page asks no other server for anything: fonts and scripts are its own.

### BELLS-2
The homepage has a card for it, and the integration and live acceptance tests cover it like the
other sites of files.

## Methods

### BELLS-3
A method is a name, the number of bells that change, and its place notation: `-` is a change
where every pair swaps, digits are the places where bells stay (`0` is 10th, `E` 11th, `T`
12th), `.` separates changes, `,` separates parts, `+` before a part takes it as written, and
`&` before a part takes it and then backwards without repeating its last change. External
places left out are not added: the notation has to name them.

### BELLS-4
The page offers these. A plain course of each is true, comes back to rounds after the changes
given, and has the lead head given after its first lead:

| Method | Bells | Notation | Changes | First lead head |
|--------|-------|----------|---------|-----------------|
| Plain Hunt on five | 5 | `5.1` | 10 | |
| Plain Bob Doubles | 5 | `&5.1.5.1.5,125` | 40 | `13524` |
| Grandsire Doubles | 5 | `3,&1.5.1.5.1` | 30 | `12534` |
| Stedman Doubles | 5 | `3.1.5.3.1.3.1.3.5.1.3.1` | 60 | `53412` |
| Plain Hunt on six | 6 | `-16` | 12 | |
| Plain Bob Minor | 6 | `&-16-16-16,12` | 60 | `135264` |
| Kent Treble Bob Minor | 6 | `&34-34.16-12-16-12-16,16` | 120 | `142635` |
| Oxford Treble Bob Minor | 6 | `&-34-16-12-16-12-16,16` | 120 | `142635` |
| St Clement's College Bob Minor | 6 | `&-16-36-36,12` | 60 | `142635` |
| Double Oxford Bob Minor | 6 | `&-14-36-56,12` | 60 | `142635` |
| Cambridge Surprise Minor | 6 | `&-36-14-12-36-14-56,12` | 120 | `156342` |
| Plain Bob Triples | 7 | `&7.1.7.1.7.1.7,127` | 84 | `1352746` |
| Grandsire Triples | 7 | `3,&1.7.1.7.1.7.1` | 70 | `1253746` |
| Stedman Triples | 7 | `3.1.7.3.1.3.1.3.7.1.3.1` | 84 | `6347251` |
| Plain Bob Major | 8 | `&-18-18-18-18,12` | 112 | `13527486` |
| Cambridge Surprise Major | 8 | `&-38-14-1258-36-14-58-16-78,12` | 224 | `15738264` |

An odd number of changing bells is rung with one bell more, the cover.

### BELLS-5
Two methods can be rung to their extent, by a call at the end of each lead (`p` plain, `b` bob,
`s` single), which replaces the lead's last change:

| Method | Changes | Plain, bob, single | Calls |
|--------|---------|--------------------|-------|
| Plain Bob Doubles | 120 | `125`, `145`, none | `pppb` three times |
| Plain Bob Minor | 720 | `12`, `14`, `1234` | `bpppbbpppp` three times with the last `p` an `s`, all of it twice |

Each extent has every row exactly once and ends in rounds. The calling of the 720 never alters
the work of the tenor.

### BELLS-6
`Your own` takes a number of bells from 3 to 8 and a notation. Notation that cannot be read is
refused with the reason and the place in the text: an unknown character, a place higher than
the number of bells, places out of order, an odd number of bells left to swap between two
places, an empty part. A course that repeats a row before it comes back to rounds is not true:
the page says so, with the first repeated row and both of its positions, and rings it all the
same. A course is followed for at most 5040 changes.

## Ringing

### BELLS-7
A touch is rung as a tower would: `Look to`, `Treble's going`, `She's gone`, two whole pulls of
rounds, the changes, two whole pulls of rounds, and the bells stand. The conductor's calls show
as text while they are made: `Go <method>` during the whole pull before the first change, `Bob`
and `Single` during the whole pull before the change they alter, `That's all` when the changes
come back to rounds, `Stand` during the last whole pull. The changes start at a handstroke.

### BELLS-8
Blows are evenly spaced, with a pause of one blow before each handstroke row: a whole pull on
`n` bells takes `2n + 1` spaces. The speed is the length of a whole pull: 3.9 s unless changed,
between 3 and 8 s. A new speed starts with the next whole pull that is not yet handed to the
audio clock.

### BELLS-9
The visitor picks the method, how much of it (`Plain course`, or `Every order` where BELLS-5
has it), the speed, and the bell to follow. Picking another method or length while the bells
ring makes them stop. The choices are kept in the address (`#`), so a link opens the same
ringing. An address that cannot be read opens the defaults: Plain Bob Minor, plain course,
following bell 2.

### BELLS-10
Blows are timed by the audio clock, handed over ahead of time: 1.5 s ahead while the page shows
(2.5 s when the visitor rings a bell, to say in time when to pull) and 75 s ahead while it is hidden, as browsers slow the timers of hidden pages. Stopping, or any
change, takes back what was handed over and not yet struck. The picture follows the audio
clock, allowing for the delay of the output where the browser reports it. Without sound (BELLS-13)
it follows the same plan.

## Sound

### BELLS-11
The bells are computed, not recorded. A bell is a sum of partials that die away at their own
rates, each split into a close pair so that it beats slowly, with a short knock at the start.
Frequencies are given relative to the prime:

| Partial | Ratio | Loudness | Falls to 1/e in (tenor) |
|---------|-------|----------|-------------------------|
| hum | 0.5 | 0.25 | 4 s |
| prime | 1 | 0.32 | 1.8 s |
| tierce | 1.2 | 0.58 | 1.3 s |
| quint | 1.5 | 0.15 | 0.7 s |
| nominal | 2 | 1 | 0.75 s |
| superquint | 3 | 0.8 | 0.42 s |
| octave nominal | 4.17 | 0.58 | 0.26 s |
| higher | 5.43, 6.8, 8.21 | 0.36, 0.24, 0.15 | 0.16, 0.095, 0.06 s |

Smaller bells die away faster, by the square root of the ratio of their pitch to the tenor's.
The partials die away fast enough that, in rounds and changes, each blow stands out from what
still sounds: in half-muffled rounds and changes the first 50 ms of every blow are louder than
the 50 ms before it (at least 4 dB on average for open blows, 3 dB for muffled ones), and the
peak stays below -3 dB before the limiter. The tenor's prime is
329.6 Hz (E); the others are tuned above it to a major scale in just intonation (1, 9/8, 5/4,
4/3, 3/2, 5/3, 15/8, 2), so that rounds is the scale coming down. Fewer bells are the lowest
ones of the eight.

### BELLS-12
A bell that strikes again fades its last blow out over 0.1 s, as the clapper of a bell rung full
circle rests on it. A muffled blow is quieter (about half), without the knock and the highest
partials. Half-muffled ringing muffles the backstrokes. A light reverb, computed as well, puts
the bells in a tower. The sum never clips.

### BELLS-13
Sound starts with a press of a button, as browsers ask for that. `Sound` turns it off and on
without stopping the ringing. On an iPhone it sounds while the phone is set to silent, where the
browser offers that. A browser that does not start the sound leaves the page usable.

## The picture

### BELLS-14
The tower cut open: at the top the belfry with the bells on their wheels, under it the beam that
the ropes come through, with the number of each bell, and below that the ringing chamber with a
rope for each. The windows show the sky of the hour, and in the evening and at night a lamp lights
the chamber. A bell turns full circle, from mouth up to mouth up, with its clapper crossing and
meeting it at the blow, and its rope moves with it. Between blows the bell stands at its balance
and the rope hangs still. Each stroke starts with a pull, 0.7 s before the blow whatever the speed
of the ringing, and the bell and the rope move from that moment on, so the ropes are pulled in the
order that the bells strike in. The blow comes when the bell is three quarters round, and about
half a second later it stands again. The angle follows `4 atan(e^(w t))`, a pendulum that swings
through and rises to its balance, taken from where a pull has set it moving. A stroke that starts
before the last one has come to rest goes on from where the bell is.

The sally (the woollen grip) hangs from the wheel, so its height follows the rope winding on and
off a wheel of 0.4 m radius: at handstroke it dips about 0.2 m as the bell comes off its balance,
then rises about 2 m as the rope winds on; at backstroke the same curve is run back, and the sally
comes down to the ringer's hands. The highest sally stays below the number plates.

The bells and ropes are evenly spaced, with the numbers increasing left to right. On a wide screen
the ropes stand on a half circle that is open toward the viewer: the first and the last in front,
the middle ones at the back. They are not under the board and not cut off at the right edge.

### BELLS-15
Beside the chamber the rows run down the page as numbers, with the row being struck marked, the
bell that strikes marked in it, a red line through the treble, and a blue line through the bell
that is followed, if that is not the treble. The next rows show ahead of time. Lead ends are ruled off. While the bells
stand, it shows the start of the chosen method. The columns are headed `1st`, `2nd`, and so on, the
order that the bells strike in, and a key says which line is whose. The notes under the page
explain the lines with the first six rows of Plain Bob Minor and bell 2.

### BELLS-16
A board hung from the beam, like the painted ones that record long performances in towers, names what
is being rung and how far it is. When a touch ends it keeps the record: the day, the method, the
number of changes, the time it took, and which bell the visitor rang. When the ringing of a real
New Year's Eve is over it says `On Thursday, December 31, 2026, the old year was rung out with
720 changes of Plain Bob Minor. The new year was rung in at midnight.` (the date from the clock);
`Hear how the year ends` leaves none.

### BELLS-17
With reduced motion asked for, the ropes hold still and mark each blow by a change of their
number plate, and the rows step instead of gliding. The bar of BELLS-18 still fills, as it says
when to pull. The page works from 320 px wide, by
keyboard, and with a screen reader: what is being rung, the calls, and the results are text.
Rows are not read out.

### BELLS-26
The picture is drawn at the screen's rate while bells ring and for 6 s after something changed, so
that the bells come to rest. After that it is drawn twice a second, as nothing in it moves.

### BELLS-27
Nothing moves while the page loads: `index.html` holds the controls and the board as they are for the defaults (BELLS-9),
with a plate for each of the six bells, and the script only changes them for other choices.

## Ringing a bell yourself

### BELLS-18
`Ring bell 2 yourself` (the bell that is followed) takes that bell from the page. The visitor has
its rope in hand by holding the space bar, the large button, or the rope itself, and the bell and
its rope do what the hand does:

| Hand | Rope | Bell |
|------|------|------|
| holds | the sally is down, in the hand | stands at its handstroke balance |
| lets go | goes up | swings over (handstroke) and strikes |
| is off the rope | the sally is up | stands at its backstroke balance |
| presses | comes down | swings back (backstroke) and strikes |

`Ring` waits until the visitor takes hold of the rope, and then the calls of BELLS-7 start: the
first blow is a handstroke, so it comes from letting go. Letting go before the first pull is due,
or taking hold again, moves nothing.

The rope moves at once and the bell sounds 0.7 s after it (BELLS-14), like every other bell. The
time of a pull is the time of what is heard and seen when it is made, so a delay of the sound that
the browser reports does not make a blow late. A bell that has been pulled and has not struck yet
takes no other pull. So a short tap is one pull, and a visitor can also ring by tapping once for each blow.

Every pull rings the bell. It counts for the nearest blow of that bell if its own blow is less than
half a row away and the other has no pull yet; otherwise it is an extra blow, out of place. A blow
without a pull is missed, and the bell goes on standing.

The button says what to do next, `Press and hold` until the rope is in hand and then `Let go` or
`Pull`, and a bar in it fills during the second before the pull is due and is full at that moment.
On the rope a ring closes round the hand's place at the same pace. On a wide screen the button
stands in the tower beside the ropes; under 1000 px it is fixed at the bottom with `Stop` beside
it, with room left below the page. The results of BELLS-19 show in the panel of the rows (under it
on a phone), in view while ringing. On a phone the rows have height for about nine rows, taken from
the chamber. The notes under the page explain how to ring.

### BELLS-19
Each blow that counts is measured against its even place and shown early or late on the rows. The
page says how early or late the blows are on average and how much they vary (standard deviation),
as two numbers, because a delay of the device's sound or keys that the browser does not report goes
into the first one only, and how many were missed. Rounds count. Both numbers need at least 4
blows.

### BELLS-20
The place that the bell strikes in next shows large (once the blow of the followed bell in a
row is due, that of the next row), as `3rds place`: `Lead`, `2nds`, `3rds`,
`4ths`, `5ths`, `6ths`, `7ths`, `8ths`.

## New Year's Eve

### BELLS-21
On December 31, by the visitor's clock:

| When | What |
|------|------|
| 11:35:43 pm | `Look to`, `Treble's going`, `She's gone` |
| 11:35:47 pm | ten whole pulls of rounds, half-muffled |
| 11:36:26 pm | 720 Plain Bob Minor, half-muffled, 23 min 24 s |
| 11:59:50 pm | the bells stand |
| midnight | the tenor strikes twelve, open, every 4 s |
| 12:01:00 am | open: eight whole pulls of rounds, a plain course of Cambridge Surprise Minor, four whole pulls of rounds, a plain course of Plain Bob Minor, eight whole pulls of rounds, and the bells stand |

While the tenor strikes, the number of the new year stands large on a night sky where the rows
were.

The times follow from midnight and a whole pull of 3.9 s. A page opened in between joins where
the ringing is. Midnight is the visitor's own, from the local date, so a change of the clock's
offset that night moves nothing else.

### BELLS-22
On December 31 before the ringing the page says when it starts and offers `Wait for the
ringing`, which readies the sound and keeps the screen on where the browser allows it. While the
ringing is on, the button is `Join the ringing`. Other ringing is stopped when it starts only if
the visitor chose to wait for it. The line and its button are at the top of the controls, on the
first screen, on December 31 and while the ringing around midnight goes on (it then says what is
being rung). A waiting page starts the ringing when its start is less than 130 s away on a hidden
page, 12 s on a shown one, and then does not offer `Join the ringing`. The ringing is set up
first and the place to join is taken from the clock after, with a lead of 0.6 s; a blow handed
over more than 30 ms after its time stays silent. If the audio clock and the clock of the day
come apart by more than 0.25 s while it rings, the page takes back what it handed over and joins
again at the right place. The screen is kept on again when the page is shown after being hidden.

### BELLS-23
On every day `Hear how the year ends` plays the same from 45 seconds before midnight, up to the
end.

### BELLS-24
`?now=<local date and time>` sets the page's clock, for tests and to look at BELLS-21 on another
day.

## Tests

### BELLS-25
Rows, notation, callings, the plan of blows, the rope, the visitor's hand on it, the sound, the
score, and New Year's Eve are plain modules without the page, tested with `node --test` (`make test-bells`, in CI): each
row of the tables above, truth, the extents by counting the rows, the partials by measuring the
computed sound, the times of BELLS-21 to the second, and joining at any moment. Browser tests
drive the page: ringing and stopping, the address, a bell rung by hand, New Year's Eve with
`?now=`, a phone's width, reduced motion, and no errors in the console.
