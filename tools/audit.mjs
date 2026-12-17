// 本地只读。仅打印数字和固定分类，不导出路径、会话标识、工具参数或模型文本。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'

const root=path.join(os.homedir(),'.dsh','sessions')
const since=Date.now()-7*86400000
const size=blocks=>Array.isArray(blocks)?blocks.reduce((n,b)=>n+(b.text?.length??0),0):0
const seconds=ms=>Number.isFinite(ms)&&ms>=0?Number((ms/1000).toFixed(2)):null

async function inspect(file){
  const rows=[]
  const first={tools:null,toolChars:null,systemChars:0,computerChars:0,
    instructions:0,skills:0,skillBody:0,runtime:0,other:0}
  const labels=new Map([['agent-instructions','instructions'],['skill-catalog','skills'],
    ['skill-invocation','skillBody'],['runtime-context','runtime']])
  let current,firstResponse=false,turns=0
  const proc=spawn('zstd',['-dcq','--',file],{windowsHide:true,stdio:['ignore','pipe','ignore']})
  const done=new Promise(resolve=>{
    proc.once('error',()=>resolve(false))
    proc.once('close',code=>resolve(code===0))
  })
  try{
    const lines=createInterface({input:proc.stdout,crlfDelay:Infinity})
    for await(const line of lines){
      if(!line)continue
      const {type,time,data:d}=JSON.parse(line)
      if(type==='turn/start'){
        turns++
        current={start:time,turn:d.turn,user:false,calls:new Set(),errors:new Set(),
          replies:0,notices:0,input:null,output:0,lastResult:null}
      }
      const r=current
      if(!r)continue
      if(!firstResponse&&turns===1){
        if(type==='request/header'&&Array.isArray(d.header?.tools)){
          first.tools=d.header.tools.length
          first.toolChars=JSON.stringify(d.header.tools).length
        }
        if(type==='system/message'){
          for(const b of d.message.content){
            first[b.text?.includes('cua_run_code')?'computerChars':'systemChars']+=b.text?.length??0
          }
        }
        if(type==='user/message'&&d.source?.kind!=='user')first[labels.get(d.source?.kind)??'other']+=size(d.content)
      }
      if(type==='user/message'){
        if(d.source?.kind==='user')r.user=true
        if(d.source?.kind==='local-dsh-tool-limit')r.notices++
      }
      if(type==='assistant/message'){
        firstResponse=true
        if(!r.replies&&Number.isFinite(d.usage?.inputTokens))r.input=d.usage.inputTokens+(d.usage.cacheReadTokens??0)
        r.replies++
        if(!Number.isFinite(d.usage?.outputTokens))r.output=null
        else if(r.output!==null)r.output+=d.usage.outputTokens
      }
      if(type==='tool/call')r.calls.add(d.callId??Symbol())
      if(type==='tool/result'){
        r.lastResult=time
        if(d.message?.isError)r.errors.add(d.message.toolCallId??Symbol())
      }
      if(type==='turn/end'){
        current=null
        if(!r.user||r.start<since||d.reason?.kind!=='completed'||!r.replies)continue
        rows.push({turn:turns,seconds:seconds(time-r.start),calls:r.calls.size,errors:r.errors.size,
          notices:r.notices,replies:r.replies,firstInput:r.input,output:r.output,
          afterTool:r.lastResult===null?null:seconds(time-r.lastResult)})
      }
    }
    if(!await done)throw Error()
  }finally{
    if(proc.exitCode===null)proc.kill()
  }
  return {rows,first:rows[0]?.turn===1?first:null}
}

async function main(){
  if(!fs.statSync(root).isDirectory())throw Error()
  const files=fs.globSync('*/session-*/session.v4.jsonl.zstd',{cwd:root})
    .map(f=>path.join(root,f)).filter(f=>fs.lstatSync(f).isFile()&&fs.realpathSync(f).startsWith(fs.realpathSync(root)+path.sep))
    .map(f=>({f,time:fs.statSync(f).mtimeMs})).filter(x=>x.time>=since).sort((a,b)=>b.time-a.time).slice(0,8)
  let failed=0,total=0
  for(const [i,{f}] of files.entries()){
    try{
      const {rows,first}=await inspect(f)
      if(!rows.length)continue
      console.log(JSON.stringify({sample:i+1,first,rows}))
      total+=rows.length
    }catch{
      failed++
      console.error('样本',i+1,'无法完整解析，已跳过。zstd 与日志格式需要核对。')
    }
  }
  console.log('检查文件',files.length,'已完成用户轮次',total,'读取失败',failed)
  if(!total||failed)process.exitCode=2
}
main().catch(()=>{console.error('统计失败，需核对 Node.js 版本、日志目录及读取权限。');process.exitCode=1})
