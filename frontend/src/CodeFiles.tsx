import { useEffect, useRef, useState } from "react";
import { Button, ButtonGroup, Dialog } from "ic-kit";
import { errorText, type QrCode } from "./api";
import { Failure, icon } from "./shared";
import { archiveUrl, codeUrl } from "./tree";

export function FileLinks({
  projectId,
  code,
  large = false,
}: {
  projectId: string;
  code: QrCode;
  large?: boolean;
}) {
  return (
    <div className={"qr-file-links" + (large ? " large" : "")}>
      {(["svg", "png"] as const).map((format) => (
        <a
          key={format}
          className="file-link"
          href={codeUrl(projectId, code.id, format)}
          download={code.filename.replace(/\.svg$/i, "." + format)}
          aria-label={`Скачать ${format.toUpperCase()} — ${code.name}`}
        >
          {large && icon("System Devices/DownloadSimple", 16)}
          {large ? "Скачать " : ""}
          {format.toUpperCase()}
        </a>
      ))}
    </div>
  );
}
export function QrPreview({
  projectId,
  code,
  title,
  onClose,
}: {
  projectId: string;
  code: QrCode;
  title: string;
  onClose: () => void;
}) {
  const [format, setFormat] = useState<"svg" | "png">("svg");
  return (
    <Dialog
      open
      width="sm"
      title={title}
      className="tree-dialog"
      icon={false}
      onClose={onClose}
    >
      <div className="preview-body">
        <ButtonGroup
          aria-label="Формат предпросмотра"
          size="sm"
          value={format}
          onChange={(v) => setFormat(v === "png" ? "png" : "svg")}
          options={[
            { value: "svg", label: "SVG" },
            { value: "png", label: "PNG" },
          ]}
        />
        <img
          className="preview-image"
          src={codeUrl(projectId, code.id, format, true)}
          alt={`QR-код ${title}, ${format.toUpperCase()}`}
        />
        <FileLinks projectId={projectId} code={code} large />
        <div className="qr-url-label">
          Итоговая ссылка
          <a href={code.target_url} target="_blank" rel="noreferrer">
            {code.target_url}
          </a>
        </div>
        <details className="qr-url-detail">
          <summary>Адрес в QR и имя файла</summary>
          <p>{code.qr_url}</p>
          <p>{code.filename}</p>
        </details>
      </div>
    </Dialog>
  );
}
export function SelectedArchive({
  projectId,
  name,
  ids,
}: {
  projectId: string;
  name: string;
  ids: string[];
}) {
  const [objectUrl, setObjectUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      pending.current?.abort();
    },
    [],
  );
  useEffect(
    () => () => {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    },
    [objectUrl],
  );
  const href = `${archiveUrl(projectId)}?ids=${ids.map(encodeURIComponent).join(",")}`;
  async function prepare() {
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError("");
    try {
      const result = await fetch(archiveUrl(projectId), {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      if (!result.ok)
        throw new Error("Не удалось подготовить архив. Повторите попытку.");
      const blob = await result.blob();
      if (!controller.signal.aborted) setObjectUrl(URL.createObjectURL(blob));
    } catch (e) {
      if (!controller.signal.aborted) setError(errorText(e));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return (
    <>
      {ids.length > 0 &&
        (href.length < 5000 || objectUrl ? (
          <a
            href={objectUrl || href}
            className="link-button"
            download={name + ".zip"}
          >
            {icon("System Devices/DownloadSimple", 16)}ZIP выбранных (
            {ids.length})
          </a>
        ) : (
          <Button loading={busy} size="sm" onClick={prepare}>
            Подготовить ZIP ({ids.length})
          </Button>
        ))}
      {error && <Failure text={error} />}
    </>
  );
}
