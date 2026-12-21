// FlashForge's LAN HTTP interface. The host and credentials are set only by
// the machine running the bridge. Browser requests select an action, never a URL.
export class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function numeric(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function printerClient({ address, serial, code }, transport = fetch) {
  async function request(path, payload) {
    let res;
    try {
      res = await transport(`http://${address}:8898/${path}`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(4500),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ serialNumber: serial, checkCode: code, payload })
      });
    } catch {
      throw new RequestError(502, 'Printer not found or unreachable. Check the IP address, Wi-Fi and LAN mode.');
    }
    if (!res.ok) throw new RequestError(502, 'The printer responded with an HTTP error. Check its LAN mode and firmware.');
    let result;
    try { result = await res.json(); }
    catch { throw new RequestError(502, 'The device at this IP did not return a valid printer response.'); }
    if (result?.code !== 0) {
      throw new RequestError(502, 'Printer rejected the request. Check LAN mode, serial number and access code.');
    }
    return result;
  }

  async function status() {
    const { detail } = await request('detail');
    const pid = typeof detail?.pid === 'string' ? Number.parseInt(detail.pid, 16) : detail?.pid;
    if (pid !== 35) throw new RequestError(409, 'The printer must identify as a Flashforge Adventurer 5M.');
    if (typeof detail.status !== 'string') throw new RequestError(502, 'Printer status is unavailable.');
    return {
      name: String(detail.name || 'Adventurer 5M'), state: detail.status,
      firmware: String(detail.firmwareVersion || ''), job: String(detail.printFileName || ''),
      progress: numeric(detail.printProgress), nozzle: numeric(detail.rightTemp),
      nozzleTarget: numeric(detail.rightTargetTemp), bed: numeric(detail.platTemp),
      bedTarget: numeric(detail.platTargetTemp),
      layer: numeric(detail.printLayer), totalLayers: numeric(detail.targetPrintLayer),
      elapsed: numeric(detail.printDuration), remaining: numeric(detail.estimatedTime),
      speed: numeric(detail.currentPrintSpeed), fan: numeric(detail.coolingFanSpeed),
      material: typeof detail.rightFilamentType === 'string' ? detail.rightFilamentType : '',
      error: typeof detail.errorCode === 'string' ? detail.errorCode : '' 
    };
  }

  let activeCommand = false;
  async function command(input) {
    if (activeCommand) throw new RequestError(409, 'Another printer command is in progress.');
    const action = input?.action;
    let payload;
    if (action === 'nozzle' || action === 'bed') {
      const limit = action === 'nozzle' ? 265 : 100;
      if (!Number.isInteger(input.target) || input.target < 0 || input.target > limit) {
        throw new RequestError(400, `Enter a whole number from 0 to ${limit} °C.`);
      }
      const key = action === 'nozzle' ? 'rightNozzle' : 'platform';
      payload = { cmd: 'temperatureCtl_cmd', args: { [key]: input.target || -100 } };
    } else if (action === 'pause' || action === 'resume') {
      payload = { cmd: 'jobCtl_cmd', args: { jobID: '', action: action === 'pause' ? 'pause' : 'continue' } };
    } else {
      throw new RequestError(400, 'Unknown printer action.');
    }
    activeCommand = true;
    try {
      const live = await status();
      if (action === 'pause' && live.state !== 'printing') throw new RequestError(409, 'Pause is available during an active print.');
      if (action === 'resume' && live.state !== 'pause') throw new RequestError(409, 'Resume is available after the printer reports a paused job.');
      await request('control', payload);
      return { dispatched: true };
    } finally {
      activeCommand = false;
    }
  }
  async function upload(name, bytes) {
    await status();
    const form = new FormData();
    form.append('gcodeFile', new Blob([bytes], {type: 'application/octet-stream'}), name);
    let result;
    try {
      const response = await transport('http://' + address + ':8898/uploadGcode', {
        method: 'POST', body: form, redirect: 'error', signal: AbortSignal.timeout(120_000),
        headers: { serialNumber: serial, checkCode: code, fileSize: String(bytes.length), printNow: 'false', levelingBeforePrint: 'false' }
      });
      if (!response.ok) throw new Error();
      result = await response.json();
    } catch { throw new RequestError(502, 'Transfer interrupted. Check the printer’s file list before retrying.'); }
    if (result?.code !== 0) throw new RequestError(502, 'The printer could not store this file.');
    return { name };
  }
  return { status, command, upload };
}
