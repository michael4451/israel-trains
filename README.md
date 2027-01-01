# Israel Trains

An offline map of Israel's scheduled trains, built for iPad. Positions are calculated from the saved timetable, not from live tracking.

The app makes no API calls. Trains, stations and rails are in `data/data.json`; the background map is in `data/map.json`.

## Refreshing the timetable

The app shows a regular week, Sunday to Saturday, taken from the January 2027 timetable. Refresh it when Israel Railways changes its timetable.

1. Download `israel-public-transportation.zip` from https://gtfs.mot.gov.il/gtfsfiles/
2. Run:

       pip install pyarrow shapely
       python3 tools/fetch_rails.py rails.json
       python3 tools/build_data.py israel-public-transportation.zip rails.json data/data.json

3. Put the train numbers and platforms back:

       python3 tools/add_train_info.py data/data.json tools/train_info.json
       python3 tools/add_week_info.py data/data.json tools/train_week.json

   To update those too, add newly scraped `rail_trips_*.json` files to the end of that command.

## Rebuilding the background map

    mkdir map
    for k in roads areas land water places; do python3 tools/fetch_map.py $k map/$k.json; done
    python3 tools/build_map.py map data/data.json data/map.json

After changing the app's files, raise `VERSION` in `sw.js` and the `?v=` numbers in `index.html` so installed copies update.

## Data sources

- Timetable: Israel Ministry of Transport GTFS
- Train numbers and platforms: rail.co.il, Sunday to Thursday
- Rails, roads, towns and place names: © OpenStreetMap contributors (ODbL), via Overture Maps Foundation
