import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHomeControlServer } from '../server.js';
import { HardwareRegistryStore } from '../src/hardware-registry.js';
import { DeviceRoleStore } from '../src/device-roles.js';
import { PondHeatingStore } from '../src/pond-heating-store.js';

const fakePlug = (id, ip) => ({ id, alias:id, model:'P105', protocol:'tpap', connectionType:'lan', connection:{ip}, metadata:{adapter:'tapo-p105'}, verificationStatus:'verified' });
const delay = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

async function setup(t, { devices = [], roles = {} } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'pond-config-'));
  const hardware = new HardwareRegistryStore({filePath:path.join(dir,'hardware.json')});
  await hardware.write({devices, inventory:[]});
  const roleStore = new DeviceRoleStore({filePath:path.join(dir,'roles.json')});
  await roleStore.write(roles, devices.map(d=>d.id));
  const heatingStore = new PondHeatingStore({filePath:path.join(dir,'heating.json')});
  const ready = delay();
  const values = new Map(devices.map(d=>[d.id,d.id === 'p']));
  const runtime = {
    deviceList:devices.map(d=>({id:d.id})), writes:[],
    reconcileDevices(list) { this.deviceList = list; }, stop() {},
    startPolling(callback) { return Promise.resolve().then(callback).finally(() => ready.resolve()); },
    hasDevice(id) { return this.deviceList.some(d=>d.id===id); },
    isFreshAndReliable() { return true; },
    snapshot(id) { return {id,state:values.get(id)?'ON':'OFF',online:true,communicationDegraded:false,consecutiveFailures:0,lastReadAt:new Date().toISOString()}; },
    async read(id) { return this.snapshot(id); },
    async setDeviceOn(id,on) { this.writes.push([id,on]); values.set(id,on); return this.snapshot(id); },
    async withDevices(_ids,fn) { return fn({read:id=>this.read(id),setDeviceOn:(id,on)=>this.setDeviceOn(id,on)}); },
  };
  let sensor = {temperature:20,updatedAt:new Date().toISOString(),available:true,online:true,confirmed:true}; let notify;
  const zigbee = {subscribeState(fn){notify=fn; return ()=>{};}, readSnapshot(){return {S5:sensor};}, readDoorContactSnapshot(){return {};},readMotionSensorSnapshot(){return null;},readSirenSnapshot(){return null;},close(){}};
  const server = createHomeControlServer({hardwareStore:hardware,roleStore,plugRuntime:runtime,pondOwner:()=> 'home',zigbeeRuntime:zigbee,
    pondHeatingStore:heatingStore,
    sensorThresholdStore:{async read(){return {};}},temperatureVoiceAutomation:{observe:async()=>{}},
    alarmStore:{subscribe(){return ()=>{};},read:async()=>({}),syncSensors:async()=>{}},
    cameraRuntime:{snapshot:async()=>({}),close:async()=>{}},cameraWakeScheduler:{start(){},stop(){}},
    cameraAlarmAutomation:{subscribe(){return ()=>{};},start:async()=>{},close(){}} });
  t.after(async()=>{server.closeAllConnections?.(); await new Promise(resolve=>server.close(resolve)); await rm(dir,{recursive:true,force:true});});
  server.listen(0,'127.0.0.1'); await once(server,'listening'); await ready.promise;
  const base = `http://127.0.0.1:${server.address().port}`;
  const req = async (url,method='GET',body) => {const response=await fetch(base+url,{method,headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})}); return {status:response.status,body:response.status===204?null:await response.json()};};
  return {dir,hardware,roleStore,heatingStore,runtime,values,req, sensor(value){sensor={...sensor,temperature:value,updatedAt:new Date().toISOString()}; notify('sensors');}};
}

test('API creates multiple independent plugs, rejects duplicate identities and role conflicts, edits and removes selectively', async t=>{
  const f=await setup(t); const input=(alias,ip,role='none')=>({alias,ip,model:'P105',role});
  const results=await Promise.all([f.req('/api/hardware/pond-plugs','POST',input('one','192.0.2.1','pump')),f.req('/api/hardware/pond-plugs','POST',input('two','192.0.2.2','heater')),f.req('/api/hardware/pond-plugs','POST',input('three','192.0.2.3'))]);
  assert.deepEqual(results.map(r=>r.status),[201,201,201],JSON.stringify(results)); const [a,b,c]=results.map(r=>r.body.device); assert.equal(new Set([a.id,b.id,c.id]).size,3);
  assert.equal((await f.req('/api/hardware/pond-plugs','POST',input('duplicate','192.0.2.1'))).status,400);
  assert.equal((await f.req('/api/hardware/pond-plugs','POST',input('conflict','192.0.2.4','pump'))).status,409);
  const edit=await f.req(`/api/hardware/pond-plugs/${c.id}`,'PUT',input('renamed','192.0.2.3')); assert.equal(edit.body.device.id,c.id); assert.equal(edit.body.device.alias,'renamed');
  const removed = await f.req(`/api/hardware/pond-plugs/${c.id}`,'DELETE'); assert.equal(removed.status,204,JSON.stringify(removed));
  const list=await f.req('/api/hardware/pond-plugs'); assert.deepEqual(list.body.plugs.map(p=>p.id),[a.id,b.id]); assert.deepEqual(list.body.plugs.map(p=>p.role),['pump','heater']);
});

test('API prevents removing the pump when heater OFF cannot be confirmed',async t=>{
  const f=await setup(t,{devices:[fakePlug('p','192.0.2.1'),fakePlug('h','192.0.2.2')],roles:{p:'pump',h:'heater'}}); f.values.set('h',true);
  f.runtime.setDeviceOn=async()=>({state:'ON'});
  const response=await f.req('/api/hardware/pond-plugs/p','DELETE'); assert.equal(response.status,409); assert.equal((await f.hardware.read()).devices.length,2);
});

test('API persistence failure leaves heater ON blocked',async t=>{
  const f=await setup(t,{devices:[fakePlug('p','192.0.2.1'),fakePlug('h','192.0.2.2')],roles:{p:'pump',h:'heater'}});
  const write=f.roleStore.write.bind(f.roleStore); let fail=true; f.roleStore.write=async(...args)=>{if(fail){fail=false;throw new Error('injected failure');}return write(...args);};
  assert.equal((await f.req('/api/hardware/pond-plugs/p','PUT',{alias:'pump',ip:'192.0.2.1',model:'P105',role:'pump'})).status,400);
  assert.equal((await f.req('/api/pond/heater/power','PUT',{on:true})).status,409); assert.equal(f.values.get('h'),false);
});

test('alias keeps verification; replacement clears it, removes stale runtime and persists',async t=>{
  const f=await setup(t,{devices:[fakePlug('p','192.0.2.1'),fakePlug('h','192.0.2.2')],roles:{p:'pump',h:'heater'}});
  let result=await f.req('/api/hardware/pond-plugs/p','PUT',{alias:'renamed',ip:'192.0.2.1',model:'P105',role:'pump'});
  assert.equal(result.status,200); assert.equal(result.body.device.verificationStatus,'verified'); assert.equal(f.runtime.hasDevice('p'),true);
  result=await f.req('/api/hardware/pond-plugs/p','PUT',{alias:'renamed',ip:'192.0.2.5',model:'P105',role:'pump'});
  assert.equal(result.status,200); assert.equal(result.body.device.verificationStatus,'pending'); assert.equal(f.runtime.hasDevice('p'),false);
  const reloaded=new HardwareRegistryStore({filePath:path.join(f.dir,'hardware.json')}); assert.equal((await reloaded.read()).devices.find(d=>d.id==='p').connection.ip,'192.0.2.5');
  const roles=new DeviceRoleStore({filePath:path.join(f.dir,'roles.json')}); assert.equal((await roles.read(['p','h'])).p,'pump');
  assert.equal((await f.req('/api/pond/heater/power','PUT',{on:true})).status,409);
});

test('unverified heater blocks loss of the pump role',async t=>{
  const heater={...fakePlug('h','192.0.2.2'),verificationStatus:'pending'};
  const f=await setup(t,{devices:[fakePlug('p','192.0.2.1'),heater],roles:{p:'pump',h:'heater'}});
  f.runtime.reconcileDevices([{id:'p'}]);
  assert.equal((await f.req('/api/pond/roles','PUT',{deviceId:'p',role:'none'})).status,409);
  assert.equal((await f.roleStore.read(['p','h'])).p,'pump');
});

test('automatic heater start cannot overtake API pump role removal',async t=>{
  const f=await setup(t,{devices:[fakePlug('p','192.0.2.1'),fakePlug('h','192.0.2.2')],roles:{p:'pump',h:'heater'}});
  const configured = await f.req('/api/pond/heating/config','PUT',{mode:'thermostat',threshold:11,repetitions:2,onMinutes:30,offMinutes:15}); assert.equal(configured.status,200,JSON.stringify(configured));
  const reached=delay(), release=delay(); const assign=f.roleStore.assignPondPlug.bind(f.roleStore);
  t.after(() => release.resolve());
  f.roleStore.assignPondPlug=async(...args)=>{reached.resolve();await release.promise;return assign(...args);};
  const remove=f.req('/api/pond/roles','PUT',{deviceId:'p',role:'none'}); await reached.promise; f.sensor(9.9);
  const deadline=Date.now()+2000; while ((await f.heatingStore.read()).activeCycle?.phase !== 'starting' && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal((await f.heatingStore.read()).activeCycle?.phase,'starting');
  assert.equal(f.values.get('h'),false); release.resolve(); assert.equal((await remove).status,200);
  await new Promise(resolve=>setTimeout(resolve,60)); assert.equal(f.values.get('h'),false); assert.equal(f.runtime.writes.some(([id,on])=>id==='h'&&on),false);
});
