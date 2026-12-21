import { profileRequest } from './api.mjs';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/') return new Response('Adventurer 5M Suite device profiles. Open the Suite to create or join a profile.\n',{headers:{'Content-Type':'text/plain'}});
    if (!url.pathname.startsWith('/api/profiles/')) return new Response('Not found',{status:404});
    // Caller supplies a high-entropy shared code. No cookies or ambient user
    // identity are accepted, so LAN bridge origins can use the same service.
    const headers = {'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'POST, OPTIONS',
      'Access-Control-Allow-Headers':'Authorization, Content-Type','Access-Control-Max-Age':'86400','Cache-Control':'no-store'};
    if (request.method === 'OPTIONS') return new Response(null,{status:204,headers});
    if (Number(request.headers.get('content-length')) > 24000) return new Response('Too large',{status:413,headers});
    const response = await profileRequest(request,env.DB);
    for (const [key,value] of Object.entries(headers)) response.headers.set(key,value);
    return response;
  }
};
