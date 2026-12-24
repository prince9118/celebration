export function getZonedDateParts(date, timeZone) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  const parts = Object.fromEntries(
    formatter.formatToParts(date).map((part) => [part.type, part.value])
  );

  const hour = parts.hour === '24' ? '00' : parts.hour;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    time: `${hour}:${parts.minute}`,
  };
}

export function shouldTriggerSchedule(now, config) {
  const local = getZonedDateParts(now, config.timezone);
  const isTargetDate = local.month === config.sendMonth && local.day === config.sendDay;
  const isAtOrAfterTime = local.time >= config.sendTime;
  return {
    shouldRun: isTargetDate && isAtOrAfterTime,
    local,
  };
}

export function createScheduler({ config, campaignRunner, store, logger = console }) {
  let timer = null;
  const completedYears = new Set();

  async function tick(now = new Date()) {
    const { shouldRun, local } = shouldTriggerSchedule(now, config);
    if (!shouldRun) return { triggered: false, local };

    if (completedYears.has(local.year)) {
      return { triggered: false, local, reason: 'already-checked-this-year' };
    }

    const active = store.getActiveSubscribers();
    const deliveryMap = store.getYearDeliveryMap(local.year);
    const hasPending = active.some((sub) => deliveryMap[sub.email]?.status !== 'sent');

    if (!hasPending) {
      if (config.mailMode !== 'dry-run') {
        completedYears.add(local.year);
      }
      return { triggered: false, local, reason: 'no-pending-recipients' };
    }

    logger.log?.(
      `[scheduler] Triggering ${config.sendMonth}/${config.sendDay} campaign for ${local.year} (${local.time} ${config.timezone})`
    );
    const result = await campaignRunner.run({ year: local.year });
    if (result.failed === 0 && !result.skipped && config.mailMode !== 'dry-run') {
      completedYears.add(local.year);
    }
    return { triggered: true, local, result };
  }

  return {
    tick,
    start() {
      if (timer) return;
      const intervalMs = Math.max(5, config.schedulerPollSeconds) * 1000;
      logger.log?.(
        `[scheduler] Watching for ${String(config.sendMonth).padStart(2, '0')}-${String(config.sendDay).padStart(2, '0')} ${config.sendTime} (${config.timezone}) every ${config.schedulerPollSeconds}s [mode=${config.mailMode}]`
      );
      tick().catch((err) => logger.error?.('[scheduler] tick error:', err));
      timer = setInterval(() => {
        tick().catch((err) => logger.error?.('[scheduler] tick error:', err));
      }, intervalMs);
      timer.unref?.();
    },
    stop() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },
  };
}
