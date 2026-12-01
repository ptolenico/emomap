# Affect Routes

A small web app for mapping delivery routes in Vienna. You draw each route as a single line and then mark how each stretch of it felt, using the Affect Lines styles: neutral, happiness, sadness, fear, disgust, anger and surprise.

It is a static site: HTML, CSS and JavaScript with no build step and no server code. Everything runs in the browser.

## Files

| File                           | What it is                                                                 |
| ------------------------------ | -------------------------------------------------------------------------- |
| `index.html`                   | The app page                                                               |
| `app.js`                       | Drawing, painting, editing, import/export                                  |
| `app.css`                      | Interface styles                                                           |
| `emotion-lines.js`             | The line-style generator (same file as in Affect Lines)                    |
| `style.json`                   | Basemap style (OpenFreeMap vector tiles, no API key), editable in Maputnik |
| `style-raster-basemap-at.json` | Alternative raster basemap: basemap.at grey (no API key)                   |
| `style-fallback.js`            | Copy of `style.json`, used only when the page is opened from disk          |
| `vendor/`                      | MapLibre GL JS 5.24.0 (self-hosted, BSD-3 licence)                         |
| `fonts/`                       | Comic Neue (self-hosted, SIL OFL)                                          |

MapLibre and the fonts are served from your own server. No Google Fonts or CDN requests are made, which keeps the page simpler under GDPR. The only third-party requests are for the map tiles and label fonts from OpenFreeMap, or from basemap.at if you use the raster style.

## Run it

Serve the folder with any static web server:

```sh
cd affect-routes
python3 -m http.server 8000
# open http://localhost:8000
```

To host it, upload the whole folder to your web space, for example under `cartolab.at/affect-routes/`.

If you open `index.html` straight from disk (`file://`), the browser blocks `style.json`. The app then uses `style-fallback.js`, a copy of the same style, so it still works. Changes you make in Maputnik only show up when the app is served over http(s).

## Using it

| Action                      | How                                                                                                                                                                                                                                                                                                               |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Draw a route                | **Draw** (`D`), click points on the map, then double-click or press `Enter` (or tap **Finish**). `Backspace` removes the last point; `Esc` cancels.                                                                                                                                                               |
| Paint a stretch             | **Paint** (`P`), choose a feeling (`1`–`7`), click the route where the stretch starts, then where it ends. Painting over a stretch replaces it. **Neutral** resets it to neutral.                                                                                                                                 |
| Change a stretch            | Under **Stretches**, pick a new feeling or click **Clear**. Hovering a row highlights that stretch on the map.                                                                                                                                                                                                    |
| Remove part of a route      | **Cut** (`C`), or **Cut part** on the selected route: click where the unwanted part starts, then where it ends. Clicks near an end snap to it. Cutting at an end shortens the route; cutting in the middle splits it into two routes; cutting the whole route deletes it. Painted stretches stay where they were. |
| Remove one stretch          | Under **Stretches**, click **Remove** to cut that stretch out of the route (same rules as Cut).                                                                                                                                                                                                                   |
| Move or delete points       | **Edit** (`E`): drag a point to move it; double-click a point to delete it.                                                                                                                                                                                                                                       |
| Delete a route              | **Delete** next to a route's name, then **Delete?** to confirm. You can also select a route and press `Delete` (or `Backspace` in Edit mode). **Delete all routes** in Data clears everything after a confirmation click. Undo brings deleted routes back.                                                        |
| Add to a route              | **Extend** on the selected route, then keep clicking. Painted stretches keep their distances.                                                                                                                                                                                                                     |
| Undo                        | `Ctrl`/`Cmd` + `Z` or **Undo**                                                                                                                                                                                                                                                                                    |
| View                        | Switch between animated and static lines, set the line scale, and fade the basemap.                                                                                                                                                                                                                               |
| Disgust and surprise shapes | Choose them under **Shapes for disgust and surprise**.                                                                                                                                                                                                                                                            |

Each route stays a single LineString. Painted stretches are stored as fractions of the route's length, so moving a point doesn't break them.

Work is saved in the browser automatically (`localStorage`), which means it only exists on that device and in that browser. Use **Export GeoJSON** to keep or share it.

## Gallery

**Submit to gallery…** publishes the current routes so every visitor sees them under **Gallery**. Submissions are stored by `api/routes.php` in `data/routes.json` (PHP needed on the server; `data/` is blocked from direct access by its `.htaccess`).

To delete submissions, set an admin password once on the server:

1. Copy `api/config.example.php` to `api/config.php`.
2. Replace `change-me` with a password of your choice.

Then click **Manage** in the Gallery, enter the password, and each submission gets a **Delete** button (click it twice to confirm). **Done** locks it again; so does reloading the page. `api/config.php` is ignored by git, so the password never lands in the repository — upload it to the server separately.

## Data format

**Export GeoJSON** writes a FeatureCollection with two kinds of features:

- `kind: "route"`: the whole route as one LineString. It has `name`, `length_m`, and a `segments` array that covers the full route: `{ emotion, shape, from, to, from_m, to_m }`. `from`/`to` are fractions of the length (0–1); `from_m`/`to_m` are metres.
- `kind: "segment"`: one LineString per stretch, with the same properties plus `route_id` and `order`. These are handy for styling or analysis in QGIS.

**Import GeoJSON** reads route features back, painted stretches included. It also accepts any plain LineString or MultiLineString, which comes in as a neutral route.

**Import GPX** reads tracks and routes from a `.gpx` file (from a phone app, Strava, Komoot, a bike computer…). Each track segment and each route becomes a neutral route, named after the track. GPS recordings are cleaned on the way in: jitter is averaged out over about 12 m and points that don't change the shape by more than 5 m are dropped, so a recording with thousands of points becomes a route with a few dozen that is easy to paint and edit. Waypoints are ignored.

**Export image…** saves the current view as PNG or JPEG. You can add a title block (with the date, number of routes and total km), a legend of the feelings on the map, and choose whether to include the basemap. Resolution can be 1× (screen), 2× or 3× (print). The basemap is re-rendered at the chosen resolution, and the lines are drawn as vectors, so they stay sharp. The map credit is always included.

**Export SVG (lines)** saves just the lines, positioned as in the current view, for Illustrator.

## Basemap style

Neither basemap needs an API key or an account.

### Default: `style.json` (vector, OpenFreeMap)

The map uses free vector tiles from [OpenFreeMap](https://openfreemap.org), built from OpenStreetMap data in the OpenMapTiles schema. The style is written for this app:

- pale paper background, very light green for parks and grass, soft blue-grey water
- white streets with faint casings, and footpaths and rail as light dashes
- buildings appear from zoom 13
- quiet grey labels for streets (German names first), district names and water, using OpenFreeMap's Noto Sans fonts

To change the look:

1. Open [Maputnik](https://maplibre.org/maputnik/) and choose **Open → Upload** with `style.json`.
2. Change colours, widths or labels, or add layers from the same `openmaptiles` source.
3. Export the style and replace `style.json` on the server.

If you want the map to still work when the page is opened straight from disk, also update `style-fallback.js`. It is just `window.AFFECT_ROUTES_FALLBACK_STYLE = ` followed by the style JSON.

The map opens at the style's `center` and `zoom` (Vienna, including Favoriten).

The app's **Basemap** slider lays a paper-coloured veil over the basemap, underneath the routes. It works the same with any style.

OpenFreeMap requires this attribution, which the style includes: *OpenFreeMap © OpenMapTiles Data from OpenStreetMap*. The service is free and runs on donations. Read its [terms](https://openfreemap.org/tos/) before a public launch. If you expect heavy use, you can self-host the tiles, since OpenFreeMap is open source.

### Alternative: `style-raster-basemap-at.json` (raster, basemap.at grey)

This is the official Austrian grey basemap (*bmapgrau*), released under CC BY 4.0 with the attribution *Datenquelle: basemap.at*. It only covers Austria. To try it without changing any files, open:

```
index.html?style=style-raster-basemap-at.json
```

To make it the default, rename it to `style.json`.

You can load any other style file in this folder the same way, as long as its name ends in `.json`.

## Privacy

Delivery routes can reveal where people live and work. Before exporting or sharing:

- trim route starts and ends near homes or pick-up points
- use route names that don't identify anyone

Nothing is sent to a server by the app itself. Data stays in the browser until someone exports it.

## Using the line generator elsewhere

```js
EmotionLines.renderPoints([[x, y], ...], 'fear', { scale: 1.4, time: null })
// → SVG markup string; pass time in seconds to get an animation frame
```

Supported emotions: `neutral`, `happiness`, `sadness`, `fear`, `disgust` (`recoil` | `retch` | `loops`), `anger`, `surprise` (`startle` | `gasp` | `jolt`).
