"""Command line: timeline-animator Timeline.json"""
import argparse
import sys
import time

from . import __version__, data


def parser():
    p = argparse.ArgumentParser(
        prog="timeline-animator",
        description="Turn your Google Maps Timeline export into a vertical travel-map video.")
    p.add_argument("timeline", help="Timeline.json (Android) or location-history.json (iPhone)")
    p.add_argument("-o", "--output", default="travel-map.mp4")
    p.add_argument("--year", type=int, help="year to show (default: the latest; the one before it in January and February)")
    p.add_argument("--list", action="store_true", help="print the trips and stop; makes no video")
    p.add_argument("--skip", type=int, action="append", default=[], metavar="N",
                   help="leave out trip N of --list (repeatable)")
    p.add_argument("--rename", action="append", default=[], metavar="N=NAME",
                   help="rename trip N of --list, e.g. --rename '3=Goa with friends' (repeatable)")
    p.add_argument("--via", action="append", default=[], metavar="N=LAT,LNG;LAT,LNG",
                   help="fix a GPS gap: bend the longest straight line of trip N through these points")
    p.add_argument("--hide-home", action="store_true", help="do not label your home town")
    p.add_argument("--home", metavar="LAT,LNG", help="set home yourself if it is detected wrongly")
    p.add_argument("--home-radius", type=float, default=35, metavar="KM",
                   help="travel within this distance of home is not a trip (default: 35)")
    p.add_argument("--include-latest", action="store_true",
                   help="include a trip that was still going on when you exported the file")
    p.add_argument("--seconds", type=float, help="aim for this video length")
    p.add_argument("--hook", help="opening text, lines separated by |; the last line is highlighted")
    p.add_argument("--no-hook", action="store_true", help="no opening text")
    p.add_argument("--style", choices=["auto", "satellite", "terrain"], default="auto")
    p.add_argument("--workers", type=int, help="parallel render processes")
    p.add_argument("--version", action="version", version=__version__)
    return p


def run(args):
    print("Reading your timeline (it stays on this computer)")
    tl, year = data.load(args.timeline, args.year)
    places = data.Places()
    home = tuple(map(float, args.home.split(","))) if args.home else data.find_home(tl)
    trips, skipped = data.find_trips(tl, home, places, args.home_radius, max(60, args.home_radius),
                                     args.include_latest)
    if not trips:
        raise ValueError(f"No trips further than {max(60, args.home_radius):.0f} km from home in {year}. "
                         "Try a smaller --home-radius, or another --year.")
    names = dict(r.split("=", 1) for r in args.rename)
    for n, t in enumerate(trips, 1):
        if str(n) in names:
            t.name = names[str(n)]
            if len(t.stops) == 1:
                t.stops = [(t.name, t.stops[0][1])]
        mark = "  (skipped)" if n in args.skip else ""
        print(f"{n:3}. {t.start:%d %b} - {t.end:%d %b}  {t.km:6,.0f} km  {t.name}{mark}")
    if skipped:
        print("Left out the trip you were still on when you exported the file, so the video does not show "
              "where you are now. Use --include-latest to keep it.")
    if args.list:
        return
    numbered = dict(enumerate(trips, 1))
    trips = [t for n, t in numbered.items() if n not in args.skip]
    if not trips:
        raise ValueError("Every trip was skipped.")

    # Everything else uses the town centre, so the exact home never reaches the video.
    town = places.near(home)
    centre = town[1:3] if town else (round(home[0], 1), round(home[1], 1))
    data.fill_gaps(trips, centre)
    for v in args.via:
        n, pts = v.split("=", 1)
        trip = numbered.get(int(n))
        if trip in trips:
            data.add_via(trip, [tuple(map(float, p.split(","))) for p in pts.split(";")])
    n, regions, countries = data.count_places(tl, trips, home, places, args.home_radius)
    if len(countries) > 1:
        third = (len(countries), "COUNTRIES")
    else:
        third = (len(regions), "STATES & UTs" if countries == {"IN"} else "REGIONS")
    stats = [(len(trips), "TRIPS" if len(trips) > 1 else "TRIP"), (n, "PLACES"), third]
    hook = [] if args.no_hook else (args.hook or f"I thought I barely|travelled in {year}…|So I mapped every KM").split("|")

    from . import basemap, render
    import geonamescache
    scene = render.Scene(trips, centre, None if args.hide_home or not town else town[0],
                         data.local_km(tl, numbered.values()), stats, year, hook, args.seconds)
    print("Preparing the map")
    box = scene.bounds()
    span = max(box[2] - box[0], box[3] - box[1])
    scene.set_resolution(max(100, span / basemap.MAX_PX))
    files, box, res, style = basemap.build(scene.bounds(), args.style)
    codes = geonamescache.GeonamesCache().get_countries()
    borders = render.state_lines(box, {codes[c]["iso3"] for c in countries if c in codes})
    print(f"Drawing {scene.frames} frames ({scene.frames / render.FPS:.0f} s of video)")
    t0 = time.time()
    render.write_video((scene, files, box, res, style, borders), args.output, args.workers)
    print(f"Done in {time.time() - t0:.0f} s: {args.output}  ({scene.total:,.0f} km, {len(trips)} trips)")


def main():
    args = parser().parse_args()
    try:
        run(args)
    except (ValueError, OSError, RuntimeError) as e:
        sys.exit(f"Error: {e}")


if __name__ == "__main__":
    main()
