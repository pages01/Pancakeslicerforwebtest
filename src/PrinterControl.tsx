import { useEffect, useState, type FormEvent } from "react";
import { Cable, Layers, Printer, Thermometer, Wifi } from "lucide-react";

import "./printer-control.css";
import type { Device, DeviceLink } from "./deviceLink";

export interface Status {
  name: string;
  state: string;
  firmware: string;
  job: string;
  progress: number | null;
  nozzle: number | null;
  nozzleTarget: number | null;
  bed: number | null;
  bedTarget: number | null;
  layer?: number | null; totalLayers?: number | null; elapsed?: number | null; remaining?: number | null;
  speed?: number | null; fan?: number | null; material?: string; error?: string;
}

const isBridge = () => document.querySelector('meta[name="ad5m-bridge"]')?.getAttribute("content") === "1";
let activeKey = "";
export function pairedKey() { return activeKey; }

class ApiError extends Error {
  constructor(public code: number, message: string) { super(message); }
}

async function api<T>(path: string, key: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch("/api/5m/" + path, {
    method: "POST", cache: "no-store", signal,
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
    body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) throw new ApiError(response.status, result.error || "The bridge is unavailable.");
  return result;
}

function Heater({ name, target, current, max, disabled, onSet }: {
  name: string; target: number | null; current: number | null; max: number;
  disabled: boolean; onSet: (value: number) => void;
}) {
  const [value, setValue] = useState("");
  const degree = (n: number | null) => n === null ? "—" : Math.round(n) + "°";
  return <form className="pc-heater" onSubmit={e => { e.preventDefault(); if (value !== "") onSet(Number(value)); }}>
    <h3>{name}</h3>
    <div className="pc-temp">{degree(current)} <small>/ {degree(target)} target</small></div>
    <label>Set target (°C)
      <input type="number" inputMode="numeric" step="1" min="0" max={max} placeholder={'0–' + max}
        required value={value} onChange={e => setValue(e.target.value)} />
    </label>
    <button disabled={disabled || value === ""}>Apply {name.toLowerCase()} target</button>
  </form>;
}

function ConnectionGuide({ local }: { local: boolean }) {
  return <section className="pc-card pc-guide">
    <h2><Cable size={20} /> Local bridge setup</h2>
    <a className="bridge-download" href={import.meta.env.BASE_URL + "downloads/adventurer-5m-suite.zip"} download>Download local suite</a>
    <ol>
      <li>On the printer, enable LAN mode and note its IP address, serial number and LAN access code.</li>
      <li>On a computer on the same network, start the suite’s local bridge. Open the address it shows, then enter its pairing key here.</li>
      <li>{local ? "After pairing, enter the printer details from its touchscreen." : "Open the address shown in the terminal and choose Printer. For a phone or foldable, use the HTTPS setup in the guide."}</li>
    </ol>
    <a href={import.meta.env.BASE_URL + "bridge-guide.html"} target="_blank" rel="noreferrer">Read the bridge setup guide</a>
  </section>;
}

export default function PrinterControl({ link, remote, remoteMissing, onStatus, onNative, onPrinter, onWorkspace }: { link: DeviceLink; remote?: Device; remoteMissing: boolean; onStatus: (status: Status | null) => void; onNative: (ready: boolean) => void; onPrinter: (ready: boolean) => void; onWorkspace: () => void }) {
  const [nativeReady, setNativeReady] = useState(false);
  const local = isBridge();
  const [key, setKey] = useState(activeKey);
  const [entry, setEntry] = useState("");
  const [bridgeUrl, setBridgeUrl] = useState("");
  const [address, setAddress] = useState("");
  const [addressEdited, setAddressEdited] = useState(false);
  useEffect(() => { if (!addressEdited && link.group?.printerIp) setAddress(link.group.printerIp); }, [link.group?.printerIp, addressEdited]);
  const [paired, setPaired] = useState(false);
  const [printerConfigured, setPrinterConfigured] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [fault, setFault] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (remoteMissing) { setStatus(null); onStatus(null); return; }
    if ((!local || !key) && !remote) return;
    const controller = new AbortController();
    let timer: number;
    let verified = false;
    async function refresh() {
      try {
        if (!verified && !remote) {
          const session = await api<{ printerConfigured: boolean; nativeReady: boolean }>("session", key, {}, controller.signal);
          if (controller.signal.aborted) return;
          setNativeReady(session.nativeReady); onNative(session.nativeReady); setPaired(true); setPrinterConfigured(session.printerConfigured);
          if (!session.printerConfigured) { setFault(""); return; }
          verified = true;
        }
        const state = remote ? (await link.call(remote, "status", {})).args as unknown as Status : await api<Status>("status", key, {}, controller.signal);
        if (controller.signal.aborted) return;
        setStatus(state); onStatus(state); if (!remote) onPrinter(true);
        setFault("");
      } catch (err) {
        if (controller.signal.aborted) return;
        setStatus(null); onStatus(null); if (!remote) onPrinter(false);
        setFault(err instanceof ApiError ? err.message : "Lost contact with the bridge. Reconnecting…");
        if (err instanceof ApiError && err.code === 401) {
          activeKey = ""; onNative(false);
          setKey(""); setPaired(false);
          return;
        }
      }
      if (!controller.signal.aborted) timer = window.setTimeout(refresh, 3500);
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [local, key, revision, remote?.id, remoteMissing, link]);

  function pair(e: FormEvent) {
    e.preventDefault();
    if (!local) return;
    activeKey = entry.trim();
    setKey(activeKey); setEntry(""); setFault(""); setNotice("");
  }

  async function connectPrinter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!key || busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    setBusy(true); setFault("");
    try {
      const state = await api<Status>("connect", key, Object.fromEntries(fields));
      if (link.account && link.connected) await link.savePrinterIp(address).catch(() => setNotice("Connected, but the IP could not be saved to your profile."));
      form.reset(); setStatus(state); setPrinterConfigured(true); onPrinter(true); setRevision(n => n + 1);
    } catch (error) { setFault(error instanceof Error ? error.message : "Could not connect to the printer."); }
    finally { setBusy(false); }
  }

  async function command(action: string, target?: number) {
    if (!status || busy || remoteMissing || (!key && !remote)) return;
    setBusy(true); setNotice("");
    try {
      if (remote) await link.call(remote, "command", { action, target });
      else await api("command", key, { action, target });
      const message = action === "pause" ? "Pause requested. Wait for the printer to report a paused job before changing filament."
        : action === "resume" ? "Resume requested. Watch the reported job state."
        : "Temperature change requested. Check the reported target.";
      setNotice(message);
    } catch (err) {
      setNotice(err instanceof ApiError ? err.message : "Command response unavailable. Check the printer before sending again.");
    } finally {
      setBusy(false); setRevision(n => n + 1);
    }
  }

  const progress = status?.progress == null ? null : Math.max(0, Math.min(100, Math.round(status.progress * 100)));
  return <div className="pc-page">
    <div className="pc-inner">
      <header className="pc-heading"><div><h1>Printer control</h1><p>Flashforge Adventurer 5M · {remote ? "via " + remote.label : "Single extruder"}</p></div>
        <span className={'pc-status' + (status ? " pc-online" : "")}><Wifi size={15} />{status ? "Connected" : "Disconnected"}</span>
      </header>
      {remoteMissing && <p className="pc-error">The selected printer device is offline. Reconnect it or change the printer connection in Devices.</p>}
      {link.account && !status && <section className="pc-card">
        <h2>Saved printer address</h2>
        <form className="pc-pair" onSubmit={event => { event.preventDefault(); setFault(""); void link.savePrinterIp(address.trim()).then(() => { setAddressEdited(false); setNotice("Printer address saved to your profile."); }).catch(err => setFault(err instanceof Error ? err.message : "Could not save the address.")); }}>
          <label>Printer IP address<input required inputMode="decimal" placeholder="192.168.1.50" value={address} onChange={event => { setAddress(event.target.value); setAddressEdited(true); }} /></label>
          <button disabled={!link.connected}>Save address</button>
        </form>
      </section>}
      {!status && !remoteMissing && <div className="pc-grid">
        <section className="pc-card">
          <h2><Printer size={20} /> {paired ? "Printer connection" : local ? "Pair this browser" : "Connect your printer"}</h2>
          <p>{paired ? (printerConfigured ? "Checking the configured printer on your network." : "Enter the details shown on the printer. The bridge keeps this connection in memory until it stops.") : local ? "Use the pairing key from the computer running the bridge." : "The suite connects through a computer on your printer’s Wi-Fi. Open the suite from that computer’s bridge address to see live temperatures and control a print."}</p>
          {!local && <form className="pc-pair" onSubmit={event => {
            event.preventDefault();
            try {
              const url = new URL(bridgeUrl.includes("://") ? bridgeUrl : "https://" + bridgeUrl);
              if (!["https:","http:"].includes(url.protocol) || url.username || url.password) throw new Error();
              if (url.protocol === "http:" && !["localhost","127.0.0.1"].includes(url.hostname)) throw new Error();
              window.location.assign(url.origin + "/#printer");
            } catch { setFault("Enter the HTTPS address printed by your bridge, or http://127.0.0.1:8787 on the bridge computer."); }
          }}>
            <label>Local suite address<input required inputMode="url" autoCapitalize="none" autoComplete="off" placeholder="https://192.168.1.10:8787" value={bridgeUrl} onChange={e => setBridgeUrl(e.target.value)} /></label>
            <button>Open local suite</button>
          </form>}
          {local && !key && <form className="pc-pair" onSubmit={pair}>
            <label>Pairing key<input type="password" autoCapitalize="none" spellCheck={false} autoComplete="off" required value={entry} onChange={e => setEntry(e.target.value)} /></label>
            <button>Connect</button>
          </form>}
          {local && key && !paired && !fault && <p role="status">Reading printer status…</p>}
          {local && paired && <form className="pc-pair" onSubmit={connectPrinter}>
            <label>Printer IP address<input required name="address" inputMode="decimal" placeholder="192.168.1.50" autoComplete="off" value={address} onChange={e => { setAddress(e.target.value); setAddressEdited(true); }} /></label>
            <label>Printer serial number<input required name="serial" autoCapitalize="none" autoComplete="off" /></label>
            <label>LAN access code<input required name="code" type="password" autoCapitalize="none" autoComplete="off" /></label>
            <button disabled={busy}>Connect Adventurer 5M</button>
          </form>}
          {fault && <p role="alert" className="pc-error">{fault}</p>}
        </section>
        <ConnectionGuide local={local} />
      </div>}
      {status && <>
        <section className="pc-card pc-telemetry">
          <div><h2><Printer size={20} /> {status.name}</h2><p>{status.firmware ? "Firmware " + status.firmware : "LAN connection"}</p></div>
          <div className="pc-job"><strong>{status.state === "pause" ? "Paused" : status.state.replaceAll("_", " ")}</strong>
            {status.job && <span>{status.job}{progress !== null && " · " + progress + "%"}</span>}
          </div>
        </section>
        <div className="pc-grid">
          <section className="pc-card"><h2><Thermometer size={20} /> Temperature</h2>
            <div className="pc-heaters">
              <Heater name="Nozzle" current={status.nozzle} target={status.nozzleTarget} max={265} disabled={busy} onSet={n => void command("nozzle", n)} />
              <Heater name="Bed" current={status.bed} target={status.bedTarget} max={100} disabled={busy} onSet={n => void command("bed", n)} />
            </div>
          </section>
          <section className="pc-card"><h2><Layers size={20} /> Manual spool change</h2>
            <p>Pause the active print. Once the printer shows Paused, use its touchscreen filament controls to replace and purge the spool. Resume when the nozzle is clear.</p>
            <div className="pc-actions">
              <button disabled={busy || status.state !== "printing"} onClick={() => void command("pause")}>Pause for spool change</button>
              <button disabled={busy || status.state !== "pause"} onClick={() => void command("resume")}>Resume print</button>
            </div>
          </section>
        </div>
      </>}
      {local && paired && key && <section className="pc-card native-card"><h2><Layers size={18} /> PancakeSlicer engine</h2><p>{nativeReady ? "Your local engine is ready. Open the workspace and choose Curved tops, Smooth morph or Slant." : "Install PancakeSlicer on this computer to enable its native non-planar modes. Browser modes are available in the workspace."}</p><button onClick={onWorkspace}>Open workspace</button></section>}
      {notice && <p role="status" className="pc-notice">{notice}</p>}
      {local && key && <button className="pc-disconnect" disabled={busy} onClick={() => {
        activeKey = ""; onNative(false); onPrinter(false); onStatus(null); setKey(""); setPaired(false); setFault(""); setStatus(null); setNotice("");
      }}>Disconnect browser</button>}
    </div>
  </div>;
}
