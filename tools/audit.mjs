// 本地只读。仅打印数字和固定分类，不导出路径、会话标识、工具参数或模型文本。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {createHash} from 'node:crypto'
import {classify} from '../plugin/tool-limit.mjs'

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
  let current,firstResponse=false,turns=0,excluded=0
  const interrupted=[]
  const initial=fs.statSync(file)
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
        if(current)throw Error()
        turns++
        current={start:time,turn:d.turn,user:false,calls:new Set(),errors:new Set(),
          seen:new Set(),repeat:0,kind:'未知',messages:0,background:false,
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
        if(d.source?.kind==='user'){
          r.user=true
          r.messages++
          const text=d.content?.length===1&&d.content[0]?.type==='text'?d.content[0].text:''
          r.kind=r.messages===1&&typeof text==='string'?(classify(text)??'未知'):'未知'
        }
        if(/^(cron|schedule|background|subagent)/i.test(d.source?.kind??''))r.background=true
        if(d.source?.kind==='local-dsh-tool-limit')r.notices++
      }
      if(type==='assistant/message'){
        firstResponse=true
        if(!r.replies&&Number.isFinite(d.usage?.inputTokens))r.input=d.usage.inputTokens+(d.usage.cacheReadTokens??0)
        r.replies++
        if(!Number.isFinite(d.usage?.outputTokens))r.output=null
        else if(r.output!==null)r.output+=d.usage.outputTokens
      }
      if(type==='tool/call'&&!r.calls.has(d.callId)){
        r.calls.add(d.callId??Symbol())
        if(typeof d.name==='string'&&d.arguments!=null&&d.arguments!==''){
          const key=createHash('sha256').update(JSON.stringify([d.name,d.arguments])).digest('hex')
          if(r.seen.has(key))r.repeat++
          r.seen.add(key)
        }
      }
      if(type==='tool/result'){
        r.lastResult=time
        if(d.message?.isError)r.errors.add(d.message.toolCallId??Symbol())
      }
      if(type==='turn/end'){
        current=null
        if(!r.user||r.background||!Number.isFinite(r.start)||r.start<since||r.start>Date.now()){excluded++;continue}
        if(d.reason?.kind!=='completed'||!r.replies){
          interrupted.push({turn:turns,calls:r.calls.size,errors:r.errors.size})
          continue
        }
        rows.push({turn:turns,seconds:seconds(time-r.start),calls:r.calls.size,errors:r.errors.size,
          kind:r.kind,repeat:r.repeat,
          notices:r.notices,replies:r.replies,firstInput:r.input,output:r.output,
          afterTool:r.lastResult===null?null:seconds(time-r.lastResult)})
      }
    }
    if(!await done)throw Error()
  }finally{
    if(proc.exitCode===null)proc.kill()
  }
  const end=fs.statSync(file)
  if(current||!turns||initial.size!==end.size||initial.mtimeMs!==end.mtimeMs)throw Error()
  return {rows,interrupted,excluded,first:rows[0]?.turn===1?first:null}
}

async function main(){
  const [mode,...files]=process.argv.slice(2)
  if(mode!=='--files'||!files.length||files.length>8){
    console.error('未读取日志。用法 node tools/audit.mjs --files 已授权的日志路径（1 至 8 个）')
    process.exitCode=2
    return
  }
  const seen=new Set()
  for(const file of files){
    const f=path.resolve(file)
    const parts=path.relative(root,f).split(path.sep)
    const stat=fs.lstatSync(f)
    if(parts.length!==3||parts[0]==='..'||!parts[1].startsWith('session-')||
       parts[2]!=='session.v4.jsonl.zstd'||!stat.isFile()||stat.nlink!==1||
       fs.realpathSync.native(f)!==f||stat.mtimeMs<since||seen.has(stat.dev+':'+stat.ino))throw Error()
    seen.add(stat.dev+':'+stat.ino)
  }
  let failed=0,total=0,interrupted=0
  const flagged=new Set()
  for(const [i,f] of files.entries()){
    try{
      const result=await inspect(f)
      console.log(JSON.stringify({sample:i+1,...result}))
      total+=result.rows.length
      interrupted+=result.interrupted.length
      for(const row of result.rows){
        if(row.kind!=='未知'&&row.repeat>0)flagged.add('普通初查可能重复，需确认是否有新证据或预期重试')
        if(row.errors)flagged.add('核对错误和限次提示，区分失败重试')
        if(row.afterTool>0&&row.afterTool>=row.seconds/2)flagged.add('至少一轮半数时间在最后工具返回后，核对服务等待和生成')
      }
    }catch{
      failed++
      console.error('样本',i+1,'无法完整解析，已跳过。zstd 与日志格式需要核对。')
    }
  }
  console.log('检查文件',files.length,'已完成用户轮次',total,'中断或缺失回复',interrupted,'读取失败',failed)
  console.log(JSON.stringify({review:[...flagged],allowAutomaticEdit:false}))
  if(!total||failed)process.exitCode=2
}
main().catch(()=>{console.error('统计失败，需核对 Node.js 版本、近期日志路径、重复文件及读取权限。');process.exitCode=1})
