//! What happens by itself: rounds start, letters arrive, reminders and mail go out, and what ended
//! is deleted.

use crate::error::Result;
use crate::{accounts, email, groups, invitations, letters, limits, mails, rounds, safety, State};

/// What a sweep did.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Swept {
    pub rounds: u64,
    pub letters: u64,
    pub reminders: u64,
    pub mails: u64,
}

pub async fn run(state: &State) -> Result<Swept> {
    let rounds = rounds::start_due(&state.db).await?;
    let letters = letters::announce(&state.db).await?;
    let reminders = rounds::remind(&state.db).await?;
    mails::tell_operator(state).await?;
    Ok(Swept {
        rounds,
        letters,
        reminders,
        mails: mails::send_queued(state).await?,
    })
}

/// The hourly cleanup, returning how many rows it deleted.
pub async fn cleanup(state: &State) -> Result<u64> {
    let db = &state.db;
    Ok(accounts::sweep(db).await?
        + email::sweep(db).await?
        + limits::sweep(db).await?
        + groups::sweep(db).await?
        + invitations::sweep(db).await?
        + mails::sweep(db).await?
        + safety::sweep(db).await?)
}
