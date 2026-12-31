import React, { useState } from 'react'
import { canWrite, pendingFor } from './policy.js'
import { platforms } from './platforms.js'
import { byStart, clock, dayKey, dueGroup, minute, timeRange } from './time.js'
import { dateText, dueText, Icon, messages, Notice, Origin, Tag, writeStatus } from './ui.jsx'

export const groups = { overdue: '已逾期', today: '今天到期', later: '以后到期', none: '无截止日期' }

export function Summary({ board, today, locate, filterGroup }) {
  const next = today.events.find(item => !item.local && !item.allDay && item.end > board.now)
  const counts = group => board.tasks.filter(task => dueGroup(task.due, board.now) === group).length
  const conflict = today.conflicts[0]
  return <div className="gt-summary">
    <button onClick={() => locate(next)} disabled={!next}>
      <small><Icon name="clock"/>今日下一场</small>
      <strong>{next ? clock(next.start) + '　' + next.title : board.calendarReady ? '暂无安排' : '待核实'}</strong>
    </button>
    <button onClick={() => locate(conflict)} disabled={!conflict}>
      <small><Icon name="alert"/>今日冲突</small>
      <strong className={conflict ? 'gt-warn' : ''}>{conflict ?
        timeRange(conflict) + (today.conflicts.length > 1 ? ' 等 ' + today.conflicts.length + ' 处' : '') :
        board.calendarReady ? '无冲突' : '待核实'}</strong>
    </button>
    {['overdue', 'today'].map(group => <button key={group} onClick={() => filterGroup(group)}>
      <small>{groups[group]}</small>
      <strong className={counts(group) && group === 'overdue' ? 'gt-red' : ''}>
        {counts(group) || board.tasksReady ? counts(group) + ' 项' : '待核实'}{!board.tasksReady && counts(group) > 0 ? ' +' : ''}
      </strong>
    </button>)}
  </div>
}

export function Advice({ advice, board, run, edit, dismiss, locate }) {
  const [ignored, ignore] = useState([])
  const find = key => board.tasks.find(task => task.key === key)
  const entries = advice.suggestions.filter(entry => find(entry.task) && !ignored.includes(entry.task))
  return <section className="gt-ai gt-stack" aria-label="今日建议">
    <div className="gt-row gt-between">
      <h3><Icon name="sparkle"/>今日建议 · {advice.route.model}</h3>
      <button className="gt-plain" aria-label="收起建议" onClick={dismiss}><Icon name="close"/></button>
    </div>
    <small>{advice.selection.map(source => platforms[source].title).join('、')} · 已核算全部可读日程和固定安排
      {advice.omitted > 0 ? ' · 另有 ' + advice.omitted + ' 项超出分析上限' : ''}</small>
    {entries.map(item => {
      const task = find(item.task)
      const next = board.events.filter(event => event.busy !== false && event.start >= item.end &&
        dayKey(event.start) === dayKey(item.end)).sort(byStart)[0]
      return <div key={item.task} className="gt-suggestion">
        <h3><Tag source={task.source}/>{task.title}　{timeRange(item)}</h3>
        <p>{task.plan.minutes} 分钟 · {dueText(task, board.now)} · {item.reason}</p>
        {next && <p>离<button className="gt-link" onClick={() => locate(next)}>{clock(next.start)} {next.title}</button>
          还有 {(next.start - item.end) / minute} 分钟。{task.due && next.end >= task.due && '等这项安排结束再开始就来不及了。'}</p>}
        <p>推迟风险　{item.risk}</p>
        <div className="gt-row">
          <button className="gt-primary" onClick={() => run('accept', { id: advice.id, task: task.key })}>安排到今天</button>
          <button onClick={() => edit(task, item.start)}>调整</button>
          <button className="gt-plain" onClick={() => ignore([...ignored, item.task])}>忽略</button>
          <details><summary>查看依据</summary><Origin revision={board.revision} item={task}/></details>
        </div>
      </div>
    })}
    {!entries.length && <p>没有更多可以直接安排的建议。</p>}
    {advice.issues.length > 0 && <details open><summary>需补充或协调 · {advice.issues.length}</summary>
      {advice.issues.map(item => {
        const task = find(item.task)
        if (!task) return null
        const explanation = {
          affected: '原计划已过时或发生冲突，请核对后调整。不会自动移动已排时段',
          duration: '请补充预计用时', late: '已逾期，请尽快协调交期', taken: '排入前面的建议后空档不足',
          short: '需连续 ' + task.plan?.minutes + ' 分钟，截止前今天合计 ' + item.total + ' 分钟，最长仅 ' + item.maximum + ' 分钟，请协调时间或交期',
        }
        return <p key={task.key}><Tag source={task.source}/>{task.linked ? task.title : <button className="gt-link" onClick={() => edit(task)}>{task.title}</button>} · {explanation[item.problem]}</p>
      })}
    </details>}
  </section>
}

export function Agenda({ view, board, source, edit, focus }) {
  const matches = item => !source || item.source === source
  const fullDay = view.events.filter(item => item.allDay && matches(item))
  const items = [...view.events.filter(item => !item.allDay && matches(item)),
    ...(board.calendarReady ? view.gaps : [])].sort(byStart)
  const conflict = item => view.conflicts.filter(pair => pair.a === item.key || pair.b === item.key)
  function row(item) {
    if (!item.key) return <div className="gt-gap" key={item.start}>
      <time>{timeRange(item)}</time><span>空档 {Math.floor((item.end - item.start) / minute)} 分钟</span>
    </div>
    const clashes = conflict(item)
    const target = board.tasks.find(task => task.key === (item.local ? item.key : item.task))
    return <details key={item.key} className={'gt-event ' + (item.local ? 'local' : item.source) +
        (focus.includes(item.key) ? ' gt-focus' : '')} open={focus.includes(item.key) || undefined}>
      <summary>
        <time>{item.allDay ? '全天' : (item.before ? '← ' : '') + timeRange(item) + (item.after ? ' →' : '')}</time>
        <div>
          <strong>{item.locked && <Icon name="lock" size={13}/>} {item.title}</strong>
          <div className="gt-row"><Tag source={item.source} local={item.local}/>
            {item.location && <small>{item.location}</small>}
            {item.busy === false && <small>不占时</small>}
            {item.task && !item.reserved && <small>已关联</small>}
            {item.late && <small className="gt-red">晚于截止</small>}
          </div>
          {clashes.map(pair => {
            const other = view.events.find(event => event.key === (pair.a === item.key ? pair.b : pair.a))
            return <div className="gt-conflict" key={other.key}>{timeRange(pair)} 与「{other.title}」重叠</div>
          })}
        </div>
      </summary>
      {item.reserved ? <small>恢复读取后可核对原件。</small> : item.local && target ?
        <button disabled={pendingFor(board, target.key)} onClick={() => edit(target)}>调整个人计划</button> :
        <Origin revision={board.revision} item={item}/>}
    </details>
  }
  return <section className="gt-panel gt-agenda" aria-label="时间轴">
    <header><h2><Icon name="clock" size={18}/>时间轴</h2><small>工作时间 {board.hours.join(' – ')} 时</small></header>
    {!board.calendarReady && <Notice danger>部分日程缺失，暂停显示空档。</Notice>}
    {fullDay.length > 0 && <div className="gt-allday">{fullDay.map(row)}</div>}
    {!items.length && !fullDay.length && <p>该范围暂无可见日程。</p>}
    {items.map(row)}
  </section>
}

export function Tasks({ board, source, group, setGroup, edit, inspect, run, impacted }) {
  const items = board.tasks.filter(item => !source || item.source === source)
  return <section className="gt-panel gt-tasks" aria-label="本人待办">
    <header><h2><Icon name="list" size={18}/>我的待办</h2>
      <select aria-label="截止筛选" value={group} onChange={e => setGroup(e.target.value)}>
        <option value="">全部截止时间</option>
        {Object.entries(groups).map(([key, title]) => <option key={key} value={key}>{title}</option>)}
      </select>
    </header>
    {!board.tasksReady && <Notice danger>待办未读全，仅展示已核实的部分。</Notice>}
    {Object.entries(groups).filter(([key]) => !group || key === group).map(([key, title]) => {
      const rows = items.filter(task => dueGroup(task.due, board.now) === key)
      if (!rows.length && !group) return null
      return <div key={key}>
        <div className={'gt-bucket ' + (key === 'overdue' ? 'gt-red' : '')}>{title}{rows.length ? ' · ' + rows.length : ''}</div>
        {rows.map(task => {
          const plan = task.plan
          const preview = kind => run('preview', { kind, task: task.key })
          const write = board.sources[task.source].write
          const pending = pendingFor(board, task.key)
          return <article key={task.key} className="gt-task" aria-label={task.title}>
            <div className="gt-line">
              <button className="gt-tick" disabled={pending || (task.writable && !canWrite(write.tasks))}
                onClick={() => task.writable ? preview('tasks') : inspect(task)}
                aria-label={(task.writable ? '完成 ' : '核对范围 ') + task.title}
                title={task.writable ? '预览完成本人待办' : '核对待办范围，只读'}>
                <Icon name={task.writable ? 'check' : 'alert'} size={14}/></button>
              <div className="gt-grow">
                <div className="gt-row"><strong>{task.title}</strong>{plan?.priority && <span className="gt-priority">优先</span>}</div>
                <div className="gt-row gt-meta"><Tag source={task.source}/><small>{dueText(task, board.now)}</small>
                  {plan?.minutes && <small>{plan.minutes} 分钟</small>}</div>
                {plan?.start && <p className="gt-when">{task.linked ? '已写入日历' : (plan.locked ? '已固定 ' : '个人计划 ') +
                  dateText(plan.start, board.now) + ' ' + timeRange(plan)}</p>}
                {impacted.includes(task.key) && <p className="gt-warn">计划受影响，请重新核对</p>}
                {!canWrite(write.tasks) && <small>{writeStatus[write.tasks]}，请到来源与设置处理。</small>}
                {plan?.start && !task.linked && !canWrite(write.calendar) && <small>日程{writeStatus[write.calendar]}，请到来源与设置处理。</small>}
                {!task.writable && <small>{messages.unsafe}
                  <button className="gt-link" onClick={() => inspect(task)}>查看影响范围</button></small>}
                {task.shared && task.writable && <small>多人待办 · 仅完成本人部分</small>}
              </div>
              {!task.linked && <button className="gt-link" disabled={pending} onClick={() => edit(task)}>
                {plan?.start ? '调整' : '安排'}</button>}
            </div>
            <div className="gt-row gt-task-more">
              <details><summary>原件</summary><Origin revision={board.revision} item={task}/></details>
              {plan?.start && !task.linked && <button className="gt-link" disabled={pending ||
                !canWrite(write.calendar) || plan.start < board.now}
                onClick={() => preview('calendar')}>写入{platforms[task.source].title}日历</button>}
              {pending && <small className="gt-warn">结果待核对</small>}
            </div>
          </article>
        })}
        {!rows.length && <p>{board.tasksReady ? '没有符合条件的待办。' : '范围不完整，待核实。'}</p>}
      </div>
    })}
    {!items.length && !group && board.tasksReady && <p>没有未完成的本人待办。</p>}
  </section>
}

export function History({ board }) {
  if (!board.jobs.length) return null
  const outstanding = board.jobs.filter(job => ['uncertain', 'failed'].includes(job.status) || job.missing || job.moved).length
  return <details className="gt-history" open={outstanding > 0}>
    <summary>写入记录 · {board.jobs.length} {outstanding > 0 && ' · ' + outstanding + ' 项需关注'}</summary>
    {board.jobs.map(job => <p key={job.key}>
      <Tag source={job.source}/> {job.kind === 'calendar' ? '个人日程' : '本人待办'} · {job.eventId || job.target} · {
        job.status === 'reopened' ? '原待办已重新打开' : job.status === 'cancelled' ? '原日程已取消' :
        job.status === 'verified' ? job.missing ? '原日程暂无法核对，请到原端检查' :
          job.moved ? '已关联，原端时间与提交时不同，请核对' : '已核对' : job.status === 'failed' ? '提交失败，' + messages[job.error] :
          '结果待核对，请刷新看板回查原件，切勿重复写入。'}
    </p>)}
  </details>
}
