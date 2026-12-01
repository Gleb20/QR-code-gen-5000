import { useEffect, useState } from "react";
import { Button, Input, Spinner } from "ic-kit";
import { api, errorText } from "./api";
import "./statistics.css";

type Day = { date: string; count: number };
type Breakdown = { key: string; label: string; values: { value: string; label: string; count: number }[] };
type Report = { total: number; days: Day[]; fields: Breakdown[]; codes: { id: string; name: string; count: number }[] };

const DAY = 86_400_000;
const numbers = new Intl.NumberFormat("ru");
const dates = new Intl.DateTimeFormat("ru", { day: "numeric", month: "short", timeZone: "UTC" });
const iso = (time: number) => new Date(time).toISOString().slice(0, 10);
const stamp = (date: string) => Date.parse(date + "T00:00:00Z");
const shortDate = (date: string) => dates.format(stamp(date));

function initialPeriod() {
  const end = iso(Date.now() + 3 * 3_600_000);
  return { from: iso(stamp(end) - 29 * DAY), to: end };
}

function Timeline({ days, from, to }: { days: Day[]; from: string; to: string }) {
  const start = stamp(from || days[0].date);
  const end = stamp(to || days[days.length - 1].date);
  const length = Math.round((end - start) / DAY) + 1;
  const step = Math.max(1, Math.ceil(length / 32));
  const bins = Array.from({ length: Math.ceil(length / step) }, (_, index) => {
    const time = start + step * index * DAY;
    return { start: iso(time), end: iso(Math.min(time + (step - 1) * DAY, end)), count: 0 };
  });
  for (const day of days) {
    const bin = bins[Math.floor((stamp(day.date) - start) / (DAY * step))];
    if (bin) bin.count += day.count;
  }
  const max = Math.max(1, ...bins.map(bin => bin.count));
  return <div className="qr-timeline">
    <div className="qr-timeline-bars" aria-hidden="true">
      {bins.map(bin => <div key={bin.start} className="qr-timeline-space" title={bin.start + (bin.end === bin.start ? "" : " — " + bin.end) + " · " + bin.count}>
        <i style={{ height: Math.max(2, 100 * bin.count / max) + "%", opacity: bin.count ? 1 : .25 }} />
      </div>)}
    </div>
    <div className="qr-timeline-axis"><span>{shortDate(iso(start))}</span><span>{shortDate(iso(end))}</span></div>
    <details className="qr-daily"><summary>Значения по дням</summary>
      <ul>{days.filter(day => day.count > 0).map(day => <li key={day.date}><time dateTime={day.date}>{day.date.split("-").reverse().join(".")}</time><b>{numbers.format(day.count)}</b></li>)}</ul>
    </details>
  </div>;
}

function Ranking({ title, rows }: { title: string; rows: { id: string; label: string; count: number }[] }) {
  if (!rows.length) return null;
  const sorted = [...rows].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "ru"));
  const max = Math.max(1, sorted[0].count);
  return <section className="panel qr-ranking">
    <h3>{title}</h3>
    <ul>{sorted.map(row => <li key={row.id}>
      <span>{row.label}</span><b>{numbers.format(row.count)}</b>
      <span className="qr-rank-track" aria-hidden="true"><i style={{ width: (100 * row.count / max) + "%" }} /></span>
    </li>)}</ul>
  </section>;
}

export default function Statistics({ projectId }: { projectId: string }) {
  const [period, setPeriod] = useState(initialPeriod);
  const [refresh, setRefresh] = useState(0);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const invalid = !!(period.from && period.to && period.from > period.to);
  useEffect(() => {
    setReport(null);
    setError("");
    if (invalid) return;
    const controller = new AbortController();
    const params = new URLSearchParams();
    if (period.from) params.set("date_from", period.from);
    if (period.to) params.set("date_to", period.to);
    api<Report>("/projects/" + projectId + "/stats?" + params, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setReport(data); })
      .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  }, [projectId, period.from, period.to, refresh, invalid]);

  return <section className="qr-stats" aria-label="Статистика переходов">
    <div className="panel qr-stats-head">
      <h2>Переходы по QR</h2>
      <div className="qr-period">
        <Input type="date" label="С даты" value={period.from} onChange={event => setPeriod({ ...period, from: event.target.value })} />
        <Input type="date" label="По дату" value={period.to} onChange={event => setPeriod({ ...period, to: event.target.value })} />
        <Button color="neutral" variant="outlined" onClick={() => setRefresh(value => value + 1)}>Обновить</Button>
      </div>
      <p className="qr-stats-note">По московскому времени. Повторные открытия ссылки учитываются.</p>
      {invalid && <p role="alert">Конец периода должен быть не раньше начала.</p>}
      {error && <p role="alert">{error}</p>}
      {!invalid && !error && !report && <Spinner aria-label="Загружаем статистику" />}
      {report && <>
        <div className="qr-stats-total"><strong>{numbers.format(report.total)}</strong><span>переходов за период</span></div>
        {report.total > 0 && report.days.length > 0
          ? <Timeline days={report.days} from={period.from} to={period.to} />
          : <p className="qr-stats-note">За этот период переходов пока нет.</p>}
      </>}
    </div>
    {report && <div className="qr-rankings">
      {report.fields.map(field => <Ranking key={field.key} title={field.label} rows={field.values.map(value => ({ id: value.value, label: value.label, count: value.count }))} />)}
      <Ranking title="По QR-кодам" rows={report.codes.map(code => ({ id: code.id, label: code.name, count: code.count }))} />
    </div>}
  </section>;
}
