//! A small database on a simulated disk, whose power can be cut at any moment (UNPLUGGED-2).
//! The engine has no clock and no random numbers, so the same steps always give the same bytes.

pub mod check;
pub mod design;
pub mod disk;
pub mod log;
pub mod machine;
pub mod page;
pub mod puzzles;
pub mod tree;
pub mod view;
#[cfg(target_arch = "wasm32")]
mod wasm;
