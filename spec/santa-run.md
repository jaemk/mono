# Santa Run

A static page for each year's santa run, at `/santa-run/<year>`. The 2026 page maps the five
CRFD (Charlestown-Richmond Fire Department) santa runs in Charlestown, RI with turn-by-turn
steps, street and address search, and a scrubber that plays a run back.

## Serving

### SANTA-1
`GET /santa-run/2026` serves the 2026 page, `GET /santa-run/2026/routes.json` its reviewed
routes, and `GET /santa-run/2026/page.css` its Tailwind classes, built from the page by
`bin/santa-css.sh`. `GET /santa-run/2026/` redirects (308) to `/santa-run/2026`.
`GET /santa-run` and `GET /santa-run/` redirect (307) to the current year's page. No other
route exists under `/santa-run`.

### SANTA-2
The server keeps no state for santa-run: no database, no cookies, no config flag.
`routes.json` is checked in: the page's own export (`exportSantaRoutes()`) of a clean live
load, reviewed by hand. The page draws it by default.

### SANTA-7
With `?source=live` (the `Load live` button sets it, `Use saved` clears it), or when
`routes.json` can't be loaded or is missing a run, the page builds its routes in the
browser from OpenStreetMap data (Overpass, falling back to Photon geocoding) and OSRM
routing, and keeps a clean result in `localStorage` for 7 days. In live mode `Refresh`
clears that cache and routes again.

### SANTA-11
The page's header, its title, and its share preview say when the runs were held. The 2026 runs
were on Saturday, December 19, 2026; the page stays up as a record of them.

### SANTA-8
The page credits OpenStreetMap contributors (linking the ODbL copyright page) in its footer
and in the map's attribution.

### SANTA-9
The basemaps need no API key: `Streets` is the OpenStreetMap standard tile layer and
`Satellite` is the public domain USGS National Map imagery (cached to zoom 16, scaled up
to 19), credited in the attribution.

## Live route loading (2026)

### SANTA-3
Each run ends its load in one of three states, shown as a badge on its row:
- loaded: every turn was placed and every leg was routed on roads (no badge)
- `Approximate`: the run drew, but some turns were not found, road data was unavailable
  (turns placed by street name), or some legs are straight lines; the row says which
- `Failed`: no route, or one shorter than 0.25 mi; nothing is drawn and the row says why

### SANTA-4
The progress pill says `All 5 CRFD Santa Runs ready!` only when every run loaded cleanly,
and only then are the routes cached. Otherwise it shows how many runs loaded, names the
failed and approximate runs, and offers a retry.

### SANTA-5
Clicking an expanded run's header collapses its steps and unfocuses it. `All`, `None`, and
unchecking the focused run collapse it too.

### SANTA-10
Every checked run is drawn in full color, including while another run is expanded; the
expanded run is drawn slightly heavier and on top. Unchecked runs stay on the map, dimmed
and underneath the checked runs.

### SANTA-6
A run's time estimate is its routed length at a parade pace of 10-12 mph (5-6 min per mile),
with no allowance for stops.

## Finding an address

### SANTA-12
A street of the runs is found on the page itself. Anything else is looked up at Nominatim, in southern
Rhode Island only, and in Charlestown unless the text names the town or the state.
