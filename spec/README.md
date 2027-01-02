# Spec

Every feature is documented here before or as it lands, with its status.

## Feature status

Status values: `done` (implemented and covered by tests), `pending` (documented,
not yet built; the default), `research` (needs investigation or design before it
can be built). Keep each row's status current with `spec.py set`.

| Feature | Status | Spec |
|---------|--------|------|
| Komino Rooms | done | [komino-rooms.md](komino-rooms.md) |
| Komino Rules | done | [komino-rules.md](komino-rules.md) |
| Komino Interface | done | [komino-interface.md](komino-interface.md) |
| Komino Realtime | done | [komino-realtime.md](komino-realtime.md) |
| Komino Stats | done | [komino-stats.md](komino-stats.md) |
| Komino Storage | done | [komino-storage.md](komino-storage.md) |
| Komino Observers | done | [komino-observers.md](komino-observers.md) |
| Komino Sealed Reveals | done | [komino-sealed-reveals.md](komino-sealed-reveals.md) |
| Komino Settings | done | [komino-settings.md](komino-settings.md) |
| Komino Bots | done | [komino-bots.md](komino-bots.md) |
| Komino Accounts | done | [komino-accounts.md](komino-accounts.md) |
| Tick | done | [tick.md](tick.md) |
| Santa Run | done | [santa-run.md](santa-run.md) |
| Spotie | done | [spotie.md](spotie.md) |
| Paste | done | [paste.md](paste.md) |
| Nod | done | [nod.md](nod.md) |
| Detente for phones | done | [detente-web.md](detente-web.md) |
| Strata | done | [strata.md](strata.md) |
| Threeway | done | [threeway.md](threeway.md) |
| Tidepool | done | [side-projects.md](side-projects.md) |
| Tidepool checkpoints | done | [tidepool-checkpoints.md](tidepool-checkpoints.md) |
| Bells | done | [bells.md](bells.md) |
| Fireflies | done | [fireflies.md](fireflies.md) |
| Unplugged | done | [unplugged.md](unplugged.md) |
| Split brain | done | [split-brain.md](split-brain.md) |
| Herring | done | [herring.md](herring.md) |
| Drift | done | [drift.md](drift.md) |
| Plume | done | [plume.md](plume.md) |
| Outside: installing it, places, a slow weather.gov | done | [outside.md](outside.md) |
| Places: a search for towns and ZIP codes, its API and documentation | done | [places.md](places.md) |
| Database: connections, starting without it, backups | done | [database.md](database.md) |
| Watch | done | [watch.md](watch.md) |

## Conventions

- Each normative statement carries a stable ID (e.g. `FEAT-1`, `API-3`). IDs are
  append-only: retire an ID by marking it removed, never reuse the number.
- Specs are document-first: a feature is documented (status `pending`, or
  `research` if it needs design work) before implementation begins. Flip to
  `done` only once implemented and verified.
- Spec files are named `<slug>.md` and linked from the table above.
