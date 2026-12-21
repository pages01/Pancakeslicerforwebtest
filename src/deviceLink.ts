export type Device = { id:string; label:string; online:boolean; slicer:number; native:number; printer:number };
export type Account = { name:string; code:string; id:string; label:string; pending?:boolean };
export type Group = { name:string; host:string|null; connector:string|null; printerIp:string|null; devices:Device[] };
export type Packet = { args:Record<string,unknown>; bytes?:ArrayBuffer };
type Op = "slice"|"status"|"command"|"upload";
type Handler = (op:Op, input:Packet, signal:AbortSignal)=>Promise<Packet>;
type Envelope = {id:string; type:"request"|"result"|"error"; op:Op; args:Record<string,unknown>; size:number};
type Peer = {id:string; link:string; pc:RTCPeerConnection; dc?:RTCDataChannel; ready:Promise<void>; open:()=>void; fail:(e:Error)=>void;
  outgoing:Promise<void>; abort:AbortController; pending:Map<string,{resolve:(v:Packet)=>void;reject:(e:Error)=>void}> };
const storeKey = "ad5m.profile.v1";
const cloud = (import.meta.env.VITE_PROFILE_SERVICE_URL || "https://adventurer-5m-device-profiles.artfulhorn2.chatgpt.site").replace(/\/$/, "");
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,"0")).join("");
export const localBridge = () => !!document.querySelector('meta[name="ad5m-bridge"]');
export const displayCode = (code:string) => code.slice(0,3)+"-"+(code.slice(3).match(/.{1,5}/g)||[]).join("-");
const clean = (value:string) => value.trim().toUpperCase().replace(/[\s-]/g,"");
const readSaved = ():Account|null => {try {const a=JSON.parse(localStorage.getItem(storeKey)||"null");return a && /^5M[WL][A-Z2-7]{20}$/.test(a.code)?a:null;}catch{return null;}};
const defaults = () => /iPhone/.test(navigator.userAgent)?"iPhone":/iPad/.test(navigator.userAgent)?"iPad":/Android/.test(navigator.userAgent)?"Android device":"Computer";
const sleep = (ms:number) => new Promise<void>(resolve=>setTimeout(resolve,ms));
function bounded<T>(work:Promise<T>,ms:number,message:string) {
  let timer:ReturnType<typeof setTimeout>;
  return Promise.race([work,new Promise<T>((_,reject)=>{timer=setTimeout(()=>reject(new Error(message)),ms);})]).finally(()=>clearTimeout(timer));
}

export class DeviceLink {
  account = readSaved();
  group:Group|null = null;
  status = "";
  connected = false;
  sliceReady=false;
  printerReady=false;
  nativeReady=false;
  handler:Handler = async()=>{throw new Error("Device is starting up.");};
  private listeners = new Set<()=>void>();
  private session=uid();
  private generation=0;
  private timer?:ReturnType<typeof setTimeout>;
  private cursor=0;
  private peers=new Map<string,Peer>();
  private running=false;
  subscribe(fn:()=>void) {this.listeners.add(fn); return ()=>{this.listeners.delete(fn);};}
  private change(){this.listeners.forEach(fn=>fn());}
  private save(a:Account){this.account=a;try{localStorage.setItem(storeKey,JSON.stringify(a));}catch{/* Private browsing can be session-only. */}this.change();}
  private async api(action:string, values:Record<string,unknown>, account=this.account){
    if(!account)throw new Error("Create or join a profile first.");
    if(account.code[2]==="L" && !localBridge())throw new Error("Open the local bridge address to join this LAN profile.");
    const base=account.code[2]==="L"?location.origin:cloud;
    const r=await fetch(base+"/api/profiles/"+action,{method:"POST",mode:"cors",credentials:"omit",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(10000),
      headers:{"Content-Type":"application/json",Authorization:"Bearer "+account.code},
      body:JSON.stringify({...values,id:account.id,session:this.session})});
    const data=await r.json();
    if(!r.ok)throw new Error(data.error || "Device profile service unavailable.");
    return data;
  }
  async enroll(name:string,device:string,invite?:string,lan=false){
    const code=invite?clean(invite):"5M"+(lan?"L":"W")+Array.from(crypto.getRandomValues(new Uint8Array(20)),b=>alphabet[b%32]).join("");
    if(!/^5M[WL][A-Z2-7]{20}$/.test(code))throw new Error("Enter the complete generated profile code.");
    const account:Account={name:name.trim(),id:uid(),label:device.trim()||defaults(),code,pending:!invite};
    if(!invite && (!account.name || account.name.length>48))throw new Error("Enter a profile name up to 48 characters.");
    if(account.label.length>48)throw new Error("Use a shorter device name.");
    try {
      const result=await this.api(invite?"join":"create",{name:account.name,label:account.label},account);
      account.name=result.name;delete account.pending;
    } catch(e){
      if(invite || navigator.onLine)throw e;
    }
    this.stop();this.save(account);this.start();
  }
  leave(){this.stop();this.account=null;this.group=null;this.status="";localStorage.removeItem(storeKey);this.change();}
  start(){
    if(this.running || !this.account)return;
    this.running=true;
    const generation=++this.generation;
    let joined=false;
    const poll=async()=>{
      try {
        const a=this.account;
        if(!a || generation!==this.generation)return;
        if(!joined){
          const r=await this.api(a.pending?"create":"join",{name:a.name,label:a.label});
          if(generation!==this.generation)return;
          this.save({...a,name:r.name,pending:false});joined=true;
        }
        const r=await this.api("poll",{label:a.label,cursor:this.cursor,slicer:this.sliceReady,printer:this.printerReady,native:this.nativeReady});
        if(generation!==this.generation)return;
        this.group={name:r.name,host:r.host,connector:r.connector,printerIp:r.printerIp ?? null,devices:r.devices};
        this.connected=true;this.status="";
        for(const msg of r.signals || []) {
          this.cursor=Math.max(this.cursor,msg.id);
          void this.signal(msg.sender,JSON.parse(msg.payload)).catch(()=>{});
        }
        for(const job of r.jobs||[]) void this.serveLan(job);
      }catch(e){
        if(generation!==this.generation)return;
        this.connected=false; this.status=e instanceof Error?e.message:"Profile service offline.";
      } finally {
        if(generation===this.generation){this.change();this.timer=setTimeout(poll,2500);}
      }
    };
    void poll();
  }
  reconnect(){this.stop();this.start();}
  stop(){
    this.generation++;this.running=false;this.connected=false;this.group=null;this.cursor=0;
    clearTimeout(this.timer);for (const p of [...this.peers.values()])this.close(p);
  }
  async role(role:"host"|"connector",target:string|null){
    await this.api("role",{role,target});
    if(this.group)this.group={...this.group,[role]:target};this.change();
  }
  async savePrinterIp(address:string|null) {
    const result = await this.api("printer-ip", { address });
    if (this.group) this.group = { ...this.group, printerIp: result.printerIp };
    this.change();
  }
  rename(label:string){if(this.account && label.trim())this.save({...this.account,label:label.trim().slice(0,48)});}
  chosen(role:"host"|"connector"):Device|undefined {
    const id=this.group?.[role];
    if(!this.connected || !id || id===this.account?.id)return;
    return this.group?.devices.find(d=>d.id===id && d.online && (role==="host"?(d.slicer || d.native):d.printer));
  }
  async call(target:Device,op:Op,args:Record<string,unknown>,bytes?:ArrayBuffer):Promise<Packet>{
    if(this.account?.code[2]==="L")return this.callLan(target,op,args,bytes);
    let peer=[...this.peers.values()].find(p=>p.id===target.id && p.dc?.readyState==="open");
    if(!peer){
      peer=this.peer(target.id,uid());
      try {
        this.channel(peer,peer.pc.createDataChannel("ad5m"));
        await this.sendDescription(peer,"offer");
        await bounded(peer.ready,22000,"Could not reach the device. Keep its tab open on the same network, or use a LAN profile.");
      } catch(e){this.close(peer);throw e;}
    }
    const id=uid(), p=peer;
    const wait=new Promise<Packet>((resolve,reject)=>p.pending.set(id,{resolve,reject}));
    void this.send(p,{id,type:"request",op,args,size:bytes?.byteLength||0},bytes).catch(()=>this.close(p));
    try{return await bounded(wait,op==="slice"?360000:35000,"Device response timed out. Check its status before retrying.");}
    finally{p.pending.delete(id);}
  }
  private peer(id:string, link:string){
    if(this.peers.size>=12)throw new Error("Too many device connections.");
    const pc=new RTCPeerConnection({iceServers:[]});
    let open!:()=>void, fail!:(e:Error)=>void;
    const ready=new Promise<void>((resolve,reject)=>{open=resolve;fail=reject;});ready.catch(()=>{});
    const p:Peer={id,link,pc,ready,open,fail,outgoing:Promise.resolve(),abort:new AbortController(),pending:new Map()};
    this.peers.set(link,p);
    pc.ondatachannel=e=>this.channel(p,e.channel);
    pc.onconnectionstatechange=()=>{if(["failed","closed"].includes(pc.connectionState))this.close(p);};
    setTimeout(()=>{if(p.dc?.readyState!=="open")this.close(p);},30000);
    return p;
  }
  private close(p:Peer){
    if(!this.peers.delete(p.link))return;
    const error=new Error("Device disconnected. Local slicing is still available.");
    p.fail(error);p.abort.abort();p.pending.forEach(v=>v.reject(error));p.pending.clear();p.pc.close();
  }
  private async sendDescription(p:Peer,type:"offer"|"answer"){
    await p.pc.setLocalDescription(type==="offer"?await p.pc.createOffer():await p.pc.createAnswer());
    const start=Date.now();
    while(p.pc.iceGatheringState!=="complete" && Date.now()-start<3500)await sleep(60);
    await this.api("signal",{target:p.id,link:p.link,type,sdp:p.pc.localDescription?.sdp});
  }
  private async signal(sender:string,msg:{type:"offer"|"answer";link:string;sdp:string}){
    if(msg.type==="offer"){
      if(this.peers.has(msg.link))return;
      const p=this.peer(sender,msg.link);
      try {await p.pc.setRemoteDescription({type:"offer",sdp:msg.sdp});await this.sendDescription(p,"answer");}catch{this.close(p);}
    } else {
      const p=this.peers.get(msg.link);
      if(p?.id===sender && p.pc.signalingState==="have-local-offer")await p.pc.setRemoteDescription({type:"answer",sdp:msg.sdp});
    }
  }
  private channel(p:Peer,dc:RTCDataChannel){
    p.dc=dc;dc.binaryType="arraybuffer";
    dc.onopen=p.open;dc.onclose=()=>this.close(p);dc.onerror=()=>this.close(p);
    let header:Envelope|null=null,buffer:ArrayBuffer|undefined,received=0;
    dc.onmessage=e=>{
      try {
        if(typeof e.data==="string"){
          if(header || e.data.length>32000)throw new Error();
          const h:Envelope=JSON.parse(e.data);
          if(!["request","result","error"].includes(h.type) || !["slice","upload","status","command"].includes(h.op) ||
            !Number.isSafeInteger(h.size) || h.size<0 || h.size>96*1024*1024)throw new Error();
          header=h; received=0; buffer=h.size?new ArrayBuffer(h.size):undefined;
        } else {
          if(!header || !buffer || !(e.data instanceof ArrayBuffer) || received+e.data.byteLength>header.size)throw new Error();
          new Uint8Array(buffer,received,e.data.byteLength).set(new Uint8Array(e.data));received+=e.data.byteLength;
        }
        if(header && received===header.size){
          const h=header,bytes=buffer;header=null;buffer=undefined;
          if(h.type==="request")void this.serve(p,h,bytes);
          else {const slot=p.pending.get(h.id);if(h.type==="error")slot?.reject(new Error(String(h.args.error)));else slot?.resolve({args:h.args,bytes});}
        }
      }catch{this.close(p);}
    };
  }
  private send(p:Peer,h:Envelope,bytes?:ArrayBuffer){
    const deliver=async()=>{
      const dc=p.dc;if(!dc || dc.readyState!=="open")throw new Error("Device disconnected.");
      dc.send(JSON.stringify(h));
      if(!bytes)return;
      for(let i=0;i<bytes.byteLength;i+=16384){
        while(dc.bufferedAmount>262144 && dc.readyState==="open")await sleep(8);
        if(dc.readyState!=="open")throw new Error("Device disconnected.");
        dc.send(new Uint8Array(bytes,i,Math.min(16384,bytes.byteLength-i)));
      }
    };
    p.outgoing=p.outgoing.then(deliver);return p.outgoing;
  }
  private async execute(op:Op,packet:Packet,signal:AbortSignal){
    const role=op==="slice"?"host":"connector";
    if(!this.account || this.group?.[role]!==this.account.id)throw new Error("The selected device role has changed.");
    if(op!=="slice" && !this.printerReady)throw new Error("Pair the selected printer device with its local bridge first.");
    return this.handler(op,packet,signal);
  }
  private async serve(p:Peer,h:Envelope,bytes?:ArrayBuffer){
    try {const v=await this.execute(h.op,{args:h.args,bytes},p.abort.signal);
      await this.send(p,{...h,type:"result",args:v.args,size:v.bytes?.byteLength||0},v.bytes);
    }catch(e){await this.send(p,{...h,type:"error",args:{error:e instanceof Error?e.message:"Device operation failed."},size:0}).catch(()=>this.close(p));}
  }
  private lanHeaders(){const a=this.account!;return {Authorization:"Bearer "+a.code,"X-Device":a.id,"X-Session":this.session};}
  private async callLan(target:Device,op:Op,args:Record<string,unknown>,bytes?:ArrayBuffer):Promise<Packet>{
    const r=await fetch("/api/relay/request",{method:"POST",headers:{...this.lanHeaders(),"X-Target":target.id,"X-Op":op,"X-Args":encodeURIComponent(JSON.stringify(args))},body:bytes,signal:AbortSignal.timeout(op==="slice"?360000:35000)});
    if(!r.ok)throw new Error((await r.json()).error || "LAN relay failed.");
    const meta=JSON.parse(decodeURIComponent(r.headers.get("X-Args")||"%7B%7D"));
    return {args:meta,bytes:op==="slice"?await r.arrayBuffer():undefined};
  }
  private lanActive=new Set<string>();
  private async serveLan(job:string) {
    if(this.lanActive.has(job) || !this.account)return;
    this.lanActive.add(job);
    const headers=this.lanHeaders();
    try {
      const r=await fetch("/api/relay/pick/"+job,{method:"POST",headers});
      if(!r.ok)return;
      const op=r.headers.get("X-Op") as Op;
      const args=JSON.parse(decodeURIComponent(r.headers.get("X-Args")||"%7B%7D"));
      const bytes=await r.arrayBuffer();
      const v=await this.execute(op,{args,bytes},AbortSignal.timeout(340000));
      await fetch("/api/relay/done/"+job,{method:"POST",headers:{...headers,"X-Args":encodeURIComponent(JSON.stringify(v.args))},body:v.bytes});
    }catch(e){await fetch("/api/relay/error/"+job,{method:"POST",headers,body:String(e instanceof Error?e.message:"Device action failed.").slice(0,400)}).catch(()=>{});}
    finally{this.lanActive.delete(job);}
  }
}
