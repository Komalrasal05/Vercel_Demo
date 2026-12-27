import 'dotenv/config';
const base=process.env.API_BASE_URL||'http://localhost:3000';const token=process.env.EVAL_TOKEN;
if(!token)throw Error('Set EVAL_TOKEN');
const riders=Array.from({length:100},(_,i)=>({id:`sim-rider-${i+1}`,lat:18.5+(i%10)*.005,lng:73.8+Math.floor(i/10)*.005,capacity:3}));
async function post(path:string,body:unknown,headers:Record<string,string>={}){const r=await fetch(base+path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});if(!r.ok)throw Error(`${path}: ${r.status} ${await r.text()}`);return r.json();}
console.log(await post('/api/eval/actors',{riders},{'x-eval-token':token}));
let created=0;for(let i=0;i<200;i++){await post('/api/orders',{customerId:`sim-customer-${i}`,lat:18.5+(i%10)*.005,lng:73.8+Math.floor(i%100/10)*.005},{'idempotency-key':`sim-order-${i}`});created++;}console.log({created,riders:riders.length,note:'Orders enqueued; verify offers and acceptance separately.'});
