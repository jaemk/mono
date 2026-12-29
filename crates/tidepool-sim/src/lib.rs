//! Tide pools in Quonochontaug Pond, Rhode Island, in Monterey, California, on Oahu, Hawaii,
//! and near Bar Harbor, Maine. What is in one is a function of the clock and of what was
//! measured around it, and nothing else, so everyone who looks sees the same animals doing
//! the same things.

pub mod animal;
pub mod chapter;
pub mod checkpoint;
pub mod log;
pub mod math;
pub mod names;
pub mod place;
pub mod pool;
pub mod pose;
pub mod readings;
pub mod rock;
pub mod rules;
pub mod simulation;
pub mod sky;
pub mod surroundings;
pub mod tide;
#[cfg(target_arch = "wasm32")]
mod wasm;
pub mod world;
