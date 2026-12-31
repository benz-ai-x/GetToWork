import React, { useState } from 'react'
import { platforms, providers } from './platforms.js'
import { boardDays, clock, dayKey, inputTime, findSlot, midnight, minute, planningStart, timeRange, zone } from './time.js'
import { dateText, dueText, Icon, Notice, Origin, Tag } from './ui.jsx'

export function Plan({ board, task, run, suggested, day }) {
  const plan = task.plan ?? {}
  const [minutes, duration] = useState(plan.minutes || '')
  const [priority, prioritize] = useState(!!plan.priority)
  const [locked, lock] = useState(!!plan.locked)
  const [date, pick] = useState(dayKey(suggested || plan.start || day))
  const [time, setTime] = useState(suggested || plan.start ? clock(suggested || plan.start) : '')
  const [acceptLate, late] = useState(false)
  const [acceptMissing, missing] = useState(false)
  const start = inputTime(date, time)
  const end = start + Number(minutes) * minute
  const missed = !!task.due && end > task.due
  const from = Math.max(planningStart(board), inputTime(date, '00:00'))
  const slot = board.calendarReady && date && Number(minutes) > 0 &&
    findSlot(board.events.filter(event => event.key !== task.key), from, Number(minutes), task.due, board.hours)
  const save = mode => run('plan', {
    task: task.key, minutes: Number(minutes), priority, start, locked, mode, acceptLate, acceptMissing,
  })
  return <>
    <h3><Tag source={task.source}/>{task.title}</h3>
    <p>{dueText(task, board.now)} · {zone()}</p>
    <Origin revision={board.revision} item={task}/>
    {plan.locked ? <>
      <p>已固定在 {dateText(plan.start, board.now)} {timeRange(plan)}，调整前请先解除固定。</p>
      <button onClick={() => save('unlock')}>解除固定</button>
    </> : <>
      <div className="gt-row">
        <label>预计用时 <input type="number" min="1" max="1440" placeholder="分钟" value={minutes}
          onChange={e => { duration(e.target.value); late(false) }}/> 分钟</label>
        <label><input type="checkbox" checked={priority} onChange={e => prioritize(e.target.checked)}/>优先处理</label>
      </div>
      <div className="gt-row">
        <label>日期<input type="date" min={dayKey(board.now)} max={dayKey(midnight(board.now, boardDays - 1))} value={date}
          onChange={e => { pick(e.target.value); late(false) }}/></label>
        <label>开始<input type="time" value={time} onChange={e => { setTime(e.target.value); late(false) }}/></label>
        {time && minutes && <span>至 {clock(end)}</span>}
      </div>
      {slot ? <button className="gt-link" onClick={() => setTime(clock(slot.start))}>使用最早空档 {timeRange(slot)}</button> :
        <p>{!board.calendarReady ? '日程缺失，暂停推荐时段。' : minutes ? '当天截止前没有足够的连续空档。可以调整日期或协商交期。' : '请先补充预计用时。'}</p>}
      <label><input type="checkbox" checked={locked} onChange={e => lock(e.target.checked)}/>固定这个时段</label>
      {missed && <label className="gt-warn"><input type="checkbox" checked={acceptLate}
        onChange={e => late(e.target.checked)}/>已知会超过截止时间，仍保存本地计划</label>}
      {!board.calendarReady && <label className="gt-warn"><input type="checkbox" checked={acceptMissing}
        onChange={e => missing(e.target.checked)}/>已知日程不完整，仍手动安排</label>}
      <small>只保存在本机 DSH。写入来源日历需要另行确认。</small>
      <div className="gt-row gt-end">
        {plan.start ? <button onClick={() => save('remove')}>撤销安排</button> :
          <button disabled={!minutes} onClick={() => save('estimate')}>只保存用时和优先级</button>}
        <button className="gt-primary" disabled={!minutes || !Number.isFinite(start) || (missed && !acceptLate) ||
          (!board.calendarReady && !acceptMissing)} onClick={() => save('schedule')}>{plan.start ? '保存调整' : '保存个人计划'}</button>
      </div>
    </>}
  </>
}

export function ReadOnlyTask({ board, task, close }) {
  const identity = board.sources[task.source].identity
  return <>
    <h3><Tag source={task.source}/>{task.title}</h3>
    <p>当前账号　{identity.name} {identity.person} · 组织 {identity.org || '请在原端核对'}</p>
    <Notice danger>{task.shared ? '这项待办有多位负责人。' : '责任信息不完整。'}
      无法确认只会影响你本人。请在原平台核对其他参与人的进度并处理。</Notice>
    <Origin revision={board.revision} item={task}/>
    <div className="gt-row gt-end"><button onClick={close}>返回看板</button></div>
  </>
}

export function Review({ preview, board, run, cancel }) {
  const { source, target, kind, identity, shared } = preview
  const event = kind === 'calendar'
  return <>
    {board.lab && <Notice>隔离演练 · 仅修改内存中的模拟记录</Notice>}
    <h3><Tag source={source}/>{preview.title}</h3>
    <dl>
      <dt>目标账号</dt><dd>{platforms[source].title} · {identity.name} {identity.person}</dd>
      <dt>组织</dt><dd>{identity.org || '未返回，请在原平台核对'} · {source === 'wecom' ? '机器人' : '应用'} {identity.authority}</dd>
      <dt>待办原件</dt><dd>{target}</dd>
      {event && <>
        <dt>写入日历</dt><dd>{preview.calendar}</dd>
        <dt>单次日程</dt><dd>{dayKey(preview.start)} {timeRange(preview)} · {zone()}</dd>
        <dt>备注</dt><dd>{preview.description}</dd>
      </>}
      <dt>影响范围</dt><dd>{event ? '仅本人参加，不邀请其他人。按原日历的默认可见性展示。备注中的编号用于回查。' :
        shared ? '仅完成本人部分，保留其他参与人的进度。' : '完成本人负责的原待办，保留已写入的日程。'}</dd>
    </dl>
    {preview.permission === 'verified' && <Notice>上次写入已核对，本次权限和结果仍以原平台为准。</Notice>}
    {preview.permission === 'unknown' && <Notice>平台未提供写权限信息。本次确认后将按原平台结果核对。</Notice>}
    {event && !board.calendarReady && <Notice danger>部分来源不可读，无法排除所有冲突。</Notice>}
    <p>两分钟内有效。确认后会重新核对账号和原件。</p>
    <div className="gt-row gt-end">
      <button onClick={cancel}>取消</button>
      <button className="gt-primary" onClick={() => run('submit', { id: preview.id })}>
        {event ? '确认创建个人日程' : '确认完成本人待办'}
      </button>
    </div>
  </>
}

export function AnalysisScope({ board, run }) {
  const [selection, select] = useState(providers.filter(source => board.sources[source].access.tasks === 'ok'))
  return <>
    <p>选择交给{board.lab ? '模拟模型' : '当前 DSH 默认模型'}分析的待办来源。</p>
    <div className="gt-row">{providers.filter(source => board.sources[source].enabled).map(source =>
      <label key={source}><input type="checkbox" checked={selection.includes(source)}
        disabled={board.sources[source].access.tasks !== 'ok'}
        onChange={e => select(e.target.checked ? [...selection, source] : selection.filter(p => p !== source))}/>
        {platforms[source].title}
      </label>)}</div>
    <p>仅发送候选待办的标题、来源、截止时间、预计分钟、最早可行时间、该空档富余分钟、优先标记、临时序号和当前日期、时间、时区。最多分析 40 项，优先标记和较早到期的事项排在前面。</p>
    <p>所有已知日程和个人安排只在本地扣除占用，包括未选来源。建议最多三条，逐条采纳后才会保存个人计划。</p>
    {!board.calendarReady && <Notice danger>日程缺失，请恢复授权后再分析。</Notice>}
    {!board.tasksReady && <Notice danger>待办未读全，仅对选中且可读的来源提出建议。</Notice>}
    <button className="gt-primary" disabled={!selection.length || !board.calendarReady}
      onClick={() => run('advice', { selection })}><Icon name="sparkle"/>开始分析</button>
  </>
}
