# ms-fabric-capacity-simulator

A static web tool that simulates how a **Microsoft Fabric capacity** absorbs a workload: smoothing, carryforward, burndown, throttling stages, and what each F SKU costs.

No build, no backend: open `index.html` or publish the repository with GitHub Pages.

## Features

- **Every F SKU**, F2 to F8192, with CU/s, CU·s per timepoint, per 10 minutes and CU·h per day.
- **Operations list**: describe the workload as named operations (interactive stream or background job, start time, duration, average CU, repetition). Manual CU·s per 30-second timepoint can still be typed in the table.
- **Smoothing as Fabric does it**: background operations are spread over 24 h, interactive ones over 5 min (optionally up to 64 min for heavy operations).
- **Carryforward ledger**: overage added, burndown, cumulative carryforward.
- **Throttling stages** computed on future capacity already consumed (10 min → interactive delay, 60 min → interactive rejection, 24 h → background rejection), with the minimum recovery time.
- **Rejections applied**: operations submitted while the capacity is throttled are rejected (can be turned off to see the raw demand).
- **Surge protection** (background rejection and recovery thresholds) and **capacity overage billing** (carryforward paid at 3× pay-as-you-go, with a rolling 24 h CU·h limit).
- **Verdict at a glance**: one sentence on how the SKU copes, gauges of the four limits against the 100 % threshold, and the smallest SKU that never throttles (one click to switch to it).
- **Unsmoothed background** overlay: compare background jobs as they really run with what the 24 h smoothing makes of them.
- **Cost**: pay-as-you-go, 1-year and 3-year reservations, reservation break-even (hours per day), cost of the simulated period and of the capacity overage, for the 19 European Azure regions (France first), in EUR.
- Scenario presets, shareable link (scenario encoded in the URL), CSV export, collapsible timepoint table (core metrics, or all of them), local autosave.

## The model

| Concept | Rule used |
|---|---|
| Timepoint | 30 seconds; capacity per timepoint = SKU × 30 CU·s |
| Background smoothing | evenly over the next 2,880 timepoints (24 h), from the timepoint the job is reported |
| Interactive smoothing | over 10 timepoints (5 min); the option *Interactive smoothing up to 64 min* stretches the window until each timepoint receives at most one timepoint of capacity, capped at 64 min (approximation: Microsoft does not publish the exact rule) |
| Carryforward | smoothed usage above capacity accumulates; idle capacity burns it down |
| Throttling % | (carryforward + smoothed usage already committed to the window) ÷ capacity of the window |
| Stages | 10 min > 100 % interactive delay · 60 min > 100 % interactive rejection · 24 h > 100 % background rejection |
| Recovery | (% − 100) ÷ 100 × window, as in the Capacity Metrics app |

Operations: an *interactive* line is a stream of short queries spread over its duration; a *background* line is one job of `avg CU × duration`, reported when it completes (as in the Capacity Metrics app).

This is an educational model of the documented policy, not a replica of the Fabric scheduler. Sources:
[throttling policy](https://learn.microsoft.com/fabric/enterprise/throttling),
[Capacity Metrics app calculations](https://learn.microsoft.com/fabric/enterprise/metrics-app-calculations),
[surge protection](https://learn.microsoft.com/fabric/enterprise/surge-protection),
[capacity overage](https://learn.microsoft.com/fabric/enterprise/capacity-overage-overview),
[SKUs](https://learn.microsoft.com/fabric/enterprise/licenses).

## Prices

`assets/prices.js` is generated from the public [Azure Retail Prices API](https://learn.microsoft.com/rest/api/cost-management/retail-prices/azure-retail-prices):

- pay-as-you-go (EUR): meter `Power BI Capacity Usage CU` (price per CU-hour, identical for every Fabric workload meter of a region),
- reservations: meter `Fabric Capacity CU`, terms 1 year and 3 years (price per CU for the term).

Only the European regions are kept. List prices, excluding VAT and EA/CSP/MACC discounts. Refresh them by hand when needed:

```bash
npm run update-prices   # Node 18+, no dependency
```

## Run locally

```bash
npm run serve           # then open http://localhost:8080
npm test                # engine unit tests (node:test)
```

Opening `index.html` directly from disk also works: every dependency (Chart.js 4.6.3, Inter font) is vendored in `assets/`.

## Publish on GitHub Pages

1. **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. Push to `main`: the **Test & deploy to GitHub Pages** workflow runs the tests and publishes the site at `https://<owner>.github.io/ms-fabric-capacity-simulator/`.

On GitHub Free the repository must be public (Pages on a private repository needs Pro, Team or Enterprise).

## Project layout

```
index.html               page shell
assets/engine.js         simulation engine (pure functions, also used by the tests)
assets/app.js            UI: controls, chart, operations, pricing, table
assets/prices.js         generated price list
assets/style.css         Linear-inspired light theme
assets/vendor/, fonts/   Chart.js and Inter, vendored
scripts/update-prices.mjs
tests/engine.test.mjs
```
