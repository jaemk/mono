# Outside

The weather page at outside.kominick.com (`crates/mono/src/outside.rs`, `templates/outside.html`,
`static/outside`). Its forecast, alerts, and radar are from before this spec, and are not described here.

### OUT-1
The page links a web app manifest (`/static/outside/manifest.webmanifest`: name `outside`, start url and
scope `/`, standalone display) with 192px, 512px, and maskable 512px icons, so it can be installed to a
home screen or desktop. It opens at the last place chosen (OUT-4). There is no service worker.

### OUT-2
Installed, the page loads again when it is come back to more than an hour after it was loaded, as an
installed page can have no button for that.

### OUT-3
`GET /?q=TEXT` lists up to 8 places in the United States and its territories that match a town, a ZIP
code, or a town and its state (`Denver, CO`, also without the comma: a name that is exactly the text comes
before one with a state after it). A place is given with its state or territory, and its county. The places are GeoNames', asked of Open-Meteo (`PLACES_API_URL`) by the server
and kept for a day, so Open-Meteo learns nothing of the visitor. Anything but a browser gets the list as
text, a `?at=` address with each. When Open-Meteo doesn't answer the page says so, with a 502.

The search is Open-Meteo's free API, whose [terms](https://open-meteo.com/en/terms) are for pages without
ads or subscriptions, and for less than 600 calls a minute, 5,000 an hour, 10,000 a day, and 300,000 a
month. Each machine asks at most 60 times at once and then once a minute, 1,500 a day, and nothing for 10
minutes after Open-Meteo has answered 429. Past that the page says that the search isn't working, with
a 502. The page links Open-Meteo, GeoNames, and their license.

### OUT-4
A place chosen from a search, from the saved ones, or by `Use my location` is remembered, and `/` shows
it from then on. `/?at=LAT,LONG` shows a spot without choosing it, so opening a link changes nothing.
Charlestown is always offered, and choosing it makes `/` show Charlestown again. A spot that the National
Weather Service has no forecasts for is not remembered.

### OUT-5
Up to 8 places can be saved. They are listed with Charlestown under the page's title, the one shown
marked, and the one shown can be saved or removed. A place keeps the name it was found by.

### OUT-6
The saved places and the last one chosen are in the cookie `outside`, and nowhere on the server: base64 of
JSON, http only, for a year from the last time `/` was opened. Spots are kept to two decimals, about half a
mile. What is not a place in it is left out. Only pages go by the cookie, not the plain text.
`POST /outside/places` changes it, with one of `go`, `save`, or `remove`, each a place as `LAT,LONG NAME`
(`go=home` for Charlestown), and `located=1` with the browser's own location, then leads to the place. A form on
another site can't change it.

### OUT-7
While the last place chosen is the browser's location and it is the one shown, the page looks again where
it is, if the browser allows that without asking. When that is more than 0.02 degrees away (about 1.4 miles;
a forecast is for a square of 1.5) it goes there.
