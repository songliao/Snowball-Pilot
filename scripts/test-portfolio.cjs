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
    'export * from "./src/utils/contractCheck"',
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
  await api.openUserDatabase('verification')
  testVerification()
  api.closeDatabase()
  await api.openUserDatabase('verification')
  assert.equal(call('get-by-id',1,'snowball').termination_payoff,-20.5)
  assert.equal(api.ledger(call('get-by-id',1,'phoenix'))[0].payment,'2025-01-07')
  assert.equal(api.queryAll('SELECT * FROM events').length,4)
  console.log('Portfolio regression checks passed')
}
run().finally(()=>{api.closeDatabase();fs.rmSync(dir,{recursive:true,force:true})})

function testVerification() {
  const base = {
    contract_no: 'CHK', underlying_code: 'X', initial_price: 100, trade_start_date: '2025-01-02',
    knock_in_barrier: 0.8, knock_out_dates: '["2025-03-03"]', knock_out_barriers: '[105]', notes: '原备注'
  }
  const snow = call('create', { ...base, structure_type: 'snowball' })
  const phoenix = call('create', { ...base, structure_type: 'phoenix', coupon_barrier: 0.9,
    coupon_dates: '["2025-01-06","2025-02-03","2025-03-03"]', coupon_received: '["","125",""]' })
  assert.equal(snow, phoenix)
  const get = type => call('get-by-id', snow, type)
  const setPrice = (date, price) => api.execute(
    "INSERT OR REPLACE INTO price_history (underlying_code, date, price) VALUES ('X', ?, ?)", [date, price])
  const scan = type => api.findOmissions(call('get-all').find(p => p.structure_type === type),
    api.queryAll('SELECT date, price FROM price_history ORDER BY date'), '2025-03-04')
  const verify = (issue, amount = null, payment) => call('verify-omission', { issue, amount, payment })
  const events = () => api.queryAll('SELECT structure_type, event_type, event_date FROM events ORDER BY id')
  setPrice('2025-01-03', 80)
  setPrice('2025-01-06', 90)
  setPrice('2025-03-03', 105)
  const ki = scan('snowball').find(r => r.type === 'ki')
  setPrice('2025-01-02', 78)
  assert.match(verify(ki), /重新检查/)
  setPrice('2025-01-02', 82)
  assert.equal(verify(ki), null)
  assert.match(verify(ki), /重新检查/)
  assert.equal(get('snowball').knock_in_date, '2025-01-03')
  assert.equal(get('snowball').is_ki, 1)
  assert.equal(get('phoenix').status, 'active')
  const [ko] = scan('snowball')
  assert.equal(ko.type, 'ko')
  setPrice('2025-03-03', 106)
  assert.match(verify(ko), /重新检查/)
  setPrice('2025-03-03', 105)
  assert.equal(verify(ko, -20.5), null)
  assert.equal(get('snowball').knock_in_date, ki.date)
  assert.equal(get('snowball').termination_date, ko.date)
  assert.equal(get('snowball').termination_payoff, -20.5)
  assert.deepEqual(scan('snowball'), [])

  const cp = scan('phoenix').find(r => r.type === 'coupon')
  for (const [amount, day] of [[null, cp.date], [-1, cp.date], [50, '2025-01-03'], [50, '2099-01-01']]) {
    assert.match(verify(cp, amount, day), /到账/)
  }
  api.execute("CREATE TRIGGER reject_event BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'test'); END")
  assert.throws(() => verify(cp, 120, '2025-01-07'), /test/)
  assert.equal(api.ledger(get('phoenix')).length, 1)
  api.execute('DROP TRIGGER reject_event')
  assert.equal(verify(cp, 120, '2025-01-07'), null)
  assert.match(verify(cp, 120, '2025-01-07'), /重新检查/)
  assert.deepEqual(api.ledger(get('phoenix')), [
    { observation: cp.date, payment: '2025-01-07', amount: '120.00' },
    { observation: '2025-02-03', payment: '', amount: '125' }
  ])
  assert.deepEqual(scan('phoenix').filter(r => r.type === 'coupon').map(r => r.date), ['2025-03-03'])
  assert.equal(verify(scan('phoenix').find(r => r.type === 'ko')), null)
  assert.equal(get('phoenix').termination_payoff, null)
  assert.equal(get('phoenix').notes, '原备注')
  assert.equal(get('snowball').notes, '原备注')
  assert.deepEqual(events().map(Object.values), [
    ['snowball', 'knock_in', ki.date], ['snowball', 'knock_out', ko.date],
    ['phoenix', 'dividend', '2025-01-07'], ['phoenix', 'knock_out', ko.date]
  ])
}
