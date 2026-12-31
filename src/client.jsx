import React, { useEffect, useRef, useState } from 'react'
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

const reasons = {
  invalid: '请刷新后重新操作。',
  changed: '账号已变化或核对已过期，请刷新状态并重新核对身份。',
  identity: '未能确认本人身份，请先核对授权。',
  expired: '授权已过期，请在原平台续期后重试。',
  restricted: '所在企业尚未开放此服务。',
  denied: '缺少读取权限，请补充授权后重试。',
  incomplete: '返回结果不完整，请重试。',
  tooLarge: '数据量超过试读限制。',
  unavailable: '检查失败，请核对官方插件及其连接后重试。',
  readable: '可读取',
  empty: '可读取 · 本次为空',
}
const services = { calendar: '日程', tasks: '待办' }

function Exercise({ source, identity, kind, busy, setBusy }) {
  const [review, setReview] = useState(null)
  const [state, setState] = useState('')
  async function send(action) {
    setBusy('exercise')
    try {
      const result = await call(action, { source, kind, token: identity.token, previewId: review?.previewId })
      setReview(result.previewId ? result : null)
      setState(result.state || '')
    } catch (err) {
      setReview(null)
      setState(err.message === 'changed' ? 'changed' : 'uncertain')
    } finally {
      setBusy('')
    }
  }
  const verified = kind === 'calendar' ? '个人日程已核对' : source === 'wecom' ? '仅本人已完成，其他成员未变' : '本人任务已核对完成'
  if (state === 'verified') return <span className="gtw-ok" role="status">演练通过 · {verified}</span>
  if (state === 'changed') return <span role="alert">{reasons.changed}</span>
  if (state === 'pending' || state === 'uncertain') return <span role="alert">演练结果待核对，请勿重复操作。</span>
  if (!review) return <>
    {state === 'cancelled' && <span role="status">已取消，未写入</span>}
    <button disabled={!!busy} onClick={() => send('preview')}>{kind === 'calendar' ? '演练创建日程' : '演练完成待办'}</button>
  </>
  return <div className="gtw-review" role="group" aria-label="演练预览">
    <strong>{review.title}</strong>
    <p>{platforms[source].title} · {identity.name} {identity.person} · 仅模拟</p>
    <p>{review.detail}</p>
    <div className="gtw-row">
      <button disabled={!!busy} onClick={() => send('cancel')}>取消</button>
      <button disabled={!!busy} className="gtw-primary" onClick={() => send('confirm')}>确认演练</button>
    </div>
  </div>
}

function Checks({ source, lab }) {
  const [identity, setIdentity] = useState(null)
  const [results, setResults] = useState({})
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const request = useRef(null)
  useEffect(() => () => request.current?.abort(), [])

  async function check(kind) {
    const controller = new AbortController()
    request.current = controller
    setBusy(kind)
    setError('')
    try {
      if (kind === 'identify') {
        setResults({})
        setIdentity(null)
        setIdentity(await call('identify', { source }, controller.signal))
      } else {
        const result = await call('probe', { source, token: identity.token, kind }, controller.signal)
        setResults(previous => ({ ...previous, [kind]: result }))
      }
    } catch (err) {
      setIdentity(null)
      setResults({})
      setError(reasons[err.message] || reasons.unavailable)
    } finally {
      setBusy('')
    }
  }

  return <>
    <div className="gtw-identity">
      {identity ? <div>
        <strong>{identity.name || '本人'} {identity.person}</strong>
        <span>组织 {identity.org || '未返回，请在原平台核对'} · {source === 'wecom' ? '机器人' : '应用'} {identity.authority}</span>
      </div> : <span>试读前，请先确认本人和所在组织。</span>}
      <button className={identity ? '' : 'gtw-primary'} disabled={!!busy} onClick={() => check('identify')}>
        {busy === 'identify' ? '核对中…' : identity ? '重新核对' : '核对身份'}
      </button>
    </div>
    {error && <p role="alert">{error}</p>}
    {identity && <div className="gtw-checks" aria-live="polite">
      {Object.entries(services).map(([kind, title]) => {
        const result = results[kind]
        const ok = ['readable', 'empty'].includes(result?.state)
        const reading = busy === kind
        return <div className="gtw-service" key={kind}>
          <div className="gtw-row">
            <strong>{title}</strong>
            <span className={result && !reading ? ok ? 'gtw-ok' : 'gtw-issue' : ''}>
              {reading ? '试读中…' : result ? reasons[result.state] : '未检查'}
            </span>
            {result && <time dateTime={result.checkedAt}>{new Date(result.checkedAt).toLocaleTimeString('zh-CN')}</time>}
          </div>
          <div className="gtw-row gtw-actions">
            <button disabled={!!busy} onClick={() => check(kind)}>{result ? '再查' : '试读'}{title}</button>
            {lab && ok && <Exercise key={result.checkedAt} {...{ source, identity, kind, busy, setBusy }}/>}
          </div>
        </div>
      })}
    </div>}
    {identity && <p className="gtw-note">{lab ? '演练只操作模拟记录，重启后重置。' :
      '只检查今日安排和待办样本是否可读，不显示或保存正文。'}</p>}
  </>
}

function Source({ source, phase, navigate, lab }) {
  const { title, bundle } = platforms[source]
  const missing = phase === 'missing'
  return <section aria-label={title} className="gtw-source">
    <header>
      <span className={'gtw-symbol ' + source} aria-hidden="true">{source === 'feishu' ? '飞' : '企'}</span>
      <h3>{title}</h3>
      <span className={'gtw-status ' + phase}>{states[phase]}</span>
      {!lab && <button onClick={() => navigate(missing ? null : bundle)}>{missing ? '打开插件管理' : '管理连接'}</button>}
    </header>
    {phase === 'connected' ? <Checks source={source} lab={lab}/> :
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
      <p>{snapshot?.lab ? '当前为隔离演练，所有账号和事项均为虚构数据。操作不会发送到企业微信或飞书。' :
        '选择工作来源，分别检查日程与待办权限。只连接一个平台也可以使用。'}</p>
      {snapshot?.error && <p role="alert">暂时无法获取连接状态，请重试。</p>}
      {providers.map(source => <Source key={source + version} source={source}
        phase={snapshot ? snapshot.states?.[source] || 'unknown' : 'checking'} lab={snapshot?.lab} navigate={navigate}/>)}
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
