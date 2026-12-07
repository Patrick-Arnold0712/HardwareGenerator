'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {spawnSync}=require('node:child_process');
const path=require('node:path');
const test=require('node:test');
const generated=path.join(__dirname,'..','src','generate.js');
const dir=process.env.HG_LITERAL_CASE_ROOT || require('node:os').tmpdir();
test('C01 CLI auto, forced LED, forced RC input-file: all reject before writing output',()=>{
  const text='用 ＢＭＥ２８０ 测温，达到 40℃ 才亮 LED，USB 5V 供电';
  const scratch=fs.mkdtempSync(path.join(dir,'cli-'));
  const input=path.join(scratch,'request.txt');fs.writeFileSync(input,text);
  const cases=[['auto',['--input',text]],['forced',['--template','5v-led-indicator','--input',text]],['file',['--template','rc-low-pass-filter','--input-file',input]]];
  const ledger=[];
  for(const [label,args] of cases){
    const output=path.join(scratch,label);
    const cmd=[generated,...args,'--out',output];
    const result=spawnSync(process.execPath,cmd,{encoding:'utf8',timeout:10000});
    ledger.push({cmd,exit:result.status,stderr:result.stderr,stdout:result.stdout,outputExists:fs.existsSync(output)});
    assert.equal(result.status,2);
    assert.match(result.stderr,/不支持测温/);
    assert.equal(fs.existsSync(output),false);
  }
  fs.writeFileSync(path.join(scratch,'ledger.json'),JSON.stringify(ledger,null,2));
});
