const serviceOfficerId = name => name.split(' ').slice(1).join(' ');
const serviceDayKey = (month, day) => `${month}-${String(day).padStart(2, '0')}`;

function generateServiceDraft(month, officers, schedules, absences, rules) {
  const [year, monthNumber] = month.split('-').map(Number);
  const dayCount = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const fixed = new Map();
  const blocked = Array.from({length: dayCount}, (_, index) =>
    new Set(Object.keys(absences[month] || {}).filter(id => absences[month][id].includes(index + 1))));
  const historical = officers.map(() => [0, 0]);
  const ids = officers.map(serviceOfficerId);
  const dayKinds = Array.from({length: dayCount}, (_, index) => {
    const recorded = schedules[month]?.days[index]?.[0];
    if (recorded) return recorded[1] === 'Sobreaviso' ? 1 : 0;
    const weekday = new Date(Date.UTC(year, monthNumber - 1, index + 1)).getUTCDay();
    return Number(weekday === 0 || weekday === 6);
  });

  function officerAt(shifts) {
    return ids.indexOf(serviceOfficerId(shifts?.find(shift => shift[2])?.[2] || ''));
  }
  for (const [key, schedule] of Object.entries(schedules)) {
    if (key >= month) continue;
    for (const shifts of schedule.days) {
      const officer = officerAt(shifts);
      if (officer >= 0) historical[officer][Number(shifts[0][1] === 'Sobreaviso')]++;
    }
  }

  for (const rule of rules) {
    const end = rule.end || rule.start;
    if (!rule.start.startsWith(month + '-') || !end.startsWith(month + '-') || end < rule.start) {
      throw new Error('Use datas do mês selecionado e confira a ordem do período.');
    }
    const firstDay = Number(rule.start.slice(-2)), lastDay = Number(end.slice(-2));
    if (firstDay < 1 || lastDay > dayCount) throw new Error('Há uma data inválida no mês selecionado.');
    for (let day = firstDay; day <= lastDay; day++) {
      if (rule.type === 'standby') {
        dayKinds[day - 1] = 1;
      } else if (rule.type === 'unavailable') {
        blocked[day - 1].add(rule.officer);
      } else {
        const officer = ids.indexOf(rule.officer);
        if (officer < 0) throw new Error('Uma designação fixa usa um oficial fora da equipe selecionada.');
        if (fixed.has(day) && fixed.get(day) !== officer) {
          throw new Error(`Há duas designações fixas para o dia ${day}.`);
        }
        fixed.set(day, officer);
      }
    }
  }

  const adjacentMonth = offset => new Date(Date.UTC(year, monthNumber - 1 + offset, 1)).toISOString().slice(0, 7);
  const previousOfficer = officerAt(schedules[adjacentMonth(-1)]?.days.at(-1));
  const nextOfficer = officerAt(schedules[adjacentMonth(1)]?.days[0]);
  // Com início às 7h e descanso mínimo de 24h, o mesmo oficial
  // não pode iniciar dois serviços em datas consecutivas.
  const candidates = dayKinds.map((_, index) => ids.flatMap((id, officer) => {
    if (blocked[index].has(id) || (fixed.has(index + 1) && fixed.get(index + 1) !== officer)) return [];
    if ((index === 0 && officer === previousOfficer) || (index === dayCount - 1 && officer === nextOfficer)) return [];
    return [officer];
  }));
  for (let index = candidates.length - 1; index >= 0; index--) {
    if (index + 1 < candidates.length) {
      candidates[index] = candidates[index].filter(officer => candidates[index + 1].some(next => next !== officer));
    }
    if (!candidates[index].length) {
      throw new Error(`Sem oficial elegível para o dia ${index + 1}. Confira impedimentos, designações fixas e descanso.`);
    }
  }

  const squareSum = values => values.reduce((sum, n) => sum + n * n, 0);
  function score(counts) {
    const current = counts.map(([day, standby]) => day + standby);
    const totals = counts.map(([day, standby], index) =>
      [day + historical[index][0], standby + historical[index][1]]);
    return [
      squareSum(totals.map(([day, standby]) => day + standby)),
      squareSum(totals.map(([, standby]) => standby)),
      squareSum(totals.map(([day]) => day)),
      squareSum(current),
    ];
  }

  // Busca limitada pelo saldo acumulado e mensal, inspirada nas prioridades
  // do gerador Python. A viabilidade das restrições já foi verificada acima.
  let states = [{owners: [], counts: officers.map(() => [0, 0]), score: []}];
  dayKinds.forEach((kind, index) => {
    const next = new Map();
    for (const state of states) {
      for (const officer of candidates[index]) {
        if (officer === state.owners.at(-1)) continue;
        const counts = state.counts.map(pair => [...pair]);
        counts[officer][kind]++;
        const key = `${officer}:${counts.join(';')}`;
        if (!next.has(key)) next.set(key, {owners: [...state.owners, officer], counts, score: score(counts)});
      }
    }
    states = [...next.values()].sort((left, right) => {
      for (let i = 0; i < left.score.length; i++) {
        if (left.score[i] !== right.score[i]) return left.score[i] - right.score[i];
      }
      return 0;
    }).slice(0, 160);
  });

  return states[0].owners.map((officer, index) => ({
    date: serviceDayKey(month, index + 1),
    name: officers[officer],
    shifts: dayKinds[index] ? [['7h às 7h', 'Sobreaviso', officers[officer]]] :
      [['7h às 19h', 'Presencial', officers[officer]], ['19h às 7h', 'Sobreaviso', '']],
  }));
}

function initServiceGenerator() {
  const root = document.querySelector('#serviceGeneratorView');
  const form = root.querySelector('form');
  const month = form.elements.month;
  const ruleList = root.querySelector('#generatorRules');
  const roster = root.querySelector('#generatorRoster');
  const status = root.querySelector('#generatorStatus');
  const result = root.querySelector('#generatorResult');
  const rows = result.querySelector('tbody');
  const summary = root.querySelector('#generatorSummary');
  const exportButton = root.querySelector('#generatorExport');
  const references = Object.keys(serviceSchedules).sort();
  const latestNames = new Map();
  for (const key of references) {
    for (const shifts of serviceSchedules[key].days) {
      for (const [, , name] of shifts) if (name) latestNames.set(serviceOfficerId(name), name);
    }
    const link = document.createElement('a');
    link.href = serviceSchedules[key].source;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = key.split('-').reverse().join('/');
    root.querySelector('#generatorSources').append(link);
  }
  const officers = [...latestNames.values()].sort((left, right) =>
    ['TC', 'MAJ', 'CAP'].indexOf(left.split(' ')[0]) - ['TC', 'MAJ', 'CAP'].indexOf(right.split(' ')[0]) ||
    left.localeCompare(right, 'pt-BR'));
  month.value = new Intl.DateTimeFormat('sv-SE', {
    year: 'numeric', month: '2-digit', timeZone: 'America/Sao_Paulo',
  }).format(new Date());
  for (const name of officers) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = name;
    input.checked = true;
    label.append(input, name);
    roster.append(label);
  }
  let draft = [];
  function invalidate() {
    result.hidden = true;
    draft = [];
    status.textContent = '';
  }
  form.addEventListener('input', invalidate);
  root.querySelector('#generatorAddRule').addEventListener('click', () => {
    const rule = root.querySelector('template').content.firstElementChild.cloneNode(true);
    const officer = rule.querySelector('[data-field="officer"]');
    const type = rule.querySelector('[data-field="type"]');
    for (const name of officers) officer.add(new Option(name, serviceOfficerId(name)));
    type.addEventListener('change', () => { officer.disabled = type.value === 'standby'; });
    rule.querySelector('button').addEventListener('click', () => { rule.remove(); invalidate(); });
    ruleList.append(rule);
    type.focus();
  });
  const formatDate = new Intl.DateTimeFormat('pt-BR', {dateStyle: 'short', timeZone: 'UTC'});
  const formatWeekday = new Intl.DateTimeFormat('pt-BR', {weekday: 'short', timeZone: 'UTC'});
  form.addEventListener('submit', event => {
    event.preventDefault();
    invalidate();
    const selected = [...roster.querySelectorAll('input:checked')].map(input => input.value);
    if (!selected.length) {
      status.textContent = 'Selecione pelo menos um oficial.';
      return;
    }
    const rules = [...ruleList.children].map(rule => Object.fromEntries(
      [...rule.querySelectorAll('[data-field]')].map(input => [input.dataset.field, input.value])));
    try {
      draft = generateServiceDraft(month.value, selected, serviceSchedules, serviceGeneratorAbsences, rules);
    } catch (error) {
      status.textContent = error.message;
      return;
    }
    rows.replaceChildren();
    summary.replaceChildren();
    for (const day of draft) {
      for (const [hours, duty, name] of day.shifts) {
        const row = rows.insertRow();
        const values = [formatDate.format(new Date(day.date)), formatWeekday.format(new Date(day.date)), hours, duty, name || '—'];
        for (const value of values) row.insertCell().textContent = value;
      }
    }
    for (const name of selected) {
      const duties = draft.filter(day => day.name === name);
      const standby = duties.filter(day => day.shifts.length === 1).length;
      const item = document.createElement('li');
      item.textContent = `${name} · ${duties.length - standby} presenciais · ${standby} sobreavisos de 24h`;
      summary.append(item);
    }
    result.hidden = false;
    status.textContent = `Prévia gerada para ${draft.length} dias.`;
    result.querySelector('h2').focus();
  });

  exportButton.addEventListener('click', () => {
    if (!draft.length) return;
    const lines = [['Data', 'Dia da semana', 'Horário', 'Serviço', 'Oficial de dia']];
    for (const day of draft) {
      for (const shift of day.shifts) lines.push([formatDate.format(new Date(day.date)), formatWeekday.format(new Date(day.date)), ...shift]);
    }
    const csv = lines.map(line => line.map(value => '"' + value.replaceAll('"', '""') + '"').join(';')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['\uFEFF', csv], {type: 'text/csv;charset=utf-8'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = `proposta-escala-${month.value}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}
