import { useEffect, useMemo, useState } from "react";
import { Button, Checkbox, Input, Pagination } from "ic-kit";
import {
  apiUrl,
  countLabel,
  errorText,
  projectPath,
  svgUrl,
  type Project,
} from "./api";
import { Failure, icon } from "./shared";

export default function Codes({
  project,
  onAdd,
}: {
  project: Project;
  onAdd: () => void;
}) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [download, setDownload] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const filtered = useMemo(
    () =>
      project.codes.filter((c) =>
        [
          c.name,
          c.filename,
          ...Object.values(c.tags).flatMap((t) => [t.label, t.value]),
        ]
          .join(" ")
          .toLowerCase()
          .includes(search.trim().toLowerCase()),
      ),
    [project.codes, search],
  );
  const ids = project.codes.filter((c) => picked.has(c.id)).map((c) => c.id);
  const path = apiUrl(`${projectPath(project.id)}/archive.zip`);
  const selectedLink = `${path}?ids=${ids.map(encodeURIComponent).join(",")}`;
  useEffect(
    () => () => {
      if (download) URL.revokeObjectURL(download);
    },
    [download],
  );
  function pick(id: string, checked: boolean) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
    setDownload("");
  }
  function pickAll(checked: boolean) {
    setPicked((prev) => {
      const next = new Set(prev);
      for (const code of filtered) {
        if (checked) next.add(code.id);
        else next.delete(code.id);
      }
      return next;
    });
    setDownload("");
  }
  async function prepareZip() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      if (!response.ok)
        throw new Error("Не удалось подготовить ZIP. Повторите попытку.");
      setDownload(URL.createObjectURL(await response.blob()));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const selectedFiltered = filtered.filter((code) =>
    picked.has(code.id),
  ).length;
  const activePage = Math.min(
    page,
    Math.max(1, Math.ceil(filtered.length / 20)),
  );
  return (
    <section className="panel stack">
      <div className="section-heading">
        <div>
          <h2>
            Выпущенные QR-коды{" "}
            <span className="count">{project.codes.length}</span>
          </h2>
        </div>
        <Button startIcon={icon("Math & Finances/Plus")} onClick={onAdd}>
          Добавить QR-коды
        </Button>
      </div>
      {!project.codes.length ? (
        <div className="empty">
          <span className="empty-icon">
            {icon("System Devices/QrCode", 32)}
          </span>
          <h3>Первый набор ещё не выпущен</h3>
          <p>Добавьте значения меток и выберите сочетания для печати.</p>
        </div>
      ) : (
        <>
          <div className="code-tools">
            <Input
              aria-label="Поиск QR-кодов"
              size="md"
              placeholder="Название или метка"
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              startIcon={icon("System Devices/MagnifyingGlass")}
            />
            <div className="download-tools">
              {ids.length > 0 &&
                (selectedLink.length < 5000 ? (
                  <a className="link-button" href={selectedLink} download>
                    {icon("System Devices/DownloadSimple")} ZIP выбранных (
                    {ids.length})
                  </a>
                ) : download ? (
                  <a
                    href={download}
                    download={`${project.name}.zip`}
                    className="link-button"
                  >
                    Скачать выбранные ({ids.length})
                  </a>
                ) : (
                  <Button
                    variant="outlined"
                    color="neutral"
                    size="sm"
                    loading={busy}
                    onClick={prepareZip}
                  >
                    Подготовить ZIP ({ids.length})
                  </Button>
                ))}
              <a className="link-button" href={path} download>
                {icon("System Devices/DownloadSimple")} Скачать всё (ZIP)
              </a>
            </div>
          </div>
          {error && <Failure text={error} />}
          {filtered.length > 0 && (
            <div className="selection">
              <Checkbox
                label={search ? "Выбрать найденные" : "Выбрать все"}
                checked={
                  !!filtered.length && selectedFiltered === filtered.length
                }
                indeterminate={
                  selectedFiltered > 0 && selectedFiltered < filtered.length
                }
                onChange={(e) => pickAll(e.target.checked)}
              />
              <span>
                {ids.length
                  ? `Выбрано ${ids.length}`
                  : countLabel(filtered.length)}
              </span>
            </div>
          )}
          {filtered.length === 0 ? (
            <div className="empty">
              <h3>Совпадений нет</h3>
              <Button variant="text" onClick={() => setSearch("")}>
                Сбросить поиск
              </Button>
            </div>
          ) : (
            <ul className="codes-list">
              {filtered
                .slice((activePage - 1) * 20, activePage * 20)
                .map((code) => (
                  <li key={code.id}>
                    <div className="code-main">
                      <Checkbox
                        aria-label={`Выбрать ${code.name}`}
                        checked={picked.has(code.id)}
                        onChange={(e) => pick(code.id, e.target.checked)}
                      />
                      <div className="code-data">
                        <strong>{code.name}</strong>
                        <span className="code-tags">
                          {Object.entries(code.tags).map(([k, t]) => (
                            <span key={k} title={`${k}=${t.value}`}>
                              {code.field_labels?.[k] ||
                                project.fields.find((f) => f.key === k)
                                  ?.label ||
                                k}{" "}
                              · {t.label}
                            </span>
                          ))}
                          {Object.keys(code.tags).length === 0 && "Без меток"}
                        </span>
                        <details className="url-details">
                          <summary>Ссылки и имя файла</summary>
                          <dl>
                            <dt>Адрес в QR</dt>
                            <dd>{code.qr_url}</dd>
                            <dt>Итоговая ссылка</dt>
                            <dd>
                              <a
                                href={code.target_url}
                                target="_blank"
                                rel="noreferrer"
                              >
                                {code.target_url}
                              </a>
                            </dd>
                            <dt>Файл</dt>
                            <dd>{code.filename}</dd>
                          </dl>
                        </details>
                      </div>
                      <a
                        className="file-link"
                        href={svgUrl(project.id, code.id)}
                        download={code.filename}
                        aria-label={`Скачать ${code.name} в SVG`}
                      >
                        {icon("System Devices/DownloadSimple", 16)} SVG
                      </a>
                    </div>
                  </li>
                ))}
            </ul>
          )}
          {filtered.length > 20 && (
            <Pagination
              page={activePage}
              count={Math.ceil(filtered.length / 20)}
              onChange={setPage}
            />
          )}
          <p className="file-note">
            В ZIP входят векторные SVG и таблица Excel (.xls) с метками, именами
            файлов и полными ссылками.
          </p>
        </>
      )}
    </section>
  );
}
