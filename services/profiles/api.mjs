// This service exchanges device presence and WebRTC session descriptions.
// STL, toolpaths and printer commands travel on browser-to-browser channels.
const codePattern = /^5M[WL][A-Z2-7]{20}$/;
const idPattern = /^[0-9a-f]{32}$/;
const json = (status, body) => new Response(JSON.stringify(body), {
  status, headers: {'Content-Type':'application/json','Cache-Control':'no-store'}
});
function label(text) { return typeof text === 'string' && text.trim().length > 0 && text.length <= 48; }

export async function profileRequest(request, db) {
  if (request.method !== 'POST') return json(405,{error:'POST required.'});
  const code = request.headers.get('Authorization')?.replace(/^Bearer /,'');
  if (!code || !codePattern.test(code)) return json(401,{error:'Enter a valid suite code.'});
  const raw = await request.text();
  if (raw.length > 24000) return json(413,{error:'Profile message is too large.'});
  let input;
  try { input = JSON.parse(raw); } catch { return json(400,{error:'Invalid profile message.'}); }
  if (!idPattern.test(input?.id) || !idPattern.test(input?.session)) return json(400,{error:'Invalid device registration.'});
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(code)));
  const profile = Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('');
  const op = new URL(request.url).pathname.split('/').pop();
  const {id,session} = input;
  const now = Date.now();
  const query = (sql,...args) => db.prepare(sql).bind(...args);
  if (op === 'create') {
    if (!label(input.name)) return json(400,{error:'Enter a name up to 48 characters.'});
    await query('INSERT OR IGNORE INTO profiles(id,name) VALUES(?,?)',profile,input.name.trim()).run();
  }
  const room = await query('SELECT name,host,connector,printer_ip AS printerIp FROM profiles WHERE id=?',profile).first();
  if (!room) return json(404,{error:'No profile matches this code. Check the code and its connection method.'});
  if (op === 'create' || op === 'join') {
    if (!label(input.label)) return json(400,{error:'Enter a device name up to 48 characters.'});
    await query('INSERT INTO devices(profile,id,session,label,seen,slicer,printer,native) VALUES(?,?,?,?,?,0,0,0) ON CONFLICT(profile,id) DO UPDATE SET session=excluded.session,label=excluded.label,seen=excluded.seen',
      profile,id,session,input.label.trim(),now).run();
    return json(200,room);
  }
  const member = await query('SELECT session FROM devices WHERE profile=? AND id=?',profile,id).first();
  if (!member || member.session !== session) return json(409,{error:'Another tab has this device session. Reconnect here to take over.'});
  if (op === 'printer-ip') {
    const address = input.address;
    if (address !== null && (typeof address !== 'string' || !/^(?:\d{1,3}\.){3}\d{1,3}$/.test(address) || address.split('.').some(part => Number(part) > 255 || String(Number(part)) !== part))) {
      return json(400,{error:'Enter a valid IPv4 address.'});
    }
    await query('UPDATE profiles SET printer_ip=? WHERE id=?',address,profile).run();
    return json(200,{printerIp:address});
  }
  if (op === 'role') {
    if (!['host','connector'].includes(input.role)) return json(400,{error:'Unknown device role.'});
    if (input.target !== null && (!idPattern.test(input.target) || !await query('SELECT id FROM devices WHERE profile=? AND id=?',profile,input.target).first())) return json(400,{error:'Unknown device.'});
    const sql = input.role === 'host' ? 'UPDATE profiles SET host=? WHERE id=?' : 'UPDATE profiles SET connector=? WHERE id=?';
    await query(sql,input.target,profile).run();
    return json(200,{saved:true});
  }
  if (op === 'signal') {
    if (!idPattern.test(input.target) || !idPattern.test(input.link) || !['offer','answer'].includes(input.type) ||
        typeof input.sdp !== 'string' || !input.sdp.startsWith('v=0') || input.sdp.length > 18000) return json(400,{error:'Invalid peer connection request.'});
    const peer = await query('SELECT session FROM devices WHERE profile=? AND id=? AND seen>?',profile,input.target,now-25000).first();
    if (!peer) return json(409,{error:'The other device is offline.'});
    await query('INSERT INTO signals(profile,recipient,session,sender,sent,payload) VALUES(?,?,?,?,?,?)',profile,input.target,peer.session,id,now,
      JSON.stringify({link:input.link,type:input.type,sdp:input.sdp})).run();
    return json(200,{sent:true});
  }
  if (op !== 'poll') return json(404,{error:'Unknown profile operation.'});
  if (!label(input.label)) return json(400,{error:'Invalid device name.'});
  const [,,devices,inbox] = await db.batch([
    query('UPDATE devices SET seen=?,slicer=?,printer=?,native=?,label=? WHERE profile=? AND id=? AND session=?',
      now,Number(!!input.slicer),Number(!!input.printer),Number(!!input.native),input.label.trim(),profile,id,session),
    query('DELETE FROM signals WHERE sent<? OR (profile=? AND recipient=? AND session=? AND id<=?)',
      now-60000,profile,id,session,Number.isSafeInteger(input.cursor)?input.cursor:0),
    query('SELECT id,label,seen,slicer,printer,native FROM devices WHERE profile=? ORDER BY seen DESC LIMIT 32',profile),
    query('SELECT id,sender,payload FROM signals WHERE profile=? AND recipient=? AND session=? AND sent>? ORDER BY id LIMIT 24',profile,id,session,now-45000)
  ]);
  return json(200,{...room,devices:devices.results.map(d=>({...d,online:d.seen>now-20000})),signals:inbox.results});
}
