// Subset of sql.js used by the desktop persistence layer.
declare module 'sql.js' {
  type Value = number | string | Uint8Array | null
  export class Database {
    constructor(data?: Uint8Array)
    run(sql:string, params?:Value[]):Database
    prepare(sql:string):{
      bind(params:Value[]):boolean
      step():boolean
      getAsObject():Record<string,Value>
      free():boolean
    }
    export():Uint8Array
    close():void
  }
  export default function initSqlJs(options:{locateFile:(file:string)=>string}):Promise<{Database:typeof Database}>
}
