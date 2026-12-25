import {mkdir,readFile,writeFile,rename,unlink} from 'node:fs/promises';
import {dirname} from 'node:path';
import {emptyLibrary,validateLibrary} from '../public/modules/core.js';
export class FileStore {
 constructor(file){this.file=file;this.queue=Promise.resolve();}
 async load(){try{return validateLibrary(JSON.parse(await readFile(this.file,'utf8')));}catch(e){if(e.code==='ENOENT')return emptyLibrary();throw Error('無法讀取本機棋譜資料，請保留原檔並檢查：'+e.message);}}
 save(data){const task=this.queue.then(async()=>{validateLibrary(data);const previous=await this.load();if(previous.revision!==data.revision){const e=Error('資料版本衝突，請重新載入');e.status=409;throw e;}const next={...data,revision:data.revision+1};await mkdir(dirname(this.file),{recursive:true});const tmp=this.file+'.'+crypto.randomUUID()+'.tmp';try{await writeFile(tmp,JSON.stringify(next),{flag:'wx'});await rename(tmp,this.file);}catch(e){await unlink(tmp).catch(()=>{});throw e;}return next;});this.queue=task.catch(()=>{});return task;}
}
