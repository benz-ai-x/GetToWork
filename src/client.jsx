import React, { useEffect, useState } from 'react'
import { platforms, providers, endpoint } from './platforms.js'
import styles from './panel.css'

const states = {
  checking: '检查中', connecting: '授权中', connected: '已连接', disconnected: '待授权',
  missing: '未安装', inactive: '未启用', unknown: '待核对',
}

async function call(action, params = {}, signal) {
  const response = await fetch('.' + endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...params }), signal,
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || 'unavailable')
  return result
}

function Mark({ size = 20 }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M7 3v4m10-4v4M3 10h18M11 21H6a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v3m-9 6 3.5 3.5L22 14"/>
  </svg>
}

function Source({ source, phase, navigate }) {
  const { title, bundle } = platforms[source]
  const missing = phase === 'missing'
  return <section aria-label={title} className="gtw-source">
    <header>
      <span className={'gtw-symbol ' + source} aria-hidden="true">{source === 'feishu' ? '飞' : '企'}</span>
      <h3>{title}</h3>
      <span className={'gtw-status ' + phase}>{states[phase]}</span>
      <button onClick={() => navigate(missing ? null : bundle)}>{missing ? '打开插件管理' : '管理连接'}</button>
    </header>
    {phase === 'connected' ? <p>已连接账号，请分别核对日程和待办的授权范围。</p> :
      <p>{missing ? <>在 DSH 插件管理中安装「{title}」并完成授权。<br/><code>{bundle}</code></> :
        phase === 'checking' ? '正在检查连接…' : '请在 DSH 插件页核对账号授权，然后刷新连接状态。'}</p>}
  </section>
}

function Board({ navigate }) {
  const [snapshot, setSnapshot] = useState(null)
  const [version, refresh] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setSnapshot(null)
    call('status', {}, controller.signal).then(value => {
      if (!controller.signal.aborted) setSnapshot(value)
    }).catch(() => {
      if (!controller.signal.aborted) setSnapshot({ error: true })
    })
    return () => controller.abort()
  }, [version])

  return <div className="gtw-board">
    <style>{styles}</style>
    <div className="gtw-content">
      <header className="gtw-title">
        <span className="gtw-logo"><Mark size={25}/></span>
        <h1>Get To Work</h1>
        {snapshot?.lab && <span className="gtw-badge">隔离演练</span>}
      </header>
      <header className="gtw-tools">
        <h2>应用连接</h2>
        <button onClick={() => refresh(n => n + 1)} disabled={!snapshot}>{snapshot ? '刷新状态' : '检查中…'}</button>
      </header>
      <p>选择工作来源，分别检查日程与待办权限。只连接一个平台也可以使用。</p>
      {snapshot?.error && <p role="alert">暂时无法获取连接状态，请重试。</p>}
      {providers.map(source => <Source key={source + version} source={source}
        phase={snapshot ? snapshot.states?.[source] || 'unknown' : 'checking'} navigate={navigate}/>)}
    </div>
  </div>
}

export const inject = ['slots', 'layout']
export function apply(ctx) {
  const navigate = bundle => {
    const plugins = ctx.get('pluginNavigation')
    if (bundle && plugins?.openBundle) plugins.openBundle(bundle)
    else if (plugins?.openList) plugins.openList()
    else ctx.layout.selectPanel('plugins')
  }
  ctx.slots.inject('main', () => ctx.slots.register(
    { name: 'main', key: 'get-to-work' }, () => <Board navigate={navigate}/>,
  ))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: 'get-to-work', order: 20, label: () => 'Get To Work',
  }, Mark))
}
