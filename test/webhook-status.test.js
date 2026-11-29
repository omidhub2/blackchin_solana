import test from 'node:test';
import assert from 'node:assert/strict';
import { createDashboardService } from '../src/core/dashboard/dashboard.service.js';
test('webhook status follows the actual worker and exposes no configuration secrets',()=>{
 const ref={current:null};
 const service=createDashboardService({db:{query(){throw new Error('unexpected query');}},webhookWorkerRef:ref});
 assert.equal(service.webhookStatus().status,'disabled');
 ref.current={metrics:{delivered:3,retried:1,lastRunAt:'2026-11-29T00:00:00Z',secret:'never-return'},health(){return {state:'running'};}};
 assert.equal(service.webhookStatus().status,'running');
 assert.equal(service.webhookStatus().delivered,3);
 assert.ok(!JSON.stringify(service.webhookStatus()).includes('never-return'));
 ref.current.health=()=>({state:'stopped'});
 assert.equal(service.webhookStatus().status,'stopped');
});
