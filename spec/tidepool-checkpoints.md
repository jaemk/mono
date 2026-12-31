# Tidepool checkpoints

A pool of [tidepool](side-projects.md) goes on for good. Its state is saved at checkpoints, and from
each one on it is worked out by the simulation that the checkpoint names.

- **Checkpoint**: a place, a minute, the number of a simulation, and the state of the pool at that
  minute. It counts until the next one. It can be at any minute.
- **Chapter**: from the first high water after a new moon to the next one. It is what the timeline and
  the log of the page cover. A chapter has no effect on the animals.
- **Simulation**: the logic between two checkpoints, by number. All of them are kept.
- **Rules**: the numbers the animals go by (SIDE-5), from any hour on. Not a part of a checkpoint.
- **Readings**: what was measured (SIDE-3).

## The pool

### CHK-1
The pool of a place goes on over the new moon with the same animals, algae, and rocks. Nothing is
washed out. Its first chapter is the one that began on 9 December 2026 (UTC), and its rocks are those of
that chapter. It begins by the simulation that was the latest when the place was added (`began_by` in
`place.rs`): 4 in Porthleven, and 1 in the places before it. A place that is added later gets a pool that
began on that day too, with average weather until its first readings.

### CHK-2
What happens in a pool follows from its first state, the checkpoints, the rules, and the readings, and
from nothing else. Starting at a checkpoint and running through it from an earlier one come to the same,
bit for bit, on the server and in any browser.

### CHK-3
A checkpoint is at the end of its minute: the next minute is the first one that its simulation works
out. There are three ways to get its state:

- `carried`: the pool goes on from what it was. This is how to change the simulation.
- `given`: the state is in the row. It is that of an earlier time, or one that was edited.
- `fresh`: a new pool on the same rocks, with the animals and the numbers of the rules of that time.
  Its state follows from the minute, so it is never saved.

### CHK-4
Animals that come after a `given` or `fresh` checkpoint get ids that none had before it, so the log and
the cards of a chapter never mix two animals up.

### CHK-5
There is a checkpoint at the start of each chapter, so a page works out at most one chapter to show any
time in it. That of the first chapter has the state that the pool began with. The four places from before
Porthleven have none for their first chapter, as they had later ones by the time the server saved it.

## Simulations

### CHK-6
Each simulation has a number, and works out the same from the same state for good. Tests pin what each
one comes to in each place that began by it or an earlier one, with and without readings. A simulation
without a pin fails the tests.

### CHK-7
What differs between simulations is a named field of `Logic`, and `simulation.rs` has one row of them
for each number. The code of the animals asks for the field, never for a number. A small change adds a
field. A large one adds a second module beside the first, and a field to choose between them.

### CHK-8
What a place is made of (its rocks, tide, kinds, and first numbers) does not change once its pool is
live. A new simulation can go by another list of kinds. Changed numbers are rules. When a simulation
gives a number another meaning, it brings first numbers of its own, which count from its checkpoint on in
a place without rules.

### CHK-9
Simulation 1 is that of the pools before there were checkpoints. It was made to run for a month.
Simulation 2 differs from it in four things:

- A name is given to one living animal at a time.
- A value that was measured more than 3 days ago no longer counts, and that hour goes by the average.
  So a page needs no readings from more than 3 days before its first checkpoint.
- An animal grows up to a size of its own, between 0.7 and 1.1 of the largest on arrival. In simulation
  1 crabs, hermit crabs, snails, limpets, and lumpfish grow without end, and the others all grow to the
  same size.
- The shell that a crab sheds stays inside the pool.

Simulation 3 differs from simulation 2 in these:

- `stays` is the days an animal stays before it leaves, on average. Each day may be its last with a chance
  of 1 in `stays`, and it leaves with the first tide it can take after that, whatever it is doing. Before,
  it could only leave while it did certain things, and most stayed for far longer: a hermit crab for 50 to
  120 days with a `stays` of 2.5. Its first numbers are close to how long they stayed. Shorter are the
  days of crabs, which hardly ever left, and of lobsters.
- What one animal is eating is not eaten by another one, and what a gull took feeds nobody.
- A hermit crab looks at a shell again before it moves in, as another one may have been faster.
- A crab leaves a smaller one alone that is running already, or being eaten.
- Crabs, sculpins, and gunnels rest for 10 minutes after a meal, unless they have to go.
- An animal flees from the nearest hunter, not from the one that has been in the pool the longest.
- Cold water slows a lumpfish down that flees.
- A sea cucumber looks at every centimeter of its way, so it doesn't end up on rock that the tide leaves
  bare.

Simulation 4 differs from simulation 3 in what animals do in cold water (SIDE-11). Before, fewer came
when it was cold, but those in the pool stayed, and oyster drills went on as in summer. Lumpfish also
leave when the water is too warm for them. It has first numbers of its own for oyster drills, hermit
crabs, shore crabs, shrimp, and mummichogs in the pond, for dogwhelks, lobsters, and rock gunnels near
Bar Harbor, and for the water in which horseshoe crabs lay eggs. In a place where no kind minds the cold
it comes to the same as simulation 3.

### CHK-10
Each simulation says the lowest version of the page that has it, and a checkpoint `needs` at least that
one. A page that is older than a checkpoint `needs`, or does not know its simulation, does what SIDE-5
says about rules.

## State

### CHK-11
A state is bytes: a format number, all that decides what happens next, and a checksum. Reading one
checks every value, and refuses what a pool cannot be in. A changed format gets a new number, and the
old ones can still be read.

### CHK-12
The time in a state counts from when its pool was made. A `given` state goes on as if no time had
passed since it was saved.

## Server

### CHK-13
The table `checkpoints` has one row for each place and minute:

| column | |
|---|---|
| `place` | key in `places` |
| `starts` | whole minute |
| `created` | when it was added |
| `simulation` | number |
| `needs` | lowest version of the page |
| `how` | `carried`, `given`, or `fresh` |
| `state` | bytes. Null for `fresh`, and for `carried` until the server has worked it out |
| `note` | why it is there |

Every row has to be added more than 2 hours before it starts, except for a `carried` one that comes
with its state. The database checks that. After that only a missing state is ever filled in. To undo a
checkpoint, add another one after it.

### CHK-14
The server fills in the states of `carried` checkpoints, in the order of their times, and adds the one
at the start of each chapter. It does so once the readings and rules up to that minute are final
(SIDE-3, SIDE-5), on a thread that no request waits for. A new place gets the one of its first chapter
when the server starts. After the server was down, it catches up from the last checkpoint that the pool
can go on from. When two machines work out the same one, the first is kept, and
the other logs an error if its own differs. A state that can't be read again (CHK-11), for instance
because of a wrong number in the rules, is not saved. That is logged as an error until the pool has
another checkpoint to go on from, and those that come later are worked out all the same.

### CHK-15
`GET /tidepool/api/pool?place=&from=&to=` (unix seconds, limits as SIDE-4) gives all that a page needs
to show that time: as `base` the latest checkpoint at or before `from` that is `fresh` or has its
state, the later `checkpoints` until `to`, and the `rules` and `readings` from the base on, with the
readings of the 3 days before it. `base` is null while there is none, and the page then begins with the
first state of the place, which is built in and the same as the saved one. The answer is not cached.
Without the database it is a 404.

### CHK-16
`GET /tidepool/api/checkpoints/{place}/{unix}` gives the state of a checkpoint as bytes. It never
changes, so browsers may keep it for good. A checkpoint that is not there or has no state is a 404,
which is not kept. The server keeps the ones it was asked for last in memory, and reads each only once
however many ask at the same time.

### CHK-17
`/tidepool/api/inputs` stays for pages that were open during the change. Its readings `need` at least
what the checkpoint they fall under does, so those pages reload or stop at the checkpoint.

## Page

### CHK-18
The page loads the state of its base, and works out the chapter from there. The timeline, the log, and
the replay begin with the chapter. An animal that has been in the pool for longer shows the date it
came on, with the year when it is another one. Later answers add checkpoints, rules, and readings. The
page keeps the base it began with until the next chapter.

### CHK-19
Without the database the page shows a fresh pool that began with the chapter, on the same rocks. It does
so too while the pool can't be loaded, says that it is another one, and changes to the pool of everyone
once that worked.

## Changing a pool

A migration in `migrations/tidepool` adds the rows. `needs` is that of the simulation (CHK-10).

Other numbers for the animals need no checkpoint: add a set of rules (SIDE-5). When kinds die out or
take over, start with that.

Another simulation, or another version of the page, from a time on:

```sql
INSERT INTO checkpoints (place, starts, simulation, needs, how, note)
SELECT key, date_trunc('minute', now()) + interval '3 hours', 2, 5, 'carried', 'one name for each animal'
FROM places;
```

Back to how the pool was at an earlier checkpoint, for instance after a fault in the simulation:

```sql
INSERT INTO checkpoints (place, starts, simulation, needs, how, state, note)
SELECT place, date_trunc('minute', now()) + interval '3 hours', 3, 6, 'given', state, 'crabs without end'
FROM checkpoints WHERE place = 'oahu' AND starts = '2027-02-06 20:31+00';
```

`cargo run -p tidepool-sim -- state FILE` prints what is in a state that was downloaded from CHK-16, and
with `--keep crab=4 --out FILE` writes one with fewer of a kind, for a `given` row.

A new pool on the same rocks is a row with `how` `fresh` and no state.
