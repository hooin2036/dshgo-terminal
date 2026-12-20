import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { pipeline } from 'node:stream/promises'
import { imageUrls, expectedSha, currentArch, SOURCE_ORDER } from './catalog.js'
import { base, directory, entryFor, installed } from './store.js'
import { prepareRootfs, probe } from './runner.js'

export const mb = bytes => `${(bytes / 1048576).toFixed(1)} MiB`
const initial = {label:'等待选择镜像',percent:0,caption:'安装前校验 SHA-256，已有容器不会被覆盖。',tone:'info'}
const maxSize = 100 * 1048576
async function get(url, signal) {
  const response = await fetch(url, {signal, redirect:'error',headers:{'Accept-Encoding':'identity'}})
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel()
    throw Error(`下载站返回 ${response.status}`)
  }
  return response
}
async function download(entry, source, arch, file, signal, update) {
  let reason = '没有可用的镜像源'
  for (const url of imageUrls(entry,source,arch)) {
    signal.throwIfAborted()
    const timeout = AbortSignal.timeout(180000)
    const net = AbortSignal.any([signal,timeout])
    const host = new URL(url).hostname
    update('连接下载站',1,host)
    try {
      let sha = expectedSha(entry,arch)
      if (!sha && entry.distro === 'debian') {
        const resp = await get(url+'.sha256',net)
        let text = ''
        for await (const bytes of resp.body) {
          text += Buffer.from(bytes).toString('ascii')
          if (text.length > 256) throw Error('摘要异常')
        }
        sha = text.trim().split(/\s+/)[0]
      }
      if (!/^[0-9a-f]{64}$/.test(sha || '')) throw Error('缺少可信摘要')
      const response = await get(url,net)
      const total = Number(response.headers.get('content-length')) || entry.sizeBytes
      const hash = createHash('sha256')
      let received = 0, last = 0
      await pipeline(response.body, async function* (body) {
        for await (const bytes of body) {
          received += bytes.length
          if (received > maxSize) throw Error('超过镜像大小上限')
          hash.update(bytes)
          if (Date.now()-last > 300) {
            update('下载中',Math.min(85,Math.floor(85*received/total)),`${mb(received)} / ${mb(total)} · ${host}`)
            last = Date.now()
          }
          yield bytes
        }
      }, fs.createWriteStream(file,{mode:0o600}),{signal:net})
      update('校验 SHA-256',87,mb(received))
      if (hash.digest('hex') !== sha) { reason = '校验不通过，未安装，请更换下载源'; continue }
      return {sha256:sha, bytes:received, host}
    } catch (error) {
      signal.throwIfAborted()
      if (error.code === 'ENOSPC') throw error
      if (!reason.includes('校验')) reason = timeout.aborted ? '网络超时，请切换下载源' : '下载失败，请检查网络或更换下载源'
    }
  }
  throw Error(reason)
}

async function extract(file, root, signal) {
  signal.throwIfAborted()
  const child = spawn('/usr/bin/tar',['--extract','--file',file,'--directory',root,'--no-same-owner','--no-same-permissions','--exclude=dev/*'],{
    stdio:'ignore',env:{PATH:'/usr/bin:/bin'},detached:true
  })
  const stop = () => { if (child.pid) { try { process.kill(-child.pid,'SIGKILL') } catch { child.kill('SIGKILL') } } }
  signal.addEventListener('abort',stop,{once:true})
  try {
    const [code] = await once(child,'close')
    signal.throwIfAborted()
    if (code !== 0) throw Error('解压失败，请检查可用空间')
  } finally { signal.removeEventListener('abort',stop) }
}

export function manager(publish) {
  let controller, state = initial, cleaning = false
  const emit = next => { state = next; publish() }
  async function install(entry,source,arch,signal) {
    const id = entry.id, dest = directory(id)
    const report = (label,percent,caption) => emit({label:`${id} · ${label}`,percent,caption,tone:'info'})
    let stage, failure
    try {
      await fsp.mkdir(base,{recursive:true,mode:0o700})
      const disk = await fsp.statfs(base)
      if (disk.bavail * disk.bsize < entry.sizeBytes*8 + 67108864) throw Error('可用空间不足，请清理后再试')
      stage = await fsp.mkdtemp(path.join(base,'.pull-'))
      const file = path.join(stage,'archive'), root = path.join(stage,'rootfs')
      const receipt = await download(entry,source,arch,file,signal,report)
      report('解压中',90,'已通过 SHA-256 校验')
      await fsp.mkdir(root)
      await extract(file,root,signal)
      await fsp.unlink(file)
      signal.throwIfAborted()
      report('正在测试启动',96,'检查 /bin/sh 和系统版本')
      await prepareRootfs(root)
      const os = await probe(root,signal).catch(() => {throw Error('系统启动测试未通过，未安装')})
      await fsp.writeFile(path.join(stage,'receipt.json'),JSON.stringify({...receipt,os,id,arch,time:Date.now()}),{flag:'wx'})
      signal.throwIfAborted()
      if (fs.existsSync(dest)) throw Error('目标已存在，未覆盖')
      await fsp.rename(stage,dest)
      stage = undefined
    } catch (e) {
      failure = signal.aborted ? '已取消' : e.code === 'ENOSPC' ? '空间不足' : e.code ? '安装失败，请检查磁盘和运行环境' : e.message
    } finally {
      if (stage && path.dirname(stage) === base && /^\.pull-\w+$/.test(path.basename(stage))) {
        await fsp.rm(stage,{recursive:true,force:true}).catch(()=>{failure='临时文件清理失败，请检查磁盘'})
      }
      controller = undefined
      emit(failure ? {label:id,percent:0,caption:failure,tone:'warn'} : {label:`${id} · 已安装`,percent:100,caption:'启动测试通过。点已安装的系统进入终端。',tone:'good'})
    }
  }
  return {
    get progress(){return state},
    get active(){return !!controller},
    start(id,source) {
      const entry = entryFor(id), arch = currentArch()
      if (!entry || !SOURCE_ORDER.includes(source)) return '镜像或下载源无效'
      if (!arch) return '仅支持 ARM64 和 x86_64'
      if (controller || cleaning) return '有任务进行中，请稍候'
      if (fs.existsSync(directory(id))) return '已有同名目录，不会覆盖'
      controller = new AbortController()
      emit({label:`${id} · 准备中`,percent:0,caption:'检查可用空间',tone:'info'})
      void install(entry,source,arch,controller.signal)
      return '已开始拉取，可离开面板'
    },
    cancel(){ if (!controller) return '没有进行中的任务'; controller.abort(); return '正在取消' },
    remove(id,stamp) {
      const item = entryFor(id) && installed(id)
      if (!item || item.time !== stamp || controller || cleaning) return '状态已变化，请重新选择'
      const dir = directory(id)
      if (path.dirname(dir) !== base || fs.realpathSync(dir) !== dir) return '目录异常，已停止'
      const trash = path.join(base,`.remove-${id}-${Date.now()}`)
      fs.renameSync(dir,trash)
      cleaning = true
      emit({...initial,label:`${id} · 清理中`})
      void fsp.rm(trash,{recursive:true}).then(
        ()=>{cleaning = false; emit({...initial,label:`${id} · 已移除`})},
        ()=>{cleaning = false; emit({...initial,label:'部分文件未能清理',tone:'warn'})}
      )
      return '正在清理容器文件'
    }
  }
}
