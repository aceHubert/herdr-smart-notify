import { div, svg } from 'gpui-kit';
import { Button, Input, Switch, h_flex, v_flex } from 'gpui-base';
import { settings, theme } from 'herdr';
import { TIMINGS, formatDuration } from './timings.js';
import { HERDR_SHORTCUT, HISTORY_TTL_MS, ruleEnabled } from './policy.js';

const MODES = [
  ['auto', '自动', 'refresh-cw', '根据空闲时间和锁屏状态决定是否推送'],
  ['desktop', '静默', 'bell-off', '无论是否离开或锁屏，都暂停推送，继续监听任务状态'],
  ['mobile', '始终推送', 'bell-ring', '不受在席状态、任务时长和提醒有效期限制，推送已开启的事件'],
];
const EVENTS = [
  ['blocked', '需要处理时通知'],
  ['done', '任务完成时通知'],
  ['error', '收到错误报告时通知'],
];
const RULES = [
  {
    key: 'suppress_while_at_desk', name: '在电脑前时静默', autoOnly: true,
    help: '开启后，你操作电脑时先暂存提醒，离开后再推送仍有效的提醒。关闭后，在电脑前也可收到通知。',
    example: cfg => '例如，打字时任务请求审批。开启后，键鼠空闲满 ' +
      formatDuration(cfg.away_seconds ?? 90) + ' 仍未处理，就可以推送。' +
      (ruleEnabled(cfg, 'notify_when_locked') ? '锁屏可提前推送。' : ''),
  },
  {
    key: 'cancel_resolved', name: '取消已解决的提醒',
    help: '适用于所有模式。只取消还没发出的待处理或错误提醒，不会撤回手机已收到的通知。',
    example: () => '例如，静默期间你已批准命令，任务恢复运行。开启后不再补发这条审批提醒，关闭后仍可能补发。',
  },
  {
    key: 'notify_when_locked', name: '锁屏时立即通知', autoOnly: true,
    help: '开启后，锁屏就可以推送符合规则的提醒，不必等到离开判定时间。锁屏本身不会产生通知。',
    example: cfg => ruleEnabled(cfg, 'suppress_while_at_desk')
      ? '例如，任务正等你确认时锁屏。关闭此项后，要等键鼠空闲满 ' +
        formatDuration(cfg.away_seconds ?? 90) + '，才会推送仍有效的提醒。'
      : '你已关闭「在电脑前时静默」。能正常检测键鼠活动时，即使不锁屏，也允许推送。',
  },
  {
    key: 'notify_remote', name: '通知远程终端',
    help: '适用于所有模式。开启后，通过 SSH 连接的远程终端也会由本机推送通知。',
    example: () => '如果远程机器已运行独立网关，建议保持关闭，仅由本机推送本机终端，避免重复提醒。',
  },
];
const STATE_LABELS = { Loading: '加载中', Active: '监听中', Standby: '待机中', Paused: '已暂停' };
const KIND_LABELS = { blocked: '需要处理', error: '发生错误', done: '任务完成', test: '跳转测试' };

function formatTime(ms) {
  const d = new Date(ms);
  const pad = n => String(n).padStart(2, '0');
  return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

function palette() {
  const t = theme();
  return settings().dark ? {
    surface: '#151719', border: '#303234', text: '#ffffff', muted: '#aeaeae',
    tile: '#272b2f', selected: '#2b463a', hover: '#343a3f', green: '#80efad',
    badge: '#123023', active: '#00c65c', blue: '#61a5ff', yellow: '#facb16',
    red: '#ff7b72', redBg: '#3b1d22', off: '#52565b',
  } : {
    surface: t.surface, border: t.border, text: t.foreground, muted: t.muted,
    tile: t.raised, selected: '#c9eedb', hover: t.hover, green: '#147549',
    badge: '#def5e8', active: '#107343', blue: '#1964c5', yellow: '#926400',
    red: '#cf222e', redBg: '#ffebe9', off: '#878c92',
  };
}

function icon(name, size, color) {
  return svg('mods/smart-notify/icons/' + name + '.svg').size(size).flex_none().text_color(color);
}

function phoneHelp(c) {
  const steps = [
    '在 iPhone 上允许 Bark 发送通知，复制设备链接，粘贴到下方并保存密钥。',
    '如需点按跳转，在「快捷指令」中新建 Herdr，添加「打开 App」并选择 Herdr，先手动运行一次。',
    '开启「点按通知打开 Herdr」，点「发送测试通知」，再点按手机收到的通知。',
  ];
  return v_flex().w_full().flex_none().gap(7).p(10).rounded(8).bg(c.tile)
    .text_size(12).line_height('18px')
    .children(steps.map((text, i) => h_flex().w_full().items_start().gap(7)
      .child(div().flex_none().text_color(c.green).child(String(i + 1)))
      .child(div().flex_1().min_w(0).whitespace_normal().child(text))));
}

const line = c => div().h(1).w_full().flex_none().bg(c.border);
const row = height => h_flex().w_full().h(height).flex_none().items_center().justify_between();
const heading = name => div().text_size(13).font_semibold().child(name);

function helpButton(c, id, title, expanded, toggle) {
  return Button.new(id).size(22).flex().items_center().justify_center()
    .cursor_pointer().rounded(6).hover(s => s.bg(c.hover)).selected(!!expanded)
    .accessibility_label(title + '说明').tooltip((expanded ? '收起' : '查看') + title + '说明')
    .on_click((_event, cx) => { toggle(); cx.notify(); })
    .child(icon('info', 14, expanded ? c.green : c.muted));
}

function ruleHelp(rule, mode, cfg, c) {
  const scope = {
    auto: '当前为「自动」，此设置生效。状态页选「静默」会一直暂停推送，选「始终推送」会忽略此设置。',
    desktop: '当前为「静默」，离开或锁屏都不会推送。此设置只在「自动」模式下生效。',
    mobile: '当前为「始终推送」，即使在电脑前也允许推送。此设置只在「自动」模式下生效。',
  };
  return v_flex().w_full().flex_none().gap(4).p(9).mb(5).rounded(7).bg(c.tile)
    .text_size(12).line_height('18px')
    .when(!!rule.autoOnly, box => box.child(div().whitespace_normal().text_color(c.green).child(scope[mode])))
    .child(div().whitespace_normal().child(rule.help))
    .child(div().whitespace_normal().text_color(c.muted).child(rule.example(cfg)));
}

function timeOptions(view, timing, ui) {
  const { c, cfg, compact, disabled } = ui;
  const { key, label, defaultValue, options } = timing;
  const value = view.cfg ? cfg[key] ?? defaultValue : null;
  const custom = value !== null && !options.includes(value);
  const expanded = view.timingHelpKey === key;
  // 窄边栏把七项预设分成两行，保留时间单位和完整点击区域。
  const groups = compact && options.length > 5 ? [options.slice(0, 4), options.slice(4)] : [options];
  return v_flex().w_full().gap(5).flex_none()
    .child(row(22).child(h_flex().items_center().gap(2)
      .child(ui.label(label))
      .child(helpButton(c, 'info-' + key, label, expanded,
        () => { view.timingHelpKey = expanded ? null : key; })))
      .child(div().text_size(12).text_color(c.green).child((custom ? '自定义 · ' : '') + formatDuration(value))))
    .when(expanded, el => el.child(v_flex().w_full().flex_none().gap(4).p(9).rounded(7)
      .bg(c.tile).text_size(12).line_height('18px')
      .child(div().whitespace_normal().child(timing.help))
      .when(value !== null, box => box.child(div().whitespace_normal().text_color(c.muted)
        .child(timing.example(value))))))
    .children(groups.map(group => h_flex().w_full().gap(4).children(group.map(seconds => {
      const selected = value === seconds;
      const text = formatDuration(seconds);
      return Button.new('time-' + key + '-' + seconds).flex().flex_1().min_w(0).h(28)
        .items_center().justify_center().rounded(6).cursor_pointer().text_size(group.length > 5 ? 11 : 12)
        .bg(selected ? c.selected : c.tile).text_color(selected ? c.green : c.text)
        .selected(selected).disabled(disabled).accessibility_label(label + '，' + text)
        .when(!selected, el => el.hover(s => s.bg(c.hover)))
        .on_click((_event, cx) => { if (!selected) view.setTiming(key, seconds, cx); })
        .child(text);
    }))));
}

function statusPage(view, ui) {
  const { c, cfg, compact, label, disabled, provider } = ui;
  const providerHint = view.configured ? '通过 ' + provider + ' 发送通知' : '请在配置页设置 ' + provider;
  const detail = (name, value, color = c.text, size = 14) => row(31)
    .child(label(name)).child(div().text_size(compact ? 13 : size).text_color(color).child(value));
  const metric = (name, value, color) => v_flex().flex_1().min_w(0).gap(4)
    .child(label(name)).child(div().font_family('Helvetica Neue').text_color(color).text_size(23).font_weight(700).child(String(value)));

  const modes = MODES.map(([id, name, symbol, hint]) => {
    const selected = view.mode === id;
    return Button.new('mode-' + id).flex().flex_col().flex_1().min_w(0).h(58)
      .items_center().justify_center().gap(7).rounded(8).cursor_pointer()
      .bg(selected ? c.selected : c.tile).text_color(c.text).text_size(compact ? 13 : 14)
      .selected(selected).accessibility_label(name).tooltip(hint).disabled(disabled)
      .when(!selected, el => el.hover(s => s.bg(c.hover)))
      .on_click((_event, cx) => view.setMode(id, cx))
      .child(icon(symbol, 16, c.text)).child(name);
  });

  return v_flex().w_full().flex_none().pt(14)
    .child(h_flex().gap(8).w_full().children(modes))
    .child(div().h(7))
    .child(detail('当前状态', view.presenceLabel, c.green, 13))
    .when(view.mode === 'auto', el => el.children(TIMINGS.map(({key, label, defaultValue}) =>
      detail(label, formatDuration(view.cfg ? cfg[key] ?? defaultValue : null)))))
    .child(detail('推送服务', view.cfg ? provider : '—').id('provider').tooltip(providerHint))
    .child(div().h(10)).child(line(c))
    .child(h_flex().w_full().h(78).gap(10).items_center()
      .child(metric('工作中', view.working, c.blue))
      .child(metric('待处理', view.blocked, c.yellow))
      .child(metric('待推送', view.pending, c.text)));
}

function historySection(view, ui) {
  const { c, compact, label } = ui;
  const now = Date.now();
  const history = (view.history ?? []).filter(item => typeof item?.at !== 'number' || now - item.at <= HISTORY_TTL_MS);
  const badgeStyle = status => status === 'sent'
    ? {text: '成功', color: c.green, bg: c.badge}
    : status === 'failed'
      ? {text: '失败', color: c.red, bg: c.redBg}
      : {text: '忽略', color: c.muted, bg: c.surface};
  const historyRows = history.map(item => {
    const b = badgeStyle(item.status);
    const kind = KIND_LABELS[item.kind] ?? item.kind;
    const summary = item.reason ? kind + ' · ' + item.reason : kind;
    return v_flex().w_full().flex_none().gap(3).px(9).py(7).rounded(8).bg(c.tile)
      .child(h_flex().w_full().items_center().justify_between().gap(6)
        .child(div().flex_1().min_w(0).text_size(12).text_color(c.text).child(summary))
        .child(h_flex().flex_none().h(18).px(6).rounded(9).items_center()
          .bg(b.bg).text_color(b.color).text_size(11).font_semibold().child(b.text)))
      .child(h_flex().w_full().items_center().justify_between().gap(6)
        .child(div().flex_1().min_w(0).text_size(11).text_color(c.muted).child(item.name + ' · ' + item.address))
        .child(div().flex_none().text_size(11).text_color(c.muted).child(formatTime(item.at))));
  });
  return v_flex().w_full().flex_none().px(compact ? 2 : 4).pb(8).gap(6)
    .child(row(22).child(heading('最近推送')).child(label('24h · ' + history.length + ' / 10')))
    .when(history.length === 0, el => el.child(div().py(6).text_size(12).text_color(c.muted).child('24 小时内暂无推送记录')))
    .when(history.length > 0, el => el.children(historyRows));
}

function settingsPage(view, ui) {
  const { c, cfg, compact, label, disabled, provider } = ui;
  const shortcut = cfg.bark_url === HERDR_SHORTCUT;
  const ruleSize = compact ? 12 : 13;
  const switchRow = (key, name, enabled, onChange, rule) => {
    const expanded = view.ruleHelpKey === key;
    const control = Switch.new('rule-' + key).flex().items_center().flex_1().h_full()
      .accessibility_label(name).checked(enabled).disabled(disabled)
      .on_change(onChange)
      .when(!rule, el => el.justify_between().child(div().text_size(ruleSize).child(name)))
      .when(!!rule, el => el.justify_end())
      .when(!!rule, el => el.child(div().mr(8).text_size(11).text_color(c.muted)
        .child(rule.autoOnly ? '仅自动模式' : '所有模式')))
      .child(h_flex().flex_none().w(36).h(20).p(2).rounded(10).items_center()
        .bg(enabled ? '#27865d' : c.off)
        .when(enabled, el => el.justify_end())
        .child(div().size(16).rounded(8).bg('#ffffff')));
    // 说明按钮与开关并列，查看说明不会触发设置写入。
    const item = row(32).id('row-' + key).rounded(5).cursor_pointer().hover(s => s.bg(c.tile))
      .when(!!rule, el => el
        .child(Button.new('label-' + key).flex().h_full().items_center().text_size(ruleSize)
          .disabled(disabled).on_click((_event, cx) => onChange(!enabled, cx)).child(name))
        .child(helpButton(c, 'info-' + key, name, expanded,
          () => { view.ruleHelpKey = expanded ? null : key; })))
      .child(control);
    if (!rule) return item;
    return v_flex().w_full().flex_none().child(item)
      .when(expanded, box => box.child(ruleHelp(rule, view.mode, cfg, c)));
  };
  const events = EVENTS.map(([key, name]) => switchRow(key, name, ruleEnabled(cfg, key),
    (checked, cx) => view.setRule(key, checked, cx)));
  const rules = RULES.map(rule => switchRow(rule.key, rule.name, ruleEnabled(cfg, rule.key),
    (checked, cx) => view.setRule(rule.key, checked, cx), rule));

  return v_flex().w_full().flex_none().py(12).gap(10)
    .child(v_flex().w_full().flex_none()
      .child(row(28).mb(4)
        .child(heading('通知事件'))
        .child(Button.new('open-config').h(28).px(9).flex().items_center().rounded(6).bg(c.tile)
          .hover(s => s.bg(c.hover)).cursor_pointer().text_size(12).child('打开配置文件')
          .on_click((_event, cx) => view.openConfig(cx))))
      .children(events))
    .child(line(c))
    .child(v_flex().w_full().flex_none()
      .child(div().mb(4).child(heading('推送规则')))
      .children(rules))
    .child(line(c))
    .child(heading('时间设置'))
    .children(TIMINGS.map(timing => timeOptions(view, timing, ui)))
    .child(line(c))
    .child(row(28)
      .child(h_flex().items_center().gap(3).child(heading('手机设置'))
        .when(provider === 'Bark', el => el.child(helpButton(c, 'phone-info', '手机设置', view.showPhoneHelp,
          () => { view.showPhoneHelp = !view.showPhoneHelp; }))))
      .child(div().text_size(12).text_color(view.configured && view.cfg ? c.green : c.muted)
        .child(!view.cfg ? '请检查配置' : provider + (view.configured ? ' 已配置' : ' 未配置'))))
    .when(provider === 'Bark' && !!view.showPhoneHelp, box => box.child(phoneHelp(c)))
    .when(provider === 'Bark' && !!view.cfg, box => box
      .child(row(34).gap(8)
        .child(Input.new(view.keyInput).flex_1().min_w(0).h(34).px(8).rounded(7)
          .bg(c.tile).border(1).border_color(c.border).text_color(c.text).text_size(12)
          .accessibility_label('Bark 设备密钥'))
        .child(Button.new('save-key').flex().items_center().h(34).px(10).rounded(7)
          .bg(c.selected).text_color(c.green).text_size(13).cursor_pointer().disabled(disabled)
          .on_click((_event, cx) => view.saveKey(cx)).child('保存密钥')))
      .when(!!view.keyMessage, box => box.child(label(view.keyMessage)))
      .child(switchRow('herdr-shortcut', '点按通知打开 Herdr', shortcut,
        (checked, cx) => view.setShortcut(checked, cx)))
      .when(!view.showPhoneHelp, box => box.child(label('需在 iPhone 上创建名为 Herdr 的快捷指令')))
      .when(shortcut, box => box.child(Button.new('test-shortcut').h(32).w_full().flex()
        .items_center().justify_center().rounded(7).bg(c.tile).text_color(c.text).text_size(13)
        .cursor_pointer().hover(s => s.bg(c.hover)).disabled(disabled || !view.configured)
        .on_click((_event, cx) => view.testShortcut(cx))
        .child(!view.configured ? '请先保存 Bark 密钥' : view.testing ? '正在发送…' : '发送测试通知'))
        .when(!!view.testMessage, box => box.child(label(view.testMessage)))));
}

export function panel(view) {
  const c = palette();
  const cfg = view.cfg ?? {};
  const compact = view.width < 332;
  const label = text => div().text_size(12).text_color(c.muted).child(text);
  const ui = {c, cfg, compact, label, disabled: !view.cfg || view.saving || !!view.testing,
    provider: cfg.provider === 'ntfy' ? 'ntfy' : 'Bark'};
  const active = view.state === 'Active';
  const stateText = STATE_LABELS[view.state] ?? view.state;
  const dotColor = active ? c.active : view.state === 'Paused' ? c.yellow : c.muted;
  const header = row(44)
    .child(h_flex().items_center().gap(8)
      .child(icon('bell-ring', 19, c.green))
      .child(div().font_family('Helvetica Neue').font_bold().text_size(15).child('Smart Notify')))
    .child(h_flex().id('status-dot').relative().size(22).items_center().justify_center().rounded(11)
      .tooltip(stateText).accessibility_label(stateText)
      .when(active, el => el.child(div().id('status-dot-halo').absolute().size(16).rounded(8).bg(c.active)
        .loop('opacity', {from: 0.1, to: 0.35, period: 2000, easing: 'ease-in-out'})))
      .child(div().id('status-dot-core').size(8).rounded(4).bg(dotColor)
        .when(active, el => el.loop('opacity', {from: 0.7, to: 1, period: 2000, easing: 'ease-in-out'}))));

  const tab = (settings, name, symbol) => {
    const selected = view.showSettings === settings;
    const color = selected ? c.green : c.muted;
    return Button.new(settings ? 'settings' : 'status').flex().flex_1().h(30).gap(6)
      .rounded(6).items_center().justify_center().cursor_pointer().text_size(13).text_color(color)
      .selected(selected).accessibility_label(name)
      .when(selected, el => el.bg(c.selected).font_semibold())
      .when(!selected, el => el.hover(s => s.bg(c.hover)))
      .on_click((_event, cx) => view.selectPage(settings, cx))
      .child(icon(symbol, 15, color)).child(name);
  };

  const card = body => v_flex().w_full().px(compact ? 9 : 12).pb(6)
    .border(1).border_color(c.border).rounded(16)
    .child(header)
    .child(h_flex().w_full().flex_none().rounded(8).bg(c.tile).p(3).gap(3)
      .child(tab(false, '状态', 'activity')).child(tab(true, '配置', 'settings')))
    .when(!!view.warning, el => el.child(div().py(6).text_size(12).text_color(c.yellow).child(view.warning)))
    .child(body);

  // 配置页保持单卡片内部滚动；状态页把「最近推送」放在主卡片之外，整体可滚动。
  return v_flex().id('notify-panel').size_full().min_h(0).bg(c.surface)
    .font_family('PingFang SC').font_normal().text_color(c.text)
    .on_size_change(({width}, cx) => {
      if ((view.width < 332) !== (width < 332)) { view.width = width; cx.notify(); }
    })
    .when(view.showSettings, el => el.child(card(v_flex().id('settings-scroll')
      .w_full().min_h(0).overflow_y_scroll().child(settingsPage(view, ui))).min_h(0).max_h_full()))
    .when(!view.showSettings, el => el.child(v_flex().id('status-scroll')
      .w_full().flex_1().min_h(0).overflow_y_scroll().gap(12)
      .child(card(statusPage(view, ui)).flex_none())
      .child(historySection(view, ui))));
}
