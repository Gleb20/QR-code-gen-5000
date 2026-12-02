import { useEffect, useRef, useState } from "react";
import { Alert, Button, Dialog, Icon, Spinner } from "ic-kit";

export const icon = (path: string, size = 18) => (
  <Icon path={path} size={size} />
);
export function Failure({ text, retry }: { text: string; retry?: () => void }) {
  return (
    <Alert
      type="error"
      variant="tonal"
      description={text}
      role="alert"
      actionLabel={retry ? "Повторить" : undefined}
      onAction={retry}
    />
  );
}
export function Loading({ text = "Загрузка…" }: { text?: string }) {
  return (
    <div className="loading" role="status">
      <Spinner aria-label={text} />
      {text}
    </div>
  );
}
export function ShareProject({ url, title }: { url: string; title: string }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener("hashchange", close);
    return () => window.removeEventListener("hashchange", close);
  }, [open]);
  const inputRef = useRef<HTMLInputElement>(null);
  const [copyStatus, setCopyStatus] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopyStatus("Ссылка скопирована");
    } catch {
      inputRef.current?.focus();
      inputRef.current?.select();
      setCopyStatus("Ссылка выделена. Скопируйте её вручную.");
    }
  }

  const [error, setError] = useState("");
  const telegram = `https://t.me/share/url?${new URLSearchParams({ url, text: title })}`;
  const canShare =
    typeof navigator.share === "function" &&
    (!navigator.canShare || navigator.canShare({ url, title }));
  async function systemShare() {
    try {
      await navigator.share({ title, url });
      setOpen(false);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError"))
        setError(
          "Не удалось открыть список приложений. Можно скопировать ссылку ниже.",
        );
    }
  }
  return (
    <>
      <Button
        variant="outlined"
        color="neutral"
        startIcon={icon("Communication/ShareNetwork")}
        onClick={() => {
          setCopyStatus("");
          setOpen(true);
          setError("");
        }}
      >
        Поделиться
      </Button>
      {open && (
        <Dialog
          open
          width="sm"
          className="tree-dialog"
          icon={false}
          title="Поделиться проектом"
          subtitle="По ссылке коллеги смогут редактировать проект и скачивать QR-коды."
          onClose={() => setOpen(false)}
        >
          <div className="share-project">
            <a
              className="share-action"
              href={telegram}
              target="_blank"
              rel="noopener noreferrer"
            >
              {icon("Communication/PaperPlaneRight")} Отправить в Telegram
            </a>
            {canShare && (
              <Button
                variant="outlined"
                color="neutral"
                startIcon={icon("Communication/ShareNetwork")}
                onClick={systemShare}
              >
                Выбрать приложение
              </Button>
            )}
            {canShare && (
              <p className="tree-hint">
                ТДМ можно выбрать, если он доступен в системном меню.
              </p>
            )}
            <label className="share-address">
              Ссылка на проект
              <input
                ref={inputRef}
                readOnly
                value={url}
                onFocus={(e) => e.currentTarget.select()}
              />
            </label>
            <Button
              size="sm"
              variant="outlined"
              color="neutral"
              startIcon={icon("Office & Editing/CopySimple")}
              onClick={copy}
            >
              Скопировать ссылку
            </Button>
            {copyStatus && (
              <p role="status" className="tree-hint">
                {copyStatus}
              </p>
            )}
            {error && <Failure text={error} />}
          </div>
        </Dialog>
      )}
    </>
  );
}
