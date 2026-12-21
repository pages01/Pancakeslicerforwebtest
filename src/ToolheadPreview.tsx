import { useEffect, useMemo, useRef, useState } from "react";
import type { Status } from "./PrinterControl";

type Point = { x: number; y: number; z: number; elapsed: number };

// The file gives commanded moves, not the printer's measured position.
function parseMoves(text: string): Point[] {
  const points: Point[] = [];
  let x = 0, y = 0, z = 0, feed = 1800, elapsed = 0, scale = 1;
  let absolute = true;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split(";", 1)[0].trim();
    const command = line.match(/^G(\d+)\b/i);
    if (!command) continue;
    const number = Number(command[1]);
    if (number === 20) { scale = 25.4; continue; }
    if (number === 21) { scale = 1; continue; }
    if (number === 90) { absolute = true; continue; }
    if (number === 91) { absolute = false; continue; }
    const values: Record<string, number> = {};
    for (const match of line.slice(command[0].length).matchAll(/([XYZF])\s*([-+]?(?:\d*\.)?\d+)/gi)) values[match[1].toUpperCase()] = Number(match[2]);
    if (number === 92) {
      if (values.X !== undefined) x = values.X * scale;
      if (values.Y !== undefined) y = values.Y * scale;
      if (values.Z !== undefined) z = values.Z * scale;
      continue;
    }
    if (number !== 0 && number !== 1) continue;
    if (values.F > 0) feed = values.F * scale;
    const nextX = values.X === undefined ? x : (absolute ? 0 : x) + values.X * scale;
    const nextY = values.Y === undefined ? y : (absolute ? 0 : y) + values.Y * scale;
    const nextZ = values.Z === undefined ? z : (absolute ? 0 : z) + values.Z * scale;
    const distance = Math.hypot(nextX - x, nextY - y, nextZ - z);
    if (distance > 0) {
      elapsed += distance / feed;
      points.push({ x: nextX, y: nextY, z: nextZ, elapsed });
    }
    x = nextX; y = nextY; z = nextZ;
  }
  return points;
}

export default function ToolheadPreview({ status }: { status: Status | null }) {
  const [file, setFile] = useState("");
  const [moves, setMoves] = useState<Point[]>([]);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [follow, setFollow] = useState(true);
  const canvas = useRef<HTMLCanvasElement>(null);
  const matchesJob = Boolean(file && status?.job && file.toLowerCase() === status.job.split(/[\\/]/).pop()?.toLowerCase());
  useEffect(() => {
    if (follow && matchesJob && status?.progress != null && Number.isFinite(status.progress)) {
      setProgress(Math.round(Math.max(0, Math.min(1, status.progress)) * 100));
    }
  }, [follow, matchesJob, status?.progress]);
  const point = useMemo(() => {
    if (!moves.length) return null;
    const time = moves[moves.length - 1].elapsed * progress / 100;
    let low = 0, high = moves.length - 1;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (moves[mid].elapsed < time) low = mid + 1; else high = mid;
    }
    return moves[low];
  }, [moves, progress]);
  useEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    context.clearRect(0, 0, 440, 440);
    context.fillStyle = "#252726"; context.fillRect(20, 20, 400, 400);
    context.strokeStyle = "#555a55";
    for (let i = 0; i <= 10; i++) {
      context.beginPath(); context.moveTo(20 + i * 40, 20); context.lineTo(20 + i * 40, 420);
      context.moveTo(20, 20 + i * 40); context.lineTo(420, 20 + i * 40); context.stroke();
    }
    if (point) {
      const cx = 220 + point.x / 220 * 400, cy = 220 - point.y / 220 * 400;
      context.fillStyle = "#ffbf3c"; context.beginPath(); context.arc(cx, cy, 9, 0, Math.PI * 2); context.fill();
    }
  }, [point]);
  async function load(file: File | undefined) {
    if (!file) return;
    setError(""); setMoves([]); setFile(file.name); setProgress(0);
    if (file.size > 50 * 1024 * 1024) { setError("Choose a G-code file smaller than 50 MB."); return; }
    const parsed = parseMoves(await file.text());
    if (!parsed.length) { setError("No linear movement commands were found."); return; }
    setMoves(parsed);
  }
  return <section className="devices-card toolhead-preview">
    <h2>Printhead preview</h2>
    <p>Load the G-code for the print to preview an estimated position. When the filename matches the active print, the preview can follow reported progress.</p>
    <label>G-code file<input type="file" accept=".gcode,.gco,.gc,text/plain" onChange={event => void load(event.target.files?.[0])} /></label>
    {error && <p role="alert">{error}</p>}
    {moves.length > 0 && <>
      <p>{file}</p>
      <canvas ref={canvas} width={440} height={440} aria-label="Estimated printhead position on the build plate" />
      {matchesJob && <label><input type="checkbox" checked={follow} onChange={event => setFollow(event.target.checked)} /> Follow reported print progress</label>}
      <label>Estimated progress · {progress}%<input type="range" min="0" max="100" value={progress} onChange={event => { setFollow(false); setProgress(Number(event.target.value)); }} /></label>
      {point && <p>Estimated X {point.x.toFixed(1)} · Y {point.y.toFixed(1)} · Z {point.z.toFixed(2)} mm</p>}
      <p>Timing excludes heating, pauses, acceleration and arc moves. Actual position can differ.</p>
    </>}
  </section>;
}
