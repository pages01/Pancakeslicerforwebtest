# Adventurer 5M Suite

A web workspace for the stock Flashforge Adventurer 5M with a 0.4 mm nozzle, a centered 220 × 220 × 220 mm build volume, and one extruder. Jobs run in a browser worker or in the PancakeSlicer engine on your local computer. The app has no AI service, subscription check, or per-slice credit charge.

## Open the suite

The hosted workspace slices locally in a modern browser. Use the Device tab to download the ready-to-run local suite for LAN controls and native PancakeSlicer modes. Extract the whole ZIP. On macOS open **Start Suite.command**. On Windows or Linux run **node bridge/server.mjs** in the extracted folder with Node 22.16 or later. No npm install or internet connection is needed for the prebuilt app.

Open the bridge URL printed in the terminal and choose **Device**. Pair with its session key. A printer is optional for slicing. Pairing detects PancakeSlicer on the host computer. On your 5M enable LAN Only mode, then enter its IP address, serial number and LAN access code in the local Device tab. This connection lasts until the bridge stops. For a saved configuration or phone access, follow the [local setup guide](public/bridge-guide.html).

## Slice and print

- Import an STL or OBJ or use the sample library. The Model tab scales, rotates, orients and arranges the part. Process settings include PLA/PETG, layer height, shells, infill, support modifiers, brim and seam.
- Planar and Pancake Slant run in the browser. The Slant port transforms the mesh into field coordinates and maps paths back to physical Z. Browser field exports require review because the full collision verifier is unavailable there.
- With the local PancakeSlicer engine paired, Curved tops, Smooth morph, Conformal layers, Auto and Slant run on that computer and return G-code to the same workspace. Native jobs accept one transformed model. The 5M head envelope is uncalibrated. Block mode rejects engine-reported hits. The engine can select flat regions according to the geometry.
- Brick layers stagger inner walls in eligible planar layers. The postprocessor adjusts extrusion at the start and end of the stagger and inserts travel clearance. Thin models without eligible inner walls return an explanation.
- In Filament, schedule manual spool changes by layer. The suite inserts M25 and a spool label. Use the printer touchscreen to replace and purge the filament, then resume.
- Review the toolpath, scrub layers, and download G-code. A paired 5M can receive a file for storage. Start it at the machine. The Device tab shows live job and heater readings, sends temperature targets, and pauses or resumes a job for a manual spool change.

## Edit and publish

The application source is in this repository. The main interface is in `src/App.tsx`, device controls are in `src/PrinterControl.tsx` and `src/DeviceProfiles.tsx`, and styles are in `src/styles.css` and `src/device-profiles.css`. Push changes to `main` to run `.github/workflows/deploy.yml` and publish the build to GitHub Pages. GitHub Pages must use **GitHub Actions** as its source.

Slicing runs in the browser. Device profiles currently use a separate hosted service for discovery and the saved printer IP. Its source and database migrations are in `services/profiles`; GitHub Pages itself hosts static files and cannot run that service. To use your own compatible profile service, deploy the Worker with a D1 database bound as `DB`, apply the migrations in `services/profiles/drizzle`, and set the repository Actions variable `PROFILE_SERVICE_URL` to the service's HTTPS origin. Existing profile codes and saved IPs stay with their original database.

## Build from source

Use Node.js 22.16+ and npm. The repository fetches the pinned OrcaWasm engine as a build input.

```sh
npm ci
npm run download:engine
npm test
npm run build
npm run printer
```

For development, run `npm run dev` after downloading the engine. The Vite dev server and local bridge set the isolation headers needed for threaded WASM. The static build includes a service worker for GitHub Pages. The engine downloads on the first browser slice. Relative asset paths allow the same build at the Pages repository path or the local server root. The bridge ZIP contains a root-relative build that also runs from a Pages download.

The optional compiled Pancake WASM engine is enabled only when qualified artifacts are available. [Engine sources and licenses](licenses/SOURCE-PROVENANCE.txt) document the pinned inputs. Native jobs use the user's separately installed PancakeSlicer binary and matching resources.

Physical calibration and print validation are specific to the nozzle, printhead and firmware on your 5M. Initial software checks use generated G-code and a simulated printer transport.
