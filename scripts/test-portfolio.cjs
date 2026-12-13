// Standalone regression tests. Electron dialogs and storage are isolated in a temporary directory.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const {buildSync} = require('esbuild')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pilot-tests-'))
const file = path.join(dir, 'positions.csv')
const handlers = new Map()
let response = 0
const electron = {
  app: {getPath:()=>dir, getAppPath:()=>process.cwd()},
  ipcMain: {handle:(name,handler)=>handlers.set(name,handler)},
  dialog: {
    showOpenDialog:async()=>({filePaths:[file]}),
    showSaveDialog:async()=>({filePath:file}),
    showMessageBox:async()=>({response})
  }
}
const {outputFiles} = buildSync({
  stdin:{contents:[
    'export * from "./electron/database/index"',
    'export * from "./electron/database/positions"',
    'export * from "./src/utils/portfolio"',
    'export * from "./src/utils/alerts"'
  ].join('\n'),resolveDir:process.cwd()},
  write:false,platform:'node',bundle:true,external:['electron','sql.js']
})
let api
new Function('require','module',outputFiles[0].text)(name=>name==='electron'?electron:require(name),{set exports(v){api=v}})
const call = (name,...args)=>handlers.get('positions:'+name)(null,...args)
async function run() {
  api.registerPositionHandlers()
  await api.openUserDatabase('first')
  const base = {contract_no:'A',underlying_code:'X',initial_price:100,knock_in_barrier:0.8,status:'active'}
  const snow = {...base,structure_type:'snowball'}
  const phoenix = {...base,structure_type:'phoenix',coupon_dates:'["2026-01-05","2026-02-05","2026-03-05"]',
    coupon_received:'["","1200",""]', coupon_payment_dates:'["2026-02-05"]'}
  assert.equal(call('create',snow),call('create',phoenix))
  const all = call('get-all')
  assert.equal(new Set(all.map(api.positionKey)).size,2)
  const alerts=api.computeAlerts(all,{X:81},{knockInNearPct:10,knockOutLeadDays:5,couponNearPct:5,knockOutNearPct:5})
  assert.equal(new Set(alerts.map(api.alertKey)).size,2)
  assert.equal(api.distance(6000,6180),'还需上涨 3.00%')
  assert.equal(api.distance(6000,5400,true),'安全垫 10.00%')
  assert.equal(api.distance(6000,6000),'恰在障碍线')
  assert.equal(api.ledger({...phoenix,coupon_payment_dates:'["2026-02-07"]'}),null)
  const old = api.ledger(phoenix)
  assert.equal(old[0].amount,'1200')
  const encoded = api.encodeLedger([...old,{observation:'2026-03-05',payment:'2026-03-08',amount:'900'}])
  call('update',1,{structure_type:'phoenix',...encoded})
  call('update-status',1,'matured','phoenix',undefined,undefined,'2026-03-20',-200)
  call('update',1,{structure_type:'phoenix',status:undefined,notes:'test'})
  assert.equal(call('get-by-id',1,'phoenix').status,'matured')
  assert.equal(call('get-by-id',1,'snowball').status,'active')
  await call('export-csv')
  await api.openUserDatabase('second')
  assert.equal((await call('import-csv')).canceled,true)
  assert.equal(call('get-all').length,0)
  response=1
  assert.equal((await call('import-csv')).imported,2)
  await call('import-csv')
  assert.equal(call('get-all').length,2)
  const loaded=call('get-by-id',1,'phoenix')
  assert.equal(loaded.termination_payoff,-200)
  assert.equal(call('get-by-id',1,'snowball').termination_payoff,null)
  assert.equal(api.ledger(loaded)[1].payment,'2026-03-08')
  api.getDatabase().run('ALTER TABLE phoenix_positions DROP COLUMN coupon_observations')
  await api.openUserDatabase('second')
  assert.equal(call('get-by-id',1,'phoenix').coupon_observations,'[]')
  assert.equal(call('get-by-id',1,'phoenix').coupon_received,encoded.coupon_received)
  console.log('Portfolio regression checks passed')
}
run().finally(()=>{api.closeDatabase();fs.rmSync(dir,{recursive:true,force:true})})
