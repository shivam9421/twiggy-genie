require('dotenv').config();
const http = require('http');
const fs = require('node:fs');
const path = require('node:path');
const { createUser, createAccount, login, updateProfile, getBearerToken, getUser } = require('./auth/auth');
const { createCommerce } = require('./commerce/commerce');
const { handleMcp } = require('./mcp/server');
const { createGenie } = require('./agent/genie');
const commerce = createCommerce();
const genie = createGenie(commerce);
const j=(x)=>JSON.stringify(x); const now=()=>Date.now();
function send(res,status,obj){res.writeHead(status,{'content-type':'application/json','access-control-allow-origin':'*'});res.end(j(obj))}
async function body(req){let s='';for await(const c of req)s+=c;try{const parsed=JSON.parse(s||'{}');return parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed:{}}catch{return {}}}
const server=http.createServer(async(req,res)=>{if(req.method==='OPTIONS'){res.writeHead(204,{'access-control-allow-origin':'*','access-control-allow-headers':'authorization,content-type'});return res.end()}const p=new URL(req.url,'http://x').pathname,b=await body(req);
if(p==='/'&&req.method==='GET'){res.writeHead(200,{'content-type':'text/html; charset=utf-8'});return res.end(fs.readFileSync(path.join(__dirname,'../public/index.html')))}
if(p==='/api/eval/token'&&req.method==='POST'){try{const {token}=createUser(b);return send(res,200,{token})}catch(e){return send(res,400,{error:e.message})}}
if(p==='/api/auth/signup'&&req.method==='POST'){try{return send(res,201,createAccount(b))}catch(e){return send(res,400,{error:e.message})}}
if(p==='/api/auth/login'&&req.method==='POST'){try{return send(res,200,login(b))}catch(e){return send(res,401,{error:e.message})}}
const token=getBearerToken(req),u=getUser(token);if(!u)return send(res,401,{error:'Bearer token required'});
if(p==='/api/profile'&&req.method==='GET')return send(res,200,u);
if(p==='/api/profile'&&req.method==='PUT'){try{return send(res,200,updateProfile(token,b))}catch(e){return send(res,400,{error:e.message})}}
if(p.startsWith('/api/eval/orders/')&&p.endsWith('/advance')&&req.method==='POST'){try{return send(res,200,commerce.advanceOrder(p.split('/')[4],token))}catch(e){return send(res,400,{error:e.message})}}
if(p==='/api/search')return send(res,200,commerce.run('search_restaurants',Object.fromEntries(new URL(req.url,'http://x').searchParams),u,token));
if(p==='/mcp'){const response=handleMcp(b,commerce,u,token);if(response.body===null){res.writeHead(response.status);return res.end()}return send(res,response.status,response.body)}
if(p==='/api/genie'&&req.method==='POST'){try{if(typeof b.message!=='string')return send(res,400,{error:'message must be a string'});return send(res,200,await genie.reply(b.message,u,token))}catch(error){return send(res,500,{error:'Genie request failed'})}}
send(res,404,{error:'Not found'})});
if (require.main === module) server.listen(process.env.PORT || 3000, () => console.log('Twiggy API listening on ' + (process.env.PORT || 3000)));
module.exports = { server };
