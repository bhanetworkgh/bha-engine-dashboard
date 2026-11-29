# Monitoring Twin: what it judges, and how to read it

**For:** North Star, Genie, the kiosk and app (Kavin), Hardik (0X16 / MDN4), Jegan. **From:** Destiny, 1 Oct 2026. **Why:** Jason's tomato-first memo (#bha-coordination, 1 Oct): validate the twins on synthetic sensor scenarios before any seedling goes in, version the agronomy profiles, and make every interface show the same truth the twin sees.

## Where it sits

```
vFarm rack → vFarm software (Jegan) → POST /api/engine/vfarm-snapshot every 3 min
                                        ↓
                         Monitoring Twin (this dashboard) judges every snapshot, and once a minute
                                        ↓
     Monitoring Twin page · GET /api/engine/monitoring-twin · MCP read_monitoring_twin
```

Nothing new is asked of vFarm: the twin reads the snapshot vFarm already sends (`docs/contracts/vfarm.md`).

## What it decides

| State | Meaning |
|---|---|
| `LIVE` | a reading at most 90 s old when vFarm last looked |
| `STALE` | older than 90 s, at most 900 s |
| `OFFLINE` | no reading for over 900 s. Opens `INC-VFARM.SENSOR-…` |
| `NOT_WIRED` | listed by vFarm, never sent a reading |
| `NO_FEED` | the farm's snapshots stopped over 600 s ago, so nothing is judged. A real farm opens `INC-VFARM.FEED-…` |
| `GONE` | vFarm no longer lists the device |

The 90 s and 900 s lines are Jason's (IMFX, 1 Oct). Age is measured at the snapshot, not now, because a snapshot arrives every three minutes.

Readings from `LIVE` and `STALE` devices are checked against the **crop profile** for the stage the farm's cycle is in now. A reading outside its stage's range opens `INC-VFARM.ENVIRONMENT-…`. One incident per fault; it closes itself when the fault clears.

**Uptime** is Jason's definition: the share of observed time with no device `OFFLINE`, over the last 24 h (or since the twin started watching the farm), with time when the feed was silent left out.

## The twin envelope (11 Oct 2026, LOOP-1789426955094-3FP4)

Every farm in `monitoring.twin.v1` carries `envelope`, six fields, always present:

| Field | Values | Where it comes from |
|---|---|---|
| `farm_id` | the farm's id | the snapshot |
| `cabinet_id` | text, or `null` | the snapshot's optional `cabinet_id` |
| `config_hash` | text, or `null` | the snapshot's optional `config_hash` |
| `burn_in_state` | `not_started`, `burn_in`, `passed`, or `null` | the snapshot's optional `burn_in_state` |
| `worker_health` | `state`: `healthy`, `unhealthy`, or `null` | `alert_pipeline.status` on the newest snapshot |
| `retry_envelope` | counts of `self_healed`, `retrying`, `open`, `manually_resolved` | this twin's incidents, open now and closed in 7 days |

`envelope.sources` says where each identity value came from, and reads "not sent by vFarm yet" for one that is `null`. Every device carries `cabinet_id`, `config_hash` and `burn_in_state` too (its own, else its farm's). Every incident carries its own `retry_envelope`: `self_healed` when it cleared on its own or the healer or recovery watcher recovered it; `retrying` while it is open and judged again every minute; `open` when the healer used its attempts, a recovery failed again, or it has been open over 60 minutes; `manually_resolved` when a person closed it. These are the locked Customer Loop words (Jason, 29 Nov 2026): there is no `needs_human` state, and `manually_resolved` is the human signal.

## Where day 0 is, and what the cabinet never runs (11 Oct 2026, LOOP-1790871612769-IMFX)

Jason locked this on 4 Oct: cabinet cycle 1 starts at **first-flower entry**, not at sowing. Nursery and vegetative stages happen at the supplier this cycle and are reference only.

- A profile may say `day0`: `transplant` (the default) or `first_flower_entry`, and `reference_only_stages`: `[{ stage, where, note }]`, stages of the crop that happen outside the cabinet. A stage is judged in the cabinet or it is reference only, never both.
- `tomato-dwarf-determinate` **v2** is the cabinet's profile: flowering days 0 to 9, fruit set and development days 10 to 44, harvest days 45 to 85, counted from entry. Ranges are v1's. v1 stays readable and keeps the vegetative ranges for reference.
- Every cycle in the read says `day0`, `day0_means` and `reference_only_stages`. A reader never reports a reference-only stage as one the cabinet ran.
- For a v2 cycle, `transplanted_at` on `POST /api/engine/monitoring-cycle` is the day of entry at first flower. The field keeps its name.

## Evidence rules

`evidence` on this read, and on `read_media_doctrine`, carries the rules held in code (`server/src/evidenceRules.ts`): Coimbatore data is an agronomy reference only, never cabinet proof; cabinet cycle 1 starts at first flower; a simulated farm is never the real rack; uptime comes from this twin's incidents and nothing else. Each farm says its `evidence_class` (`cabinet_telemetry` or `simulated`) and each profile says `agronomy_reference`.

## Crop profiles are versioned

`POST /api/engine/monitoring-profile` (same `x-dashboard-key`):

```json
{ "profile_id": "tomato-dwarf-determinate", "version": 2, "previous_version": 1, "crop": "tomato",
  "reason": "Flowering RH tightened after the first burn-in week", "changed_by": "Jegan",
  "stages": [ { "stage": "vegetative", "label": "Vegetative", "from_day": 0, "to_day": 27,
                "targets": { "temperature": { "min": 18.5, "max": 29.5, "unit": "°C", "source": "…" } } } ] }
```

A version is never edited: the same version with different content is a 409, and the next version must name the previous one and say why. Every version stays readable on the page.

`POST /api/engine/monitoring-cycle` says which profile a farm runs and when day 0 was: `{ farm_id, profile_id, profile_version?, transplanted_at, time_scale?, synthetic? }`. A real farm runs at `time_scale` 1. Only a simulated farm may run a fast clock.

## Simulated farms

A snapshot whose farms carry `"synthetic": true` goes through the same route and the same judgement as the real rack. It is labelled on the Monitoring Twin page, hidden from the vFarm page, ordered separately from real snapshots (it can never make a real one look out of date), and never raises a FEED incident. The n8n workflow `Engine — Monitoring Twin Simulator` sends it, one scenario at a time.

## Reading it

- `GET https://dashboard.bhanetwork.org/api/engine/monitoring-twin` with `x-dashboard-key` → `monitoring.twin.v1`
- MCP: `read_monitoring_twin` (optional `farm_id`)
- `POST /api/engine/monitoring-twin/evaluate` runs a judgement now.

## Not yet

- Incidents are held on the dashboard; they are not yet written to the BHARAG incident ledger.
- The launch gates (uptime X%, incident envelope Y, yield N) are Jegan's to propose from the first real snapshots (IMFX). Nothing is gated on them yet.
- North Star and Research Twin read this with `read_monitoring_twin` from 11 Oct 2026. Bays does not yet.
