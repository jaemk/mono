# Tidepool

A simulated tide pool in Boston Harbor that runs with the real tide, the same for everyone who looks.
It is a page without a server of its own, built and tested in its own project. `bin/side-projects.sh`
copies it to `static/tidepool`.

### SIDE-1
`/tidepool/` serves the page, compressed. The same path without the last slash redirects (308) there,
as the page names its files relative to it.

### SIDE-2
The server keeps nothing of it. (Threeway was here too, see [threeway.md](threeway.md).)
