//! The B+tree in memory, as bytes of pages. The root is always page 0. Pages are never freed
//! (UNPLUGGED-5, UNPLUGGED-6).

use crate::page::{BRANCH_KEYS, Bytes, LEAF_ROWS, MAX_PAGES, Name, Node, PAGE};

/// The most accounts there can be.
pub const MAX_ACCOUNTS: usize = 12;

pub type Accounts = Vec<(Name, u32)>;

/// The pages in memory.
#[derive(Clone, PartialEq, Eq)]
pub struct Pages {
    pub bytes: [Bytes; MAX_PAGES],
    /// The pages changed since `take_changed`.
    changed: u32,
}

impl std::fmt::Debug for Pages {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Pages({:?})", self.accounts())
    }
}

impl Default for Pages {
    fn default() -> Self {
        Pages {
            bytes: [[0; PAGE]; MAX_PAGES],
            changed: 0,
        }
    }
}

/// The tree cannot be read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Unreadable;

/// Why a transaction is not done.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Refused {
    NoAccount(Name),
    Itself,
    Nothing,
    /// An account is opened with no coins.
    Empty,
    TooMany(Name, u32),
    Taken(Name),
    TwelveAccounts,
    BadName,
    Unreadable,
    NoRoom,
    LogFull,
}

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Refused::NoAccount(name) => write!(f, "There is no account {name}."),
            Refused::Itself => f.write_str("An account can't pay itself."),
            Refused::Nothing => f.write_str("A payment has to be of at least 1 coin."),
            Refused::Empty => f.write_str("A new account has to start with at least 1 coin."),
            Refused::TooMany(name, 1) => write!(f, "{name} has only 1 coin."),
            Refused::TooMany(name, has) => write!(f, "{name} has only {has} coins."),
            Refused::Taken(name) => write!(f, "There is an account {name} already."),
            Refused::TwelveAccounts => f.write_str("There can be 12 accounts at most."),
            Refused::BadName => f.write_str("A name is 1 to 12 letters."),
            Refused::Unreadable => f.write_str("The database can't be read."),
            Refused::NoRoom => f.write_str("There is no room for another page."),
            Refused::LogFull => f.write_str("The log is full."),
        }
    }
}

impl Pages {
    pub fn node(&self, page: u8) -> Result<Node, Unreadable> {
        Node::parse(&self.bytes[usize::from(page)]).ok_or(Unreadable)
    }

    /// Puts a page in memory. A page that does not change is not counted as changed.
    pub fn put(&mut self, page: u8, node: &Node) {
        let bytes = node.bytes();
        if self.bytes[usize::from(page)] != bytes {
            self.bytes[usize::from(page)] = bytes;
            self.changed |= 1 << page;
        }
    }

    /// Replaces a page with bytes from the log.
    pub fn replace(&mut self, page: u8, bytes: Bytes) {
        self.bytes[usize::from(page)] = bytes;
    }

    /// The pages changed since the last call, in order.
    pub fn take_changed(&mut self) -> Vec<u8> {
        let changed = std::mem::take(&mut self.changed);
        (0..MAX_PAGES as u8)
            .filter(|p| changed & (1 << p) != 0)
            .collect()
    }

    /// Every account in order, or `Unreadable` when anything in the tree is wrong: a page that is
    /// not one, a child that is out of range or reached twice, a row outside what its parent says.
    pub fn accounts(&self) -> Result<Accounts, Unreadable> {
        let mut rows = Vec::new();
        let mut seen = 0u32;
        self.walk(0, None, None, &mut seen, 0, &mut rows)?;
        Ok(rows)
    }

    fn walk(
        &self,
        page: u8,
        low: Option<Name>,
        high: Option<Name>,
        seen: &mut u32,
        depth: usize,
        rows: &mut Accounts,
    ) -> Result<(), Unreadable> {
        if depth > 4 || *seen & (1 << page) != 0 {
            return Err(Unreadable);
        }
        *seen |= 1 << page;
        match self.node(page)? {
            Node::Leaf(leaf) => {
                for &(name, coins) in &leaf {
                    if low.is_some_and(|l| name < l) || high.is_some_and(|h| name >= h) {
                        return Err(Unreadable);
                    }
                    rows.push((name, coins));
                }
            }
            Node::Branch { keys, kids } => {
                for (i, &kid) in kids.iter().enumerate() {
                    let below = if i == 0 { low } else { Some(keys[i - 1]) };
                    let above = if i == keys.len() { high } else { Some(keys[i]) };
                    self.walk(kid, below, above, seen, depth + 1, rows)?;
                }
            }
        }
        Ok(())
    }

    /// The next free page, found by walking the tree.
    pub fn next_free(&self) -> Result<u8, Unreadable> {
        self.accounts()?;
        let mut last = 0;
        let mut at = vec![0u8];
        while let Some(page) = at.pop() {
            last = last.max(page);
            if let Node::Branch { kids, .. } = self.node(page)? {
                at.extend(kids);
            }
        }
        Ok(last + 1)
    }

    /// The pages from the root to the leaf that holds `name`'s place, with the child taken in each
    /// branch.
    fn find(&self, name: Name) -> Result<(Vec<(u8, usize)>, u8), Unreadable> {
        let (mut path, mut page) = (Vec::new(), 0u8);
        for _ in 0..5 {
            match self.node(page)? {
                Node::Leaf(_) => return Ok((path, page)),
                Node::Branch { keys, kids } => {
                    let child = keys.iter().take_while(|&&k| name >= k).count();
                    path.push((page, child));
                    page = kids[child];
                }
            }
        }
        Err(Unreadable)
    }

    fn balance(&self, name: Name) -> Result<Option<u32>, Unreadable> {
        let (_, leaf) = self.find(name)?;
        let Node::Leaf(rows) = self.node(leaf)? else {
            return Err(Unreadable);
        };
        Ok(rows.iter().find(|r| r.0 == name).map(|r| r.1))
    }

    /// Changes the coins of an account that is there.
    fn adjust(&mut self, name: Name, f: impl Fn(u32) -> u32) -> Result<(), Unreadable> {
        let (_, leaf) = self.find(name)?;
        let Node::Leaf(mut rows) = self.node(leaf)? else {
            return Err(Unreadable);
        };
        for row in &mut rows {
            if row.0 == name {
                row.1 = f(row.1);
            }
        }
        self.put(leaf, &Node::Leaf(rows));
        Ok(())
    }

    /// `from` pays `to`, `coins` of them.
    pub fn pay(&mut self, from: Name, to: Name, coins: u32) -> Result<(), Refused> {
        let has = self
            .balance(from)
            .map_err(|_| Refused::Unreadable)?
            .ok_or(Refused::NoAccount(from))?;
        self.balance(to)
            .map_err(|_| Refused::Unreadable)?
            .ok_or(Refused::NoAccount(to))?;
        if from == to {
            return Err(Refused::Itself);
        }
        if coins == 0 {
            return Err(Refused::Nothing);
        }
        if coins > has {
            return Err(Refused::TooMany(from, has));
        }
        let broken = |_| Refused::Unreadable;
        self.adjust(from, |c| c - coins).map_err(broken)?;
        self.adjust(to, |c| c + coins).map_err(broken)
    }

    /// `from` makes the account `name` with `coins` of its own.
    pub fn open(&mut self, from: Name, name: Name, coins: u32) -> Result<(), Refused> {
        if coins == 0 {
            return Err(Refused::Empty);
        }
        self.open_up_to(from, name, coins, MAX_ACCOUNTS)
    }

    /// `open`, with another most accounts than the database has, which a tree that is taller than
    /// this one ever gets can be tried with.
    pub fn open_up_to(
        &mut self,
        from: Name,
        name: Name,
        coins: u32,
        most: usize,
    ) -> Result<(), Refused> {
        let broken = |_| Refused::Unreadable;
        let has = self
            .balance(from)
            .map_err(broken)?
            .ok_or(Refused::NoAccount(from))?;
        if self.balance(name).map_err(broken)?.is_some() {
            return Err(Refused::Taken(name));
        }
        if self.accounts().map_err(broken)?.len() >= most {
            return Err(Refused::TwelveAccounts);
        }
        if coins > has {
            return Err(Refused::TooMany(from, has));
        }
        let mut next = self.next_free().map_err(broken)?;
        self.adjust(from, |c| c - coins).map_err(broken)?;
        let (path, leaf) = self.find(name).map_err(broken)?;
        let Node::Leaf(mut rows) = self.node(leaf).map_err(broken)? else {
            return Err(Refused::Unreadable);
        };
        let at = rows.partition_point(|r| r.0 < name);
        rows.insert(at, (name, coins));
        if rows.len() <= LEAF_ROWS {
            self.put(leaf, &Node::Leaf(rows));
            return Ok(());
        }
        let right = rows.split_off(3);
        let (key, new) = (right[0].0, take(&mut next)?);
        self.put(leaf, &Node::Leaf(rows));
        self.put(new, &Node::Leaf(right));
        self.push_up(&path, key, new, &mut next)
    }

    /// A page has split: `new` holds what is at and above `key`, and goes next to the page that
    /// split, in the branch that is last in `path`.
    fn push_up(
        &mut self,
        path: &[(u8, usize)],
        key: Name,
        new: u8,
        next: &mut u8,
    ) -> Result<(), Refused> {
        let broken = |_| Refused::Unreadable;
        let Some((&(parent, child), above)) = path.split_last() else {
            return Err(Refused::Unreadable);
        };
        let Node::Branch { mut keys, mut kids } = self.node(parent).map_err(broken)? else {
            return Err(Refused::Unreadable);
        };
        keys.insert(child, key);
        kids.insert(child + 1, new);
        if keys.len() <= BRANCH_KEYS {
            self.put(parent, &Node::Branch { keys, kids });
            return Ok(());
        }
        // Five keys and six children: two keys and three children to each side, one key up.
        let right_keys = keys.split_off(3);
        let up = keys.pop().expect("three keys");
        let right_kids = kids.split_off(3);
        let right = Node::Branch {
            keys: right_keys,
            kids: right_kids,
        };
        let left = Node::Branch { keys, kids };
        if above.is_empty() {
            // The root stays page 0: what it held moves to two new pages.
            let (l, r) = (take(next)?, take(next)?);
            self.put(l, &left);
            self.put(r, &right);
            self.put(
                parent,
                &Node::Branch {
                    keys: vec![up],
                    kids: vec![l, r],
                },
            );
            return Ok(());
        }
        let sibling = take(next)?;
        self.put(parent, &left);
        self.put(sibling, &right);
        self.push_up(above, up, sibling, next)
    }
}

fn take(next: &mut u8) -> Result<u8, Refused> {
    if usize::from(*next) >= MAX_PAGES {
        return Err(Refused::NoRoom);
    }
    *next += 1;
    Ok(*next - 1)
}

/// The database that starts: 200 coins in three leaves and a root (UNPLUGGED-6).
pub fn initial() -> Pages {
    let mut pages = Pages::default();
    let n = |s: &str| Name::new(s).expect("a name");
    let leaves = [
        [("Ana", 30), ("Ben", 10), ("Cleo", 25)],
        [("Dov", 15), ("Ema", 40), ("Finn", 5)],
        [("Gus", 20), ("Hana", 35), ("Ivo", 20)],
    ];
    for (i, rows) in leaves.iter().enumerate() {
        let rows = rows.iter().map(|&(name, coins)| (n(name), coins)).collect();
        pages.put(1 + i as u8, &Node::Leaf(rows));
    }
    pages.put(
        0,
        &Node::Branch {
            keys: vec![n("Dov"), n("Gus")],
            kids: vec![1, 2, 3],
        },
    );
    pages.take_changed();
    pages
}
