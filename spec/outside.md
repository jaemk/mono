# Outside

The weather page at outside.kominick.com (`crates/mono/src/outside.rs`, `templates/outside.html`,
`static/outside`). Its forecast, alerts, and radar are from before this spec, and are not described here.

### OUT-1
The page links a web app manifest (`/static/outside/manifest.webmanifest`: name `outside`, start url and
scope `/`, standalone display) with 192px, 512px, and maskable 512px icons, so it can be installed to a
home screen or desktop. It opens at Charlestown. There is no service worker.

### OUT-2
Installed, the page loads again when it is come back to more than an hour after it was loaded, as an
installed page can have no button for that.
