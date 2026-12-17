// 使用安装版 DSH 的真实指令加载器，不连接模型。
const path=require('node:path')
const assert=require('node:assert/strict')
const root=path.join(path.dirname(process.execPath),'resources/app.asar/dsh/node_modules/@deepseek-ai')
const {loadBaselineInstructions}=require(path.join(root,'dsh-agent-instructions/lib/index.js'))
async function test(){
  const cwd=process.cwd()
  const home=path.dirname(cwd)
  assert.match(path.basename(home),/^[a-f0-9]{32}$/)
  assert.equal(path.basename(path.dirname(home)),'.lab')
  const options={cwd,projectRoot:cwd,dshHome:path.join(home,'.dsh'),agentsHome:path.join(home,'.agents')}
  const read=maxBytes=>loadBaselineInstructions({...options,maxBytes,signal:new AbortController().signal})
  const loaded=await read(8192)
  if(process.argv[2]==='empty'){
    assert(!loaded)
  }else{
    assert.equal(loaded.omitted.length+loaded.truncated.length,0)
    assert(loaded.text.includes('不受普通初查次数限制'))
    assert(loaded.text.includes('end dsh-less-thinking'))
    const small=await read(128)
    assert(small.omitted.length+small.truncated.length>0)
  }
  console.log('loader OK',process.argv[2])
}
test().catch(e=>{console.error(e.name,e.code,e.stack?.split('\n').find(s=>s.includes('loader.cjs:')));process.exitCode=1})
