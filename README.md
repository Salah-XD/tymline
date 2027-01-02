<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo-dark.png">
    <img src="docs/logo-light.png" width="420" alt="Tymline: Timeline Animator">
  </picture>
</h1>

<p align="center"><strong>"I thought I barely travelled this year… so I mapped every KM."</strong></p>

Turn your Google Maps Timeline into the vertical travel-map video that is all over Instagram, TikTok and YouTube Shorts. It is free, has no watermark, and works anywhere in the world.

<p align="center"><strong>👉 <a href="https://tymline.app">Make yours in the browser</a></strong></p>

<p align="center"><img src="docs/demo.gif" width="300" alt="Demo: glowing routes drawn over a satellite map of India with a running kilometre counter"></p>

<p align="center"><sub>The demo traveller is made up.</sub></p>

- 🛰️ Real satellite imagery with 3D-looking terrain, from free and open data
- 🎥 A camera that follows you, slows into each stop and pulls back between trips
- 🌈 One glowing colour per trip, with a live km counter
- 🏍️ Bike, car, bus, train, ferry and plane icons, taken from your own data
- 📊 Final card with total km, trips, places and states or countries
- 🤖 Finds your trips and names them by itself
- 📱 1080×1920, ready for Reels, Shorts and TikTok
- 🎛️ Change or switch off almost everything: opening text, trips, colours, map look, labels, stats, shape and length
- 🔒 Your Timeline file is never uploaded: the video is made on your own device

## Use the website

**https://tymline.app**

1. [Export your Timeline file](#get-your-timeline-file) from your phone.
2. Drop it on the page. The preview shows your own trips at once.
3. Change what you like, then press **Make my video**.

There is no server behind it. The page is a set of static files, and your browser does all the work, including the video encoding. Use a recent Chrome, Edge or Safari.

If it is useful to you, please ⭐ star this repository so that other people can find it.

## Get your Timeline file

**Android:** Settings → Location → Location services → Timeline → **Export Timeline data**

**iPhone:** Google Maps → your profile picture → Settings → Personal content → **Export Timeline data**

Menu names vary a little between phones. The older Google Takeout format is not supported.

## Use it from the command line

The Python version makes a similar video, with simpler camera moves and fewer settings, but with sharper imagery outside South Asia. You need Python 3.10 or newer.

```bash
git clone https://github.com/Salah-XD/tymline
cd tymline
pip install .

timeline-animator Timeline.json --list     # check the trips it found
timeline-animator Timeline.json            # make travel-map.mp4
```

The first run downloads map data for your area. Later runs reuse it.

No Timeline file yet? Try it with the made-up traveller:

```bash
python examples/make_sample.py sample.json
timeline-animator sample.json
```

Three more made-up travellers are in [`examples/world`](examples/world): Europe from London, the Americas from New York, and Asia, the Pacific and Africa from Singapore. They work on the website too.

## Command line options

| Option | What it does |
|---|---|
| `--list` | Print the trips and stop |
| `--rename '3=Goa with friends'` | Rename trip 3 (repeatable) |
| `--skip 5` | Leave out trip 5 (repeatable) |
| `--via '3=15.9,73.7;16.4,73.4'` | GPS gap drawn as a straight line on trip 3? Bend it through these points |
| `--hide-home` | Do not label your home town |
| `--seconds 28` | Aim for a video length |
| `--hook 'line one\|line two\|big line'` | Change the opening text |
| `--no-hook` | No opening text |
| `--year 2025` | Pick a year (default: the latest; the one before it in January and February) |
| `--style terrain` | Drawn terrain in place of satellite imagery |
| `--home LAT,LNG` | Set home if it is detected wrongly |
| `--home-radius 35` | How far from home a trip starts, in km |
| `--include-latest` | Keep a trip you were still on when you exported |

The video has no sound on purpose: add a trending song inside Instagram, where it is licensed and helps your reach.

## Privacy

**Your Timeline file shows where you live and work. Never share it, and never attach it to a GitHub issue.**

- The file is read on your device only. Neither version sends your location points anywhere.
- Both download map squares for the area you travelled in. The server that hosts them can see roughly which area that is. The website loads them only from its own address and has no analytics.
- Your exact home is never drawn. Routes start at your town's centre, and points within 4 km of it are removed.
- A trip that was still going on when you exported is off by default, so you do not post where you are right now.
- `--hide-home` removes the label, but the routes still meet near your town.

## How accurate is it?

- Trip distance adds up straight lines between your GPS points, so real road distance is usually a bit higher. Travel around home uses Google's own figures. The total will differ from the one Google shows.
- Where GPS dropped out, the drawn route borrows a road from your other trips when it can. Otherwise you see a straight line. On the website, a road trip's gap that would cross the sea is led round the coast instead, which is a guess at the road. This does not change the km.
- Vehicle types are Google's guesses.

## Known limits

- iPhone support follows the known export layout but has only been tested with generated files. Reports are welcome, without your data.
- Trips that cross the 180° line in the Pacific are not drawn properly.
- The website's map is about 300 m per pixel in South Asia and 600 m elsewhere, so small trips outside South Asia look softer.
- On the command line, very large areas use drawn terrain, because satellite imagery would take too long to download.
- Only state lines inside the countries you visited are drawn, not international borders.

## Contributing

Ideas that would help: photos or clips at each stop, a video clip as the opening, more map styles, and more export formats.

```bash
pip install -e '.[dev]'
pytest                                   # Python
node --test tests/web/data.test.mjs      # website
python -m http.server -d web 8000        # run the site at localhost:8000
```

The website is plain JavaScript in `web/` and runs from there as it is. For hosting, `node tools/pack_site.mjs` writes `dist/`, the same site with its map tiles grouped into fewer files. `tools/` holds the scripts that made its map tiles and town list.

Use `examples/make_sample.py` for test data. Please never commit a real Timeline file.

## Credits

- Imagery: © [ESA WorldCover](https://esa-worldcover.org) project 2021, contains modified Copernicus Sentinel data (CC BY 4.0)
- Terrain: [Mapzen / AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/)
- Coastlines and state lines: [Natural Earth](https://www.naturalearthdata.com)
- Town names: [GeoNames](https://www.geonames.org) (CC BY 4.0), through `geonamescache`
- Video encoding: [Mediabunny](https://mediabunny.dev) (MPL 2.0)
- Font: [Inter](https://rsms.me/inter/) (SIL Open Font License)

Please keep the small imagery credit on the last screen when you share a video.

Code is under the [MIT License](LICENSE). Not affiliated with Google.
