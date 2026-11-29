// A local stand-in for Dropbox, to try cloud sync on the desk without an account (docs/CLOUD-SYNC.md, dev only):
//   node scripts/fake-dropbox.mjs            (listens on 127.0.0.1:1499)
//   LIGHTS_DROPBOX_BASE=http://127.0.0.1:1499 LIGHTS_PORT=1470 node server.mjs
// The sign-in page approves at once and sends the browser back. POST /debug/other-computer {name} saves a changed copy
// of that show as "Venue Mac" (a new cue; rename also renames the first cue), to see the "newer version" bar and the merge.
import http from 'node:http';import {fakeDropbox} from '../tests/fixtures/fake-dropbox.mjs';
const box=fakeDropbox(),port=Number(process.env.PORT??1499);
const server=http.createServer(async(req,res)=>{
 const url=new URL(req.url,'http://127.0.0.1');
 if(req.method==='GET'&&url.pathname==='/oauth2/authorize'){const {code,state}=box.authorize(url.href),back=url.searchParams.get('redirect_uri');
  if(!back){res.writeHead(200,{'content-type':'text/html'});return res.end(`<p>Fake Dropbox: paste this code in StageLight: <code>${code}</code></p>`)}
  res.writeHead(302,{location:`${back}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`});return res.end()}
 const chunks=[];for await(const c of req)chunks.push(c);const body=Buffer.concat(chunks).toString('utf8');
 if(url.pathname==='/debug/other-computer'){const {name,rename}=JSON.parse(body||'{}'),f=box.files.get(String(name).toLowerCase()+'.json');if(!f){res.writeHead(404);return res.end('no such show')}
  const show=JSON.parse(f.text);if(rename)show.cues[0].name=rename;show.cues.push({id:'venue-'+Date.now(),name:'Added at the venue',duration:5,loop:false,tracks:[],look:[{id:show.fixtures[0].id,values:{intensity:1}}]});show._sync={computer:'Venue Mac',savedAt:new Date().toISOString(),revision:(show._sync?.revision??0)+1};
  const r=await box.fetch('/2/files/upload',{headers:{authorization:'Bearer access-x','dropbox-api-arg':JSON.stringify({path:'/'+f.name,mode:{'.tag':'update',update:f.rev}})},body:JSON.stringify(show)});res.writeHead(r.status);return res.end(await r.text())}
 const r=await box.fetch(url.pathname,{headers:Object.fromEntries(Object.entries(req.headers)),body});
 const headers={'content-type':'application/json'};const result=r.headers.get('dropbox-api-result');if(result)headers['dropbox-api-result']=result;res.writeHead(r.status,headers);res.end(await r.text());
});
server.listen(port,'127.0.0.1',()=>console.log(`Fake Dropbox on http://127.0.0.1:${port}`));
