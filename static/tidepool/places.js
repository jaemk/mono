// What the page has to know of each place that has a pool, by its key in src/place.rs. What it says
// about them at length is in the index.html of each.

export const PLACES = {
  quonnie: {
    zone: "America/New_York",
    at: "at the pond",
    /** Who measures, as the conditions name them. */
    gauge: "Montauk",
    airport: "Westerly airport",
    /** Where the wind comes from most often, in degrees, when nobody says. */
    wind: 225,
    /** Whether the swell of the sea gets in, and the pool is in bedrock under clear water. */
    open: false,
  },
  monterey: {
    zone: "America/Los_Angeles",
    at: "on the coast",
    gauge: "Monterey harbor",
    airport: "Monterey airport",
    buoy: "Monterey Canyon buoy",
    wind: 300,
    /** And where the waves do. */
    waves: 295,
    open: true,
  },
};
