import { useEffect, useMemo, useState } from "react";
import { Button, Input, Spinner } from "ic-kit";
import {
  api,
  errorText,
  projectPath,
  type Project,
  type TreeNode,
} from "./api";
import { Failure } from "./shared";
import "./statistics.css";

type Period = { from: string; to: string };
type Report = {
  total: number;
  days: { date: string; count: number }[];
  hours: { date: string; hour: number; count: number }[];
  hourly_missing: number;
  codes: { id: string; count: number }[];
};
type Filter = { id: string; exact: boolean };
type Bucket = { label: string; count: number; period?: Period };
const DAY = 86_400_000;
const iso = (time: number) => new Date(time).toISOString().slice(0, 10);
const stamp = (date: string) => Date.parse(date + "T00:00:00Z");
const pretty = new Intl.DateTimeFormat("ru", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const human = (date: string) => pretty.format(stamp(date));
const fmt = new Intl.NumberFormat("ru");
const presets = [
  { label: "Сегодня", days: 1, offset: 0 },
  { label: "Вчера", days: 1, offset: 1 },
  { label: "7 дней", days: 7, offset: 0 },
  { label: "30 дней", days: 30, offset: 0 },
];
function recent(days: number, offset = 0): Period {
  const today = stamp(iso(Date.now() + 3 * 3_600_000));
  return {
    from: iso(today - (days - 1 + offset) * DAY),
    to: iso(today - offset * DAY),
  };
}
function useReport(path: string | null, revision: number) {
  const [result, setResult] = useState<{
    path: string;
    revision: number;
    data?: Report;
    error?: string;
  } | null>(null);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    api<Report>(path, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setResult({ path, revision, data });
      })
      .catch((cause) => {
        if (!controller.signal.aborted)
          setResult({ path, revision, error: errorText(cause) });
      });
    return () => controller.abort();
  }, [path, revision]);
  return result?.path === path && result.revision === revision ? result : null;
}

function series(report: Report, period: Period): Bucket[] {
  if (period.from === period.to) {
    const values = new Map(
      (report.hours ?? [])
        .filter((row) => row.date === period.from)
        .map((row) => [row.hour, row.count]),
    );
    return Array.from({ length: 24 }, (_, hour) => ({
      label: String(hour).padStart(2, "0") + ":00",
      count: values.get(hour) ?? 0,
    }));
  }
  const start = stamp(period.from),
    end = stamp(period.to);
  const length = Math.round((end - start) / DAY) + 1;
  const step = Math.ceil(length / 36);
  const sums = Array.from({ length: Math.ceil(length / step) }, (_, index) => {
    const from = iso(start + index * step * DAY),
      to = iso(Math.min(end, start + ((index + 1) * step - 1) * DAY));
    return {
      label: from === to ? human(from) : human(from) + " – " + human(to),
      count: 0,
      period: { from, to },
    };
  });
  for (const day of report.days) {
    const entry = sums[Math.floor((stamp(day.date) - start) / DAY / step)];
    if (entry) entry.count += day.count;
  }
  return sums;
}

function Chart({
  report,
  period,
  drill,
}: {
  report: Report;
  period: Period;
  drill: (value: Period) => void;
}) {
  const bins = useMemo(() => series(report, period), [report, period]);
  const max = Math.max(1, ...bins.map((bin) => bin.count));
  const [index, setIndex] = useState<number | null>(null);
  const selected = index !== null ? bins[index] : undefined;
  const hourly = period.from === period.to;
  return (
    <div className="time-chart">
      <div className="chart-caption">
        <strong>{hourly ? "По часам" : "По дням"}</strong>
        <span>Московское время</span>
      </div>
      <div className="plot-area">
        <div className="chart-ticks" aria-hidden="true">
          <span>{fmt.format(max)}</span>
          <span>0</span>
        </div>
        <div
          className="chart-bars"
          role="group"
          aria-label="Переходы по времени"
        >
          {bins.map((bin, i) => (
            <button
              key={bin.label}
              type="button"
              aria-label={bin.label + ", переходов " + bin.count}
              aria-pressed={i === index}
              onClick={() => setIndex(i)}
              onFocus={() => setIndex(i)}
              onKeyDown={(e) => {
                const step =
                  e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
                if (step) {
                  e.preventDefault();
                  const list = e.currentTarget.parentElement?.children;
                  (
                    list?.[
                      Math.max(0, Math.min(bins.length - 1, i + step))
                    ] as HTMLElement
                  )?.focus();
                }
              }}
            >
              <i
                style={{
                  height: Math.max(1, (bin.count / max) * 100) + "%",
                  opacity: bin.count ? 1 : 0.22,
                }}
              />
            </button>
          ))}
        </div>
      </div>
      <div className="chart-axis" aria-hidden="true">
        <span>{bins[0].label}</span>
        <span>{bins[Math.floor(bins.length / 2)].label}</span>
        <span>{bins[bins.length - 1].label}</span>
      </div>
      <div className="chart-reading" aria-live="polite">
        {selected ? (
          <>
            <b>{selected.label}</b>
            <span>Переходы · {fmt.format(selected.count)}</span>
            {selected.period && (
              <button
                className="chart-link"
                onClick={() => drill(selected.period!)}
              >
                {selected.period.from === selected.period.to
                  ? "Посмотреть по часам"
                  : "Открыть период"}
              </button>
            )}
          </>
        ) : (
          <span>
            {report.total
              ? "Выберите столбец для детализации."
              : "За этот период переходов нет."}
          </span>
        )}
      </div>
      {hourly && report.hourly_missing > 0 && (
        <p className="stats-note">
          Для {fmt.format(report.hourly_missing)} из этих переходов сохранилась
          только дата. На графике показаны переходы с известным часом.
        </p>
      )}
    </div>
  );
}

function TreeReport({
  nodes,
  report,
  filter,
  choose,
}: {
  nodes: TreeNode[];
  report?: Report;
  filter: Filter;
  choose: (next: Filter) => void;
}) {
  const [opened, setOpened] = useState<Set<string>>(() => {
    const parents = new Set<string>();
    let node = nodes.find((n) => n.id === filter.id);
    while (node?.parent_id) {
      parents.add(node.parent_id);
      node = nodes.find((n) => n.id === node?.parent_id);
    }
    return parents;
  });
  const children = new Map<string, TreeNode[]>();
  const root = nodes.find((n) => n.parent_id === null);
  for (const node of nodes) {
    if (node.parent_id) {
      const group = children.get(node.parent_id) ?? [];
      group.push(node);
      children.set(node.parent_id, group);
    }
  }
  const counts = new Map((report?.codes ?? []).map((c) => [c.id, c.count]));
  const totals = new Map<string, number>();
  function sum(node: TreeNode): number {
    const direct = (node.code_id && counts.get(node.code_id)) || 0;
    const value =
      direct +
      (children.get(node.id) ?? []).reduce((n, child) => n + sum(child), 0);
    totals.set(node.id, value);
    return value;
  }
  if (root) sum(root);
  function item(
    id: string,
    label: string,
    count: number,
    exact = false,
    hint?: string,
    expandable = false,
  ) {
    const isCurrent = filter.id === id && filter.exact === exact;
    return (
      <div className={"stats-row" + (isCurrent ? " selected" : "")}>
        {expandable ? (
          <button
            className="stats-toggle"
            type="button"
            aria-label={(opened.has(id) ? "Свернуть " : "Раскрыть ") + label}
            aria-expanded={opened.has(id)}
            onClick={() =>
              setOpened((previous) => {
                const next = new Set(previous);
                if (next.has(id)) next.delete(id);
                else next.add(id);
                return next;
              })
            }
          >
            {opened.has(id) ? "▾" : "▸"}
          </button>
        ) : (
          <span className="stats-indent" />
        )}
        <button
          className="stats-select"
          type="button"
          aria-pressed={isCurrent}
          onClick={() => choose({ id, exact })}
        >
          <span>
            <b>{label}</b>
            {hint && <small>{hint}</small>}
          </span>
          <strong>{report ? fmt.format(count) : "…"}</strong>
        </button>
      </div>
    );
  }
  function branch(node: TreeNode) {
    const next = children.get(node.id) ?? [];
    return (
      <li key={node.id}>
        {item(
          node.id,
          node.label,
          totals.get(node.id) ?? 0,
          false,
          (node.field_label || node.key || "") +
            (!node.active ? " · Архив" : ""),
          !!next.length,
        )}
        {!!next.length && opened.has(node.id) && (
          <ul>
            {node.code_id && (
              <li>
                {item(
                  node.id,
                  "Собственный QR ветви",
                  counts.get(node.code_id) ?? 0,
                  true,
                )}
              </li>
            )}
            {next.map(branch)}
          </ul>
        )}
      </li>
    );
  }
  return (
    <section className="panel stats-tree">
      <h3>Источники переходов</h3>
      <ul>
        <li>{item("", "Весь проект", report?.total ?? 0)}</li>
        {root && (
          <li>
            {item(
              root.id,
              "Базовый QR-код",
              counts.get(root.code_id!) ?? 0,
              true,
            )}
          </li>
        )}
        {root && (children.get(root.id) ?? []).map(branch)}
      </ul>
    </section>
  );
}

export default function Statistics({ project }: { project: Project }) {
  const [period, setPeriod] = useState(() => recent(7));
  const [draft, setDraft] = useState(period);
  const [refresh, setRefresh] = useState(0);
  const nodes = project.tree ?? [];
  function filterFromAddress(): Filter {
    const [path, query] = location.hash.slice(1).split("?");
    const node = nodes.find((n) => n.id === path.split("/")[4]);
    return {
      id: node?.id ?? "",
      exact:
        !!node &&
        (!node.parent_id ||
          new URLSearchParams(query).get("scope") === "exact"),
    };
  }
  const [filter, setFilter] = useState<Filter>(filterFromAddress);
  useEffect(() => {
    const sync = () => setFilter(filterFromAddress());
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, [project.tree]);
  const selected = nodes.find((n) => n.id === filter.id);
  const query =
    projectPath(project.id) +
    "/stats?" +
    new URLSearchParams({ date_from: period.from, date_to: period.to });
  const all = useReport(query, refresh);
  const part = useReport(
    selected
      ? query +
          "&node_id=" +
          encodeURIComponent(selected.id) +
          "&scope=" +
          (filter.exact ? "exact" : "subtree")
      : null,
    refresh,
  );
  const shown = selected ? part : all;
  const names: string[] = [];
  for (
    let cursor = selected;
    cursor?.parent_id;
    cursor = nodes.find((n) => n.id === cursor?.parent_id)
  )
    names.unshift(cursor.label);
  const title = selected
    ? names.join(" / ") || "Базовый QR-код"
    : "Весь проект";
  function changePeriod(next: Period) {
    setPeriod(next);
    setDraft(next);
  }
  function chooseBranch(next: Filter) {
    setFilter(next);
    const path =
      "#/projects/" + project.id + "/stats" + (next.id ? "/" + next.id : "");
    history.replaceState(
      history.state,
      "",
      path + (next.exact ? "?scope=exact" : ""),
    );
    if (window.matchMedia("(max-width:760px)").matches) {
      requestAnimationFrame(() =>
        document.getElementById("report-chart-heading")?.focus(),
      );
    }
  }
  return (
    <section className="stats-workspace">
      <div className="panel stats-controls">
        <div className="stats-toolbar">
          <h2>Переходы</h2>
          <Button
            size="sm"
            color="neutral"
            variant="text"
            onClick={() => setRefresh((n) => n + 1)}
          >
            Обновить
          </Button>
        </div>
        <div className="period-presets">
          {presets.map((preset) => {
            const range = recent(preset.days, preset.offset);
            return (
              <button
                key={preset.label}
                aria-pressed={
                  range.from === period.from && range.to === period.to
                }
                onClick={() => changePeriod(range)}
              >
                {preset.label}
              </button>
            );
          })}
        </div>
        <details className="stats-dates">
          <summary>
            {human(period.from)} – {human(period.to)} · Изменить период
          </summary>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (draft.from && draft.to && draft.from <= draft.to)
                changePeriod(draft);
            }}
          >
            <Input
              type="date"
              label="Начало"
              required
              value={draft.from}
              max={draft.to || undefined}
              onChange={(e) => setDraft({ ...draft, from: e.target.value })}
            />
            <Input
              type="date"
              label="Окончание"
              required
              value={draft.to}
              min={draft.from || undefined}
              onChange={(e) => setDraft({ ...draft, to: e.target.value })}
            />
            <Button size="sm" type="submit" variant="outlined">
              Применить
            </Button>
          </form>
        </details>
      </div>
      <div className="stats-layout">
        <TreeReport
          nodes={nodes}
          report={all?.data}
          filter={filter}
          choose={chooseBranch}
        />
        <section className="panel stats-chart" aria-label="График переходов">
          <h3 id="report-chart-heading" tabIndex={-1}>
            {title}
            {selected?.parent_id && filter.exact ? " · свой QR" : ""}
          </h3>
          {shown?.error ? (
            <Failure
              text={shown.error}
              retry={() => setRefresh((n) => n + 1)}
            />
          ) : shown?.data ? (
            <>
              <p className="stat-number">
                <span>Переходы за период</span>
                {fmt.format(shown.data.total)}
              </p>
              <Chart
                key={[filter.id, filter.exact, period.from, period.to].join(
                  "/",
                )}
                report={shown.data}
                period={period}
                drill={changePeriod}
              />
            </>
          ) : (
            <Spinner aria-label="Загружаем статистику" />
          )}
        </section>
      </div>
    </section>
  );
}
