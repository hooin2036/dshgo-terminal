import fs from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { installed } from './store.js'

const run = promisify(execFile)
const bin = '/usr/sbin/chroot'
const env = { PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', HOME: '/root', LANG: 'C.UTF-8' }
const quote = text => `'${text.replaceAll("'", "'\\''")}'`

// The bridge can open the conversation terminal, but cannot type into it.
// No arbitrary command handler; pasting and submitting stay with the user.
export function launchLine(id) {
  const item = installed(id)
  if (!item) throw Error('该容器尚未安装')
  return `/usr/bin/env -i PATH=${env.PATH} HOME=/root LANG=C.UTF-8 TERM="${'${TERM:-xterm}'}" ${bin} ${quote(item.root)} /bin/sh -c 'cd /root && exec /bin/sh -i'`
}

// Only called for a new, verified, privately staged distribution. Never follow
// an image's resolv.conf symlink while writing from the outer Ubuntu system.
export async function prepareRootfs(root) {
  for (const sub of ['etc', 'root', 'tmp']) {
    const dir = path.join(root, sub)
    await fs.mkdir(dir, {recursive:true})
    if (!(await fs.lstat(dir)).isDirectory()) throw Error('镜像目录异常')
  }
  const dns = path.join(root, 'etc/resolv.conf')
  const config = await fs.readFile('/etc/resolv.conf')
  await fs.unlink(dns).catch(e => { if (e.code !== 'ENOENT') throw e })
  await fs.writeFile(dns, config, {flag:'wx',mode:0o644})
}

export async function probe(root, signal) {
  const cmd = 'cd /root && . /etc/os-release && printf "%s\\n" "$PRETTY_NAME"'
  const {stdout} = await run(bin, [root,'/bin/sh','-c',cmd], {env, cwd:'/', signal, timeout:8000, maxBuffer:4096})
  if (!stdout.trim()) throw Error('未识别系统')
  return stdout.trim().slice(0,80)
}
