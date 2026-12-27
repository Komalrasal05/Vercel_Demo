import express,{type Request,type Response,type NextFunction} from 'express';
import cors from 'cors';
import {randomUUID,timingSafeEqual,createHmac} from 'node:crypto';
import {pool,redis,enqueue,event} from './infra.js';
import {km} from './geo.js';
const app=express();app.use(cors());app.use(express.json({limit:'1mb',verify:(req,_res,buf)=>{(req as Request & {rawBody?:Buffer}).rawBody=Buffer.from(buf);}}));
const route=(fn:(req:Request,res:Response)=>Promise<unknown>)=>(req:Request,res:Response,next:NextFunction)=>{Promise.resolve(fn(req,res)).catch(next);};
const bad=(res:Response,msg:string,code=400)=>res.status(code).json({error:msg});
const validPos=(a:unknown,b:unknown)=>typeof a==='number'&&typeof b==='number'&&Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a)<=90&&Math.abs(b)<=180;
app.get('/healthz',(_req,res)=>res.json({status:'ok'}));
app.get('/readyz',route(async(_req,res)=>{await pool.query('SELECT 1');await redis.ping();res.json({status:'ready'});}));
app.post('/api/eval/actors',route(async(req,res)=>{if(!process.env.EVAL_TOKEN||req.get('x-eval-token')!==process.env.EVAL_TOKEN)return void bad(res,'unauthorized',401);const riders=req.body.riders;if(!Array.isArray(riders)||riders.length>1000)return void bad(res,'riders array required');for(const r of riders){if(typeof r.id!=='string'||!validPos(r.lat,r.lng)||!Number.isInteger(r.capacity??1)||(r.capacity??1)<1)return void bad(res,'invalid rider');}const c=await pool.connect();try{await c.query('BEGIN');for(const r of riders)await c.query('INSERT INTO riders(id,lat,lng,capacity,active) VALUES($1,$2,$3,$4,$5) ON CONFLICT(id) DO UPDATE SET lat=$2,lng=$3,capacity=$4,active=$5,updated_at=now()',[r.id,r.lat,r.lng,r.capacity??1,r.active??true]);await c.query('COMMIT');res.json({upserted:riders.length});}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}));
app.post('/api/orders',route(async(req,res)=>{const {customerId,lat,lng}=req.body;if(typeof customerId!=='string'||!validPos(lat,lng))return void bad(res,'customerId, lat and lng required');const key=req.get('idempotency-key')||req.body.idempotencyKey||null;if(key!==null&&typeof key!=='string')return void bad(res,'invalid idempotency key');const id=randomUUID();const r=await pool.query('INSERT INTO orders(id,customer_id,lat,lng,idempotency_key) VALUES($1,$2,$3,$4,$5) ON CONFLICT(idempotency_key) DO NOTHING RETURNING *',[id,customerId,lat,lng,key]);const order=r.rows[0]||(await pool.query('SELECT * FROM orders WHERE idempotency_key=$1',[key])).rows[0];if(r.rows.length){await pool.query('INSERT INTO events(order_id,kind,payload) VALUES($1,$2,$3)',[id,'CREATED',JSON.stringify({status:'CREATED'})]);await enqueue(id);}res.status(r.rows.length?201:200).json(order);}));
app.get('/api/orders/:id',route(async(req,res)=>{const r=await pool.query('SELECT * FROM orders WHERE id=$1',[req.params.id]);if(!r.rows[0])return void bad(res,'not found',404);res.json(r.rows[0]);}));
app.post('/api/orders/:id/status',route(async(req,res)=>{const status=req.body.status;const allowed:Record<string,string[]>={CREATED:['CANCELLED'],OFFERED:['CANCELLED'],ASSIGNED:['PICKED_UP','CANCELLED'],PICKED_UP:['DELIVERED']};const c=await pool.connect();try{await c.query('BEGIN');const r=await c.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE',[req.params.id]);if(!r.rows[0]){await c.query('ROLLBACK');return void bad(res,'not found',404);}const old=r.rows[0].status;if(status===old){await c.query('COMMIT');return void res.json(r.rows[0]);}if(!allowed[old]?.includes(status)){await c.query('ROLLBACK');return void bad(res,'invalid status transition',409);}const updated=await c.query('UPDATE orders SET status=$2,updated_at=now() WHERE id=$1 RETURNING *',[req.params.id,status]);await event(req.params.id,'STATUS_CHANGED',{status},c);await c.query('COMMIT');res.json(updated.rows[0]);}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}));
app.post('/api/riders/:id/location',route(async(req,res)=>{const {lat,lng}=req.body;if(!validPos(lat,lng))return void bad(res,'invalid coordinates');const r=await pool.query('UPDATE riders SET lat=$2,lng=$3,updated_at=now() WHERE id=$1 RETURNING *',[req.params.id,lat,lng]);if(!r.rows[0])return void bad(res,'rider not found',404);const orders=await pool.query("SELECT id,lat,lng FROM orders WHERE rider_id=$1 AND status IN ('ASSIGNED','PICKED_UP')",[req.params.id]);for(const o of orders.rows){const eta=Math.max(1,Math.ceil(km(lat,lng,o.lat,o.lng)/0.4));await pool.query('UPDATE orders SET eta_minutes=$2 WHERE id=$1',[o.id,eta]);await pool.query('INSERT INTO events(order_id,kind,payload) VALUES($1,$2,$3)',[o.id,'LOCATION',JSON.stringify({riderId:req.params.id,lat,lng,etaMinutes:eta})]);}res.json(r.rows[0]);}));
app.get('/api/riders/:id/offers',route(async(req,res)=>{const r=await pool.query("SELECT * FROM offers WHERE rider_id=$1 AND status='PENDING' AND expires_at>now() ORDER BY created_at DESC",[req.params.id]);res.json({offers:r.rows});}));
app.post('/api/riders/:id/offers/:offerId/accept',route(async(req,res)=>{const c=await pool.connect();try{await c.query('BEGIN');const offer=await c.query('SELECT order_id FROM offers WHERE id=$1 AND rider_id=$2',[req.params.offerId,req.params.id]);if(!offer.rows[0]){await c.query('ROLLBACK');return void bad(res,'offer not found',404);}const orderId=offer.rows[0].order_id;const order=await c.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE',[orderId]);const o=offer.rows[0];const current=await c.query('SELECT * FROM offers WHERE id=$1 FOR UPDATE',[req.params.offerId]);if(current.rows[0]?.status==='ACCEPTED'&&order.rows[0].rider_id===req.params.id){await c.query('COMMIT');return void res.json({orderId,riderId:req.params.id,status:'ASSIGNED'});}if(current.rows[0]?.status!=='PENDING'||new Date(current.rows[0].expires_at).getTime()<=Date.now()||order.rows[0].status!=='OFFERED'){await c.query('ROLLBACK');return void bad(res,'offer expired or unavailable',409);}const rider=await c.query('SELECT * FROM riders WHERE id=$1 FOR UPDATE',[req.params.id]);const count=await c.query("SELECT count(*)::int AS n FROM orders WHERE rider_id=$1 AND status IN ('ASSIGNED','PICKED_UP')",[req.params.id]);if(!rider.rows[0]?.active||count.rows[0].n>=rider.rows[0].capacity){await c.query('ROLLBACK');return void bad(res,'rider at capacity',409);}await c.query("UPDATE offers SET status='ACCEPTED' WHERE id=$1",[req.params.offerId]);await c.query("UPDATE offers SET status='EXPIRED' WHERE order_id=$1 AND id<>$2 AND status='PENDING'",[orderId,req.params.offerId]);await c.query("UPDATE orders SET rider_id=$2,status='ASSIGNED',updated_at=now() WHERE id=$1",[orderId,req.params.id]);await event(orderId,'ASSIGNED',{riderId:req.params.id},c);await c.query('COMMIT');res.json({orderId,riderId:req.params.id,status:'ASSIGNED'});}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}));
app.get('/api/orders/:id/track',route(async(req,res)=>{const exists=await pool.query('SELECT 1 FROM orders WHERE id=$1',[req.params.id]);if(!exists.rowCount)return void bad(res,'not found',404);res.setHeader('Content-Type','text/event-stream');res.setHeader('Cache-Control','no-cache, no-transform');res.setHeader('Connection','keep-alive');res.flushHeaders();res.write('retry: 2000\n\n');let last=Number(req.get('last-event-id')||req.query.since||0);if(!Number.isSafeInteger(last)||last<0)last=0;let busy=false;const poll=async()=>{if(busy||res.writableEnded)return;busy=true;try{const events=await pool.query('SELECT seq,kind,payload FROM events WHERE order_id=$1 AND seq>$2 ORDER BY seq LIMIT 100',[req.params.id,last]);for(const e of events.rows){res.write(`id: ${e.seq}\nevent: ${e.kind}\ndata: ${JSON.stringify(e.payload)}\n\n`);last=Number(e.seq);}res.write(': heartbeat\n\n');}catch{res.end();}finally{busy=false;}};await poll();const timer=setInterval(()=>void poll(),2000);const cutoff=setTimeout(()=>res.end(),55000);res.on('close',()=>{clearInterval(timer);clearTimeout(cutoff);});}));
app.post('/api/payments/webhook',route(async(req,res)=>{const secret=process.env.PAYMENT_WEBHOOK_SECRET;if(!secret)return void bad(res,'webhook not configured',503);const sig=req.get('x-payment-signature')||'';const expected=createHmac('sha256',secret).update((req as Request & {rawBody?:Buffer}).rawBody||Buffer.alloc(0)).digest('hex');if(sig.length!==expected.length||!timingSafeEqual(Buffer.from(sig),Buffer.from(expected)))return void bad(res,'invalid signature',401);const {eventId,orderId,status}=req.body;if(typeof eventId!=='string'||typeof orderId!=='string'||!['PAID','FAILED','REFUNDED'].includes(status))return void bad(res,'invalid payload');const c=await pool.connect();try{await c.query('BEGIN');const r=await c.query('INSERT INTO payment_events(event_id,order_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING event_id',[eventId,orderId]);if(r.rowCount){await c.query('UPDATE orders SET payment_status=$2 WHERE id=$1',[orderId,status]);await event(orderId,'PAYMENT',{status},c);}await c.query('COMMIT');res.json({received:true,duplicate:!r.rowCount});}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}));
app.post('/api/support/ask',route(async(req,res)=>{const id=req.body.orderId;const question=req.body.question;if(typeof id!=='string'||typeof question!=='string')return void bad(res,'orderId and question required');const r=await pool.query('SELECT id,status,payment_status,eta_minutes,rider_id FROM orders WHERE id=$1',[id]);if(!r.rows[0])return void bad(res,'order not found',404);const o=r.rows[0];res.json({answer:`Order ${o.id} is ${o.status}. Payment: ${o.payment_status}. ${o.eta_minutes===null?'ETA not available.':`Estimated arrival: ${o.eta_minutes} minutes.`}`,source:{orderId:o.id,status:o.status,paymentStatus:o.payment_status,etaMinutes:o.eta_minutes,riderId:o.rider_id}});}));
const docRoutes = [
  { method: 'get', path: '/healthz', summary: 'Health check' },
  { method: 'get', path: '/readyz', summary: 'Readiness check' },
  { method: 'post', path: '/api/orders', summary: 'Create an order' },
  { method: 'get', path: '/api/orders/{id}', summary: 'Get an order' },
  { method: 'post', path: '/api/orders/{id}/status', summary: 'Update order status' },
  { method: 'get', path: '/api/orders/{id}/track', summary: 'Stream order tracking events' },
  { method: 'post', path: '/api/riders/{id}/location', summary: 'Update rider location' },
  { method: 'get', path: '/api/riders/{id}/offers', summary: 'Get rider offers' },
  { method: 'post', path: '/api/riders/{id}/offers/{offerId}/accept', summary: 'Accept an offer' },
  { method: 'post', path: '/api/eval/actors', summary: 'Evaluation actors' },
  { method: 'post', path: '/api/payments/webhook', summary: 'Payment webhook' },
  { method: 'post', path: '/api/support/ask', summary: 'Ask order support' }
] as const;

const docPaths: Record<string, Record<string, unknown>> = {};
for (const entry of docRoutes) {
  const parameters = entry.path.split('/')
    .filter(part => part.startsWith('{') && part.endsWith('}'))
    .map(part => ({
      name: part.slice(1, -1),
      in: 'path',
      required: true,
      schema: { type: 'string' }
    }));
  (docPaths[entry.path] ??= {})[entry.method] = {
    summary: entry.summary,
    ...(parameters.length ? { parameters } : {}),
    responses: { '200': { description: 'Successful response' } }
  };
}

const spec = {
  openapi: '3.0.3',
  info: {
    title: 'Tomato Live API',
    version: '1.0.0',
    description: 'Route overview. Request and response schemas are not included.'
  },
  paths: docPaths
};

app.get('/openapi.json', (_req, res) => res.json(spec));

app.get('/docs', (_req, res) => {
  const rows = docRoutes.map(entry =>
    '<tr><td>' + entry.method.toUpperCase() + '</td><td><code>' +
    entry.path + '</code></td><td>' + entry.summary + '</td></tr>'
  ).join('');

  res.type('html').send(
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>Tomato Live API</title><style>' +
    'body{font-family:system-ui,sans-serif;margin:2rem auto;padding:0 1rem;max-width:960px}' +
    'table{border-collapse:collapse;width:100%}td,th{padding:.65rem;text-align:left;border-bottom:1px solid #ddd}' +
    'code{overflow-wrap:anywhere} .scroll{overflow-x:auto}' +
    '</style></head><body><h1>Tomato Live API</h1>' +
    '<p>Available routes. <a href="/openapi.json">OpenAPI JSON</a></p>' +
    '<div class="scroll"><table><thead><tr><th>Method</th><th>Path</th><th>Description</th></tr></thead><tbody>' +
    rows + '</tbody></table></div></body></html>'
  );
});
app.use((err:Error,_req:Request,res:Response,_next:NextFunction)=>{console.error(err);if(err.message.includes('invalid input syntax for type uuid'))return void bad(res,'invalid id',400);res.status(500).json({error:'internal error'});});
export default app;
