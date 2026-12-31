# Places

A search for towns in the United States and its territories by name, state, and ZIP code, or by a spot
(`crates/places`), for any site here to use, and for other services at `/places` (PLACE-9). It asks nobody, has no
database, and never fails. The weather page is the first to use it (`spec/outside.md`, OUT-3 and OUT-8).

### PLACE-1
The places are GeoNames' (CC BY 4.0, so a page that shows them credits it, with a link). The script
`bin/places-data.mjs DIR` writes `crates/places/data/places.tsv` and `zips.tsv` from its files, and is run
again when they should be newer. The two are text, so that what a refresh changes can be read. The crate's
build turns them into one compact form, with a trie of the names that shares their beginnings and their ends
(an FST), and that is what is compiled into the server.

They have every populated place in the 50 states, DC, Puerto Rico, Guam, the U.S. Virgin Islands, American
Samoa, and the Northern Mariana Islands, with its state, county, coordinates to three decimals, and
population, but not the abandoned, destroyed, and historical ones. Of places whose names are the same by
PLACE-2, in one state and county, there is the one with the most people. A place also has the other names that
GeoNames has in English or as an abbreviation (`NYC`, `Philly`), but not the historical ones.

A ZIP code belongs to the nearest place in its state with the name that the post office has for it, within 20
miles. The post office has a name once in a state, so a code that is farther from all of them belongs to the place
that the town's other codes do. A town with no place near any of its codes is a place too, one for all of them,
where they are, unless a place of that name is in the county that most of the codes are in: then the codes belong to
it. When the post office writes a name in another way (`Rio Medina` and Riomedina), that is another name
of the place.

The script has three short lists by hand: corrections of what is plainly wrong in GeoNames (a neighborhood with the
population of its city, a large township with none; a correction changes a place and never removes one), the people of
towns that only the postal codes name, and islands and capes that people search for like towns (Maui, Martha's
Vineyard, Cape Cod).

### PLACE-2
Names are compared without regard to case, accents, and punctuation, and with what is often shortened
written out: `St` and `Saint`, `Ste` and `Sainte`, `Ft` and `Fort`, `Mt` and `Mount`, and `N`, `S`, `E`, and `W`
at the start. `Mc` and what follows it are one word.

### PLACE-3
Five digits are a ZIP code, also with four more after a dash, and also after a town and state, with or
without the country and punctuation after them. One that isn't finished there is left out of the search. Its
answer is the one place that the post office names for it, where the ZIP code is. Three or four digits are the
start of ZIP codes.

### PLACE-4
A state or territory can follow the name, by its code, name, or older abbreviation (`Fla.`, `W. Va.`), after a
comma or without one, and so can the country after that, finished or not. After a comma it can be unfinished
(`Newport, Rho`), but one that is finished comes first: `MI` is Michigan, and only after that the start of
Mississippi. Without a comma, text that ends in a state is also read as a name with none (`Port Washington`), and
what fits better comes first. After a comma it is only a state, and the text as one name is tried only when the
states that are started give nothing (`Jackson, M` is Jackson, MS, and not Jackson Meadows). A state on its own
gives its largest places, but a place with that name, or one that starts so, can come first (`California` is a town
in Maryland). What follows a comma and is no state is part of the name, so `Paris, France` finds nothing.

Text that ends in the country with no state before it (`Boston, USA`, `Boston US`) is read as a name first (`Little
America`). When that finds nothing, the town is looked for as if the country was not there, misspelled too. `US` and
`United States` are only the country then, and not the start of the U.S. Virgin Islands.

When an address or a township finds nothing, its parts are looked for: `350 5th Ave, New York, NY` is in New York
City, and `Cherry Hill Township NJ` is Cherry Hill.

### PLACE-5
A place matches when the text is its name, the start of its name, or the start of a later word in it
(`Vegas`), best in that order. The order of the answer weighs that against how many people live there, so
`Port` leads to Portland before a hamlet called Port, and `Newport` to Newport, RI before Newport News. A comma
ends a name, so after one the places with exactly that name come first: `Highland, MI` is Highland and not the larger
Highland Park. Places that are equal in both are in order of name, then state, so the same text always has the same answer.

### PLACE-6
When no place with 1000 people or more matches, misspelled names are looked for: one letter wrong, missing,
extra, or swapped with the next in 4 to 7 letters, and two in 8 or more. From 6 letters on, the start of a
name counts as a match too. They come after the places whose name is exactly the text, however small, while there
is room: they can take up to half of the answer, so that they are in it. A misspelling of a name in a state that is
unfinished (`Jcakson, M`) comes after those of a state that is finished. Text that has a comma and no state or
country after it is not looked for this way.

A large place that matches by a later word of its name keeps the misspellings out only when the text is all of that
word: `Vegas` is Las Vegas, but `Settle` is not only White Settlement, so Seattle is found too.

### PLACE-7
`places::search(text, most)` gives up to `most` places: name, state code, county, latitude, longitude,
population, and the ZIP code if it was searched for. The same name in one state is told apart by the county.

### PLACE-8
A search takes a few milliseconds at most and only the first 100 letters of the text count, so that it can be
run at every key press on the one shared CPU that the site has. A search looks at no more than a fixed number of
entries of the data, a little above what the most common single letter needs (`BUDGET`), and begins no other
reading of the text once that many are spent. What is compiled in is about 4 MB and is searched as it is: nothing is
unpacked or built at the start or at the first search.

### PLACE-9
`GET https://kominick.com/places?q=TEXT` is the search for other services (`crates/mono/src/places_api.rs`). It
takes no key, and pages of any other site can read the answer. `&limit=N` asks for up to that many places, from 1 to
50, and without it there are up to 8. The answer is JSON:

    {
      "places": [
        {
          "name": "Charlestown", "state": "RI", "county": "Washington County", "zip": "02813",
          "lat": 41.401, "long": -71.661, "population": 8421, "distance_miles": null
        }
      ],
      "credit": "Place names are from GeoNames (https://www.geonames.org), CC BY 4.0."
    }

What isn't known is null. `zip` is only there when a ZIP code was searched for, and then `lat` and `long` are where
that is. A search that finds nothing, or an empty one, has no places. Whoever shows a place has to credit GeoNames,
with a link.

`GET https://kominick.com/places?at=LAT,LONG` is the other way around: the town of a spot (PLACE-10), in the same form,
with one place or none. Its `lat` and `long` are the town's and not the spot's, and `distance_miles` is how far the spot
is from there, straight over the ground and to one decimal. In the answer to a `q` it is null.

- An address (an IPv6 /64) has 60 searches at once and gets four more each second. One too many is a 429 with
  `Retry-After`.
- An address without `q` or `at`, with both, with an `at` that is no spot, or with a `limit` that is none, is a 400.
  Both have `{"error": "..."}` that says what to do.
- An answer can be cached for a day. Only the path is logged, never the search or the spot.

The weather page lists places from it while a search is typed (OUT-8). Its documentation is PLACE-11.

### PLACE-10
`places::near(lat, long)` gives the town that a spot is in or near, with no other service asked. The nearest place is
often a street of houses or a trailer park, so how many people live in a place counts too:

- The state is that of the nearest place of all.
- In that state, each place with people is taken for a circle as wide as such a town usually is (0.02 km times the
  square root of its people from the middle to the edge, 15 km at most). The spot is in the one whose middle it is
  nearest to for the size of the circle, so Hoboken isn't Jersey City. When it is in none, it is near the one with the
  nearest edge.
- A place whose people aren't known has no circle, and counts as 2 km farther than it is. So it is only the answer where
  no town is close.
- When the nearest place is more than 80 km (50 miles) away, there is no answer. A spot abroad that is closer gets the
  nearest town on this side of the border, as there are no others in the data.

Of the spots of the ZIP codes, three in four get the town that the post office names, and 999 in 1000 its state. The
others mostly get a part of that town or a neighbor. It looks at every place once, which takes about a millisecond.

### PLACE-11
`https://kominick.com/places/` is the documentation of PLACE-9, one page with no build step (`static/places`). A browser
that opens `/places` with no search is led there, and a program is still told how to ask. The homepage has a card for it.

- At the top the API can be tried. Text that is typed is searched for once the keys stop, and latitude and longitude ask
  for the town there. The page shows the address that it asks, the answer as it came, the first place on a sign, and the
  others in a list, where each can be put on the sign.
- The map has a dot for every town with people, larger ones for larger towns, and the places found are marked on it. A
  click on it asks for the town there. Alaska, Hawaii, and the territories have panels of their own around the other states.
- The rest says how to ask, what each field is, the limits, the errors, and how to credit GeoNames. A test compares it
  with the API: the example answer, the fields, the numbers, and the searches in the table.
- Without scripts the documentation is all there, and the form leads to the answer.

The dots are in `static/places/towns.bin` (46 KB), which `node bin/places-dots.mjs` writes from `places.tsv`. It is run
after `bin/places-data.mjs`, and a test fails when it wasn't.
