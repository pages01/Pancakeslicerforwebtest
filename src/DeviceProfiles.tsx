import { useState, type ReactNode } from "react";
import { DeviceLink, displayCode } from "./deviceLink";
import ToolheadPreview from "./ToolheadPreview";
import type { Status } from "./PrinterControl";
import "./device-profiles.css";

export default function DeviceProfiles({ link, status, children }: { link: DeviceLink; status: Status | null; children: ReactNode }) {
  const [name, setName] = useState("");
  const [device, setDevice] = useState("");
  const [code, setCode] = useState("");
  const [joining, setJoining] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit() {
    setBusy(true); setError("");
    try { await link.enroll(name, device, joining ? code : undefined); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not connect."); }
    finally { setBusy(false); }
  }
  const account = link.account;
  return <main className="devices-page">
    {children}
    <h2>Your devices</h2>
    {!account ? <section className="devices-card">
      <h2>{joining ? "Join a profile" : "Create a profile"}</h2>
      {!joining && <label>Your name<input value={name} maxLength={48} onChange={e => setName(e.target.value)} /></label>}
      <label>Device name<input value={device} maxLength={48} placeholder="e.g. My phone" onChange={e => setDevice(e.target.value)} /></label>
      {joining && <label>Profile code<input value={code} autoCapitalize="characters" onChange={e => setCode(e.target.value)} /></label>}
      <button className="primary-btn" disabled={busy} onClick={() => void submit()}>{joining ? "Join profile" : "Create profile"}</button>
      <button className="text-button" onClick={() => { setJoining(!joining); setError(""); }}>{joining ? "Create a new profile" : "Already have a code? Join"}</button>
      {error && <p role="alert">{error}</p>}
    </section> : <section className="devices-card">
      <h2>{account.name}'s profile</h2>
      <p>Enter this code on your other devices. Anyone with the code can join and control the selected printer connection.</p>
      <div className="profile-code">{displayCode(account.code)}</div>
      <button className="secondary-btn" onClick={() => void navigator.clipboard?.writeText(displayCode(account.code))}>Copy code</button>
      <p>{link.connected ? "Connected" : link.status || "Connecting…"}</p>
      <h3>Devices</h3>
      <ul>{link.group?.devices.map(d => <li key={d.id}>{d.label}{d.id === account.id ? " (this device)" : ""} · {d.online ? "Online" : "Offline"}</li>)}</ul>
      {([ ["host", "Slice on"], ["connector", "Printer connection"] ] as const).map(([role, title]) => <label key={role}>{title}
        <select value={link.group?.[role] || ""} disabled={!link.connected} onChange={e => void link.role(role, e.target.value || null).catch(err => setError(String(err)))}>
          <option value="">This device</option>
          {link.group?.devices.map(d => <option key={d.id} value={d.id}>{d.label}{d.online ? "" : " (offline)"}</option>)}
        </select>
      </label>)}
      <p>Keep the slicing device open while it works. If the selected device is offline, slicing runs on this device.</p>
      {error && <p role="alert">{error}</p>}
      <button className="secondary-btn" onClick={() => link.leave()}>Leave profile on this device</button>
    </section>}
    <section className="devices-card toolhead-preview">
      <h2>Printer status</h2>
      {status ? <><p>{status.name} · {status.state}</p><div className="monitor-grid">
        <div>Nozzle <strong>{status.nozzle == null ? "—" : status.nozzle + " °C"}</strong></div>
        <div>Bed <strong>{status.bed == null ? "—" : status.bed + " °C"}</strong></div>
        <div>Print speed <strong>{status.speed == null ? "—" : status.speed + "%"}</strong></div>
        <div>Part fan <strong>{status.fan == null ? "—" : status.fan + "%"}</strong></div>
        <div>Layer <strong>{status.layer == null ? "—" : status.layer + (status.totalLayers == null ? "" : " / " + status.totalLayers)}</strong></div>
        <div>Remaining <strong>{status.remaining == null ? "—" : Math.round(status.remaining / 60) + " min"}</strong></div>
      </div></> : <p>Connect a printer to see its reported readings.</p>}
    </section>
    <ToolheadPreview status={status} />
  </main>;
}
