# Paste

A page at `/paste` (paste.kominick.com) that saves a text and gives it a short link, and an api that
does the same. Anyone can read a paste; saving one needs the write token.

### PASTE-1
`GET /paste` is the editor with a new paste, `GET /paste/<code>` the same page with a saved one, read
only. The script and styles are under `/paste/static/`. `GET /` on paste.kominick.com redirects to
`/paste`. The pages ask search engines not to list them.

### PASTE-2
A code has 5 lowercase letters and digits, or one more for each time that was taken, without `l`,
`1`, `i`, `o`, and `0`, which are easy to misread.

### PASTE-3
Saving needs the write token in the `x-paste-token` header (`PASTE_WRITE_TOKEN`); without a token
configured nobody can save. A new paste asks for it when the page opens, saving asks again if it was
canceled or is refused, and then goes on. The page checks it with `GET /paste/token` and keeps it only
until it is left.

### PASTE-4
A paste is deleted 30 days after it was saved (`MAX_PASTE_AGE_SECONDS`), or once its `ttl_seconds` are
over if that is sooner. Reading it doesn't keep it longer, as the bucket deletes its text after 30 days
too and can't go by when it was read. The page offers an hour, a day, 7 days, and 30 days, and shows
until when. An expired paste is refused from then on, and a sweep every 10 minutes deletes what is
left of it.

### PASTE-5
A paste can be saved with a key (`x-paste-encryption-key`), and is then only readable with it; the
key isn't kept. The page asks for the key and says when it is wrong. A key can only have plain ascii
characters, as headers carry no others. The page says so before sending one that has more, and the
api answers 400 `bad_encryption_key`, so that a paste is never saved without the key it was given.
An address can read 30 times with a key at once, and once more every 2 seconds after that. Past that it
gets 429 `too_many_keys`, and the page says to wait a minute.

### PASTE-6
A saved paste shows as it was saved, highlighted as its type, or as text for a type the editor
doesn't have. Its link, its code, and its text can be copied, and `/paste/raw/<code>` is the text
alone. A paste with a key has no raw link, as a link can't carry the key.

### PASTE-7
`Edit a copy` turns the page into a new paste with the same text and type. It keeps the key the paste
was opened with, until that is cleared.

### PASTE-8
A page for a code with no paste answers 404 and says so. When the database or the store fails, reads
answer 500, so a paste that is only out of reach isn't taken for a missing one. Reading one with a key
answers 503 `busy` when the server is too busy with other keys.

| Route | Answer |
|---|---|
| `POST /paste/new?type=<type>&ttl_seconds=<n>` | `{"message": "success", "key": <code>}`, 401 without the token, 413 over `MAX_PASTE_BYTES` (1 MB) |
| `GET /paste/json/<code>` | `{"paste": {"key", "content", "content_type"}}`, 404 when it is missing or the key doesn't open it |
| `GET /paste/raw/<code>` | the text, 400 `decryption_key_required` when it needs a key, 404 otherwise |
| `GET /paste/token` | 204 for the write token, 401 for anything else |

### PASTE-9
The text is encrypted at rest, with the paste's key or else the server's (`PASTE_ENCRYPTION_KEY`),
and bound to its row. It is stored in S3, everything else in Postgres. A row is deleted only once
its object is gone, or old enough for the bucket to have deleted it (30 days).
