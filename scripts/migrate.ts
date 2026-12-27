import {readFileSync} from 'node:fs';import {pool,redis} from '../src/infra.js';
const sql=readFileSync('migrations/001_init.sql','utf8');await pool.query(sql);console.log('Migration applied');await pool.end();redis.disconnect();
