import React, { useEffect, useRef, useState } from 'react'
import { endpoint, platforms } from './platforms.js'
import { clock, dayKey, zone } from './time.js'

export const writeStatus = {
  verified: '写入已核对', granted: '已获写授权', unknown: '写权限待核实', denied: '缺少写权限',
  restricted: '企业未开放写入', expired: '写授权过期', unavailable: '暂停写入',
}
export const canWrite = value => ['unknown', 'granted', 'verified'].includes(value)

export const messages = {
  organization: '平台未返回组织，请先在原客户端核对并确认所属组织。',
  ok: '可读取', readable: '可读取', empty: '可读取 · 本次为空', invalid: '操作无效，请刷新重试。',
  identity: '无法确认本人，请先核对授权。', disconnected: '连接已断开，请到插件管理重新授权。',
  denied: '缺少这项权限，请到插件管理补充授权。', expired: '授权已过期，请在原平台续期。',
  restricted: '企业尚未开放这项服务。', tooLarge: '数据量超出限制，请缩小读取范围。',
  scope: '日历范围已改变，请重新选择。', unavailable: '暂时无法访问，请检查连接后重试。',
  incomplete: '数据不完整，空档待核实。', storage: '个人计划存储不可用，已暂停提交。',
  changed: '账号、权限或事项已变化，或确认已过期。请刷新后重新核对。',
  unsafe: '无法确认只会影响你本人，请在原平台处理。', pending: '这项操作已提交，请先核对原件。',
  range: '请在今天至未来七天内选择有效的后续时段。', conflict: '时间与现有安排重叠，请选择其他时段。',
  locked: '请先解除固定。', duration: '请填写 1–1440 分钟的预计用时。', late: '预计结束时间晚于截止时间。',
  model: '模型暂不可用或返回内容不完整，你仍可手动安排。', rejected: '原平台拒绝了本次操作。',
}

export async function request(action, params = {}, signal) {
  const response = await fetch('.' + endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...params }), signal,
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || 'unavailable')
  return result
}

const paths = {
  calendar: 'M7 3v4m10-4v4M3 10h18M11 21H6a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v4m-9 6 3.5 3.5L22 14',
  sparkle: 'M10 3c0 6-3 9-8 9 5 0 8 3 8 9 0-6 3-9 8-9-5 0-8-3-8-9ZM19 2v6m-3-3h6m-2 11v5m-2.5-2.5h5',
  refresh: 'M20 11a8 8 0 0 0-14-5L3 9m0-6v6h6m-5 4a8 8 0 0 0 14 5l3-3m0 6v-6h-6',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-5v6l4 2',
  check: 'M4 13l5 5L20 6',
  close: 'M5 5l14 14M19 5 5 19',
  lock: 'M5 10h14v11H5zM8 10V6a4 4 0 1 1 8 0v4M12 14v3',
  adjust: 'M3 7h4m4 0h10M3 17h10m4 0h4M7 4h4v6H7zM13 14h4v6h-4z',
  alert: 'M12 3 2 21h20L12 3ZM12 9v5m0 3v.5',
  arrow: 'M5 12h14m-6-6 6 6-6 6',
  list: 'M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1',
}
export function Icon({ name = 'calendar', size = 16 }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]}/></svg>
}

export function Tag({ source, local = false }) {
  return <span className={'gt-tag ' + (local ? 'local' : source)}>{local ? '个人' : source === 'wecom' ? '企微' : '飞书'}</span>
}

export function dateText(ms, now) {
  if (dayKey(ms) === dayKey(now)) return '今天'
  return new Date(ms).toLocaleDateString('zh-CN', { timeZone: zone(), month: 'long', day: 'numeric' })
}

export function dueText(task, now) {
  if (!task.due) return '无截止日期'
  return dateText(task.due, now) + (task.dateOnly ? '' : ' ' + clock(task.due)) + ' 截止'
}

function ListLocation({ entry, task, revision }) {
  const [location, show] = useState(entry)
  const [status, update] = useState('')
  async function lookup() {
    update('读取中…')
    try {
      const result = await request('board', { op: 'location', task, revision, list: entry.id })
      if (result.error) throw new Error(result.error)
      show(result.location)
      update(result.location.url ? '' : '未返回链接，请按编号定位')
    } catch (error) {
      update(messages[error.message] || messages.unavailable)
    }
  }
  return <span>清单 {location.name || entry.id} {entry.section && ' · 分组 ' + entry.section}
    {location.url ? <a href={location.url} target="_blank" rel="noopener noreferrer">打开清单 ↗</a> :
      <button className="gt-link" onClick={lookup} disabled={status === '读取中…'}>查看清单入口</button>}
    {status && <small>{status} · {entry.id}</small>}
  </span>
}

export function Origin({ item, revision }) {
  return <div className="gt-origin">
    <span>{platforms[item.source].title} · {item.calendar || !item.locations?.length && item.lists?.join(' / ') || '本人待办'}</span>
    {item.locations?.map(entry => <ListLocation key={revision + entry.id + ':' + entry.section}
      entry={entry} task={item.key} revision={revision}/>)}
    {item.url ? <a href={item.url} target="_blank" rel="noopener noreferrer">打开原件 ↗</a> :
      <span>原件 ID　{item.id}</span>}
  </div>
}

export function Modal({ title, close, children, busy, wide = false }) {
  const ref = useRef(null)
  useEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} className={'gt-modal' + (wide ? ' gt-wide' : '')} aria-label={title}
    onCancel={event => { event.preventDefault(); if (!busy) close() }}>
    <div className="gt-modal-body">
      <div className="gt-row gt-between"><h2>{title}</h2>
        <button className="gt-plain" aria-label="关闭" disabled={busy} onClick={close}><Icon name="close" size={20}/></button>
      </div>
      {children}
    </div>
  </dialog>
}

export function Notice({ children, danger }) {
  if (!children) return null
  return <div className={'gt-notice' + (danger ? ' gt-danger' : '')} role={danger ? 'alert' : 'status'}>{children}</div>
}
