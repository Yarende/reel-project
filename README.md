# reel · Internet Archive addon for Stremio and Nuvio

Catalogs: Feature Films, Film Noir, Sci-Fi & Horror, Silent Films, Classic Cartoons, Classic TV.
Each supports search, paging and sorting (Most viewed, Newest added, Oldest year, A to Z).
Streams play directly from archive.org (H.264 / MP4 preferred, Ogg as fallback).

Run locally: `node server.js` then add `http://127.0.0.1:7000/manifest.json` in Stremio on the same computer.
TVs need an HTTPS URL, so deploy it (Vercel works as is: `vercel deploy`) and install `<your-url>/manifest.json`.
No dependencies; Node 18 or newer.
