//! What `build.rs` and the crate both include, so that the keys it makes and the keys that are
//! searched for are made by the same code.

// Each side uses some of it.
#![allow(dead_code)]

pub mod format;
pub mod states;
pub mod text;
