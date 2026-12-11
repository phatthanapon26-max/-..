(function (root) {
  'use strict';

  function money(value) {
    const amount = Number(value);
    return Number.isFinite(amount) ? amount : 0;
  }

  function series(cash, debt, today, count = 7) {
    const length = [7, 14, 30].includes(Number(count)) ? Number(count) : 7;
    const result = [];
    const dates = new Map();
    for (let offset = length - 1; offset >= 0; offset--) {
      const date = new Date(today + 'T12:00:00Z');
      date.setUTCDate(date.getUTCDate() - offset);
      const key = date.toISOString().slice(0, 10);
      const day = { date: key, cash: 0, debt: 0, jugs: 0 };
      dates.set(key, day);
      result.push(day);
    }
    for (const row of cash) {
      const day = dates.get(row.deliveryDate);
      if (!day) continue;
      day.cash = day.cash + money(row.jugAmount) + money(row.packAmount);
      day.jugs += money(row.jugs);
    }
    for (const row of debt) {
      const day = dates.get(row.debtDate);
      if (!day) continue;
      day.debt += money(row.total);
      day.jugs += money(row.jugs);
    }
    return result;
  }

  function chart(days, style = 'line') {
    const left = 59;
    const right = 640;
    const top = 15;
    const bottom = 186;
    const minValue = Math.min(0, ...days.flatMap(day => [day.cash, day.debt]));
    const maxValue = Math.max(1, ...days.flatMap(day => [day.cash, day.debt]));
    const step = Math.pow(10, Math.floor(Math.log10((maxValue - minValue) / 4)));
    const interval = Math.ceil((maxValue - minValue) / (4 * step)) * step;
    const min = Math.floor(minValue / interval) * interval;
    const max = Math.ceil(maxValue / interval) * interval;
    const barMode = style === 'bar';
    const slot = (right - left) / days.length;
    const xFor = index => left + (index + .5) * slot;
    const yFor = value => bottom - (value - min) / (max - min) * (bottom - top);
    const baseline = yFor(0);
    const axisFormatter = new Intl.NumberFormat('th-TH', { notation: max >= 10000 ? 'compact' : 'standard', maximumFractionDigits: 1 });

    let axis = '';
    const tickCount = Math.round((max - min) / interval);
    for (let i = 0; i <= tickCount; i++) {
      const value = min + interval * i;
      const y = yFor(value);
      axis += `<line x1="${left}" y1="${y}" x2="${right}" y2="${y}" class="chart-grid"/>
        <text class="chart-axis" x="${left - 9}" y="${y + 4}" text-anchor="end">${axisFormatter.format(value)}</text>`;
    }

    function points(key) {
      return days.map((day, index) => xFor(index) + ',' + yFor(day[key])).join(' ');
    }

    function mark(key, x, value) {
      const y = yFor(value);
      if (!barMode) return `<circle cx="${x}" cy="${y}" r="4" class="${key}-point"/>`;
      if (!value) return '';
      const width = Math.min(18, slot * .32);
      const start = key === 'cash' ? x - width - 1 : x + 1;
      return `<rect class="trend-bar ${key}-bar" x="${start}" y="${Math.min(baseline, y)}" width="${width}" height="${Math.abs(y - baseline)}" rx="3"/>`;
    }

    const marks = days.map((day, index) => {
      const x = xFor(index);
      const label = day.date.slice(8) + '/' + day.date.slice(5, 7);
      const description = `วันที่ ${label} · เงินสด ${day.cash.toLocaleString('th-TH')} บาท · ลูกหนี้ ${day.debt.toLocaleString('th-TH')} บาท`;
      const labelInterval = Math.ceil(days.length / 7);
      const showLabel = index === days.length - 1 || (index % labelInterval === 0 && index < days.length - 1 - labelInterval / 2);
      return `<g class="chart-point" tabindex="0" data-day="${index}" aria-label="${description}">
        <title>${description}</title>
        <rect x="${x - slot / 2}" y="${top}" width="${slot}" height="${bottom - top}" fill="transparent"/>
        ${mark('cash', x, day.cash)}${mark('debt', x, day.debt)}
        ${showLabel ? `<text class="chart-axis" x="${x}" y="211" text-anchor="middle">${label}</text>` : ''}
      </g>`;
    }).join('');

    const lines = barMode ? '' : `<polygon points="${xFor(0)},${baseline} ${points('cash')} ${xFor(days.length - 1)},${baseline}" fill="url(#cashFade)"/>
      <polyline points="${points('cash')}" class="cash-line"/><polyline points="${points('debt')}" class="debt-line"/>`;
    return `<svg class="trend-chart" viewBox="0 0 660 220" role="group" aria-label="กราฟ${barMode ? 'แท่ง' : 'เส้น'}เงินสดและลูกหนี้รายวัน">
      <defs><linearGradient id="cashFade" x2="0" y2="1">
        <stop offset="0%" stop-color="var(--chart-cash)" stop-opacity=".25"/><stop offset="100%" stop-color="var(--chart-cash)" stop-opacity="0"/>
      </linearGradient></defs>
      ${axis}${lines}${marks}
    </svg>`;
  }

  const api = { series, chart };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FreshyDashboard = api;
})(typeof window !== 'undefined' ? window : globalThis);
