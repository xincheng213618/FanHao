const dayMs = 86_400_000;
const timeZone = "Asia/Shanghai";
const number = new Intl.NumberFormat("zh-CN");
const percent = new Intl.NumberFormat("zh-CN", {
  style: "percent", maximumFractionDigits: 1, signDisplay: "exceptZero"
});
const syncTime = new Intl.DateTimeFormat("zh-CN", {
  dateStyle: "medium", timeStyle: "short", timeZone
});
const eventTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  second: "2-digit", fractionalSecondDigits: 3, hourCycle: "h23"
});
const ranges = [[1, "近24小时"], [7, "近7天"], [30, "近30天"], [90, "近90天"], [0, "全部"]];

function timeLabel(timestamp) {
  return eventTime.format(timestamp).replace(",", ".").replace(/\.000$/, "");
}

function dayIndex(date) {
  return Date.parse(`${date}T00:00:00Z`) / dayMs;
}

function chartSeries(snapshot) {
  const counts = new Map(snapshot.days.map(({ date, count }) => [dayIndex(date), count]));
  const first = dayIndex(snapshot.days[0]?.date);
  const last = dayIndex(snapshot.throughDate);
  const points = [];
  let total = 0;
  for (let day = first; day <= last; day += 1) {
    const count = counts.get(day) ?? 0;
    total += count;
    points.push({ date: new Date(day * dayMs).toISOString().slice(0, 10), count, total });
  }
  return points;
}

function eventSeries(events) {
  let total = 0;
  return events.map(({ timestamp, count }) => {
    total += count;
    return { timestamp, count, total };
  });
}

function lowerBound(points, timestamp) {
  let left = 0;
  let right = points.length;
  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    if (points[middle].timestamp < timestamp) left = middle + 1;
    else right = middle;
  }
  return left;
}

function nearestEvent(points, timestamp) {
  const next = lowerBound(points, timestamp);
  if (next === 0 || next === points.length) return Math.min(next, points.length - 1);
  return timestamp - points[next - 1].timestamp < points[next].timestamp - timestamp ? next - 1 : next;
}

function eventWindow(series, snapshotTime, range, focusDay) {
  const snapshotEnd = snapshotTime ?? series.at(-1).timestamp;
  const first = series[0].timestamp;
  const from = focusDay ?? (range ? Math.max(first, snapshotEnd - range * dayMs) : first);
  const to = focusDay === null ? snapshotEnd : Math.min(snapshotEnd, focusDay + dayMs);
  const start = lowerBound(series, from);
  const baseline = series[start - 1]?.total ?? 0;
  const end = focusDay === null ? series.length : lowerBound(series, focusDay + dayMs);
  return { points: series.slice(start, end), from, to, baseline };
}

function completeWeek(points, offset) {
  const end = points.length - 1 - offset;
  if (end < 7) return null;
  const start = end - 7;
  const count = points[end - 1].total - (points[start - 1]?.total ?? 0);
  const dates = `${points[start].date.slice(5)} 至 ${points[end - 1].date.slice(5)}`;
  return { count, dates };
}

function axis(maximum, divisions) {
  const units = Math.max(1, maximum / divisions);
  const magnitude = 10 ** Math.floor(Math.log10(units));
  const step = magnitude * [1, 2, 5, 10].find((base) => base * magnitude >= units);
  const ceiling = Math.max(step, Math.ceil(maximum / step) * step);
  const ticks = Array.from({ length: ceiling / step + 1 }, (_, index) => index * step);
  return { ceiling, ticks };
}

function plot(canvas, view, selected, partialLastDay) {
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return null;

  const pixelRatio = window.devicePixelRatio || 1;
  const pixelWidth = Math.round(width * pixelRatio);
  const pixelHeight = Math.round(height * pixelRatio);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const css = getComputedStyle(canvas);
  const color = (name) => css.getPropertyValue(name).trim();
  const accent = color("--accent");
  const blue = color("--blue");
  const { points, from, to, baseline } = view;
  const timed = from !== undefined;
  const span = to - from;
  const cumulativeAxis = axis(points.at(-1)?.total ?? baseline, 4);
  const left = Math.max(44, number.format(cumulativeAxis.ceiling).length * 7 + 11);
  const right = width - 17;
  const breadth = right - left;
  const spacing = breadth / points.length;
  const timeX = (timestamp) => span ? left + breadth * (timestamp - from) / span : left + breadth / 2;
  const x = timed ? (index) => timeX(points[index].timestamp) : (index) => left + spacing * (index + .5);
  const cumulativeTop = 30;
  const bottom = height - 28;
  const cumulativeBottom = timed ? bottom : Math.round(height * .53);
  const cumulativeY = (value) => cumulativeBottom - (cumulativeBottom - cumulativeTop) * value / cumulativeAxis.ceiling;

  const line = (x1, y1, x2, y2) => {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  };

  const axisFont = `11px ${css.fontFamily}`;
  ctx.font = axisFont;
  ctx.textBaseline = "middle";
  ctx.textAlign = "right";
  ctx.fillStyle = color("--muted");
  ctx.strokeStyle = color("--line");
  ctx.lineWidth = 1;
  const grid = (ticks, y) => {
    ctx.textAlign = "right";
    ctx.fillStyle = color("--muted");
    ctx.strokeStyle = color("--line");
    for (const tick of ticks) {
      line(left, y(tick), right, y(tick));
      ctx.fillText(number.format(tick), left - 8, y(tick));
    }
  };
  if (!timed) {
    const dailyTop = cumulativeBottom + 42;
    const dailyAxis = axis(points.reduce((max, point) => Math.max(max, point.count), 0), 3);
    const dailyY = (value) => bottom - (bottom - dailyTop) * value / dailyAxis.ceiling;
    grid(dailyAxis.ticks, dailyY);

    ctx.textAlign = "left";
    ctx.font = `600 ${axisFont}`;
    ctx.fillStyle = blue;
    ctx.fillText("每日新增", left, dailyTop - 15);
    const barWidth = Math.min(18, spacing * .66);
    points.forEach(({ count }, index) => {
      if (!count) return;
      const partial = partialLastDay && index === points.length - 1;
      ctx.globalAlpha = partial ? .4 : index === selected ? 1 : .7;
      const barHeight = Math.max(1, bottom - dailyY(count));
      ctx.beginPath();
      ctx.roundRect(x(index) - barWidth / 2, bottom - barHeight, barWidth, barHeight, [2, 2, 0, 0]);
      ctx.fill();
    });
    ctx.globalAlpha = 1;
  }
  ctx.font = axisFont;
  grid(cumulativeAxis.ticks, cumulativeY);

  if (selected >= 0) {
    ctx.strokeStyle = color("--muted");
    ctx.setLineDash([3, 4]);
    line(x(selected), cumulativeTop, x(selected), bottom);
    ctx.setLineDash([]);
  }

  ctx.textAlign = "left";
  ctx.font = `600 ${axisFont}`;
  ctx.fillStyle = accent;
  ctx.fillText("累计条目", left, 15);

  ctx.beginPath();
  let previousY = cumulativeY(baseline);
  ctx.moveTo(left, previousY);
  points.forEach(({ total }, index) => {
    ctx.lineTo(x(index), previousY);
    previousY = cumulativeY(total);
    ctx.lineTo(x(index), previousY);
  });
  ctx.lineTo(right, previousY);
  ctx.save();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 2;
  ctx.lineJoin = "round";
  ctx.stroke();
  ctx.lineTo(right, cumulativeBottom);
  ctx.lineTo(left, cumulativeBottom);
  ctx.closePath();
  const gradient = ctx.createLinearGradient(0, cumulativeTop, 0, cumulativeBottom);
  gradient.addColorStop(0, color("--accent-soft"));
  gradient.addColorStop(1, "transparent");
  ctx.fillStyle = gradient;
  ctx.fill();
  ctx.restore();

  if (selected >= 0) {
    ctx.beginPath();
    ctx.arc(x(selected), cumulativeY(points[selected].total), 4, 0, Math.PI * 2);
    ctx.fillStyle = accent;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = color("--bg");
    ctx.stroke();
  }

  ctx.fillStyle = color("--muted");
  ctx.font = axisFont;
  ctx.textAlign = "center";
  const availableIntervals = Math.max(1, Math.floor(breadth / 92));
  const intervals = timed ? (span >= 60_000 ? availableIntervals : 0) : Math.min(points.length - 1, availableIntervals);
  for (let tick = 0; tick <= intervals; tick += 1) {
    const progress = intervals ? tick / intervals : 0;
    const index = Math.round(progress * (points.length - 1));
    const timestamp = from + Math.round(progress * span);
    const label = timed ? timeTick(timestamp, span) : points[index].date.slice(points.length > 365 ? 0 : 5);
    const halfWidth = ctx.measureText(label).width / 2;
    const tickX = timed ? timeX(timestamp) : x(index);
    const labelX = Math.min(width - halfWidth - 5, Math.max(halfWidth + 5, tickX));
    ctx.fillText(label, labelX, bottom + 15);
  }
  return timed
    ? (offset) => nearestEvent(points, from + span * (offset - left) / breadth)
    : (offset) => Math.floor((offset - left) / spacing);
}

function timeTick(timestamp, span) {
  const label = timeLabel(timestamp);
  if (span < 3_600_000) return label.slice(5, 19);
  if (span <= 3 * dayMs) return label.slice(5, 16);
  return label.slice(span > 365 * dayMs ? 0 : 5, 10);
}

const markup = `
  <div class="ltx-growth-state">
    <p class="ltx-growth-status" role="status"></p>
    <button type="button" class="ltx-growth-retry" hidden>重试</button>
  </div>
  <div class="ltx-growth-content" hidden>
    <dl class="ltx-growth-metrics">
      <div><dt>当前目录</dt><dd data-value="total"></dd><dd data-detail="total"></dd></div>
      <div><dt>最近 7 个完整日</dt><dd data-value="recent"></dd><dd data-detail="recent"></dd></div>
      <div><dt>较前 7 日</dt><dd data-value="change"></dd><dd data-detail="change"></dd></div>
      <div><dt data-label="peak">历史单日峰值</dt><dd data-value="peak"></dd><dd data-detail="peak"></dd></div>
    </dl>
    <div class="ltx-growth-visual" hidden>
      <div class="ltx-growth-tools">
        <div class="ltx-growth-selectors">
          <div class="ltx-growth-modes" role="group" aria-label="增长图时间粒度">
            <button type="button" value="time" aria-pressed="true">按收录时间</button>
            <button type="button" value="day" aria-pressed="false">按天</button>
          </div>
          <div class="ltx-growth-ranges" role="group" aria-label="增长图时间范围">
            ${ranges.map(([value, label]) => `<button type="button" value="${value}" aria-pressed="${!value}">${label}</button>`).join("")}
          </div>
        </div>
        <p class="ltx-growth-readout"><time></time><span></span><button type="button" class="ltx-growth-day" aria-pressed="false">查看当天</button></p>
      </div>
      <canvas class="ltx-growth-plot" tabindex="0" role="slider" aria-label="查看每日新增和累计条目" aria-describedby="ltxGrowthChartHint"></canvas>
      <p id="ltxGrowthChartHint" class="sr-only">使用方向键切换数据点，使用 Home 和 End 跳至区间两端。</p>
    </div>
    <p class="ltx-growth-note"></p>
  </div>`;

export function createGrowthChart(host, { load }) {
  host.innerHTML = markup;
  const find = (selector) => host.querySelector(selector);
  const status = find(".ltx-growth-status");
  const retry = find(".ltx-growth-retry");
  const content = find(".ltx-growth-content");
  const visual = find(".ltx-growth-visual");
  const readoutDate = find(".ltx-growth-readout time");
  const readoutTotals = find(".ltx-growth-readout span");
  const focusDayButton = find(".ltx-growth-day");
  const canvas = find("canvas");
  const ranges = [...host.querySelectorAll(".ltx-growth-ranges button")];
  const modes = [...host.querySelectorAll(".ltx-growth-modes button")];
  let activeRequest;
  let allPoints = [];
  let timeline = [];
  let view;
  let selected = 0;
  let range = 0;
  let indexAt;
  let snapshotTime = null;
  let granularity = "time";
  let focusDay = null;
  const useTime = () => granularity === "time" && timeline.length > 0;

  const metric = (key, value, detail, tone = "") => {
    const amount = find(`[data-value="${key}"]`);
    amount.textContent = value;
    amount.dataset.tone = tone;
    find(`[data-detail="${key}"]`).textContent = detail;
  };

  const draw = () => {
    if (view && !content.hidden && !visual.hidden) indexAt = plot(canvas, view, selected, snapshotTime !== null);
  };
  const resize = new ResizeObserver(draw);

  function select(index) {
    const { points } = view;
    const timed = useTime();
    selected = Math.min(points.length - 1, Math.max(0, index));
    const point = points[selected];
    readoutDate.hidden = !point;
    focusDayButton.hidden = !timed || !point;
    canvas.tabIndex = point ? 0 : -1;
    canvas.setAttribute("aria-label", timed ? "查看各收录时间的新增和累计条目" : "查看每日新增和累计条目");
    if (!point) {
      readoutTotals.textContent = `区间内无新增 · 累计 ${number.format(view.baseline)}`;
      canvas.setAttribute("role", "img");
      for (const name of ["valuemin", "valuemax", "valuenow", "valuetext", "describedby"]) canvas.removeAttribute(`aria-${name}`);
      draw();
      return;
    }

    const partial = !timed && snapshotTime !== null && selected === points.length - 1;
    const date = timed ? timeLabel(point.timestamp) : `${point.date}${partial ? "（同步日）" : ""}`;
    const label = `新增 +${number.format(point.count)} · 累计 ${number.format(point.total)}`;
    readoutDate.dateTime = timed ? new Date(point.timestamp).toISOString() : point.date;
    readoutDate.textContent = date;
    readoutTotals.textContent = label;
    canvas.setAttribute("role", "slider");
    canvas.setAttribute("aria-describedby", "ltxGrowthChartHint");
    canvas.setAttribute("aria-valuemin", 0);
    canvas.setAttribute("aria-valuemax", points.length - 1);
    canvas.setAttribute("aria-valuenow", selected);
    canvas.setAttribute("aria-valuetext", `${date}，${label}`);
    draw();
  }

  function applyRange(preferredTimestamp) {
    const timed = useTime();
    const visibleRange = !timed && range === 1 ? 7 : range;
    const days = !timed && visibleRange ? allPoints.slice(-visibleRange) : allPoints;
    view = timed ? eventWindow(timeline, snapshotTime, range, focusDay) : {
      points: days, baseline: days[0].total - days[0].count
    };
    const peak = days.reduce((highest, point) => point.count > (highest?.count ?? 0) ? point : highest, null);
    const peakDetail = snapshotTime !== null && peak === days.at(-1) ? `${peak.date}（同步日）` : peak?.date;
    find('[data-label="peak"]').textContent = timed ? "历史单日峰值" : "区间单日峰值";
    metric("peak", peak ? `+${number.format(peak.count)}` : "—", peakDetail ?? "区间内无新增");
    for (const button of ranges) {
      button.hidden = !timed && button.value === "1";
      button.setAttribute("aria-pressed", focusDay === null && Number(button.value) === visibleRange);
    }
    for (const button of modes) {
      button.disabled = button.value === "time" && !timeline.length;
      button.setAttribute("aria-pressed", (button.value === "time") === timed);
    }
    focusDayButton.setAttribute("aria-pressed", focusDay !== null);
    const index = preferredTimestamp === undefined ? view.points.length - 1 : nearestEvent(view.points, preferredTimestamp);
    select(index);
  }

  function render(snapshot) {
    allPoints = chartSeries(snapshot);
    timeline = eventSeries(snapshot.events ?? []);
    focusDay = null;
    const recent = completeWeek(allPoints, 0);
    const previous = completeWeek(allPoints, 7);
    const change = recent && previous?.count > 0 ? (recent.count - previous.count) / previous.count : null;
    const tone = change > 0 ? "up" : change < 0 ? "down" : "";
    metric("total", number.format(snapshot.total), "条 LTX 目录记录");
    metric("recent", recent ? `+${number.format(recent.count)}` : "—", recent?.dates ?? "不足 7 个完整日");
    metric("change", change === null ? "—" : percent.format(change),
      previous ? `前 7 日 +${number.format(previous.count)}` : "不足 14 个完整日", tone);

    const timestamp = Date.parse(snapshot.fetchedAt);
    snapshotTime = Number.isFinite(timestamp) ? timestamp : null;
    const timeText = snapshotTime === null ? "" : `快照更新于 ${syncTime.format(snapshotTime)}。`;
    const undated = snapshot.undated ? `${number.format(snapshot.undated)} 条缺少有效收录日期，计入当前目录总数。` : "";
    const cutoffText = snapshotTime === null ? "快照更新时间缺失，周比较截至最后收录日的前一天。" : "周比较只计完整日。";
    const partial = allPoints.length ? cutoffText : "";
    find(".ltx-growth-note").textContent = `${timeText}按当前快照的 LTX 收录时间回溯（北京时间），历史收录时间可能修订。${partial}${undated}`;

    status.textContent = allPoints.length ? "" : "当前快照暂无可绘制的收录日期。";
    content.hidden = false;
    visual.hidden = !allPoints.length;
    if (allPoints.length) {
      applyRange();
      resize.observe(canvas);
    } else {
      view = null;
      metric("peak", "—", "暂无收录日期");
    }
  }

  async function open() {
    activeRequest?.abort();
    const request = new AbortController();
    activeRequest = request;
    content.hidden = true;
    retry.hidden = true;
    status.textContent = "正在读取目录增长数据…";
    try {
      const snapshot = await load({ signal: request.signal });
      if (activeRequest === request) render(snapshot);
    } catch {
      if (activeRequest === request) {
        content.hidden = true;
        status.textContent = "目录增长数据读取失败。";
        retry.hidden = false;
      }
    }
  }

  function close() {
    activeRequest?.abort();
    activeRequest = null;
    resize.disconnect();
  }

  retry.addEventListener("click", open);
  for (const button of ranges) {
    button.addEventListener("click", () => {
      range = Number(button.value);
      focusDay = null;
      applyRange();
    });
  }
  for (const button of modes) {
    button.addEventListener("click", () => {
      granularity = button.value;
      if (granularity === "day" && range === 1) range = 7;
      focusDay = null;
      applyRange();
    });
  }
  focusDayButton.addEventListener("click", () => {
    const { timestamp } = view.points[selected];
    const localDate = timeLabel(timestamp).slice(0, 10);
    focusDay = focusDay === null ? Date.parse(`${localDate}T00:00:00+08:00`) : null;
    applyRange(timestamp);
  });
  function selectPointer(event) {
    if (!indexAt || !view?.points.length) return;
    const offset = event.clientX - canvas.getBoundingClientRect().left;
    const index = Math.min(view.points.length - 1, Math.max(0, indexAt(offset)));
    if (index !== selected) select(index);
  }
  canvas.addEventListener("pointermove", (event) => {
    if (event.pointerType === "mouse") selectPointer(event);
  });
  canvas.addEventListener("pointerdown", selectPointer);
  canvas.addEventListener("keydown", (event) => {
    const last = (view?.points.length ?? 0) - 1;
    const indices = {
      ArrowLeft: selected - 1, ArrowDown: selected - 1,
      ArrowRight: selected + 1, ArrowUp: selected + 1,
      Home: 0, End: last
    };
    if (last < 0 || !Object.hasOwn(indices, event.key)) return;
    event.preventDefault();
    select(indices[event.key]);
  });

  return { open, close };
}
