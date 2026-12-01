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
import { CopyLink, Failure, icon, Loading } from "./shared";
import Generator, { type Generation } from "./Generator";
import Codes from "./Codes";
import Statistics from "./Statistics";

function Settings({
  project,
  updated,
}: {
  project: Project;
  updated: (project: Project) => void;
}) {
  const [name, setName] = useState(project.name);
  const [target, setTarget] = useState(project.target_url);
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
      setName(p.name);
      setTarget(p.target_url);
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
  { value: "add", label: "Генератор" },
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
  const [notice, setNotice] = useState("");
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
  async function save({ fields, codes }: Generation) {
    const old = project?.codes.length || 0;
    const p = codes.length
      ? await api<Project>(
          `${projectPath(id)}/codes`,
          jsonRequest("POST", { fields, codes }),
        )
      : await api<Project>(projectPath(id), jsonRequest("PATCH", { fields }));
    setProject(p);
    setNotice(
      p.codes.length > old
        ? `Выпущено ${countLabel(p.codes.length - old)}.`
        : "Параметры сохранены.",
    );
    go("codes");
  }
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
      <header className="page-heading">
        <div>
          <a href="#/" className="back">
            {icon("Arrows & Directions/ArrowLeft", 15)} Проекты
          </a>
          <h1>{project.name}</h1>
          <p className="target">
            {icon("System Devices/LinkSimple", 17)}
            <a href={project.target_url} target="_blank" rel="noreferrer">
              {project.target_url}
            </a>
          </p>
        </div>
        <CopyLink url={url} label="Ссылка на проект" />
      </header>
      <div className="project-tabs">
        <Tabs
          items={sections}
          value={section}
          onChange={(value) => {
            setNotice("");
            go(value);
          }}
          variant="text"
          aria-label="Разделы проекта"
        />
      </div>
      {notice && section === "codes" && (
        <div role="status" className="notice">
          {icon("System Devices/CheckCircle")} {notice}
        </div>
      )}
      {section === "settings" ? (
        <Settings project={project} updated={setProject} />
      ) : section === "stats" ? (
        <Statistics projectId={id} />
      ) : section === "add" ? (
        <Generator
          initialFields={project.fields}
          existing={project.codes}
          name={project.name}
          target={project.target_url}
          onSave={save}
        />
      ) : (
        <Codes project={project} onAdd={() => go("add")} />
      )}
      <p className="access-note">
        Каждый, у кого есть ссылка на проект, может редактировать его и
        скачивать файлы.
      </p>
    </>
  );
}
