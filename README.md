# ms-fabric-capacity-simulator

Simulate how a **Microsoft Fabric capacity** absorbs a workload, and what it costs. Static page, no build: open `index.html`.

## Features

- Describe the workload as operations (interactive or background), or type CU·s per 30 s timepoint.
- Smoothing, carryforward and throttling as documented by Microsoft, F2 to F8192.
- Verdict, gauges against the 100 % thresholds and the smallest SKU that never throttles.
- Playback with a timeline, unsmoothed background overlay.
- Surge protection and capacity overage options.
- Monthly cost (pay-as-you-go, reserved) for European Azure regions, in EUR.

## Model

- Timepoints of 30 s; capacity = SKU × 30 CU·s.
- Background jobs are smoothed over 24 h from their completion, interactive operations over 5 min (up to 64 min as an option).
- Throttling: future capacity already consumed over 10 min (delay), 60 min (interactive rejection) and 24 h (background rejection).

Educational model, not an official Microsoft tool. See the [throttling policy](https://learn.microsoft.com/fabric/enterprise/throttling).

## Prices

List prices from the [Azure Retail Prices API](https://learn.microsoft.com/rest/api/cost-management/retail-prices/azure-retail-prices), excl. VAT. Refresh with `npm run update-prices`.

## Development

```bash
npm run serve   # http://localhost:8080
npm test
```
