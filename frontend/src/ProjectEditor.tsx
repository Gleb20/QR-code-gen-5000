import { useEffect, useState, type FormEvent } from "react";
import { Button, Input, Tabs } from "ic-kit";
import {
  api,
  countLabel,
  errorText,
  jsonRequest,
  projectLink,
  projectPath,
  urlError,
  type Project,
} from "./api";
import { ShareProject, Failure, icon, Loading } from "./shared";
import Codes from "./Codes";
import Statistics from "./Statistics";
import ProjectCover from "./ProjectCover";

function Settings({
  project,
  updated,
}: {
  project: Project;
  updated: (project: Project) => void;
}) {
  const [draftName, setName] = useState<string | null>(null);
  const [draftTarget, setTarget] = useState<string | null>(null);
  const name = draftName ?? project.name;
  const target = draftTarget ?? project.target_url;
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const changed =
    name.trim() !== project.name || target.trim() !== project.target_url;
  async function save(e: FormEvent) {
    e.preventDefault();
    setError("");
    setMessage("");
    if (!name.trim()) {
      setError("Введите название проекта.");
      return;
    }
    const bad = urlError(target);
    if (bad) {
      setError(bad);
      return;
    }
    if (
      target.trim() !== project.target_url &&
      project.codes.length &&
      !confirm
    ) {
      setConfirm(true);
      return;
    }
    setBusy(true);
    try {
      const p = await api<Project>(
        projectPath(project.id),
        jsonRequest("PATCH", {
          ...(name.trim() !== project.name ? { name: name.trim() } : {}),
          ...(target.trim() !== project.target_url
            ? { target_url: target.trim() }
            : {}),
        }),
      );
      updated(p);
      setName(null);
      setTarget(null);
      setConfirm(false);
      setMessage("Изменения сохранены.");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="panel stack compact" onSubmit={save} noValidate>
      <h2>Настройки проекта</h2>
      <Input
        label="Название проекта"
        value={name}
        onChange={(e) => {
          setName(e.target.value);
          setMessage("");
        }}
        maxLength={180}
        fullWidth
      />
      <Input
        label="Целевая ссылка"
        type="url"
        value={target}
        onChange={(e) => {
          setTarget(e.target.value);
          setConfirm(false);
          setMessage("");
        }}
        helperText="Все выпущенные QR-коды используют этот адрес."
        fullWidth
      />
      {confirm && (
        <div className="confirm">
          <h3>Изменить адрес для {countLabel(project.codes.length)}?</h3>
          <p>
            При следующем переходе каждый из них откроет новый адрес со своими
            метками. Напечатанные QR-коды продолжат работать.
          </p>
          <span className="mono">{target}</span>
        </div>
      )}
      {error && <Failure text={error} />}
      <div className="row">
        <Button type="submit" disabled={!changed} loading={busy}>
          {confirm ? "Подтвердить замену" : "Сохранить изменения"}
        </Button>
        {confirm && (
          <Button
            color="neutral"
            variant="text"
            onClick={() => setConfirm(false)}
          >
            Отмена
          </Button>
        )}
      </div>
      {message && (
        <p className="success" role="status">
          {message}
        </p>
      )}
    </form>
  );
}
const sections = [
  { value: "codes", label: "QR-коды" },
  { value: "stats", label: "Статистика" },
  { value: "settings", label: "Настройки" },
];
export default function ProjectEditor({
  id,
  section,
}: {
  id: string;
  section: string;
}) {
  const [project, setProject] = useState<Project | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    setError("");
    setProject(null);
    api<Project>(projectPath(id), { signal: ctl.signal })
      .then(setProject)
      .catch((e) => {
        if (!ctl.signal.aborted) setError(errorText(e));
      });
    return () => ctl.abort();
  }, [id, attempt]);
  function go(value: string) {
    location.hash = projectLink(id) + (value === "codes" ? "" : `/${value}`);
  }
  const previewStatus = project?.preview_status;
  const currentTarget = project?.target_url;
  const currentName = project?.name;
  useEffect(() => {
    if (previewStatus !== "pending") return;
    const controller = new AbortController();
    let timer: number;
    async function poll(attempt: number) {
      try {
        const live = await api<Project>(projectPath(id), {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (live.preview_status === "ready") {
          setProject((previous) =>
            previous?.id === id &&
            previous.preview_status === "pending" &&
            previous.target_url === live.target_url &&
            previous.name === currentName
              ? {
                  ...previous,
                  preview_status: live.preview_status,
                  preview_url: live.preview_url,
                  name: live.name,
                }
              : previous,
          );
          return;
        }
      } catch {
        if (controller.signal.aborted) return;
      }
      if (attempt < 14)
        timer = window.setTimeout(() => poll(attempt + 1), 2000);
    }
    timer = window.setTimeout(() => poll(0), 1000);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [id, previewStatus, currentTarget, currentName]);
  if (error)
    return (
      <section className="panel stack">
        <a href="#/" className="back">
          ← Проекты
        </a>
        <h1>Не удалось открыть проект</h1>
        <Failure text={error} retry={() => setAttempt((n) => n + 1)} />
      </section>
    );
  if (!project) return <Loading text="Открываем проект…" />;
  const url = new URL(projectLink(project.id), location.href).href;
  return (
    <>
      <header className="page-heading editor-heading">
        <div>
          <a href="#/" className="back">
            {icon("Arrows & Directions/ArrowLeft", 15)} Проекты
          </a>
          <div className="editor-identity">
            {project.preview_url && (
              <ProjectCover project={project} thumbnail />
            )}
            <h1 title={project.name}>{project.name}</h1>
          </div>
          <p className="target">
            {icon("System Devices/LinkSimple", 17)}
            <a
              href={project.target_url}
              title={project.target_url}
              target="_blank"
              rel="noreferrer"
            >
              {project.target_url}
            </a>
          </p>
        </div>
        <ShareProject url={url} title={project.name} />
      </header>
      <div className="project-tabs">
        <Tabs
          items={sections}
          value={
            sections.some((item) => item.value === section) ? section : "codes"
          }
          onChange={(value) => {
            go(value);
          }}
          variant="text"
          aria-label="Разделы проекта"
        />
      </div>
      {section === "settings" ? (
        <Settings project={project} updated={setProject} />
      ) : section === "stats" ? (
        <Statistics project={project} />
      ) : (
        <Codes project={project} updated={setProject} />
      )}
      <p className="access-note">
        Каждый, у кого есть ссылка на проект, может редактировать его и
        скачивать файлы.
      </p>
    </>
  );
}
