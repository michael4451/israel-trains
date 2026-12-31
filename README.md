# Israel Trains

An offline map of Israel's scheduled trains, built for iPad. Positions are calculated from the saved timetable, not from live tracking.

The app makes no API calls. Everything it shows is in `data/data.json`.

## Refreshing the timetable

The saved timetable covers 31 December 2026 to 30 January 2027. After that the app reuses the nearest saved week and says so.

1. Download `israel-public-transportation.zip` from https://gtfs.mot.gov.il/gtfsfiles/
2. Download `ne_10m_land.geojson` and `ne_10m_lakes.geojson` from https://github.com/nvkelso/natural-earth-vector/tree/master/geojson
3. Run:

       pip install pyarrow shapely
       python3 tools/fetch_rails.py rails.json
       python3 tools/build_data.py israel-public-transportation.zip rails.json ne_10m_land.geojson ne_10m_lakes.geojson data/data.json

## Data sources

- Timetable: Israel Ministry of Transport GTFS
- Rails: © OpenStreetMap contributors (ODbL), via Overture Maps Foundation
- Coastline and lakes: Natural Earth
