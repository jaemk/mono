// What the page says about each level that does not depend on the game that was played.

export const GOAL_LEADERS = "Get two servers to lead the same round. Both would sell the same seats.";
export const GOAL_LOST = "Get a booking confirmed, and then get a leader elected that doesn't have it.";
export const GOAL_NONE = "Get two leaders for the same round, or lose a confirmed booking, if you can.";

export const RAFT_PAPER ="https://raft.github.io/raft.pdf";
export const STUDENTS_GUIDE = "https://thesquareplanet.com/blog/students-guide-to-raft/";
export const PROOF = "https://github.com/uwplse/verdi-raft";

/** By level number, from 1. `names` is for those who want the names of things, `link` goes with it. */
export const LEVELS = [
  null,
  {
    goal: GOAL_LEADERS,
    mistake: "They think that half of the votes is enough to lead.",
    rule: "A server needs more than half of all votes to lead. Two groups that are each more than half always share a server, and that one votes only once.",
    names: "More than half is called a majority or quorum. Two halves that each carry on alone are called a split brain.",
  },
  {
    goal: GOAL_LEADERS,
    mistake: "They vote for anyone who asks, also twice in the same round.",
    rule: "A server has one vote in each round. The first that asks gets it.",
  },
  {
    goal: GOAL_LEADERS,
    mistake: "They keep their vote in memory only, and a restart clears it.",
    rule: "A server writes its vote to the disk before it sends it.",
    names: "In Raft the round, the vote, and the list are called persistent state.",
  },
  {
    goal: GOAL_LEADERS,
    mistake: "They count votes, not voters. A vote that arrives twice counts twice.",
    rule: "A server notes who has voted for it. A second vote from the same server changes nothing.",
    names: "A message that does no harm when it arrives twice is called idempotent.",
  },
  {
    goal: GOAL_LEADERS,
    mistake: "They also count votes from earlier rounds.",
    rule: "Each message says which round it is from, and a vote counts in that round only.",
  },
  {
    goal: GOAL_LOST,
    mistake: "The leader confirms a booking as soon as it is on its own list.",
    rule: "The leader confirms a booking when more than half of the servers have it.",
    names: "A confirmed booking is called committed.",
  },
  {
    goal: GOAL_LOST,
    mistake: "They vote for a server even when its list is behind their own.",
    rule: "A server refuses its vote to one whose list is behind its own. A confirmed booking is on more than half of the lists, so a server without it can't get enough votes.",
  },
  {
    goal: GOAL_LOST,
    mistake: "They say that they have a booking before it is on their disk. A restart loses it.",
    rule: "A server writes a booking to its disk before it says that it has it.",
  },
  {
    goal: GOAL_LOST,
    mistake: "They replace their list with whatever list arrives, even an older one.",
    rule: "A server drops a booking only if the leader has a different one in that place. A list that is only shorter changes nothing.",
    names: "This mistake is common enough that the Students' Guide to Raft warns of it.",
    link: { href: STUDENTS_GUIDE, text: "The Students' Guide to Raft" },
  },
  {
    goal: GOAL_LOST,
    mistake: "A leader also confirms a booking from an earlier round once more than half of the servers have it.",
    rule: "A leader counts only bookings that it took in its own round. When more than half have one of those, all bookings before it are safe too.",
    names: "This is Figure 8 of the Raft paper.",
    link: { href: RAFT_PAPER, text: "The Raft paper" },
  },
  {
    goal: GOAL_NONE,
    mistake: "We don't know of one in these servers.",
  },
];

export const TITLE = "Split brain";

export const INTRO =
  "A few servers sell the seats of a small theater. One of them leads: it takes the bookings, and the others copy its list. When they hear nothing from the leader, they elect another one. You are the network between them. You decide which message arrives, when, and whether it arrives at all. Can you get them to make a mistake?";

/** The lines of "How it works". */
export const HOW = [
  "Nothing arrives until you deliver it. Messages can wait as long as you like and arrive in any order.",
  "Each election is a round with a number. A server that hears from no leader for a while starts the next round and asks the others for their votes.",
  "With enough votes it leads that round. It takes bookings and sends its list to the others, who copy it.",
  "A booking is confirmed to the customer when enough servers have it.",
  "A server that hears of a later round moves on to it, and ignores mail from earlier rounds.",
  "The hint knows the shortest way from where you are.",
];

/** The rules that the workbench can turn off, in the engine's order, in words. */
export const RULES = [
  "A leader needs more than half of the votes",
  "A server votes once in a round",
  "A server writes its vote to the disk",
  "Two votes from one server count once",
  "Votes from earlier rounds don't count",
  "A booking is confirmed when more than half have it",
  "No vote for a server whose list is behind",
  "A server writes its list to the disk",
  "An older list removes nothing",
  "A leader counts only the bookings of its own round",
];

export const DESK_HELP =
  "Each server has a column. The mail for a server waits in its column, and pressing an envelope hands it over.";

export const PROOF_TEXT =
  "These servers follow Raft as its authors described it. There is also a proof, checked by a computer, that Raft never elects two leaders in one round.";

export const WORKBENCH_TEXT =
  "Choose which rules your servers follow and what the network may do. Then try to break them, or let the checker look for the shortest way. It looks up to round 4.";
