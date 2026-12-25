import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {Engine} from '../src/engine.js';
const expected={main:'1a8e05a4ea3fca20dab79410cbb566c760767fcdd2fa0b701cfe259a84cc8b04',human:'637746e44f0efe00ad1245a50aa9bbf0716efe364c43965ead97bd6835d84ab5'};
const engine=new Engine(),status=engine.status();let ok=true;
for(const [k,v] of Object.entries(status.files)){console.log(k,v.exists?'FOUND':'MISSING',v.path);if(!v.exists){ok=false;continue;}if(expected[k]){const h=createHash('sha256');for await(const c of createReadStream(v.path))h.update(c);const actual=h.digest('hex');console.log(' SHA-256',actual,actual===expected[k]?'MATCH':'DIFFERENT (custom model or corrupted download)');if(actual!==expected[k])ok=false;}}
console.log('檔案驗證'+(ok?'完成；仍須執行真實引擎測試':'未全部通過；請檢查檔案或自訂設定'));process.exitCode=ok?0:1;
