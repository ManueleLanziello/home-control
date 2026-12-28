const labels = { power: 'Power', fanSpeed: 'Ventola', light: 'Luce' };
const display = value => ({ true: 'ON', false: 'OFF', level1: '1', level2: '2', off: 'OFF' })[value] ?? String(value);

export function createCiarraCommands({ write, read, confirmed, unavailable, changed, waitMs = 12000, writeMs = 65000, readMs = 27000 }) {
  const queue = [];
  const errors = new Map();
  let active = null;

  function notify() {
    const pending = new Map([active, ...queue].filter(Boolean).map(job => [job.field, job.value]));
    const messages = [...pending].map(([field, value]) => labels[field] + ' ' + display(value) + ' in attesa');
    changed([...messages, ...errors.values()].join(' · '));
  }

  async function drain() {
    if (active) return;
    while (queue.length) {
      active = queue.shift();
      clearTimeout(active.timer);
      const { path, field, value } = active;
      notify();
      try {
        confirmed(await write(path, field, value, AbortSignal.timeout(writeMs)));
      } catch (error) {
        errors.set(field, labels[field] + ' ' + display(value) + ' — ' +
          (error.name === 'TimeoutError' ? 'tempo di conferma scaduto' : error.message));
        if (error.state) confirmed(error.state);
        else {
          try { confirmed(await read(AbortSignal.timeout(readMs))); }
          catch { unavailable(); }
        }
      } finally {
        active = null;
        notify();
      }
    }
  }

  return {
    get busy() { return Boolean(active || queue.length); },
    requested(field) {
      for (let i = queue.length - 1; i >= 0; i--) if (queue[i].field === field) return queue[i].value;
      return active?.field === field ? active.value : undefined;
    },
    submit(path, field, value) {
      const tail = queue.at(-1) ?? active;
      if (tail?.field === field && tail.value === value) return;
      if (queue.at(-1)?.field === field) clearTimeout(queue.pop().timer);
      if (!queue.length && active?.field === field && active.value === value) { notify(); return; }
      errors.delete(field);
      const job = { path, field, value };
      job.timer = setTimeout(() => {
        const index = queue.indexOf(job);
        if (index < 0) return;
        queue.splice(index, 1);
        errors.set(field, labels[field] + ' — richiesta scaduta prima dell’invio');
        notify();
      }, waitMs);
      queue.push(job);
      notify();
      void drain();
    },
  };
}
