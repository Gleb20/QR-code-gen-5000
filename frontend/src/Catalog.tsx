import { useEffect, useState } from "react";
import { Button, ButtonGroup, Input } from "ic-kit";
import Create from "./Create";
import ProjectCover from "./ProjectCover";
import {
  api,
  countLabel,
  displayUrl,
  errorText,
  projectLink,
  type ProjectSummary,
} from "./api";
import { Failure, icon, Loading } from "./shared";

const viewKey = "qr-catalog-view";
const dateFormat = new Intl.DateTimeFormat("ru", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "Europe/Moscow",
});

export default function Catalog({ focus = false }: { focus?: boolean }) {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState(() => {
    try {
      return localStorage.getItem(viewKey) === "list" ? "list" : "cards";
    } catch {
      return "cards";
    }
  });
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let remaining = 12;
    setError("");
    async function read() {
      try {
        const items = await api<ProjectSummary[]>("/projects", {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setProjects(items);
        if (
          remaining-- > 0 &&
          items.some((p) => p.preview_status === "pending")
        )
          timer = setTimeout(read, 2000);
      } catch (cause) {
        if (!controller.signal.aborted) setError(errorText(cause));
      }
    }
    void read();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [attempt]);
  function changeView(next: string) {
    setMode(next);
    try {
      localStorage.setItem(viewKey, next);
    } catch {
      /* The current session still has the selected view. */
    }
  }
  const filtered = (projects ?? []).filter((p) =>
    (p.name + " " + p.target_url)
      .toLocaleLowerCase("ru")
      .includes(query.trim().toLocaleLowerCase("ru")),
  );
  return (
    <div className="catalog-page">
      <Create focus={focus} />
      <section aria-labelledby="projects-heading">
        <div className="catalog-toolbar">
          <h2 id="projects-heading">
            Проекты{" "}
            {projects && <span className="count">{projects.length}</span>}
          </h2>
          <div className="catalog-controls">
            {!!projects?.length && (
              <Input
                aria-label="Найти проект"
                type="search"
                placeholder="Найти проект"
                size="sm"
                startIcon={icon("System Devices/MagnifyingGlass")}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            )}
            <ButtonGroup
              aria-label="Вид каталога"
              value={mode}
              onChange={changeView}
              size="sm"
              color="neutral"
              variant="tonal"
              options={[
                { value: "cards", label: "Карточки" },
                { value: "list", label: "Список" },
              ]}
            />
          </div>
        </div>
        {error ? (
          <Failure text={error} retry={() => setAttempt((n) => n + 1)} />
        ) : !projects ? (
          <Loading />
        ) : !filtered.length ? (
          <div className="panel empty">
            <h3>{query ? "Совпадений нет" : "Пока нет проектов"}</h3>
            {query ? (
              <Button variant="text" onClick={() => setQuery("")}>
                Сбросить поиск
              </Button>
            ) : (
              <p>Создайте первый QR-код по ссылке выше.</p>
            )}
          </div>
        ) : (
          <ul
            className={
              mode === "cards"
                ? "project-grid"
                : "project-list panel catalog-list"
            }
          >
            {filtered.map((p) => (
              <li key={p.id}>
                <a
                  href={projectLink(p.id)}
                  className={mode === "cards" ? "project-card" : "project-row"}
                >
                  <ProjectCover project={p} thumbnail={mode === "list"} />
                  <span className="project-title">
                    {mode === "list" && <strong>{p.name}</strong>}
                    <span>{displayUrl(p.target_url)}</span>
                  </span>
                  <span className="project-count">
                    {countLabel(p.qr_count)}
                  </span>
                  {mode === "list" && (
                    <time className="date" dateTime={p.created_at}>
                      {dateFormat.format(new Date(p.created_at))}
                    </time>
                  )}
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
