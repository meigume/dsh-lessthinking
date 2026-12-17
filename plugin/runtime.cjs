// 使用桌面版的真实 Cordis、内存会话、工具调度和本地只读工具。无需连接模型。
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict')
const {randomUUID}=require('node:crypto')
const root=path.join(path.dirname(process.execPath),'resources/app.asar/dsh/node_modules/@deepseek-ai')
const load=n=>require(path.join(root,n,'lib/index.js'))
const mod=n=>load('dsh-'+n)
const {Context}=load('cordis')
const plugin=require('./tool-limit.mjs')
async function main(){
 const ctx=new Context()
 const mount=async (scope,plugin,config={})=>{
  const fiber=scope.plugin(plugin,config)
  await fiber.await()
  return fiber
 }
 for(const name of ['session-data','session-projection','session-store','agent','llm','system-prompt','tools','tool-registry-native','fs-local','working-directory','tool-fs','agent-loop']){
  const m=mod(name)
  await mount(ctx,name==='session-data'?mod('session-data-persisted').default:m.default??m,name==='working-directory'?{defaultDirectory:__dirname}:{})
 }
 const create=()=>ctx.agentLoop.create('session-'+randomUUID())
 const a=await create(),b=await create()
 const handle=await mount(a.ctx,plugin)
 await mount(b.ctx,plugin)
 const signal=new AbortController().signal
 const {createUserMessage}=mod('llm')
 const {agentEvents,assembleContextFor}=mod('agent')
 const {renderContextSections}=mod('system-prompt')
 const {ToolStep}=require(path.join(root,'dsh-tools/lib/pipeline.js'))
 async function step(agent,turn,index,text){
  const messages=text?[createUserMessage({source:{kind:'user'},content:[{type:'text',text}]})]:[]
  const toolStep=ToolStep.capture(ctx.tools,agent)
  const assembly=await ctx.systemPrompt.assemble({...assembleContextFor(agent,signal),toolStep})
  return agentEvents(ctx,agent).waterfall('agent/pre-step',{turn,step:index,messages,signal},async()=>{
   const context=agent.runtimeContext.project(renderContextSections(assembly))
   return {kind:'enter',messages:context?[...messages,context]:messages}
  })
 }
 function reads(agent,count,file=__filename){
  const calls=Array.from({length:count},(_,i)=>({type:'tool-call',id:randomUUID(),name:'read',arguments:JSON.stringify({file_path:file,offset:i+1,limit:1})}))
  return ctx.tools.execute({agent,signal,maxParallelToolCalls:8,calls}).then(batch=>{
   const results=batch.results.map(x=>x.result)
   const denied=results.filter(x=>x.isError&&x.error?.message.includes('已达工具上限')).length
   return [results.filter(x=>!x.isError).length,denied,results.filter(x=>x.isError).length-denied]
  })
 }
 const notes=d=>d.messages.filter(m=>m.source.kind===plugin.name).map(m=>m.content[0].text)
 const question='QQ 机器人不回复，能检查一下吗？'
 for(const msg of ['请核对 DSH 全局 AGENTS.md 的默认模型配置','DSH.log 报错，看看原因'])assert(plugin.classify(msg))
 for(const msg of ['请查看 DSH 项目 AGENTS.md 的配置','请查看 DSH 模型配置，分六次读取全局 AGENTS.md','请检查 DSH 的 experiment.log 报错'])assert.equal(plugin.classify(msg),null)
 for(const [name,args] of [['pwsh',{command:'Get-ChildItem -Recurse'}],['grep',{path:'.'}],['glob',{pattern:'**/*.log'}],['read',{limit:101}],['pwsh',{command:'Get-Content cordis.patch.yml'}]])assert(plugin.guard(name,args))
 assert.equal(plugin.guard('read',{file_path:__filename,limit:10}),undefined)
 await step(a,0,1,question)
 const blocked=await ctx.tools.execute({agent:a,signal,maxParallelToolCalls:1,calls:[{type:'tool-call',id:randomUUID(),name:'read',arguments:JSON.stringify({file_path:__filename,limit:101})}]})
 assert.match(blocked.results[0].result.error.message,/100 行/)
 assert.deepEqual(await reads(a,5),[4,1,0])
 console.log('普通排查范围、项目豁免、超长读取拒绝和计数通过')
 for(const msg of ['DSH 默认模型是什么？','机器人不回答','查看 DSH 上下文窗口设置','QQ 机器人没有回复'])assert(plugin.classify(msg),msg)
 for(const msg of ['DSH 的插件报错，请深入调查','帮我做一个 DSH 插件，看看有没有现成的插件','DSH 记忆插件应该保留哪些？','DSH 模型配置如何用于回归？','请检查 Stata 为什么报错','DSH 数据导出失败，排查一下','检查一下 QQ 机器人报错并修改代码','继续','请读取论文，查看模型设置','分析网络模型配置','普通聊天',''])assert.equal(plugin.classify(msg),null,msg)
 assert.deepEqual(notes(await step(a,1,1,question)),[])
 await step(b,1,1,'请用 Stata 处理面板数据，检查回归模型配置是否有缺失')
 assert.deepEqual(await Promise.all([reads(a,3),reads(b,8)]),[[3,0,0],[8,0,0]])
 assert.match(notes(await step(a,1,2))[0],/3 次/)
 assert.deepEqual(await reads(a,6),[2,4,0])
 assert.match(notes(await step(a,1,3))[0],/已达工具上限/)
 assert.deepEqual(await reads(a,1),[0,1,0])
 assert.equal((await step(a,1,4)).kind,'reject')
 console.log('并发限次、智能体隔离、第三次提醒、第五次总结和重试拦截通过')
 await step(a,2,1,'请检查 DSH 当前模型配置')
 assert.deepEqual(await reads(a,1,path.join(__dirname,'不存在的只读目标.txt')),[0,0,1])
 assert.deepEqual(await reads(a,5),[4,1,0])
 await step(a,2,2,'继续深入检查，分析数据处理程序')
 assert.deepEqual(await reads(a,7),[7,0,0])
 await step(a,3,1,question)
 assert.deepEqual(await reads(a,7),[5,2,0])
 assert.match(notes(await step(a,3,2))[0],/已达工具上限/)
 await agentEvents(ctx,a).serial('agent/turn-stopping',{turn:3,signal})
 await step(a,4,1,'只回复数字 1')
 assert.deepEqual(await reads(a,6),[6,0,0])
 await step(a,5,1,question)
 await handle.dispose()
 assert.deepEqual(await reads(a,7),[7,0,0])
 console.log('读取失败计数、同轮转入研究、跨轮重置、普通问答和卸载通过')
}
main().then(()=>console.log('OK'),e=>{console.error('兼容性检查未通过',e.code??e.name);process.exitCode=1})
