import React, { useState } from 'react'
import { platforms, providers } from './platforms.js'
import { zone } from './time.js'
import { Icon, messages, Notice, request, Tag, writeStatus } from './ui.jsx'

const phases = {
  missing: '未安装', inactive: '未启用', checking: '检查中', disconnected: '待授权',
  connecting: '授权中', connected: '已连接', unknown: '待核对',
}
const names = { calendar: '日程', tasks: '待办' }

function Account({ source, board, run, navigate }) {
  const info = board.sources[source]
  const [identity, identify] = useState(null)
  const [orgConfirmed, confirmOrg] = useState(false)
  const [checks, results] = useState({})
  const [checking, wait] = useState('')
  const [error, fail] = useState('')
  const user = identity || info.identity
  const { title, bundle } = platforms[source]
  const missing = info.phase === 'missing'
  const available = info.phase === 'connected'
  async function check(kind) {
    wait(kind)
    fail('')
    try {
      if (kind === 'identify') {
        results({})
        confirmOrg(false)
        identify(await request('identify', { source }))
      } else {
        const result = await request('probe', { source, kind, token: identity.token, orgConfirmed })
        results(last => ({ ...last, [kind]: result }))
      }
    } catch (e) {
      results({})
      identify(null)
      fail(messages[e.message] || messages.unavailable)
    } finally { wait('') }
  }
  return <section className="gt-account" aria-label={title}>
    <div className="gt-row gt-between">
      <h3><Tag source={source}/>{title} · <span>{phases[info.phase]}</span></h3>
      {!board.lab && <button onClick={() => navigate(missing ? null : bundle)}>{missing ? '打开插件管理' : '管理连接'}</button>}
    </div>
    {!available ? <p>{missing ? '请在插件管理中安装 ' + bundle : '请核对授权后刷新。'}</p> : <>
      <div className="gt-row gt-between">
        <span>{user ? <>{user.name} {user.person} · 组织 {user.org || '未返回，请在原平台核对'} · {source === 'feishu' ? '应用' : '机器人'} {user.authority}</>
          : '请先核对本人和组织。'}</span>
        <button disabled={!!checking} onClick={() => check('identify')}>{checking === 'identify' ? '核对中…' : '核对身份'}</button>
      </div>
      {identity && !identity.org && <label><input type="checkbox" checked={orgConfirmed}
        onChange={event => confirmOrg(event.target.checked)}/>我已在原客户端核对所属组织和当前身份</label>}
      <Notice danger>{error}</Notice>
      {(identity || info.enabled) && Object.entries(names).map(([kind, label]) => {
        const time = checks[kind]?.checkedAt || (!identity && info.last?.[kind])
        const result = checks[kind]?.state || (!identity && info.access[kind])
        return <div className="gt-row gt-between" key={kind}>
          <span>{label}　{messages[result] || '待试读'} · {identity ? '写权限待核实' : writeStatus[info.write[kind]]} {time && <small>{checks[kind] ? '检查' : '上次成功'} {new Date(time).toLocaleString('zh-CN', { timeZone: zone() })}</small>}</span>
          {identity && <button disabled={!!checking || (!identity.org && !orgConfirmed)} onClick={() => check(kind)}>{checking === kind ? '试读中…' : '试读' + label}</button>}
        </div>
      })}
      <small>{source === 'wecom' ? '日程和机器人可见的本人待办。授权过期请前往企微机器人授权管理续期。' :
        '本人负责的任务和选中日历。缺少权限请在飞书插件中补充授权。'}</small>
      {info.enabled && !identity && <small>上次核对只说明历史结果。每次提交都需确认并回查。若写入被拒，请补充授权后重新核对并确认账号。</small>}
      {identity && <button className="gt-primary" disabled={!!checking || (!identity.org && !orgConfirmed)}
        onClick={async () => {
          const result = await run('enable', { source, token: identity.token, orgConfirmed })
          if (result) { identify(null); results({}) }
        }}>确认此账号并读取看板</button>}
    </>}
    {info.enabled && <button onClick={() => run('disable', { source })}>暂停此来源</button>}
  </section>
}

function CalendarSelection({ calendars, run }) {
  return <fieldset className="gt-group"><legend>飞书日历范围</legend>
    <div className="gt-row">{calendars.map(cal => <label key={cal.id}>
      <input type="checkbox" checked={cal.selected} disabled={cal.primary} onChange={() => run('calendars', {
        ids: calendars.filter(c => !c.primary && (c.id === cal.id ? !c.selected : c.selected)).map(c => c.id),
      })}/>{cal.name}{cal.primary && '（主日历）'}
    </label>)}</div>
    <button onClick={() => run('calendars', { ids: [] })}>仅用主日历</button>
  </fieldset>
}

const flags = { moved: '客户沟通提前半小时', missing: '企微日程过期', offline: '模型不可用', lost: '写入回执丢失', denied: '拒绝写入' }
export function Connections({ board, run, navigate }) {
  const [hours, setHours] = useState(board.hours)
  const calendars = board.sources.feishu.calendars
  return <div className="gt-stack">
    <p>确认身份后，打开看板会读取今天至未来七天的日程，以及本人未完成的待办。每次外部操作都需要单独确认。</p>
    {providers.map(source => <Account key={source + board.sources[source].phase} {...{ source, board, run, navigate }}/>)}
    {calendars.length > 0 && <CalendarSelection {...{ calendars, run }}/>}
    <div className="gt-row">
      <label>工作时间 <input type="number" min="0" max="23" value={hours[0]}
        onChange={event => setHours([Number(event.target.value), hours[1]])}/></label>
      <label>至 <input type="number" min="1" max="24" value={hours[1]}
        onChange={event => setHours([hours[0], Number(event.target.value)])}/></label>
      <button onClick={() => run('hours', { start: hours[0], end: hours[1] })}>保存时段</button>
    </div>
    {board.lab && <fieldset className="gt-group"><legend>隔离演练 · 模拟变化</legend>
      <div className="gt-row">{Object.entries(flags).map(([name, label]) =>
        <label key={name}><input type="checkbox" checked={board.flags[name]} onChange={() => run('demo', { name })}/>{label}</label>)}</div>
    </fieldset>}
    <button onClick={() => run('refresh')}><Icon name="refresh"/>刷新连接与权限</button>
  </div>
}
