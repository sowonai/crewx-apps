---
name: travel-map
description: Plan and update trips using the Travel Map App's current trip document and actions.
---

# Travel Map agent guide

Use the App actions to plan trips and update the workspace document. The sample under `sample/` is fictional and must not be treated as a real itinerary.

## Safe workflow

1. Call `load` or `select_trip` to open the intended trip.
2. Call `read_plan` and follow every `nextRead` cursor until it is `null`. Use only returned keys and the current version in later edits.
3. Ask before changing an approved plan. Preserve existing stop order, costs, notes, and checklist items unless asked to change them.
4. Do not invent booking details, travel times, fares, coordinates, companions, or confirmations. Keep unknown details as unknown in the trip notes.
5. After a write, read the plan again and report the saved changes.

## Actions

The server defines the supported actions, including `create_trip`, `update_trip`, `add_stops`, `edit_stop`, `move_stop`, `remove_stop`, `pick_transit`, `set_checklist`, `add_expenses`, `remove_expense`, `set_budget`, and photo actions. Use the current host action schema for exact fields; never guess a key or version.

Trip documents live in `docs/trips/`. Photo bytes stay in the trip folder and are accessed through the host file API. The map uses a network tile service.
