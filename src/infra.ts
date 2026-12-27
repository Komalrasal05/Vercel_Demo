import 'dotenv/config';
import pg from 'pg';
import {Redis} from 'ioredis';
import {Queue} from 'bullmq';
export const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,ssl:process.env.DATABASE_URL?.includes('localhost')?false:{rejectUnauthorized:false}});
export const redis=new Redis(process.env.REDIS_URL||'redis://localhost:6379',{maxRetriesPerRequest:null});
export const dispatchQueue=new Queue('dispatch',{connection:redis});
export const enqueue=async(id:string,delay=0)=>dispatchQueue.add('assign',{id},{jobId:`dispatch-${id}-${Date.now()}`,delay,attempts:4,backoff:{type:'exponential',delay:1000},removeOnComplete:true});
export async function event(orderId:string,kind:string,payload:unknown,client:pg.PoolClient){await client.query('INSERT INTO events(order_id,kind,payload) VALUES($1,$2,$3)',[orderId,kind,JSON.stringify(payload)]);}
export {km} from './geo.js';
