import { randomUUID } from 'node:crypto'
import { CATALOG, SOURCE_ORDER, sourceLabel, currentArch } from './catalog.js'
import { entryFor, installed, listContainers } from './store.js'
import { manager, mb } from './images.js'
import { launchLine } from './runner.js'

export const name = 'dshgo-terminal'
const bind = key => ({ $: `data.${key}` })
const text = (text, muted=false) => ({type:'text',text,...(muted ? {tone:'muted'} : {})})
const list = key => ({type:'list',items:bind(key)})
const buttons = (...items) => ({type:'actions',items})
const key = scope => scope.sessionId || ''
const openTerminal = {label:'打开本机终端',icon:'terminal',action:'host',style:'primary'}
const help = '点系统会复制启动命令。请在本机终端新建标签，点「更多 → 粘贴」并回车。输入 exit 退出。'
const progress = {type:'progress',max:100,value:bind('progress.percent'),label:bind('progress.label'),caption:bind('progress.caption'),tone:bind('progress.tone')}
const title = entry => entry.distro==='debian' ? `Debian ${entry.id.slice(7)} ${entry.versionSuffix}` : `${entry.name} ${entry.version}`

function terminalView(scope) {
  return {type:'stack',children:[
    ...(scope.sessionId ? [buttons(openTerminal,{label:'拉取镜像',icon:'download',action:'images'})] : [text('请在对话中点「终端」打开交互终端。'),buttons({label:'拉取镜像',icon:'download',action:'images'})]),
    text('容器终端'),list('installed'),text(help,true),
    {type:'callout',tone:'info',text:'容器使用独立的根目录，不是安全沙箱，也不会替换 DSH Go 的 Ubuntu。'}
  ]}
}
function imageView(scope, request) {
  if (request) return {type:'stack',children:[
    {type:'callout',tone:'warn',text:`移除 ${request.id}？该容器内的文件、安装包和修改会永久删除。请先退出该容器并备份。`},
    buttons({label:'取消',action:'back'},{label:'确认移除',icon:'delete',action:{id:'remove',args:{token:request.token}}})
  ]}
  return {type:'stack',children:[
    progress,{type:'actions',items:bind('controls')},
    text(bind('summary')),list('installed'),text(help,true),
    text('下载源 · 不可用时自动换源'),
    {type:'options',id:'source',selected:bind('source'),options:SOURCE_ORDER.map(value=>({value,label:sourceLabel(value,'zh')}))},
    text('点下方镜像开始拉取，下载后自动安装。'),list('catalog'),
    text('Debian 仅用上游源。镜像只包含 Linux 根文件系统，不提供 Docker 服务或安全隔离。',true),
    text('管理已安装的系统'),list('manage')
  ]}
}

export function apply(ctx) {
  ctx.inject(['dshGo'], ctx => {
    const listeners = new Set(), pending = new Map(), sources = new Map()
    const publish = () => {
      for (const send of listeners) {
        try { send() } catch { listeners.delete(send) }
      }
    }
    const task = manager(publish)
    const sourceFor = scope => sources.get(key(scope)) || 'official'
    function model(scope) {
      const items = listContainers()
      const ids = new Set(items.map(item=>item.id))
      const row = (item,id) => ({id,args:{id:item.id,time:item.time}})
      const hasChat = !!scope.sessionId
      const controls = [{label:'刷新',icon:'refresh',action:'refresh'}]
      if (task.active) controls.unshift({label:'取消拉取',icon:'stop',action:'cancel'})
      if (hasChat) controls.push({label:'本机终端',icon:'terminal',action:'host'})
      return {
        controls, progress:task.progress, source:sourceFor(scope),
        summary:`本机 · ${currentArch() || '架构不支持'} · 已安装 ${items.length} 个系统`,
        installed:items.length ? items.map(item=>({title:item.os,subtitle:item.id,icon:'terminal',trailing:hasChat?'复制并打开':'复制命令',action:row(item,'enter')})) : [{title:'还没有安装系统',subtitle:'建议先试约 4 MiB 的 Alpine。',icon:'info'}],
        catalog:CATALOG.filter(entry=>!ids.has(entry.id)).map(entry=>({title:title(entry),subtitle:`约 ${mb(entry.sizeBytes)}${entry.id==='alpine-3.22'?' · 轻量入门':''}`,trailing:task.active?'等待':'拉取',icon:'download',...(!task.active && {action:{id:'pull',args:{id:entry.id}}})})),
        manage:items.map(item=>({title:item.id,subtitle:`${mb(item.bytes)} · SHA-256 校验通过`,icon:'storage',trailing:'移除…',action:row(item,'ask')}))
      }
    }
    function data(scope,emit) {
      const send = () => emit(model(scope))
      send(); listeners.add(send)
      return () => listeners.delete(send)
    }
    const common = {
      host: scope => scope.sessionId ? {open:'terminal'} : {toast:'请先打开一个对话'},
      enter(scope,{value}) {
        const item = entryFor(value?.id) && installed(value.id)
        if (!item || item.time !== value.time) return {toast:'系统已变化，请刷新后再试'}
        const copy = launchLine(item.id)
        return scope.sessionId ? {copy,open:'terminal'} : {copy,toast:'请到对话终端粘贴并回车'}
      }
    }
    ctx.dshGo.panel('terminal',{view:terminalView,data,actions:{...common,images:()=>({open:'panel:images'})}})
    ctx.dshGo.panel('images',{
      view:scope=>imageView(scope,pending.get(key(scope))),data,
      actions:{...common,
        refresh:scope=>({patch:model(scope)}),
        source(scope,{value}) {
          if (!SOURCE_ORDER.includes(value?.value)) return {toast:'无效的下载源'}
          sources.set(key(scope),value.value); publish()
          return {patch:{source:value.value}}
        },
        pull:(scope,{value})=>({toast:task.start(value?.id,sourceFor(scope))}),
        cancel:()=>({toast:task.cancel()}),
        ask(scope,{value}) {
          const item = entryFor(value?.id) && installed(value.id)
          if (!item || item.time !== value.time || task.active) return {toast:'请等当前任务结束并刷新'}
          pending.set(key(scope),{id:item.id,stamp:item.time,token:randomUUID(),expires:Date.now()+60000})
          return {refresh:true}
        },
        back(scope){pending.delete(key(scope));return {refresh:true}},
        remove(scope,{value}) {
          const req = pending.get(key(scope));pending.delete(key(scope))
          if (!req || req.token!==value?.token || req.expires<Date.now()) return {toast:'确认已失效，请重新选择',refresh:true}
          try { return {toast:task.remove(req.id,req.stamp),refresh:true} }
          catch { return {toast:'移除失败，请检查文件权限',refresh:true} }
        }
      }
    })
    ctx.on('dispose',()=>{listeners.clear();task.cancel()})
  })
}
