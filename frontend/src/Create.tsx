import { useRef, useState, type FormEvent } from "react";
import { Button, Input } from "ic-kit";
import {
  newId,
  api,
  displayUrl,
  errorText,
  jsonRequest,
  projectLink,
  svgUrl,
  urlError,
  type Project,
} from "./api";
import Generator, { defaultFields, type Generation } from "./Generator";
import { Failure, icon } from "./shared";

export function Create() {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [checked, setChecked] = useState(false);
  const previous = useRef({ body: "", key: "" });
  function validate() {
    setChecked(true);
    if (!name.trim() || urlError(url)) {
      document
        .getElementById(!name.trim() ? "project-name" : "project-url")
        ?.focus();
      return false;
    }
    return true;
  }
  async function save(data: Generation) {
    const payload = { name: name.trim(), target_url: url.trim(), ...data };
    const serialized = JSON.stringify(payload);
    if (previous.current.body !== serialized)
      previous.current = { body: serialized, key: newId() };
    const project = await api<Project>(
      "/projects",
      jsonRequest("POST", { ...payload, request_id: previous.current.key }),
    );
    location.hash = projectLink(project.id);
  }
  return (
    <>
      <header className="page-heading">
        <div>
          <a className="back" href="#/">
            {icon("Arrows & Directions/ArrowLeft", 15)} Проекты
          </a>
          <h1>Новый проект</h1>
          <p>Одна целевая ссылка для всех размещений.</p>
        </div>
      </header>
      <Generator
        initialFields={defaultFields}
        existing={[]}
        name={name}
        target={url}
        onSave={save}
        validate={validate}
        isNew
      >
        <section className="panel stack">
          <h2>О проекте</h2>
          <Input
            id="project-name"
            label="Название проекта"
            placeholder="Например, Городская выставка"
            value={name}
            maxLength={180}
            onChange={(e) => setName(e.target.value)}
            error={checked && !name.trim()}
            helperText={
              checked && !name.trim() ? "Введите название проекта." : undefined
            }
            fullWidth
          />
          <Input
            id="project-url"
            label="Целевая ссылка"
            placeholder="https://example.ru"
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            error={checked && !!urlError(url)}
            helperText={
              (checked && urlError(url)) ||
              "Адрес можно изменить после печати QR-кодов."
            }
            fullWidth
          />
        </section>
      </Generator>
    </>
  );
}
export function Quick({
  inline = false,
  onCreated,
}: {
  inline?: boolean;
  onCreated?: () => void;
}) {
  const [url, setUrl] = useState("");
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [project, setProject] = useState<Project | null>(null);
  const previous = useRef({ url: "", key: "" });
  async function create(e: FormEvent) {
    e.preventDefault();
    setChecked(true);
    setError("");
    if (urlError(url)) return;
    if (previous.current.url !== url.trim())
      previous.current = { url: url.trim(), key: newId() };
    setBusy(true);
    try {
      const name = displayUrl(url.trim()).slice(0, 180);
      const result = await api<Project>(
        "/projects",
        jsonRequest("POST", {
          name,
          target_url: url.trim(),
          fields: [],
          codes: [{ name, tags: {} }],
          request_id: previous.current.key,
        }),
      );
      setProject(result);
      onCreated?.();
      const a = document.createElement("a");
      a.href = svgUrl(result.id, result.codes[0].id);
      a.download = result.codes[0].filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={inline ? "quick-banner" : ""}>
      {inline ? (
        <div className="quick-lead">
          <div className="scan-icon">{icon("System Devices/QrCode", 32)}</div>
          <div>
            <h2>Быстрый QR</h2>
            <p>Один динамический SVG без меток.</p>
          </div>
        </div>
      ) : (
        <header className="page-heading">
          <div>
            <a className="back" href="#/">
              {icon("Arrows & Directions/ArrowLeft", 15)} Проекты
            </a>
            <h1>Быстрый QR</h1>
            <p>Один динамический QR-код без меток.</p>
          </div>
        </header>
      )}
      {!project ? (
        <form
          className={inline ? "quick-form" : "panel stack compact"}
          noValidate
          onSubmit={create}
        >
          <Input
            id="quick-url"
            label={inline ? undefined : "Целевая ссылка"}
            aria-label="Целевая ссылка для быстрого QR"
            type="url"
            placeholder="https://example.ru"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            fullWidth
            error={checked && !!urlError(url)}
            helperText={
              (checked && urlError(url)) ||
              (!inline
                ? "Проект сохранится в общем каталоге. Адрес можно будет поменять."
                : undefined)
            }
          />
          {error && <Failure text={error} />}
          <div>
            <Button
              size="lg"
              loading={busy}
              type="submit"
              startIcon={icon("System Devices/DownloadSimple")}
            >
              {inline ? "Скачать SVG" : "Создать и скачать SVG"}
            </Button>
          </div>
        </form>
      ) : (
        <section className="panel quick-result">
          <img
            width="148"
            height="148"
            src={svgUrl(project.id, project.codes[0].id)}
            alt="Готовый QR-код"
          />
          <div className="stack">
            <h2>QR-код готов</h2>
            <p className="muted">
              Файл можно скачать повторно. В проекте доступны замена ссылки и
              статистика.
            </p>
            <div className="row">
              <a
                className="link-button"
                href={svgUrl(project.id, project.codes[0].id)}
                download={project.codes[0].filename}
              >
                {icon("System Devices/DownloadSimple")} Скачать SVG
              </a>
              <a href={projectLink(project.id)}>Открыть проект</a>
            </div>
            <div>
              <Button
                variant="text"
                onClick={() => {
                  setProject(null);
                  setUrl("");
                  setChecked(false);
                  previous.current = { url: "", key: "" };
                }}
              >
                Создать ещё один QR
              </Button>
            </div>
          </div>
        </section>
      )}
    </section>
  );
}
