"""Build the website's static data: town list, state lines, fonts and the sample traveller."""
import json
import sys
from pathlib import Path

import geonamescache
from fontTools import subset
from shapely.geometry import shape

ROOT = Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT), str(ROOT / "examples")]
import make_sample  # noqa: E402
from timeline_animator import basemap, data  # noqa: E402

WEB = ROOT / "web"
gc = geonamescache.GeonamesCache(min_city_population=5000)
rows = [f"{data.plain(c['name'])}|{c['latitude']:.3f}|{c['longitude']:.3f}|{c['population']}|{c['countrycode']}|{c['admin1code']}"
        for c in gc.get_cities().values()]
(WEB / "data/cities.txt").write_text("\n".join(rows), encoding="utf-8")

iso = {c["iso3"]: c["iso"] for c in gc.get_countries().values()}
lines = {}
for f in basemap.natural_earth("ne_10m_admin_1_states_provinces_lines")["features"]:
    cc = iso.get(f["properties"].get("ADM0_A3"))
    if not cc or not f["geometry"]:
        continue
    g = shape(f["geometry"]).simplify(.01)
    for part in getattr(g, "geoms", [g]):
        lines.setdefault(cc, []).append([[round(y, 3), round(x, 3)] for x, y in part.coords])
for cc, v in lines.items():
    (WEB / f"data/borders/{cc}.json").write_text(json.dumps(v, separators=(",", ":")))
(WEB / "data/borders/index.json").write_text(json.dumps(sorted(lines)))

(WEB / "data/sample.json").write_text(json.dumps(make_sample.build(), ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

for name in ("Inter-Medium", "Inter-SemiBold", "Inter-Bold", "InterDisplay-Bold"):
    subset.main([str(ROOT / f"timeline_animator/fonts/{name}.otf"), "--unicodes=U+0020-024F,U+1E00-1EFF,U+2010-2026,U+2190-2193,U+20B9",
                 "--layout-features=kern,liga,tnum,calt", "--flavor=woff2", f"--output-file={WEB}/fonts/{name}.woff2"])
