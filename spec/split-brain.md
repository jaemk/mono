# Split brain

A puzzle at `/split-brain/` about servers that have to agree. Three or four servers sell the seats of
a small theater. One of them leads: it takes the bookings, and the others copy its list. When the
leader can't be reached, they elect another one. The visitor is the network between them, and decides
which message arrives, when, and whether it arrives at all. Ten levels each have servers with one
mistake in their rules, and the visitor gets them to elect two leaders at once or to lose a booking
that was confirmed. In the last level the servers have no known mistake.

The servers are real: they run the Raft consensus algorithm (leader election and log replication), in
Rust. Only the network and the clocks are the visitor's. A checker finds the shortest way to break any
set of rules, or tries every way within its limits.

## Serving

### SPLIT-1
`/split-brain/` serves the files of `static/split-brain/`, as the other sites of files are served
(compressed, `no-cache`, `/split-brain` redirected with a 308). No database, no cookies, no settings on
the server, and the page asks no other server for anything. The homepage has a card for it, and the
integration and live acceptance tests cover it.

### SPLIT-2
The engine is the crate `crates/split-brain`, without dependencies, a clock, or random numbers, so
that the same moves always give the same state. `make split-brain-wasm` builds it for the page, the
way `make unplugged-wasm` does, and CI builds it again and compares.

## The servers

### SPLIT-3
There are 3 or 4 servers, `A` to `D`. Each keeps on its disk:

- its round (Raft's term), 0 at the start
- whom it voted for in that round, if anyone
- its list of bookings, each with the round in which a leader took it

and in memory: what it is (a follower, a candidate, or a leader), the votes that arrived, and, as a
leader, how much of its list each other server has said it has, and how much is confirmed.

### SPLIT-4
A message has a sender, a recipient, and the sender's round. There are four:

| Message | Carries | Sent |
|---------|---------|------|
| vote request | the length of the sender's list and the round of its last booking | by a candidate, to all others |
| vote | | by a server that grants a request |
| list | the whole list of bookings | by a leader to all others, when it is elected and after each booking |
| receipt | how many bookings of the leader's list the sender now has | by a server that took in a list |

Every message goes to one server and is delivered on its own. A refused request and an ignored message
are not answered. Nothing is sent again by itself: a message that the visitor never delivers was lost.

### SPLIT-5
What the visitor can do, each of which is one move:

| Move | When | What happens |
|------|------|--------------|
| deliver | any message on the way | the recipient reads it, and it is gone |
| deliver a copy | in levels with copies | the recipient reads it, and it stays on the way |
| time out | a server that does not lead | it hasn't heard from a leader for too long: it goes to the next round, votes for itself, and asks all others for their vote |
| restart | in levels with restarts | what is in memory is gone, and it is a follower with what is on its disk |
| book | a leader, while the level has bookings left | the next customer books a seat with it: it adds the booking to its list and sends the list to all others |

### SPLIT-6
On any message with a later round than its own, a server first goes to that round, forgets whom it
voted for, and becomes a follower. On one with an earlier round it does nothing. Then:

- vote request: it grants the vote if it has not voted for someone else in this round, and the sender's
  list is not behind its own. A list is behind when the round of its last booking is lower, or the
  same with fewer bookings.
- vote: a candidate counts it. With votes from more than half of all servers, its own included, it leads.
- list: a candidate becomes a follower. The server compares the list to its own from the start. At the
  first booking with another round, it drops its own from there on. It adds those it does not have,
  keeps what it has beyond the end of the leader's list if nothing was different, and sends a receipt
  for the length of the leader's list.
- receipt: a leader notes the highest count of each server. A booking is confirmed when more than half
  of all servers have it, the leader included, and it is from the leader's own round. All bookings
  before a confirmed one are confirmed too.

A server never votes or leads with an earlier round than one it has seen, also after a restart.

### SPLIT-7
The rules are ten switches. All on is Raft. Each level turns one off:

| Rule | With it off |
|------|-------------|
| more than half | half of the servers is enough, to lead and to confirm |
| one vote in a round | a server votes for anyone who asks in its round |
| the vote is on the disk | after a restart it has not voted in its round |
| voters are counted | each vote that arrives counts, also a second one from the same server |
| old votes don't count | a vote from an earlier round counts for a candidate |
| confirm once more than half have it | a booking is confirmed as soon as it is on the leader's own list |
| compare lists before voting | it votes for a server whose list is behind its own |
| the list is on the disk | after a restart its list is empty |
| only drop what is different | it replaces its list with the one that arrives |
| only count bookings of its own round | a leader confirms a booking of an earlier round too, once more than half have it |

### SPLIT-8
The servers have failed when either has happened:

- **two leaders**: two servers have been elected in the same round. Two leaders in different rounds are
  no failure: the earlier one can't confirm anything anymore.
- **lost**: a server was elected without a booking on its list that was confirmed in an earlier round.

The engine remembers who was elected in each round, and which bookings were confirmed, for as long as
the game lasts, also when the server has restarted or stepped down since. The game ends at a failure.

## Levels

### SPLIT-9
| # | Name | Rule that is off | Servers | Bookings | Also | Fails by |
|---|------|------------------|---------|----------|------|----------|
| 1 | Half the votes | more than half | 4 | 0 | | two leaders |
| 2 | Yes to everyone | one vote in a round | 3 | 0 | | two leaders |
| 3 | Short memory | the vote is on the disk | 3 | 0 | restarts | two leaders |
| 4 | Counted twice | voters are counted | 4 | 0 | copies | two leaders |
| 5 | A late vote | old votes don't count | 3 | 0 | | two leaders |
| 6 | Confirmed too early | confirm once more than half have it | 3 | 1 | | lost |
| 7 | Any leader will do | compare lists before voting | 3 | 1 | | lost |
| 8 | Not written down | the list is on the disk | 3 | 1 | restarts | lost |
| 9 | An old list | only drop what is different | 3 | 1 | | lost |
| 10 | An old booking | only count bookings of its own round | 3 | 2 | | lost |
| 11 | No known mistake | none | 3 | 2 | restarts, copies | never |

Each breaks in no other way than the one in the last column within the limits of SPLIT-11, except
where the checker shows otherwise: then the level names what it can do.

### SPLIT-10
For each level the page has the least number of moves it takes, which the checker finds and a test
pins, and one way with that many moves. A level is solved with any number of moves. The page says how
many it took and the least, and keeps the visitor's best.

## The checker

### SPLIT-11
The checker looks through the states that can be reached from a given one, by the number of moves, and
stops at the first failure, so what it finds is the shortest way. States are the same when only the
order in which messages were sent is different. A message that can never have an effect again, whatever
happens (from an earlier round than its recipient's, with a rule on that ignores it), is left out of a
state, as it would only make states look different. The limits are the highest round, the bookings, the
restarts, the copies, and the number of states. It works in slices, says how far it is, and runs in a
worker.

### SPLIT-12
It is used three ways:

- **Hint**: the shortest way to break the servers from the current state, of which the page shows the
  first move. If the checker's limit is reached first, or there is no way from here, the hint says so
  and offers to go back to where it can still be done, or to start again. The page scrolls to what the
  hint marks when that is off the screen or behind the bar.
- **Level 11**: every state with the limits that the page names. It finds nothing, and says how many it
  tried.
- **The workbench**: any choice of rules, 3 or 4 servers, bookings, restarts, and copies.

### SPLIT-13
In every state each message says whether delivering it now would do nothing, and why: it is from an
earlier round, the server has voted for someone else, the list is behind, or it is no news.

## The page

### SPLIT-14
The page has to be understood by someone who has never heard of consensus. So it says who the servers
are and what they do for the theater, what the visitor is, what the level asks for, what these servers
do wrong, and at every moment what just happened and what can be done next. It says `round`, `list`,
`booking`, `asks for votes`, and never `term`, `log`, `entry`, `RPC`, `quorum`, or `commit`, except in
a note at the end of a level for those who want the names of things.

### SPLIT-15
From the top: the title with one sentence on what this is, the levels, then the open level: its name,
the goal, and what these servers do wrong. Then the servers, one column each, at every width. From the
top of a column:

- the server: its letter in its color, what it is in words (`leads round 2`, `asks for votes in round 2,
  has 1 of 2`, `follows, in round 1`), whom it voted for, its list, and its buttons (`Time out`,
  `Restart`, `Take a booking`), only those that can be used in this level
- the messages waiting for this server, as envelopes in the color of the sender: who it is from and what
  it says (`From A. Vote for me in round 1`). Pressing an envelope delivers it. In levels with copies
  a second button on it delivers a copy. One that would do nothing now is pale, and says why.

Under the columns is what has happened so far, the latest at the top, as a diagram on the lines of the
same columns: each move is a row, a delivered message is an arrow from where it was sent to where it
arrived, and each row has a sentence. Pressing `Back to here` on a row takes back all moves after it.

### SPLIT-16
The control bar stays in view. It says what the last move did and, until level 1 is solved, which button
to press next and why. It has `Undo`, `Start again`, and `Hint`, and the number of moves. In the first
level that has each of them, restarts, copies, and bookings are explained when they can first be used.

### SPLIT-17
When the servers fail, the page says in words what happened to the theater: who leads which round and
elected by whom, or whose booking is gone and who was told that it was confirmed. The two leaders, or
the new leader and the lost booking, are marked in the columns, and the moves that made it happen are
marked in the diagram. Then it says why the mistake allowed it, what the rule is that prevents it, how
many moves it took and the least number, and offers `Next level` and `Show me the shortest way`.

### SPLIT-18
Level 11 says that no mistake is known in these servers, and has the button `I give up` from the start.
It runs the checker, shows how many states it has tried while it runs, and then says that none of them
breaks the servers and within which limits, that this is the algorithm Raft, that its safety has been
proven, with a link to the proof, and solves the level.

### SPLIT-19
The workbench, after the levels, has the ten rules as switches, the number of servers, the bookings,
restarts, and copies, and the same columns to play with. `Look for a way to break them` runs the checker
and answers with the number of moves and `Show me`, or with how many states it tried without finding one.

### SPLIT-20
The open level is in the address (`#`). Solved levels and the best number of moves are kept in
`localStorage`, and storage that throws loses only these. The page works from 320 px wide with 4
servers, by keyboard, and with a screen reader, which hears what each move did. Text is at 4.5:1 or
better, and no color is the only sign of anything. Reduced motion is respected.

## Tests

### SPLIT-21
Rust tests, on the native build: each rule of SPLIT-6 on its own, the least number of moves of each
level against a checker without the shortcuts of SPLIT-11 where that is small enough, that no level
fails in another way, that Raft with all rules on survives every state within the limits of level 11
and long random games beyond them with 3 to 4 servers, that the way the checker returns can be played
and fails at its last move, and that hints lead to a failure when followed. Tests of the wasm build
with `node --test` compare it with the native one. Browser tests solve level 1 by its own instructions,
a level with restarts, one with copies, and one with bookings, undo, go back in the diagram, follow
hints, give up on level 11, and use the workbench, at a phone's width as well.

## The page, desk first

### SPLIT-22
The desk comes first. At 1280x800 on a first visit to level 1 the four `Time out` buttons and the mail
headings are on the first screen and the desk begins above 430 px. On any other level the desk begins
above 330 px once its first-time note is read (above 420 px with the note). At 390x844 the buttons of
the servers are above the bar without scrolling, on every level. The intro is shown in full only on
level 1 until it is solved. After that the title has a `How it works` button beside it (under the intro
before), which opens a panel of six lines and is closed by the same button.

### SPLIT-23
From 900 px the open level's card has the title, then the goal and the mistake beside each other. The
bar is one row, sticky, the width of the page: two lines of text at the left, the buttons and the move
count at the right. The result is its headline, two columns (what happened and why at the left, the rule,
the moves, and names at the right), and a row of buttons, and is not much higher than 260 px. The history is a table: the lanes at the left
(about 55%), each move's text with its button at the right, about 42 px a row, with a header row of the
server names that stays under the bar. On a phone the levels are one row that scrolls sideways with the
open level in view, and the history's `Back to here` is a small `Back` button at the right of the text.

### SPLIT-24
A server's card shows what it is. A follower is white with a band in its color, a candidate is lightly
tinted, a leader is in full color with a large crown and `Leads round N` as the largest text of the
card. A leader that has not heard of a later round says `Hasn't heard of round N`, is lightly tinted, and
has an outline crown. A follower in round 0 says `No leader yet` and nothing of a vote. The card of the
server that a move changed gets a ring in its color for about 700 ms, except with reduced motion.

### SPLIT-25
Messages that would change nothing are in one closed fold at the end of the column (`3 old messages`,
`3 messages that change nothing`, or `3 that would change nothing`). The fold stays as the player left
it for this game and opens when a hint points into it. In levels with copies the button for a copy is a
part of the envelope at its right (below it on a phone with four servers), at least 40 px high and wide.

### SPLIT-26
What the player did is shown in ink with a green check and a green edge (`Solved: two leaders in round 1`,
`Solved: Ana's booking is lost`, `Nothing breaks them`), red stays for what is broken. The shortest way is
headed `The shortest way: ...` without a check, unless the player makes a move of it by hand, and a
workbench game `They broke: ...`. Once the servers have failed no message can be delivered. The moves line is
`6 moves, the fewest possible.` or `9 moves. It can be done in 6.`, with `Your best is 7.` only when that
is another number. First-time notes are one box with one `Got it` and are hidden while a result is
shown. What happened and why they let it happen do not repeat each other. The line of what is left to use
names only what is left (`Left to use: 1 restart, 1 copy, 1 booking.`).

### SPLIT-27
The workbench has its own text for each of the ten rules in the engine's order (a test that the count is
the engine's), titled `The rules of Raft`, each rule that is off marked `off`, an `All on` button
(disabled when all are on), and a result that lists the rules that were off.

### SPLIT-28
A customer's ticket has two parts with a perforated line: the name with the state, and a stub with the
seat. A lost booking is torn along that line: the stub is turned and set off, the edges are jagged and
red, and the state says `lost`.

### SPLIT-29
The shortest way plays a move every 1500 ms, also with reduced motion (without the flights). The bar
says `Showing the shortest way, move 3 of 6.` with `Stop here` and `Skip to the end` in place of the other
buttons. The page scrolls to the bar when it starts, and a click on the desk stops it.

### SPLIT-30
The keyboard focus is not lost: `Next level` moves it to the level's title, a level button keeps it, and
`Show me` and `Got it` move it to the bar. The result is not a live region, and the focus is on its
headline. If the engine does not load the page says `The page could not load. Reload it to try again.`
in place of the desk, and without JavaScript a sentence says that the page needs it.

### SPLIT-31
Nothing moves while the page loads: the title and the intro come first, and the rest when the engine has
loaded, or has failed to.
