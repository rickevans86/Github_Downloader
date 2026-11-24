'use strict';

function nextRun(time, now = new Date()) {
  const [hour, minute] = time.split(':').map(Number);
  const next = new Date(now);
  next.setHours(hour, minute, 0, 0);
  if (next <= now) {
    next.setDate(next.getDate() + 1);
    next.setHours(hour, minute, 0, 0);
  }
  return next;
}

function createSchedule(run, canRun, onError) {
  let settings = { enabled: false, time: '02:00' };
  let next;
  let running = false;
  const timer = setInterval(() => {
    const now = new Date();
    if (!next || now < next || running || !canRun()) return;
    next = nextRun(settings.time, now);
    running = true;
    Promise.resolve().then(run).catch(onError).finally(() => { running = false; });
  }, 5000);
  timer.unref();
  return {
    configure(value) {
      settings = value;
      next = settings.enabled ? nextRun(settings.time) : undefined;
    },
    status: () => ({ ...settings, next: next?.toISOString() }),
    close: () => clearInterval(timer)
  };
}

module.exports = { createSchedule, nextRun };
