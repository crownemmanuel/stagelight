// An in-memory stand-in for Dropbox's HTTP API (OAuth token, files, users), for tests and scripts/fake-dropbox.mjs.
// Only the calls engine/cloud.mjs makes, with Dropbox's revision rules: a strict update with an old rev is a conflict.
import crypto from 'node:crypto';
const b64url=b=>b.toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
export function fakeDropbox(){
 const files=new Map(),codes=new Map();let n=0,tokens=0;const box={files,revoked:0,calls:[]};
 const reply=(status,body,headers={})=>({ok:status<300,status,headers:{get:k=>headers[k.toLowerCase()]??null},json:async()=>typeof body==='string'?JSON.parse(body):body,text:async()=>typeof body==='string'?body:JSON.stringify(body)});
 const meta=(name,f)=>({'.tag':'file',name,path_display:'/'+name,rev:f.rev,server_modified:f.at,size:Buffer.byteLength(f.text)});
 box.authorize=url=>{const u=new URL(url),code='code-'+(++n)+'-abcdefgh';codes.set(code,u.searchParams.get('code_challenge'));return {code,state:u.searchParams.get('state')}};
 box.fetch=async(url,{headers={},body})=>{
  box.calls.push(url);const arg=headers['dropbox-api-arg']?JSON.parse(headers['dropbox-api-arg']):null,j=typeof body==='string'&&headers['content-type']==='application/json'?JSON.parse(body):null;
  if(url.endsWith('/oauth2/token')){const p=new URLSearchParams(String(body));
   if(p.get('grant_type')==='authorization_code'){const ch=codes.get(p.get('code'));if(!ch||b64url(crypto.createHash('sha256').update(p.get('code_verifier')).digest())!==ch)return reply(400,{error:'invalid_grant'});codes.delete(p.get('code'));return reply(200,{access_token:'access-'+(++tokens),expires_in:14400,refresh_token:'refresh-secret-'+tokens,account_id:'dbid:op'})}
   return reply(200,{access_token:'access-'+(++tokens),expires_in:14400})}
  if(!String(headers.authorization).startsWith('Bearer access-'))return reply(401,{error_summary:'invalid_access_token/'});
  const key=(arg??j)?.path?.slice(1).toLowerCase();
  if(url.endsWith('users/get_current_account'))return reply(200,{account_id:'dbid:op',name:{display_name:'The Operator'},email:'op@example.test'});
  if(url.endsWith('auth/token/revoke')){box.revoked++;return reply(200,null)}
  if(url.endsWith('files/get_metadata')){const f=files.get(key);return f?reply(200,meta(f.name,f)):reply(409,{error_summary:'path/not_found/..'})}
  if(url.endsWith('files/list_folder'))return reply(200,{entries:[...files.values()].map(f=>meta(f.name,f)),has_more:false});
  if(url.endsWith('files/download')){const f=files.get(key);return f?reply(200,f.text,{'dropbox-api-result':JSON.stringify(meta(f.name,f))}):reply(409,{error_summary:'path/not_found/'})}
  if(url.endsWith('files/upload')){const f=files.get(key),m=arg.mode;
   if(m['.tag']==='add'&&f||m['.tag']==='update'&&f?.rev!==m.update)return reply(409,{error_summary:'path/conflict/file/..'});
   const nf={name:arg.path.slice(1),text:String(body),rev:'rev'+(++n),at:new Date(Date.now()+n*1000).toISOString().replace(/\.\d+Z$/,'Z')};files.set(key,nf);return reply(200,meta(nf.name,nf))}
  return reply(404,{error_summary:'unknown'});
 };
 return box;
}
