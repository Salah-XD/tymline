# timeline-reel

**"I thought I barely travelled this year… so I mapped every KM."**

Turn your Google Maps Timeline into the vertical travel-map video that is all over Instagram, TikTok and YouTube Shorts. It is free, has no watermark, and runs on your own computer.

<p align="center"><img src="docs/demo.gif" width="300" alt="Demo: glowing routes drawn over a satellite map of India with a running kilometre counter"></p>

<p align="center"><sub>The demo traveller is made up.</sub></p>

- 🛰️ Real satellite imagery with 3D-looking terrain, from free and open data
- 🌈 One glowing colour per trip, with a live km counter
- 🏍️ Bike, car, bus, train, ferry and plane icons, taken from your own data
- 📊 Final card with total km, trips, places and states or countries
- 🤖 Finds your trips and names them by itself
- 📱 1080×1920, ready for Reels, Shorts and TikTok
- 🔒 Your Timeline file is never uploaded

## Quick start

You need Python 3.10 or newer.

```bash
git clone <this repository>
cd timeline-reel
pip install .

timeline-reel Timeline.json --list     # check the trips it found
timeline-reel Timeline.json            # make travel-map.mp4
```

The first run downloads map data for your area. Later runs reuse it.

No Timeline file yet? Try it with the made-up traveller:

```bash
python examples/make_sample.py sample.json
timeline-reel sample.json
```

## Get your Timeline file

**Android:** Settings → Location → Location services → Timeline → **Export Timeline data**

**iPhone:** Google Maps → your profile picture → Settings → Personal content → **Export Timeline data**

Menu names vary a little between phones. The older Google Takeout format is not supported.

## Options

| Option | What it does |
|---|---|
| `--list` | Print the trips and stop |
| `--rename '3=Goa with friends'` | Rename trip 3 (repeatable) |
| `--skip 5` | Leave out trip 5 (repeatable) |
| `--via '3=15.9,73.7;16.4,73.4'` | GPS gap drawn as a straight line on trip 3? Bend it through these points |
| `--hide-home` | Do not label your home town |
| `--seconds 28` | Aim for a video length |
| `--hook 'line one\|line two\|big line'` | Change the opening text |
| `--year 2025` | Pick a year (default: the latest) |
| `--style terrain` | Drawn terrain in place of satellite imagery |
| `--home LAT,LNG` | Set home if it is detected wrongly |
| `--home-radius 35` | How far from home a trip starts, in km |
| `--include-latest` | Keep a trip you were still on when you exported |

The video has no sound on purpose: add a trending song inside Instagram, where it is licensed and helps your reach.

## Privacy

**Your Timeline file shows where you live and work. Never share it, and never attach it to a GitHub issue.**

- The file is read on your computer only. The tool sends no location points anywhere.
- It does download map squares for the region you travelled in, so those map servers can see roughly which region that is.
- Your exact home is never drawn. Routes start at your town's centre, and points within 4 km of it are removed.
- A trip that was still going on when you exported is left out, so you do not post where you are right now.
- `--hide-home` removes the label, but the routes still meet near your town.

## How accurate is it?

- Trip distance adds up straight lines between your GPS points, so real road distance is usually a bit higher. Travel around home uses Google's own figures. The total will differ from the one Google shows.
- Where GPS dropped out, the drawn route borrows a road from your other trips when it can. Otherwise you see a straight line. This does not change the km.
- Vehicle types are Google's guesses.

## Known limits

- iPhone support follows the known export layout but has only been tested with generated files. Reports are welcome, without your data.
- Trips that cross the 180° line in the Pacific are not drawn properly.
- Very large areas use drawn terrain, because satellite imagery would take too long to download.
- Only state lines inside the countries you visited are drawn, not international borders.

## Contributing

Ideas that would help: a browser version for people who do not use Python, photos at each stop, more map styles, and more export formats.

```bash
pip install -e '.[dev]'
pytest
```

Use `examples/make_sample.py` for test data. Please never commit a real Timeline file.

## Credits

- Imagery: © [ESA WorldCover](https://esa-worldcover.org) project 2021, contains modified Copernicus Sentinel data (CC BY 4.0)
- Terrain: [Mapzen / AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/)
- Coastlines and state lines: [Natural Earth](https://www.naturalearthdata.com)
- Town names: [GeoNames](https://www.geonames.org) (CC BY 4.0), through `geonamescache`
- Font: [Inter](https://rsms.me/inter/) (SIL Open Font License)

Please keep the small imagery credit on the last screen when you share a video.

Code is under the [MIT License](LICENSE). Not affiliated with Google.
