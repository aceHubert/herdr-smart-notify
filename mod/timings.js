// 预设只限制面板的写入选项。手动填写的其他合法时长仍按原值显示。
export const TIMINGS = [
  {
    key: 'away_seconds', label: '离开判定时间', defaultValue: 90,
    help: '「自动」模式从最后一次键鼠操作开始计时。「始终推送」无需等待。',
    example: seconds => '例如，开启「在电脑前时静默」后，你打字时收到的审批请求会先暂存。键鼠连续空闲 ' +
      formatDuration(seconds) + ' 后，仍待审批就可以推送。锁屏可按设置跳过等待。',
    options: [30, 60, 90, 180, 300],
  },
  {
    key: 'min_work_seconds', label: '最短任务时长', defaultValue: 300,
    help: '仅在自动模式下过滤任务完成提醒，不影响等待确认或报错。「始终推送」不限制任务时长。',
    example: seconds => seconds === 0
      ? '已选「不限」。即使任务只跑了几秒，只要插件观察到它从工作中变为完成，也能生成提醒。'
      : '例如，任务运行' + (seconds >= 2 ? ' ' + formatDuration(Math.floor(seconds / 2)) : '不足 ' + formatDuration(seconds)) +
        ' 就结束，不会提醒。运行满 ' + formatDuration(seconds) + ' 再结束，才会生成提醒。',
    options: [0, 10, 30, 60, 180, 300, 600],
  },
  {
    key: 'completion_ttl_seconds', label: '完成提醒有效期', defaultValue: 300,
    help: '自动模式下，未发出的提醒从任务完成时开始计时。能发送时会立即发送。',
    example: seconds => '例如，任务在你操作电脑时完成，提醒被暂存。' + formatDuration(seconds) +
      ' 内离开电脑，仍在排队的未读提醒可补发。超过 ' + formatDuration(seconds) + ' 就不再补发。',
    options: [60, 300, 600, 1800, 3600],
  },
  {
    key: 'attention_ttl_seconds', label: '待处理提醒有效期', defaultValue: 43200,
    help: '从发现任务需要你确认或报告错误时开始计时，决定未发出的提醒能保留多久。',
    example: seconds => '例如，自动模式下有一条审批提醒正在等待推送。' + (seconds === 0
      ? '选「不限」后，即使第二天恢复推送，仍在等待的请求也可以提醒。'
      : '超过 ' + formatDuration(seconds) + ' 才恢复推送，即使仍在等你批准，也不会补发这条提醒。') +
      '开启「取消已解决的提醒」后，已处理的请求会被移除。',
    options: [0, 1800, 3600, 43200, 86400],
  },
];

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  if (seconds === 0) return '不限';
  if (seconds % 3600 === 0) return seconds / 3600 + '小时';
  if (seconds % 60 === 0) return seconds / 60 + '分钟';
  return seconds + '秒';
}

export function withTiming(cfg, key, seconds) {
  const timing = TIMINGS.find(item => item.key === key);
  if (!timing || !timing.options.includes(seconds)) throw Error('请选择有效的时间预设');
  return {...cfg, [key]: seconds};
}
