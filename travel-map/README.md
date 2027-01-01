# Travel Map

![Travel Planner with a three-day coast trip: budget bar, daily stop list and booking details](../screenshots/travel-map.png)

Plans trips with a schedule, costs, transit choices, photos, and a packing checklist. The screen and agent actions work with trip documents.

Example requests:

- Plan a three-day fictional coastal weekend with two low-cost transit options.
- Compare the travel time and price of the train and bus for the next stop.
- Add a packing checklist and mark the items already prepared.

Build and test from this folder with `npm ci --include=dev --ignore-scripts`, `npm run build`, and `npm test`. `npm run pack` writes the install archive to `dist/`. The portable tests use empty or fictional state. The CrewX CLI (`crewx@0.9.0`) builds the backend; the screen bundle uses the published `@crewx/sdk@0.9.0` package. GitHub Actions runs these steps on pull requests and pushes to `main`; it does not run `npm run typecheck`.

Trip documents are stored by the host under `docs/trips/`. `sample/2027-05-14-fictional-weekend.md` is a fictional example and is not runtime data.

## Known host limits

Map tiles require network access to the configured OpenStreetMap tile endpoint. Photos and other files use CrewX's workspace file APIs. The backend build uses the host CrewX CLI/SDK. The screen build imports the same `@crewx/sdk/app-ui` functions from public npm `@crewx/sdk@0.9.0`; the SDK's terms of use are in the repository's third-party notices. Standalone `npm run typecheck` currently fails at `server.ts:34` because the published SDK types do not include the `photo` option used by the host SDK; `npm run build` succeeds through the CrewX CLI.
