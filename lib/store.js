import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CATALOG, currentArch } from './catalog.js'

// Each installed directory carries its own receipt, committed with the rootfs.
export const base = path.resolve(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'dsh-go', 'dshgo-terminal', 'containers')
export const entryFor = id => CATALOG.find(item => item.id === id)
export function directory(id) {
  if (!entryFor(id)) throw Error('未知镜像')
  return path.join(base, id)
}
export function installed(id) {
  const dir = directory(id)
  const root = path.join(dir, 'rootfs')
  try {
    if (!fs.lstatSync(dir).isDirectory() || !fs.lstatSync(root).isDirectory()) return null
    const info = JSON.parse(fs.readFileSync(path.join(dir, 'receipt.json'), 'utf8'))
    if (info.id !== id || info.arch !== currentArch() || !/^[0-9a-f]{64}$/.test(info.sha256)) return null
    return { ...info, root }
  } catch { return null }
}
export function listContainers() {
  return CATALOG.map(item => installed(item.id)).filter(Boolean).sort((a,b) => b.time - a.time)
}
