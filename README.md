# Israel Trains

An offline map of Israel's scheduled trains, built for iPad. Positions are calculated from the saved timetable, not from live tracking.

The app makes no API calls. Everything it shows is in `data/data.json`.

## Refreshing the timetable

The app shows a regular week, Sunday to Saturday, taken from the January 2027 timetable. Refresh it when Israel Railways changes its timetable.

1. Download `israel-public-transportation.zip` from https://gtfs.mot.gov.il/gtfsfiles/
2. Download `ne_10m_land.geojson` and `ne_10m_lakes.geojson` from https://github.com/nvkelso/natural-earth-vector/tree/master/geojson
3. Run:

       pip install pyarrow shapely
       python3 tools/fetch_rails.py rails.json
       python3 tools/build_data.py israel-public-transportation.zip rails.json ne_10m_land.geojson ne_10m_lakes.geojson data/data.json

4. Put the train numbers and platforms back:

       python3 tools/add_train_info.py data/data.json tools/train_info.json

   To update those too, add newly scraped `rail_trips_*.json` files to the end of that command.

## Data sources

- Timetable: Israel Ministry of Transport GTFS
- Train numbers and platforms: rail.co.il, Sunday to Thursday
- Rails: © OpenStreetMap contributors (ODbL), via Overture Maps Foundation
- Coastline and lakes: Natural Earth
