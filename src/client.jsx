import React, { useEffect, useRef, useState } from 'react'
import { platforms, providers } from './platforms.js'
import { boardDays, clock, collides, dayKey, midnight, setBoardZone, timeline, zone } from './time.js'
import { Icon, messages, Modal, Notice, request } from './ui.jsx'
import { Connections } from './connections.jsx'
import { AnalysisScope, Plan, ReadOnlyTask, Review } from './editors.jsx'
import { Advice, Agenda, History, Summary, Tasks } from './panels.jsx'
import styles from './panel.css'

function useBoard() {
  const [board, show] = useState(null)
  const [busy, working] = useState(false)
  const [dialog, open] = useState(null)
  const [advice, advise] = useState(null)
  const [notice, tell] = useState(null)
  const current = useRef(null)
  const pending = useRef(null)
  const timer = useRef(null)
  const dismiss = () => { clearTimeout(timer.current); advise(null) }
  const announce = (text, danger = false) => tell({ text, danger })
  async function run(op, params = {}) {
    if (pending.current) return
    const requestController = new AbortController()
    pending.current = requestController
    working(true)
    tell(null)
    try {
      const revision = current.current?.revision
      const result = await request('board', { op, revision, ...params }, requestController.signal)
      if (requestController.signal.aborted) return
      const next = result.board
      if (next) {
        setBoardZone(next.timezone)
        if (revision && revision !== next.revision && op !== 'accept') {
          dismiss()
          if (op === 'refresh' || op === 'demo') {
            announce('看板已更新，请按最新安排重新分析。')
            open(old => old?.type === 'settings' ? old : null)
          }
        }
        current.current = next
        show(next)
      }
      if (result.error) throw new Error(result.error)
      if (result.preview) open({ type: 'review', preview: result.preview })
      if (['submit', 'cancel', 'plan', 'advice'].includes(op)) open(null)
      if (op === 'advice') {
        advise(result.advice)
        clearTimeout(timer.current)
        timer.current = setTimeout(() => {
          dismiss()
          announce('建议已过期，请重新分析。')
        }, Math.max(0, result.advice.expires - Date.now()))
      }
      if (op === 'accept') {
        advise(old => old && { ...old, suggestions: old.suggestions.filter(item => item.task !== result.accepted) })
        announce('已保存个人计划。尚未写入原平台。')
      }
      if (op === 'plan') announce('个人计划已更新。')
      if (op === 'cancel') announce('已取消，未写入。')
      if (op === 'submit') {
        const labels = { verified: '已回查原件，确认操作成功。', cancelled: '原日程已取消。', uncertain: '结果待核对。请刷新回查，避免重复提交。', failed: '提交失败，请查看写入记录。' }
        announce(labels[result.outcome], result.outcome !== 'verified')
      }
      return result
    } catch (error) {
      if (requestController.signal.aborted) return
      if (error.message === 'changed' || op === 'submit' || op === 'advice' || op === 'accept') {
        dismiss()
        open(null)
      }
      if (!messages[error.message] || op === 'refresh') {
        show(null)
        current.current = null
        dismiss()
        open(null)
      }
      announce(op === 'submit' && !messages[error.message] ? '提交回执缺失，请刷新并核对原件。' :
        messages[error.message] || messages.unavailable, true)
    } finally {
      if (requestController === pending.current) {
        pending.current = null
        working(false)
      }
    }
  }
  useEffect(() => {
    const refresh = () => { if (!document.hidden) run('refresh') }
    run('refresh')
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
      clearTimeout(timer.current)
      pending.current?.abort()
      pending.current = null
    }
  }, [])
  const change = next => { tell(null); open(next) }
  return { board, busy, notice, run, dialog, open: change, advice, dismiss }
}

function Days({ board, offset, setDay }) {
  return <nav className="gt-days" aria-label="日程日期">
    {Array.from({ length: boardDays }, (_, i) => {
      const date = new Date(dayKey(midnight(board.now, i)))
      return <button key={i} aria-pressed={offset === i} onClick={() => setDay(i)}>
        <small>{i ? '周' + '日一二三四五六'[date.getUTCDay()] : '今天'}</small>
        <strong>{date.getUTCMonth() + 1}/{date.getUTCDate()}</strong>
      </button>
    })}
  </nav>
}

function Content({ api, navigate }) {
  const { board, busy, notice, run, dialog, open, advice, dismiss } = api
  const [source, filter] = useState('')
  const [group, setGroup] = useState('')
  const [offset, setOffset] = useState(0)
  const [focus, highlight] = useState([])
  const grid = useRef(null)
  const enabled = providers.filter(key => board.sources[key].enabled)
  const active = enabled.includes(source) ? source : ''
  const day = midnight(board.now, offset)
  const view = timeline(board.events, day, board.hours)
  const today = offset ? timeline(board.events, board.now, board.hours) : view
  const impacted = board.events.filter(item => (item.local || item.task) && (item.late ||
    collides(board.events, item, item.key))).map(e => e.task || e.key)
  function setDay(value) { highlight([]); setOffset(value) }
  function locate(event) {
    setOffset(0)
    filter('')
    highlight(event.a ? [event.a, event.b] : [event.key])
    requestAnimationFrame(() => grid.current?.querySelector('.gt-focus')?.scrollIntoView({ block: 'nearest' }))
  }
  function filterGroup(key) {
    filter('')
    setGroup(key)
    requestAnimationFrame(() => grid.current?.querySelector('.gt-tasks')?.scrollIntoView({ block: 'start' }))
  }
  const inspect = task => open({ type: 'readonly', task: task.key })
  const edit = (task, suggested) => open({ type: 'plan', task: task.key, suggested })
  const close = () => dialog?.type === 'review' ? run('cancel', { id: dialog.preview.id }) : open(null)
  const alert = notice && <Notice danger={notice.danger}>{notice.text}</Notice>
  const titles = {
    readonly: '核对待办范围', plan: '个人安排', settings: '来源与工作时间', analysis: '帮我排今天',
    review: dialog?.preview?.kind === 'calendar' ? '核对个人日程' : '核对本人待办',
  }
  const task = board.tasks.find(item => item.key === dialog?.task)
  return <>
    <header className="gt-row gt-between gt-top">
      <div className="gt-row">
        <span className="gt-logo"><Icon size={22}/></span>
        <h1>Get To Work</h1>
        {board.lab && <span className="gt-lab">隔离演练</span>}
      </div>
      <div className="gt-row">
        <button disabled={busy} onClick={() => open({ type: 'settings' })}><Icon name="adjust"/>来源与设置</button>
        <button disabled={busy} onClick={() => run('refresh')}><Icon name="refresh"/>{busy ? '更新中…' : '刷新'}</button>
        {enabled.length > 0 && <button className="gt-primary" disabled={busy || !board.calendarReady}
          onClick={() => open({ type: 'analysis' })}><Icon name="sparkle"/>{advice ? '重新分析' : '帮我排今天'}</button>}
      </div>
    </header>
    <div className="gt-row gt-status">
      <span>{zone()} · {clock(board.now)} {board.lab ? '模拟时间，所有操作仅使用虚构数据' : '已核对'}</span>
      {enabled.map(key => <button key={key} className="gt-plain" onClick={() => open({ type: 'settings' })}>
        <span className={'gt-dot ' + (Object.values(board.sources[key].access).every(s => s === 'ok') ? '' : 'gt-fault')}/>
        {platforms[key].title}</button>)}
    </div>
    {!dialog && alert}
    {enabled.length === 0 ? <Connections {...{ board, run, navigate }}/> : <>
      {enabled.map(key => Object.entries(board.sources[key].access).map(([kind, status]) => status !== 'ok' &&
        <Notice key={key + kind} danger>{platforms[key].title}{kind === 'calendar' ? '日程' : '待办'} · {messages[status]}
          <button className="gt-link" onClick={() => open({ type: 'settings' })}>处理权限</button></Notice>))}
      <Summary {...{ board, today, locate, filterGroup }}/>
      {advice && <Advice key={advice.id} {...{ advice, board, run, edit, dismiss, locate }}/>}
      <div className="gt-row gt-between gt-nav">
        <h2>{offset ? '未来七天' : '今天'} <small>{new Date(day).toLocaleDateString('zh-CN', { timeZone: zone(), month: 'long', day: 'numeric', weekday: 'long' })}</small></h2>
        <div className="gt-filters">{['', ...enabled].map(key => <button key={key} aria-pressed={active === key}
          onClick={() => { filter(key); highlight([]) }}>{key ? platforms[key].title : '全部来源'}</button>)}</div>
      </div>
      <Days {...{ board, offset, setDay }}/>
      {active && <small>仅筛选事项显示。顶部摘要、冲突和空档仍按全部启用来源计算。</small>}
      <div className="gt-grid" ref={grid}>
        <Agenda {...{ board, view, edit, focus }} source={active}/>
        <Tasks {...{ board, edit, inspect, run, group, setGroup, impacted }} source={active}/>
      </div>
      <History board={board}/>
    </>}
    {dialog && <Modal title={titles[dialog.type]} close={close} busy={busy} wide={dialog.type === 'settings'}>
      {alert}
      <fieldset className="gt-form" disabled={busy}>
        {dialog.type === 'settings' && <Connections {...{ board, run, navigate }}/>}
        {dialog.type === 'analysis' && <AnalysisScope {...{ board, run }}/>}
        {dialog.type === 'plan' && task && <Plan {...{ board, task, day, run }} suggested={dialog.suggested}/>}
        {dialog.type === 'readonly' && task && <ReadOnlyTask {...{ board, task, close }}/>}
        {dialog.type === 'review' && <Review {...{ board, run }} preview={dialog.preview} cancel={close}/>}
      </fieldset>
      {busy && <p role="status">正在核对，请稍候…</p>}
    </Modal>}
  </>
}

function Board({ navigate }) {
  const api = useBoard()
  return <div className="gtw-board">
    <style>{styles}</style>
    <div className="gt-content">
      {api.board ? <Content {...{ api, navigate }}/> : <>
        <h1>Get To Work</h1>
        {api.busy ? <p role="status">正在读取日程和待办…</p> : <>
          <Notice danger>{api.notice?.text}</Notice>
          <button onClick={() => api.run('refresh')}>重新读取</button>
        </>}
      </>}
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
  ctx.slots.inject('main', () => {
    const dispose = ctx.slots.register({ name: 'main', key: 'get-to-work' }, () => <Board navigate={navigate}/>)
    const controller = new AbortController()
    if (location.protocol === 'dsh-app:') {
      request('startup', {}, controller.signal).then(({ demo }) => {
        if (demo && !controller.signal.aborted) ctx.layout.selectPanel('get-to-work')
      }).catch(() => {})
    }
    return () => { controller.abort(); dispose() }
  })
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: 'get-to-work', order: 20, label: () => 'Get To Work',
  }, () => <Icon size={20}/>))
}
