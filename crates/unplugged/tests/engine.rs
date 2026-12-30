//! The tree against a sorted map, the records of the log, and the sound design on random
//! transactions with random cuts (UNPLUGGED-22).

use std::collections::BTreeMap;

use unplugged::design::{Design, Txn};
use unplugged::disk::File;
use unplugged::log::{self, COMMIT, IMAGE};
use unplugged::machine::{Machine, Task, Verdict, initial_disk};
use unplugged::page::{Name, Node, PAGE};
use unplugged::tree::{self, Refused};

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

const NAMES: [&str; 20] = [
    "Ana", "Ben", "Cleo", "Dov", "Ema", "Finn", "Gus", "Hana", "Ivo", "Jo", "Kai", "Lena", "Mo",
    "Nia", "Omar", "Pia", "Quinn", "Rae", "Sol", "Tess",
];

fn name(rng: &mut Rng) -> &'static str {
    NAMES[rng.below(NAMES.len())]
}

fn random_txn(rng: &mut Rng) -> Txn {
    let coins = rng.below(25) as u32;
    match rng.below(10) {
        0..=5 => Txn::pay(name(rng), name(rng), coins),
        6..=8 => Txn::open(name(rng), name(rng), coins),
        _ => Txn::Empty,
    }
}

#[test]
fn the_tree_is_a_sorted_map() {
    for seed in 1..=400u64 {
        let mut rng = Rng(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15));
        let mut pages = tree::initial();
        let mut model: BTreeMap<String, u32> = pages
            .accounts()
            .unwrap()
            .iter()
            .map(|(n, c)| (n.to_string(), *c))
            .collect();
        let mut opened = 0;
        for _ in 0..200 {
            let txn = random_txn(&mut rng);
            let (done, expected) = match txn {
                Txn::Pay { from, to, coins } => {
                    let (f, t) = (from.to_string(), to.to_string());
                    let ok = f != t
                        && coins > 0
                        && model.get(&f).is_some_and(|&b| b >= coins)
                        && model.contains_key(&t);
                    if ok {
                        *model.get_mut(&f).unwrap() -= coins;
                        *model.get_mut(&t).unwrap() += coins;
                    }
                    (pages.pay(from, to, coins), ok)
                }
                Txn::Open { from, name, coins } => {
                    let (f, n) = (from.to_string(), name.to_string());
                    let ok = coins > 0
                        && model.get(&f).is_some_and(|&b| b >= coins)
                        && !model.contains_key(&n)
                        && model.len() < 12;
                    if ok {
                        *model.get_mut(&f).unwrap() -= coins;
                        model.insert(n, coins);
                        opened += 1;
                    }
                    (pages.open(from, name, coins), ok)
                }
                Txn::Empty => continue,
            };
            assert_eq!(done.is_ok(), expected, "seed {seed}: {txn:?} gave {done:?}");
            let rows: Vec<(String, u32)> = pages
                .accounts()
                .unwrap_or_else(|_| panic!("seed {seed}: the tree can't be read after {txn:?}"))
                .iter()
                .map(|(n, c)| (n.to_string(), *c))
                .collect();
            assert_eq!(
                rows,
                model.clone().into_iter().collect::<Vec<_>>(),
                "seed {seed} after {txn:?}"
            );
            assert_eq!(rows.iter().map(|r| r.1).sum::<u32>(), 200);
            // Every page reachable is one that round trips, and the next free one is after them.
            let next = pages.next_free().unwrap();
            for p in 0..next {
                let bytes = pages.bytes[usize::from(p)];
                if let Some(node) = Node::parse(&bytes) {
                    assert_eq!(node.bytes(), bytes);
                }
            }
            if done.is_err() {
                pages.take_changed();
            }
        }
        let _ = opened;
    }
}

#[test]
fn a_refusal_changes_nothing() {
    let mut pages = tree::initial();
    let before = pages.clone();
    let n = |s| Name::new(s).unwrap();
    assert_eq!(
        pages.pay(n("Ana"), n("Ben"), 31),
        Err(Refused::TooMany(n("Ana"), 30))
    );
    assert_eq!(pages.pay(n("Ana"), n("Ana"), 1), Err(Refused::Itself));
    assert_eq!(pages.pay(n("Ana"), n("Ben"), 0), Err(Refused::Nothing));
    assert_eq!(
        pages.pay(n("Ana"), n("Zed"), 1),
        Err(Refused::NoAccount(n("Zed")))
    );
    assert_eq!(
        pages.open(n("Ana"), n("Ben"), 1),
        Err(Refused::Taken(n("Ben")))
    );
    assert_eq!(pages.open(n("Ana"), n("Zed"), 0), Err(Refused::Empty));
    assert_eq!(pages, before);
}

#[test]
fn the_twelfth_account_is_the_last() {
    let mut pages = tree::initial();
    let n = |s| Name::new(s).unwrap();
    for new in ["Jo", "Kai", "Lena"] {
        pages.open(n("Ana"), n(new), 1).unwrap();
    }
    assert_eq!(pages.accounts().unwrap().len(), 12);
    assert_eq!(
        pages.open(n("Ana"), n("Mo"), 1),
        Err(Refused::TwelveAccounts)
    );
}

#[test]
fn the_root_splits_into_new_pages_and_stays_page_zero() {
    // The database holds 12 accounts, which is too few to split a branch. A larger tree does.
    let mut deepest = 0;
    for seed in 1..=60u64 {
        let mut rng = Rng(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15));
        let mut pages = tree::initial();
        let mut model: BTreeMap<String, u32> = pages
            .accounts()
            .unwrap()
            .iter()
            .map(|(n, c)| (n.to_string(), *c))
            .collect();
        for _ in 0..400 {
            let new: String = (0..1 + rng.below(3))
                .map(|_| (b'a' + rng.below(26) as u8) as char)
                .collect();
            let new = format!("{}{new}", ["Q", "R", "S", "T"][rng.below(4)]);
            if model.len() >= 26 || model.contains_key(&new) {
                continue;
            }
            pages
                .open_up_to(Name::new("Ana").unwrap(), Name::new(&new).unwrap(), 0, 26)
                .unwrap();
            model.insert(new, 0);
            let rows: Vec<String> = pages
                .accounts()
                .unwrap()
                .iter()
                .map(|r| r.0.to_string())
                .collect();
            assert_eq!(rows, model.keys().cloned().collect::<Vec<_>>());
            pages.take_changed();
        }
        let Node::Branch { kids, .. } = pages.node(0).unwrap() else {
            panic!("the root is a leaf");
        };
        for kid in kids {
            if let Node::Branch { .. } = pages.node(kid).unwrap() {
                deepest = 2;
            }
        }
        assert_eq!(
            pages.accounts().unwrap().iter().map(|r| r.1).sum::<u32>(),
            200
        );
    }
    assert_eq!(deepest, 2, "some tree had a branch under the root");
}

#[test]
fn a_page_that_is_not_one_is_unreadable() {
    let mut pages = tree::initial();
    pages.bytes[2][1] = 9;
    assert!(pages.accounts().is_err());
    let mut pages = tree::initial();
    pages.bytes[0][3] = 1; // a child that is reached twice
    assert!(pages.accounts().is_err());
    let mut pages = tree::initial();
    pages.bytes[1] = [0; PAGE];
    assert!(pages.accounts().is_err());
}

#[test]
fn records_have_checksums_that_catch_a_changed_byte() {
    let mut page = [0; PAGE];
    page[..2].copy_from_slice(&[1, 1]);
    let mut disk = initial_disk();
    let sectors = log::image(1, 3, &page, true);
    for (i, s) in sectors.iter().enumerate() {
        disk.log[1 + i] = *s;
    }
    disk.log[4] = log::commit(1, &[(3, page)], true);
    let replay = log::replay(&disk, true);
    assert_eq!(
        (replay.end, replay.pages.len(), replay.pages[0].0),
        (5, 1, 3)
    );
    // One changed byte in the page, the commit's checksum, or the image's.
    for (sector, byte) in [(2, 20), (3, 5), (4, 6), (1, 7)] {
        let mut broken = disk.clone();
        broken.log[sector][byte] ^= 1;
        let replay = log::replay(&broken, true);
        assert!(replay.pages.is_empty(), "sector {sector} byte {byte}");
        assert_eq!(replay.end, 1);
    }
    // With checksums off the same page is taken, whatever is in it.
    let mut broken = disk.clone();
    broken.log[2][20] ^= 1;
    assert_eq!(log::replay(&broken, false).pages.len(), 1);
}

#[test]
fn records_of_another_round_or_kind_end_the_log() {
    let page = [0; PAGE];
    let mut disk = initial_disk();
    for (i, s) in log::image(1, 3, &page, true).iter().enumerate() {
        disk.log[1 + i] = *s;
    }
    disk.log[4] = log::commit(1, &[(3, page)], true);
    for (i, s) in log::image(1, 4, &page, true).iter().enumerate() {
        disk.log[5 + i] = *s;
    }
    disk.log[8] = log::commit(2, &[(4, page)], true);
    let replay = log::replay(&disk, true);
    assert_eq!(
        (replay.pages.len(), replay.end),
        (1, 5),
        "a commit of another round"
    );
    disk.log[0] = log::header(2);
    assert!(
        log::replay(&disk, true).pages.is_empty(),
        "records of an earlier round"
    );
    disk.log[0] = log::header(1);
    disk.log[4][0] = 9;
    assert!(
        log::replay(&disk, true).pages.is_empty(),
        "a record of an unknown kind"
    );
    assert_eq!((IMAGE, COMMIT), (2, 3));
}

#[test]
fn an_image_and_a_commit_that_do_not_fit_are_not_read() {
    let page = [0; PAGE];
    let mut disk = initial_disk();
    // An image that starts in the last two sectors has nowhere to put its page.
    disk.log[38] = log::image(1, 3, &page, true)[0];
    disk.log[39] = log::image(1, 3, &page, true)[1];
    assert!(log::replay(&disk, false).pages.is_empty());
}

#[test]
fn a_clean_run_changes_the_accounts_and_empties_the_log_when_it_is_long() {
    let mut machine = Machine::boot(Design::sound());
    machine.list = vec![
        Txn::pay("Ana", "Ben", 10),
        Txn::pay("Ana", "Finn", 5),
        Txn::pay("Hana", "Cleo", 5),
        Txn::pay("Ema", "Gus", 5),
        Txn::pay("Dov", "Hana", 5),
    ];
    let mut longest = 0;
    while machine.advance().is_some() {
        longest = longest.max(machine.end);
        assert!(machine.end <= 40);
    }
    assert!(longest > 24, "the log filled up past 24 sectors");
    assert_eq!(
        machine.end, 8,
        "and was emptied after the fourth payment, so only the fifth is in it"
    );
    assert_eq!(machine.ledger.receipts, vec![1, 2, 3, 4, 5]);
    assert_eq!(machine.disk.pending.len(), 0, "everything is synced");
    // What is on the disk is the accounts.
    let mut again = Machine::power_on(
        machine.design.clone(),
        machine.disk.clone(),
        machine.ledger.clone(),
    );
    while again.step().is_some() {}
    assert_eq!(again.accounts().unwrap(), machine.accounts().unwrap());
    assert_eq!(again.verdict, Some(Verdict::Fine(5)));
}

#[test]
fn the_same_steps_give_the_same_bytes() {
    let run = || {
        let mut machine = Machine::boot(Design::sound());
        machine.list = vec![
            Txn::pay("Ana", "Finn", 10),
            Txn::open("Ana", "Bo", 3),
            Txn::Empty,
        ];
        while machine.advance().is_some() {}
        machine.disk.fingerprint()
    };
    assert_eq!(run(), run());
}

#[test]
fn refused_transactions_are_skipped_and_say_why() {
    let mut machine = Machine::boot(Design::sound());
    machine.list = vec![Txn::pay("Ana", "Ana", 1), Txn::pay("Ana", "Ben", 1)];
    let refused = machine.take();
    assert_eq!(refused.len(), 1);
    assert_eq!(refused[0].1, Refused::Itself);
    assert_eq!(machine.ledger.executed.len(), 1);
}

#[test]
fn random_transactions_with_random_cuts_keep_every_confirmed_payment() {
    let mut cuts = 0;
    for seed in 1..=600u64 {
        let mut rng = Rng(seed.wrapping_mul(0x2545_f491_4f6c_dd1d) | 1);
        let mut machine = Machine::boot(Design::sound());
        machine.list = (0..14).map(|_| random_txn(&mut rng)).collect();
        // Several cuts in a row, each followed by a recovery that may be cut too.
        for _ in 0..6 {
            for _ in 0..rng.below(14) {
                machine.advance();
            }
            let groups = machine.cut().to_vec();
            let picks: Vec<usize> = groups
                .iter()
                .map(|g| rng.below(g.values.len() + 1))
                .collect();
            machine.settle(&picks);
            cuts += 1;
            machine.plug_in();
            if rng.below(2) == 0 {
                for _ in 0..rng.below(7) {
                    machine.step();
                }
                let groups = machine.cut().to_vec();
                let picks: Vec<usize> = groups
                    .iter()
                    .map(|g| rng.below(g.values.len() + 1))
                    .collect();
                machine.settle(&picks);
                cuts += 1;
                machine.plug_in();
            }
            while machine.step().is_some() {}
            let verdict = machine.verdict.clone().unwrap();
            assert!(
                verdict.is_fine(),
                "seed {seed}: {}",
                verdict.text(&machine.ledger)
            );
            assert_eq!(machine.task, Task::Idle);
            let total: u32 = machine.accounts().unwrap().iter().map(|r| r.1).sum();
            assert_eq!(total, 200);
        }
    }
    assert!(cuts > 4000);
}

#[test]
fn a_cut_leaves_each_sector_one_of_its_writes() {
    let mut disk = initial_disk();
    let (a, b, c) = ([1u8; 64], [2u8; 64], [3u8; 64]);
    disk.write(File::Data, 0, a);
    disk.write(File::Data, 0, b);
    disk.write(File::Log, 5, c);
    let kept_log = disk.log[5];
    let groups = disk.groups();
    assert_eq!(groups.len(), 2);
    assert_eq!(groups[0].values, vec![a, b]);
    let after = disk.after_cut(&groups, &[2, 0]);
    assert_eq!((after.data[0], after.log[5]), (b, kept_log));
    assert!(after.pending.is_empty());
    // A read sees the latest write, and a sync of one file leaves the other file's writes.
    assert_eq!(*disk.read(File::Data, 0), b);
    disk.sync(File::Data);
    assert_eq!(disk.data[0], b);
    assert_eq!(disk.pending.len(), 1);
    // A write of what is there already is not a choice.
    disk.write(File::Data, 3, disk.data[3]);
    assert_eq!(disk.groups().len(), 1);
}
