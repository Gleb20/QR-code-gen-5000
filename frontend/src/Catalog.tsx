import { Quick } from "./Create";
import { useEffect, useState } from "react";
import { Button, Input } from "ic-kit";
import {
  api,
  countLabel,
  displayUrl,
  errorText,
  projectLink,
  type ProjectSummary,
} from "./api";
import { Failure, icon, Loading } from "./shared";

export default function Catalog() {
  const [all, setAll] = useState<ProjectSummary[] | null>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    api<ProjectSummary[]>("/projects", { signal: controller.signal })
      .then(setAll)
      .catch((e) => {
        if (!controller.signal.aborted) setError(errorText(e));
      });
    return () => controller.abort();
  }, [attempt]);
  const filtered = (all || []).filter((p) =>
    `${p.name} ${p.target_url}`
      .toLocaleLowerCase("ru")
      .includes(query.trim().toLocaleLowerCase("ru")),
  );
  return (
    <>
      <header className="page-heading">
        <div>
          <h1>Проекты</h1>
          <p>Общий каталог QR-кодов и их размещений.</p>
        </div>
        <Button
          size="lg"
          startIcon={icon("Math & Finances/Plus")}
          onClick={() => (location.hash = "/new")}
        >
          Создать проект
        </Button>
      </header>
      <Quick inline onCreated={() => setAttempt((n) => n + 1)} />
      <section className="catalog panel">
        <div className="section-heading">
          <h2>
            Все проекты{" "}
            {all !== null && <span className="count">{all.length}</span>}
          </h2>
          {!!all?.length && (
            <Input
              aria-label="Поиск проектов"
              type="search"
              placeholder="Название или адрес"
              startIcon={icon("System Devices/MagnifyingGlass")}
              size="md"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          )}
        </div>
        {error ? (
          <Failure text={error} retry={() => setAttempt((n) => n + 1)} />
        ) : !all ? (
          <Loading />
        ) : !all.length ? (
          <div className="empty">
            <span className="empty-icon">
              {icon("Office & Editing/FolderOpen", 32)}
            </span>
            <h3>Здесь появятся проекты</h3>
            <p>
              Создайте первый проект, чтобы собрать набор QR-кодов для одной
              ссылки.
            </p>
          </div>
        ) : !filtered.length ? (
          <div className="empty">
            <h3>Проектов не найдено</h3>
            <p>Попробуйте другое название или адрес.</p>
            <Button variant="text" onClick={() => setQuery("")}>
              Сбросить поиск
            </Button>
          </div>
        ) : (
          <ul className="project-list">
            {filtered.map((p, index) => (
              <li key={p.id}>
                <a href={projectLink(p.id)} className="project-row">
                  <span className={"folder-symbol shade-" + (index % 3)}>
                    {icon("Office & Editing/FolderSimple", 24)}
                  </span>
                  <span className="project-title">
                    <strong>{p.name}</strong>
                    <span>{displayUrl(p.target_url)}</span>
                  </span>
                  <span className="project-count">
                    {countLabel(p.qr_count)}
                  </span>
                  <span className="date">
                    {new Date(p.created_at).toLocaleDateString("ru-RU", {
                      day: "numeric",
                      month: "short",
                      year: "numeric",
                      timeZone: "Europe/Moscow",
                    })}
                  </span>
                  {icon("Arrows & Directions/CaretRight")}
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
