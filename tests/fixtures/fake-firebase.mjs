// In-memory stand-in for the Firebase Auth and Storage REST APIs that engine/firebase.mjs uses (tests only).
// One account (show@test.local / test-password); every storage call needs its id token, like the Storage rules in
// firebase/storage.rules. fetch(url, init) answers like the real services, for both production and emulator URLs.
export function fakeFirebase({email='show@test.local',password='test-password',uid='show-uid'}={}){
 const objects=new Map(),tokens=new Set(),refresh=new Set(),calls=[];let n=0;
 const json=(status,v)=>new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json'}});
 const err=(status,message)=>json(status,{error:{code:status,message}});
 async function fetch(url,init={}){
  const u=new URL(url),method=init.method??'GET',h=Object.fromEntries(Object.entries(init.headers??{}).map(([k,v])=>[k.toLowerCase(),v]));calls.push(method+' '+u.pathname+u.search);
  if(u.pathname.endsWith('accounts:signInWithPassword')){const b=JSON.parse(init.body);if(b.email!==email||b.password!==password)return err(400,'INVALID_LOGIN_CREDENTIALS');const id='id-'+ ++n,r='refresh-secret-'+n;tokens.add(id);refresh.add(r);return json(200,{idToken:id,refreshToken:r,expiresIn:'3600',localId:uid,email})}
  if(u.pathname.endsWith('/v1/token')){const r=new URLSearchParams(init.body).get('refresh_token');if(!refresh.has(r))return err(400,'INVALID_REFRESH_TOKEN');const id='id-'+ ++n;tokens.add(id);return json(200,{id_token:id,refresh_token:r,expires_in:'3600'})}
  const m=u.pathname.match(/^\/v0\/b\/([^/]+)\/o(?:\/(.+))?$/);if(!m)return err(404,'Not found');
  if(!tokens.has(String(h.authorization??'').replace(/^Firebase /,'')))return err(403,'Permission denied.');
  const name=m[2]?decodeURIComponent(m[2]):null;
  if(method==='POST'&&!name){const key=u.searchParams.get('name');const buf=Buffer.from(await new Response(init.body).arrayBuffer());objects.set(key,{buf,type:h['content-type']});return json(200,{name:key,size:String(buf.length)})}
  if(method==='GET'&&!name){const prefix=u.searchParams.get('prefix')??'',d=u.searchParams.get('delimiter'),prefixes=new Set(),items=[];
   for(const k of objects.keys())if(k.startsWith(prefix)){const rest=k.slice(prefix.length),i=d?rest.indexOf(d):-1;if(i>=0)prefixes.add(prefix+rest.slice(0,i+1));else items.push({name:k})}
   return json(200,{prefixes:[...prefixes].sort(),items})}
  const o=objects.get(name);
  if(method==='DELETE'){if(!o)return err(404,'Not found');objects.delete(name);return new Response(null,{status:204})}
  if(method==='GET'){if(!o)return err(404,'Not found');return u.searchParams.get('alt')==='media'?new Response(o.buf,{status:200}):json(200,{name,size:String(o.buf.length)})}
  return err(405,'Method not allowed');
 }
 return {fetch,objects,calls,revoke(){refresh.clear();tokens.clear()},json:k=>JSON.parse(objects.get(k).buf.toString('utf8')),keys:prefix=>[...objects.keys()].filter(k=>k.startsWith(prefix)).sort()};
}
