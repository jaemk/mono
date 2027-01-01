# Unplugged

A small database at `/unplugged/` that can be cut off from power at any moment. The visitor sees
what is in memory, what has been written but not synced, and what is on the disk, pulls the
plug, decides which of the unsynced writes reached the disk, and turns it back on. Seven puzzles
each have a database with one mistake in the order of its steps: first lose a confirmed payment
with it, then repair it. A checker tries every way to lose power against any design.

The database is real: pages in a B+tree, a write-ahead log of page images, checkpoints, and
recovery, in Rust, working on bytes. Only the disk is simulated.

## Serving

### UNPLUGGED-1
`/unplugged/` serves the files of `static/unplugged/`, as the other sites of files are served
(compressed, `no-cache`, `/unplugged` redirected with a 308). No database, no cookies, no
settings on the server, and the page asks no other server for anything. The homepage has a card
for it, and the integration and live acceptance tests cover it.

### UNPLUGGED-2
The engine is the crate `crates/unplugged`, without the page and without a clock or random
numbers, so that the same steps always give the same bytes. `make unplugged-wasm` builds it for
the page, the way `make tidepool-wasm` does, and CI builds it again and compares.

## The disk

### UNPLUGGED-3
The disk has two files, `data` and `log`, in sectors of 64 bytes. A write goes to the operating
system, which may put it on the disk at any time and in any order. A sync of a file returns when
all writes to it are on the disk. A read sees the latest write.

### UNPLUGGED-4
When the power is cut, each sector holds what it held at its last sync or any one of the writes
to it since then, independently of all other sectors. A sector is never half-written. Everything
in memory is gone. These are all the ways a cut can end, and the page and the checker use the
same list.

## The database

### UNPLUGGED-5
Rows are accounts: a name of 1 to 12 letters and a whole number of coins. They are in a B+tree
ordered by name. A page is 128 bytes, two sectors, and holds at most 4 rows, two in each sector
as far as the header allows, or at most 5 children. The root is always page 0: when it splits,
its content moves to new pages. The next free page is found by walking the tree on opening.
Pages are never freed.

### UNPLUGGED-6
There are two transactions. `Pay` moves coins from one account to another. `Open` makes a new
account with coins from an existing one. So the total never changes. A payment of more coins
than there are, to oneself, or of nothing is refused, and so are opening a name that is taken
and an account beyond the 12th.

The database starts with these, 200 coins in three leaves and a root, all on the disk, and an
empty log: Ana 30, Ben 10, Cleo 25 | Dov 15, Ema 40, Finn 5 | Gus 20, Hana 35, Ivo 20.

### UNPLUGGED-7
The log starts with a header of one sector that holds the number of its round. After it come
records: a page image (a sector that names the page, then the two sectors of the page) and a
commit record (one sector). Each record holds the round's number. With checksums on, a page
image also holds a CRC-32 of itself, and a commit record one of all the page images of its
transaction in order. The log has room for 40 sectors.

### UNPLUGGED-8
A design is two lists of steps and two switches. The steps for each payment, in the sound
design's order:

| Step | What it does |
|------|--------------|
| write the changed pages to the log | appends the image of each page the transaction changed |
| write the commit record | appends it |
| sync the log | |
| confirm the payment | tells the customer |

and two that the sound design does not need there: write the changed pages to the data file,
and sync the data file.

The steps when the log is emptied:

| Step | What it does |
|------|--------------|
| write the pages to the data file | every page changed since the log was last emptied |
| sync the data file | |
| start the log over | writes the header with the next number, and appends from the start again |
| sync the log | |

The switches are checksums, and a new number for each round. With the second one off, starting
over writes the same number again.

### UNPLUGGED-9
The log is emptied after a payment when more than 24 sectors are in use, or when the visitor or a
puzzle asks for it. If it is not empty after that, the next payment that does not fit is refused:
the log is full.

### UNPLUGGED-10
When the power comes back, the database reads the header, then the records in order until one is
not valid: of an unknown kind, with another number than the header's, or, with checksums on, with
a checksum that does not match. The page images before each valid commit record replace the pages
in memory. Then it goes through the steps for emptying the log, in the design's order, and opens.
The power can be cut during these steps as well.

## Losing power

### UNPLUGGED-11
After a cut and the return of the power, the accounts have to be as they were after some
transaction, and not before the last confirmed one. The transaction that was under way may be
there or not. Otherwise the design has failed, in one of these ways:

| Way | Meaning |
|-----|---------|
| lost | the accounts are as they were before a confirmed payment |
| half | the accounts are as they never were |
| broken | the tree cannot be read |
| full | the log cannot be emptied |
| silent | a payment is never confirmed |

A design whose steps for a payment do not confirm it fails as `silent` at the first payment, with
no cut. A new account has to start with at least 1 coin and a payment has to be of at least 1;
the machine refuses either of 0, each with its own sentence.

### UNPLUGGED-12
The checker takes a design and a list of transactions, and tries every way of UNPLUGGED-4 at
every step, and from each of those, every way at every step of the recovery. Disks that are the
same are tried once. It counts them, and stops at the first failure, trying the ways with the
fewest unsynced writes on the disk or the fewest missing first, so that the example it shows is
a short one. It works in slices so that the page can show how far it is, and runs in a worker.

### UNPLUGGED-13
`Check it` tries the transactions of the puzzle or workbench first (none is fine), then the six
lists below. The count is over all of them. A failure from one of the six says which payments it
used, and `Show me` plays it with that list. Every design is checked against the same lists:
payments within a page and across two, an account whose opening splits a page, a small round of the
log followed by a larger one, a larger one followed by a smaller one, and a list that empties the
log twice. The sound design passes all of them. So does one without checksums that syncs the log
before the commit record and after it. A sound design with any one step taken out fails.

## The page

### UNPLUGGED-14
The page has to be understood by someone who has never read about a database. So it says what the
bank's database promises, what a puzzle asks for, and at every moment what just happened and what to
do next, and it shows only what the open part of a puzzle needs.

From the top, at every width: the puzzle with its two parts and what wins the open one, its steps,
the control bar, memory, and the disk with the log and the data file on it. The payments and the
accounts are beside these on a wide page and under them on a phone.

Memory and the disk each have a sentence that says what they are. The machine shows memory (the
pages of the tree with their rows, and whether what they hold was written to the data file), the log,
and the data file as blocks, one for each sector, 12 to a row (8 where that is too narrow for a name
with its coins, 6 on a phone), with what they hold in words: `Ana 30`, `Page 1`, `Commit`, `Header`
with its number. Long names are cut with an ellipsis, and the whole text is on pointing at a
block, tapping it, or focusing it. The page calls sectors blocks, and a round of the log its number.
The log shows the sectors up to the last one in use or waiting to
be written, and the rest of that row, with `8 of 40 blocks are in use`. The data file shows each page
in use as a pair of sectors under `Page 1`. A block shows what is on the disk; what is written and
not synced is new content on orange hatching, which turns solid when it is synced. What is left in
the log from before it was last emptied is pale, also when the design can't tell it from new records,
and the key explains it only when there is any.

### UNPLUGGED-15
The control bar is sticky on a wide page, and at the bottom of the screen on a phone, or at its top
while a design is being fixed, so that the cards can be reached. It says what the last step did,
then in bold what to do now, and has the buttons for it. The one to press next is filled in. With
the power on these are `Next step`, `Finish the payment` (which goes on until it is
done, at about 0.7 s a step, and is `Stop` meanwhile), `Pull the plug`, and `Start again`. The plug
works at any moment, also while the steps go on by themselves and during recovery, and can be dragged
out of its socket too. While blocks are hatched the bar says how many and that a power failure can
lose them.

While a puzzle is being broken, the steps of the payment that is under way are a row of cards (a
column on a phone), each with what it does in a few words, marked `done` or `next`. After a power
failure those that were left are `not done`, and the cards turn into the steps of the recovery. The
steps for emptying the log show when the log is emptied.

### UNPLUGGED-16
With the power out, the page turns dark, all of its text still at 4.5:1 or better, and memory is
empty. The cord runs from the plug to the machine: between the columns on a wide page, down the
right edge on a phone, clear of the text on both. Every block with unsynced writes is a button
that cycles through none of them and each of them, and always shows the write: `lost`, with a
dashed orange edge, or `on disk`, with a solid one. What the disk held before is in its tip. The
other blocks are dimmed and cannot be focused. All start as lost. The bar asks
which of them reached the disk and counts those that did. `All of them` and `None of them` set all,
`At random` picks. `Plug it back in` starts the recovery, which goes on by itself, and can be stopped
and stepped through.

### UNPLUGGED-17
After recovery the page compares what was confirmed with what is there, in words: that nothing
was lost, or which payment is missing, or how many coins there are now and should be. This takes the
place of the line in the bar until the next step, green or red. A failure offers `Now fix it`. No
harm done offers `Start again` and says to try another moment or other blocks. The payments are listed
all the time in order with their state (`waiting`, `under way`, `confirmed`, and after a recovery
`lost`, `not confirmed, and not there`, `not confirmed, but there`, and `refused` with the reason),
next to the accounts with their total, which is red with what it should be when it is wrong. On a wide
page both stay in view beside the machine while it scrolls, except on the workbench, where the forms
are above them.

### UNPLUGGED-18
The seven puzzles, each with its own transactions. The first is the one with the fewest things to
know: the default choices lose the payment, and one move repairs it.

| Puzzle | Its design differs from the sound one in | Transactions |
|--------|------------------------------------------|--------------|
| Confirmed too early | confirm before syncing the log | Ana pays Ben 10, Ema pays Dov 5 |
| Straight to the file | each payment: write the pages to the data file, sync the data file, confirm | Ana pays Finn 10 |
| Ahead of the log | the pages are also written to the data file, before the log | Ana pays Finn 10 |
| No checksums | checksums off | Ana pays Finn 10 |
| Emptied too early | the log starts over before the data file is synced | Ana pays Ben 10, Ema pays Finn 5, empty the log |
| Old records | the same number for every round | Ana pays Ben 10, Ema pays Finn 5, empty the log, Ema pays Dov 15 |
| One sync short | no sync after the log starts over | Ana pays Ben 10, Ana pays Cleo 5, empty the log, Hana opens an account for Bo with 15 |

Until the first one has been broken, the bar says there which button to press at each step, when to
pull the plug, and after a power failure that did no harm, what to do differently.

### UNPLUGGED-19
A puzzle has two parts, and says what each asks for. `1. Break it`: the page says what this version
does wrong, and the visitor gets it to fail UNPLUGGED-11 by hand. `Show me how to break it` plays the
checker's example, with the puzzle's own transactions, slower in the steps before the cut, until the
visitor uses a control.

`2. Fix it`: the steps for each payment are cards that can be moved, taken out, and added to. The
steps for emptying the log and the two switches are under them, folded away when the mistake is in
the steps of a payment. Then `Check it`. The checker answers with the number of ways it tried and
that all of them kept every confirmed payment, what the mistake was, and `Next puzzle` (`Open the
workbench` after the last), or with an
example that `Show me` plays on the machine. A repair that passes counts, whichever it is; the page
also says how many syncs it takes for each payment, and that one is enough when it takes more. `Show
me a repair` puts one in place and says what changed.

Every puzzle and part can be opened at any time. Solved ones are marked, kept in `localStorage`, and
storage that throws loses only the marks.

### UNPLUGGED-20
The workbench is the same machine with the sound design, any payments the visitor wants, and
every part of the design open to change and check.

### UNPLUGGED-21
The puzzle that is open is in the address (`#`). The page works from 320 px wide, by keyboard,
and with a screen reader; what happens at each step is text. Reduced motion is respected.

### UNPLUGGED-23
Nothing moves while the page loads: the title and the intro are there at once, and the rest when the
database has started, or has failed to.

## Tests

### UNPLUGGED-22
Rust tests, on the native build: the tree against a sorted map over random transactions, records
and their checksums, every statement of UNPLUGGED-13, that every design of UNPLUGGED-18 can fail
with its own transactions and passes once repaired, and random transactions with random cuts,
several in a row, on the sound design. Tests of the wasm build with `node --test` compare it with
the native one. Browser tests solve a puzzle in both parts, cut the power during recovery, and
use the workbench, at a phone's width as well.
