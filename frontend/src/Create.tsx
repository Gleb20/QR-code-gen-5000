import { useRef, useState, type FormEvent } from "react";
import { Button, Input } from "ic-kit";
import {
  api,
  errorText,
  jsonRequest,
  newId,
  projectLink,
  urlError,
  type Project,
} from "./api";
import { Failure } from "./shared";

export default function Create({ focus = false }: { focus?: boolean }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef({ url: "", id: "" });

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const entered = value.trim();
    const url =
      entered && !/^[a-z][a-z\d+.-]*:/i.test(entered)
        ? "https://" + entered
        : entered;
    const problem = urlError(url);
    if (problem) {
      setError(problem);
      document.getElementById("project-url")?.focus();
      return;
    }
    if (request.current.url !== url) request.current = { url, id: newId() };
    setError("");
    setBusy(true);
    try {
      const project = await api<Project>(
        "/projects",
        jsonRequest("POST", {
          target_url: url,
          request_id: request.current.id,
        }),
      );
      location.hash = projectLink(project.id);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel new-project" aria-labelledby="create-heading">
      <h1 id="create-heading">Создать QR-код</h1>
      <p>
        Вставьте ссылку, чтобы получить QR-код. Метки для отдельных размещений
        можно добавить в проекте.
      </p>
      <form noValidate onSubmit={submit}>
        <Input
          id="project-url"
          aria-label="Ссылка на страницу"
          type="url"
          inputMode="url"
          placeholder="Ссылка на страницу"
          autoFocus={focus}
          autoCapitalize="none"
          autoCorrect="off"
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setError("");
          }}
          fullWidth
        />
        <Button type="submit" size="lg" loading={busy}>
          Создать QR-код
        </Button>
      </form>
      {error && <Failure text={error} />}
    </section>
  );
}
