# Local Adventurer 5M connection

The [browser guide](../public/bridge-guide.html) covers setup, LAN HTTPS and native PancakeSlicer. The downloaded suite includes the compiled website. On macOS, open **Start Suite.command**. Alternatively run `node bridge/server.mjs` from the package root. The bridge defaults to http://127.0.0.1:8787. It generates a fresh pairing key on startup and checks the browser origin on each API call.

Enter the printer settings on the paired Printer page. For persistent settings, copy `.env.example` to `.env.printer`. Set AD5M_IP, AD5M_SERIAL and AD5M_CODE there and restart. Keep this file and TLS private keys on the bridge computer. A phone on the same Wi-Fi can use a trusted HTTPS bridge address. A computer with PancakeSlicer can act as the native slicing host even without printer credentials.

The bridge uses the 5M HTTP interface on port 8898. It identifies the non-Pro 5M by product ID, reads reported temperatures and job state, sends heater targets, and requests pause/continue. Spool replacement and purging use the printer's touchscreen. A successful control response acknowledges dispatch. Subsequent telemetry shows whether the target or job state changed. File transfers use a unique filename and printNow=false.

References: [Flashforge LAN connection](https://wiki.flashforge.com/en/Orca-Flashforge-and-Flashmaker/orca-flashforge-quick-start-guide) and [Flashforge HTTP interface reference](https://github.com/Parallel-7/flashforge-api-docs/wiki/HTTP-REST-API).
