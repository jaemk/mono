# Threeway and Tidepool

Two pages without a server of their own. Threeway is a daily puzzle of merging two sides of a
conflict so that a program prints what it should. Tidepool is a simulated tide pool in Boston
Harbor that runs with the real tide, the same for everyone who looks. Each is built and tested in
its own project, and `bin/side-projects.sh` copies it to `static/<name>`.

### SIDE-1
`/threeway/` and `/tidepool/` serve the pages, compressed. The same paths without the last slash
redirect (308) there, as the pages name their files relative to it.

### SIDE-2
The server keeps nothing of either. Threeway's results are in the browser's `localStorage`.
