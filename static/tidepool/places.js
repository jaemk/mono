// What the page has to know of each place that has a pool, by its key in src/place.rs. What it says
// about them at length is in the index.html of each.

export const PLACES = {
  quonnie: {
    zone: "America/New_York",
    at: "at the pond",
    /** Who measures, as the conditions name them. */
    gauge: "Montauk",
    /** Others that the temperature of the water or the waves can be from, by what a reading calls them. */
    stations: { 413413071270400: "Wickford Harbor" },
    airport: "Westerly airport",
    /** Where the wind comes from most often, in degrees, when nobody says. */
    wind: 225,
    /** Whether the swell of the sea gets in. */
    open: false,
    /** How clear the water is. */
    clear: 0,
    /** What the rock is, in the order of `Ground` in src/place.rs. */
    ground: 0,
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
    clear: 1,
    ground: 1,
  },
  oahu: {
    zone: "Pacific/Honolulu",
    at: "on the coast",
    gauge: "Mokuoloe",
    airport: "Kaneohe Bay airfield",
    buoy: "Mokapu buoy",
    // The trade wind.
    wind: 65,
    waves: 65,
    open: true,
    clear: 1.5,
    ground: 2,
    /** Whether the sun can go by overhead, so that a picture of the sky has to look straight up. */
    overhead: true,
  },
  "bar-harbor": {
    zone: "America/New_York",
    at: "on the coast",
    gauge: "Bar Harbor",
    airport: "Bar Harbor airport",
    // The nearest one that works, of two.
    buoy: "Gulf of Maine buoy",
    wind: 225,
    waves: 165,
    open: true,
    clear: 0.6,
    ground: 3,
  },
  porthleven: {
    zone: "Europe/London",
    /** The language that has a name for the time there in summer. */
    speaks: "en-GB",
    at: "on the coast",
    gauge: "Newlyn",
    // The gauge has no thermometer.
    water: "Porthleven buoy",
    stations: { 75: "Penzance buoy" },
    airport: "Culdrose airfield",
    buoy: "Porthleven buoy",
    wind: 240,
    waves: 245,
    open: true,
    clear: 1,
    ground: 4,
    /** The angle that the layers of the slate run at, as in src/rock.rs. */
    lean: 0.682,
  },
};
