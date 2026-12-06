# Big Grin Market Radar

A responsive card-market dashboard for Pok�mon, One Piece, and Gundam, built for Big Grin Games.

## Data and refresh

- The scheduled GitHub Actions workflow syncs after TCGCSV's daily build (normally around 20:00 UTC).
- The sync job pulls the set catalog, card details, images, and market prices from TCGCSV and writes the generated feed to the deployed site.
- The site shows a market-price change only after it can compare consecutive snapshots. The default alert threshold is 20%.
- TCGCSV does not provide individual daily sale quantities. Sales-volume alerts stay disabled until a verified source is connected.
- The workflow uses a descriptive User-Agent, pauses between requests, and checks the source build timestamp before doing a full sync.
- TCGCSV market price is an estimate based on recent selling activity, not a guaranteed sale price.

## Edit the site

- `index.html` controls the page layout, styles, search, filters, and watchlist.
- `scripts/sync-market.mjs` collects and compares catalog/price data.
- `.github/workflows/deploy.yml` schedules the sync and deploys the static page through GitHub Pages.
- Changes pushed to `main` are deployed automatically. The Actions tab also has **Sync market data and deploy site  Run workflow** for a manual refresh.

## Run the data sync locally

Requires Node.js 22 and network access:

```sh
node scripts/sync-market.mjs
```

The script writes `public/data/market.json`. It can read a prior snapshot from `PREVIOUS_MARKET_FILE`.

## Attribution

Catalog and price data are provided through [TCGCSV](https://tcgcsv.com), which republishes TCGplayer catalog and market-price data. This independent project is not affiliated with TCGplayer, Pok�mon, Bandai, or the game publishers.


