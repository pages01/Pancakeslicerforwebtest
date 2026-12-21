import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { makeHandler, privateIP } from './server.mjs';
import { printerClient } from './printer.mjs';
import { checkMesh } from './native-slice.mjs';

function fixture(state='printing', pid='0023') {
  const calls = [];
  const transport = async (url, options) => {
    calls.push({ url, options });
    return Response.json({ code:0, detail: { pid, status:state, printProgress:.42, rightTemp:211, platTemp:60 } });
  };
  return { client: printerClient({ address:'192.168.1.8', serial:'test-serial',code:'test-code' },transport), calls };
}

test('stock 5M telemetry and temperature targets', async () => {
  const {client,calls} = fixture();
  assert.equal((await client.status()).progress,.42);
  for (const [action,target,expected] of [['bed',60,{platform:60}],['nozzle',220,{rightNozzle:220}],['nozzle',0,{rightNozzle:-100}]]) {
    await client.command({action,target});
    const call = calls.at(-1);
    assert.equal(call.url,'http://192.168.1.8:8898/control');
    assert.deepEqual(JSON.parse(call.options.body),{serialNumber:'test-serial',checkCode:'test-code',payload:{cmd:'temperatureCtl_cmd',args:expected}});
  }
  await assert.rejects(client.command({action:'bed',target:101}));
  await assert.rejects(client.command({action:'nozzle',target:266}));
  await assert.rejects(fixture('ready','0024').client.command({action:'bed',target:20}),/identify/);
});

test('manual spool changes follow reported job state', async () => {
  for (const [state,action,wire] of [['printing','pause','pause'],['pause','resume','continue']]) {
    const {client,calls} = fixture(state);
    await client.command({action});
    assert.equal(JSON.parse(calls.at(-1).options.body).payload.args.action,wire);
  }
  await assert.rejects(fixture('ready').client.command({action:'pause'}),/active print/);
  await assert.rejects(fixture('printing').client.command({action:'resume'}),/paused job/);
});

test('file transfer stores G-code without starting a job', async () => {
  const {client,calls} = fixture('ready');
  await client.upload('part.gcode',Buffer.from('G90\n'));
  const {url,options} = calls.at(-1);
  assert.match(url,/\/uploadGcode$/);
  assert.equal(options.headers.printNow,'false');
  assert.equal(options.headers.fileSize,'4');
  assert.equal(options.body.get('gcodeFile').name,'part.gcode');
});

test('bridge authenticates commands and serves same-origin sessions', async t => {
  const {client,calls} = fixture();
  const hosts = [];
  const server = createServer(makeHandler({ printer:client, token:'test-only', dist:'',allowedHosts:hosts,scheme:'http' }));
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(() => server.close());
  const host = '127.0.0.1:' + server.address().port;
  hosts.push(host);
  const origin = 'http://' + host;
  const send = (headers, path='session') => fetch(origin + '/api/5m/' + path, {method:'POST',headers,body:'{}'});
  const headers = { Origin: origin, Authorization:'Bearer test-only','Content-Type':'application/json' };
  assert.equal((await send({...headers,Authorization:''})).status,401);
  assert.equal((await send({...headers,Origin:'https://example.org'})).status,403);
  const paired = await send(headers);
  assert.equal((await paired.json()).printerConfigured,true);
  assert.equal(paired.headers.get('cross-origin-opener-policy'),'same-origin');
  assert.equal(calls.length,0);
  assert.equal((await send(headers,'status')).status,200);
  assert.equal(privateIP('192.168.1.2'),true);
  assert.equal(privateIP('8.8.8.8'),false);
  assert.throws(() => checkMesh(Buffer.alloc(84)),/binary STL/);
});
