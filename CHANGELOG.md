# Changelog
## [1.10.0] - 2027-01-01

### Features

- Drag across the price chart to zoom into a date range, both in the panel and in the warframe.market widget, in the 90-day and 48-hour views. The price axis rescales to the selected range and the forecast is hidden while zoomed; click "Reset zoom" or double-click the chart to go back (#19)
- Compare two items on the same price chart: "Compare with…" in the panel overlays a second item and shows the min, average, max and median of both. Swap or remove it at any time; drag to zoom is off while comparing (#18)
- The panel search suggests items as you type; pick one with the arrow keys and Enter, or click it (#23)
- Portfolio: record what you own from the panel or the warframe.market widget with "+ Portfolio" (quantity, buy price and notes), and see current price, value and profit or loss per purchase and in total in the panel's new Portfolio section. It is separate from your watchlist and stored in your browser. Prices are per mod rank, but variants that share one listing (relic refinements, Ayatan sculptures with or without stars) are not told apart (#16)
- Trade log: record completed trades (item, quantity, buy and sell price, date) in the panel's new Trade log section and see the realized profit or loss per trade with a running total. Filter by item or date range and export the trades shown as CSV. It is stored in your browser and does not change your portfolio (#17)

### Bug Fixes

- Hints of buttons and labels are no longer cut off at the edges of the widget and the panel

## [1.9.0] - 2026-12-06

### Bug Fixes

- Date long ranges from today, flag gaps and cap the archive
- Don't flag yesterday as missing and lower the archive cap to 40
- Keep the 48h fallback when an item has no 90-day data

### Documentation

- Mention 6-month and 1-year ranges in the README

### Features

- 6-month and 1-year ranges in the panel chart

## [1.8.1] - 2026-11-11

### Improvements

- Update Prime Vault and Resurgence data and document sources and known gaps
- Verify Prime part membership and handle stale or incomplete availability data
- Correct set-part quantities and label arbitrage comparisons as historical estimates
- Pace market API requests and handle rate limits and navigation cancellation

## [1.8.0] - 2026-07-29

### Bug Fixes

- Price alerts read the live order book, not the 90-day average
- Skip hidden orders in the ducat-per-platinum alert

## [1.7.0] - 2026-06-30

### Bug Fixes

- Keep ducat-only alerts out of the price-proximity alert center
- D/p tooltip overflowing onto central panel
- Below alert tooltip overflowing the left screen edge
- Add bottom margin to Bundle deals button

### Features

- Per-rank price alerts for mods and arcanes
- Bundle deals — find sellers holding multiple watchlist items
- Explicit copy-whisper button with full bundle message
- Ducat-per-platinum alert for prime items

## [1.6.0] - 2026-06-27

### Features

- Import watchlist from CSV

## [1.5.0] - 2026-06-23

### Features

- Alert center and bulk watchlist management

## [1.4.5] - 2026-06-22

### Bug Fixes

- Refresh sidebar after tracking viewed item
- Include rank-utils.js in Chrome and Firefox ZIPs

### Documentation

- Update store description with v1.4.5 features

### Features

- Personal notes, CSV export, and recently viewed items

## [1.4.4] - 2026-05-16

### Bug Fixes

- Persist and restore arcane rank correctly in embedded and panel

## [1.4.3] - 2026-05-15

### Bug Fixes

- Persist arcane rank selection across refresh

### Test

- Add regression tests for arcane rank persistence

## [1.4.2] - 2026-05-14

### Bug Fixes

- Replace callback storage API with Promise chain

### Test

- Add storage Promise regression tests

## [1.4.1] - 2026-05-09

### Bug Fixes

- Use threshold crossing detection to prevent repeat notifications

### Test

- Add Jest suite for shouldNotify crossing logic

## [1.4.0] - 2026-05-01

### Bug Fixes

- Restore background.scripts for Firefox MV3 compatibility
- Handle extension context invalidation in sendMsg
- Route orders fetch through background script
- Use Promise-based pattern for async background handlers
- Fetch orders without custom headers to avoid CORS preflight
- Replace git-cliff Docker action with binary install to fix Debian Buster EOL

### Documentation

- Add store description + update README for v1.3.0

### Features

- Post release notes to Discord via webhook
- Add full-screen dashboard tab
- Add hover tooltip showing price, date and volume (#12)
- Filter price history by mod/arcane rank (#5, #11)
- Show live order prices by mod rank in insights
- Rank toggle for arcanes — Unranked vs R5 Maxed stats (#7)
- User-configurable settings page (#6)
- UX improvements — popout with item, settings gear, arb links, nav history

### Revert

- Remove rank filter UI — /statistics API ignores mod_rank

## [1.3.0] - 2026-04-27

### Bug Fixes

- Replace git-cliff Docker action with direct binary install
- Remove background.scripts from manifest (MV3 incompatible)
- Use orhun/git-cliff-action@v3 instead of manual curl install

### Documentation

- Mention Chromium-based browsers and Firefox in README
- Add Firefox Add-ons store link
- Update privacy policy for Firefox support

### Features

- V1.3.0 — ducat thresholds, liquidity tooltip, sell hour, bid-ask spread

## [1.2.0] - 2026-04-16

### Bug Fixes

- Handle duplicate part IDs in set arbitrage (e.g. Venka Prime ×2 blade)
- Show cheapest hour in local browser time instead of UTC
- Add background.scripts for Firefox MV3 compatibility
- Add data_collection_permissions for AMO validation
- Move data_collection_permissions inside gecko object
- Set data_collection_permissions required to ["none"]
- Address AMO innerHTML safety warnings

### Documentation

- Add Chrome Web Store link to README

### Features

- Core extension — price chart, insights, arbitrage and ducat comparison
- Background service worker — watchlist and price alerts
- Add Firefox support via webextension-polyfill
- Show extension version next to copyright in footer
- Add Prime vault status chip to price widget


