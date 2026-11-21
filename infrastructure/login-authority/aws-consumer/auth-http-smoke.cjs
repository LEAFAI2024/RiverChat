const assert = require('node:assert/strict');
const express = require('/app/node_modules/express');
const { LeafLoginBridge, createLeafRouter, HttpLeafLoginAuthorityClient, LeafFoundationError } = require('/app/packages/api/dist/index.cjs');
let ErrorType;
try { new LeafLoginBridge({tenantId:'tenant',encryptionKey:Buffer.alloc(32),sessionTtlMs:60000}); } catch(e) { ErrorType=e.constructor; }
assert(ErrorType && ErrorType.name === 'FoundationError');
assert.equal(ErrorType, LeafFoundationError);
assert.throws(() => new HttpLeafLoginAuthorityClient({baseUrl:'http://example.invalid/',serviceKey:'invalid'}), (error) => error instanceof ErrorType && error.code === 'INVALID_AUTHORITY_CONFIGURATION');
let calls=[],failure;
const next=(_req,_res,next)=>next();
const bridge={ login:async (...args)=>{ calls.push(args); if(failure) throw new ErrorType(failure); return {riverUserId:'u',sessionId:'x'.repeat(64),expiresAt:new Date('2030-01-01'),verifiedContext:{}}; } };
const app=express();app.use(express.json());app.use((req,_res,next)=>{req.cookies={leaf_bridge:'old-cookie'};next()});
app.use(createLeafRouter({bridge,conversations:{},drafts:{},foundation:{},publicOrigin:'http://127.0.0.1',secureCookies:false,ready:Promise.resolve(),loginReady:Promise.resolve(),requireAuth:next,loginLimiter:next,checkBan:next,issueNativeSession:async(_req,res)=>res.json({success:true}),reportFailure:()=>{}}));
const server=app.listen(0,'127.0.0.1',async()=>{try{
 const url=`http://127.0.0.1:${server.address().port}/login`;
 async function send(data){return fetch(url,{method:'POST',headers:{'content-type':'application/json',origin:'http://127.0.0.1'},body:JSON.stringify(data)})}
 let r=await send({email:'a@example.com',password:'p'});assert.equal(r.status,200);assert.deepEqual(calls[0],['a@example.com','p','old-cookie',undefined]);
 const id='43892a3d-dd84-4d40-97f4-346f9e25a688';r=await send({email:'a@example.com',password:'p',requestId:id});assert.equal(r.status,200);assert.equal(calls[1][3],id);
 r=await send({email:'a@example.com',password:'p',requestId:'bad'});assert.equal(r.status,400);
 for(const [code,status] of [['DEVICE_LIMIT_REACHED',409],['AUTHORITY_UNAVAILABLE',503],['AUTHORITY_ROTATION_RECOVERY_REQUIRED',503],['AUTH_REAUTH_REQUIRED',401]]){failure=code;r=await send({email:'a@example.com',password:'p'});assert.equal(r.status,status);assert.equal((await r.json()).error_code,code)}
 console.log('PASS auth HTTP compatibility, cookie/requestId, 401/409/503 and shared FoundationError identity');
 }catch(e){console.error(e);process.exitCode=1}finally{server.close()}});
